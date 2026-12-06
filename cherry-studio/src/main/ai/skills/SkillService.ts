import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

import { Mutex } from 'async-mutex'

import { application } from '@application'
import { agentGlobalSkillService } from '@data/services/AgentGlobalSkillService'
import { loggerService } from '@logger'
import { runPathMutationExclusive } from '@main/services/file'
import { isOutsidePath } from '@main/utils/file'
import { directoryExists } from '@main/utils/legacyFile'
import { parseSkillMetadata } from '@main/utils/markdownParser'
import type { InstalledSkill, ListSkillsQuery } from '@shared/data/api/schemas/skills'
import { skillErrorCodes } from '@shared/ipc/errors/skill'
import type { SkillCatalogEntry } from '@shared/types/skill'
import type {
  SkillInstallFromDirectoryOptions,
  SkillInstallFromZipOptions,
  SkillInstallOptions,
  SkillRemoteUpdateCheck
} from '@shared/types/skill'
import type { MarketplaceInstallResult, MarketplaceSkillDetail } from '@shared/types/skillMarketplace'
import { marketplaceSkillNamespace, marketplaceSkillSource } from '@shared/utils/cherrySkillMarketplace'
import {
  hasSkillRemoteUpdateProvenance,
  isSkillDirectoryContentHash,
  parseSkillSourceUrl
} from '@shared/utils/skillMarketplace'
import { skillInstallIdentity, subscriptionMemberSource } from '@shared/utils/skillSubscription'

import { downloadMarketplaceSkill, downloadSkillPackage, getMarketplaceSkill } from './cherrySkillMarketplace'
import {
  assertSkillDirectoryWithinLimits,
  exportSkillArchive,
  extractZip,
  resolveSkillDirectory,
  validateZipFile
} from './skillArchive'
import { SkillImportError } from './SkillImportError'
import { SkillInstaller } from './SkillInstaller'
import { createTempDir, normalizeFolderKey, safeRemoveDirectory, sanitizeFolderName } from './skillPaths'
import { fetchRemoteSkill } from './skillRemoteSource'

const logger = loggerService.withContext('SkillService')

const BUILTIN_VERSION_FILE = '.version'

type SkillRemoteUpdateErrorCode = (typeof skillErrorCodes)[keyof typeof skillErrorCodes]

export class SkillRemoteUpdateError extends Error {
  constructor(
    readonly code: SkillRemoteUpdateErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'SkillRemoteUpdateError'
  }
}

/**
 * Skill management service.
 *
 * Skills are stored in `{dataPath}/Skills/{folderName}/` — the app-owned canonical
 * library.
 *
 * Skill library metadata lives in `agent_global_skill`.
 */
export class SkillService {
  private readonly installer: SkillInstaller
  // Serializes every library mutation — install / uninstall / builtin sync / reconcile — so a
  // reconcile can't read a mid-mutation snapshot (and, e.g., prune a row an install just wrote).
  private readonly mutationLock = new Mutex()
  // Dedupes concurrent reconcile-on-open triggers onto a single run.
  private reconcileInFlight: Promise<void> | null = null
  private readonly marketplaceInstalls = new Map<string, Promise<MarketplaceInstallResult>>()

  constructor() {
    this.installer = new SkillInstaller()
  }

  // ===========================================================================
  // Public API
  // ===========================================================================

  async getById(id: string): Promise<InstalledSkill | null> {
    return agentGlobalSkillService.getById(id)
  }

  async exportArchive(id: string): Promise<Uint8Array> {
    return this.mutationLock.runExclusive(async () => {
      const skill = agentGlobalSkillService.getById(id)
      if (!skill) throw new Error(`Skill not found: ${id}`)
      return exportSkillArchive(this.getInstalledSkillDirectory(skill))
    })
  }

  async list(query: ListSkillsQuery = {}): Promise<InstalledSkill[]> {
    return agentGlobalSkillService.list(query)
  }

  async uninstallByFolderName(folderName: string): Promise<void> {
    const skill = agentGlobalSkillService.getByFolderName(folderName)
    if (!skill) {
      throw new Error(`Skill not found by folder name: ${folderName}`)
    }
    await this.uninstall(skill.id)
  }

  async getByFolderName(name: string): Promise<InstalledSkill | null> {
    const folderName = sanitizeFolderName(name)
    return agentGlobalSkillService.getByFolderName(folderName)
  }

  /** Resolve the app-owned directory for an installed skill. */
  getInstalledSkillDirectory(skill: Pick<InstalledSkill, 'folderName' | 'source' | 'sourceUrl'>): string {
    const rootPath = path.resolve(application.getPath('feature.agents.skills'))
    const skillPath = path.resolve(rootPath, skill.folderName)
    const relativePath = path.relative(rootPath, skillPath)
    if (!relativePath || isOutsidePath(relativePath)) {
      throw new Error(`Invalid managed Skill folder: ${skill.folderName}`)
    }
    return skillPath
  }

  /** Classify registered skills by the catalog source that owns them. */
  async listCatalog(query: Pick<ListSkillsQuery, 'search'> = {}): Promise<SkillCatalogEntry[]> {
    return agentGlobalSkillService.list(query).map((skill): SkillCatalogEntry => {
      if (skill.source === 'builtin') return { ...skill, scope: 'builtin' }
      return { ...skill, scope: 'local' }
    })
  }

  async uninstall(skillId: string): Promise<void> {
    return this.mutationLock.runExclusive(async () => {
      const skill = agentGlobalSkillService.getById(skillId)
      if (!skill) {
        throw new Error(`Skill not found: ${skillId}`)
      }
      await this.uninstallLocked(skill)
    })
  }

  /**
   * Install from a marketplace installSource handle.
   * Format: "claude-plugins:{owner}/{repo}/{directoryPath}",
   * "skills.sh:{owner}/{repo}/{skillId}", "clawhub:{owner}/{slug}",
   * or "github:{https URL of the skill's SKILL.md}".
   */
  async install(options: SkillInstallOptions): Promise<InstalledSkill> {
    const [source, ...rest] = options.installSource.split(':')
    const fetched = await fetchRemoteSkill(source, rest.join(':'))

    try {
      const installed = await this.installSkillDir(fetched.skillDir, 'marketplace', fetched.sourceUrl)
      fetched.onInstalled?.()
      return installed
    } finally {
      await safeRemoveDirectory(fetched.tempDir)
    }
  }

  installMarketplace(id: string): Promise<MarketplaceInstallResult> {
    const pending = this.marketplaceInstalls.get(id)
    if (pending) return pending
    const task = this.installMarketplacePackage(id).finally(() => this.marketplaceInstalls.delete(id))
    this.marketplaceInstalls.set(id, task)
    return task
  }

  private async installMarketplacePackage(id: string): Promise<MarketplaceInstallResult> {
    const skill = await getMarketplaceSkill(id)
    const namespace = marketplaceSkillNamespace(id)
    const downloaded = await downloadMarketplaceSkill(skill)
    const result: MarketplaceInstallResult = {
      members: downloaded.directories.map(({ path, name }) => ({ path, name })),
      installed: [],
      alreadyInstalled: [],
      failed: []
    }
    try {
      await this.mutationLock.runExclusive(async () => {
        const existing = await this.list()
        for (const member of downloaded.directories) {
          const sourceUrl = marketplaceSkillSource(id, member.path)
          const installed = existing.find(
            (entry) => entry.source === 'marketplace' && entry.namespace === namespace && entry.sourceUrl === sourceUrl
          )
          if (installed) {
            result.alreadyInstalled.push(installed)
            continue
          }
          try {
            result.installed.push(
              await this.installSkillDirLocked(member.skillDir, 'marketplace', sourceUrl, { namespace })
            )
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            result.failed.push({ path: member.path, name: member.name, error: message })
            logger.warn('Failed to install marketplace member', { id, member: member.path, error: message })
          }
        }
      })
      return result
    } finally {
      await safeRemoveDirectory(downloaded.tempDir)
    }
  }

  async installSubscription(skill: MarketplaceSkillDetail): Promise<MarketplaceInstallResult> {
    const source = skill.subscription!
    const namespace = 'subscription:' + createHash('sha256').update(skillInstallIdentity(source.url)).digest('hex')
    const fetched = source.kind === 'github' ? await fetchRemoteSkill('github', source.url) : null
    const downloaded = fetched ? null : await downloadSkillPackage(source.url)
    const directories = fetched
      ? [{ path: '', name: skill.name.en, skillDir: fetched.skillDir }]
      : downloaded!.directories
    const result: MarketplaceInstallResult = {
      members: directories.map(({ path, name }) => ({ path, name })),
      installed: [],
      alreadyInstalled: [],
      failed: []
    }
    try {
      await this.mutationLock.runExclusive(async () => {
        const existing = await this.list()
        for (const member of directories) {
          const sourceUrl = fetched?.sourceUrl ?? subscriptionMemberSource(skill, member.path)
          const installed = existing.find(
            (entry) =>
              entry.source === 'marketplace' &&
              entry.sourceUrl &&
              skillInstallIdentity(entry.sourceUrl) === skillInstallIdentity(sourceUrl)
          )
          if (installed) {
            result.alreadyInstalled.push(installed)
            continue
          }
          try {
            result.installed.push(
              await this.installSkillDirLocked(
                member.skillDir,
                'marketplace',
                sourceUrl,
                source.kind === 'zip' ? { namespace } : undefined
              )
            )
          } catch (error) {
            result.failed.push({
              path: member.path,
              name: member.name,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
      })
      return result
    } finally {
      await safeRemoveDirectory(fetched?.tempDir ?? downloaded!.tempDir)
    }
  }

  async installFromZip(options: SkillInstallFromZipOptions): Promise<InstalledSkill> {
    const { zipFilePath } = options
    logger.info('Installing skill from ZIP', { zipFilePath })

    await validateZipFile(zipFilePath)
    const canonicalZipPath = await fs.promises.realpath(zipFilePath)
    const sourceUrl = pathToFileURL(canonicalZipPath).href
    const tempDir = await createTempDir('zip-install')

    try {
      await extractZip(canonicalZipPath, tempDir)
      const skillDir = await resolveSkillDirectory(tempDir, null, null)
      await assertSkillDirectoryWithinLimits(skillDir)
      return await this.installSkillDir(skillDir, 'zip', sourceUrl)
    } finally {
      await safeRemoveDirectory(tempDir)
    }
  }

  async installFromDirectory(options: SkillInstallFromDirectoryOptions): Promise<InstalledSkill> {
    const { directoryPath } = options
    logger.info('Installing skill from directory', { directoryPath })

    if (!(await directoryExists(directoryPath))) {
      throw new SkillImportError('DIRECTORY_NOT_FOUND', `Directory not found: ${directoryPath}`)
    }

    const canonicalPath = await fs.promises.realpath(directoryPath)
    return this.installSkillDir(canonicalPath, 'local', pathToFileURL(canonicalPath).href)
  }

  // ===========================================================================
  // Source-specific install flows
  // ===========================================================================

  // ===========================================================================
  // Core install logic
  // ===========================================================================

  private installSkillDir(
    skillDir: string,
    source: string,
    sourceUrl: string | null,
    provenance: { namespace?: string | null } = {}
  ): Promise<InstalledSkill> {
    // Serialize against reconcile / uninstall / builtin sync so a concurrent reconcile can't see
    // this install's transient `.bak` / half-copied state and then prune or mis-adopt the row.
    return this.mutationLock.runExclusive(() => this.installSkillDirLocked(skillDir, source, sourceUrl, provenance))
  }

  private async installSkillDirLocked(
    skillDir: string,
    source: string,
    sourceUrl: string | null,
    provenance: { namespace?: string | null } = {}
  ): Promise<InstalledSkill> {
    const metadata = await parseSkillMetadata(skillDir, path.basename(skillDir), 'skills')

    const skillsRoot = path.resolve(application.getPath('feature.agents.skills'))
    const sourceParent = path.resolve(path.dirname(skillDir))
    const resolvedSkillsRoot =
      source === 'local' && sourceParent !== skillsRoot
        ? await fs.promises.realpath(skillsRoot).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return skillsRoot
            throw error
          })
        : skillsRoot
    const isInPlace = sourceParent === resolvedSkillsRoot
    const folderName = isInPlace ? path.basename(skillDir) : sanitizeFolderName(metadata.filename)

    const existing = this.findCatalogSkillCaseInsensitive(folderName)
    const reimportingLocal =
      source === 'local' && isInPlace && existing?.source === 'local' && existing.folderName === folderName
    if (existing) {
      // Only the same source + exact origin may replace a folder. The narrow legacy skills.sh path
      // upgrades a prior repo-root URL after an explicit reinstall resolves the same folder.
      const sameOrigin =
        existing.source === source &&
        ((existing.sourceUrl ?? null) === (sourceUrl ?? null) ||
          this.isLegacySkillsShReinstall(existing, sourceUrl, folderName))
      if (!sameOrigin && !reimportingLocal) {
        throw new Error(
          `Folder name "${folderName}" is already used by a ${existing.source} skill; ` +
            `refusing to overwrite it with a ${source} install.`
        )
      }
    }

    const storageEntry = await this.findStorageFolderCaseInsensitive(folderName)
    if (!existing && storageEntry) {
      throw new Error(
        `Folder name "${folderName}" conflicts with an existing library directory "${storageEntry}"; ` +
          'reconcile or remove that directory before installing.'
      )
    }
    if (existing && storageEntry && storageEntry !== existing.folderName) {
      throw new Error(
        `Catalog folder "${existing.folderName}" conflicts with library directory "${storageEntry}" by case; ` +
          'reconcile the library before installing.'
      )
    }

    const contentHash = await this.installer.computeContentHash(skillDir)
    const destFolderName = existing?.folderName ?? folderName
    const destPath = isInPlace && destFolderName === folderName ? skillDir : this.getSkillStoragePath(destFolderName)

    await fs.promises.mkdir(path.dirname(destPath), { recursive: true })
    await this.installer.install(skillDir, destPath)

    const tags = metadata.tags ?? []

    if (existing) {
      // Update metadata in-place to preserve the skill ID.
      application.get('DbService').withWriteTx((tx) => {
        agentGlobalSkillService.updateTx(tx, existing.id, {
          name: metadata.name,
          description: metadata.description ?? null,
          author: metadata.author ?? null,
          version: metadata.version ?? null,
          tags,
          contentHash,
          ...(source === 'marketplace' ? { sourceUrl } : {})
        })
      })
      const updated = agentGlobalSkillService.getById(existing.id)!
      logger.info('Skill updated', { id: existing.id, name: metadata.name, folderName: destFolderName, source })
      return updated
    }

    let inserted: InstalledSkill | undefined
    try {
      application.get('DbService').withWriteTx((tx) => {
        const insertedRow = agentGlobalSkillService.insertTx(tx, {
          name: metadata.name,
          description: metadata.description ?? null,
          folderName: destFolderName,
          source,
          sourceUrl,
          namespace: provenance.namespace ?? null,
          author: metadata.author ?? null,
          version: metadata.version ?? null,
          tags,
          contentHash
        })
        inserted = agentGlobalSkillService.getById(insertedRow.id) ?? undefined
      })
    } catch (error) {
      try {
        await this.installer.uninstall(destPath)
      } catch (cleanupError) {
        logger.error('Failed to clean up skill files after DB insert failure', {
          folderName,
          destPath,
          error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
        })
      }
      throw error
    }
    if (!inserted) {
      await this.installer.uninstall(destPath)
      throw new Error(`Failed to insert skill: ${metadata.name}`)
    }

    logger.info('Skill installed', { id: inserted.id, name: metadata.name, folderName: destFolderName, source })
    return inserted
  }

  // ===========================================================================
  // Path helpers
  // ===========================================================================

  private getSkillStoragePath(folderName: string): string {
    return path.join(application.getPath('feature.agents.skills'), folderName)
  }

  /**
   * Reconcile the managed skill library (Data/Skills) with the DB catalog. The
   * filesystem is the source of truth for user-authored skills; builtins remain owned
   * by the bundled source and are never reclassified from direct filesystem writes.
   * Reconcile projects the managed library into the catalog: it adopts newly-present
   * library skills, refreshes changed ones, and prunes non-builtin rows whose files
   * have vanished. Pruning is gated on a successful library scan so a transient read
   * error can't wipe the catalog.
   *
   * Idempotent.
   */
  async reconcileSkills(): Promise<void> {
    // Single-flight: reconcile-on-open can fire from several UI entry points at once — dedupe
    // them onto one run instead of stampeding the filesystem and DB.
    if (this.reconcileInFlight) return this.reconcileInFlight
    // Under the mutation lock so reconcile can't interleave with install / uninstall / builtin
    // sync (which would let it read a stale snapshot and prune a just-installed row).
    this.reconcileInFlight = this.mutationLock
      .runExclusive(async () => {
        const storageRoot = application.getPath('feature.agents.skills')
        await this.installer.recoverInterruptedInstalls(storageRoot)
        await this.reconcileLibraryToDb()
      })
      .finally(() => {
        this.reconcileInFlight = null
      })
    return this.reconcileInFlight
  }

  async reconcileSkill(skillId: string): Promise<void> {
    await this.mutationLock.runExclusive(() => this.reconcileSkillLocked(skillId))
  }

  private async reconcileSkillLocked(skillId: string): Promise<void> {
    const skill = agentGlobalSkillService.getById(skillId)
    if (!skill) throw new Error(`Skill not found: ${skillId}`)
    if (skill.source === 'builtin') throw new Error(`Built-in Skill is read-only: ${skill.folderName}`)

    const skillDir = this.getSkillStoragePath(skill.folderName)
    let stats: fs.Stats
    try {
      stats = await fs.promises.lstat(skillDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      agentGlobalSkillService.deleteById(skillId)
      agentGlobalSkillService.notifySkillMembershipChange(skillId)
      logger.info('Pruned missing Skill during scoped reconcile', { skillId, folderName: skill.folderName })
      return
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`Managed Skill path is not a directory: ${skill.folderName}`)
    }

    await this.normalizeSkillMdCasing(skillDir)
    const descriptor = await this.readSkillMdState(skillDir)
    if (descriptor.status !== 'found') {
      throw new Error(`Skill descriptor is ${descriptor.status}: ${skill.folderName}`)
    }

    const metadata = await parseSkillMetadata(skillDir, skill.folderName, 'skills')
    if (this.hasMetadataChanges(skill, metadata)) {
      agentGlobalSkillService.update(skillId, {
        name: metadata.name,
        description: metadata.description ?? null,
        author: metadata.author ?? null,
        version: metadata.version ?? null,
        tags: metadata.tags ?? []
      })
      agentGlobalSkillService.notifySkillProjectionChange(skillId)
    }
    logger.info('Scoped Skill reconcile completed', { skillId, folderName: skill.folderName })
  }

  async checkRemoteUpdate(skillId: string): Promise<SkillRemoteUpdateCheck> {
    const skill = agentGlobalSkillService.getById(skillId)
    if (!skill) throw new Error(`Skill not found: ${skillId}`)
    if (skill.source !== 'marketplace') return { state: 'unsupported', reason: 'not_remote' }
    if (!this.hasSupportedRemoteUpdateProvenance(skill)) {
      return { state: 'unsupported', reason: 'missing_provenance' }
    }

    const fetched = await this.fetchRemote(skill.sourceUrl!)
    try {
      const [currentHash, remoteHash, metadata] = await Promise.all([
        this.installer.computeContentHash(this.getSkillStoragePath(skill.folderName)),
        this.installer.computeContentHash(fetched.skillDir),
        parseSkillMetadata(fetched.skillDir, skill.folderName, 'skills')
      ])
      const localChanges = currentHash !== skill.contentHash
      if (remoteHash === skill.contentHash) {
        return { state: 'up_to_date', localChanges, remoteVersion: metadata.version ?? null }
      }
      return {
        state: 'available',
        localChanges,
        remoteVersion: metadata.version ?? null,
        revision: this.createRemoteRevision({
          skillId,
          sourceUrl: skill.sourceUrl!,
          baselineHash: skill.contentHash,
          currentHash,
          remoteHash
        })
      }
    } finally {
      await safeRemoveDirectory(fetched.tempDir)
    }
  }

  async applyRemoteUpdate(options: {
    skillId: string
    revision: string
    overwriteLocalChanges: boolean
  }): Promise<InstalledSkill> {
    const skill = agentGlobalSkillService.getById(options.skillId)
    if (!skill) throw new Error(`Skill not found: ${options.skillId}`)
    if (!this.hasSupportedRemoteUpdateProvenance(skill)) {
      throw new SkillRemoteUpdateError(skillErrorCodes.REMOTE_UNSUPPORTED, 'Skill has no supported remote source')
    }

    const fetched = await this.fetchRemote(skill.sourceUrl!)
    try {
      const [remoteHash, metadata] = await Promise.all([
        this.installer.computeContentHash(fetched.skillDir),
        parseSkillMetadata(fetched.skillDir, skill.folderName, 'skills')
      ])

      return await this.mutationLock.runExclusive(() =>
        runPathMutationExclusive(async () => {
          const currentSkill = agentGlobalSkillService.getById(options.skillId)
          if (
            !currentSkill ||
            !this.hasSupportedRemoteUpdateProvenance(currentSkill) ||
            currentSkill.sourceUrl !== skill.sourceUrl ||
            currentSkill.contentHash !== skill.contentHash
          ) {
            throw new SkillRemoteUpdateError(skillErrorCodes.REMOTE_STALE, 'Skill update provenance changed')
          }

          const destination = this.getSkillStoragePath(currentSkill.folderName)
          const currentHash = await this.installer.computeContentHash(destination)
          const revision = this.createRemoteRevision({
            skillId: options.skillId,
            sourceUrl: currentSkill.sourceUrl!,
            baselineHash: currentSkill.contentHash,
            currentHash,
            remoteHash
          })
          if (revision !== options.revision || remoteHash === currentSkill.contentHash) {
            throw new SkillRemoteUpdateError(skillErrorCodes.REMOTE_STALE, 'Skill update check is stale')
          }

          const hasLocalChanges = currentHash !== currentSkill.contentHash
          if (hasLocalChanges && !options.overwriteLocalChanges) {
            throw new SkillRemoteUpdateError(
              skillErrorCodes.REMOTE_LOCAL_CHANGES,
              'Skill has local changes that require explicit overwrite'
            )
          }

          const prepared = await this.installer.prepareInstall(fetched.skillDir, destination)
          let databaseUpdated = false
          try {
            application.get('DbService').withWriteTx((tx) => {
              agentGlobalSkillService.updateTx(tx, options.skillId, {
                name: metadata.name,
                description: metadata.description ?? null,
                author: metadata.author ?? null,
                version: metadata.version ?? null,
                tags: metadata.tags ?? [],
                sourceUrl: fetched.sourceUrl,
                contentHash: remoteHash
              })
            })
            databaseUpdated = true
            const updated = agentGlobalSkillService.getById(options.skillId)
            if (!updated) throw new Error(`Skill disappeared after remote update: ${options.skillId}`)
            await prepared.commit()

            agentGlobalSkillService.notifySkillProjectionChange(options.skillId)
            logger.info('Remote Skill update applied', {
              skillId: options.skillId,
              folderName: currentSkill.folderName,
              overwriteLocalChanges: options.overwriteLocalChanges
            })
            return updated
          } catch (error) {
            const recoveryErrors: unknown[] = []
            await prepared.rollback().catch((recoveryError) => recoveryErrors.push(recoveryError))
            if (databaseUpdated) {
              try {
                application.get('DbService').withWriteTx((tx) => {
                  agentGlobalSkillService.updateTx(tx, options.skillId, {
                    name: currentSkill.name,
                    description: currentSkill.description,
                    author: currentSkill.author,
                    version: currentSkill.version,
                    tags: currentSkill.sourceTags,
                    sourceUrl: currentSkill.sourceUrl,
                    contentHash: currentSkill.contentHash
                  })
                })
              } catch (recoveryError) {
                recoveryErrors.push(recoveryError)
              }
            }
            if (recoveryErrors.length > 0) {
              throw new AggregateError(
                [error, ...recoveryErrors],
                `Failed to apply and restore remote Skill update: ${options.skillId}`
              )
            }
            throw error
          }
        })
      )
    } finally {
      await safeRemoveDirectory(fetched.tempDir)
    }
  }

  private fetchRemote(sourceUrl: string) {
    const parsed = parseSkillSourceUrl(sourceUrl)
    if (!parsed) {
      throw new SkillRemoteUpdateError(skillErrorCodes.REMOTE_UNSUPPORTED, 'Skill source URL is not installable')
    }
    const installSource = parsed.installSource
    const [source, ...identifier] = installSource.split(':')
    return fetchRemoteSkill(source, identifier.join(':'))
  }

  private hasSupportedRemoteUpdateProvenance(skill: InstalledSkill): boolean {
    if (!hasSkillRemoteUpdateProvenance(skill)) return false
    return parseSkillSourceUrl(skill.sourceUrl!)?.sourceRegistry !== 'clawhub.ai'
  }

  private createRemoteRevision(input: {
    skillId: string
    sourceUrl: string
    baselineHash: string
    currentHash: string
    remoteHash: string
  }): string {
    return createHash('sha256').update(JSON.stringify(input)).digest('hex')
  }

  /**
   * Reconcile the managed library (Data/Skills) with the `agent_global_skill`
   * catalog: adopt skills present on disk but missing a row, refresh projected metadata,
   * and prune non-builtin rows whose files are gone. Builtins
   * are owned by `installBuiltinSkills`; direct changes are not adopted, and a copy of a
   * built-in that has no catalog row is left on disk as it is. Reconcile never replaces the
   * persisted installation baseline.
   */
  private async reconcileLibraryToDb(): Promise<void> {
    const storageRoot = application.getPath('feature.agents.skills')
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(storageRoot, { withFileTypes: true })
    } catch (error) {
      // A whole-root read failure (or a not-yet-created root) is transient — never
      // prune on it, or a hiccup would drop every skill.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn('Failed to scan skill library; skipping DB reconcile', {
          error: error instanceof Error ? error.message : String(error)
        })
      }
      return
    }

    const dbSkills = agentGlobalSkillService.listAll()
    const dbGroups = new Map<string, InstalledSkill[]>()
    for (const skill of dbSkills) {
      const key = normalizeFolderKey(skill.folderName)
      const group = dbGroups.get(key)
      if (group) group.push(skill)
      else dbGroups.set(key, [skill])
    }
    const dbByFolder = new Map(
      [...dbGroups.entries()].flatMap(([key, group]) => (group.length === 1 ? [[key, group[0]] as const] : []))
    )
    const conflictingDbKeys = new Set<string>()
    for (const [folderKey, group] of dbGroups) {
      if (group.length > 1) {
        conflictingDbKeys.add(folderKey)
        logger.warn('Rejected case-colliding skill catalog rows during reconcile', {
          folderKey,
          folderNames: group.map((skill) => skill.folderName)
        })
      }
    }
    const onDisk = new Set<string>()
    // Every skill folder physically enumerated on disk, regardless of whether its descriptor is
    // currently readable. Pruning keys off THIS set, not off a successful descriptor read: an editor
    // saving a SKILL.md atomically briefly removes it (both casings ENOENT), and that transient
    // window must not be mistaken for the skill being deleted — which would delete its
    // catalog row.
    const presentFolders = new Set<string>()
    const directoryGroups = new Map<string, fs.Dirent[]>()
    for (const entry of entries) {
      // Hidden entries (an install's `.<name>.bak` backup, temporary dirs, …) are bookkeeping, never
      // skills — skip them so a backup can't be adopted as a phantom skill.
      if (entry.name.startsWith('.')) continue
      if (entry.isSymbolicLink()) {
        logger.warn('Rejected symlink in managed skill library', { folderName: entry.name })
        try {
          await fs.promises.unlink(path.join(storageRoot, entry.name))
        } catch (error) {
          logger.warn('Failed to remove rejected managed-library symlink', {
            folderName: entry.name,
            error: error instanceof Error ? error.message : String(error)
          })
        }
        continue
      }
      if (!entry.isDirectory()) continue
      const folderKey = normalizeFolderKey(entry.name)
      const group = directoryGroups.get(folderKey)
      if (group) group.push(entry)
      else directoryGroups.set(folderKey, [entry])
    }

    for (const [folderKey, group] of directoryGroups) {
      presentFolders.add(folderKey)
      if (group.length > 1) {
        logger.warn('Rejected case-colliding skill library folders', {
          folderNames: group.map((entry) => entry.name)
        })
        continue
      }
      const [entry] = group
      const dir = path.join(storageRoot, entry.name)
      if (
        !conflictingDbKeys.has(folderKey) &&
        !dbByFolder.has(folderKey) &&
        (await this.hasBuiltinVersionMarker(dir))
      ) {
        // A folder that carries the built-in version marker was published by `syncBuiltinSkill`,
        // so the bundled source owns it. Without a catalog row it is a copy the bundled source no
        // longer publishes, not a user-authored skill: it stays on disk as it is and is not adopted.
        logger.info('Skipped a built-in copy without a catalog row', { folderName: entry.name })
        continue
      }
      // The scanner/parser accept lowercase `skill.md`, but the SDK loads `SKILL.md`, so
      // normalize first — else a lowercase-only skill enters the catalog yet never loads.
      await this.normalizeSkillMdCasing(dir)
      const read = await this.readSkillMdState(dir)
      if (read.status === 'found') {
        onDisk.add(entry.name)
      } else if (read.status === 'error') {
        logger.warn('Skill descriptor unreadable during reconcile; keeping any catalog row', {
          folderName: entry.name
        })
      }
      // 'found' → adopt/refresh below. 'missing'/'error' → present folder with no usable descriptor:
      // not adopted, and the presentFolders guard below keeps any existing row intact.
    }

    for (const folderName of onDisk) {
      const folderKey = normalizeFolderKey(folderName)
      if (conflictingDbKeys.has(folderKey)) continue

      const existing = dbByFolder.get(folderKey)
      if (existing?.source === 'builtin') {
        // Builtins are owned by the bundled source and synchronized before reconcile. Never adopt
        // out-of-band writes as new trusted builtin metadata.
        continue
      }
      let metadata: Awaited<ReturnType<typeof parseSkillMetadata>>
      try {
        metadata = await parseSkillMetadata(path.join(storageRoot, folderName), folderName, 'skills')
      } catch (error) {
        logger.warn('Failed to parse library skill during reconcile; skipping', {
          folderName,
          error: error instanceof Error ? error.message : String(error)
        })
        continue
      }
      if (!metadata) continue
      const tags = metadata.tags ?? []

      if (existing) {
        if (this.hasMetadataChanges(existing, metadata)) {
          agentGlobalSkillService.update(existing.id, {
            name: metadata.name,
            description: metadata.description ?? null,
            author: metadata.author ?? null,
            version: metadata.version ?? null,
            tags
          })
        }
      } else {
        const contentHash = await this.installer.computeContentHash(path.join(storageRoot, folderName))
        agentGlobalSkillService.insert({
          name: metadata.name,
          description: metadata.description ?? null,
          folderName,
          source: 'local',
          sourceUrl: null,
          namespace: null,
          author: metadata.author ?? null,
          version: metadata.version ?? null,
          tags,
          contentHash
        })
        logger.info('Adopted library skill into catalog', { folderName })
      }
    }

    for (const skill of dbSkills) {
      if (skill.source === 'builtin') continue
      // Prune ONLY when the whole folder is gone from disk. A present folder whose descriptor is
      // momentarily missing/unreadable (atomic save, EACCES) keeps its row — see presentFolders.
      if (presentFolders.has(normalizeFolderKey(skill.folderName))) continue
      // Skills can be written to the library outside mutationLock. Recheck the canonical path
      // immediately before deleting so a folder recreated after the initial readdir snapshot keeps
      // its row.
      try {
        await fs.promises.lstat(this.getSkillStoragePath(skill.folderName))
        continue
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn('Failed to verify missing skill folder; keeping catalog row', {
            folderName: skill.folderName,
            error: error instanceof Error ? error.message : String(error)
          })
          continue
        }
      }
      agentGlobalSkillService.deleteById(skill.id)
      logger.info('Pruned skill whose library folder was removed', { folderName: skill.folderName })
    }
  }

  /**
   * Whether a library folder carries the version marker that `syncBuiltinSkill` writes into every
   * folder it publishes. Only the absence of the file answers false; any other read failure is
   * thrown, because an unknown marker state must not decide whether a folder is adopted.
   */
  private async hasBuiltinVersionMarker(dir: string): Promise<boolean> {
    try {
      await fs.promises.access(path.join(dir, BUILTIN_VERSION_FILE))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return false
    }
  }

  /**
   * Read a skill descriptor with a three-state result so a transient read failure is not mistaken
   * for deletion: `found` (content), `missing` (no SKILL.md at all — ENOENT for both casings), or
   * `error` (a descriptor exists but reading it threw — EACCES / EIO / atomic-replace window).
   */
  private async readSkillMdState(
    dir: string
  ): Promise<{ status: 'found'; content: string } | { status: 'missing' } | { status: 'error' }> {
    let sawError = false
    for (const variant of ['SKILL.md', 'skill.md']) {
      try {
        return { status: 'found', content: await fs.promises.readFile(path.join(dir, variant), 'utf-8') }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') sawError = true
      }
    }
    return sawError ? { status: 'error' } : { status: 'missing' }
  }

  /**
   * Normalize a library skill's descriptor to the SDK's expected `SKILL.md` casing. The scanner
   * and parser accept lowercase `skill.md`, but the SDK loads `SKILL.md`, so a lowercase-only
   * skill would enter the catalog yet never load. No-op when an uppercase descriptor already
   * resolves (including on case-insensitive filesystems, where the two names are the same file).
   */
  private async normalizeSkillMdCasing(dir: string): Promise<void> {
    try {
      await fs.promises.access(path.join(dir, 'SKILL.md'))
      return
    } catch {
      // No uppercase descriptor resolves — check for a lowercase one to rename.
    }
    try {
      await fs.promises.access(path.join(dir, 'skill.md'))
    } catch {
      return
    }
    try {
      await fs.promises.rename(path.join(dir, 'skill.md'), path.join(dir, 'SKILL.md'))
      logger.info('Normalized skill descriptor to SKILL.md', { dir })
    } catch (error) {
      logger.warn('Failed to normalize skill descriptor casing', {
        dir,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private computeBuiltinDirectoryHash(skillDir: string): Promise<string> {
    return this.installer.computeContentHash(skillDir, {
      ignoredRelativePaths: [BUILTIN_VERSION_FILE]
    })
  }

  private hasMetadataChanges(skill: InstalledSkill, metadata: Awaited<ReturnType<typeof parseSkillMetadata>>): boolean {
    const tags = metadata.tags ?? []
    return (
      skill.name !== metadata.name ||
      skill.description !== (metadata.description ?? null) ||
      skill.author !== (metadata.author ?? null) ||
      skill.version !== (metadata.version ?? null) ||
      skill.sourceTags.length !== tags.length ||
      skill.sourceTags.some((tag, index) => tag !== tags[index])
    )
  }

  private isLegacySkillsShReinstall(existing: InstalledSkill, sourceUrl: string | null, folderName: string): boolean {
    if (
      existing.source !== 'marketplace' ||
      !existing.sourceUrl ||
      !sourceUrl ||
      isSkillDirectoryContentHash(existing.contentHash)
    ) {
      return false
    }

    const parsed = parseSkillSourceUrl(sourceUrl)
    if (parsed?.sourceRegistry !== 'skills.sh') return false
    const [owner, repo, skillName, ...extraParts] = parsed.installSource.slice('skills.sh:'.length).split('/')
    if (
      !owner ||
      !repo ||
      !skillName ||
      extraParts.length > 0 ||
      normalizeFolderKey(sanitizeFolderName(skillName)) !== normalizeFolderKey(folderName)
    ) {
      return false
    }

    try {
      const legacyUrl = new URL(existing.sourceUrl)
      const [legacyOwner, legacyRepo, ...legacyPath] = legacyUrl.pathname.split('/').filter(Boolean)
      return (
        legacyUrl.protocol === 'https:' &&
        legacyUrl.hostname.toLowerCase() === 'github.com' &&
        !legacyUrl.search &&
        !legacyUrl.hash &&
        legacyPath.length === 0 &&
        legacyOwner?.toLowerCase() === owner.toLowerCase() &&
        legacyRepo?.replace(/\.git$/i, '').toLowerCase() === repo.toLowerCase()
      )
    } catch {
      return false
    }
  }

  private findCatalogSkillCaseInsensitive(folderName: string): InstalledSkill | null {
    const key = normalizeFolderKey(folderName)
    const matches = agentGlobalSkillService.listAll().filter((skill) => normalizeFolderKey(skill.folderName) === key)
    if (matches.length > 1) {
      throw new Error(
        `Multiple catalog skills conflict by case for "${folderName}": ${matches.map((skill) => skill.folderName).join(', ')}`
      )
    }
    return matches[0] ?? null
  }

  private async findStorageFolderCaseInsensitive(folderName: string): Promise<string | null> {
    const storageRoot = application.getPath('feature.agents.skills')
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(storageRoot, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const key = normalizeFolderKey(folderName)
    const matches = entries.filter((entry) => !entry.name.startsWith('.') && normalizeFolderKey(entry.name) === key)
    if (matches.length > 1) {
      throw new Error(
        `Multiple library directories conflict by case for "${folderName}": ${matches.map((entry) => entry.name).join(', ')}`
      )
    }
    return matches[0]?.name ?? null
  }

  /**
   * Atomically publish a bundled skill and synchronize its DB row under the
   * same library mutation lock used by install, uninstall, and reconcile.
   *
   * - If the row exists and files weren't updated, no-ops.
   * - If files were updated, refreshes the metadata row in-place.
   * - If the row is missing (first install), inserts it.
   */
  async syncBuiltinSkill(folderName: string, sourcePath: string, appVersion: string): Promise<boolean> {
    return this.mutationLock.runExclusive(async () => {
      const existing = this.findCatalogSkillCaseInsensitive(folderName)
      if (existing && existing.source !== 'builtin') {
        throw new Error(
          `Folder name "${folderName}" is already used by a ${existing.source} skill; refusing to overwrite it with a builtin.`
        )
      }

      const storageEntry = await this.findStorageFolderCaseInsensitive(folderName)
      const destFolderName = existing?.folderName ?? storageEntry ?? folderName
      const destPath = this.getSkillStoragePath(destFolderName)
      const sourceHash = await this.computeBuiltinDirectoryHash(sourcePath)
      if (!existing && storageEntry) {
        try {
          await fs.promises.access(path.join(destPath, BUILTIN_VERSION_FILE))
          const installedHash = await this.computeBuiltinDirectoryHash(destPath)
          if (installedHash !== sourceHash) {
            throw new Error('content does not match the bundled builtin')
          }
        } catch {
          throw new Error(
            `Folder name "${folderName}" conflicts with an existing user-authored library directory "${storageEntry}".`
          )
        }
      }

      let filesUpdated = true
      try {
        const installedVersion = (await fs.promises.readFile(path.join(destPath, BUILTIN_VERSION_FILE), 'utf-8')).trim()
        const installedHash = await this.computeBuiltinDirectoryHash(destPath)
        filesUpdated = installedVersion !== appVersion || installedHash !== sourceHash
      } catch {
        filesUpdated = true
      }

      if (filesUpdated) {
        await this.installer.install(sourcePath, destPath)
        await fs.promises.writeFile(path.join(destPath, BUILTIN_VERSION_FILE), appVersion, 'utf-8')
      }

      // Builtin contentHash is the trusted install baseline excluding Cherry's version marker.
      if (existing && !filesUpdated && existing.contentHash === sourceHash) {
        return false
      }

      const metadata = await parseSkillMetadata(destPath, folderName, 'skills')
      const tags = metadata.tags ?? []

      if (existing) {
        agentGlobalSkillService.update(existing.id, {
          name: metadata.name,
          description: metadata.description ?? null,
          author: metadata.author ?? null,
          version: metadata.version ?? null,
          tags,
          contentHash: sourceHash
        })
      } else {
        agentGlobalSkillService.insert({
          name: metadata.name,
          description: metadata.description ?? null,
          folderName: destFolderName,
          source: 'builtin',
          sourceUrl: null,
          namespace: null,
          author: metadata.author ?? null,
          version: metadata.version ?? null,
          tags,
          contentHash: sourceHash
        })
      }

      logger.info('Built-in skill synced to DB', { folderName: destFolderName, firstInstall: !existing, filesUpdated })
      return filesUpdated
    })
  }

  private async uninstallLocked(skill: InstalledSkill): Promise<void> {
    const skillPath = this.getSkillStoragePath(skill.folderName)
    await this.installer.uninstall(skillPath)
    agentGlobalSkillService.deleteById(skill.id)
    logger.info('Skill uninstalled', { skillId: skill.id, folderName: skill.folderName })
  }
}

export const skillService = new SkillService()
