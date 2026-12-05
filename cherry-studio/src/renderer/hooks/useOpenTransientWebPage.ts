import { useCallback } from 'react'

import { cacheService } from '@renderer/data/CacheService'
import { useOptionalTabsContext } from '@renderer/hooks/tab'
import { ipcApi } from '@renderer/ipc'
import { TRANSIENT_WEB_PAGE_ROUTE_PREFIX, transientWebPageDescriptorKey } from '@renderer/utils/transientWebPage'
import type { TransientWebPage } from '@shared/data/cache/cacheValueTypes'
import { fileUrlToPath } from '@shared/utils/file'

export type TransientWebPageInput = TransientWebPage & {
  /** Names the page's tab route, its shared-cache descriptor and its guest element. */
  id: string
}

/** Hands a page to the system: a local file opens through its path, anything else in the default browser. */
function openInSystem(url: string) {
  const parsed = URL.parse(url)
  if (parsed?.protocol === 'file:') {
    void ipcApi.request('system.shell.open_path', fileUrlToPath(parsed))
    return
  }
  void ipcApi.request('system.shell.open_external_website', url)
}

/**
 * Opens a web page in a tab of this window. The tab is transient: it shows the page for the
 * current session only and is neither pinned nor restored with the session. A window without
 * a tab host hands the page to the system instead.
 */
export function useOpenTransientWebPage(): (page: TransientWebPageInput) => void {
  const openTab = useOptionalTabsContext()?.openTab
  return useCallback(
    (page: TransientWebPageInput) => {
      if (!openTab) {
        openInSystem(page.url)
        return
      }
      // The descriptor is published before the tab opens: the tab's page reads it from the
      // shared cache, in this window and in any window that hosts the tab later. Every open
      // publishes the current URL, so a page whose address changed under the same id (a
      // restarted gateway issues a new token) shows the address that works now.
      cacheService.setShared(transientWebPageDescriptorKey(page.id), {
        title: page.title,
        url: page.url,
        icon: page.icon
      })
      // A tab that already shows the page is focused, not duplicated.
      openTab(`${TRANSIENT_WEB_PAGE_ROUTE_PREFIX}${page.id}`, {
        title: page.title,
        icon: page.icon,
        metadata: { transientWebPage: true }
      })
    },
    [openTab]
  )
}
