import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  request: vi.fn()
}))

vi.mock('@renderer/ipc', () => ({ ipcApi: { request: mocks.request } }))

import { externalOpenTargetService } from '../externalOpenTargetService'

describe('externalOpenTargetService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('forwards the renderer path kind when listing targets', async () => {
    const result = { pathKind: 'file', recommendedTargetId: 'system_default', targets: [] } as const
    mocks.request.mockResolvedValue(result)

    await expect(externalOpenTargetService.list('/tmp/Dockerfile', 'file')).resolves.toBe(result)
    expect(mocks.request).toHaveBeenCalledWith('external_app.target.list', {
      targetPath: '/tmp/Dockerfile',
      pathKind: 'file'
    })
  })

  it('opens a target through the main process', async () => {
    mocks.request.mockResolvedValue(undefined)

    await externalOpenTargetService.open('/tmp/report.pdf', 'file', 'system_default')

    expect(mocks.request).toHaveBeenCalledWith('external_app.target.open', {
      targetPath: '/tmp/report.pdf',
      pathKind: 'file',
      targetId: 'system_default'
    })
  })
})
