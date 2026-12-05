import { application } from '@application'
import type { webviewRequestSchemas } from '@shared/ipc/schemas/webview'
import type { IpcHandlersFor } from '@shared/ipc/types'

/**
 * Webview-domain handlers acting on a `<webview>` guest by its webContents id.
 * Guest operations delegate to WebviewService, which validates the caller before
 * touching the WebContents.
 */
export const webviewHandlers: IpcHandlersFor<typeof webviewRequestSchemas> = {
  'webview.set_open_link_external': async ({ webviewId, isExternal }, { senderId }) =>
    application.get('WebviewService').setOpenLinkExternal(webviewId, isExternal, senderId),
  'webview.set_spell_check_enabled': async ({ webviewId, isEnable }, { senderId }) =>
    application.get('WebviewService').setSpellCheckerEnabled(webviewId, isEnable, senderId),
  'webview.set_visible': async ({ webviewId, visible }, { senderId }) =>
    application.get('WebviewService').setGuestVisible(webviewId, visible, senderId),
  'webview.export_annotations': async (input, { senderId }) =>
    application.get('WebviewService').exportAnnotations(input, senderId)
}
