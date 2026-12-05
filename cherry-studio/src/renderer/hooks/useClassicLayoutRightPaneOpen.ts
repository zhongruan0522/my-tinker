import { useCallback } from 'react'

import { useWindowScopedPersistCache } from './useWindowScopedPersistCache'

const RIGHT_PANE_OPEN_OVERRIDE_CACHE_KEYS = {
  chat: {
    persist: 'ui.chat.right_pane_open_override',
    window: 'ui.window.chat.right_pane_open_override'
  }
} as const

interface ClassicLayoutRightPaneOpenOptions {
  enabled: boolean
  defaultOpen: boolean
}

type ClassicLayoutPaneOpenSetter = (open: boolean, options?: { force?: boolean }) => void

/**
 * Classic-layout right-pane state, cached for Chat. A null override delegates
 * to the page's position-derived default; an explicit boolean preserves the user's choice across page
 * re-entry. Outside classic layout the pane is derived closed and normal writes are ignored.
 */
export function useClassicLayoutRightPaneOpen(
  surface: 'chat',
  { enabled, defaultOpen }: ClassicLayoutRightPaneOpenOptions
): readonly [boolean, ClassicLayoutPaneOpenSetter] {
  const cacheKeys = RIGHT_PANE_OPEN_OVERRIDE_CACHE_KEYS[surface]
  const [storedOverride, setStoredOverride] = useWindowScopedPersistCache(cacheKeys.persist, cacheKeys.window)
  const paneOpen = enabled && (storedOverride ?? defaultOpen)
  const setPaneOpen = useCallback<ClassicLayoutPaneOpenSetter>(
    (open, options) => {
      if (enabled || options?.force) setStoredOverride(open)
    },
    [enabled, setStoredOverride]
  )

  return [paneOpen, setPaneOpen] as const
}
