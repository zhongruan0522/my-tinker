import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

// @vitest-environment jsdom
import type { Tab } from '@shared/data/cache/cacheValueTypes'

import {
  CloseConversationTabsContext,
  findClosableConversationTabIds,
  useCloseConversationTabs
} from '../useCloseConversationTabs'

describe('findClosableConversationTabIds', () => {
  it('matches assistant tabs by topic id without crossing app routes', () => {
    const tabs: Tab[] = [
      { id: 'topic-a-tab', type: 'route', url: '/app/chat?topicId=topic-a', title: 'Topic A' },
      { id: 'topic-b-tab', type: 'route', url: '/app/chat?topicId=topic-b', title: 'Topic B' },
      { id: 'settings', type: 'route', url: '/settings/knowledge?topicId=topic-a', title: 'Knowledge' }
    ]

    expect(findClosableConversationTabIds(tabs, 'settings', 'assistants', ['topic-a', 'topic-b'])).toEqual([
      'topic-a-tab',
      'topic-b-tab'
    ])
  })

  it('matches a tab restored with the legacy message-only view param by its conversation key', () => {
    const tabs: Tab[] = [
      { id: 'legacy', type: 'route', url: '/app/chat?topicId=topic-a&view=message', title: 'Topic A' },
      { id: 'active', type: 'route', url: '/app/chat?topicId=topic-b', title: 'Topic B' }
    ]

    expect(findClosableConversationTabIds(tabs, 'active', 'assistants', ['topic-a'])).toEqual(['legacy'])
  })

  it('keeps the active matching conversation tab open', () => {
    const tabs: Tab[] = [
      { id: 'active', type: 'route', url: '/app/chat?topicId=topic-a', title: 'Active' },
      { id: 'background', type: 'route', url: '/app/chat?topicId=topic-a', title: 'Background' }
    ]

    expect(findClosableConversationTabIds(tabs, 'active', 'assistants', ['topic-a'])).toEqual(['background'])
  })

  it('returns an empty list when only the active tab matches', () => {
    const tabs: Tab[] = [{ id: 'active', type: 'route', url: '/app/chat?topicId=topic-a', title: 'Active Topic' }]

    expect(findClosableConversationTabIds(tabs, 'active', 'assistants', ['topic-a'])).toEqual([])
  })
})

describe('useCloseConversationTabs', () => {
  it('returns the action supplied by its narrow context', () => {
    const closeConversationTabs = vi.fn()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <CloseConversationTabsContext value={closeConversationTabs}>{children}</CloseConversationTabsContext>
    )
    const { result } = renderHook(() => useCloseConversationTabs(), { wrapper })

    act(() => result.current('assistants', ['topic-a']))

    expect(closeConversationTabs).toHaveBeenCalledWith('assistants', ['topic-a'])
  })

  it('is a stable no-op outside TabsProvider', () => {
    const { result, rerender } = renderHook(() => useCloseConversationTabs())
    const first = result.current

    rerender()

    expect(result.current).toBe(first)
    expect(() => result.current('assistants', ['topic-a'])).not.toThrow()
  })
})
