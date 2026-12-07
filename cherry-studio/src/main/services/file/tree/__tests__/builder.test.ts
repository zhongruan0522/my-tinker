import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TreeMutationEvent } from '@shared/utils/file'

import type { DirectoryTreeBuilder } from '../builder'
import { tryTestRipgrepPath } from './ripgrepTestUtils'
import { createObservedDirectoryTree as createDirectoryTree } from './treeTestUtils'

// Production resolves ripgrep via BinaryManager (`getBinaryPath('rg')`), which
// reads cherry.bin / mise shims — neither is populated under vitest. Point it
// at the test ripgrep binary so the underlying directory scan spawns a real ripgrep.
vi.mock('@main/utils/binaryResolver', async () => {
  const { tryTestRipgrepPath: tryPath } = await import('./ripgrepTestUtils')
  const resolvedRgPath = tryPath() ?? '/nonexistent/rg'
  return {
    getBinaryPath: async (name?: string) => (name === 'rg' ? resolvedRgPath : (name ?? ''))
  }
})

vi.mock('@main/utils/binaryEnv', () => ({
  getBinaryExecutionEnv: () => ({})
}))

const ripgrepAvailable = tryTestRipgrepPath() !== null

const waitForEvent = (
  builder: DirectoryTreeBuilder,
  predicate: (e: TreeMutationEvent) => boolean,
  timeoutMs = 4000
): Promise<TreeMutationEvent> => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      sub.dispose()
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for tree event`))
    }, timeoutMs)
    const sub = builder.onMutation((e) => {
      if (predicate(e)) {
        clearTimeout(timer)
        sub.dispose()
        resolve(e)
      }
    })
  })
}

describe.skipIf(!ripgrepAvailable)('createDirectoryTree — initial scan', () => {
  let tmp: string
  beforeEach(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'cherry-tree-scan-'))
  })
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true })
  })

  it('builds and indexes a nested tree', async () => {
    const skillFile = path.join(tmp, 'SKILL.md')
    const referenceFile = path.join(tmp, 'reference.md')
    const subdir = path.join(tmp, 'scripts')
    await mkdir(subdir)
    await writeFile(skillFile, '# Skill')
    await writeFile(referenceFile, 'reference')
    await writeFile(path.join(subdir, 'run.sh'), 'echo')

    const builder = await createDirectoryTree(tmp)
    try {
      expect(builder.root.path).toBe(tmp.replace(/\\/g, '/'))
      expect(builder.root.hasChild('SKILL.md')).toBe(true)
      expect(builder.root.hasChild('reference.md')).toBe(true)
      expect(builder.getNode(skillFile)).toBe(builder.root.children['SKILL.md'])
      expect(builder.getNode(referenceFile)).toBe(builder.root.children['reference.md'])
      expect(builder.getNode(path.join(tmp, 'missing.md'))).toBeNull()

      const sub = builder.root.children['scripts']
      expect(sub?.isTreeDir() && sub.hasChild('run.sh')).toBe(true)
      expect(builder.getNode(subdir)).toBe(sub)
    } finally {
      await builder.disposeAsync()
    }
    expect(builder.getNode(skillFile)).toBeNull()
  })

  it('honors the root .gitignore so chokidar does not EMFILE on real repos', async () => {
    // What git would skip, the watcher should skip too. The hardcoded
    // exclusion list is gone; the user's `.gitignore` drives the
    // predicate.
    await writeFile(path.join(tmp, '.gitignore'), 'node_modules\ndist\n')
    await writeFile(path.join(tmp, 'app.ts'), 'src')
    await mkdir(path.join(tmp, 'node_modules'))
    await mkdir(path.join(tmp, 'node_modules', 'lodash'))
    await writeFile(path.join(tmp, 'node_modules', 'lodash', 'index.js'), '/*lodash*/')
    await mkdir(path.join(tmp, 'dist'))
    await writeFile(path.join(tmp, 'dist', 'bundle.js'), '/*bundle*/')

    const builder = await createDirectoryTree(tmp)
    try {
      expect(builder.root.hasChild('app.ts')).toBe(true)
      expect(builder.root.hasChild('node_modules')).toBe(false)
      expect(builder.root.hasChild('dist')).toBe(false)
      expect(builder.getNode(path.join(tmp, 'node_modules', 'lodash', 'index.js'))).toBeNull()
    } finally {
      await builder.disposeAsync()
    }
  })
})

describe.skipIf(!ripgrepAvailable)('createDirectoryTree — watcher mutations', () => {
  let tmp: string
  beforeEach(async () => {
    tmp = await mkdtemp(path.join(tmpdir(), 'cherry-tree-watch-'))
  })
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true })
  })

  it('ignores hidden files after an allowed missing root appears and observes visible artifacts', async () => {
    const root = path.join(tmp, 'system-root')
    const builder = await createDirectoryTree(root, { watchMissingRoot: true })
    try {
      expect(builder.root.children).toEqual({})

      const events: TreeMutationEvent[] = []
      const subscription = builder.onMutation((event) => events.push(event))
      const addedPromise = waitForEvent(
        builder,
        (event) => event.type === 'added' && event.path.endsWith('/artifact.md'),
        10_000
      )
      await mkdir(root)
      await mkdir(path.join(root, '.claude'))
      await writeFile(path.join(root, '.claude', 'plugins.json'), '{}')
      await mkdir(path.join(root, 'output'))
      await writeFile(path.join(root, 'output', '.result.json'), '{}')
      await writeFile(path.join(root, 'artifact.md'), '# Artifact')

      await addedPromise
      subscription.dispose()
      expect(events.some((event) => 'path' in event && event.path.includes('/.claude'))).toBe(false)
      expect(events.some((event) => 'path' in event && event.path.endsWith('/.result.json'))).toBe(false)
      expect(builder.getNode(path.join(root, '.claude'))).toBeNull()
      expect(builder.getNode(path.join(root, '.claude', 'plugins.json'))).toBeNull()
      expect(builder.getNode(path.join(root, 'output'))).not.toBeNull()
      expect(builder.getNode(path.join(root, 'output', '.result.json'))).toBeNull()
      expect(builder.getNode(path.join(root, 'artifact.md'))).not.toBeNull()
    } finally {
      await builder.disposeAsync()
    }
  })

  it('emits "added" when a new file appears on disk', async () => {
    const builder = await createDirectoryTree(tmp)
    try {
      const eventPromise = waitForEvent(builder, (e) => e.type === 'added' && e.path.endsWith('/added.md'))
      await writeFile(path.join(tmp, 'added.md'), 'fresh')
      const event = (await eventPromise) as Extract<TreeMutationEvent, { type: 'added' }>
      expect(event.kind).toBe('file')
      expect(event.basename).toBe('added.md')
      expect(builder.getNode(path.join(tmp, 'added.md'))).not.toBeNull()
    } finally {
      await builder.disposeAsync()
    }
  })

  it('emits "added" for newly-created sub-directories', async () => {
    const builder = await createDirectoryTree(tmp)
    try {
      const eventPromise = waitForEvent(builder, (e) => e.type === 'added' && e.path.endsWith('/sub'))
      await mkdir(path.join(tmp, 'sub'))
      const event = (await eventPromise) as Extract<TreeMutationEvent, { type: 'added' }>
      expect(event.kind).toBe('directory')
      expect(builder.getNode(path.join(tmp, 'sub'))?.isTreeDir()).toBe(true)
    } finally {
      await builder.disposeAsync()
    }
  })

  it('emits "removed" when a tracked file is deleted', async () => {
    await writeFile(path.join(tmp, 'gone.md'), 'bye')
    const builder = await createDirectoryTree(tmp)
    try {
      const eventPromise = waitForEvent(builder, (e) => e.type === 'removed' && e.path.endsWith('/gone.md'))
      await rm(path.join(tmp, 'gone.md'))
      await eventPromise
      expect(builder.getNode(path.join(tmp, 'gone.md'))).toBeNull()
      expect(builder.root.hasChild('gone.md')).toBe(false)
    } finally {
      await builder.disposeAsync()
    }
  })

  it('surfaces a removed-then-added pair when a file is renamed in place', async () => {
    await writeFile(path.join(tmp, 'old.md'), 'x')
    const builder = await createDirectoryTree(tmp)
    try {
      const removedPromise = waitForEvent(builder, (e) => e.type === 'removed' && e.path.endsWith('/old.md'))
      const addedPromise = waitForEvent(builder, (e) => e.type === 'added' && e.path.endsWith('/new.md'))
      await rename(path.join(tmp, 'old.md'), path.join(tmp, 'new.md'))
      await removedPromise
      await addedPromise
      expect(builder.getNode(path.join(tmp, 'old.md'))).toBeNull()
      expect(builder.getNode(path.join(tmp, 'new.md'))).not.toBeNull()
    } finally {
      await builder.disposeAsync()
    }
  })

  it('snapshot() returns a JSON tree without parent cycles', async () => {
    await writeFile(path.join(tmp, 'a.md'), '1')
    await mkdir(path.join(tmp, 's'))
    await writeFile(path.join(tmp, 's', 'b.md'), '2')

    const builder = await createDirectoryTree(tmp)
    try {
      const snap = builder.snapshot()
      expect(snap.kind).toBe('directory')
      expect(JSON.stringify(snap)).toMatch(/"a\.md"/)
      expect(JSON.stringify(snap)).not.toMatch(/parent/)
    } finally {
      await builder.disposeAsync()
    }
  })
})
