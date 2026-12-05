import type { WebviewTag } from 'electron'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import BeatLoader from 'react-spinners/BeatLoader'

import { useTransientWebPageResource } from '@renderer/components/webPage/WebPageTabsPool'
import WebviewSearch from '@renderer/components/WebviewSearch'
import { cacheService } from '@renderer/data/CacheService'
import { useSharedCacheValue } from '@renderer/data/hooks/useCache'
import { transientWebPageDescriptorKey } from '@renderer/utils/transientWebPage'

import WebPageToolbar from './WebPageToolbar'

const LOADING_COLOR = 'var(--muted-foreground)'

/** Follows the concrete guest element; the revision changes whenever the guest is replaced. */
function useGuestElement(webview: WebviewTag | null) {
  const webviewRef = useRef<WebviewTag | null>(null)
  const revisionRef = useRef(0)
  if (webviewRef.current !== webview) {
    webviewRef.current = webview
    revisionRef.current++
  }
  return { webviewRef, revision: revisionRef.current }
}

/** Toolbar, in-page search and loading mask of one transient web page, laid over its pooled guest. */
function WebPagePane({ pageId, url }: { pageId: string; url: string }) {
  const resource = useTransientWebPageResource(pageId)
  const isReady = resource?.loaded ?? false
  const { webviewRef, revision } = useGuestElement(isReady ? (resource?.element ?? null) : null)
  const webview = webviewRef.current
  const handleReload = useCallback(() => {
    if (isReady && webview?.isConnected) webview.reload()
  }, [isReady, webview])
  const isWebviewReady = isReady && webview !== null
  return (
    <div className="pointer-events-none relative z-3 flex h-full min-h-0 w-full flex-col *:pointer-events-auto">
      <div className="shrink-0">
        <WebPageToolbar
          pageId={pageId}
          url={url}
          webviewRef={webviewRef}
          webviewRevision={revision}
          onReload={handleReload}
        />
      </div>
      <WebviewSearch webviewRef={webviewRef} isWebviewReady={isWebviewReady} targetId={pageId} />
      {!isReady && (
        <div className="absolute inset-x-0 top-8.75 bottom-0 z-4 flex flex-col items-center justify-center gap-3 bg-card">
          <BeatLoader color={LOADING_COLOR} size={8} style={{ marginTop: 12 }} />
        </div>
      )}
    </div>
  )
}

/**
 * The page of a transient web page tab. It resolves what to show from the descriptor that
 * `useOpenTransientWebPage` published to the shared cache, so any window can host the tab.
 */
function TransientWebPage({ pageId }: { pageId: string }) {
  const { t } = useTranslation()
  const descriptor = useSharedCacheValue(transientWebPageDescriptorKey(pageId))
  // The shared cache syncs from the main process without holding back the window's start, so
  // a window that just opened (a detached tab) cannot read the descriptor on its first render.
  // Whether the page is missing is decided once that sync has completed.
  const [sharedCacheReady, setSharedCacheReady] = useState(() => cacheService.isSharedCacheReady())
  useEffect(() => {
    if (sharedCacheReady) return
    return cacheService.onSharedCacheReady(() => setSharedCacheReady(true))
  }, [sharedCacheReady])

  if (!descriptor) {
    return (
      <div className="pointer-events-none relative z-3 flex h-full w-full flex-col *:pointer-events-auto">
        <div className="absolute inset-0 z-4 flex flex-col items-center justify-center gap-3 bg-card">
          {sharedCacheReady ? (
            <div className="text-[14px] text-muted-foreground">{t('webPage.not_found')}</div>
          ) : (
            <BeatLoader color={LOADING_COLOR} size={8} />
          )}
        </div>
      </div>
    )
  }
  return <WebPagePane pageId={pageId} url={descriptor.url} />
}

export default TransientWebPage
