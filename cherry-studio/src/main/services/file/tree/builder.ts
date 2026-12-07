/** Directory membership projection maintained from a leased filesystem observation. */

import { stat as nodeStat } from 'node:fs/promises'
import path from 'node:path'

import { loggerService } from '@logger'
import { type Disposable, Emitter } from '@main/core/lifecycle'
import type { AbsoluteFilePath } from '@shared/types/file'
import {
  type DirectoryTreeOptions,
  type SerializedTreeNode,
  TreeDir,
  TreeDirRoot,
  TreeFile,
  type TreeMutationEvent,
  type TreeNode
} from '@shared/utils/file'

import type { FileObservationService } from '../observation/FileObservationService'
import type { ObservationEvent, ObservationLease } from '../observation/WatchScope'
import type { CreateDirectoryWatcherOptions } from '../watcher'
import { type GitignorePredicate, loadGitignorePredicate } from './gitignore'
import { listDirectory as searchListDirectory } from './search'

const logger = loggerService.withContext('file/tree/builder')

interface ResolvedTreeOptions {
  readonly includeHidden: boolean
  readonly maxDepth: number
  readonly watchMissingRoot: boolean
}

function resolveOptions(options: DirectoryTreeOptions | undefined): ResolvedTreeOptions {
  return {
    includeHidden: options?.includeHidden ?? false,
    maxDepth: options?.maxDepth ?? Number.MAX_SAFE_INTEGER,
    watchMissingRoot: options?.watchMissingRoot ?? false
  }
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/')
}

async function findNearestExistingDirectory(absPath: string): Promise<string> {
  let candidate = normalizePath(path.posix.dirname(absPath))
  while (true) {
    try {
      const stats = await nodeStat(candidate)
      if (stats.isDirectory()) return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    const parent = normalizePath(path.posix.dirname(candidate))
    if (parent === candidate) {
      throw new Error(`No existing directory found above ${absPath}`)
    }
    candidate = parent
  }
}

export interface DirectoryTreeBuilder extends Disposable {
  readonly root: TreeDirRoot
  readonly isDisposed: boolean
  readonly onMutation: (listener: (e: TreeMutationEvent) => void) => Disposable
  /** O(1) lookup of any node by its absolute path. */
  getNode(absPath: string): TreeNode | null
  /** Snapshot the entire tree as a serializable DTO. */
  snapshot(): SerializedTreeNode
  /**
   * Synchronous dispose — fires the watcher's `close()` as a dangling
   * promise. Suitable for grace-timer fires and other paths where the
   * caller doesn't need to wait for OS-level FD release. The watcher's
   * `close()` rejection is logged but otherwise swallowed.
   */
  dispose(): void
  /**
   * Async dispose — same teardown sequence as `dispose()` but awaits
   * `watcher.disposeAsync()` so the caller can be sure FDs are released before
   * proceeding. Use this from `onStop()` and other shutdown paths that
   * may race with process exit; sync `dispose()`'s dangling promise can
   * lose its error log if the process exits first.
   */
  disposeAsync(): Promise<void>
}

class DirectoryTreeBuilderImpl implements DirectoryTreeBuilder {
  public root: TreeDirRoot
  private readonly map = new Map<string, TreeNode>()
  private readonly emitter = new Emitter<TreeMutationEvent>()
  public readonly onMutation = this.emitter.event
  private watcher: ObservationLease | null = null
  private watcherClosePromise: Promise<void> | null = null
  private readonly options: ResolvedTreeOptions
  private readonly rootPath: string
  private watcherRootPath: string
  // Loaded once during `init()`; what the user's `.gitignore` (plus the
  // always-on `.git` exclusion) says to skip. `null` until that load has
  // finished and when the rules could not be parsed; `null` matches nothing.
  private ignorePredicate: GitignorePredicate | null = null
  private disposed = false
  private initialEvents: ObservationEvent[] | null = []
  private rootMissingAtInit = false

  constructor(
    rootPath: string,
    options: ResolvedTreeOptions,
    private readonly observations: Pick<FileObservationService, 'acquire'>
  ) {
    this.rootPath = normalizePath(rootPath)
    this.watcherRootPath = this.rootPath
    this.options = options
    this.root = new TreeDirRoot(this.rootPath)
    this.map.set(this.rootPath, this.root)
  }

  private shouldIgnorePath(absPath: string): boolean {
    const normalized = normalizePath(absPath)
    const relativePath = path.posix.relative(this.rootPath, normalized)
    const isDescendant = relativePath !== '..' && !relativePath.startsWith('../')
    if (
      !this.options.includeHidden &&
      isDescendant &&
      relativePath.split('/').some((segment) => segment.startsWith('.'))
    ) {
      return true
    }
    return this.ignorePredicate?.(normalized) ?? false
  }

  async init(): Promise<void> {
    // Load `.gitignore` off the event loop before the scan starts — slow
    // FS reads (network shares, fuse) must not block other main-process
    // work during construction.
    this.ignorePredicate = await loadGitignorePredicate(this.rootPath)
    if (this.options.watchMissingRoot) {
      try {
        await nodeStat(this.rootPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        this.rootMissingAtInit = true
        this.watcherRootPath = await findNearestExistingDirectory(this.rootPath)
      }
    }
    await this.attachWatcher()
    await this.runInitialScan()
    if (this.initialEvents) {
      for (const event of this.initialEvents) await this.handleWatcherEvent(event)
    }
    this.initialEvents = null
    if (this.disposed) throw new Error('Directory observation interrupted during initial scan')
  }

  private async runInitialScan(): Promise<void> {
    if (this.options.watchMissingRoot) {
      try {
        await nodeStat(this.rootPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
    }

    // Let scan failures propagate. Swallowing them resolves file.tree.create
    // with an empty tree — indistinguishable from "the directory is genuinely
    // empty" to the renderer, which produces a silent regression (the user
    // sees an empty tree when ripgrep is missing or the root is unreadable).
    let paths: string[]
    try {
      paths = await searchListDirectory(this.rootPath, {
        recursive: true,
        maxDepth: this.options.maxDepth,
        includeHidden: this.options.includeHidden,
        includeFiles: true,
        includeDirectories: true,
        maxEntries: Number.MAX_SAFE_INTEGER
      })
    } catch (error) {
      if (this.options.watchMissingRoot && (error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }

    // Sort by depth ascending so parents always exist before children are
    // attached. Within a depth, sort alphabetically for stable display.
    // The gitignore predicate applies pre-stat — `search.listDirectory`
    // already prunes the obvious junk via ripgrep, but the predicate
    // catches anything the user listed in their own `.gitignore` plus
    // the always-on `.git` exclusion.
    const normalized = paths
      .map(normalizePath)
      .filter((p) => p !== this.rootPath)
      .filter((p) => !this.shouldIgnorePath(p))
    normalized.sort((a, b) => {
      const da = a.split('/').length
      const db = b.split('/').length
      if (da !== db) return da - db
      return a.localeCompare(b)
    })

    // Stat in parallel — classifies every path as a file or a directory.
    const classified = await Promise.all(
      normalized.map(async (p) => {
        try {
          const isDir = (await nodeStat(p)).isDirectory()
          return { path: p, isDir }
        } catch {
          return null
        }
      })
    )

    for (const item of classified) {
      if (!item) continue
      if (this.disposed) return
      this.insertNode(item.path, item.isDir ? 'directory' : 'file', /* emit */ false)
    }

    // After scan, sort children for stable display order (folders-first).
    this.root.walk((node) => {
      if (node.isTreeDir()) node.sortChildren()
    })
  }

  private attachWatcher(): Promise<void> {
    const rootDepthOffset = path.posix.relative(this.watcherRootPath, this.rootPath).split('/').filter(Boolean).length
    const watcherMaxDepth =
      this.options.maxDepth === Number.MAX_SAFE_INTEGER
        ? undefined
        : Math.max(0, this.options.maxDepth + rootDepthOffset)

    const watchOptions = {
      recursive: true,
      maxDepth: watcherMaxDepth,
      stabilityThresholdMs: 200,
      // A missing root can appear with children before chokidar attaches to
      // the new directory. Emit that first scan so the builder cannot miss
      // files created in the same burst as the root.
      emitInitial: this.rootMissingAtInit,
      filter: {
        kind: 'tree',
        root: this.rootPath,
        includeHidden: this.options.includeHidden,
        gitignoreRules: this.ignorePredicate?.rules,
        missingRoot: this.rootMissingAtInit
      }
    } satisfies CreateDirectoryWatcherOptions
    const key = JSON.stringify(['tree', this.watcherRootPath, this.rootPath, this.options])
    const watcher = this.observations.acquire(key, this.watcherRootPath as AbsoluteFilePath, watchOptions, (ev) => {
      if (this.initialEvents) {
        this.initialEvents.push(ev)
      } else {
        void this.handleWatcherEvent(ev)
      }
    })
    this.watcher = watcher
    return watcher.ready
  }

  private async handleWatcherEvent(ev: ObservationEvent): Promise<void> {
    if (this.disposed) return
    if (ev.kind === 'ready') return
    if (ev.kind === 'error' || ev.kind === 'stale') {
      this.emitter.fire({ type: 'status', coverage: ev.kind === 'error' ? 'unavailable' : 'stale' })
      this.dispose()
      return
    }

    const evPath = normalizePath(ev.path)
    if (evPath !== this.rootPath && !evPath.startsWith(`${this.rootPath}/`)) return
    // Belt-and-suspenders: chokidar's ignore predicate runs before
    // recursion, but in case of races (a `node_modules` event arrives
    // before chokidar processes the ignore for it), drop it here too.
    if (this.shouldIgnorePath(evPath)) return

    if (ev.kind === 'add' || ev.kind === 'addDir') {
      const isDir = ev.kind === 'addDir'
      this.insertNode(evPath, isDir ? 'directory' : 'file', /* emit */ true)
      return
    }

    if (ev.kind === 'unlink' || ev.kind === 'unlinkDir') {
      if (evPath === this.rootPath) {
        for (const child of Object.values(this.root.children)) {
          this.removeNode(child.path, /* emit */ true)
        }
        return
      }
      this.removeNode(evPath, /* emit */ true)
    }
  }

  /**
   * Attach a node at `absPath`. Walks up to ensure every intermediate parent
   * exists (creating it implicitly when the watcher delivers a deep file
   * before its enclosing directory event).
   */
  private insertNode(absPath: string, kind: 'file' | 'directory', emit: boolean): TreeNode | null {
    if (absPath === this.rootPath) return this.root
    if (!absPath.startsWith(`${this.rootPath}/`)) return null

    const existing = this.map.get(absPath)
    if (existing) return existing

    const parentPath = normalizePath(path.posix.dirname(absPath))
    const parent = this.ensureDirectory(parentPath)
    if (!parent) return null

    const basename = path.posix.basename(absPath)
    const node = kind === 'directory' ? new TreeDir({ path: absPath }) : new TreeFile({ path: absPath })

    parent.attachChild(node)
    this.map.set(absPath, node)

    if (emit) {
      this.emitter.fire({ type: 'added', path: absPath, kind, basename, parentPath })
    }
    return node
  }

  /**
   * Resolve / create a `TreeDir` chain up to `absPath`. Used both during
   * initial scan and during deep-add watcher events.
   */
  private ensureDirectory(absPath: string): TreeDir | null {
    const existing = this.map.get(absPath)
    if (existing && existing.isTreeDir()) return existing
    if (existing && !existing.isTreeDir()) {
      // A node already exists at this path but is the wrong kind — this can
      // happen on Windows when an "add" arrives before the prior "unlink".
      // Replace it.
      this.removeNode(absPath, /* emit */ false)
    }
    if (absPath === this.rootPath) return this.root
    if (!absPath.startsWith(`${this.rootPath}/`)) return null

    const parentPath = normalizePath(path.posix.dirname(absPath))
    const parent = this.ensureDirectory(parentPath)
    if (!parent) return null

    const dir = new TreeDir({ path: absPath })
    parent.attachChild(dir)
    this.map.set(absPath, dir)
    this.emitter.fire({
      type: 'added',
      path: absPath,
      kind: 'directory',
      basename: path.posix.basename(absPath),
      parentPath
    })
    return dir
  }

  private removeNode(absPath: string, emit: boolean): void {
    const node = this.map.get(absPath)
    if (!node) return

    // Recursively prune descendants from the map for directory removals.
    if (node.isTreeDir()) {
      const toDrop: string[] = []
      node.walk((n) => {
        if (n !== node) toDrop.push(n.path)
      })
      for (const p of toDrop) this.map.delete(p)
    }

    this.map.delete(absPath)
    node.remove()

    if (emit) this.emitter.fire({ type: 'removed', path: absPath })
  }

  getNode(absPath: string): TreeNode | null {
    return this.map.get(normalizePath(absPath)) ?? null
  }

  snapshot(): SerializedTreeNode {
    return this.root.toJSON()
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const watcher = this.watcher
    this.watcher = null
    this.emitter.dispose()
    this.map.clear()
    if (watcher) {
      this.watcherClosePromise = watcher
        .disposeAsync()
        .catch((err) => logger.error('Watcher close failed', err as Error))
    }
  }

  async disposeAsync(): Promise<void> {
    if (this.disposed) {
      await this.watcherClosePromise
      return
    }
    this.disposed = true
    // Capture the watcher before nulling so we can await its close. The
    // close() promise may take real time on slow / unmounted FS — that's
    // exactly the case sync `dispose()` punts on by leaving a dangling
    // promise. onStop / disposeAll callers prefer to wait.
    const watcher = this.watcher
    this.watcher = null
    this.emitter.dispose()
    this.map.clear()
    if (watcher) {
      this.watcherClosePromise = watcher
        .disposeAsync()
        .catch((err) => logger.error('Watcher close failed', err as Error))
      await this.watcherClosePromise
    }
  }
}

/**
 * Public factory. Awaits the initial scan so callers can synchronously read
 * `builder.root` / `builder.snapshot()` after the promise resolves.
 */
export async function createDirectoryTree(
  rootPath: string,
  options: DirectoryTreeOptions | undefined,
  observations: Pick<FileObservationService, 'acquire'>
): Promise<DirectoryTreeBuilder> {
  const resolved = resolveOptions(options)
  const builder = new DirectoryTreeBuilderImpl(rootPath, resolved, observations)
  try {
    await builder.init()
    return builder
  } catch (error) {
    await builder.disposeAsync()
    throw error
  }
}
