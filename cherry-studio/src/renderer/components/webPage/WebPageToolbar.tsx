import type { WebviewTag } from 'electron'
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw } from 'lucide-react'
import type { RefObject } from 'react'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Tooltip } from '@cherrystudio/ui'
import { cn } from '@cherrystudio/ui/lib/utils'
import { useWebviewNavigation } from '@renderer/hooks/useWebviewNavigation'
import { ipcApi } from '@renderer/ipc'
import { isHttpUrl } from '@shared/utils/url'

const toolbarButtonClassName = ({ disabled = false }: { disabled?: boolean } = {}) =>
  cn(
    'rounded shadow-none active:scale-95',
    disabled
      ? 'text-foreground-disabled hover:text-foreground-disabled cursor-default hover:bg-transparent active:scale-100'
      : 'text-muted-foreground hover:text-foreground'
  )

interface NavigationControlsProps {
  canGoBack: boolean
  canGoForward: boolean
  onGoBack: () => void
  onGoForward: () => void
  onReload: () => void
}

/** Back, forward and reload for a guest page. */
function WebPageNavigationControls({
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onReload
}: NavigationControlsProps) {
  const { t } = useTranslation()
  return (
    <div className="flex items-center gap-0.5">
      <Tooltip content={t('webPage.toolbar.back')} placement="bottom">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onGoBack}
          className={toolbarButtonClassName({ disabled: !canGoBack })}
          aria-label={t('webPage.toolbar.back')}
          aria-disabled={!canGoBack}>
          <ArrowLeft size={14} />
        </Button>
      </Tooltip>

      <Tooltip content={t('webPage.toolbar.forward')} placement="bottom">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onGoForward}
          className={toolbarButtonClassName({ disabled: !canGoForward })}
          aria-label={t('webPage.toolbar.forward')}
          aria-disabled={!canGoForward}>
          <ArrowRight size={14} />
        </Button>
      </Tooltip>

      <Tooltip content={t('webPage.toolbar.reload')} placement="bottom">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onReload}
          className={toolbarButtonClassName()}
          aria-label={t('webPage.toolbar.reload')}>
          <RotateCw size={14} />
        </Button>
      </Tooltip>
    </div>
  )
}

/** Opens the page in the system browser. */
function OpenInBrowserButton({ url }: { url: string }) {
  const { t } = useTranslation()
  const handleOpen = useCallback(() => {
    void ipcApi.request('system.shell.open_external_website', url)
  }, [url])
  return (
    <Tooltip content={t('webPage.toolbar.open_in_browser')} placement="bottom">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={handleOpen}
        className={toolbarButtonClassName()}
        aria-label={t('webPage.toolbar.open_in_browser')}>
        <ExternalLink size={14} />
      </Button>
    </Tooltip>
  )
}

interface Props {
  /** Identifies the guest in its navigation state. */
  pageId: string
  /** The address the page was opened with; the guest's current address is read from the guest. */
  url: string
  webviewRef: RefObject<WebviewTag | null>
  webviewRevision: number
  onReload: () => void
}

function WebPageToolbar({ pageId, url, webviewRef, webviewRevision, onReload }: Props) {
  const { canGoBack, canGoForward, currentPageUrl, goBack, goForward } = useWebviewNavigation({
    webview: webviewRef.current,
    revision: webviewRevision,
    targetId: pageId,
    url
  })
  return (
    <div className="flex h-8.75 shrink-0 items-center gap-2 bg-background px-3">
      <WebPageNavigationControls
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onGoBack={goBack}
        onGoForward={goForward}
        onReload={onReload}
      />
      <div className="ml-auto flex shrink-0 items-center">
        {/* Only a web address can be handed to the browser; the guest may sit on an error page. */}
        <div className="flex items-center gap-0.5">
          {isHttpUrl(currentPageUrl) && <OpenInBrowserButton url={currentPageUrl} />}
        </div>
      </div>
    </div>
  )
}

export default WebPageToolbar
