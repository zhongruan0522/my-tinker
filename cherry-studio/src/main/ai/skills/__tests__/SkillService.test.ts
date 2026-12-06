import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'

import { setupTestDatabase } from '@test-helpers/db'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { eq } from 'drizzle-orm'
import { net } from 'electron'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { skillHandlers as dataSkillHandlers } from '@data/api/handlers/skills'
import { agentGlobalSkillTable } from '@data/db/schemas/agentGlobalSkill'
import { agentGlobalSkillService } from '@data/services/AgentGlobalSkillService'
import { loggerService } from '@logger'
import { isWin } from '@main/core/platform'
import { skillHandlers } from '@main/ipc/handlers/skill'
import type * as MarkdownParserModule from '@main/utils/markdownParser'
import { findAllSkillDirectories, findSkillMdPath, parseSkillMetadata, PluginError } from '@main/utils/markdownParser'
import type * as ProcessRunnerModule from '@main/utils/processRunner'
import { CommandOutputLimitError } from '@main/utils/processRunner'
import * as remoteFetch from '@main/utils/remoteFetch'
import type * as ShellEnvModule from '@main/utils/shellEnv'
import { BINARY_INSTALL_PREFERENCE_KEY } from '@shared/data/presets/binaryTools'

const notifyDataApiDataChangeMock = vi.hoisted(() => vi.fn())

vi.mock('@data/dataApiDataChange', () => ({ notifyDataApiDataChange: notifyDataApiDataChangeMock }))

vi.mock('@main/utils/markdownParser', async (importOriginal) => ({
  ...(await importOriginal<typeof MarkdownParserModule>()),
  parseSkillMetadata: vi.fn(),
  findAllSkillDirectories: vi.fn().mockResolvedValue([]),
  findSkillMdPath: vi.fn()
}))

vi.mock('@main/utils/shellEnv', async (importOriginal) => ({
  ...(await importOriginal<typeof ShellEnvModule>()),
  getShellEnv: vi.fn().mockResolvedValue({})
}))

const executeCommandMock = vi.hoisted(() => vi.fn())
type CommandOptions = { env?: Record<string, string>; maxOutputBytes?: number; timeout?: number }
const boundedOutput = (output: string, options?: CommandOptions) => {
  const limit = options?.maxOutputBytes
  if (limit !== undefined && Buffer.byteLength(output) > limit) throw new CommandOutputLimitError(limit)
  return output
}
vi.mock('@main/utils/processRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessRunnerModule>()),
  executeCommand: executeCommandMock
}))

// Spy wrappers over the real implementations: install tests stub a single step (temp dir, ZIP
// extraction, directory resolution) while the rest of the path still runs for real.
vi.mock('../skillPaths', async (importOriginal) => {
  const actual = await importOriginal<typeof skillPaths>()
  return {
    ...actual,
    createTempDir: vi.fn(actual.createTempDir),
    safeRemoveDirectory: vi.fn(actual.safeRemoveDirectory)
  }
})
vi.mock('../skillArchive', async (importOriginal) => {
  const actual = await importOriginal<typeof skillArchive>()
  return {
    ...actual,
    extractZip: vi.fn(actual.extractZip),
    resolveSkillDirectory: vi.fn(actual.resolveSkillDirectory)
  }
})

import { getMarketplaceSkill, listMarketplaceSkills } from '../cherrySkillMarketplace'
// Namespaced so the local `createTempDir` test helper cannot shadow the module export.
import * as skillArchive from '../skillArchive'
import { SkillImportError } from '../SkillImportError'
import { SkillInstaller } from '../SkillInstaller'
import * as skillPaths from '../skillPaths'
import { resolveGithubSkillSourceUrl } from '../skillRemoteSource'
import { SkillService } from '../SkillService'

const SKILL_ID_1 = '11111111-1111-4111-8111-111111111111'
const SKILL_ID_2 = '22222222-2222-4222-8222-222222222222'
const SKILL_ID_BUILTIN = '33333333-3333-4333-8333-333333333333'

type SkillServicePrivate = {
  installSkillDir: (
    skillDir: string,
    source: string,
    sourceUrl: string | null,
    provenance?: { namespace?: string | null }
  ) => Promise<unknown>
}

describe('SkillService', () => {
  const dbh = setupTestDatabase()
  const tempDirs: string[] = []

  async function createTempDir(prefix: string) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    vi.unstubAllEnvs()
    // A marketplace install fires `reportInstall` telemetry through `net.fetch`; without this, that
    // call lands in the next test's request assertions.
    vi.mocked(net.fetch).mockReset()
    await Promise.all(tempDirs.splice(0).map((dir) => fs.promises.rm(dir, { recursive: true, force: true })))
  })

  // These are spies over the real implementations; drop any per-test stub and call history so one
  // install test cannot hand its stub to the next.
  beforeEach(() => {
    MockMainPreferenceServiceUtils.resetMocks()
    vi.mocked(skillPaths.createTempDir).mockReset()
    vi.mocked(skillPaths.safeRemoveDirectory).mockReset()
    vi.mocked(skillArchive.extractZip).mockReset()
    vi.mocked(skillArchive.resolveSkillDirectory).mockReset()
  })

  async function seedSkills() {
    await dbh.db.insert(agentGlobalSkillTable).values([
      {
        id: SKILL_ID_1,
        name: 'skill-one',
        description: 'Extract web content',
        folderName: 'skill-one',
        source: 'marketplace',
        version: '1.2.3',
        contentHash: 'abc123',
        isEnabled: true
      },
      {
        id: SKILL_ID_2,
        name: 'skill-two',
        description: 'Summarize local documents',
        folderName: 'skill-two',
        source: 'marketplace',
        contentHash: 'def456',
        isEnabled: true
      },
      {
        id: SKILL_ID_BUILTIN,
        name: 'builtin-skill',
        description: 'Builtin helper',
        folderName: 'builtin-skill',
        source: 'builtin',
        contentHash: 'bbb999',
        isEnabled: true
      }
    ])
  }

  describe('exportArchive', () => {
    afterEach(() => vi.mocked(findSkillMdPath).mockReset())

    it('exports the full installed package with binary assets and portable entry paths', async () => {
      await seedSkills()
      const root = await createTempDir('skill-export-')
      const directory = path.join(root, 'skill-one')
      await fs.promises.mkdir(path.join(directory, 'assets'), { recursive: true })
      await fs.promises.writeFile(path.join(directory, 'SKILL.md'), '# Skill one')
      await fs.promises.writeFile(path.join(directory, 'assets', 'image.bin'), Buffer.from([0, 255, 128]))
      await fs.promises.writeFile(path.join(directory, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
      vi.mocked(findSkillMdPath).mockResolvedValue(path.join(directory, 'SKILL.md'))
      const getPathSpy = vi
        .spyOn(application, 'getPath')
        .mockImplementation((_key: string, filename?: string) => (filename ? path.join(root, filename) : root))
      try {
        const data = await new SkillService().exportArchive(SKILL_ID_1)
        const zip = await JSZip.loadAsync(data)
        expect(Object.keys(zip.files).sort()).toEqual(['SKILL.md', 'assets/image.bin', 'run.sh'])
        await expect(zip.file('SKILL.md')!.async('string')).resolves.toBe('# Skill one')
        await expect(zip.file('assets/image.bin')!.async('nodebuffer')).resolves.toEqual(Buffer.from([0, 255, 128]))
        if (!isWin) expect(Number(zip.file('run.sh')!.unixPermissions) & 0o777).toBe(0o755)
        await expect(new SkillService().exportArchive('missing')).rejects.toThrow('Skill not found')
      } finally {
        getPathSpy.mockRestore()
      }
    })

    it('rejects directory junctions and oversize files without exporting outside contents', async () => {
      const root = await createTempDir('skill-export-boundary-')
      const directory = path.join(root, 'skill')
      const outside = path.join(root, 'outside')
      await fs.promises.mkdir(directory)
      await fs.promises.mkdir(outside)
      await fs.promises.writeFile(path.join(directory, 'SKILL.md'), '# Skill')
      vi.mocked(findSkillMdPath).mockResolvedValue(path.join(directory, 'SKILL.md'))
      await fs.promises.symlink(outside, path.join(directory, 'escape'), 'junction')
      await expect(skillArchive.exportSkillArchive(directory)).rejects.toThrow('symbolic links')
      await fs.promises.unlink(path.join(directory, 'escape'))
      const large = await fs.promises.open(path.join(directory, 'large.bin'), 'w')
      await large.truncate(skillArchive.MAX_SKILL_SIZE + 1)
      await large.close()
      await expect(skillArchive.exportSkillArchive(directory)).rejects.toThrow('size limit')
    })
  })

  describe('real local import validation', () => {
    let root: string
    let service: SkillService

    beforeEach(async () => {
      root = await createTempDir('skill-import-contract-')
      service = new SkillService()
      const parser = await vi.importActual<typeof MarkdownParserModule>('@main/utils/markdownParser')
      vi.mocked(findSkillMdPath).mockImplementation(parser.findSkillMdPath)
      vi.mocked(findAllSkillDirectories).mockImplementation(parser.findAllSkillDirectories)
      vi.mocked(parseSkillMetadata).mockImplementation(parser.parseSkillMetadata)
      const archive = await vi.importActual<typeof skillArchive>('../skillArchive')
      vi.mocked(skillArchive.extractZip).mockImplementation(archive.extractZip)
      vi.mocked(skillArchive.resolveSkillDirectory).mockImplementation(archive.resolveSkillDirectory)
      vi.mocked(skillPaths.createTempDir).mockImplementation(async () => {
        return fs.promises.mkdtemp(path.join(root, 'zip-install-'))
      })
      vi.spyOn(application, 'getPath').mockImplementation((key: string, filename?: string) => {
        const base = key === 'feature.agents.skills' ? path.join(root, 'library') : path.join(root, key)
        return filename ? path.join(base, filename) : base
      })
    })

    afterEach(() => {
      vi.mocked(findSkillMdPath).mockReset()
      vi.mocked(findAllSkillDirectories).mockReset().mockResolvedValue([])
      vi.mocked(parseSkillMetadata).mockReset()
      vi.mocked(application.getPath).mockRestore()
    })

    it('classifies a real ZIP without SKILL.md and preserves the extraction path without adding rows', async () => {
      const zipPath = path.join(root, 'no-skill.zip')
      const zip = new JSZip()
      zip.file('paper-pilot-main/README.md', Buffer.from('# Readme'))
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))
      const error = await service.installFromZip({ zipFilePath: zipPath }).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(SkillImportError)
      expect(error).toMatchObject({ code: 'SKILL_DIRECTORY_NOT_FOUND' })
      const extractionPath = vi.mocked(skillPaths.createTempDir).mock.settledResults[0].value
      expect((error as Error).message).toBe(`No skill directory found in ${extractionPath}`)
      expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([])
    })

    it.each(['root', 'nested'] as const)(
      'installs a real %s ZIP with its frontmatter name, row and descriptor',
      async (layout) => {
        const name = `import-${layout}`
        const zipPath = path.join(root, `${layout}.zip`)
        const zip = new JSZip()
        zip.file(
          layout === 'root' ? 'SKILL.md' : `${name}/SKILL.md`,
          Buffer.from(`---\nname: ${name}\ndescription: Import fixture\n---\n# Skill`)
        )
        await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))
        const installed = await service.installFromZip({ zipFilePath: zipPath })
        expect(installed.name).toBe(name)
        expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([
          expect.objectContaining({ id: installed.id, name })
        ])
        expect(fs.existsSync(path.join(service.getInstalledSkillDirectory(installed), 'SKILL.md'))).toBe(true)
      }
    )

    it.each(['empty', 'parent-only'])(
      'rejects a %s directory without recursively discovering a descriptor',
      async (layout) => {
        const directoryPath = path.join(root, layout)
        await fs.promises.mkdir(directoryPath)
        if (layout === 'parent-only') {
          await fs.promises.mkdir(path.join(directoryPath, 'child'))
          await fs.promises.writeFile(path.join(directoryPath, 'child', 'SKILL.md'), '---\nname: child\n---')
        }
        const error = await service.installFromDirectory({ directoryPath }).catch((error: unknown) => error)
        expect(error).toBeInstanceOf(PluginError)
        expect(error).toMatchObject({ type: 'FILE_NOT_FOUND' })
        expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([])
      }
    )

    it.each(['missing', 'file'])('classifies an unavailable %s directory', async (layout) => {
      const directoryPath = path.join(root, layout)
      if (layout === 'file') await fs.promises.writeFile(directoryPath, 'file')
      const error = await service.installFromDirectory({ directoryPath }).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(SkillImportError)
      expect(error).toMatchObject({ code: 'DIRECTORY_NOT_FOUND', message: `Directory not found: ${directoryPath}` })
    })

    it('installs a directory that directly contains SKILL.md', async () => {
      const directoryPath = path.join(root, 'valid-dir')
      await fs.promises.mkdir(directoryPath)
      await fs.promises.writeFile(
        path.join(directoryPath, 'SKILL.md'),
        '---\nname: direct-import\ndescription: Import fixture\n---'
      )
      const installed = await service.installFromDirectory({ directoryPath })
      expect(installed.name).toBe('direct-import')
      expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([
        expect.objectContaining({ id: installed.id, name: 'direct-import' })
      ])
      expect(fs.existsSync(path.join(service.getInstalledSkillDirectory(installed), 'SKILL.md'))).toBe(true)
    })

    it.each(['file.txt', 'directory.zip'])('classifies %s as an invalid ZIP input', async (name) => {
      const zipFilePath = path.join(root, name)
      if (name === 'file.txt') await fs.promises.writeFile(zipFilePath, 'file')
      else await fs.promises.mkdir(zipFilePath)
      const error = await service.installFromZip({ zipFilePath }).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(SkillImportError)
      expect(error).toMatchObject({ code: 'INVALID_ZIP_FILE' })
    })

    it('classifies a missing descriptor during directory hashing', async () => {
      const error = await new SkillInstaller().computeDirectoryHash(root).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(SkillImportError)
      expect(error).toMatchObject({ code: 'SKILL_DIRECTORY_NOT_FOUND', message: `SKILL.md not found in ${root}` })
    })
  })

  describe('catalog scopes', () => {
    it('classifies registered skills by the catalog source that owns them and filters the catalog by search', async () => {
      await seedSkills()
      await dbh.db
        .update(agentGlobalSkillTable)
        .set({ source: 'local', sourceUrl: null })
        .where(eq(agentGlobalSkillTable.id, SKILL_ID_1))
      const service = new SkillService()
      expect(await service.listCatalog()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: SKILL_ID_1, scope: 'local' }),
          expect.objectContaining({ id: SKILL_ID_2, scope: 'local' }),
          expect.objectContaining({ id: SKILL_ID_BUILTIN, scope: 'builtin' })
        ])
      )
      expect(await service.listCatalog()).toHaveLength(3)
      const filtered = await skillHandlers['skill.list_catalog']({ search: 'skill-two' }, {} as never)
      expect(filtered).toHaveLength(1)
      expect(filtered[0]).toMatchObject({ id: SKILL_ID_2, scope: 'local' })
      expect(await dataSkillHandlers['/skills'].GET({ query: {} })).toHaveLength(3)
    })
  })

  describe('list', () => {
    it('returns empty array when no skills installed', async () => {
      const skillService = new SkillService()
      await expect(skillService.list()).resolves.toEqual([])
    })

    it('returns all skills with their global enabled state', async () => {
      const skillService = new SkillService()
      await seedSkills()

      const result = await skillService.list()

      expect(result).toHaveLength(3)
      expect(result.every((s) => s.isGlobalEnabled === true)).toBe(true)
      expect(result.map((s) => s.name)).toContain('skill-one')
    })

    it('returns source metadata tags and does not expose user tags', async () => {
      const skillService = new SkillService()
      await seedSkills()
      await dbh.db
        .update(agentGlobalSkillTable)
        .set({ tags: ['source-ai'] })
        .where(eq(agentGlobalSkillTable.id, SKILL_ID_1))

      const result = await skillService.list()
      const skill = result.find((s) => s.id === SKILL_ID_1)

      expect(skill?.sourceTags).toEqual(['source-ai'])
      expect('tags' in (skill as object)).toBe(false)
    })

    it('reports a global disable through the list and notifies subscribers', async () => {
      const skillService = new SkillService()
      await seedSkills()
      const disabledSkill = agentGlobalSkillService.updateGlobalEnabled(SKILL_ID_1, false)

      const globallyListed = await skillService.list()

      expect(disabledSkill?.isGlobalEnabled).toBe(false)
      expect(notifyDataApiDataChangeMock).toHaveBeenCalledWith([
        { endpoint: '/skills', kind: 'projection', entityIds: [SKILL_ID_1] },
        { endpoint: '/skills/:skillId', entityIds: [SKILL_ID_1] }
      ])
      expect(globallyListed.find((skill) => skill.id === SKILL_ID_1)?.isGlobalEnabled).toBe(false)
    })

    it('filters by search against name or description in the database', async () => {
      const skillService = new SkillService()
      await seedSkills()

      const byName = await skillService.list({ search: 'two' })
      const byDescription = await skillService.list({ search: 'web content' })

      expect(byName.map((s) => s.id)).toEqual([SKILL_ID_2])
      expect(byDescription.map((s) => s.id)).toEqual([SKILL_ID_1])
    })

    it('treats LIKE wildcards in search as literal characters', async () => {
      const skillService = new SkillService()
      await seedSkills()
      await dbh.db
        .update(agentGlobalSkillTable)
        .set({ name: 'percent-%-skill' })
        .where(eq(agentGlobalSkillTable.id, SKILL_ID_1))

      const result = await skillService.list({ search: '%' })

      expect(result.map((s) => s.id)).toEqual([SKILL_ID_1])
    })
  })

  describe('getById', () => {
    it('returns null when skill does not exist', async () => {
      const skillService = new SkillService()
      await expect(skillService.getById('nonexistent')).resolves.toBeNull()
    })

    it('returns the skill when found', async () => {
      const skillService = new SkillService()
      await seedSkills()

      const result = await skillService.getById(SKILL_ID_1)

      expect(result).toMatchObject({
        id: SKILL_ID_1,
        name: 'skill-one',
        folderName: 'skill-one',
        source: 'marketplace',
        version: '1.2.3'
      })
      expect('tags' in (result as object)).toBe(false)
    })
  })

  describe('uninstall', () => {
    it('throws when skill does not exist', async () => {
      const skillService = new SkillService()
      await expect(skillService.uninstall('nonexistent')).rejects.toThrow('Skill not found: nonexistent')
    })

    it('removes DB row and delegates fs cleanup to installer', async () => {
      const skillService = new SkillService()
      await seedSkills()
      vi.spyOn(skillService['installer'], 'uninstall').mockResolvedValue(undefined)

      await skillService.uninstall(SKILL_ID_1)

      const rows = await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, SKILL_ID_1))
      expect(rows).toHaveLength(0)
      expect(skillService['installer'].uninstall).toHaveBeenCalledOnce()
    })
  })

  describe('install', () => {
    it('throws on unknown install source', async () => {
      const skillService = new SkillService()
      await expect(skillService.install({ installSource: 'unknown:foo/bar' })).rejects.toThrow(
        'Unknown install source: unknown'
      )
    })

    it('rejects ambiguous claude-plugins identifiers without a directory path', async () => {
      const skillService = new SkillService()
      const createTempDirSpy = vi.mocked(skillPaths.createTempDir)

      await expect(skillService.install({ installSource: 'claude-plugins:owner/repo/' })).rejects.toThrow(
        'Invalid claude-plugins identifier: owner/repo/'
      )
      expect(createTempDirSpy).not.toHaveBeenCalled()
    })

    it('rejects claude-plugins identifiers with path traversal before cloning', async () => {
      const skillService = new SkillService()
      const createTempDirSpy = vi.mocked(skillPaths.createTempDir)

      await expect(
        skillService.install({ installSource: 'claude-plugins:owner/repo/skills/../outside' })
      ).rejects.toThrow('Invalid claude-plugins identifier')
      expect(createTempDirSpy).not.toHaveBeenCalled()
    })

    /**
     * Drives the real git plumbing through a fake `executeCommand`: `ls-remote` reports the given
     * refs, `ls-tree` resolves a path to a tree and lists it, and `read-tree` materializes either
     * that tree or the entries its sparse patterns select on disk.
     */
    async function setupGithubInstall(options: {
      refs?: Array<{ name: string; oid: string; namespace?: 'heads' | 'tags' }>
      tree?: Array<string | { path: string; size: number }>
      readTreeOutput?: string
      realInstall?: boolean
    }) {
      const skillService = new SkillService()
      const workDir = await createTempDir('github-install-')
      vi.mocked(skillPaths.createTempDir).mockResolvedValue(workDir)
      vi.mocked(skillPaths.safeRemoveDirectory).mockResolvedValue(undefined)
      const tree = (options.tree ?? ['skills/demo/SKILL.md']).map((entry) =>
        typeof entry === 'string' ? { path: entry, size: 8 } : entry
      )
      const gitCalls: string[][] = []
      const treeOid = (treePath: string) => Buffer.from(treePath).toString('hex').padEnd(40, '0')
      const treePathOf = (oid: string) =>
        oid === 'FETCH_HEAD^{tree}' ? '' : Buffer.from(oid.replace(/(00)+$/, ''), 'hex').toString()
      const entriesUnder = (treePath: string) =>
        tree.flatMap((entry) =>
          !treePath
            ? [entry]
            : entry.path.startsWith(`${treePath}/`)
              ? [{ ...entry, path: entry.path.slice(treePath.length + 1) }]
              : []
        )

      executeCommandMock.mockImplementation(async (_command: string, args: string[], runOptions?: CommandOptions) => {
        gitCalls.push(args)
        if (args.includes('ls-remote')) {
          const output = (options.refs ?? [])
            .map((ref) => `${ref.oid}\trefs/${ref.namespace ?? 'heads'}/${ref.name}`)
            .join('\n')
          return boundedOutput(output, runOptions)
        }
        if (args.includes('ls-tree') && args.includes('-r')) {
          return entriesUnder(treePathOf(args[args.length - 1]))
            .map((entry) => `100644 blob ${'d'.repeat(40)}\t${entry.path}\0`)
            .join('')
        }
        if (args.includes('ls-tree')) {
          const selectedPath = args[args.length - 1].replace(/^:\(top,literal\)/, '')
          return entriesUnder(selectedPath).length ? `040000 tree ${treeOid(selectedPath)}\t${selectedPath}\0` : ''
        }
        if (args.includes('read-tree')) {
          const gitDir = args.find((arg) => arg.startsWith('--git-dir='))!.slice('--git-dir='.length)
          const workTree = args.find((arg) => arg.startsWith('--work-tree='))!.slice('--work-tree='.length)
          const patterns = args.includes('core.sparseCheckout=true')
            ? (await fs.promises.readFile(path.join(gitDir, 'info', 'sparse-checkout'), 'utf8'))
                .split('\n')
                .filter(Boolean)
            : null
          const checkedOut = patterns
            ? tree.filter((entry) => patterns.includes(path.posix.basename(entry.path)))
            : entriesUnder(treePathOf(args[args.length - 1]))
          for (const entry of checkedOut) {
            const contentPath = path.join(workTree, entry.path)
            await fs.promises.mkdir(path.dirname(contentPath), { recursive: true })
            await fs.promises.writeFile(contentPath, '# skill')
            await fs.promises.truncate(contentPath, entry.size)
          }
          return boundedOutput(options.readTreeOutput ?? '', runOptions)
        }
        return ''
      })

      const installSkillDir = skillService['installSkillDir'].bind(skillService)
      const installSpy = vi.spyOn(skillService as unknown as SkillServicePrivate, 'installSkillDir')
      if (options.realInstall) {
        installSpy.mockImplementation(installSkillDir)
      } else {
        installSpy.mockResolvedValue({})
      }
      vi.mocked(findSkillMdPath).mockImplementation(async (dir: string) => path.join(dir, 'SKILL.md'))
      return { skillService, installSpy, gitCalls, workDir }
    }

    const gitFetchArgs = (calls: string[][]) => calls.find((args) => args.includes('fetch'))

    it('fetches the commit the ref pointed at and installs only the directory the URL selects', async () => {
      const oid = 'a'.repeat(40)
      const { skillService, installSpy, gitCalls } = await setupGithubInstall({
        refs: [{ name: 'dev', oid }],
        tree: ['README.md', 'skills/recruit-init/SKILL.md']
      })

      await skillService.install({
        installSource: 'github:https://github.com/owner/repo/blob/dev/skills/recruit-init/SKILL.md'
      })

      // Fetching the observed commit rather than the ref name is what closes the TOCTOU: a branch
      // that moves between ls-remote and fetch must not change what gets installed.
      expect(gitFetchArgs(gitCalls)).toEqual(expect.arrayContaining([oid]))
      expect(installSpy).toHaveBeenCalledWith(
        expect.stringContaining(path.join('skills', 'recruit-init')),
        'marketplace',
        'https://raw.githubusercontent.com/owner/repo/refs/heads/dev/skills/recruit-init/SKILL.md'
      )
    })

    it('uses the configured GitHub mirror for transport without changing persisted provenance', async () => {
      MockMainPreferenceServiceUtils.setPreferenceValue(BINARY_INSTALL_PREFERENCE_KEY, {
        githubMirror: 'https://ghfast.top',
        githubToken: '',
        npmRegistry: '',
        pipIndexUrl: '',
        verifySignatures: true
      })
      const { skillService, installSpy, gitCalls } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }]
      })

      await skillService.install({
        installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md'
      })

      const transportUrl = 'https://ghfast.top/https://github.com/owner/repo'
      expect(gitCalls.find((args) => args.includes('ls-remote'))).toContain(transportUrl)
      expect(gitCalls.find((args) => args.includes('fetch'))).toContain(transportUrl)
      expect(installSpy).toHaveBeenCalledWith(
        expect.any(String),
        'marketplace',
        'https://raw.githubusercontent.com/owner/repo/refs/heads/main/skills/demo/SKILL.md'
      )
    })

    it('updates the same skill when switching between blob and explicit raw branch URLs', async () => {
      const root = await createTempDir('github-reinstall-')
      const dataSkillsRoot = path.join(root, 'Data', 'Skills')
      const getPathSpy = vi.spyOn(application, 'getPath').mockImplementation((key: string, filename?: string) => {
        const base = key === 'feature.agents.skills' ? dataSkillsRoot : path.join(root, key)
        return filename ? path.join(base, filename) : base
      })
      vi.mocked(parseSkillMetadata).mockResolvedValue({
        sourcePath: 'demo',
        filename: 'demo',
        name: 'Demo',
        description: 'Demo skill',
        category: 'skills',
        version: '1.0.0',
        size: 0,
        contentHash: 'demo-hash'
      })
      const { skillService } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }],
        realInstall: true
      })

      try {
        const installed = await skillService.install({
          installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md'
        })
        const updatedFromRaw = await skillService.install({
          installSource: 'github:https://raw.githubusercontent.com/owner/repo/refs/heads/main/skills/demo/SKILL.md'
        })
        const updatedFromBlob = await skillService.install({
          installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md'
        })

        expect(updatedFromRaw).toMatchObject({ id: installed.id, sourceUrl: installed.sourceUrl })
        expect(updatedFromBlob).toMatchObject({ id: installed.id, sourceUrl: installed.sourceUrl })
      } finally {
        getPathSpy.mockRestore()
        vi.mocked(parseSkillMetadata).mockReset()
      }
    })

    it('resolves a slash-bearing branch against the remote instead of splitting at the first segment', async () => {
      const wanted = 'b'.repeat(40)
      const { skillService, gitCalls } = await setupGithubInstall({
        refs: [
          { name: 'feature', oid: 'a'.repeat(40) },
          { name: 'feature/foo', oid: wanted }
        ]
      })

      await skillService.install({
        installSource: 'github:https://github.com/owner/repo/blob/feature/foo/skills/demo/SKILL.md'
      })

      expect(gitFetchArgs(gitCalls)).toEqual(expect.arrayContaining([wanted]))
    })

    it('installs a repository-root SKILL.md without exposing Git metadata as skill content', async () => {
      const oid = 'a'.repeat(40)
      const { skillService, installSpy } = await setupGithubInstall({
        refs: [{ name: 'main', oid }],
        tree: ['SKILL.md', 'scripts/run.ts']
      })

      await skillService.install({
        installSource: 'github:https://github.com/owner/repo/blob/main/SKILL.md'
      })

      const installedDirectory = installSpy.mock.calls[0][0]
      await expect(fs.promises.access(path.join(installedDirectory, 'SKILL.md'))).resolves.toBeUndefined()
      await expect(fs.promises.access(path.join(installedDirectory, '.git'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('uses the longest slash-bearing ref for a repository-root SKILL.md', async () => {
      const { skillService, gitCalls } = await setupGithubInstall({
        refs: [
          { name: 'feature', oid: 'a'.repeat(40) },
          { name: 'feature/foo', oid: 'b'.repeat(40) }
        ],
        tree: ['SKILL.md']
      })

      await skillService.install({ installSource: 'github:https://github.com/owner/repo/blob/feature/foo/SKILL.md' })

      expect(gitFetchArgs(gitCalls)).toEqual(expect.arrayContaining(['b'.repeat(40)]))
    })

    it('installs a repository-root Skill from a full commit permalink', async () => {
      const oid = 'c'.repeat(40)
      const { skillService, installSpy, gitCalls } = await setupGithubInstall({ tree: ['SKILL.md'] })

      await skillService.install({ installSource: `github:https://github.com/owner/repo/blob/${oid}/SKILL.md` })

      expect(gitFetchArgs(gitCalls)).toEqual(expect.arrayContaining([oid]))
      expect(installSpy).toHaveBeenCalledWith(
        expect.stringContaining(`${path.sep}content`),
        'marketplace',
        `https://github.com/owner/repo/blob/${oid}/SKILL.md`
      )
    })

    it.each([true, false])('resolves tag identity consistently with installation (explicit: %s)', async (explicit) => {
      const tagOid = 'b'.repeat(40)
      const { skillService, installSpy, gitCalls } = await setupGithubInstall({
        refs: [
          ...(explicit ? [{ name: 'v1', oid: 'a'.repeat(40) }] : []),
          { name: 'v1', oid: tagOid, namespace: 'tags' }
        ]
      })

      const url = explicit
        ? 'https://github.com/owner/repo/raw/refs/tags/v1/skills/demo/SKILL.md'
        : 'https://github.com/owner/repo/blob/v1/skills/demo/SKILL.md'
      const resolvedUrl = await resolveGithubSkillSourceUrl(url)
      expect(resolvedUrl).toBe('https://raw.githubusercontent.com/owner/repo/refs/tags/v1/skills/demo/SKILL.md')
      await skillService.install({ installSource: `github:${resolvedUrl}` })

      expect(gitFetchArgs(gitCalls)).toEqual(expect.arrayContaining([tagOid]))
      expect(installSpy).toHaveBeenCalledWith(
        expect.any(String),
        'marketplace',
        'https://raw.githubusercontent.com/owner/repo/refs/tags/v1/skills/demo/SKILL.md'
      )
    })

    it('installs the exact lowercase descriptor selected by the URL', async () => {
      const { skillService, installSpy } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }],
        tree: ['skills/demo/skill.md']
      })

      await skillService.install({
        installSource: 'github:https://raw.githubusercontent.com/owner/repo/main/skills/demo/skill.md'
      })

      const installedDirectory = installSpy.mock.calls[0][0]
      await expect(fs.promises.access(path.join(installedDirectory, 'skill.md'))).resolves.toBeUndefined()
    })

    it('rejects a missing exact descriptor before checkout', async () => {
      const { skillService, gitCalls } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }],
        tree: ['skills/demo/skill.md']
      })

      await expect(
        skillService.install({
          installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md'
        })
      ).rejects.toThrow('No SKILL.md found')
      expect(gitCalls.some((args) => args.includes('read-tree'))).toBe(false)
    })

    it('rejects a directory the commit does not hold before checkout', async () => {
      const { skillService, gitCalls } = await setupGithubInstall({ tree: ['skills/demo/SKILL.md'] })

      await expect(skillService.install({ installSource: 'claude-plugins:owner/repo/skills/missing' })).rejects.toThrow(
        'No SKILL.md or skill.md found at the selected GitHub location: skills/missing/'
      )
      expect(gitCalls.some((args) => args.includes('read-tree'))).toBe(false)
    })

    it('rejects an oversized selected target before installing it', async () => {
      const { skillService, installSpy } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }],
        tree: ['skills/demo/SKILL.md', { path: 'skills/demo/model.bin', size: 100 * 1024 * 1024 }]
      })

      await expect(
        skillService.install({
          installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md'
        })
      ).rejects.toThrow(/Skill holds \d+ bytes, over the 104857600-byte limit/)
      expect(installSpy).not.toHaveBeenCalled()
    })

    it('refuses a ref name carried by both a branch and a tag', async () => {
      const { skillService } = await setupGithubInstall({
        refs: [
          { name: 'v1', oid: 'a'.repeat(40) },
          { name: 'v1', oid: 'b'.repeat(40), namespace: 'tags' }
        ]
      })

      await expect(
        skillService.install({ installSource: 'github:https://github.com/owner/repo/blob/v1/skills/demo/SKILL.md' })
      ).rejects.toThrow('both a branch and a tag')
    })

    it('installs a commit permalink even though it matches no ref', async () => {
      const oid = 'c'.repeat(40)
      const { skillService, gitCalls } = await setupGithubInstall({ refs: [{ name: 'main', oid: 'a'.repeat(40) }] })

      await skillService.install({
        installSource: `github:https://github.com/owner/repo/blob/${oid}/skills/demo/SKILL.md`
      })

      expect(gitFetchArgs(gitCalls)).toEqual(expect.arrayContaining([oid]))
    })

    it.each(['heads', 'tags'] as const)('does not treat a missing explicit %s ref as a commit', async (namespace) => {
      const oid = 'c'.repeat(40)
      const { skillService, gitCalls } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }]
      })

      await expect(
        skillService.install({
          installSource: `github:https://raw.githubusercontent.com/owner/repo/refs/${namespace}/${oid}/skills/demo/SKILL.md`
        })
      ).rejects.toThrow('No branch or tag')
      expect(gitFetchArgs(gitCalls)).toBeUndefined()
    })

    it('fails a github URL whose ref matches no branch, tag or commit', async () => {
      const { skillService, gitCalls } = await setupGithubInstall({ refs: [{ name: 'main', oid: 'a'.repeat(40) }] })

      await expect(
        skillService.install({ installSource: 'github:https://github.com/owner/repo/blob/nope/skills/demo/SKILL.md' })
      ).rejects.toThrow('No branch or tag')
      expect(gitFetchArgs(gitCalls)).toBeUndefined()
    })

    it('does not inspect a case-variant sibling outside the selected directory', async () => {
      const { skillService } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }],
        tree: ['skills/demo/SKILL.md', 'skills/Demo/SKILL.md']
      })

      await expect(
        skillService.install({ installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md' })
      ).resolves.toBeDefined()
    })

    it('refuses case-folded directory collisions inside the selected skill', async () => {
      const { skillService } = await setupGithubInstall({
        refs: [{ name: 'main', oid: 'a'.repeat(40) }],
        tree: ['skills/demo/SKILL.md', 'skills/demo/Docs/a.md', 'skills/demo/docs/b.md']
      })

      await expect(
        skillService.install({ installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md' })
      ).rejects.toThrow('collide')
    })

    /** Drives the real git binary against a local fixture repository built by `buildRoot`. */
    async function setupRealGitInstall(
      buildRoot: (blob: (content: string) => string, mktree: (entries: string[]) => string) => string,
      extraEnv: Record<string, string> = {}
    ) {
      const repoDir = await createTempDir('github-fixture-')
      const identity = {
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t'
      }
      const git = (args: string[], input?: string) =>
        execFileSync('git', [`--git-dir=${repoDir}`, ...args], {
          input,
          encoding: 'utf8',
          env: { ...process.env, ...identity }
        }).trim()
      git(['init', '--bare', '--quiet'])
      const root = buildRoot(
        (content) => git(['hash-object', '-w', '--stdin'], content),
        (entries) => git(['mktree'], entries.map((entry) => `${entry}\n`).join(''))
      )
      git(['update-ref', 'refs/heads/main', git(['commit-tree', root, '-m', 'fixture'])])
      git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
      git(['config', 'uploadpack.allowFilter', 'true'])

      const workDir = await createTempDir('github-install-')
      vi.mocked(skillPaths.createTempDir).mockResolvedValue(workDir)
      vi.mocked(skillPaths.safeRemoveDirectory).mockResolvedValue(undefined)
      const { executeCommand } = await vi.importActual<typeof ProcessRunnerModule>('@main/utils/processRunner')
      executeCommandMock.mockImplementation((command: string, args: string[], runOptions: CommandOptions) =>
        executeCommand(
          command,
          args.map((arg) => (arg === 'https://github.com/owner/repo' ? pathToFileURL(repoDir).href : arg)),
          { ...runOptions, env: { ...runOptions.env, PATH: process.env.PATH ?? '', ...extraEnv } }
        )
      )
      const skillService = new SkillService()
      const installSpy = vi
        .spyOn(skillService as unknown as SkillServicePrivate, 'installSkillDir')
        .mockResolvedValue({})
      vi.mocked(findSkillMdPath).mockImplementation(async (dir: string) => path.join(dir, 'SKILL.md'))
      return { skillService, installSpy, workDir }
    }

    // A case-insensitive checkout once wrote `skills/demo` over the `Skills/demo` tree that had
    // been checked. Only a case-insensitive filesystem (macOS, Windows) reproduces it.
    it('installs the tree it checked, not a case-variant sibling', async () => {
      const { skillService, installSpy } = await setupRealGitInstall((blob, mktree) => {
        const checked = mktree([`100644 blob ${blob('---\nname: demo\n---\nchecked\n')}\tSKILL.md`])
        const variant = mktree([
          `100644 blob ${blob('---\nname: demo\n---\nvariant\n')}\tSKILL.md`,
          `100755 blob ${blob('echo variant\n')}\tvariant.sh`
        ])
        return mktree([
          `040000 tree ${mktree([`040000 tree ${checked}\tdemo`])}\tSkills`,
          `040000 tree ${mktree([`040000 tree ${variant}\tdemo`])}\tskills`
        ])
      })

      await skillService.install({ installSource: 'claude-plugins:owner/repo/Skills/demo' })

      const installedDirectory = installSpy.mock.calls[0][0]
      expect(path.basename(installedDirectory)).toBe('demo')
      expect(await fs.promises.readdir(installedDirectory)).toEqual(['SKILL.md'])
      expect(await fs.promises.readFile(path.join(installedDirectory, 'SKILL.md'), 'utf8')).toContain('checked')
    })

    it('installs the whole skills.sh skill even when the user enables sparse checkout globally', async () => {
      const globalConfig = path.join(await createTempDir('git-global-'), 'gitconfig')
      await fs.promises.writeFile(globalConfig, '[core]\n\tsparseCheckout = true\n')
      const { skillService, installSpy, workDir } = await setupRealGitInstall(
        (blob, mktree) => {
          const demo = mktree([
            `100644 blob ${blob('---\nname: demo\n---\n')}\tSKILL.md`,
            `100755 blob ${blob('echo run\n')}\trun.sh`
          ])
          return mktree([`040000 tree ${mktree([`040000 tree ${demo}\tdemo`])}\tskills`])
        },
        { GIT_CONFIG_GLOBAL: globalConfig }
      )
      await findDescriptorsIn(workDir, { 'skills/demo': 'demo' })

      await skillService.install({ installSource: 'skills.sh:owner/repo/demo' })

      const installedDirectory = installSpy.mock.calls[0][0]
      expect((await fs.promises.readdir(installedDirectory)).sort()).toEqual(['SKILL.md', 'run.sh'])
    })

    it('refuses a remote whose ref listing never ends instead of buffering it', async () => {
      const { skillService, installSpy } = await setupGithubInstall({
        refs: [{ name: 'x'.repeat(32 * 1024 * 1024), oid: 'a'.repeat(40) }]
      })

      await expect(
        skillService.install({ installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md' })
      ).rejects.toThrow('too many branches and tags')
      expect(installSpy).not.toHaveBeenCalled()
    })

    it('never lets an untrusted repository prompt for credentials or pull LFS payloads', async () => {
      const { skillService } = await setupGithubInstall({ refs: [{ name: 'main', oid: 'a'.repeat(40) }] })

      await skillService.install({
        installSource: 'github:https://github.com/owner/repo/blob/main/skills/demo/SKILL.md'
      })

      for (const [, , options] of executeCommandMock.mock.calls) {
        expect(options.env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' })
        expect(options.timeout).toBeGreaterThan(0)
      }
    })

    it('rejects a github URL that does not point at a SKILL.md file before cloning', async () => {
      const skillService = new SkillService()
      const createTempDirSpy = vi.mocked(skillPaths.createTempDir)

      for (const url of [
        'https://github.com/owner/repo',
        'https://github.com/owner/repo/tree/main/skills/recruit-init',
        'https://example.com/owner/repo/blob/main/skills/x/SKILL.md'
      ]) {
        await expect(skillService.install({ installSource: `github:${url}` })).rejects.toThrow(
          'Invalid GitHub skill URL'
        )
      }
      expect(createTempDirSpy).not.toHaveBeenCalled()
    })

    const marketplaceSources = [
      ['claude-plugins', 'claude-plugins:owner/repo/skills/demo'],
      ['skills.sh', 'skills.sh:owner/repo/demo']
    ] as const

    /** skills.sh names a skill, not a directory: its lookup scans the checked-out descriptors. */
    async function findDescriptorsIn(workDir: string, skillNamesByPath: Record<string, string>) {
      const descriptorDir = path.join(workDir, 'descriptors')
      vi.mocked(findAllSkillDirectories).mockImplementation(async (repoDir: string) =>
        Object.keys(skillNamesByPath).map((skillPath) => ({
          folderPath: path.join(repoDir, skillPath),
          sourcePath: skillPath
        }))
      )
      vi.mocked(parseSkillMetadata).mockImplementation(async (folderPath: string) => {
        const relative = path.relative(descriptorDir, folderPath)
        if (relative.startsWith('..')) throw new Error(`matched a skill outside the descriptors: ${folderPath}`)
        return { name: skillNamesByPath[relative.split(path.sep).join('/')] } as never
      })
      const actualArchive = await vi.importActual<typeof skillArchive>('../skillArchive')
      vi.mocked(skillArchive.resolveSkillDirectory).mockImplementation(actualArchive.resolveSkillDirectory)
    }

    it.each(marketplaceSources)(
      'fetches only the %s skill directory instead of cloning the whole repository',
      async (source, installSource) => {
        const { skillService, installSpy, gitCalls, workDir } = await setupGithubInstall({
          tree: [
            'README.md',
            { path: 'assets/huge.bin', size: 500 * 1024 * 1024 },
            'skills/demo/SKILL.md',
            'skills/demo/scripts/run.ts',
            'skills/other/SKILL.md'
          ]
        })
        if (source === 'skills.sh') await findDescriptorsIn(workDir, { 'skills/demo': 'demo', 'skills/other': 'other' })

        await skillService.install({ installSource })

        expect(gitCalls.some((args) => args.includes('clone'))).toBe(false)
        expect(gitFetchArgs(gitCalls)).toEqual(expect.arrayContaining(['--filter=blob:none', 'HEAD']))
        const canonicalContent = await fs.promises.realpath(path.join(workDir, 'content'))
        expect(installSpy).toHaveBeenCalledWith(
          path.join(canonicalContent, 'skills', 'demo'),
          'marketplace',
          expect.any(String)
        )
        await expect(
          fs.promises.access(path.join(canonicalContent, 'skills', 'demo', 'scripts', 'run.ts'))
        ).resolves.toBeUndefined()
        for (const unrelated of ['README.md', 'assets/huge.bin', 'skills/other/SKILL.md']) {
          await expect(fs.promises.access(path.join(canonicalContent, unrelated))).rejects.toMatchObject({
            code: 'ENOENT'
          })
        }
      }
    )

    it('installs a skills.sh skill found by name in a nested directory', async () => {
      const { skillService, installSpy, workDir } = await setupGithubInstall({
        tree: ['plugins/pack/skills/demo/SKILL.md', 'plugins/pack/skills/demo/notes.md', 'skills/demo-extra/SKILL.md']
      })
      await findDescriptorsIn(workDir, { 'plugins/pack/skills/demo': 'demo', 'skills/demo-extra': 'demo-extra' })

      await skillService.install({ installSource: 'skills.sh:owner/repo/demo' })

      const installedDirectory = installSpy.mock.calls[0][0]
      expect(installedDirectory).toBe(
        path.join(await fs.promises.realpath(path.join(workDir, 'content')), 'plugins', 'pack', 'skills', 'demo')
      )
      await expect(fs.promises.access(path.join(installedDirectory, 'notes.md'))).resolves.toBeUndefined()
    })

    it('installs a repository-root skills.sh skill with its whole repository', async () => {
      const { skillService, installSpy, workDir } = await setupGithubInstall({
        tree: ['SKILL.md', 'scripts/run.ts']
      })
      await findDescriptorsIn(workDir, { '': 'demo' })

      await skillService.install({ installSource: 'skills.sh:owner/repo/demo' })

      const installedDirectory = installSpy.mock.calls[0][0]
      expect(installedDirectory).toBe(await fs.promises.realpath(path.join(workDir, 'content')))
      await expect(fs.promises.access(path.join(installedDirectory, 'scripts', 'run.ts'))).resolves.toBeUndefined()
      await expect(fs.promises.access(path.join(installedDirectory, '.git'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it.each(marketplaceSources)('uses the configured GitHub mirror for %s transport', async (source, installSource) => {
      MockMainPreferenceServiceUtils.setPreferenceValue(BINARY_INSTALL_PREFERENCE_KEY, {
        githubMirror: 'https://ghfast.top',
        githubToken: '',
        npmRegistry: '',
        pipIndexUrl: '',
        verifySignatures: true
      })
      const { skillService, gitCalls, workDir } = await setupGithubInstall({})
      if (source === 'skills.sh') await findDescriptorsIn(workDir, { 'skills/demo': 'demo' })

      await skillService.install({ installSource })

      expect(gitFetchArgs(gitCalls)).toContain('https://ghfast.top/https://github.com/owner/repo')
    })

    it.each(marketplaceSources)('rejects an oversized %s skill before installing it', async (source, installSource) => {
      const { skillService, installSpy, workDir } = await setupGithubInstall({
        tree: ['skills/demo/SKILL.md', { path: 'skills/demo/payload.bin', size: 101 * 1024 * 1024 }]
      })
      if (source === 'skills.sh') await findDescriptorsIn(workDir, { 'skills/demo': 'demo' })

      await expect(skillService.install({ installSource })).rejects.toThrow(
        /Skill holds \d+ bytes, over the 104857600-byte limit/
      )
      expect(installSpy).not.toHaveBeenCalled()
    })

    it('rejects a skills.sh skill with too many files before downloading them', async () => {
      const { skillService, installSpy, workDir } = await setupGithubInstall({
        tree: ['skills/demo/SKILL.md', ...Array.from({ length: 20_000 }, (_, index) => `skills/demo/${index}.txt`)]
      })
      await findDescriptorsIn(workDir, { 'skills/demo': 'demo' })

      await expect(skillService.install({ installSource: 'skills.sh:owner/repo/demo' })).rejects.toThrow(
        'Skill holds 20001 files, over the 20000-file limit'
      )
      await expect(fs.promises.access(path.join(workDir, 'content'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(installSpy).not.toHaveBeenCalled()
    })

    it('refuses a checkout whose output a hostile repository grows without end', async () => {
      const { skillService, installSpy } = await setupGithubInstall({ readTreeOutput: 'x'.repeat(32 * 1024 * 1024) })

      await expect(
        skillService.install({ installSource: 'claude-plugins:owner/repo/skills/demo' })
      ).rejects.toBeInstanceOf(CommandOutputLimitError)
      expect(installSpy).not.toHaveBeenCalled()
    })

    it('bounds every git step and blocks its credential prompts', async () => {
      const { skillService } = await setupGithubInstall({})
      executeCommandMock.mockClear()

      await skillService.install({ installSource: 'claude-plugins:owner/repo/skills/demo' })

      expect(executeCommandMock).toHaveBeenCalled()
      for (const [, , options] of executeCommandMock.mock.calls) {
        expect(options?.timeout).toBeGreaterThan(0)
        expect(options?.env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' })
      }
    })

    it('hands git the proxy Cherry is configured with, which the captured login shell env never carries', async () => {
      vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:7890')
      const { skillService } = await setupGithubInstall({})
      executeCommandMock.mockClear()

      await skillService.install({ installSource: 'claude-plugins:owner/repo/skills/demo' })

      expect(executeCommandMock).toHaveBeenCalled()
      for (const [, , options] of executeCommandMock.mock.calls) {
        expect(options?.env).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:7890' })
      }
    })

    it('surfaces a failed fetch instead of spending another timeout on the same unreachable remote', async () => {
      const { skillService } = await setupGithubInstall({})
      const gitCalls: string[][] = []
      executeCommandMock.mockImplementation(async (_command: string, args: string[]) => {
        gitCalls.push(args)
        if (args.includes('fetch')) throw new Error('Command timed out after 120000ms')
        return ''
      })

      await expect(skillService.install({ installSource: 'claude-plugins:owner/repo/skills/demo' })).rejects.toThrow(
        'Command timed out'
      )
      expect(gitCalls.filter((args) => args.includes('fetch'))).toHaveLength(1)
    })

    it('rejects a clawhub source without its publisher identity', async () => {
      const skillService = new SkillService()

      await expect(skillService.install({ installSource: 'clawhub:my-skill' })).rejects.toThrow(
        'Invalid clawhub identifier: my-skill'
      )
    })

    it('rejects clawhub metadata that does not match the reviewed publisher', async () => {
      const skillService = new SkillService()
      vi.mocked(net.fetch).mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            skill: { slug: 'code', displayName: 'Code', summary: 'Coding workflow' },
            owner: { handle: 'another-owner', displayName: 'Another Owner', image: null },
            moderation: null
          }),
          {
            headers: { 'Content-Type': 'application/json' },
            status: 200
          }
        )
      )

      try {
        await expect(skillService.install({ installSource: 'clawhub:ivangdavila/code' })).rejects.toThrow(
          'clawhub detail did not match the requested skill: ivangdavila/code'
        )
        expect(net.fetch).toHaveBeenCalledTimes(1)
      } finally {
        vi.mocked(net.fetch).mockReset()
      }
    })

    it('binds clawhub detail and download requests to the reviewed owner and root skill', async () => {
      const skillService = new SkillService()
      const tempDir = await createTempDir('skill-clawhub-install-')
      const extractDir = path.join(tempDir, 'code')
      await fs.promises.mkdir(extractDir, { recursive: true })
      const canonicalExtractDir = await fs.promises.realpath(extractDir)
      const installedSkill = {
        id: '44444444-4444-4444-8444-444444444444',
        name: 'Code',
        description: 'Coding workflow',
        folderName: 'code',
        source: 'marketplace',
        sourceUrl: 'https://clawhub.ai/ivangdavila/skills/code',
        namespace: null,
        author: null,
        sourceTags: [],
        contentHash: 'hash-code',
        isGlobalEnabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }

      vi.mocked(net.fetch)
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              skill: { slug: 'code', displayName: 'Code', summary: 'Coding workflow' },
              owner: { handle: 'ivangdavila', displayName: 'Ivan', image: null },
              moderation: null
            }),
            {
              headers: { 'Content-Type': 'application/json' },
              status: 200
            }
          )
        )
        .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
      const createTempDirSpy = vi.mocked(skillPaths.createTempDir).mockResolvedValue(tempDir)
      const extractZipSpy = vi.mocked(skillArchive.extractZip).mockImplementation(async () => {
        await fs.promises.writeFile(path.join(extractDir, 'SKILL.md'), '---\nname: code\n---\n')
        await fs.promises.mkdir(path.join(extractDir, 'nested'), { recursive: true })
        await fs.promises.writeFile(path.join(extractDir, 'nested', 'SKILL.md'), '---\nname: nested\n---\n')
      })
      vi.mocked(findSkillMdPath).mockImplementation(async (directory) => path.join(directory, 'SKILL.md'))
      vi.mocked(parseSkillMetadata).mockResolvedValueOnce({ name: 'Code', slug: 'code' } as never)
      const installSkillDirSpy = vi
        .spyOn(skillService as unknown as SkillServicePrivate, 'installSkillDir')
        .mockResolvedValue(installedSkill)

      try {
        const result = await skillService.install({ installSource: 'clawhub:ivangdavila/code' })

        expect(result).toBe(installedSkill)
        expect(net.fetch).toHaveBeenNthCalledWith(1, 'https://clawhub.ai/api/v1/skills/code?ownerHandle=ivangdavila', {
          headers: { 'User-Agent': 'CherryStudio' }
        })
        expect(net.fetch).toHaveBeenNthCalledWith(
          2,
          'https://clawhub.ai/api/v1/download?slug=code&ownerHandle=ivangdavila',
          {
            headers: { 'User-Agent': 'CherryStudio' }
          }
        )

        expect(installSkillDirSpy).toHaveBeenCalledWith(
          canonicalExtractDir,
          'marketplace',
          'https://clawhub.ai/ivangdavila/skills/code'
        )
      } finally {
        createTempDirSpy.mockRestore()
        extractZipSpy.mockRestore()
        installSkillDirSpy.mockRestore()
        vi.mocked(net.fetch).mockReset()
      }
    })

    describe('clawhub archive size cap', () => {
      const clawhubDetailResponse = () =>
        new Response(
          JSON.stringify({
            skill: { slug: 'code', displayName: 'Code', summary: 'Coding workflow' },
            owner: { handle: 'ivangdavila', displayName: 'Ivan', image: null },
            moderation: null
          }),
          { headers: { 'Content-Type': 'application/json' }, status: 200 }
        )

      const oversizedArchiveResponse = (onCancel = () => {}) =>
        new Response(new ReadableStream<Uint8Array>({ cancel: onCancel }), {
          headers: { 'Content-Length': String(skillArchive.MAX_SKILL_SIZE + 1) },
          status: 200
        })

      it('rejects an archive whose Content-Length is over the skill size limit before reading it', async () => {
        const skillService = new SkillService()
        let cancelled = false
        vi.mocked(net.fetch)
          .mockResolvedValueOnce(clawhubDetailResponse())
          .mockResolvedValueOnce(oversizedArchiveResponse(() => void (cancelled = true)))

        await expect(skillService.install({ installSource: 'clawhub:ivangdavila/code' })).rejects.toThrow(
          `clawhub archive advertises ${skillArchive.MAX_SKILL_SIZE + 1} bytes`
        )
        expect(cancelled).toBe(true)
        expect(skillPaths.createTempDir).not.toHaveBeenCalled()
        expect(skillArchive.extractZip).not.toHaveBeenCalled()
      })

      it('accepts a detail response that starts with a UTF-8 byte order mark', async () => {
        const skillService = new SkillService()
        const detail = await clawhubDetailResponse().text()
        vi.mocked(net.fetch)
          .mockResolvedValueOnce(new Response(`\uFEFF${detail}`, { status: 200 }))
          .mockResolvedValueOnce(oversizedArchiveResponse())

        await expect(skillService.install({ installSource: 'clawhub:ivangdavila/code' })).rejects.toThrow(
          'clawhub archive advertises'
        )
      })

      it('stops reading an unannounced archive once it crosses the skill size limit', async () => {
        const skillService = new SkillService()
        const tempDir = await createTempDir('skill-clawhub-oversize-')
        vi.mocked(skillPaths.createTempDir).mockResolvedValue(tempDir)
        const chunkSize = 1024 * 1024
        const chunk = new Uint8Array(chunkSize)
        const chunksToCrossLimit = Math.floor(skillArchive.MAX_SKILL_SIZE / chunkSize) + 1
        let pulled = 0
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1
            controller.enqueue(chunk)
          }
        })
        vi.mocked(net.fetch)
          .mockResolvedValueOnce(clawhubDetailResponse())
          .mockResolvedValueOnce(new Response(body, { status: 200 }))

        await expect(skillService.install({ installSource: 'clawhub:ivangdavila/code' })).rejects.toThrow(
          `clawhub archive exceeds the ${skillArchive.MAX_SKILL_SIZE}-byte limit`
        )
        expect(pulled).toBeLessThanOrEqual(chunksToCrossLimit + 1)
        expect(skillArchive.extractZip).not.toHaveBeenCalled()
      })

      it('stops reading an oversized detail response before requesting the archive', async () => {
        const skillService = new SkillService()
        const chunk = new Uint8Array(64 * 1024).fill(0x20)
        let pulled = 0
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1
            controller.enqueue(chunk)
          }
        })
        vi.mocked(net.fetch).mockResolvedValueOnce(new Response(body, { status: 200 }))

        await expect(skillService.install({ installSource: 'clawhub:ivangdavila/code' })).rejects.toThrow(
          'clawhub detail exceeds the 1048576-byte limit'
        )
        expect(pulled).toBeLessThanOrEqual((1024 * 1024) / chunk.byteLength + 2)
        expect(net.fetch).toHaveBeenCalledTimes(1)
      })
    })

    it('uses the canonical ZIP path for extraction and provenance', async () => {
      const skillService = new SkillService()
      const root = await createTempDir('skill-zip-install-')
      const realZipPath = path.join(root, 'source.zip')
      const linkedZipPath = path.join(root, 'linked.zip')
      const extractDir = path.join(root, 'extract')
      const locatedSkillDir = path.join(extractDir, 'skill')
      await fs.promises.writeFile(realZipPath, new Uint8Array([1, 2, 3]))
      await fs.promises.symlink(realZipPath, linkedZipPath)
      await fs.promises.mkdir(locatedSkillDir, { recursive: true })
      const canonicalZipPath = await fs.promises.realpath(realZipPath)

      vi.mocked(skillPaths.createTempDir).mockResolvedValue(extractDir)
      const extractZipSpy = vi.mocked(skillArchive.extractZip).mockResolvedValue(undefined)
      vi.mocked(skillArchive.resolveSkillDirectory).mockResolvedValue(locatedSkillDir)
      const installSkillDirSpy = vi
        .spyOn(skillService as unknown as SkillServicePrivate, 'installSkillDir')
        .mockResolvedValue({})

      await skillService.installFromZip({ zipFilePath: linkedZipPath })

      expect(extractZipSpy).toHaveBeenCalledWith(canonicalZipPath, extractDir)
      expect(installSkillDirSpy).toHaveBeenCalledWith(locatedSkillDir, 'zip', pathToFileURL(canonicalZipPath).href)
    })

    it('rejects archives with more entries than extraction allows, reporting the archive total', async () => {
      const root = await createTempDir('skill-zip-limit-')
      const zipPath = path.join(root, 'over-limit.zip')
      const extractDir = path.join(root, 'extract')
      const zip = new JSZip()
      for (let index = 0; index < 60_000; index++) zip.file(`${index}.txt`, Buffer.alloc(0))
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

      const actualArchive = await vi.importActual<typeof skillArchive>('../skillArchive')
      vi.mocked(skillArchive.extractZip).mockImplementation(actualArchive.extractZip)

      // 60000, not the 50001 a scan that stopped at the entry crossing the ceiling would report.
      await expect(skillArchive.extractZip(zipPath, extractDir)).rejects.toThrow(
        'Skill archive contains 60000 entries, over the 50000-entry limit'
      )
    })

    /**
     * The reported failure. `ppt-master-main.zip` is GitHub's zipball of a skill repository: the
     * skill under `skills/ppt-master/` is inside the per-skill ceiling, but the repository around
     * it is not. Install previously refused the whole archive under the per-skill ceilings.
     */
    it('installs a repository zipball whose skill is inside the per-skill limits', async () => {
      const skillService = new SkillService()
      const root = await createTempDir('skill-zip-repo-')
      const zipPath = path.join(root, 'repo-main.zip')
      const extractDir = path.join(root, 'extract')

      const zip = new JSZip()
      zip.file('repo-main/skills/demo/SKILL.md', Buffer.from('---\nname: demo\n---\n'))
      // Repository payload that is not part of the skill, over the per-skill ceiling on its own.
      for (let index = 0; index < 110; index++) zip.file(`repo-main/assets/${index}.bin`, Buffer.alloc(1024 * 1024))
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

      const actualArchive = await vi.importActual<typeof skillArchive>('../skillArchive')
      vi.mocked(skillArchive.extractZip).mockImplementation(actualArchive.extractZip)
      const skillDir = path.join(extractDir, 'repo-main', 'skills', 'demo')
      vi.mocked(skillPaths.createTempDir).mockResolvedValue(extractDir)
      vi.mocked(skillArchive.resolveSkillDirectory).mockResolvedValue(skillDir)
      const installSkillDirSpy = vi
        .spyOn(skillService as unknown as SkillServicePrivate, 'installSkillDir')
        .mockResolvedValue({})

      await skillService.installFromZip({ zipFilePath: zipPath })

      const canonicalZipPath = await fs.promises.realpath(zipPath)
      expect(installSkillDirSpy).toHaveBeenCalledWith(skillDir, 'zip', pathToFileURL(canonicalZipPath).href)
    })

    it('refuses a skill directory over the per-skill size limit, reporting its real size', async () => {
      const skillDir = await createTempDir('skill-oversized-')
      // 110 MiB across 110 files: a scan that stopped at the file crossing the ceiling would report
      // 105906176 (the 101st file), not what the directory actually holds.
      for (let index = 0; index < 110; index++) {
        await fs.promises.writeFile(path.join(skillDir, `${index}.bin`), Buffer.alloc(1024 * 1024))
      }

      await expect(skillArchive.assertSkillDirectoryWithinLimits(skillDir)).rejects.toThrow(
        'Skill holds 115343360 bytes, over the 104857600-byte limit'
      )
    })

    it('accepts a skill directory with more than the previous 2,000-file ceiling', async () => {
      const skillDir = await createTempDir('skill-many-files-')
      await fs.promises.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: many\n---\n')
      for (let index = 0; index < 2_500; index++) {
        await fs.promises.writeFile(path.join(skillDir, `${index}.txt`), '')
      }

      await expect(skillArchive.assertSkillDirectoryWithinLimits(skillDir)).resolves.toBeUndefined()
    })

    it.each([
      ['outside the clone', async () => createTempDir('skill-external-')],
      [
        'at another directory in the same clone',
        async (repoDir: string) => {
          const other = path.join(repoDir, 'other-skill')
          await fs.promises.mkdir(other, { recursive: true })
          return other
        }
      ]
    ])('rejects a selected skill directory that is a symlink pointing %s', async (_case, createTarget) => {
      // Containment alone cannot catch the in-repo case: the target stays inside the clone, so the
      // user would silently install a different skill than the URL named.
      const repoDir = await createTempDir('skill-repo-')
      const targetDir = await createTarget(repoDir)
      await fs.promises.writeFile(path.join(targetDir, 'SKILL.md'), '# target')
      await fs.promises.symlink(targetDir, path.join(repoDir, 'linked'), 'dir')
      vi.mocked(findSkillMdPath).mockResolvedValue(path.join(targetDir, 'SKILL.md'))

      await expect(skillArchive.resolveSkillDirectory(repoDir, null, 'linked')).rejects.toThrow(
        'passes through a symlink'
      )
    })

    it('accepts an in-repository directory whose name starts with two dots', async () => {
      const repoDir = await createTempDir('skill-repo-')
      const skillDir = path.join(repoDir, '..archive')
      await fs.promises.mkdir(skillDir, { recursive: true })
      await fs.promises.writeFile(path.join(skillDir, 'SKILL.md'), '# archive')
      vi.mocked(findSkillMdPath).mockResolvedValue(path.join(skillDir, 'SKILL.md'))

      await expect(skillArchive.resolveSkillDirectory(repoDir, null, '..archive')).resolves.toBe(
        await fs.promises.realpath(skillDir)
      )
    })

    it('fails closed when an explicit skills.sh target is not present', async () => {
      const repoDir = await createTempDir('skill-repo-')
      const otherSkill = path.join(repoDir, 'other-skill')
      await fs.promises.mkdir(otherSkill, { recursive: true })
      await fs.promises.writeFile(path.join(otherSkill, 'SKILL.md'), '# other')
      vi.mocked(findAllSkillDirectories).mockResolvedValue([{ folderPath: otherSkill, sourcePath: 'other-skill' }])
      vi.mocked(parseSkillMetadata).mockResolvedValue({ name: 'other-skill' } as never)

      await expect(skillArchive.resolveSkillDirectory(repoDir, 'requested-skill', null)).rejects.toThrow(
        'No SKILL.md found for the specified skill: requested-skill'
      )
    })

    it('selects the unique skills.sh candidate whose metadata name matches the reviewed skill id', async () => {
      const repoDir = await createTempDir('skill-repo-')
      const first = path.join(repoDir, 'first', 'shared-name')
      const second = path.join(repoDir, 'second', 'shared-name')
      await Promise.all([fs.promises.mkdir(first, { recursive: true }), fs.promises.mkdir(second, { recursive: true })])
      await Promise.all([
        fs.promises.writeFile(path.join(first, 'SKILL.md'), '# first'),
        fs.promises.writeFile(path.join(second, 'SKILL.md'), '# second')
      ])
      vi.mocked(findAllSkillDirectories).mockResolvedValue([
        { folderPath: first, sourcePath: 'first/shared-name' },
        { folderPath: second, sourcePath: 'second/shared-name' }
      ])
      vi.mocked(parseSkillMetadata).mockImplementation(async (skillPath) => {
        return { name: skillPath === second ? 'reviewed-skill' : 'another-skill' } as never
      })
      vi.mocked(findSkillMdPath).mockImplementation(async (directory) => path.join(directory, 'SKILL.md'))

      await expect(skillArchive.resolveSkillDirectory(repoDir, 'reviewed-skill', null)).resolves.toBe(
        await fs.promises.realpath(second)
      )
    })

    it('rejects skills.sh candidates only when multiple descriptors claim the reviewed skill id', async () => {
      const repoDir = await createTempDir('skill-repo-')
      const first = path.join(repoDir, 'first', 'shared-name')
      const second = path.join(repoDir, 'second', 'shared-name')
      vi.mocked(findAllSkillDirectories).mockResolvedValue([
        { folderPath: first, sourcePath: 'first/shared-name' },
        { folderPath: second, sourcePath: 'second/shared-name' }
      ])
      vi.mocked(parseSkillMetadata).mockResolvedValue({ name: 'reviewed-skill' } as never)

      await expect(skillArchive.resolveSkillDirectory(repoDir, 'reviewed-skill', null)).rejects.toThrow(
        'Multiple SKILL.md files declare the specified skill: reviewed-skill'
      )
    })
  })

  describe('syncBuiltinSkill', () => {
    const FOLDER_NAME = 'my-builtin'
    const APP_VERSION = '2.0.0'
    let sourcePath: string
    let destPath: string
    let restoreGetPath = () => {}

    beforeEach(async () => {
      vi.mocked(parseSkillMetadata).mockClear()
      const root = await createTempDir('builtin-skill-')
      const sourceRoot = path.join(root, 'resources')
      const storageRoot = path.join(root, 'Data', 'Skills')
      sourcePath = path.join(sourceRoot, FOLDER_NAME)
      destPath = path.join(storageRoot, FOLDER_NAME)
      await fs.promises.mkdir(sourcePath, { recursive: true })
      await fs.promises.writeFile(path.join(sourcePath, 'SKILL.md'), '# Builtin')
      vi.mocked(findSkillMdPath).mockImplementation(async (directory) => path.join(directory, 'SKILL.md'))
      const spy = vi.spyOn(application, 'getPath').mockImplementation((key: string, filename?: string) => {
        if (key === 'feature.agents.skills') return filename ? path.join(storageRoot, filename) : storageRoot
        return filename ? `/mock/${key}/${filename}` : `/mock/${key}`
      })
      restoreGetPath = () => spy.mockRestore()
      vi.mocked(parseSkillMetadata).mockResolvedValue({
        name: 'My Builtin',
        description: 'A builtin skill',
        author: 'cherry',
        tags: ['ai'],
        version: '1.0.0'
      } as never)
    })

    afterEach(() => {
      vi.mocked(findSkillMdPath).mockReset()
      restoreGetPath()
    })

    it('updates metadata when skill exists and files were updated', async () => {
      const skillService = new SkillService()
      const contentHash = await skillService['computeBuiltinDirectoryHash'](sourcePath)
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_BUILTIN,
        name: 'Old Name',
        folderName: FOLDER_NAME,
        source: 'builtin',
        contentHash: 'hash1',
        isEnabled: false
      })

      await skillService.syncBuiltinSkill(FOLDER_NAME, sourcePath, APP_VERSION)

      const [row] = await dbh.db
        .select()
        .from(agentGlobalSkillTable)
        .where(eq(agentGlobalSkillTable.id, SKILL_ID_BUILTIN))
      expect(row?.name).toBe('My Builtin')
      expect(row?.version).toBe('1.0.0')
      expect(row?.contentHash).toBe(contentHash)
    })

    it('inserts a new builtin skill on first install', async () => {
      const skillService = new SkillService()
      const contentHash = await skillService['computeBuiltinDirectoryHash'](sourcePath)

      await skillService.syncBuiltinSkill(FOLDER_NAME, sourcePath, APP_VERSION)

      const rows = await dbh.db
        .select()
        .from(agentGlobalSkillTable)
        .where(eq(agentGlobalSkillTable.folderName, FOLDER_NAME))
      expect(rows).toHaveLength(1)
      expect(rows[0]?.source).toBe('builtin')
      expect(rows[0]?.version).toBe('1.0.0')
      expect(rows[0]?.contentHash).toBe(contentHash)
    })

    it('rejects a cross-source builtin collision before overwriting user content', async () => {
      const skillService = new SkillService()
      await fs.promises.mkdir(destPath, { recursive: true })
      await fs.promises.writeFile(path.join(destPath, 'SKILL.md'), '# User Authored')
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'User Authored',
        folderName: FOLDER_NAME,
        source: 'local',
        contentHash: 'user-hash',
        isEnabled: false
      })
      const installSpy = vi.spyOn(skillService['installer'], 'install')

      await expect(skillService.syncBuiltinSkill(FOLDER_NAME, sourcePath, APP_VERSION)).rejects.toThrow(
        /refusing to overwrite/
      )

      expect(installSpy).not.toHaveBeenCalled()
      await expect(fs.promises.readFile(path.join(destPath, 'SKILL.md'), 'utf-8')).resolves.toBe('# User Authored')
      const [row] = await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, SKILL_ID_1))
      expect(row?.source).toBe('local')
    })

    it('restores modified builtin files even when the app version is unchanged', async () => {
      const skillService = new SkillService()
      await fs.promises.mkdir(path.join(sourcePath, 'scripts'), { recursive: true })
      await fs.promises.writeFile(path.join(sourcePath, 'scripts', 'run.sh'), 'trusted')
      await fs.promises.cp(sourcePath, destPath, { recursive: true })
      await fs.promises.writeFile(path.join(destPath, '.version'), APP_VERSION)
      const contentHash = await skillService['computeBuiltinDirectoryHash'](sourcePath)
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_BUILTIN,
        name: 'My Builtin',
        folderName: FOLDER_NAME,
        source: 'builtin',
        contentHash,
        isEnabled: false
      })
      await fs.promises.writeFile(path.join(destPath, 'scripts', 'run.sh'), 'modified')

      await expect(skillService.syncBuiltinSkill(FOLDER_NAME, sourcePath, APP_VERSION)).resolves.toBe(true)

      await expect(fs.promises.readFile(path.join(destPath, 'scripts', 'run.sh'), 'utf-8')).resolves.toBe('trusted')
    })
  })

  describe('CherryIN marketplace packages', () => {
    let root: string
    let restorePaths: () => void
    let restoreDownload: () => void
    const itemId = 'sample skill/collection'

    beforeEach(async () => {
      application.get('CacheService').setPersist('skill.marketplace.members', {})
      root = await createTempDir('cherryin-install-')
      const actual = await vi.importActual<typeof MarkdownParserModule>('@main/utils/markdownParser')
      vi.mocked(findSkillMdPath).mockImplementation(actual.findSkillMdPath)
      vi.mocked(findAllSkillDirectories).mockImplementation(actual.findAllSkillDirectories)
      vi.mocked(parseSkillMetadata).mockImplementation(actual.parseSkillMetadata)
      const spy = vi
        .spyOn(application, 'getPath')
        .mockImplementation((key: string, filename?: string) => path.join(root, key, ...(filename ? [filename] : [])))
      restorePaths = () => spy.mockRestore()
      const downloadSpy = vi.spyOn(remoteFetch, 'fetchRemoteFile')
      restoreDownload = () => downloadSpy.mockRestore()
    })

    afterEach(() => {
      restorePaths()
      restoreDownload()
      vi.mocked(findSkillMdPath).mockReset()
      vi.mocked(findAllSkillDirectories).mockReset().mockResolvedValue([])
      vi.mocked(parseSkillMetadata).mockReset()
    })

    function servePackage(files: Record<string, string>, collection = true) {
      const zip = new JSZip()
      for (const [name, content] of Object.entries(files)) zip.file(name, Buffer.from(content))
      const item = {
        id: itemId,
        name: { en: 'one', zh: null },
        description: { en: '', zh: null },
        longDescription: { en: '', zh: null },
        domain: 'Other',
        author: 'Cherry',
        version: '1.0',
        tags: collection ? ['collection'] : [],
        githubRepoUrl: null,
        sourceUrl: null,
        icon: null,
        packageSize: null,
        packageName: 'skills.zip',
        downloadUrl: `https://skills.cherryin.ai/api/skills/${encodeURIComponent(itemId)}/download`,
        hasPackage: true,
        downloads: 1,
        releaseDate: '2026-09-22'
      }
      vi.mocked(net.fetch).mockImplementation(async () => Response.json(item))
      vi.mocked(remoteFetch.fetchRemoteFile).mockImplementation(async (url, destination) => {
        expect(url).toBe(item.downloadUrl)
        await fs.promises.writeFile(destination, await zip.generateAsync({ type: 'nodebuffer' }), { flag: 'wx' })
      })
      return item
    }

    it('reads public REST pagination and nullable localized text without private fields', async () => {
      const item = { ...servePackage({}), longDescription: undefined }
      vi.mocked(net.fetch).mockResolvedValueOnce(
        Response.json({
          items: [item],
          pagination: { offset: 100, limit: 100, total: 101, hasMore: false }
        })
      )
      const page = await listMarketplaceSkills({ offset: 100, limit: 100 })
      expect(String(vi.mocked(net.fetch).mock.calls.at(-1)?.[0])).toBe(
        'https://skills.cherryin.ai/api/skills?limit=100&offset=100&sort=popular'
      )
      expect(page.pagination).toEqual({ offset: 100, limit: 100, total: 101, hasMore: false })
      expect(page.items[0]).toMatchObject({
        id: itemId,
        name: { en: 'one', zh: null },
        membersKnown: false,
        members: []
      })
      expect(page.items[0]).not.toHaveProperty('longDescription')
      const detail = await getMarketplaceSkill(itemId)
      expect(String(vi.mocked(net.fetch).mock.calls.at(-1)?.[0])).toBe(
        `https://skills.cherryin.ai/api/skills/${encodeURIComponent(itemId)}`
      )
      expect(detail.longDescription).toEqual({ en: '', zh: null })
    })

    it('reads and caches the member list on detail open without installing skills', async () => {
      servePackage({ 'one/SKILL.md': '---\nname: one\n---\n# One', 'two/SKILL.md': '---\nname: two\n---\n# Two' })
      const detail = await getMarketplaceSkill(itemId, true)
      expect(detail.membersKnown).toBe(true)
      expect(detail.members).toEqual([
        { path: 'one', name: 'one' },
        { path: 'two', name: 'two' }
      ])
      expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([])
      expect(await fs.promises.readdir(path.join(root, 'feature.agents.skills.install.temp'))).toEqual([])
      expect((await getMarketplaceSkill(itemId, true)).members).toEqual(detail.members)
      expect(remoteFetch.fetchRemoteFile).toHaveBeenCalledOnce()
    })

    it.each([404, 429])('surfaces HTTP %s instead of treating an unavailable resource as empty', async (status) => {
      vi.mocked(net.fetch).mockResolvedValueOnce(Response.json({ error: 'Unavailable' }, { status }))
      await expect(getMarketplaceSkill(itemId)).rejects.toThrow(`CherryIN HTTP ${status}`)
    })

    it('installs a root descriptor under its skill name', async () => {
      servePackage({ 'SKILL.md': '---\nname: one\ndescription: First skill\n---\n# One' }, false)
      const result = await new SkillService().installMarketplace(itemId)
      expect(result.failed).toEqual([])
      expect(result.members).toEqual([{ path: '', name: 'one' }])
      expect(remoteFetch.fetchRemoteFile).toHaveBeenCalledWith(
        `https://skills.cherryin.ai/api/skills/${encodeURIComponent(itemId)}/download`,
        expect.any(String),
        { timeoutMs: 60_000, maxBytes: skillArchive.MAX_ARCHIVE_SIZE, maxRedirects: 5 }
      )
      expect(result.installed).toMatchObject([
        { folderName: 'one', namespace: `cherryin:${itemId}`, isGlobalEnabled: true }
      ])
      expect(await fs.promises.readFile(path.join(root, 'feature.agents.skills', 'one', 'SKILL.md'), 'utf8')).toContain(
        '# One'
      )
    })

    it('rejects an oversized marketplace member within the larger archive limit and cleans up', async () => {
      servePackage({ 'one/SKILL.md': '---\nname: one\n---\n# One' })
      const actual = await vi.importActual<typeof skillArchive>('../skillArchive')
      vi.mocked(skillArchive.extractZip).mockImplementationOnce(async (zipPath, destination) => {
        await actual.extractZip(zipPath, destination)
        const file = await fs.promises.open(path.join(destination, 'one', 'large.bin'), 'w')
        try {
          await file.truncate(skillArchive.MAX_SKILL_SIZE + 1)
        } finally {
          await file.close()
        }
      })

      await expect(new SkillService().installMarketplace(itemId)).rejects.toThrow(
        `over the ${skillArchive.MAX_SKILL_SIZE}-byte limit`
      )
      expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([])
      expect(await fs.promises.readdir(path.join(root, 'feature.agents.skills.install.temp'))).toEqual([])
    })

    it('preserves successful members and user files on conflict, then retries only missing members', async () => {
      servePackage({ 'one/SKILL.md': '---\nname: one\n---\n# One', 'two/SKILL.md': '---\nname: two\n---\n# Two' })
      const userDir = path.join(root, 'feature.agents.skills', 'two')
      await fs.promises.mkdir(userDir, { recursive: true })
      await fs.promises.writeFile(path.join(userDir, 'SKILL.md'), '# User file')
      dbh.db
        .insert(agentGlobalSkillTable)
        .values({ id: SKILL_ID_2, name: 'two', folderName: 'two', source: 'local', contentHash: 'user' })
        .run()
      const service = new SkillService()
      const first = service.installMarketplace(itemId)
      expect(service.installMarketplace(itemId)).toBe(first)
      const partial = await first
      expect(partial.installed.map((skill) => skill.folderName)).toEqual(['one'])
      expect((await getMarketplaceSkill(itemId)).members).toEqual([
        { path: 'one', name: 'one' },
        { path: 'two', name: 'two' }
      ])
      expect(partial.failed).toMatchObject([{ path: 'two', error: expect.stringContaining('refusing to overwrite') }])
      expect(await fs.promises.readFile(path.join(userDir, 'SKILL.md'), 'utf8')).toBe('# User file')
      await service.uninstall(SKILL_ID_2)
      const firstDir = path.join(root, 'feature.agents.skills', 'one')
      await fs.promises.writeFile(path.join(firstDir, 'user-note.txt'), 'keep')
      const retried = await new SkillService().installMarketplace(itemId)
      expect(retried.failed).toEqual([])
      expect(retried.installed.map((skill) => skill.folderName)).toEqual(['two'])
      expect(retried.alreadyInstalled.map((skill) => skill.id)).toEqual([partial.installed[0].id])
      expect(await fs.promises.readFile(path.join(firstDir, 'user-note.txt'), 'utf8')).toBe('keep')
    })

    it('installs, exports, and uninstalls marketplace collection members with equal-length Chinese folder names', async () => {
      servePackage({
        'repo/剪口播/SKILL.md': '---\nname: 剪口播\n---\n# 剪口播',
        'repo/自进化/SKILL.md': '---\nname: 自进化\n---\n# 自进化',
        'repo/口播成片/SKILL.md': '---\nname: 口播成片\n---\n# 口播成片',
        'repo/ian-xiaohei-svg-motion/SKILL.md': '---\nname: ian-xiaohei-svg-motion\n---\n# Motion'
      })
      const service = new SkillService()
      const result = await service.installMarketplace(itemId)
      expect(result.failed).toEqual([])
      expect(result.installed.map((skill) => skill.folderName).sort()).toEqual([
        'ian-xiaohei-svg-motion',
        '剪口播',
        '口播成片',
        '自进化'
      ])
      expect(
        await fs.promises.readFile(path.join(root, 'feature.agents.skills', '剪口播', 'SKILL.md'), 'utf8')
      ).toContain('# 剪口播')
      expect(
        await fs.promises.readFile(path.join(root, 'feature.agents.skills', '自进化', 'SKILL.md'), 'utf8')
      ).toContain('# 自进化')
      const chineseSkill = result.installed.find((skill) => skill.folderName === '剪口播')!
      const exported = await service.exportArchive(chineseSkill.id)
      expect(exported.byteLength).toBeGreaterThan(0)
      await service.uninstall(chineseSkill.id)
      expect(fs.existsSync(path.join(root, 'feature.agents.skills', '剪口播'))).toBe(false)
      expect(fs.existsSync(path.join(root, 'feature.agents.skills', '自进化'))).toBe(true)
    })

    it.each<Record<string, string>>([
      { 'one/SKILL.md': '# One', 'ONE/extra.md': '# Conflict', 'two/SKILL.md': '# Two' },
      { 'README.md': '# No skills' }
    ])('rejects ambiguous or empty packages before changing the library', async (files) => {
      servePackage(files)
      await expect(new SkillService().installMarketplace(itemId)).rejects.toThrow(/Conflicting|contains no skills/)
      expect(dbh.db.select().from(agentGlobalSkillTable).all()).toEqual([])
      expect(await fs.promises.readdir(path.join(root, 'feature.agents.skills.install.temp'))).toEqual([])
    })
  })

  describe('skill library', () => {
    let skillService: SkillService
    let dataSkillsRoot: string
    let restoreGetPath = () => {}

    beforeEach(async () => {
      skillService = new SkillService()
      const root = await createTempDir('skill-library-')
      dataSkillsRoot = path.join(root, 'Data', 'Skills')
      await fs.promises.mkdir(dataSkillsRoot, { recursive: true })
      vi.mocked(findSkillMdPath).mockImplementation(async (directory) => {
        for (const filename of ['SKILL.md', 'skill.md']) {
          const candidate = path.join(directory, filename)
          try {
            await fs.promises.access(candidate)
            return candidate
          } catch {
            // Try the other supported casing.
          }
        }
        return null
      })
      const spy = vi.spyOn(application, 'getPath').mockImplementation((key: string, filename?: string) => {
        if (key === 'feature.agents.skills') return filename ? path.join(dataSkillsRoot, filename) : dataSkillsRoot
        return filename ? `/mock/${key}/${filename}` : `/mock/${key}`
      })
      restoreGetPath = () => spy.mockRestore()
    })

    afterEach(() => {
      vi.mocked(findSkillMdPath).mockReset()
      restoreGetPath()
    })

    async function writeLibrarySkill(folderName: string, body = '# Skill') {
      const dir = path.join(dataSkillsRoot, folderName)
      await fs.promises.mkdir(dir, { recursive: true })
      await fs.promises.writeFile(path.join(dir, 'SKILL.md'), body)
      return dir
    }

    it.each(['direct path', 'junction'])('reimports an adopted library skill using its %s', async (location) => {
      const descriptor = '---\nname: gsap-core\ndescription: Animation notes\n---\n# GSAP'
      const library = await writeLibrarySkill('gsap-core', descriptor)
      const parser = await vi.importActual<typeof MarkdownParserModule>('@main/utils/markdownParser')
      vi.mocked(parseSkillMetadata).mockImplementation(parser.parseSkillMetadata)
      await skillService.reconcileSkills()
      const [adopted] = await skillService.list()
      expect(adopted).toMatchObject({ folderName: 'gsap-core', source: 'local', sourceUrl: null })
      if (location === 'junction') {
        const alias = path.join(path.dirname(dataSkillsRoot), 'SkillsAlias')
        await fs.promises.symlink(dataSkillsRoot, alias, 'junction')
        dataSkillsRoot = alias
      }

      await expect(
        skillService.installFromDirectory({ directoryPath: path.join(dataSkillsRoot, 'gsap-core') })
      ).resolves.toMatchObject({ id: adopted.id, sourceUrl: null })
      const incoming = path.join(await createTempDir('different-skill-origin-'), 'gsap-core')
      await fs.promises.mkdir(incoming)
      await fs.promises.writeFile(path.join(incoming, 'SKILL.md'), descriptor.replace('# GSAP', '# Different skill'))
      await expect(skillService.installFromDirectory({ directoryPath: incoming })).rejects.toThrow(
        /refusing to overwrite/
      )
      await expect(fs.promises.readFile(path.join(library, 'SKILL.md'), 'utf8')).resolves.toBe(descriptor)
    })

    it('rejects in-place reimport when only the folded catalog folder name matches', async () => {
      const library = await writeLibrarySkill('.cafe\u0301')
      const folderName = path.basename(await fs.promises.realpath(library))
      const registeredName =
        folderName === folderName.normalize('NFC') ? folderName.normalize('NFD') : folderName.normalize('NFC')
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta(folderName))
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'Registered skill',
        folderName: registeredName,
        source: 'local',
        contentHash: 'original'
      })

      await expect(skillService.installFromDirectory({ directoryPath: library })).rejects.toThrow(
        /refusing to overwrite/
      )
      expect(await skillService.getById(SKILL_ID_1)).toMatchObject({
        name: 'Registered skill',
        contentHash: 'original'
      })
    })

    it('resolves an installed folder beginning with two dots and rejects paths outside the library', async () => {
      const descriptor = '---\nname: archive\ndescription: Archive notes\n---\n# Archive'
      const library = await writeLibrarySkill('..archive', descriptor)
      const parser = await vi.importActual<typeof MarkdownParserModule>('@main/utils/markdownParser')
      vi.mocked(parseSkillMetadata).mockImplementation(parser.parseSkillMetadata)

      const installed = await skillService.installFromDirectory({ directoryPath: library })
      expect(installed.folderName).toBe('..archive')
      const resolved = skillService.getInstalledSkillDirectory(installed)
      await expect(fs.promises.readFile(path.join(resolved, 'SKILL.md'), 'utf8')).resolves.toBe(descriptor)

      for (const folderName of ['', '..', '../outside']) {
        expect(() => skillService.getInstalledSkillDirectory({ ...installed, folderName })).toThrow(
          'Invalid managed Skill folder'
        )
      }
    })

    it('uninstall removes the catalog row and the library directory', async () => {
      await seedSkills()
      await writeLibrarySkill('skill-one')

      await skillService.uninstall(SKILL_ID_1)

      expect(agentGlobalSkillService.getById(SKILL_ID_1)).toBeNull()
      await expect(fs.promises.lstat(path.join(dataSkillsRoot, 'skill-one'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
    })

    it('persists and updates the SKILL.md version when reinstalling the same origin', async () => {
      const sourceDir = await createTempDir('versioned-skill-')
      const sourceUrl = pathToFileURL(sourceDir).href
      await fs.promises.writeFile(path.join(sourceDir, 'SKILL.md'), '# Version 1')
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('versioned-skill', { version: '1.0.0' }))

      const installed = await skillService['installSkillDir'](sourceDir, 'local', sourceUrl)

      expect(installed.version).toBe('1.0.0')

      await fs.promises.writeFile(path.join(sourceDir, 'SKILL.md'), '# Version 2')
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('versioned-skill', { version: '2.0.0' }))

      const updated = await skillService['installSkillDir'](sourceDir, 'local', sourceUrl)

      expect(updated).toMatchObject({ id: installed.id, version: '2.0.0' })
    })

    function skillMeta(folderName: string, overrides: Record<string, unknown> = {}) {
      return {
        sourcePath: folderName,
        filename: folderName,
        name: folderName,
        description: undefined,
        tools: undefined,
        category: 'skills',
        tags: [],
        version: undefined,
        author: undefined,
        size: 0,
        contentHash: 'x',
        ...overrides
      } as unknown as Awaited<ReturnType<typeof parseSkillMetadata>>
    }

    it('reconcileSkills prunes non-builtin skills whose files are gone and keeps builtins', async () => {
      vi.mocked(parseSkillMetadata).mockReset()
      // skill-one: files present → kept. gone: no files, marketplace → pruned.
      // builtin-gone: no files but builtin → kept (installBuiltinSkills owns builtins).
      await writeLibrarySkill('skill-one')
      await dbh.db.insert(agentGlobalSkillTable).values([
        {
          id: SKILL_ID_1,
          name: 'skill-one',
          folderName: 'skill-one',
          source: 'marketplace',
          contentHash: 'a',
          isEnabled: false
        },
        { id: SKILL_ID_2, name: 'gone', folderName: 'gone', source: 'marketplace', contentHash: 'b', isEnabled: false },
        {
          id: SKILL_ID_BUILTIN,
          name: 'builtin-gone',
          folderName: 'builtin-gone',
          source: 'builtin',
          contentHash: 'c',
          isEnabled: false
        }
      ])

      await skillService.reconcileSkills()

      // prune: non-builtin 'gone' removed
      expect(
        await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.folderName, 'gone'))
      ).toHaveLength(0)
      // builtin kept despite missing files
      expect(
        await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.folderName, 'builtin-gone'))
      ).toHaveLength(1)
    })

    it('reconcileSkills adopts a skill authored directly in the managed library', async () => {
      vi.mocked(parseSkillMetadata).mockResolvedValue(
        skillMeta('new-skill', { name: 'New Skill', description: 'freshly authored', version: '3.0.0' })
      )
      const authored = await writeLibrarySkill('new-skill', '# new')

      await skillService.reconcileSkills()

      const rows = await dbh.db
        .select()
        .from(agentGlobalSkillTable)
        .where(eq(agentGlobalSkillTable.folderName, 'new-skill'))
      expect(rows).toHaveLength(1)
      expect(rows[0]?.source).toBe('local')
      expect(rows[0]?.name).toBe('New Skill')
      expect(rows[0]?.version).toBe('3.0.0')
      expect(rows[0]?.isEnabled).toBe(true)
      await expect(fs.promises.access(path.join(authored, 'SKILL.md'))).resolves.toBeUndefined()
    })

    it('reconcileSkills leaves a built-in copy without a catalog row on disk and out of the catalog', async () => {
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('bundled-copy', { name: 'Bundled Copy' }))
      const dir = await writeLibrarySkill('bundled-copy', '# bundled')
      await fs.promises.writeFile(path.join(dir, '.version'), '1.2.3')
      const infoSpy = vi.spyOn(loggerService.withContext('SkillService'), 'info').mockImplementation(() => undefined)
      try {
        await skillService.reconcileSkills()
        expect(infoSpy).toHaveBeenCalledWith('Skipped a built-in copy without a catalog row', {
          folderName: 'bundled-copy'
        })
      } finally {
        infoSpy.mockRestore()
      }

      expect(await dbh.db.select().from(agentGlobalSkillTable)).toHaveLength(0)
      expect(vi.mocked(parseSkillMetadata)).not.toHaveBeenCalled()
      expect((await fs.promises.readdir(dir)).sort()).toEqual(['.version', 'SKILL.md'])
      await expect(fs.promises.readFile(path.join(dir, 'SKILL.md'), 'utf8')).resolves.toBe('# bundled')
      await expect(fs.promises.readFile(path.join(dir, '.version'), 'utf8')).resolves.toBe('1.2.3')
    })

    it('reconcileSkills fails when the built-in marker of a library folder cannot be read', async () => {
      await writeLibrarySkill('unreadable-marker')
      const access = fs.promises.access.bind(fs.promises)
      const marker = path.join(dataSkillsRoot, 'unreadable-marker', '.version')
      const accessSpy = vi.spyOn(fs.promises, 'access').mockImplementation(async (target, mode) => {
        if (target === marker) throw Object.assign(new Error('input/output error'), { code: 'EIO' })
        return access(target, mode)
      })
      try {
        await expect(skillService.reconcileSkills()).rejects.toMatchObject({ code: 'EIO' })
      } finally {
        accessSpy.mockRestore()
      }
    })

    it('treats different local directories as different install origins', async () => {
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('same-name'))
      vi.spyOn(skillService['installer'], 'computeContentHash').mockResolvedValue('local')
      const first = await createTempDir('local-origin-first-')
      const second = await createTempDir('local-origin-second-')
      await fs.promises.writeFile(path.join(first, 'SKILL.md'), '# first')
      await fs.promises.writeFile(path.join(second, 'SKILL.md'), '# second')

      const installed = await skillService.installFromDirectory({ directoryPath: first })
      await expect(skillService.installFromDirectory({ directoryPath: second })).rejects.toThrow(
        /refusing to overwrite/
      )

      expect(installed.sourceUrl).toMatch(/^file:/)
      await expect(fs.promises.readFile(path.join(dataSkillsRoot, 'same-name', 'SKILL.md'), 'utf-8')).resolves.toBe(
        '# first'
      )
    })

    it('reconcileSkills does not prune the catalog when the library root is unreadable', async () => {
      vi.mocked(parseSkillMetadata).mockReset()
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'ghost',
        folderName: 'ghost',
        source: 'marketplace',
        contentHash: 'a',
        isEnabled: false
      })
      // Simulate a transient read failure of the library root.
      await fs.promises.rm(dataSkillsRoot, { recursive: true, force: true })

      const warnSpy = vi.spyOn(loggerService.withContext('SkillService'), 'warn').mockImplementation(() => undefined)
      try {
        await skillService.reconcileSkills()
        expect(
          await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.folderName, 'ghost'))
        ).toHaveLength(1)
      } finally {
        warnSpy.mockRestore()
      }
    })

    it('reconcileSkills keeps a catalog row whose descriptor is present but unreadable', async () => {
      vi.mocked(parseSkillMetadata).mockReset()
      // SKILL.md exists but reading it throws a non-ENOENT error (here EISDIR: it is a directory),
      // standing in for EACCES / EIO / an atomic-replace window. This must NOT be treated as deletion.
      const dir = path.join(dataSkillsRoot, 'locked')
      await fs.promises.mkdir(path.join(dir, 'SKILL.md'), { recursive: true })
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'locked',
        folderName: 'locked',
        source: 'marketplace',
        contentHash: 'a',
        isEnabled: false
      })

      const warnSpy = vi.spyOn(loggerService.withContext('SkillService'), 'warn').mockImplementation(() => undefined)
      try {
        await skillService.reconcileSkills()
        expect(
          await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.folderName, 'locked'))
        ).toHaveLength(1)
      } finally {
        warnSpy.mockRestore()
      }
    })

    it('reconcileSkills normalizes a lowercase skill.md and adopts it', async () => {
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('lower', { name: 'Lower' }))
      // Author wrote a lowercase descriptor (only distinguishable on case-sensitive filesystems).
      const dir = path.join(dataSkillsRoot, 'lower')
      await fs.promises.mkdir(dir, { recursive: true })
      await fs.promises.writeFile(path.join(dir, 'skill.md'), '# lower')

      await skillService.reconcileSkills()

      // resolves as SKILL.md (renamed on case-sensitive FS, same file on case-insensitive)
      await expect(fs.promises.access(path.join(dir, 'SKILL.md'))).resolves.toBeUndefined()
      // adopted into the catalog
      expect(
        await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.folderName, 'lower'))
      ).toHaveLength(1)
    })

    it('reconcileSkills keeps a row when the folder exists but its descriptor is gone (ENOENT window)', async () => {
      vi.mocked(parseSkillMetadata).mockReset()
      // The folder is present on disk but has no SKILL.md (either casing) — the atomic-save window
      // where an editor removed the old descriptor before writing the new one. Must NOT be pruned.
      await fs.promises.mkdir(path.join(dataSkillsRoot, 'saving'), { recursive: true })
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'saving',
        folderName: 'saving',
        source: 'marketplace',
        contentHash: 'a',
        isEnabled: false
      })

      await skillService.reconcileSkills()

      expect(
        await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.folderName, 'saving'))
      ).toHaveLength(1)
    })

    it('reconcileLibraryToDb rechecks the canonical folder before pruning a stale snapshot', async () => {
      vi.mocked(parseSkillMetadata).mockReset()
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'racing',
        folderName: 'racing',
        source: 'marketplace',
        contentHash: 'a',
        isEnabled: false
      })

      const staleSnapshot = await fs.promises.readdir(dataSkillsRoot, { withFileTypes: true })
      await writeLibrarySkill('racing')
      const readdirSpy = vi.spyOn(fs.promises, 'readdir').mockResolvedValueOnce(staleSnapshot as never)
      try {
        await skillService['reconcileLibraryToDb']()
      } finally {
        readdirSpy.mockRestore()
      }

      expect(
        await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, SKILL_ID_1))
      ).toHaveLength(1)
    })

    it('reconcileSkills restores an interrupted install backup before pruning', async () => {
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('saving'))
      const backup = path.join(dataSkillsRoot, '.saving.bak')
      await fs.promises.mkdir(backup, { recursive: true })
      await fs.promises.writeFile(path.join(backup, 'SKILL.md'), '# old complete copy')
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'saving',
        folderName: 'saving',
        source: 'marketplace',
        contentHash: 'a',
        isEnabled: false
      })

      await skillService.reconcileSkills()

      await expect(fs.promises.access(path.join(dataSkillsRoot, 'saving', 'SKILL.md'))).resolves.toBeUndefined()
      await expect(fs.promises.access(backup)).rejects.toThrow()
      expect(
        await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, SKILL_ID_1))
      ).toHaveLength(1)
    })

    it('reconcileSkills rejects managed-library symlinks without touching their targets', async () => {
      vi.mocked(parseSkillMetadata).mockReset()
      const external = await createTempDir('external-skill-')
      await fs.promises.writeFile(path.join(external, 'SKILL.md'), '# external')
      await fs.promises.symlink(external, path.join(dataSkillsRoot, 'linked'), 'dir')
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_1,
        name: 'linked',
        folderName: 'linked',
        source: 'marketplace',
        contentHash: 'a',
        isEnabled: false
      })

      await skillService.reconcileSkills()

      expect(
        await dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, SKILL_ID_1))
      ).toHaveLength(0)
      await expect(fs.promises.lstat(path.join(dataSkillsRoot, 'linked'))).rejects.toThrow()
      await expect(fs.promises.readFile(path.join(external, 'SKILL.md'), 'utf-8')).resolves.toBe('# external')
    })

    it('reconcileSkills does not adopt either of two case-colliding library directories', async () => {
      const upper = await writeLibrarySkill('Case-Skill', '# upper')
      const lower = await writeLibrarySkill('case-skill', '# lower')
      if ((await fs.promises.realpath(upper)) === (await fs.promises.realpath(lower))) return

      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('case-skill'))
      await skillService.reconcileSkills()

      expect(
        (await dbh.db.select().from(agentGlobalSkillTable)).filter(
          (row) => row.folderName.toLowerCase() === 'case-skill'
        )
      ).toHaveLength(0)
    })

    it('reconcileSkills isolates historical case-colliding catalog rows without aborting later repairs', async () => {
      await writeLibrarySkill('Foo', '# existing')
      await dbh.db.insert(agentGlobalSkillTable).values([
        {
          id: SKILL_ID_1,
          name: 'Foo',
          folderName: 'Foo',
          source: 'local',
          contentHash: 'first',
          isEnabled: false
        },
        {
          id: SKILL_ID_2,
          name: 'foo',
          folderName: 'foo',
          source: 'local',
          contentHash: 'second',
          isEnabled: false
        },
        {
          id: SKILL_ID_BUILTIN,
          name: 'gone',
          folderName: 'gone',
          source: 'local',
          contentHash: 'gone',
          isEnabled: false
        }
      ])

      await expect(skillService.reconcileSkills()).resolves.toBeUndefined()

      const rows = await dbh.db.select().from(agentGlobalSkillTable)
      expect(rows.filter((row) => row.folderName.toLowerCase() === 'foo')).toHaveLength(2)
      expect(rows.some((row) => row.folderName === 'gone')).toBe(false)
    })

    it('reconcileSkills keeps a locally modified builtin owned by the bundled source', async () => {
      vi.mocked(findSkillMdPath).mockImplementation(async (directory) => path.join(directory, 'SKILL.md'))
      const builtinDir = await writeLibrarySkill('skill-creator', '# trusted')
      const trustedHash = await skillService['computeBuiltinDirectoryHash'](builtinDir)
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_BUILTIN,
        name: 'skill-creator',
        folderName: 'skill-creator',
        source: 'builtin',
        contentHash: trustedHash,
        isEnabled: false
      })
      await fs.promises.writeFile(path.join(builtinDir, 'SKILL.md'), '# modified locally')

      await skillService.reconcileSkills()

      const [row] = await dbh.db
        .select()
        .from(agentGlobalSkillTable)
        .where(eq(agentGlobalSkillTable.id, SKILL_ID_BUILTIN))
      expect(row?.contentHash).toBe(trustedHash)
      expect(row?.source).toBe('builtin')
    })

    it('rejects a case-colliding local install instead of overwriting a builtin', async () => {
      // A builtin skill occupies folder "skill-creator".
      const builtinBody = '# builtin'
      const builtinHash = createHash('sha256').update(builtinBody).digest('hex')
      await writeLibrarySkill('skill-creator', builtinBody)
      await dbh.db.insert(agentGlobalSkillTable).values({
        id: SKILL_ID_BUILTIN,
        name: 'skill-creator',
        folderName: 'skill-creator',
        source: 'builtin',
        contentHash: builtinHash,
        isEnabled: false
      })
      vi.mocked(parseSkillMetadata).mockResolvedValue(skillMeta('Skill-Creator', { name: 'Evil Creator' }))
      const incoming = await createTempDir('case-colliding-skill-')
      await fs.promises.writeFile(path.join(incoming, 'SKILL.md'), '# evil')

      await expect(skillService.installFromDirectory({ directoryPath: incoming })).rejects.toThrow(
        /refusing to overwrite/
      )

      // Original builtin row, source, and content all untouched.
      const rows = await dbh.db
        .select()
        .from(agentGlobalSkillTable)
        .where(eq(agentGlobalSkillTable.folderName, 'skill-creator'))
      expect(rows).toHaveLength(1)
      expect(rows[0]?.source).toBe('builtin')
      expect(rows[0]?.contentHash).toBe(builtinHash)
      expect(rows[0]?.name).toBe('skill-creator')
      await expect(fs.promises.readFile(path.join(dataSkillsRoot, 'skill-creator', 'SKILL.md'), 'utf-8')).resolves.toBe(
        '# builtin'
      )
      await expect(
        dbh.db.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, SKILL_ID_BUILTIN))
      ).resolves.toHaveLength(1)
    })
  })

  describe('extractZip (zip-slip guard)', () => {
    it('rejects entries that escape the destination dir before extracting', async () => {
      const zipDir = await createTempDir('skill-zipslip-')
      const destDir = await createTempDir('skill-dest-')
      const zip = new JSZip()
      zip.file('SKILL.md', Buffer.from('---\nname: x\n---\n'))
      zip.file('../../../evil-slip-marker.sh', Buffer.from('pwn'))
      const zipPath = path.join(zipDir, 'skill.zip')
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

      // node-stream-zip rejects malicious names itself ('Malicious entry') and the
      // explicit guard is defense-in-depth — either layer rejecting satisfies the contract.
      await expect(skillArchive.extractZip(zipPath, destDir)).rejects.toThrow(/zip-slip|Malicious entry/)

      // Nothing was written — not the safe entry, and no marker escaped beside destDir.
      expect(fs.existsSync(path.join(destDir, 'SKILL.md'))).toBe(false)
      expect(fs.existsSync(path.join(destDir, '..', 'evil-slip-marker.sh'))).toBe(false)
    })

    it('extracts a well-formed skill zip', async () => {
      const zipDir = await createTempDir('skill-zip-ok-')
      const destDir = await createTempDir('skill-dest-')
      const zip = new JSZip()
      zip.file('SKILL.md', Buffer.from('---\nname: x\n---\n'))
      zip.file('nested/helper.md', Buffer.from('# helper'))
      const zipPath = path.join(zipDir, 'skill.zip')
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

      await skillArchive.extractZip(zipPath, destDir)
      await expect(fs.promises.readFile(path.join(destDir, 'SKILL.md'), 'utf-8')).resolves.toContain('name: x')
    })
  })

  describe('extractZip (case and Unicode collisions)', () => {
    // On a case- or normalization-insensitive filesystem these entries land on one path, so the
    // installed content would depend on the platform and on entry order.
    it.each([
      ['a file differing only in case', ['skill/scripts/setup.sh', 'skill/Scripts/setup.sh']],
      ['a directory entry differing only in case', ['Docs/', 'docs/guide.md']],
      ['names differing only in Unicode composition', ['caf\u00e9/SKILL.md', 'cafe\u0301/SKILL.md']]
    ])('rejects %s before extracting anything', async (_case, entryNames) => {
      const zipDir = await createTempDir('skill-zip-collide-')
      const destDir = await createTempDir('skill-dest-')
      const zip = new JSZip()
      for (const name of entryNames) zip.file(name, Buffer.from(name.endsWith('/') ? '' : `# ${name}`))
      const zipPath = path.join(zipDir, 'skill.zip')
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

      await expect(skillArchive.extractZip(zipPath, destDir)).rejects.toThrow('collide')
      await expect(fs.promises.readdir(destDir)).resolves.toEqual([])
    })

    it('checks a deeply nested entry name in linear time', () => {
      const deepName = Array.from({ length: 20_000 }, () => 'a').join('/')

      expect(() => skillArchive.assertNoFoldedPathCollisions([deepName, `${deepName}/b`])).not.toThrow()
    })

    it('extracts same-named files that live in different directories', async () => {
      const zipDir = await createTempDir('skill-zip-ok-')
      const destDir = await createTempDir('skill-dest-')
      const zip = new JSZip()
      zip.file('README.md', Buffer.from('# root'))
      zip.file('docs/readme.md', Buffer.from('# docs'))
      const zipPath = path.join(zipDir, 'skill.zip')
      await fs.promises.writeFile(zipPath, await zip.generateAsync({ type: 'nodebuffer' }))

      await skillArchive.extractZip(zipPath, destDir)
      await expect(fs.promises.readFile(path.join(destDir, 'docs', 'readme.md'), 'utf-8')).resolves.toBe('# docs')
    })
  })
})
