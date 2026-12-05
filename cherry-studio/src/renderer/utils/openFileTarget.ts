import type { FileLocation } from '@renderer/types/fileLocation'

export interface FileOpenActions {
  /** Open a file in the in-app file preview. */
  openFilePreview?: (path: string, location?: FileLocation) => void | Promise<void>
  /** Open a path in the system file manager (used when no preview is available). */
  openPath?: (path: string) => void | Promise<void>
  /** Invoked when opening throws. */
  onError?: () => void
}

/**
 * Canonical file-path open routing, shared by `ClickableFilePath` and the markdown
 * host's `openFilePath`. A path opens in the in-app file preview (`openFilePreview`)
 * when the surface provides one and otherwise in the system file manager (`openPath`).
 * Never rejects — failures invoke `onError`.
 */
export async function openFileTarget(path: string, actions: FileOpenActions, location?: FileLocation): Promise<void> {
  try {
    if (!actions.openFilePreview) {
      await actions.openPath?.(path)
    } else {
      await (location ? actions.openFilePreview(path, location) : actions.openFilePreview(path))
    }
  } catch {
    actions.onError?.()
  }
}
