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
        id: 'user-guide',
        title: 'User Guide',
        url: 'https://example.com/guide',
        icon: 'https://example.com/guide.png'
      })
    )

    expect(mockCacheService.getShared('web_page.transient_descriptor.user-guide')).toEqual({
      title: 'User Guide',
      url: 'https://example.com/guide',
      icon: 'https://example.com/guide.png'
    })
    expect(mocks.openTab).toHaveBeenCalledOnce()
    expect(mocks.openTab).toHaveBeenCalledWith('/app/web/user-guide', {
      title: 'User Guide',
      icon: 'https://example.com/guide.png',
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
    const page = { id: 'release-notes', title: 'Release notes', url: 'https://example.com/releases?v=1' }

    act(() => result.current(page))
    act(() => result.current({ ...page, url: 'https://example.com/releases?v=2' }))

    expect(mockCacheService.getShared('web_page.transient_descriptor.release-notes')).toEqual({
      title: 'Release notes',
      url: 'https://example.com/releases?v=2',
      icon: undefined
    })
    // The same route without `forceNew`: the tabs provider focuses the tab that already shows the page.
    expect(mocks.openTab.mock.calls).toEqual([
      ['/app/web/release-notes', expect.anything()],
      ['/app/web/release-notes', expect.anything()]
    ])
    expect(mocks.openTab.mock.calls.every(([, options]) => options.forceNew === undefined)).toBe(true)
  })

  it('opens each page under its own route', () => {
    const { result } = renderHook(useOpenTransientWebPage)

    act(() => result.current({ id: 'user-guide', title: 'User Guide', url: 'https://example.com/guide' }))
    act(() => result.current({ id: 's3-help', title: 'S3 Help', url: 'https://example.com/s3' }))

    expect(mocks.openTab.mock.calls.map(([route]) => route)).toEqual(['/app/web/user-guide', '/app/web/s3-help'])
    expect(mockCacheService.getShared('web_page.transient_descriptor.user-guide')).toMatchObject({
      url: 'https://example.com/guide'
    })
    expect(mockCacheService.getShared('web_page.transient_descriptor.s3-help')).toMatchObject({
      url: 'https://example.com/s3'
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
