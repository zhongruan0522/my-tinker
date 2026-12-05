import { renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { SWRConfig } from 'swr'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ExternalOpenTargetResult } from '@shared/types/externalApp'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  open: vi.fn()
}))

vi.mock('@renderer/services/externalOpenTargetService', () => ({
  externalOpenTargetService: { list: mocks.list, open: mocks.open }
}))

import { useExternalOpenTargets } from '../useExternalOpenTargets'

const result: ExternalOpenTargetResult = {
  pathKind: 'file',
  recommendedTargetId: 'file_manager',
  targets: [
    { id: 'system_default', kind: 'system_default' },
    { id: 'file_manager', kind: 'file_manager' }
  ]
}

function TestSWRConfig({ children }: PropsWithChildren) {
  return <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>
}

describe('useExternalOpenTargets', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.list.mockResolvedValue(result)
  })

  it('queries same-extension files independently and preserves their own target lists', async () => {
    const firstResult = {
      ...result,
      targets: [{ id: 'system_default', kind: 'system_default' as const, name: 'Code' }]
    }
    const secondResult = {
      ...result,
      targets: [
        { id: 'system_default', kind: 'system_default' as const, name: 'Other' },
        { id: 'known:vscode', kind: 'application' as const, name: 'Visual Studio Code' }
      ]
    }
    mocks.list.mockImplementation(async (targetPath: string) =>
      targetPath === '/tmp/a.md' ? firstResult : secondResult
    )

    const { result: hook } = renderHook(
      () => ({
        first: useExternalOpenTargets('/tmp/a.md', 'file'),
        second: useExternalOpenTargets('/tmp/b.md', 'file')
      }),
      { wrapper: TestSWRConfig }
    )

    await waitFor(() => {
      expect(hook.current.first.data).toEqual(firstResult)
      expect(hook.current.second.data).toEqual(secondResult)
    })
    expect(mocks.list).toHaveBeenCalledTimes(2)
    expect(mocks.list).toHaveBeenCalledWith('/tmp/a.md', 'file')
    expect(mocks.list).toHaveBeenCalledWith('/tmp/b.md', 'file')
  })
})
