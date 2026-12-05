import type { WebviewTag } from 'electron'
import { memo, useCallback, useEffect, useSyncExternalStore } from 'react'

import { loggerService } from '@logger'
import { dataApiService } from '@renderer/data/DataApiService'
import { useDataChange } from '@renderer/data/hooks/useDataChange'
import { useTabs } from '@renderer/hooks/tab'
import { useTopicBrowserGuest } from '@renderer/hooks/useTopicBrowserGuest'
import { useIpcOn } from '@renderer/ipc'
import {
  topicBrowserRuntimeService,
  type TopicBrowserRuntimeService
} from '@renderer/services/TopicBrowserRuntimeService'
import { getSidebarApp, tabBelongsToApp } from '@renderer/utils/sidebar'
import { getGuestAuthorizationKey } from '@renderer/utils/webviewGuest'
import { isDataApiNotFoundError } from '@shared/data/api/errors'
import { getWebviewPartition } from '@shared/utils/webviewSecurity'

import { BrowserCursorOverlay } from './BrowserCursorOverlay'
import { WebviewHost } from './WebviewHost'
import { WebviewSurface } from './WebviewSurface'

const logger = loggerService.withContext('TopicBrowserRuntimeHost')

function clearMessageSelection(): void {
  const messages = document.getElementById('messages')
  const selection = window.getSelection()
  if (!messages || !selection || selection.isCollapsed) return

  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (!selection.getRangeAt(index).intersectsNode(messages)) continue
    selection.removeAllRanges()
    return
  }
}

/** Window composition mounts this outside page Activity; the runtime owns its instances. */
export function TopicBrowserRuntimeHost() {
  useIpcOn('browser.guest.ensure_requested', ({ topicId, url, pageId, action, activate }) => {
    if (action === 'navigate') topicBrowserRuntimeService.navigate(topicId, pageId, url ?? 'about:blank')
    else topicBrowserRuntimeService.openPage(topicId, url, undefined, { pageId, activate })
  })
  useIpcOn('browser.pane.open_requested', ({ topicId, pageId }) => {
    if (pageId) topicBrowserRuntimeService.activate(topicId, pageId)
  })
  useIpcOn('browser.page.execution', ({ topicId, pageId, tabId, executing, webviewId }) => {
    const page = topicBrowserRuntimeService.get(topicId, pageId)
    if (page?.guest && (page.bindingId === tabId || (!page.bindingId && page.guest.getWebContentsId() === webviewId)))
      topicBrowserRuntimeService.update(topicId, { executing, bindingId: tabId }, pageId)
  })
  return <BrowserRuntimeHost />
}

function BrowserRuntimeHost() {
  const { tabs } = useTabs()
  const ids = useSyncExternalStore(topicBrowserRuntimeService.subscribe, topicBrowserRuntimeService.getIds)
  useEffect(() => {
    const app = getSidebarApp('assistants')
    const owners = new Map<string, string>()
    for (const tab of tabs) {
      if (tab.type !== 'route' || !app || !tabBelongsToApp(app, tab.url)) continue
      const topicId = app.conversationRoute?.keyFromUrl(tab.url)
      if (topicId) owners.set(tab.id, topicId)
    }
    topicBrowserRuntimeService.syncOwners(owners)
  }, [tabs])
  useEffect(() => () => topicBrowserRuntimeService.dispose(), [])
  useDataChange('/topics', (effects) => {
    if (!effects.some((effect) => effect.kind === 'membership')) return
    for (const topicId of topicBrowserRuntimeService.getIds()) {
      void dataApiService.get(`/topics/${topicId}`).catch((error) => {
        if (isDataApiNotFoundError(error)) topicBrowserRuntimeService.close(topicId)
        else logger.debug('Failed to check browser topic owner', { topicId, error })
      })
    }
  })

  return ids.map((topicId) => (
    <TopicBrowserGuests key={topicId} topicId={topicId} runtime={topicBrowserRuntimeService} />
  ))
}

function TopicBrowserGuests({ topicId, runtime }: { topicId: string; runtime: TopicBrowserRuntimeService }) {
  const pages = useSyncExternalStore(runtime.subscribe, () => runtime.getPages(topicId))
  return pages.map((page) => (
    <TopicBrowserGuest key={page.pageId} pageId={page.pageId} topicId={topicId} runtime={runtime} />
  ))
}

const TopicBrowserGuest = memo(function TopicBrowserGuest({
  topicId,
  pageId,
  runtime
}: {
  topicId: string
  pageId: string
  runtime: TopicBrowserRuntimeService
}) {
  const resource = useSyncExternalStore(runtime.subscribe, () => runtime.get(topicId, pageId))
  const guest = resource?.guest ?? null
  const tabId = useTopicBrowserGuest(topicId, guest, 0, pageId)
  useEffect(() => runtime.update(topicId, { bindingId: tabId }, pageId), [runtime, topicId, pageId, tabId])
  const onWebviewChange = useCallback(
    (webview: WebviewTag | null) =>
      runtime.update(
        topicId,
        { guest: webview, ready: false, title: '', favicon: undefined, bindingId: undefined, executing: false },
        pageId
      ),
    [runtime, topicId, pageId]
  )
  const onOverlaysChange = useCallback(
    (overlays: HTMLDivElement | null) => runtime.update(topicId, { overlays }, pageId),
    [runtime, topicId, pageId]
  )
  if (!resource) return null
  const { sourceUrl, securityProfile, anchor } = resource
  const authorization = getGuestAuthorizationKey(securityProfile, sourceUrl)
  return (
    <WebviewSurface
      anchor={anchor}
      guest={
        <WebviewHost
          key={authorization}
          id={`topic-browser:${topicId}:${pageId}`}
          src={sourceUrl}
          reloadKey={resource.reloadKey}
          partition={getWebviewPartition(securityProfile)}
          allowPopups
          className="inline-flex h-full w-full bg-white"
          testId="webview-browser-guest"
          onWebviewChange={onWebviewChange}
          onDomReady={(webview) =>
            runtime.update(
              topicId,
              { ready: true, loading: webview.isLoading(), url: webview.getURL(), title: webview.getTitle() },
              pageId
            )
          }
          onDidStartLoading={() => runtime.update(topicId, { loading: true, failed: false }, pageId)}
          onDidFinishLoad={() => runtime.update(topicId, { ready: true, loading: false }, pageId)}
          onDidStopLoading={() => runtime.update(topicId, { loading: false }, pageId)}
          onDidStartNavigation={(event) => {
            if (event.isMainFrame && !event.isInPlace)
              runtime.update(topicId, { title: '', favicon: undefined }, pageId)
          }}
          onDidNavigate={(event) => {
            if (!('isMainFrame' in event) || event.isMainFrame) runtime.update(topicId, { url: event.url }, pageId)
          }}
          onPageTitleUpdated={(event) => runtime.update(topicId, { title: event.title }, pageId)}
          onPageFaviconUpdated={(event) =>
            runtime.update(
              topicId,
              { favicon: event.favicons.find((url) => /^https?:\/\//i.test(url) || url.startsWith('data:image/')) },
              pageId
            )
          }
          onDidFailLoad={(event) => {
            if (event.isMainFrame && event.errorCode !== -3)
              runtime.update(topicId, { failed: true, ready: true, loading: false }, pageId)
          }}
        />
      }
      overlay={
        <>
          {tabId && guest && (
            <BrowserCursorOverlay
              key={tabId}
              topicId={topicId}
              tabId={tabId}
              guest={guest}
              active={!!anchor && resource.ready && !resource.failed}
              onPressed={clearMessageSelection}
            />
          )}
          <div ref={onOverlaysChange} className="contents" />
        </>
      }
    />
  )
})
