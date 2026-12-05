import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { cacheService } from '@data/CacheService'
import { useConversationLocateRequest } from '@renderer/hooks/useConversationLocateRequest'
import type { Tab } from '@shared/data/cache/cacheValueTypes'

import { useConversationNavigationOwner } from '../useConversationNavigationOwner'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (payload: any) => void>(),
  request: vi.fn(() => Promise.resolve())
}))

vi.mock('@logger', () => ({
  loggerService: { withContext: () => ({ warn: vi.fn() }) }
}))
vi.mock('@renderer/ipc', () => ({
  ipcApi: { request: mocks.request },
  useIpcOn: (event: string, handler: (payload: any) => void) => mocks.handlers.set(event, handler)
}))

const target = { conversationType: 'assistant' as const, conversationId: 'topic-1' }

function emit(event: string, payload: unknown): void {
  const handler = mocks.handlers.get(event)
  if (!handler) throw new Error(`Missing ${event} handler`)
  act(() => handler(payload))
}

describe('useConversationNavigationOwner', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    vi.clearAllMocks()
  })

  it('focuses a conversation tab and drops its ownership when the tab closes', () => {
    const owner = {
      activeTabId: 'topic-tab',
      tabs: [{ id: 'topic-tab', type: 'route', url: '/app/chat?topicId=topic-1', title: 'Topic' }] as Tab[],
      openTab: vi.fn(),
      setActiveTab: vi.fn()
    }
    const view = renderHook(({ value }) => useConversationNavigationOwner(value), { initialProps: { value: owner } })
    emit('navigation.conversation_focus_or_open_requested', { requestId: 'topic-focus', target, title: 'Topic' })
    expect(owner.setActiveTab).toHaveBeenCalledWith('topic-tab')
    expect(owner.openTab).not.toHaveBeenCalled()
    view.rerender({ value: { ...owner, tabs: [] } })
    emit('navigation.conversation_ownership_requested', { requestId: 'closed-topic', target })
    expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
      requestId: 'closed-topic',
      ownsTarget: false
    })
  })

  it('distinguishes the active conversation from an open background tab', () => {
    const owner = {
      tabs: [{ id: 'topic', type: 'route' as const, url: '/app/chat?topicId=topic-1', title: 'Topic' }],
      activeTabId: 'settings',
      openTab: vi.fn(),
      setActiveTab: vi.fn()
    }
    const rendered = renderHook(({ value }) => useConversationNavigationOwner(value), {
      initialProps: { value: owner }
    })
    const request = { requestId: 'active-check', target, activeOnly: true }
    emit('navigation.conversation_ownership_requested', request)
    expect(mocks.request).toHaveBeenLastCalledWith('navigation.report_conversation_ownership', {
      requestId: 'active-check',
      ownsTarget: false
    })
    rendered.rerender({ value: { ...owner, activeTabId: 'topic' } })
    emit('navigation.conversation_ownership_requested', request)
    expect(mocks.request).toHaveBeenLastCalledWith('navigation.report_conversation_ownership', {
      requestId: 'active-check',
      ownsTarget: true
    })
  })

  it('keeps a requested anchor until the destination mounts and clears it when its tab closes', async () => {
    const owner = { tabs: [] as Tab[], activeTabId: '', openTab: vi.fn(), setActiveTab: vi.fn() }
    const rendered = renderHook(({ tabs }) => useConversationNavigationOwner({ ...owner, tabs }), {
      initialProps: { tabs: owner.tabs }
    })
    emit('navigation.conversation_focus_or_open_requested', {
      requestId: 'locate',
      target,
      title: 'Topic',
      messageId: 'older-message'
    })
    rendered.rerender({
      tabs: [{ id: 'new-tab', type: 'route', url: '/app/chat?topicId=topic-1', title: 'Topic' }]
    })
    const locating = renderHook(() =>
      useConversationLocateRequest({
        navigationTabId: 'new-tab',
        activeConversationId: 'topic-1',
        visibleConversationId: 'topic-1'
      })
    )
    await waitFor(() => expect(locating.result.current.locateMessageId).toBe('older-message'))
    locating.unmount()
    emit('navigation.conversation_focus_or_open_requested', {
      requestId: 'latest',
      target,
      title: 'Topic',
      messageId: null
    })
    rendered.rerender({ tabs: [] })
    expect(cacheService.getCasual('navigation.conversation.locate.new-tab')).toBeUndefined()
  })

  it('answers ownership on demand from the latest tab state', () => {
    const owner = {
      activeTabId: '',
      tabs: [] as Tab[],
      openTab: vi.fn(),
      setActiveTab: vi.fn()
    }
    const rendered = renderHook(({ value }) => useConversationNavigationOwner(value), {
      initialProps: { value: owner }
    })

    expect(mocks.request).not.toHaveBeenCalled()
    const latest = {
      ...owner,
      tabs: [
        {
          id: 'topic-tab',
          type: 'route' as const,
          url: '/app/chat?topicId=topic-1',
          title: 'Refactor project'
        }
      ]
    }
    rendered.rerender({ value: latest })

    emit('navigation.conversation_ownership_requested', { requestId: 'request-1', target })

    expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
      requestId: 'request-1',
      ownsTarget: true
    })
  })

  it('activates an existing target and confirms ownership after the command', () => {
    const owner = {
      activeTabId: '',
      tabs: [
        {
          id: 'topic-tab',
          type: 'route' as const,
          url: '/app/chat?topicId=topic-1',
          title: 'Refactor project'
        }
      ],
      openTab: vi.fn(),
      setActiveTab: vi.fn()
    }
    renderHook(({ value }) => useConversationNavigationOwner(value), {
      initialProps: { value: owner }
    })

    emit('navigation.conversation_focus_or_open_requested', {
      requestId: 'request-1',
      target,
      title: 'Refactor project'
    })
    expect(owner.setActiveTab).toHaveBeenCalledWith('topic-tab')
    expect(owner.openTab).not.toHaveBeenCalled()
    expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
      requestId: 'request-1',
      ownsTarget: true
    })
  })

  it('confirms a missing target only after the new tab is committed', async () => {
    const owner = {
      activeTabId: '',
      tabs: [] as Tab[],
      openTab: vi.fn(),
      setActiveTab: vi.fn()
    }
    const rendered = renderHook(({ value }) => useConversationNavigationOwner(value), {
      initialProps: { value: owner }
    })

    emit('navigation.conversation_focus_or_open_requested', {
      requestId: 'request-2',
      target,
      title: 'Refactor project'
    })
    expect(owner.openTab).toHaveBeenCalledWith('/app/chat?topicId=topic-1', {
      forceNew: true,
      title: 'Refactor project'
    })
    expect(mocks.request).not.toHaveBeenCalledWith('navigation.report_conversation_ownership', {
      requestId: 'request-2',
      ownsTarget: true
    })

    rendered.rerender({
      value: {
        ...owner,
        tabs: [
          {
            id: 'new-topic-tab',
            type: 'route',
            url: '/app/chat?topicId=topic-1',
            title: 'Refactor project'
          }
        ]
      }
    })

    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
        requestId: 'request-2',
        ownsTarget: true
      })
    )
  })

  it('coalesces repeated open commands for the same target until the tab is committed', async () => {
    const owner = {
      activeTabId: '',
      tabs: [] as Tab[],
      openTab: vi.fn(),
      setActiveTab: vi.fn()
    }
    const rendered = renderHook(({ value }) => useConversationNavigationOwner(value), {
      initialProps: { value: owner }
    })

    emit('navigation.conversation_focus_or_open_requested', {
      requestId: 'request-1',
      target,
      title: 'Refactor project'
    })
    emit('navigation.conversation_focus_or_open_requested', {
      requestId: 'request-2',
      target,
      title: 'Refactor project'
    })

    expect(owner.openTab).toHaveBeenCalledOnce()

    rendered.rerender({
      value: {
        ...owner,
        tabs: [
          {
            id: 'new-topic-tab',
            type: 'route',
            url: '/app/chat?topicId=topic-1',
            title: 'Refactor project'
          }
        ]
      }
    })

    await waitFor(() => {
      expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
        requestId: 'request-1',
        ownsTarget: true
      })
      expect(mocks.request).toHaveBeenCalledWith('navigation.report_conversation_ownership', {
        requestId: 'request-2',
        ownsTarget: true
      })
    })
  })
})
