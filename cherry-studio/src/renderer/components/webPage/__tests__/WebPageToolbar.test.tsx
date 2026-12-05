// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { WebviewTag } from 'electron'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@renderer/i18n/locales/en-us.json'

import WebPageToolbar from '../WebPageToolbar'

vi.unmock('@cherrystudio/ui')
vi.unmock('react-i18next')

const mocks = vi.hoisted(() => ({ request: vi.fn(async () => ({})) }))
vi.mock('@renderer/ipc', () => ({ ipcApi: { request: mocks.request } }))

const i18n = createInstance()
beforeAll(async () => {
  await i18n.init({ lng: 'en', resources: { en: { translation: en } }, keySeparator: false })
})
beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

function createGuest({ url, canGoBack = false, canGoForward = false } = {}) {
  return {
    getURL: () => url,
    canGoBack: () => canGoBack,
    canGoForward: () => canGoForward,
    goBack: vi.fn(),
    goForward: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  } as unknown as WebviewTag
}

function setup(guest: WebviewTag, onReload = vi.fn()) {
  const view = render(
    <I18nextProvider i18n={i18n}>
      <WebPageToolbar
        pageId="openclaw-dashboard"
        url="http://127.0.0.1:18790/"
        webviewRef={{ current: guest }}
        webviewRevision={1}
        onReload={onReload}
      />
    </I18nextProvider>
  )
  return { ...view, onReload }
}

describe('WebPageToolbar', () => {
  it('offers back, forward, reload and opening the page in the browser', () => {
    setup(createGuest({ url: 'https://example.com/dashboard' }))

    expect(screen.getByRole('button', { name: 'Go Back' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Go Forward' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open in Browser' })).toBeInTheDocument()
  })

  it('enables back and forward only as far as the guest history goes', () => {
    const guest = createGuest({ url: 'https://example.com/dashboard', canGoBack: true })
    setup(guest)
    const back = screen.getByRole('button', { name: 'Go Back' })
    const forward = screen.getByRole('button', { name: 'Go Forward' })

    expect(back).toHaveAttribute('aria-disabled', 'false')
    expect(forward).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(back)
    fireEvent.click(forward)

    expect(guest.goBack).toHaveBeenCalledOnce()
    expect(guest.goForward).not.toHaveBeenCalled()
  })

  it('does nothing when the guest has no page to go back to', () => {
    const guest = createGuest({ url: 'https://example.com/dashboard' })
    setup(guest)

    fireEvent.click(screen.getByRole('button', { name: 'Go Back' }))

    expect(guest.goBack).not.toHaveBeenCalled()
  })

  it('reloads the guest through the page', () => {
    const { onReload } = setup(createGuest({ url: 'https://example.com/dashboard' }))

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    expect(onReload).toHaveBeenCalledOnce()
  })

  it('opens the address the guest currently shows in the system browser', async () => {
    setup(createGuest({ url: 'https://example.com/dashboard?tab=sessions' }))

    fireEvent.click(screen.getByRole('button', { name: 'Open in Browser' }))

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith(
        'system.shell.open_external_website',
        'https://example.com/dashboard?tab=sessions'
      )
    )
  })

  it('follows the guest history after a navigation', async () => {
    const url = 'https://example.com/dashboard'
    const addEventListener = vi.fn()
    const history = { canGoBack: false }
    const guest = {
      getURL: () => url,
      canGoBack: () => history.canGoBack,
      canGoForward: () => false,
      goBack: vi.fn(),
      goForward: vi.fn(),
      addEventListener,
      removeEventListener: vi.fn()
    } as unknown as WebviewTag
    setup(guest)

    // The guest reports its history through the navigation events the toolbar listens to.
    const navigate = addEventListener.mock.calls.find(([name]) => name === 'did-navigate')![1] as (
      event: unknown
    ) => void
    history.canGoBack = true
    act(() => navigate({ url: `${url}/tasks`, isMainFrame: true }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Go Back' })).toHaveAttribute('aria-disabled', 'false')
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open in Browser' }))
    expect(mocks.request).toHaveBeenCalledWith('system.shell.open_external_website', `${url}/tasks`)
  })

  it('offers no browser action while the guest shows an address the browser cannot open', () => {
    setup(createGuest({ url: 'chrome-error://chromewebdata/' }))

    expect(screen.queryByRole('button', { name: 'Open in Browser' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument()
  })
})
