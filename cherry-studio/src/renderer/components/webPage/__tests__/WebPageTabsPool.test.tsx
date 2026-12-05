import { MockCacheUtils } from '@test-mocks/renderer/CacheService'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { WebviewTag } from 'electron'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CommandContextKeyProvider } from '@renderer/components/command/CommandContextKeyProvider'
import { TabsProvider } from '@renderer/components/layout/TabsProvider'
import TransientWebPage from '@renderer/components/webPage/TransientWebPage'
import { cacheService } from '@renderer/data/CacheService'
import { useCommandContextSnapshot } from '@renderer/hooks/command'
import { useTabs } from '@renderer/hooks/tab'
import { useOpenTransientWebPage } from '@renderer/hooks/useOpenTransientWebPage'
import { MAX_KEEP_ALIVE_WEB_PAGES } from '@renderer/utils/transientWebPage'

import { webPageRuntimeService } from '../WebPageTabsPool'
import WebPageTabsPool from '../WebPageTabsPool'

vi.unmock('@renderer/data/hooks/useCache')

// Labels resolve to their keys, so the suite does not depend on the test runner's language.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } })
}))

const mocks = vi.hoisted(() => ({ request: vi.fn(async () => ({})) }))
vi.mock('@renderer/ipc', () => ({ ipcApi: { request: mocks.request }, useIpcOn: vi.fn() }))
vi.mock('@renderer/components/WebviewSearch', () => ({
  default: ({ isWebviewReady, targetId }: { isWebviewReady: boolean; targetId: string }) => (
    <output data-testid="page-search" data-page={targetId} data-ready={String(isWebviewReady)} />
  )
}))

const queryGuest = (pageId: string) => document.querySelector<WebviewTag>(`webview[data-web-page-id="${pageId}"]`)
const getGuest = (pageId: string) => {
  const guest = queryGuest(pageId)
  expect(guest).not.toBeNull()
  return guest!
}
/** The guest announces itself through the same event Electron emits. */
const takeReady = (guest: WebviewTag, url: string) => {
  guest.getURL = () => url
  guest.canGoBack = () => false
  guest.canGoForward = () => false
  guest.getWebContentsId = () => 42
  act(() => {
    guest.dispatchEvent(new Event('dom-ready'))
  })
}
const poolOf = (guest: WebviewTag) => guest.closest('[data-web-page-tabs-pool]')!
const focusFlag = () => screen.getByTestId('webview-focused')

function FocusFlag() {
  const context = useCommandContextSnapshot()
  return <output data-testid="webview-focused">{String(context.get('webview.focused'))}</output>
}

function Controls() {
  const tabs = useTabs()
  const openWebPage = useOpenTransientWebPage()
  const [nextPageIndex, setNextPageIndex] = useState(0)
  const tabAt = (url: string) => tabs.tabs.find((tab) => tab.url === url)!
  return (
    <>
      <button
        type="button"
        onClick={() => openWebPage({ id: 'a', title: 'Page A', url: 'https://a.example.com/', icon: 'cli:a' })}>
        Open A
      </button>
      <button type="button" onClick={() => openWebPage({ id: 'b', title: 'Page B', url: 'https://b.example.com/' })}>
        Open B
      </button>
      <button
        type="button"
        onClick={() => openWebPage({ id: 'a', title: 'Page A', url: 'https://a.example.com/restarted' })}>
        Open A again
      </button>
      <button type="button" onClick={() => tabs.openTab('/app/web/missing', { title: 'Missing' })}>
        Open missing page
      </button>
      <button type="button" onClick={() => tabs.setActiveTab('home')}>
        Show home
      </button>
      <button
        type="button"
        onClick={() => {
          openWebPage({
            id: `page-${nextPageIndex}`,
            title: `Page ${nextPageIndex}`,
            url: `https://page-${nextPageIndex}.example.com/`
          })
          setNextPageIndex((index) => index + 1)
        }}>
        Open page {nextPageIndex}
      </button>
      <button type="button" onClick={() => tabs.setActiveTab(tabAt('/app/web/page-0').id)}>
        Show page 0
      </button>
      <button type="button" onClick={() => tabs.closeTab(tabAt('/app/web/a').id)}>
        Close A
      </button>
      <button type="button" onClick={() => tabs.closeTab(tabAt('/app/web/b').id)}>
        Close B
      </button>
      <button type="button" onClick={() => tabs.pinTab(tabAt('/app/web/a').id)}>
        Pin A
      </button>
      <button type="button" onClick={() => tabs.updateTab(tabAt('/app/web/a').id, { isDormant: true })}>
        Sleep A
      </button>
      <output aria-label="open-tabs">
        {tabs.tabs.map((tab) => `${tab.id === tabs.activeTabId ? '*' : ''}${tab.url}`).join(',')}
      </output>
      <output aria-label="page-a-tab">
        {tabs.tabs
          .filter((tab) => tab.url === '/app/web/a')
          .map((tab) => `${tab.title}|${tab.icon}|${tab.isPinned === true}|${String(tab.metadata?.transientWebPage)}`)
          .join(',')}
      </output>
      <WebPageTabsPool />
      {/* What the shell mounts for each awake tab: the route page of the web page. */}
      {tabs.tabs
        .filter((tab) => !tab.isDormant && tab.url.startsWith('/app/web/'))
        .map((tab) => (
          <TransientWebPage key={tab.id} pageId={tab.url.slice('/app/web/'.length)} />
        ))}
      <FocusFlag />
    </>
  )
}

const mount = () =>
  render(
    <CommandContextKeyProvider>
      <TabsProvider>
        <Controls />
      </TabsProvider>
    </CommandContextKeyProvider>
  )

beforeEach(() => {
  MockCacheUtils.resetMocks()
  webPageRuntimeService.dispose()
  mocks.request.mockClear()
})
afterEach(cleanup)

describe('transient web page guests', () => {
  it('mounts the guest of an opened page in the shared site session, under the page toolbar', async () => {
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole('button', { name: 'Open A' }))

    const guest = getGuest('a')
    expect(guest).toHaveAttribute('src', 'https://a.example.com/')
    expect(guest).toHaveAttribute('partition', 'persist:webview')
    expect(guest).toHaveAttribute('allowpopups', 'true')
    expect(poolOf(guest)).toHaveStyle({ visibility: 'visible' })
    expect(poolOf(guest)).toHaveAttribute('aria-hidden', 'false')
    expect(screen.getByLabelText('open-tabs')).toHaveTextContent('/app/chat,*/app/web/a')
    expect(screen.getByLabelText('page-a-tab')).toHaveTextContent('Page A|cli:a|false|true')
    expect(screen.getByRole('button', { name: 'webPage.toolbar.back' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'webPage.toolbar.reload' })).toBeInTheDocument()
    expect(screen.getByTestId('page-search')).toHaveAttribute('data-ready', 'false')
  })

  it('keeps the page tab unpinned and out of the stored session', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))

    await user.click(screen.getByRole('button', { name: 'Pin A' }))

    expect(screen.getByLabelText('page-a-tab')).toHaveTextContent('Page A|cli:a|false|true')
    // Nothing of the page reaches the session store, so the next start cannot restore a dead tab.
    const storedUrls = () => cacheService.getPersist('ui.tab.normal_tabs').map((tab) => tab.url)
    await waitFor(() => expect(storedUrls()).toContain('/app/chat'))
    expect(storedUrls()).not.toContain('/app/web/a')
  })

  it('keeps the guest of a page whose tab went dormant', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))
    const guest = getGuest('a')

    await user.click(screen.getByRole('button', { name: 'Show home' }))
    await user.click(screen.getByRole('button', { name: 'Sleep A' }))

    expect(screen.queryByTestId('page-search')).not.toBeInTheDocument()
    expect(getGuest('a')).toBe(guest)

    await user.click(screen.getByRole('button', { name: 'Open A' }))

    expect(getGuest('a')).toBe(guest)
    expect(screen.getByTestId('page-search')).toBeInTheDocument()
  })

  it('reloads the guest on request once the page has loaded', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))
    const guest = getGuest('a')
    guest.reload = vi.fn()

    takeReady(guest, 'https://a.example.com/')
    expect(screen.getByTestId('page-search')).toHaveAttribute('data-ready', 'true')

    await user.click(screen.getByRole('button', { name: 'webPage.toolbar.reload' }))

    expect(guest.reload).toHaveBeenCalledOnce()
  })

  it('keeps the guest alive while another tab is in front and shows it again on return', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))
    const guest = getGuest('a')

    await user.click(screen.getByRole('button', { name: 'Show home' }))

    expect(getGuest('a')).toBe(guest)
    expect(poolOf(guest)).toHaveStyle({ visibility: 'hidden' })

    await user.click(screen.getByRole('button', { name: 'Open A' }))

    expect(getGuest('a')).toBe(guest)
    expect(poolOf(guest)).toHaveStyle({ visibility: 'visible' })
    expect(screen.getByLabelText('open-tabs')).toHaveTextContent('/app/chat,*/app/web/a')
  })

  it('shows only the guest of the page that is in front', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))
    await user.click(screen.getByRole('button', { name: 'Open B' }))

    const a = getGuest('a')
    const b = getGuest('b')
    expect(a.parentElement).toHaveStyle({ display: 'none' })
    expect(b.parentElement).toHaveStyle({ display: 'block' })
    expect(screen.getAllByTestId('page-search').map((search) => search.getAttribute('data-page'))).toEqual(['a', 'b'])
    expect(poolOf(b)).toHaveStyle({ visibility: 'visible' })
  })

  it('releases the page left longest ago once the pool is full and loads it again when it is shown', async () => {
    // Each page is opened a little later than the one before it.
    let clock = 0
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => ++clock)
    try {
      const user = userEvent.setup()
      mount()

      for (let index = 0; index <= MAX_KEEP_ALIVE_WEB_PAGES; index++) {
        await user.click(screen.getByRole('button', { name: `Open page ${index}` }))
      }

      expect(webPageRuntimeService.getSnapshot().map((resource) => resource.key)).toEqual(
        Array.from({ length: MAX_KEEP_ALIVE_WEB_PAGES }, (_, index) => `web-page:page-${index + 1}`)
      )
      expect(queryGuest('page-0')).toBeNull()
      expect(getGuest('page-10')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Show page 0' }))

      expect(getGuest('page-0')).toHaveAttribute('src', 'https://page-0.example.com/')
      expect(queryGuest('page-1')).toBeNull()
      expect(getGuest('page-10')).toBeInTheDocument()
    } finally {
      dateNow.mockRestore()
    }
  })

  it('focuses the tab of a page that is opened again and moves its guest to the new address', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))
    const guest = getGuest('a')
    await user.click(screen.getByRole('button', { name: 'Show home' }))

    await user.click(screen.getByRole('button', { name: 'Open A again' }))

    expect(screen.getByLabelText('open-tabs').textContent?.match(/\/app\/web\/a/g)).toHaveLength(1)
    expect(screen.getByLabelText('open-tabs')).toHaveTextContent('/app/chat,*/app/web/a')
    expect(getGuest('a')).toBe(guest)
    expect(guest).toHaveAttribute('src', 'https://a.example.com/restarted')
  })

  it('releases a guest once the last tab showing its page closes', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))
    await user.click(screen.getByRole('button', { name: 'Open B' }))

    await user.click(screen.getByRole('button', { name: 'Close B' }))

    expect(queryGuest('b')).toBeNull()
    expect(getGuest('a')).toBeInTheDocument()
    expect(webPageRuntimeService.getSnapshot().map((resource) => resource.key)).toEqual(['web-page:a'])
  })

  it('lets a visible guest hold the focus flag of the host shortcuts only while it has the focus', async () => {
    const user = userEvent.setup()
    mount()
    expect(focusFlag()).toHaveTextContent('false')

    await user.click(screen.getByRole('button', { name: 'Open A' }))
    const guest = getGuest('a')
    act(() => {
      guest.dispatchEvent(new Event('focus'))
    })
    expect(focusFlag()).toHaveTextContent('true')

    act(() => {
      guest.dispatchEvent(new Event('blur'))
    })
    expect(focusFlag()).toHaveTextContent('false')

    act(() => {
      guest.dispatchEvent(new Event('focus'))
    })
    expect(focusFlag()).toHaveTextContent('true')

    // Leaving the tab takes the guest out of view, whether or not it reports a blur.
    await user.click(screen.getByRole('button', { name: 'Show home' }))

    expect(focusFlag()).toHaveTextContent('false')
  })

  it('drops the focus flag when the focused guest is released', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open A' }))
    act(() => {
      getGuest('a').dispatchEvent(new Event('focus'))
    })
    expect(focusFlag()).toHaveTextContent('true')

    await user.click(screen.getByRole('button', { name: 'Close A' }))

    expect(queryGuest('a')).toBeNull()
    expect(focusFlag()).toHaveTextContent('false')
  })
})

describe('transient web page', () => {
  it('reports a page without a descriptor once the shared cache has synced', async () => {
    MockCacheUtils.setSharedCacheReady(false)
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole('button', { name: 'Open missing page' }))

    expect(screen.queryByTestId('page-search')).not.toBeInTheDocument()
    expect(screen.queryByText('webPage.not_found')).not.toBeInTheDocument()

    act(() => {
      MockCacheUtils.setSharedCacheReady(true)
    })

    expect(screen.getByText('webPage.not_found')).toBeInTheDocument()
    expect(queryGuest('missing')).toBeNull()
  })

  it('shows a page whose descriptor arrives from another window', async () => {
    const user = userEvent.setup()
    mount()
    await user.click(screen.getByRole('button', { name: 'Open missing page' }))
    expect(screen.getByText('webPage.not_found')).toBeInTheDocument()

    // A detached tab's window receives the descriptor of its page through the shared cache.
    act(() => {
      cacheService.setShared('web_page.transient_descriptor.missing', {
        title: 'Found',
        url: 'https://found.example.com/'
      })
    })

    expect(getGuest('missing')).toHaveAttribute('src', 'https://found.example.com/')
    expect(screen.queryByText('webPage.not_found')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'webPage.toolbar.reload' })).toBeInTheDocument()
  })
})
