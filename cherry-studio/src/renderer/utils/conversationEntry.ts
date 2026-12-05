import { cacheService } from '@data/CacheService'
import { dataApiService } from '@data/DataApiService'
import { isDataApiNotFoundError } from '@shared/data/api/errors'

/**
 * Entry-target resolution for the chat route (`/app/chat`), called from its
 * `beforeLoad` interceptor on a bare entry (no explicit topicId in the URL).
 *
 * Resolution order: the cross-window "last focused" id, validated by its by-id
 * endpoint, then the globally most-recently-active conversation. `null` means
 * nothing to resume — the route falls through bare and the page decides what to
 * show.
 *
 * `last_used_topic_id` is never cleared on delete, so a remembered id may point at
 * a deleted row — that surfaces as NOT_FOUND here and falls through to latest.
 * These are one-shot reads rather than SWR preloads: the routes do not consume
 * the latest keys through hooks, so retaining a preload there would permanently
 * pin the first response.
 */

export async function resolveChatEntryTopicId(): Promise<string | null> {
  const lastUsedTopicId = cacheService.getPersist('ui.chat.last_used_topic_id')
  if (lastUsedTopicId) {
    try {
      await dataApiService.get(`/topics/${lastUsedTopicId}`)
      return lastUsedTopicId
    } catch (error) {
      if (!isDataApiNotFoundError(error)) throw error
    }
  }

  const { topic } = await dataApiService.get('/topics/latest')
  return topic?.id ?? null
}

/**
 * Entity-scoped variant used by the sidebar entries: resolve the most recent
 * conversation of one specific assistant. It intentionally ignores the
 * global last-focused cache — a pinned assistant entry is about that assistant, not
 * whatever was last focused elsewhere.
 */
export async function resolveChatEntryTopicIdForAssistant(assistantId: string): Promise<string | null> {
  const { topic } = await dataApiService.get('/topics/latest', { query: { assistantId } })
  return topic?.id ?? null
}
