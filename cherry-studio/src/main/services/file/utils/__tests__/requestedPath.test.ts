import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fileErrorCodes } from '@shared/ipc/errors/file'

vi.mock('@application', async () => {
  const { mockApplicationFactory } = await import('@test-mocks/main/application')
  return mockApplicationFactory()
})

vi.mock('../../system', () => ({ safeOpen: vi.fn() }))

const { safeOpen } = await import('../../system')
const { application } = await import('@application')
const { resolveRequestedPath, openRequestPath } = await import('../requestedPath')

const HOME = '/home/alice'

function expectRejected(rawPath: string, reason: 'relative' | 'invalid'): void {
  try {
    resolveRequestedPath(rawPath)
    throw new Error(`expected ${JSON.stringify(rawPath)} to be rejected`)
  } catch (error) {
    expect(error).toMatchObject({
      code: fileErrorCodes.OPEN_TARGET_UNAVAILABLE,
      data: { path: rawPath, reason }
    })
  }
}

describe('resolveRequestedPath', () => {
  beforeEach(() => {
    vi.spyOn(application, 'getPath').mockImplementation((key: string) => {
      if (key === 'sys.home') return HOME
      throw new Error(`Unexpected application.getPath(${key})`)
    })
  })

  it('leaves an already-absolute path alone', () => {
    expect(resolveRequestedPath('/opt/output/logo.png')).toBe('/opt/output/logo.png')
  })

  it('expands a home-relative path', () => {
    expect(resolveRequestedPath('~/notes/draft.md')).toBe('/home/alice/notes/draft.md')
  })

  it('refuses a relative path', () => {
    expectRejected('assets/logo.png', 'relative')
  })

  it.each(['', '   '])('refuses an empty path %j', (rawPath) => {
    expectRejected(rawPath, 'invalid')
  })
})

describe('openRequestPath', () => {
  it.each([{ channel: 'system.shell.open_path' } as const, undefined])(
    'forwards context %j unchanged',
    async (context) => {
      vi.mocked(safeOpen).mockClear()
      await openRequestPath('/home/alice/report.docx', context)
      expect(safeOpen).toHaveBeenCalledExactlyOnceWith('/home/alice/report.docx', context)
    }
  )
})
