import type { DidStartNavigationEvent, WebviewTag } from 'electron'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { WebviewHost } from '@renderer/components/WebviewHost'
import { useSharedCacheSelector } from '@renderer/data/hooks/useCache'
import { useCommandContextKey } from '@renderer/hooks/command'
import { useOptionalTabsContext, useTabs } from '@renderer/hooks/tab'
import { WebviewRuntimeService, type WebviewResource } from '@renderer/services/WebviewRuntimeService'
import {
  MAX_KEEP_ALIVE_WEB_PAGES,
  transientWebPageDescriptorKey,
  transientWebPageIdFromResourceKey,
  transientWebPageIdFromTabUrl,
  transientWebPageResourceKey
} from '@renderer/utils/transientWebPage'
import type { TransientWebPage } from '@shared/data/cache/cacheValueTypes'

/**
 * The session every transient web page shares with the application's other site guests.
 * A tool's web UI answers its basic-auth challenge only for webview guests of this session.
 */
const WEB_PAGE_PARTITION = 'persist:webview'

/** Guest registry of the transient web page pool. */
export const webPageRuntimeService = new WebviewRuntimeService()

const GUEST_STYLE = {
  width: '100%',
  height: '100%',
  backgroundColor: 'var(--background)',
  display: 'inline-flex'
}

interface WebPageGuest {
  pageId: string
  page: TransientWebPage
  resource: WebviewResource
}

function useTransientWebPageLayout() {
  const resources = useSyncExternalStore(webPageRuntimeService.subscribe, webPageRuntimeService.getSnapshot)
  const tabs = useOptionalTabsContext()
  const openTabs = tabs?.tabs
  const currentPageId = transientWebPageIdFromTabUrl(tabs?.activeTab?.url) ?? ''
  const pageIds = useMemo(
    () => [
      ...new Set([
        ...resources.map((resource) => transientWebPageIdFromResourceKey(resource.key)),
        ...(openTabs?.flatMap((tab) => {
          const pageId = transientWebPageIdFromTabUrl(tab.url)
          return pageId ? [pageId] : []
        }) ?? [])
      ])
    ],
    [openTabs, resources]
  )
  return { currentPageId, pageIds, resources }
}

/** The descriptors of the given pages as every window sees them, through the shared cache. */
function useTransientWebPageDescriptors(pageIds: readonly string[]) {
  const descriptors = useSharedCacheSelector(
    pageIds.map((pageId) => transientWebPageDescriptorKey(pageId)),
    (values) => values
  )
  return useMemo(() => new Map(pageIds.map((pageId, index) => [pageId, descriptors[index]])), [pageIds, descriptors])
}

function useTransientWebPageGuests() {
  const { currentPageId, pageIds, resources } = useTransientWebPageLayout()
  const descriptors = useTransientWebPageDescriptors(pageIds)
  const guests = useMemo(
    () =>
      resources.flatMap((resource) => {
        const pageId = transientWebPageIdFromResourceKey(resource.key)
        const page = descriptors.get(pageId)
        return page ? [{ pageId, page, resource }] : []
      }),
    [resources, descriptors]
  )
  return { currentPageId, guests }
}

/** The pooled guest of one transient web page, for the page that shows it. */
export function useTransientWebPageResource(pageId: string): WebviewResource | undefined {
  const read = useCallback(() => webPageRuntimeService.get(transientWebPageResourceKey(pageId)), [pageId])
  return useSyncExternalStore(webPageRuntimeService.subscribe, read)
}

/**
 * Reconciles the registry with the open tabs. Mounted once per window, outside the route
 * Activities: a page that goes dormant must not take its guest with it.
 */
function useTransientWebPageRuntimeBinding(): void {
  const { tabs, activeTabId } = useTabs()
  const { pageIds, resources } = useTransientWebPageLayout()
  const descriptors = useTransientWebPageDescriptors(pageIds)

  useLayoutEffect(() => {
    const requests = pageIds.flatMap((pageId) => {
      const owners = tabs.filter((tab) => transientWebPageIdFromTabUrl(tab.url) === pageId)
      // A page whose last tab closed has nothing left to show it.
      if (owners.length === 0) return []
      const existing = resources.find((resource) => resource.key === transientWebPageResourceKey(pageId))
      const visible = owners.some((tab) => tab.id === activeTabId)
      const descriptor = descriptors.get(pageId)
      return [
        {
          key: transientWebPageResourceKey(pageId),
          source: descriptor ? { src: descriptor.url, partition: WEB_PAGE_PARTITION } : undefined,
          visible,
          lastAccessTime: Math.max(
            existing?.lastAccessTime ?? 0,
            visible && !existing?.visible ? Date.now() : 0,
            ...owners.map((tab) => tab.lastAccessTime ?? 0)
          )
        }
      ]
    })
    webPageRuntimeService.sync(requests, MAX_KEEP_ALIVE_WEB_PAGES)
  }, [tabs, activeTabId, pageIds, descriptors, resources])

  useLayoutEffect(() => () => webPageRuntimeService.dispose(), [])
}

function WebPageGuestElement({
  guest,
  onFocusChange
}: {
  guest: WebPageGuest
  onFocusChange: (pageId: string, focused: boolean) => void
}) {
  const { pageId, resource } = guest
  const { key, source, instance, visible } = resource
  const bind = useCallback(
    (element: WebviewTag | null) => webPageRuntimeService.bind(key, instance, element),
    [key, instance]
  )
  const reportLoaded = useCallback(() => webPageRuntimeService.reportLoaded(key, instance, true), [key, instance])

  // The guest counts as loaded from its first readiness signal, and again after each
  // navigation it starts itself; a navigation in progress keeps the guest usable.
  const loadedRef = useRef(false)
  const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearLoadTimer = useCallback(() => {
    if (loadTimerRef.current === null) return
    clearTimeout(loadTimerRef.current)
    loadTimerRef.current = null
  }, [])
  useEffect(() => clearLoadTimer, [clearLoadTimer])
  const handleLoaded = useCallback(() => {
    if (loadedRef.current) return
    loadedRef.current = true
    loadTimerRef.current = setTimeout(() => {
      loadTimerRef.current = null
      reportLoaded()
    }, 100)
  }, [reportLoaded])
  const handleReady = useCallback(() => {
    if (loadedRef.current) return
    loadedRef.current = true
    reportLoaded()
  }, [reportLoaded])
  const handleStartNavigation = useCallback(
    (event: DidStartNavigationEvent) => {
      if (!event.isMainFrame || event.isInPlace) return
      clearLoadTimer()
      loadedRef.current = false
    },
    [clearLoadTimer]
  )
  const handleFocusChange = useCallback((focused: boolean) => onFocusChange(pageId, focused), [pageId, onFocusChange])

  return (
    <div className="absolute inset-0" style={{ display: visible ? 'block' : 'none' }}>
      <WebviewHost
        id={pageId}
        src={source.src}
        partition={WEB_PAGE_PARTITION}
        onWebviewChange={bind}
        onDomReady={handleReady}
        onReadyToShow={handleReady}
        onDidFinishLoad={handleLoaded}
        onDidStartNavigation={handleStartNavigation}
        onFocusChange={handleFocusChange}
        elementAttributes={{ 'data-web-page-id': pageId }}
        allowPopups
        openLinksExternal={false}
        style={GUEST_STYLE}
      />
    </div>
  )
}

/**
 * Hosts one guest per open transient web page, below the page that shows it. A guest outlives
 * its tab's turn in the foreground, so returning to the tab finds the page as it was left.
 */
export default function WebPageTabsPool() {
  useTransientWebPageRuntimeBinding()
  const { currentPageId, guests } = useTransientWebPageGuests()
  const [focusedPageId, setFocusedPageId] = useState<string | null>(null)
  const handleFocus = useCallback((pageId: string, focused: boolean) => {
    setFocusedPageId((current) => (focused ? pageId : current === pageId ? null : current))
  }, [])
  // Host shortcuts wait while a guest has the focus: the guest's page handles their keys.
  useCommandContextKey(
    'webview.focused',
    guests.some(({ pageId, resource }) => resource.visible && pageId === focusedPageId)
  )
  return (
    <div
      data-web-page-tabs-pool
      aria-hidden={!currentPageId}
      className="pointer-events-none absolute inset-x-0 top-8.75 bottom-0 z-[1] overflow-hidden rounded-b-md [&_webview]:pointer-events-auto"
      style={{ visibility: currentPageId ? 'visible' : 'hidden' }}>
      {guests.map((guest) => (
        <WebPageGuestElement key={guest.resource.instance} guest={guest} onFocusChange={handleFocus} />
      ))}
    </div>
  )
}
