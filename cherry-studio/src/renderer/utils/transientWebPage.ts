import type { Tab } from '@shared/data/cache/cacheValueTypes'

/** Tab route of a transient web page: `/app/web/<id>`. */
export const TRANSIENT_WEB_PAGE_ROUTE_PREFIX = '/app/web/'

/**
 * Guests of transient web pages outlive their tab's turn in the foreground. Once more pages
 * are open than this, the one left longest ago is released and loaded again when shown.
 */
export const MAX_KEEP_ALIVE_WEB_PAGES = 10

export function transientWebPageIdFromTabUrl(url: string | undefined): string | null {
  if (!url?.startsWith(TRANSIENT_WEB_PAGE_ROUTE_PREFIX)) return null
  const id = url.slice(TRANSIENT_WEB_PAGE_ROUTE_PREFIX.length).split(/[/?#]/, 1)[0]
  return id || null
}

/** Shared-cache key that publishes a transient web page's descriptor to every window. */
export function transientWebPageDescriptorKey(pageId: string) {
  return `web_page.transient_descriptor.${pageId}` as const
}

export function transientWebPageResourceKey(pageId: string): string {
  return `web-page:${pageId}`
}

export function transientWebPageIdFromResourceKey(key: string): string {
  return key.slice('web-page:'.length)
}

/**
 * A transient web page tab shows a page that exists only for the current session, so it has
 * nothing to restore from: it is neither persisted with the session nor offered for pinning.
 */
export function isTransientWebPageTab(tab: Pick<Tab, 'metadata'>): boolean {
  return tab.metadata?.transientWebPage === true
}
