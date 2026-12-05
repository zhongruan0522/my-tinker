import { MockCacheUtils, mockCacheService } from '@test-mocks/renderer/CacheService'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useOpenTransientWebPage } from '../useOpenTransientWebPage'

const mocks = vi.hoisted(() => ({ openTab: vi.fn(), request: vi.fn(async () => ({})), hasTabHost: true }))
vi.mock('@renderer/hooks/tab', () => ({
  useOptionalTabsContext: () => (mocks.hasTabHost ? { openTab: mocks.openTab } : null)
}))
vi.mock('@renderer/ipc', () => ({ ipcApi: { request: mocks.request } }))
beforeEach(() => {
  vi.clearAllMocks()
  MockCacheUtils.resetMocks()
  mocks.hasTabHost = true
})

describe('useOpenTransientWebPage', () => {
  it('publishes the descriptor to every window before opening the tab', () => {
    const { result } = renderHook(useOpenTransientWebPage)

    act(() =>
      result.current({
        id: 'openclaw-dashboard',
        title: 'OpenClaw',
        url: 'http://127.0.0.1:18790',
        icon: 'cli:openclaw'
      })
    )

    expect(mockCacheService.getShared('web_page.transient_descriptor.openclaw-dashboard')).toEqual({
      title: 'OpenClaw',
      url: 'http://127.0.0.1:18790',
      icon: 'cli:openclaw'
    })
    expect(mocks.openTab).toHaveBeenCalledOnce()
    expect(mocks.openTab).toHaveBeenCalledWith('/app/web/openclaw-dashboard', {
      title: 'OpenClaw',
      icon: 'cli:openclaw',
      metadata: { transientWebPage: true }
    })
  })

  it('opens a page that has no icon', () => {
    const { result } = renderHook(useOpenTransientWebPage)

    act(() => result.current({ id: 's3-help', title: 'S3 Help', url: 'https://example.com/s3' }))

    expect(mocks.openTab).toHaveBeenCalledWith('/app/web/s3-help', {
      title: 'S3 Help',
      icon: undefined,
      metadata: { transientWebPage: true }
    })
    expect(mockCacheService.getShared('web_page.transient_descriptor.s3-help')).toEqual({
      title: 'S3 Help',
      url: 'https://example.com/s3',
      icon: undefined
    })
  })

  it('publishes the current address whenever a page is opened again', () => {
    const { result } = renderHook(useOpenTransientWebPage)
    const page = { id: 'hermes-dashboard', title: 'Hermes', url: 'http://127.0.0.1:49152' }

    act(() => result.current(page))
    act(() => result.current({ ...page, url: 'http://127.0.0.1:49153' }))

    expect(mockCacheService.getShared('web_page.transient_descriptor.hermes-dashboard')).toEqual({
      title: 'Hermes',
      url: 'http://127.0.0.1:49153',
      icon: undefined
    })
    // The same route without `forceNew`: the tabs provider focuses the tab that already shows the page.
    expect(mocks.openTab.mock.calls).toEqual([
      ['/app/web/hermes-dashboard', expect.anything()],
      ['/app/web/hermes-dashboard', expect.anything()]
    ])
    expect(mocks.openTab.mock.calls.every(([, options]) => options.forceNew === undefined)).toBe(true)
  })

  it('opens each page under its own route', () => {
    const { result } = renderHook(useOpenTransientWebPage)

    act(() => result.current({ id: 'codebuddy-web', title: 'CodeBuddy Code', url: 'http://127.0.0.1:4000' }))
    act(() => result.current({ id: 'local-agent-web-kilo', title: 'Kilo', url: 'http://127.0.0.1:4001' }))

    expect(mocks.openTab.mock.calls.map(([route]) => route)).toEqual([
      '/app/web/codebuddy-web',
      '/app/web/local-agent-web-kilo'
    ])
    expect(mockCacheService.getShared('web_page.transient_descriptor.codebuddy-web')).toMatchObject({
      url: 'http://127.0.0.1:4000'
    })
    expect(mockCacheService.getShared('web_page.transient_descriptor.local-agent-web-kilo')).toMatchObject({
      url: 'http://127.0.0.1:4001'
    })
  })

  it('hands the page to the system browser in a window without a tab host', () => {
    mocks.hasTabHost = false
    const { result } = renderHook(useOpenTransientWebPage)

    act(() => result.current({ id: 'cherrystudio-guide', title: 'User guide', url: 'https://example.com/docs' }))

    expect(mocks.request).toHaveBeenCalledWith('system.shell.open_external_website', 'https://example.com/docs')
    expect(mocks.openTab).not.toHaveBeenCalled()
    expect(mockCacheService.setShared).not.toHaveBeenCalled()
  })

  it('opens a local file through its path in a window without a tab host', () => {
    mocks.hasTabHost = false
    const { result } = renderHook(useOpenTransientWebPage)

    act(() => result.current({ id: 'guide', title: 'Guide', url: 'file:///tmp/guide.html' }))

    expect(mocks.request).toHaveBeenCalledWith('system.shell.open_path', '/tmp/guide.html')
    expect(mocks.openTab).not.toHaveBeenCalled()
  })
})
