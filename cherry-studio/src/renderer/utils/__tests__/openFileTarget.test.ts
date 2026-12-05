import { describe, expect, it, vi } from 'vitest'

import { openFileTarget } from '../openFileTarget'

describe('openFileTarget', () => {
  it('opens a file in the file preview', async () => {
    const openFilePreview = vi.fn()
    const openPath = vi.fn()

    await openFileTarget('/data/a.md', { openFilePreview, openPath })

    expect(openFilePreview).toHaveBeenCalledWith('/data/a.md')
    expect(openPath).not.toHaveBeenCalled()
  })

  it('routes everything through openPath when no preview pane is wired', async () => {
    const openPath = vi.fn()

    await openFileTarget('/data/a.md', { openPath })

    expect(openPath).toHaveBeenCalledWith('/data/a.md')
  })

  it('invokes onError and never rejects when opening throws', async () => {
    const onError = vi.fn()
    const openFilePreview = vi.fn().mockRejectedValue(new Error('boom'))

    await expect(openFileTarget('/data/a.md', { openFilePreview, onError })).resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledTimes(1)
  })
})
