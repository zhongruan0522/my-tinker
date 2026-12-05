import type { ComposerSurfaceActions } from '@renderer/components/composer/ComposerSurface'

/**
 * Payload for "start a new topic" from the composer. Owned here (composer layer)
 * rather than `pages/home/types` so the composer doesn't import upward into pages;
 * `pages/home/types` re-exports it for page-side consumers.
 */
export interface AddNewTopicPayload {
  assistantId?: string | null
}

/**
 * The imperative action surface the chat composer exposes through its provider `actionsRef`.
 */
export type ProviderActionHandlers = ComposerSurfaceActions & {
  addNewTopic: (payload?: AddNewTopicPayload) => void
}

export const emptyActions: ProviderActionHandlers = {
  addNewTopic: () => undefined,
  focus: () => undefined,
  onTextChange: () => undefined,
  replaceDraft: () => false,
  appendText: () => false,
  toggleExpanded: () => undefined,
  removeToken: () => undefined,
  insertToken: () => undefined,
  getDraft: () => ({ text: '', tokens: [] })
}
