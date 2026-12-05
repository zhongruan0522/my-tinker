import { projectionIpc } from '@test-mocks/renderer/ProjectionIpc'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProjectionReaderProvider } from '@renderer/hooks/chatMessageProjection/ProjectionReaderProvider'
import { MessageProjectionService } from '@renderer/services/aiTransport/MessageProjectionService'
import { invalidateCachedMessageUiStates } from '@renderer/services/messageUiStateCache'
import { readComposerFileTokenIdSuffix } from '@renderer/utils/message/composerFileTokenSource'
import { UpdateMessageSchema } from '@shared/data/api/schemas/messages'
import type { CherryUIMessage } from '@shared/data/types/message'
import type { CherryMessagePart } from '@shared/data/types/message'
import { CherryTextMetaSchema } from '@shared/data/types/uiParts'

import { KeyedMessageActivityStore } from '../../hooks/useMessageActivityState'
import { MessageListProvider } from '../../MessageListProvider'
import { defaultMessageRenderConfig, type MessageListItem, type MessageListProviderValue } from '../../types'
import { PartsProvider } from '../MessagePartsContext'
import type * as PlaceholderBlockModule from '../PlaceholderBlock'
import type * as ToolBlockGroupModule from '../ToolBlockGroup'

const mockThinkingBlockMounted = vi.hoisted(() => vi.fn())
const mockMainTextRender = vi.hoisted(() => vi.fn())
const mockReadText = vi.hoisted(() => vi.fn())
const mockUsePlaceholderElapsedMs = vi.hoisted(() => vi.fn(() => 1000))
const mockToolBlockGroupRender = vi.hoisted(() => vi.fn())
const mockMessageToolsRender = vi.hoisted(() => vi.fn())

type MainTextBlockModule = {
  buildUserMessagePreview: (content: string) => { content: string; isTruncated: boolean }
  default: React.ComponentType<any>
}

vi.mock('@logger', () => ({
  loggerService: { withContext: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }) }
}))
vi.mock('@data/hooks/usePreference', () => ({ usePreference: vi.fn(() => [false, vi.fn()]) }))

// Mocked as a real external store, so a renderer that re-subscribes to topic
// stream state re-renders from this source alone — the #19716 fan-out.
const topicStreamStore = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  let snapshot = {
    status: undefined as string | undefined,
    activeExecutions: [] as unknown[],
    awaitingApprovalAnchors: [] as unknown[],
    isPending: false,
    isFulfilled: false,
    markSeen: () => {}
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => snapshot,
    setStatus: (status: string | undefined) => {
      snapshot = { ...snapshot, status }
      listeners.forEach((listener) => listener())
    }
  }
})
vi.mock('@renderer/hooks/useTopicStreamStatus', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useTopicStreamStatus: () => useSyncExternalStore(topicStreamStore.subscribe, topicStreamStore.getSnapshot)
  }
})
vi.mock('@renderer/types/file', () => ({
  COMPOSER_FILE_KIND: { PASTED_TEXT: 'pasted-text' }
}))

vi.mock('motion/react', () => {
  const Div = ({ ref, children, variants, initial, animate, style, ...props }: any) => {
    void initial
    const target = typeof animate === 'string' ? variants?.[animate] : animate
    const opacity = target?.opacity
    const x = target?.x
    const duration = target?.transition?.duration
    return (
      <div
        ref={ref}
        data-motion-state={typeof animate === 'string' ? animate : undefined}
        data-motion-duration={duration}
        style={{
          ...style,
          ...(opacity === undefined ? {} : { opacity }),
          ...(x === undefined ? {} : { transform: x === 0 ? 'none' : `translateX(${x}px)` })
        }}
        {...props}>
        {children}
      </div>
    )
  }
  const proxy = new Proxy(
    { div: Div, create: (Component: any) => Component },
    { get: (target, key) => (target as any)[key] ?? Div }
  )
  return { AnimatePresence: ({ children }: any) => <>{children}</>, motion: proxy }
})

vi.mock('@renderer/components/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: any) => <>{children}</>
}))

vi.mock('@renderer/components/icons/FallbackFavicon', () => ({
  __esModule: true,
  default: ({ hostname }: { hostname: string }) => <span data-hostname={hostname} />
}))

vi.mock('react-i18next', () => {
  const translation = {
    t: (key: string, params?: Record<string, number>) => {
      if (key === 'message.tools.groupHeader') return `${params?.count} tool calls`
      if (key === 'message.processing') return 'Processing'
      if (key === 'message.tools.processed') return 'Processed'
      if (key === 'message.tools.error') return 'Error'
      if (key === 'message.tools.thinkingHeader') return 'Thinking...'
      if (key === 'common.preview') return 'Preview'
      if (key === 'common.close') return 'Close'
      if (key === 'message.message.user_content.expand') return 'Expand'
      if (key === 'message.message.user_content.collapse') return 'Collapse'
      if (key === 'common.expand') return 'Expand'
      if (key === 'common.collapse') return 'Collapse'
      if (key === 'common.reasoning_content') return 'Reasoning content'
      if (key === 'chat.input.tools.open_with') return 'Open with'
      if (key === 'chat.input.tools.open_file_error') return 'Failed to open file'
      return key
    }
  }
  return { initReactI18next: { type: '3rdParty', init: vi.fn() }, useTranslation: () => translation }
})

vi.mock('@iconify/react', () => ({
  addCollection: vi.fn(),
  Icon: ({ icon }: { icon: string }) => <span data-icon={icon} />
}))

vi.mock('@renderer/components/chat/messages/markdown/ChatMarkdown', () => ({
  __esModule: true,
  default: ({ block, postProcess }: any) => (
    <div data-testid="mock-markdown" data-status={block.status}>
      {postProcess ? postProcess(block.content) : block.content}
    </div>
  ),
  MarkdownBlockContext: React.createContext(null)
}))

vi.mock('../MainTextBlock', async (importOriginal) => {
  const actual = await importOriginal<MainTextBlockModule>()
  const ActualMainTextBlock = actual.default

  return {
    ...actual,
    default: function MainTextBlockMock(props: any) {
      mockMainTextRender(props)
      return <ActualMainTextBlock {...props} />
    }
  }
})

vi.mock('../ImageBlock', () => ({
  __esModule: true,
  default: ({ images, isSingle }: any) => (
    <div data-testid="mock-image-block" data-images={JSON.stringify(images)} data-single={String(isSingle)} />
  )
}))

vi.mock('../../tools/MessageTools', () => ({
  __esModule: true,
  default: ({ toolResponse }: any) => {
    mockMessageToolsRender(toolResponse)

    return (
      <div
        data-testid="mock-message-tools"
        data-status={toolResponse?.status}
        data-tool-type={toolResponse?.tool?.type}
        data-tool-name={toolResponse?.tool?.name}
        data-description={toolResponse?.arguments?.description}
        data-server-name={toolResponse?.tool?.serverName ?? ''}
      />
    )
  }
}))

vi.mock('../../frame/MessageVideo', () => ({
  __esModule: true,
  default: ({ url, filePath }: any) => (
    <div data-testid="mock-message-video" data-url={url ?? ''} data-file-path={filePath ?? ''} />
  )
}))

vi.mock('../ErrorBlock', () => ({
  __esModule: true,
  default: ({ error }: any) => <div data-testid="mock-error-block" data-error-message={error?.message ?? ''} />
}))

vi.mock('../ThinkingBlock', () => ({
  __esModule: true,
  ThinkingBlockContent: ({ content, isStreaming }: any) => (
    <div data-testid="mock-thinking-content" data-streaming={String(!!isStreaming)}>
      {content}
    </div>
  ),
  default: function ThinkingBlockMock({ content, isStreaming }: any) {
    React.useEffect(() => {
      mockThinkingBlockMounted()
    }, [])
    return (
      <div data-testid="mock-thinking-block" data-streaming={String(!!isStreaming)}>
        {content}
      </div>
    )
  }
}))

vi.mock('../../frame/MessageAttachments', () => ({
  __esModule: true,
  default: ({ name, handle }: any) => (
    <div data-testid="mock-attachments" data-file-name={name ?? ''} data-handle={JSON.stringify(handle)} />
  )
}))

vi.mock('../ToolBlockGroup', async (importOriginal) => ({
  __esModule: true,
  ...(await importOriginal<typeof ToolBlockGroupModule>()),
  ToolBlockGroup: ({ children, defaultExpanded, isLiveProgress, header, items = header?.candidates }: any) => {
    mockToolBlockGroupRender(items)
    const [isExpanded, setIsExpanded] = React.useState(defaultExpanded ?? false)
    return (
      <div data-testid="child-tool-group" data-live-progress={String(isLiveProgress === true)}>
        <button
          type="button"
          data-testid="child-tool-group-trigger"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((expanded) => !expanded)}>
          {items?.at(-1)?.toolResponse?.tool?.name ?? `${items?.length ?? 0} tool calls`}
        </button>
        {isExpanded &&
          (children ?? (
            <div data-testid="mock-tool-group-content" data-count={items?.length ?? 0}>
              {items?.map((item: any) => (
                <div
                  key={item.id}
                  data-testid="mock-message-tools"
                  data-status={item.toolResponse?.status}
                  data-tool-name={item.toolResponse?.tool?.name}
                />
              ))}
            </div>
          ))}
      </div>
    )
  },
  ToolBlockGroupContent: ({ items }: any) => (
    <div data-testid="mock-tool-group-content" data-count={items?.length ?? 0}>
      {items?.map((item: any) => (
        <div
          key={item.id}
          data-testid="mock-message-tools"
          data-status={item.toolResponse?.status}
          data-tool-name={item.toolResponse?.tool?.name}
        />
      ))}
    </div>
  ),
  ToolBlockGroupHeaderContent: ({
    activityLabel,
    elapsedText,
    summary,
    items,
    preferSummary,
    showLatestWhenComplete
  }: any) => (
    <span data-testid="mock-tool-group-header" data-header-status={items?.at(-1)?.toolResponse?.status}>
      {preferSummary
        ? (summary ?? `${items?.length ?? 0} tool calls`)
        : (activityLabel ??
          (showLatestWhenComplete ? items?.at(-1)?.toolResponse?.tool?.name : undefined) ??
          summary ??
          `${items?.length ?? 0} tool calls`)}
      {elapsedText && (
        <>
          <span aria-hidden="true"> · </span>
          <span>{elapsedText}</span>
        </>
      )}
    </span>
  )
}))

vi.mock('../CompactBlock', () => ({
  __esModule: true,
  default: ({ content, compactedContent }: any) => (
    <div data-testid="mock-compact-block">
      {content}|{compactedContent}
    </div>
  )
}))

vi.mock('../TranslationBlock', () => ({
  __esModule: true,
  default: ({ content, isStreaming, onDelete }: any) => (
    <div
      data-testid="mock-translation-block"
      data-streaming={String(!!isStreaming)}
      data-has-delete={String(!!onDelete)}
      onClick={onDelete}>
      {content}
    </div>
  )
}))

vi.mock('../BlockErrorFallback', () => ({ __esModule: true, default: () => null }))
vi.mock('../PlaceholderBlock', async (importOriginal) => ({
  ...(await importOriginal<typeof PlaceholderBlockModule>()),
  formatPlaceholderElapsed: () => '1 second',
  usePlaceholderElapsedMs: mockUsePlaceholderElapsedMs
}))

import MessagePartsRenderer, { getHoistedAttachments } from '../MessagePartsRenderer'

const msg = (overrides: Partial<MessageListItem> = {}): MessageListItem => ({
  id: 'msg-1',
  role: 'assistant',
  assistantId: 'a',
  topicId: 't',
  createdAt: '2026-01-01T00:00:00Z',
  status: 'success',
  ...overrides
})

const preloadApi = window.api
let activityStore: KeyedMessageActivityStore

const renderPartsTree = (
  parts: CherryMessagePart[],
  message: MessageListItem = msg(),
  actions: MessageListProviderValue['actions'] = {},
  renderConfig: MessageListProviderValue['state']['renderConfig'] = defaultMessageRenderConfig,
  history: Array<{ message: MessageListItem; parts: CherryMessagePart[] }> = [],
  hoistAttachments = false
) => {
  const value: MessageListProviderValue = {
    state: {
      topic: { id: message.topicId, name: 'Topic' } as MessageListProviderValue['state']['topic'],
      messages: [...history.map((entry) => entry.message), message],
      partsByMessageId: Object.fromEntries([
        ...history.map((entry) => [entry.message.id, entry.parts]),
        [message.id, parts]
      ]),
      messageNavigation: 'none',
      estimateSize: 400,
      overscan: 0,
      loadOlderDelayMs: 0,
      loadingResetDelayMs: 0,
      renderConfig,
      messageActivityStore: activityStore,
      getMessageActivityState: activityStore.getSnapshot
    },
    actions,
    meta: { selectionLayer: false }
  }

  return (
    <MessageListProvider value={value}>
      <PartsProvider value={{ [message.id]: parts }}>
        <MessagePartsRenderer message={message} hoistAttachments={hoistAttachments} />
      </PartsProvider>
    </MessageListProvider>
  )
}

const renderParts = (
  parts: CherryMessagePart[],
  message: MessageListItem = msg(),
  actions: MessageListProviderValue['actions'] = {},
  renderConfig: MessageListProviderValue['state']['renderConfig'] = defaultMessageRenderConfig,
  history: Array<{ message: MessageListItem; parts: CherryMessagePart[] }> = [],
  hoistAttachments = false
) => render(renderPartsTree(parts, message, actions, renderConfig, history, hoistAttachments))

function activateTurn(status?: Parameters<KeyedMessageActivityStore['update']>[2]): void {
  act(() => {
    activityStore.update(['msg-1'], status === 'awaiting-approval' ? ['msg-1'] : [], status)
  })
}

function finishTurn(status: Parameters<KeyedMessageActivityStore['update']>[2]): void {
  act(() => {
    activityStore.update([], [], status)
  })
}

function expandCollapsedLiveToolGroups(): void {
  for (const group of screen.queryAllByTestId('live-tool-group')) {
    const trigger = group.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
    if (trigger) fireEvent.click(trigger)
  }
  expandCollapsedChildToolGroups()
}

function expandCollapsedHistory(): void {
  const trigger = screen.getByTestId('completed-process-trigger')
  if (trigger.getAttribute('aria-expanded') === 'false') fireEvent.click(trigger)
  expandCollapsedChildToolGroups()
}

/** Opens every folded process group, whether it is still streaming or already completed. */
function expandCollapsedGroups(): void {
  for (const trigger of screen.queryAllByTestId('completed-process-trigger')) {
    if (trigger.getAttribute('aria-expanded') === 'false') fireEvent.click(trigger)
  }
  expandCollapsedLiveToolGroups()
}

function expandCollapsedChildToolGroups(): void {
  for (const trigger of screen.queryAllByTestId('child-tool-group-trigger')) {
    if (trigger.getAttribute('aria-expanded') === 'false') fireEvent.click(trigger)
  }
}

function expectNodeBefore(node: Element, followingNode: Element): void {
  expect(node.compareDocumentPosition(followingNode) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
}

function latestMainTextProps(partIndex: number): any {
  const partId = `msg-1-part-${partIndex}`
  return [...mockMainTextRender.mock.calls].reverse().find(([props]) => props.id === partId)?.[0]
}

function toolPart(toolCallId: string, state = 'output-available', toolName = toolCallId) {
  return {
    type: 'dynamic-tool',
    toolCallId,
    toolName,
    state,
    input: { path: `${toolCallId}.txt` },
    output: state === 'output-available' ? {} : undefined
  }
}

describe('MessagePartsRenderer', () => {
  beforeEach(() => {
    invalidateCachedMessageUiStates(['msg-1'])
    activityStore = new KeyedMessageActivityStore()
    topicStreamStore.setStatus(undefined)
    mockThinkingBlockMounted.mockClear()
    mockMainTextRender.mockClear()
    mockReadText.mockReset()
    mockReadText.mockResolvedValue('Pasted text preview')
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        ...preloadApi,
        ...window.api,
        fs: {
          ...window.api?.fs,
          readText: mockReadText
        }
      }
    })
    mockUsePlaceholderElapsedMs.mockClear()
    mockToolBlockGroupRender.mockClear()
    mockMessageToolsRender.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('leaf rendering', () => {
    it('does not rerender unrelated message content when another message becomes active', () => {
      const firstMessage = msg({ id: 'msg-1' })
      const secondMessage = msg({ id: 'msg-2' })
      const messages = [firstMessage, secondMessage]
      const partsByMessageId = {
        'msg-1': [{ type: 'text', text: 'First' }] as CherryMessagePart[],
        'msg-2': [{ type: 'text', text: 'Second' }] as CherryMessagePart[]
      }
      const store = new KeyedMessageActivityStore()
      const updateCommits = new Map<string, number>()
      const value: MessageListProviderValue = {
        state: {
          topic: { id: 't', name: 'Topic' } as MessageListProviderValue['state']['topic'],
          messages,
          partsByMessageId,
          messageNavigation: 'none',
          estimateSize: 400,
          overscan: 0,
          loadOlderDelayMs: 0,
          loadingResetDelayMs: 0,
          renderConfig: defaultMessageRenderConfig,
          messageActivityStore: store,
          getMessageActivityState: store.getSnapshot
        },
        actions: {},
        meta: { selectionLayer: false }
      }

      render(
        <MessageListProvider value={value}>
          {messages.map((message) => (
            <React.Profiler
              key={message.id}
              id={message.id}
              onRender={(id, phase) => {
                if (phase === 'update') updateCommits.set(id, (updateCommits.get(id) ?? 0) + 1)
              }}>
              <MessagePartsRenderer message={message} />
            </React.Profiler>
          ))}
        </MessageListProvider>
      )

      // A topic-level change must reach no leaf at all: renderers read activity
      // only through the keyed store.
      act(() => {
        topicStreamStore.setStatus('streaming')
      })

      expect(updateCommits.get('msg-1') ?? 0).toBe(0)
      expect(updateCommits.get('msg-2') ?? 0).toBe(0)

      act(() => {
        store.update(['msg-1'], [], 'streaming')
      })

      expect(updateCommits.get('msg-1') ?? 0).toBeGreaterThan(0)
      expect(updateCommits.get('msg-2') ?? 0).toBe(0)
    })

    it('keeps the loading indicator below streamed content until the reply stops streaming', () => {
      activateTurn('streaming')
      renderParts([{ type: 'text', text: 'Partial reply', state: 'streaming' }], msg({ status: 'pending' }))

      expectNodeBefore(screen.getByText('Partial reply'), screen.getByRole('status'))

      activateTurn('awaiting-approval')
      expect(screen.queryByRole('status')).toBeNull()

      activateTurn('streaming')
      expect(screen.getByRole('status')).toBeInTheDocument()

      finishTurn('done')
      expect(screen.queryByRole('status')).toBeNull()
    })

    it.each([false, true])(
      'hands off the reply placeholder with intermediate prose set to %s',
      (keepIntermediateAssistantText) => {
        activateTurn('streaming')
        const message = msg({ status: 'pending' })
        const config = { ...defaultMessageRenderConfig, keepIntermediateAssistantText }
        const reasoning: CherryMessagePart = { type: 'reasoning', text: 'Checking options', state: 'streaming' }
        const prose: CherryMessagePart = { type: 'text', text: 'I will check the result.', state: 'done' }
        const tool: CherryMessagePart = {
          type: 'dynamic-tool',
          toolName: 'Read',
          toolCallId: 'read',
          state: 'input-streaming',
          input: undefined
        }
        const { rerender } = renderParts([reasoning], message, {}, config)
        expect(screen.getByText('Checking options')).toBeInTheDocument()
        expect(screen.queryByRole('status')).toBeNull()

        const settledReasoning = { ...reasoning, state: 'done' } satisfies CherryMessagePart
        rerender(renderPartsTree([settledReasoning, prose], message, {}, config))
        expectNodeBefore(screen.getByText(prose.text), screen.getByRole('status'))

        const process = [settledReasoning, prose, tool]
        rerender(renderPartsTree([...process, { type: 'text', text: '', state: 'streaming' }], message, {}, config))
        expect(screen.queryByRole('status')).toBeNull()

        rerender(
          renderPartsTree(
            [...process, { type: 'text', text: 'Here is the result.', state: 'streaming' }],
            message,
            {},
            config
          )
        )
        expectNodeBefore(screen.getByText('Here is the result.'), screen.getByRole('status'))
      }
    )

    it('updates the mounted tool card when only its streamed arguments change', async () => {
      const ipc = projectionIpc()
      const store = new MessageProjectionService()
      const target = { kind: 'topic', topicId: 't' } as const
      const stop = store.subscribe(target, () => {})
      const attachment = ipc.attachments[0]
      const call = {
        type: 'dynamic-tool',
        toolName: 'Read',
        toolCallId: 'read',
        state: 'input-streaming',
        input: { description: 'Read' }
      } as const
      const row = { id: 'msg-1', role: 'assistant' as const, partIds: ['read-part'], parts: [call] }
      await act(async () => attachment.resolve({ ...target, revision: 0, executions: [], messages: [row] }))
      activateTurn('streaming')
      const tree = render(
        <ProjectionReaderProvider reader={store.partsFor(target)}>
          {renderPartsTree(row.parts, msg({ status: 'pending', partIds: row.partIds }))}
        </ProjectionReaderProvider>
      )
      expandCollapsedLiveToolGroups()
      const card = screen.getByTestId('mock-message-tools')
      expect(card).toHaveAttribute('data-description', 'Read')
      act(() =>
        ipc.emit(attachment.subscriptionId, {
          kind: 'topic',
          type: 'parts',
          revision: 1,
          patches: [{ type: 'part-put', partId: 'read-part', part: { ...call, input: { description: 'Read file' } } }]
        })
      )
      expect(card).toHaveAttribute('data-description', 'Read file')
      tree.unmount()
      stop()
    })

    it.each([20, 20_000])(
      'finishes reasoning and opens the next addressed block without revisiting %i settled siblings',
      async (count) => {
        const ipc = projectionIpc()
        const store = new MessageProjectionService()
        const target = { kind: 'topic', topicId: 't' } as const
        const stop = store.subscribe(target, () => {})
        const attachment = ipc.attachments[0]
        let settledReads = 0
        const parts: CherryMessagePart[] = Array.from({ length: count }, () => ({
          get type() {
            settledReads++
            return 'step-start' as const
          }
        }))
        parts.push({ type: 'reasoning', text: 'First', state: 'streaming' })
        const partIds = [...Array.from({ length: count }, (_, index) => String(index)), 'active']
        await act(async () =>
          attachment.resolve({
            ...target,
            executions: [],
            revision: 0,
            messages: [{ id: 'msg-1', role: 'assistant', parts, partIds }]
          })
        )
        activateTurn('streaming')
        const reader = store.partsFor(target)
        const subscribe = (fn: () => void) => store.subscribe(target, fn)
        function MountedRow() {
          const view = React.useSyncExternalStore(subscribe, () => store.getSnapshot(target)).view!
          const row = view.messages[0]
          return (
            <ProjectionReaderProvider reader={reader}>
              {renderPartsTree(row.parts, msg({ partIds: row.partIds, status: 'pending' }))}
            </ProjectionReaderProvider>
          )
        }
        const tree = render(<MountedRow />)
        expect(settledReads).toBeGreaterThan(0)
        settledReads = 0
        act(() =>
          ipc.emit(attachment.subscriptionId, {
            kind: 'topic',
            type: 'parts',
            revision: 1,
            patches: [
              { type: 'part-append', partId: 'active', text: ' thought' },
              { type: 'part-finish', partId: 'active' }
            ]
          })
        )
        expect(reader.read('active')).toMatchObject({ state: 'done', text: 'First thought' })
        expect(settledReads).toBe(0)
        act(() =>
          ipc.emit(attachment.subscriptionId, {
            kind: 'topic',
            type: 'parts',
            revision: 2,
            patches: [
              { type: 'part-open', kind: 'text', messageId: 'msg-1', pos: count + 2, partId: 'answer' },
              { type: 'part-append', partId: 'answer', text: 'Result' }
            ]
          })
        )
        expect(screen.getByTestId('mock-markdown')).toHaveTextContent('Result')
        expect(settledReads).toBe(0)
        tree.unmount()
        stop()
      }
    )

    it.each([
      { count: 70, withProcess: true, images: 0 },
      { count: 70, withProcess: false, images: 0 },
      { count: 31, withProcess: false, images: 2 }
    ])(
      'keeps selected text mounted through a committed correction ($count texts, $images images, process $withProcess)',
      async ({ count, withProcess, images }) => {
        const ipc = projectionIpc()
        const store = new MessageProjectionService()
        const target = { kind: 'topic', topicId: 't' } as const
        const stop = store.subscribe(target, () => {})
        const parts: CherryMessagePart[] = [
          ...(withProcess ? [toolPart('read') as CherryMessagePart] : []),
          ...Array.from({ length: count }, (_, i) => ({ type: 'text' as const, text: 'line ' + i })),
          ...Array.from({ length: images }, (_, i) => ({
            type: 'file' as const,
            url: 'https://example.org/' + i + '.png',
            mediaType: 'image/png'
          }))
        ]
        const ids = parts.map(() => crypto.randomUUID())
        await act(async () =>
          ipc.attachments[0].resolve({
            ...target,
            revision: 0,
            executions: [],
            messages: [{ id: 'msg-1', role: 'assistant', parts, partIds: ids }]
          })
        )
        const reader = store.partsFor(target)
        const display = (body: CherryMessagePart[], message: MessageListItem) => (
          <ProjectionReaderProvider reader={reader}>{renderPartsTree(body, message)}</ProjectionReaderProvider>
        )
        activateTurn('streaming')
        const mounted = render(display(parts, msg({ status: 'pending', partIds: ids })))
        const selected = screen.getByText('line 0')
        const selection = window.getSelection()!
        selection.selectAllChildren(selected)
        const lastText = parts.length - images - 1
        const last = screen.getByText('line ' + (count - 1))
        const committed: CherryUIMessage = {
          id: 'msg-1',
          role: 'assistant',
          partIds: ids,
          parts: parts.with(lastText, { type: 'text', text: 'committed line' })
        }
        finishTurn('done')
        mounted.rerender(display(committed.parts, msg({ partIds: committed.partIds })))
        if (withProcess) expect(screen.getByTestId('completed-process-trigger')).toBeInTheDocument()
        if (images) expect(screen.getByTestId('mock-image-block')).toHaveAttribute('data-single', 'false')
        expect(screen.getByText('committed line')).toBe(last)
        expect(screen.getByText('line 0')).toBe(selected)
        expect(selection.toString()).toBe('line 0')
        expect(last.closest('[data-message-part-id]')).toHaveAttribute('data-message-part-id', ids[lastText])
        mounted.unmount()
        stop()
      }
    )

    it('replaces an empty addressed block’s placeholder on its first suffix without a whole-row refresh', async () => {
      const ipc = projectionIpc()
      const store = new MessageProjectionService()
      const target = { kind: 'topic', topicId: 't' } as const
      const stop = store.subscribe(target, () => {})
      const attachment = ipc.attachments[0]
      const parts: CherryMessagePart[] = [{ type: 'text', text: '', state: 'streaming' }]
      await act(async () => {
        attachment.resolve({
          ...target,
          executions: [],
          revision: 0,
          messages: [{ id: 'msg-1', role: 'assistant', partIds: ['answer'], parts }]
        })
      })
      activateTurn('streaming')
      const tree = render(
        <ProjectionReaderProvider reader={store.partsFor(target)}>
          {renderPartsTree(parts, msg({ partIds: ['answer'], status: 'pending' }))}
        </ProjectionReaderProvider>
      )
      expect(screen.getByRole('status')).toBeVisible()
      act(() =>
        ipc.emit(attachment.subscriptionId, {
          kind: 'topic',
          type: 'parts',
          revision: 1,
          patches: [{ type: 'part-append', partId: 'answer', text: 'First words' }]
        })
      )
      expectNodeBefore(screen.getByTestId('mock-markdown'), screen.getByRole('status'))
      expect(screen.getByTestId('mock-markdown')).toHaveTextContent('First words')
      tree.unmount()
      stop()
    })

    it('renders text and data-code through markdown', () => {
      renderParts([
        { type: 'text', text: 'hello world' },
        { type: 'data-code', data: { content: 'console.log(1)', language: 'js' } }
      ] as unknown as CherryMessagePart[])

      const markdown = screen.getAllByTestId('mock-markdown').map((node) => node.textContent)
      expect(markdown[0]).toContain('hello world')
      expect(markdown[1]).toContain('```js')
      expect(markdown[1]).toContain('console.log(1)')
    })

    it('renders single and grouped images while skipping image parts without a URL', () => {
      const single = renderParts([
        { type: 'file', url: 'https://img.test/single.png', mediaType: 'image/png' }
      ] as unknown as CherryMessagePart[])

      single.unmount()

      renderParts([
        { type: 'file', url: 'https://img.test/a.png', mediaType: 'image/png' },
        { type: 'file', url: 'https://img.test/b.jpg', mediaType: 'image/jpeg' },
        { type: 'file', mediaType: 'image/png' }
      ] as unknown as CherryMessagePart[])

      const block = screen.getByTestId('mock-image-block')

      expect(block).toHaveAttribute('data-images', '["https://img.test/a.png","https://img.test/b.jpg"]')
    })

    it('renders a sent user image instead of its composer file token', () => {
      const { data } = UpdateMessageSchema.parse({
        data: {
          parts: [
            {
              type: 'text',
              text: 'Look ',
              providerMetadata: {
                cherry: {
                  composer: {
                    version: 1,
                    tokens: [
                      {
                        id: 'file:source-image',
                        kind: 'file',
                        label: 'photo.png',
                        index: 0,
                        textOffset: 5
                      }
                    ]
                  }
                }
              }
            } as unknown as CherryMessagePart,
            {
              type: 'file',
              url: 'file:///tmp/photo.png',
              mediaType: 'image/png',
              filename: 'photo.png',
              providerMetadata: { cherry: { fileTokenSourceId: 'source-image' } }
            } as unknown as CherryMessagePart
          ]
        }
      })
      if (!data?.parts) throw new Error('The message update schema dropped the parts')

      renderParts(data.parts, msg({ role: 'user' }))

      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
      expect(screen.getByTestId('mock-image-block')).toHaveAttribute('data-images', '["file:///tmp/photo.png"]')
    })

    it('groups sent user images with the same filename by composer file token identity', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'Compare ',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:source-image-1',
                      kind: 'file',
                      label: 'photo.png',
                      index: 0,
                      textOffset: 8
                    },
                    {
                      id: 'file:source-image-2',
                      kind: 'file',
                      label: 'photo.png',
                      index: 1,
                      textOffset: 8
                    }
                  ]
                }
              }
            }
          } as unknown as CherryMessagePart,
          {
            type: 'file',
            url: 'file:///tmp/first/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'source-image-1' } }
          } as unknown as CherryMessagePart,
          {
            type: 'file',
            url: 'file:///tmp/second/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'source-image-2' } }
          } as unknown as CherryMessagePart
        ],
        msg({ role: 'user' })
      )

      expect(document.querySelectorAll('[data-composer-token-kind="file"]')).toHaveLength(0)
      expect(screen.getByTestId('mock-image-block')).toHaveAttribute(
        'data-images',
        '["file:///tmp/first/photo.png","file:///tmp/second/photo.png"]'
      )
      expect(latestMainTextProps(0)?.readOnlyFilePreviews.get('source-image-1')).toEqual({
        url: 'file:///tmp/first/photo.png',
        mediaType: 'image/png'
      })
      expect(latestMainTextProps(0)?.readOnlyFilePreviews.get('source-image-2')).toEqual({
        url: 'file:///tmp/second/photo.png',
        mediaType: 'image/png'
      })
    })

    it('renders a legacy sent image without its unique matching file token', () => {
      renderParts(
        [
          {
            type: 'text',
            text: '',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [{ id: 'file:legacy-image', kind: 'file', label: 'legacy.png', index: 0, textOffset: 0 }]
                }
              }
            }
          },
          { type: 'file', url: 'file:///tmp/legacy.png', mediaType: 'image/png', filename: 'legacy.png' }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
      expect(screen.getByTestId('mock-image-block')).toHaveAttribute('data-images', '["file:///tmp/legacy.png"]')
    })

    it('keeps the sent image token when its matching file part has no renderable URL', () => {
      renderParts(
        [
          {
            type: 'text',
            text: '',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [{ id: 'file:missing-image', kind: 'file', label: 'missing.png', index: 0, textOffset: 0 }]
                }
              }
            }
          },
          {
            type: 'file',
            mediaType: 'image/png',
            filename: 'missing.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'missing-image' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(document.querySelector('[data-composer-token-kind="file"]')).toHaveTextContent('missing.png')
      expect(screen.queryByTestId('mock-image-block')).toBeNull()
    })

    it('consumes hidden image token prompt text instead of exposing it as message text', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'before internal image context after',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:prompt-image',
                      kind: 'file',
                      label: 'photo.png',
                      index: 0,
                      textOffset: 7,
                      promptText: 'internal image context'
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///tmp/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'prompt-image' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(screen.getByText('before after')).toBeInTheDocument()
      expect(screen.queryByText(/internal image context/)).toBeNull()
      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
    })

    it('renders sent images while keeping non-image files as tokens', () => {
      renderParts(
        [
          {
            type: 'text',
            text: '',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    { id: 'file:mixed-image', kind: 'file', label: 'photo.png', index: 0, textOffset: 0 },
                    { id: 'file:mixed-pdf', kind: 'file', label: 'report.pdf', index: 1, textOffset: 0 }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///tmp/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'mixed-image' } }
          },
          {
            type: 'file',
            url: 'file:///tmp/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileTokenSourceId: 'mixed-pdf' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(screen.getByTestId('mock-image-block')).toHaveAttribute('data-images', '["file:///tmp/photo.png"]')
      expect(document.querySelectorAll('[data-composer-token-kind="file"]')).toHaveLength(1)
      expect(document.querySelector('[data-composer-token-kind="file"]')).toHaveTextContent('report.pdf')
      expect(screen.queryByTestId('mock-attachments')).toBeNull()
    })

    it('retains manual user-text expansion across virtualized remounts without sharing it with another message', async () => {
      const user = userEvent.setup()
      const parts: CherryMessagePart[] = [{ type: 'text', text: 'one\ntwo\nthree\nfour\nfive\nsix' }]
      const toggle = () => screen.getByRole('button', { name: /Expand|Collapse/ })
      const message = msg({ role: 'user', partIds: ['stored-user-text'] })
      const first = renderParts(parts, message)
      await user.click(toggle())
      expect(toggle()).toHaveAttribute('aria-expanded', 'true')
      first.unmount()
      const restored = renderParts(parts, message)
      expect(toggle()).toHaveAttribute('aria-expanded', 'true')
      await user.click(toggle())
      restored.unmount()
      const collapsed = renderParts(parts, message)
      expect(toggle()).toHaveAttribute('aria-expanded', 'false')
      await user.click(toggle())
      collapsed.unmount()
      renderParts(parts, msg({ id: 'another-user-message', role: 'user' }))
      expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    })

    it('clears retained expansion when a still-mounted message is invalidated', async () => {
      const user = userEvent.setup()
      renderParts([{ type: 'text', text: 'one\ntwo\nthree\nfour\nfive\nsix' }], msg({ role: 'user' }))
      await user.click(screen.getByRole('button', { name: 'Expand' }))
      expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true')
      act(() => invalidateCachedMessageUiStates(['msg-1']))
      expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute('aria-expanded', 'false')
    })

    it('applies the default expansion preference live to untouched user messages', () => {
      const parts: CherryMessagePart[] = [{ type: 'text', text: 'one\ntwo\nthree\nfour\nfive\nsix' }]
      const message = msg({ role: 'user' })
      const { rerender } = renderParts(parts, message)
      expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText(/six/)).toBeNull()

      rerender(renderPartsTree(parts, message, {}, { ...defaultMessageRenderConfig, userMessageDefaultExpanded: true }))
      expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText(/six/)).toBeInTheDocument()

      rerender(renderPartsTree(parts, message))
      expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText(/six/)).toBeNull()
    })

    it('retains manual collapse across remounts without collapsing other messages when default expansion is on', async () => {
      const user = userEvent.setup()
      const parts: CherryMessagePart[] = [{ type: 'text', text: 'one\ntwo\nthree\nfour\nfive\nsix' }]
      const config = { ...defaultMessageRenderConfig, userMessageDefaultExpanded: true }
      const first = renderParts(parts, msg({ role: 'user' }), {}, config)
      await user.click(screen.getByRole('button', { name: 'Collapse' }))
      expect(screen.queryByText(/six/)).toBeNull()
      first.unmount()

      const restored = renderParts(parts, msg({ role: 'user' }), {}, config)
      expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText(/six/)).toBeNull()
      restored.unmount()

      renderParts(parts, msg({ id: 'untouched-user-message', role: 'user' }), {}, config)
      expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText(/six/)).toBeInTheDocument()
    })

    it('uses the preference when short user content becomes long without a manual disclosure choice', () => {
      const message = msg({ role: 'user' })
      const config = { ...defaultMessageRenderConfig, userMessageDefaultExpanded: true }
      const { rerender } = renderParts([{ type: 'text', text: 'one' }], message, {}, config)
      expect(screen.queryByRole('button', { name: /Expand|Collapse/ })).toBeNull()

      rerender(renderPartsTree([{ type: 'text', text: 'one\ntwo\nthree\nfour\nfive\nsix' }], message, {}, config))
      expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText(/six/)).toBeInTheDocument()
    })

    it('keeps sent images rendered when the user text is collapsed', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'one\ntwo\nthree\nfour\nfive\nsix',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [{ id: 'file:collapsed-image', kind: 'file', label: 'photo.png', index: 0, textOffset: 0 }]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///tmp/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'collapsed-image' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(document.querySelector('[data-user-message-content-toggle]')).toBeInTheDocument()
      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
      expect(screen.getByTestId('mock-image-block')).toHaveAttribute('data-images', '["file:///tmp/photo.png"]')
    })

    it('drops hoisted sent images from the inline flow and keeps their token chips hidden', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'look at this',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [{ id: 'file:hoisted-image', kind: 'file', label: 'photo.png', index: 0, textOffset: 0 }]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///tmp/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'hoisted-image' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        {},
        defaultMessageRenderConfig,
        [],
        true
      )

      expect(screen.getByText('look at this')).toBeInTheDocument()
      expect(screen.queryByTestId('mock-image-block')).toBeNull()
      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
    })

    it('opens uniquely named sent files from their read-only tokens when parts omit fileTokenSourceId', () => {
      const previewInputFile = vi.fn()

      renderParts(
        [
          {
            type: 'text',
            text: 'Review report.pdf and notes.md',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:legacy-report-token',
                      kind: 'file',
                      label: 'report.pdf',
                      index: 0,
                      textOffset: 7,
                      promptText: 'report.pdf',
                      payload: { name: 'report.pdf', origin_name: 'report.pdf' }
                    },
                    {
                      id: 'file:legacy-notes-token',
                      kind: 'file',
                      label: 'notes.md',
                      index: 1,
                      textOffset: 22,
                      promptText: 'notes.md',
                      payload: { name: 'notes.md', origin_name: 'notes.md' }
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: {
              cherry: {
                fileEntryId: 'entry-report',
                originalPath: '/Users/alice/report.pdf'
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/notes.md',
            mediaType: 'text/markdown',
            filename: 'notes.md',
            providerMetadata: {
              cherry: {
                fileEntryId: 'entry-notes',
                originalPath: '/Users/alice/notes.md'
              }
            }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewInputFile },
        defaultMessageRenderConfig,
        [],
        false
      )

      expect(screen.queryByTestId('mock-attachments')).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'report.pdf' }))
      fireEvent.click(screen.getByRole('button', { name: 'notes.md' }))

      expect(previewInputFile).toHaveBeenNthCalledWith(1, {
        displayName: 'report.pdf',
        previewPath: '/internal/message-files/report.pdf',
        fileEntryId: 'entry-report',
        originalPath: '/Users/alice/report.pdf',
        mediaType: 'application/pdf'
      })
      expect(previewInputFile).toHaveBeenNthCalledWith(2, {
        displayName: 'notes.md',
        previewPath: '/internal/message-files/notes.md',
        fileEntryId: 'entry-notes',
        originalPath: '/Users/alice/notes.md',
        mediaType: 'text/markdown'
      })
    })

    it('lets an explicit fileTokenSourceId own the token when a same-name part appears first', () => {
      const previewInputFile = vi.fn()

      renderParts(
        [
          {
            type: 'text',
            text: 'Review report.pdf',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:target',
                      kind: 'file',
                      label: 'report.pdf',
                      index: 0,
                      textOffset: 7,
                      promptText: 'report.pdf',
                      payload: { name: 'report.pdf', origin_name: 'report.pdf' }
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/fallback/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileEntryId: 'entry-fallback' } }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/explicit/stored-report.pdf',
            mediaType: 'application/pdf',
            filename: 'stored-report.pdf',
            providerMetadata: {
              cherry: {
                fileEntryId: 'entry-explicit',
                fileTokenSourceId: 'target',
                originalPath: '/Users/alice/stored-report.pdf'
              }
            }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewInputFile },
        defaultMessageRenderConfig,
        [],
        false
      )

      expect(screen.getByTestId('mock-attachments')).toHaveAttribute(
        'data-handle',
        JSON.stringify({ kind: 'entry', entryId: 'entry-fallback' })
      )
      fireEvent.click(screen.getByRole('button', { name: 'report.pdf' }))
      expect(previewInputFile).toHaveBeenCalledTimes(1)
      expect(previewInputFile).toHaveBeenCalledWith({
        displayName: 'report.pdf',
        previewPath: '/internal/message-files/explicit/stored-report.pdf',
        fileEntryId: 'entry-explicit',
        originalPath: '/Users/alice/stored-report.pdf',
        mediaType: 'application/pdf'
      })
    })

    it('keeps the inline card when the matched token id has no preview key', () => {
      const token = {
        id: 'file:',
        kind: 'file' as const,
        label: 'report.pdf',
        index: 0,
        textOffset: 7,
        promptText: 'report.pdf',
        payload: { name: 'report.pdf', origin_name: 'report.pdf' }
      }
      expect(CherryTextMetaSchema.safeParse({ composer: { version: 1, tokens: [token] } }).success).toBe(true)
      expect(readComposerFileTokenIdSuffix(token.id)).toBeUndefined()

      const previewInputFile = vi.fn()
      renderParts(
        [
          {
            type: 'text',
            text: 'Review report.pdf',
            providerMetadata: { cherry: { composer: { version: 1, tokens: [token] } } }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileEntryId: 'entry-report' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewInputFile },
        defaultMessageRenderConfig,
        [],
        false
      )

      expect(screen.getByTestId('mock-attachments')).toHaveAttribute(
        'data-handle',
        JSON.stringify({ kind: 'entry', entryId: 'entry-report' })
      )
      expect(screen.queryByRole('button', { name: 'report.pdf' })).toBeNull()
      fireEvent.click(document.querySelector('[data-composer-token-kind="file"]') as Element)
      expect(previewInputFile).not.toHaveBeenCalled()
    })

    it('keeps every same-name file card and does not open one from the shared token', () => {
      const previewInputFile = vi.fn()

      renderParts(
        [
          {
            type: 'text',
            text: 'Review report.pdf',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:shared-report-token',
                      kind: 'file',
                      label: 'report.pdf',
                      index: 0,
                      textOffset: 7,
                      promptText: 'report.pdf',
                      payload: { name: 'report.pdf', origin_name: 'report.pdf' }
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/a/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileEntryId: 'entry-report-a' } }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/b/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileEntryId: 'entry-report-b' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewInputFile },
        defaultMessageRenderConfig,
        [],
        false
      )

      const cards = screen.getAllByTestId('mock-attachments')
      expect(cards.map((card) => card.getAttribute('data-handle'))).toEqual([
        JSON.stringify({ kind: 'entry', entryId: 'entry-report-a' }),
        JSON.stringify({ kind: 'entry', entryId: 'entry-report-b' })
      ])
      expect(screen.queryByRole('button', { name: 'report.pdf' })).toBeNull()
      fireEvent.click(document.querySelector('[data-composer-token-kind="file"]') as Element)
      expect(previewInputFile).not.toHaveBeenCalled()
    })

    it('keeps the file card when two visible tokens share its filename', () => {
      const previewInputFile = vi.fn()

      renderParts(
        [
          {
            type: 'text',
            text: 'Review report.pdf report.pdf',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:report-token-a',
                      kind: 'file',
                      label: 'report.pdf',
                      index: 0,
                      textOffset: 7,
                      promptText: 'report.pdf',
                      payload: { name: 'report.pdf', origin_name: 'report.pdf' }
                    },
                    {
                      id: 'file:report-token-b',
                      kind: 'file',
                      label: 'report.pdf',
                      index: 1,
                      textOffset: 18,
                      promptText: 'report.pdf',
                      payload: { name: 'report.pdf', origin_name: 'report.pdf' }
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileEntryId: 'entry-report' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewInputFile },
        defaultMessageRenderConfig,
        [],
        false
      )

      expect(screen.getByTestId('mock-attachments')).toHaveAttribute(
        'data-handle',
        JSON.stringify({ kind: 'entry', entryId: 'entry-report' })
      )
      expect(document.querySelectorAll('[data-composer-token-kind="file"]')).toHaveLength(2)
      expect(screen.queryByRole('button', { name: 'report.pdf' })).toBeNull()
      for (const chip of document.querySelectorAll('[data-composer-token-kind="file"]')) {
        fireEvent.click(chip)
      }
      expect(previewInputFile).not.toHaveBeenCalled()
    })

    it('keeps non-image attachments without composer tokens in the inline flow when attachments are hoisted', () => {
      renderParts(
        [
          { type: 'text', text: 'see the doc' },
          { type: 'file', url: 'file:///tmp/report.pdf', mediaType: 'application/pdf', filename: 'report.pdf' }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        {},
        defaultMessageRenderConfig,
        [],
        true
      )

      expect(screen.getByText('see the doc')).toBeInTheDocument()
      expect(screen.getByTestId('mock-attachments')).toHaveAttribute('data-file-name', 'report.pdf')
    })

    // A blank text part stays "substantive" while it carries a token chip, so hoisting every
    // token away must drop it too — otherwise the bubble renders an empty line.
    it('renders nothing when hoisted attachments are the only content', () => {
      const { container } = renderParts(
        [
          {
            type: 'text',
            text: '',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [{ id: 'file:only-image', kind: 'file', label: 'photo.png', index: 0, textOffset: 0 }]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///tmp/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png',
            providerMetadata: { cherry: { fileTokenSourceId: 'only-image' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        {},
        defaultMessageRenderConfig,
        [],
        true
      )

      expect(container).toBeEmptyDOMElement()
    })

    it('links pasted-text token previews through fileTokenSourceId without rendering a duplicate attachment', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'Read ',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:source-pasted-text',
                      kind: 'file',
                      label: 'Pasted text.txt',
                      index: 0,
                      textOffset: 5,
                      payload: {
                        type: 'text',
                        ext: '.txt',
                        name: 'pasted_text.txt',
                        origin_name: 'Pasted text.txt',
                        size: 1024
                      }
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/pasted-text.txt',
            mediaType: 'text/plain',
            filename: 'Pasted text.txt',
            providerMetadata: {
              cherry: {
                fileEntryId: 'entry-pasted-text',
                fileTokenSourceId: 'source-pasted-text',
                originalPath: '/Users/alice/Notes/Pasted text.txt',
                composerFileKind: 'pasted-text'
              }
            }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(latestMainTextProps(0)?.readOnlyFilePreviews.get('source-pasted-text')).toEqual({
        url: 'file:///internal/message-files/pasted-text.txt',
        fileEntryId: 'entry-pasted-text',
        mediaType: 'text/plain',
        originalPath: '/Users/alice/Notes/Pasted text.txt',
        composerFileKind: 'pasted-text'
      })
      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeInTheDocument()
      expect(screen.queryByTestId('mock-attachments')).toBeNull()
    })

    it('maps a sent composer file token preview to the injected preview action', () => {
      const previewInputFile = vi.fn()

      renderParts(
        [
          {
            type: 'text',
            text: 'Review ',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:source-report',
                      kind: 'file',
                      label: 'report.md',
                      index: 0,
                      textOffset: 7
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/report.md',
            mediaType: 'text/markdown',
            filename: 'report.md',
            providerMetadata: {
              cherry: {
                fileEntryId: 'entry-report',
                fileTokenSourceId: 'source-report',
                originalPath: '/Users/alice/report.md'
              }
            }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewInputFile }
      )

      const preview = latestMainTextProps(0)?.readOnlyFilePreviews.get('source-report')
      latestMainTextProps(0)?.onReadOnlyFilePreviewActivate(preview, {
        id: 'file:source-report',
        kind: 'file',
        label: 'report.md'
      })

      expect(previewInputFile).toHaveBeenCalledWith({
        displayName: 'report.md',
        previewPath: '/internal/message-files/report.md',
        fileEntryId: 'entry-report',
        originalPath: '/Users/alice/report.md',
        mediaType: 'text/markdown'
      })
    })

    it('keeps a user image when no composer file token is visible', () => {
      renderParts(
        [
          { type: 'text', text: 'Look at this' } as unknown as CherryMessagePart,
          {
            type: 'file',
            url: 'file:///tmp/photo.png',
            mediaType: 'image/png',
            filename: 'photo.png'
          } as unknown as CherryMessagePart
        ],
        msg({ role: 'user' })
      )

      expect(screen.getByTestId('mock-image-block')).toHaveAttribute('data-images', '["file:///tmp/photo.png"]')
    })

    it('renders non-image file attachments', () => {
      renderParts([
        { type: 'file', url: 'file:///doc.pdf', mediaType: 'application/pdf', filename: 'doc.pdf' }
      ] as unknown as CherryMessagePart[])

      expect(screen.queryByTestId('mock-image-block')).toBeNull()
      expect(screen.getByTestId('mock-attachments')).toHaveAttribute('data-file-name', 'doc.pdf')
    })

    it('renders a composer file token when it is the only user message content', () => {
      renderParts(
        [
          {
            type: 'text',
            text: '',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [{ id: 'file:license', kind: 'file', label: 'LICENSE', index: 0, textOffset: 0 }]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///internal/message-files/LICENSE',
            mediaType: 'text/plain',
            filename: 'LICENSE',
            providerMetadata: { cherry: { fileTokenSourceId: 'license' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(document.querySelector('[data-composer-token-kind="file"]')).toHaveTextContent('LICENSE')
      expect(screen.queryByTestId('mock-attachments')).toBeNull()
    })

    it('hides the composer file chip when the bubble hoists a file with preview or open', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'Open ',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:source-report',
                      kind: 'file',
                      label: 'report.pdf',
                      index: 0,
                      textOffset: 5
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///tmp/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileTokenSourceId: 'source-report' } }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewFile: vi.fn(), openFile: vi.fn() },
        defaultMessageRenderConfig,
        [],
        true
      )

      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
      expect(screen.queryByTestId('mock-attachments')).toBeNull()
      expect(screen.getByText('Open')).toBeInTheDocument()
    })

    it('preserves original file identity when moving a managed attachment outside the bubble', () => {
      const { files } = getHoistedAttachments(
        [
          {
            type: 'file',
            url: 'file:///managed/report%20copy.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: { cherry: { fileEntryId: 'entry-report', originalPath: '/original/report.pdf' } }
          }
        ] as CherryMessagePart[],
        'message-1',
        true
      )

      expect(files).toHaveLength(1)
      expect(files[0].inputFilePreview).toEqual({
        displayName: 'report.pdf',
        previewPath: '/managed/report copy.pdf',
        fileEntryId: 'entry-report',
        originalPath: '/original/report.pdf',
        mediaType: 'application/pdf'
      })
    })

    it('hides the inline file token when its external card supports right-pane preview', () => {
      const previewInputFile = vi.fn()
      renderParts(
        [
          {
            type: 'text',
            text: 'Open ',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:source-report',
                      kind: 'file',
                      label: 'report.pdf',
                      index: 0,
                      textOffset: 5
                    }
                  ]
                }
              }
            }
          },
          {
            type: 'file',
            url: 'file:///tmp/report.pdf',
            mediaType: 'application/pdf',
            filename: 'report.pdf',
            providerMetadata: {
              cherry: { fileEntryId: 'entry-report', fileTokenSourceId: 'source-report' }
            }
          }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' }),
        { previewFile: vi.fn(), openFile: vi.fn(), previewInputFile },
        defaultMessageRenderConfig,
        [],
        true
      )

      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
      expect(screen.queryByTestId('mock-attachments')).toBeNull()
      expect(screen.getByText('Open')).toBeInTheDocument()
    })

    it('hides a duplicate attachment when its composer file token is visible', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'Open ',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [{ id: 'file:doc.pdf', kind: 'file', label: 'doc.pdf', index: 0, textOffset: 5 }]
                }
              }
            }
          },
          { type: 'file', url: 'file:///doc.pdf', mediaType: 'application/pdf', filename: 'doc.pdf' }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(document.querySelector('[data-composer-token-kind="file"]')).toHaveTextContent('doc.pdf')
      expect(screen.queryByTestId('mock-attachments')).toBeNull()
    })

    it('keeps an attachment when composer prompt metadata is stale', () => {
      renderParts(
        [
          {
            type: 'text',
            text: 'Open latest',
            providerMetadata: {
              cherry: {
                composer: {
                  version: 1,
                  tokens: [
                    {
                      id: 'file:doc.pdf',
                      kind: 'file',
                      label: 'doc.pdf',
                      index: 0,
                      textOffset: 5,
                      promptText: 'doc.pdf'
                    }
                  ]
                }
              }
            }
          },
          { type: 'file', url: 'file:///doc.pdf', mediaType: 'application/pdf', filename: 'doc.pdf' }
        ] as unknown as CherryMessagePart[],
        msg({ role: 'user' })
      )

      expect(document.querySelector('[data-composer-token-kind="file"]')).toBeNull()
      expect(screen.getByTestId('mock-attachments')).toHaveAttribute('data-file-name', 'doc.pdf')
    })

    it('passes citation references through the text renderer', () => {
      renderParts([
        {
          type: 'text',
          text: 'cited [1]',
          providerMetadata: {
            cherry: {
              references: [
                {
                  category: 'citation',
                  citationType: 'web',
                  content: { source: 'websearch', results: [{ url: 'https://ex.com', title: 'Ex' }] }
                }
              ]
            }
          }
        } as unknown as CherryMessagePart
      ])

      expect(screen.getByTestId('mock-markdown').textContent).toContain('data-citation')
      expect(screen.getByTestId('mock-markdown').textContent).toContain('https://ex.com')
    })

    it('shares citation display numbers across multiple text parts', () => {
      renderParts([
        {
          type: 'tool-web_search',
          toolCallId: 'search-1',
          state: 'output-available',
          input: { query: 'q' },
          output: [
            { id: 'call-1', title: 'First', url: 'https://first.example', content: 'first' },
            { id: 'call-2', title: 'Second', url: 'https://second.example', content: 'second' }
          ]
        },
        { type: 'text', text: 'Later source first. [cite:call-2]' },
        { type: 'text', text: 'Earlier source second. [cite:call-1]' }
      ] as unknown as CherryMessagePart[])

      const [first, second] = screen.getAllByTestId('mock-markdown').map((node) => node.textContent ?? '')
      expect(first).toContain("data-citation='1'")
      expect(first).toContain('https://second.example')
      expect(second).toContain("data-citation='2'")
      expect(second).toContain('https://first.example')
    })

    it('renders citations from a deferred tool result skeleton', () => {
      renderParts([
        {
          type: 'dynamic-tool',
          toolName: 'mcp__cherry-tools__web_search',
          toolCallId: 'search-1',
          state: 'output-available',
          input: { query: 'q' },
          output: {
            $deferredToolResult: { topicId: 't', messageId: 'm1', toolCallId: 'search-1' },
            skeleton: {
              content: [
                {
                  id: '70536f0b-1',
                  title: 'Entertainment news',
                  url: 'https://example.com/news',
                  content: 'summary'
                }
              ],
              metadata: {
                type: 'mcp',
                serverName: 'cherry-tools',
                serverId: 'cherry-tools'
              }
            }
          }
        },
        { type: 'text', text: 'Entertainment update. [cite:70536f0b-1]' }
      ] as unknown as CherryMessagePart[])

      const content = screen.getByTestId('mock-markdown').textContent ?? ''
      expect(content).toContain("data-citation='1'")
      expect(content).toContain('https://example.com/news')
      expect(content).not.toContain('[cite:70536f0b-1]')
    })

    // #19771: the follow-up turn re-cites a kb_search result from the previous turn.
    it('renders a [cite:id] re-cited from an earlier turn as a badge', () => {
      const earlierTurn = {
        message: msg({ id: 'msg-0' }),
        parts: [
          {
            type: 'tool-kb_search',
            toolCallId: 'search-0',
            state: 'output-available',
            input: { query: '审计内容', baseIds: ['b'] },
            output: [
              {
                id: '2598d0ab-1',
                baseId: 'b',
                conceptId: 'audit/plan.md',
                title: '审计方案.md',
                type: 'file',
                content: '工程立项与审批合规性审计',
                score: 0.9
              }
            ]
          }
        ] as unknown as CherryMessagePart[]
      }

      renderParts(
        [{ type: 'text', text: '1. 工程立项审计；[cite:2598d0ab-1]' }] as unknown as CherryMessagePart[],
        msg({ id: 'msg-1' }),
        {},
        defaultMessageRenderConfig,
        [earlierTurn]
      )

      const content = screen.getByTestId('mock-markdown').textContent ?? ''
      expect(content).toContain("data-citation='1'")
      expect(content).not.toContain('[cite:')
    })

    it('renders video and error value parts', async () => {
      renderParts([
        { type: 'data-video', data: { filePath: '/tmp/v.mp4' } },
        { type: 'data-video', data: { url: 'https://v.test/v.mp4' } },
        { type: 'data-error', data: { name: 'Err', message: 'boom' } }
      ] as unknown as CherryMessagePart[])

      const videos = await screen.findAllByTestId('mock-message-video')
      expect(videos[0]).toHaveAttribute('data-file-path', '/tmp/v.mp4')
      expect(videos[1]).toHaveAttribute('data-url', 'https://v.test/v.mp4')
      expect(screen.getByTestId('mock-error-block')).toHaveAttribute('data-error-message', 'boom')
    })

    it('shows one card for an error persisted twice but keeps distinct errors', () => {
      const failure = { name: 'AI_APICallError', message: "Unknown parameter: 'response_format'." }
      renderParts([
        { type: 'data-error', data: failure },
        { type: 'data-error', data: { ...failure } },
        { type: 'data-error', data: { name: 'AI_APICallError', message: 'Rate limit reached' } }
      ] as unknown as CherryMessagePart[])

      expect(
        screen.getAllByTestId('mock-error-block').map((block) => block.getAttribute('data-error-message'))
      ).toEqual(["Unknown parameter: 'response_format'.", 'Rate limit reached'])
    })

    it('does not move non-consecutive updates for the same video ahead of intervening content', async () => {
      const { container } = renderParts([
        { type: 'data-video', data: { filePath: '/tmp/same.mp4', url: 'https://v.test/first.mp4' } },
        { type: 'text', text: 'between videos' },
        { type: 'data-video', data: { filePath: '/tmp/same.mp4', url: 'https://v.test/second.mp4' } }
      ] as unknown as CherryMessagePart[])

      expect(await screen.findAllByTestId('mock-message-video')).toHaveLength(2)
      const html = container.innerHTML
      expect(html.indexOf('first.mp4')).toBeLessThan(html.indexOf('between videos'))
      expect(html.indexOf('between videos')).toBeLessThan(html.indexOf('second.mp4'))
    })
  })

  describe('active layout', () => {
    it('keeps narration before its own tool when addressed parts arrive incrementally', async () => {
      const ipc = projectionIpc()
      const store = new MessageProjectionService()
      const target = { kind: 'topic', topicId: 't' } as const
      const stop = store.subscribe(target, () => {})
      const attachment = ipc.attachments[0]
      const first = { type: 'text', text: 'First update', state: 'done' } as const
      const firstCall = toolPart('read') as CherryMessagePart
      const second = { type: 'text', text: 'Second update', state: 'done' } as const
      const row = {
        id: 'msg-1',
        role: 'assistant' as const,
        parts: [first, firstCall, second],
        partIds: ['first-text', 'first-tool', 'second-text']
      }
      await act(async () => attachment.resolve({ ...target, revision: 0, executions: [], messages: [row] }))
      activateTurn('streaming')
      const config = { ...defaultMessageRenderConfig, keepIntermediateAssistantText: true }
      const tree = render(
        <ProjectionReaderProvider reader={store.partsFor(target)}>
          {renderPartsTree(row.parts, msg({ status: 'pending', partIds: row.partIds }), {}, config)}
        </ProjectionReaderProvider>
      )
      try {
        act(() =>
          ipc.emit(attachment.subscriptionId, {
            kind: 'topic',
            type: 'parts',
            revision: 1,
            patches: [
              {
                type: 'part-add',
                placement: { messageId: 'msg-1', pos: 20 },
                partId: 'second-tool',
                part: {
                  type: 'dynamic-tool',
                  toolName: 'edit',
                  toolCallId: 'edit',
                  state: 'input-available',
                  input: {}
                }
              }
            ]
          })
        )
        const [read, edit] = screen.getAllByTestId('child-tool-group-trigger')
        expect(read).toHaveTextContent('read')
        expect(edit).toHaveTextContent('edit')
        expectNodeBefore(screen.getByText('First update'), read)
        expectNodeBefore(read, screen.getByText('Second update'))
        expectNodeBefore(screen.getByText('Second update'), edit)
      } finally {
        tree.unmount()
        stop()
      }
    })

    it('preserves the order of narration and tools during streaming and after Stop', () => {
      activateTurn('streaming')
      const parts = [
        { type: 'text', text: 'Before the search' },
        toolPart('search'),
        { type: 'text', text: 'Before the screenshot' },
        toolPart('screenshot', 'output-error')
      ] as CherryMessagePart[]
      const config = { ...defaultMessageRenderConfig, keepIntermediateAssistantText: true }
      const { rerender } = renderParts(parts, msg({ status: 'pending' }), {}, config)
      const expectInOrder = () => {
        expandCollapsedGroups()
        const [beforeSearch, search, beforeScreenshot, screenshot] = [
          screen.getByText('Before the search'),
          screen.getAllByTestId('mock-message-tools').find((tool) => tool.dataset.toolName === 'search')!,
          screen.getByText('Before the screenshot'),
          screen.getAllByTestId('mock-message-tools').find((tool) => tool.dataset.toolName === 'screenshot')!
        ]
        expectNodeBefore(beforeSearch, search)
        expectNodeBefore(search, beforeScreenshot)
        expectNodeBefore(beforeScreenshot, screenshot)
      }
      expectInOrder()
      finishTurn('aborted')
      rerender(renderPartsTree(parts, msg({ status: 'paused' }), {}, config))
      expectInOrder()
    })

    it('shows intermediate prose between live tool folds', () => {
      activateTurn('streaming')
      renderParts(
        [
          { type: 'text', text: 'First update' },
          toolPart('read'),
          { type: 'text', text: 'Second update' },
          { type: 'reasoning', text: 'Checking result', state: 'done' },
          toolPart('edit'),
          { type: 'text', text: 'Final answer', state: 'streaming' }
        ] as unknown as CherryMessagePart[],
        msg({ status: 'pending' }),
        {},
        { ...defaultMessageRenderConfig, keepIntermediateAssistantText: true }
      )

      for (const text of ['First update', 'Second update', 'Final answer']) {
        expect(screen.getByText(text).closest('[data-testid="live-tool-group"]')).toBeNull()
      }
      expect(
        screen.getByText('First update').compareDocumentPosition(screen.getByText('Second update')) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        screen.getByText('Second update').compareDocumentPosition(screen.getByText('Final answer')) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(screen.getAllByTestId('live-tool-group')).toHaveLength(2)
      expect(latestMainTextProps(5)?.isStreaming).toBe(true)
      expandCollapsedLiveToolGroups()
      expect(screen.getAllByTestId('mock-message-tools')).toHaveLength(2)
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Checking result')
      expect(screen.getAllByText('First update')).toHaveLength(1)
    })

    it('keeps streamed prose between the tools when a second process group opens', () => {
      activateTurn()
      const pendingMessage = msg({ status: 'pending' })
      const config = { ...defaultMessageRenderConfig, keepIntermediateAssistantText: true }
      const initialParts = [
        toolPart('read'),
        { type: 'text', text: 'answer in progress' }
      ] as unknown as CherryMessagePart[]
      const { rerender } = renderParts(initialParts, pendingMessage, {}, config)

      const answer = screen.getByText('answer in progress')
      expect(answer.closest('[data-live-process-run]')).toBeNull()
      expect(document.querySelector('[data-live-process-run]')).toBeNull()
      expect(screen.getByTestId('mock-tool-group-header')).toHaveTextContent('Processing')
      expandCollapsedLiveToolGroups()
      expect(screen.getByTestId('mock-tool-group-content')).toHaveAttribute('data-count', '1')

      const laterParts = [...initialParts, toolPart('edit', 'input-available')] as CherryMessagePart[]
      rerender(renderPartsTree(laterParts, pendingMessage, {}, config))

      expect(document.querySelector('[data-live-process-run]')).toBeNull()
      expandCollapsedLiveToolGroups()
      const [firstTool, secondTool] = screen.getAllByTestId('mock-message-tools')
      expectNodeBefore(firstTool, screen.getByText('answer in progress'))
      expectNodeBefore(screen.getByText('answer in progress'), secondTool)
      expect(screen.getByText('answer in progress')).toBeInTheDocument()
      expect(screen.queryByTestId('tool-history-divider')).toBeNull()
    })

    it('keeps live steps folded behind the group header until clicked', () => {
      activateTurn()
      const pendingMessage = msg({ status: 'pending' })
      const initialParts = [
        toolPart('read'),
        { type: 'text', text: 'answer in progress' }
      ] as unknown as CherryMessagePart[]
      renderParts(initialParts, pendingMessage)

      expect(screen.getByTestId('mock-tool-group-header')).toHaveTextContent('Processing')
      expect(screen.queryByTestId('mock-tool-group-content')).toBeNull()
      expect(screen.getByText('answer in progress')).toBeInTheDocument()

      expandCollapsedChildToolGroups()
      expect(screen.getByTestId('mock-tool-group-content')).toHaveAttribute('data-count', '1')
    })

    it('renders provider webSearch parts as tools inside a fold that opens on click', () => {
      activateTurn('streaming')
      renderParts(
        [
          { type: 'reasoning', text: 'Finding current sources', state: 'done' },
          {
            type: 'tool-webSearch',
            toolCallId: 'provider-search',
            state: 'output-available',
            input: {},
            output: { action: { type: 'search' } },
            providerExecuted: true
          }
        ] as unknown as CherryMessagePart[],
        msg({ status: 'pending' })
      )

      expect(screen.getByRole('button', { name: 'webSearch' })).toBeInTheDocument()
      expect(screen.queryByTestId('mock-message-tools')).toBeNull()

      expandCollapsedChildToolGroups()
      expect(screen.getByTestId('mock-message-tools')).toHaveAttribute('data-tool-name', 'webSearch')
    })

    it('does not render provider ellipsis fillers or let them split live tools', () => {
      activateTurn('streaming')
      renderParts(
        [
          toolPart('read'),
          { type: 'text', text: '...' },
          toolPart('edit', 'input-available')
        ] as unknown as CherryMessagePart[],
        msg({ status: 'pending' })
      )

      expect(screen.queryByText('...')).toBeNull()
      expect(screen.getAllByTestId('live-tool-group')).toHaveLength(1)
      expandCollapsedLiveToolGroups()
      expect(screen.getByTestId('mock-tool-group-content')).toHaveAttribute('data-count', '2')
    })

    it('renders the latest running tool after an earlier tool failure', () => {
      activateTurn('streaming')
      renderParts(
        [toolPart('failed', 'output-error'), toolPart('cleanup', 'input-available')] as unknown as CherryMessagePart[],
        msg({ status: 'pending' })
      )

      expandCollapsedLiveToolGroups()
      const tools = screen.getAllByTestId('mock-message-tools')
      expect(tools).toHaveLength(2)
      expect(tools[0]).toHaveAttribute('data-status', 'error')
      expect(tools[1]).toHaveAttribute('data-status', 'invoking')
      expect(tools[1]).toHaveAttribute('data-tool-name', 'cleanup')
      expect(screen.getByTestId('mock-tool-group-header')).toHaveTextContent('Processing')
    })

    it('renders live reasoning after an earlier tool failure', () => {
      activateTurn('streaming')
      renderParts(
        [
          toolPart('failed', 'output-error'),
          { type: 'reasoning', text: 'Recovering', state: 'streaming' }
        ] as unknown as CherryMessagePart[],
        msg({ status: 'pending' })
      )

      expandCollapsedLiveToolGroups()
      expect(screen.getByTestId('mock-message-tools')).toHaveAttribute('data-status', 'error')
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Recovering')
      expect(screen.getByTestId('mock-thinking-block')).toHaveAttribute('data-streaming', 'true')
      expect(screen.queryByTestId('mock-thinking-content')).toBeNull()
    })

    it('treats awaiting approval as live even when the persisted message is success', () => {
      activateTurn('awaiting-approval')
      renderParts(
        [
          toolPart('read'),
          {
            ...toolPart('approval', 'approval-requested', 'Bash'),
            approval: { id: 'approval-1' }
          }
        ] as unknown as CherryMessagePart[],
        msg({ status: 'success' })
      )

      expect(document.querySelector('[data-live-process-run]')).toBeNull()
      expect(screen.queryByTestId('tool-history-divider')).toBeNull()
      expandCollapsedLiveToolGroups()
      expect(screen.getAllByTestId('mock-message-tools')).toHaveLength(2)
    })
  })

  describe('terminal layout', () => {
    it('preserves completed process expansion when the same message metadata updates', () => {
      const parts = [toolPart('read'), { type: 'text', text: 'final answer' }] as unknown as CherryMessagePart[]
      const { rerender } = renderParts(parts, msg({ updatedAt: '2026-01-01T00:00:01Z' }))

      fireEvent.click(screen.getByTestId('completed-process-trigger'))
      expect(screen.getByTestId('completed-process-trigger')).toHaveAttribute('aria-expanded', 'true')

      rerender(renderPartsTree(parts, msg({ updatedAt: '2026-01-01T00:00:02Z' })))

      expect(screen.getByTestId('completed-process-trigger')).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByTestId('tool-history-content')).toBeInTheDocument()
    })

    it('folds process narration with its provider tool while keeping the final answer outside', () => {
      renderParts([
        { type: 'text', text: 'Searching provider sources' },
        { ...toolPart('search', 'output-available', 'web_search'), toolType: 'provider' },
        { type: 'text', text: 'Provider-backed final answer' }
      ] as unknown as CherryMessagePart[])

      expect(screen.queryByText('Searching provider sources')).toBeNull()
      expect(screen.getByText('Provider-backed final answer')).toBeInTheDocument()
      const historyTrigger = screen.getByTestId('completed-process-trigger')
      expect(historyTrigger).toHaveAttribute('aria-expanded', 'false')

      fireEvent.click(historyTrigger)
      expect(screen.getByText('Searching provider sources')).toBeInTheDocument()
    })

    it('shows each completed prose part inline and leaves tools and reasoning in the fold', () => {
      renderParts(
        [
          { type: 'text', text: 'First update' },
          toolPart('read'),
          { type: 'text', text: 'Second update' },
          { type: 'reasoning', text: 'Checking result', state: 'done' },
          toolPart('edit'),
          { type: 'text', text: 'Final answer' }
        ] as unknown as CherryMessagePart[],
        msg(),
        {},
        { ...defaultMessageRenderConfig, keepIntermediateAssistantText: true }
      )

      for (const text of ['First update', 'Second update', 'Final answer']) {
        expect(screen.getByText(text).closest('[data-testid="tool-history-content"]')).toBeNull()
      }
      expect(
        screen.getByText('First update').compareDocumentPosition(screen.getByText('Second update')) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(
        screen.getByText('Second update').compareDocumentPosition(screen.getByText('Final answer')) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      for (const trigger of screen.getAllByTestId('completed-process-trigger')) fireEvent.click(trigger)
      expandCollapsedChildToolGroups()
      const [read, edit] = screen.getAllByTestId('mock-message-tools')
      expectNodeBefore(read, screen.getByText('Second update'))
      expectNodeBefore(screen.getByText('Second update'), edit)
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Checking result')
      expect(screen.getAllByText('First update')).toHaveLength(1)
    })

    it('renders a provider tool without a dedicated card in the generic tool card', () => {
      renderParts([
        { ...toolPart('search', 'output-available', 'unknown_provider_tool'), toolType: 'provider' },
        { type: 'text', text: 'Provider-backed final answer' }
      ] as unknown as CherryMessagePart[])

      expect(screen.getByText('Provider-backed final answer')).toBeInTheDocument()
      expandCollapsedHistory()
      expect(screen.getByTestId('mock-message-tools')).toHaveAttribute('data-tool-name', 'unknown_provider_tool')
    })

    it('omits tool-bound ellipsis fillers from completed history details', () => {
      renderParts([
        toolPart('read'),
        { type: 'text', text: '...' },
        toolPart('edit'),
        { type: 'text', text: 'Final answer' }
      ] as unknown as CherryMessagePart[])

      fireEvent.click(screen.getByTestId('completed-process-trigger'))
      expandCollapsedChildToolGroups()

      expect(screen.queryByText('...')).toBeNull()
      expect(screen.getByTestId('mock-tool-group-content')).toHaveAttribute('data-count', '2')
      expect(screen.getByText('Final answer')).toBeInTheDocument()
    })

    it('settles a tool still awaiting approval in a terminal snapshot', () => {
      renderParts([
        {
          ...toolPart('write', 'approval-requested', 'Write'),
          approval: { id: 'write-approval' }
        }
      ] as unknown as CherryMessagePart[])

      expandCollapsedHistory()
      expect(screen.getByTestId('mock-message-tools')).toHaveAttribute('data-status', 'cancelled')
    })

    it('keeps completed reasoning visible when thinking auto-collapse is disabled', () => {
      renderParts(
        [
          { type: 'reasoning', text: 'Deep thought', state: 'done' },
          { type: 'text', text: 'final answer' }
        ],
        msg(),
        {},
        { ...defaultMessageRenderConfig, thoughtAutoCollapse: false }
      )
      expect(screen.getByRole('button', { name: /Processed/ })).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Deep thought')
      expect(screen.getByText('final answer')).toBeVisible()
    })

    it('keeps tool-only history collapsed when thinking auto-collapse is disabled', () => {
      renderParts(
        [toolPart('read')] as unknown as CherryMessagePart[],
        msg(),
        {},
        {
          ...defaultMessageRenderConfig,
          thoughtAutoCollapse: false
        }
      )
      expect(screen.getByRole('button', { name: /1 tool calls/ })).toHaveAttribute('aria-expanded', 'false')
    })

    it('expands a collapsed reasoning group when thinking auto-collapse is disabled while mounted', () => {
      const parts = [
        { type: 'reasoning', text: 'Deep thought', state: 'done' },
        { type: 'text', text: 'final answer' }
      ] as unknown as CherryMessagePart[]
      const message = msg()
      const { rerender } = render(
        renderPartsTree(parts, message, {}, { ...defaultMessageRenderConfig, thoughtAutoCollapse: true })
      )
      expect(screen.getByRole('button', { name: /Processed/ })).toHaveAttribute('aria-expanded', 'false')

      rerender(renderPartsTree(parts, message, {}, { ...defaultMessageRenderConfig, thoughtAutoCollapse: false }))
      expect(screen.getByRole('button', { name: /Processed/ })).toHaveAttribute('aria-expanded', 'true')
    })

    it('collapses an expanded reasoning group when thinking auto-collapse is enabled while mounted', () => {
      const parts = [
        { type: 'reasoning', text: 'Deep thought', state: 'done' },
        { type: 'text', text: 'final answer' }
      ] as unknown as CherryMessagePart[]
      const message = msg()
      const { rerender } = render(
        renderPartsTree(parts, message, {}, { ...defaultMessageRenderConfig, thoughtAutoCollapse: false })
      )
      expect(screen.getByRole('button', { name: /Processed/ })).toHaveAttribute('aria-expanded', 'true')

      rerender(renderPartsTree(parts, message, {}, { ...defaultMessageRenderConfig, thoughtAutoCollapse: true }))
      expect(screen.getByRole('button', { name: /Processed/ })).toHaveAttribute('aria-expanded', 'false')
    })

    it('expands oversized reasoning history when thinking auto-collapse is disabled', () => {
      renderParts(
        [
          { type: 'reasoning', text: 'x'.repeat(120_000), state: 'done' },
          { type: 'text', text: 'final answer' }
        ] as unknown as CherryMessagePart[],
        msg(),
        {},
        { ...defaultMessageRenderConfig, thoughtAutoCollapse: false }
      )
      expect(screen.getByRole('button', { name: /Processed/ })).toHaveAttribute('aria-expanded', 'true')
    })

    it('keeps running steps folded until clicked', () => {
      activateTurn()
      renderParts(
        [toolPart('read'), toolPart('edit', 'input-available')] as unknown as CherryMessagePart[],
        msg({ status: 'pending' })
      )

      expect(screen.getByTestId('mock-tool-group-header')).toBeInTheDocument()
      expect(screen.queryByTestId('mock-message-tools')).toBeNull()

      expandCollapsedChildToolGroups()
      expect(screen.getAllByTestId('mock-message-tools')).toHaveLength(2)
    })

    it('keeps mixed reasoning visible before any click when thinking auto-collapse is disabled', () => {
      renderParts(
        [
          { type: 'reasoning', text: 'Deep thought', state: 'done' },
          toolPart('read'),
          { type: 'text', text: 'done' }
        ] as unknown as CherryMessagePart[],
        msg(),
        {},
        { ...defaultMessageRenderConfig, thoughtAutoCollapse: false }
      )

      expect(screen.getByTestId('completed-process-trigger')).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Deep thought')
    })

    it('drops thinking between steps whose calls state an intent, and keeps it otherwise', () => {
      const withIntent = (id: string) => ({ ...toolPart(id), input: { path: `${id}.txt`, intent: `check ${id}` } })
      const reasoning = { type: 'reasoning', text: 'Weighing the next step', state: 'done' }

      const { unmount } = renderParts([
        reasoning,
        withIntent('read'),
        reasoning,
        withIntent('grep'),
        { type: 'text', text: 'done' }
      ] as unknown as CherryMessagePart[])
      expandCollapsedHistory()
      expect(screen.getAllByTestId('mock-message-tools')).toHaveLength(2)
      expect(screen.queryByTestId('mock-thinking-block')).toBeNull()
      unmount()

      renderParts([reasoning, toolPart('read'), { type: 'text', text: 'done' }] as unknown as CherryMessagePart[])
      expandCollapsedHistory()
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Weighing the next step')
    })

    it('leaves intent-hidden reasoning history alone when thinking auto-collapse toggles', () => {
      const withIntent = (id: string) => ({ ...toolPart(id), input: { path: `${id}.txt`, intent: `check ${id}` } })
      const reasoning = { type: 'reasoning', text: 'Weighing the next step', state: 'done' }
      const parts = [
        reasoning,
        withIntent('read'),
        reasoning,
        withIntent('grep'),
        { type: 'text', text: 'done' }
      ] as unknown as CherryMessagePart[]
      const message = msg()
      const config = (thoughtAutoCollapse: boolean) => ({ ...defaultMessageRenderConfig, thoughtAutoCollapse })

      const { rerender } = render(renderPartsTree(parts, message, {}, config(true)))
      // Reasoning is hidden behind intents, so the expanded group shows only tool steps.
      const historyTrigger = screen.getByTestId('completed-process-trigger')
      fireEvent.click(historyTrigger)
      expect(historyTrigger).toHaveAttribute('aria-expanded', 'true')
      expect(screen.queryByTestId('mock-thinking-block')).toBeNull()

      fireEvent.click(historyTrigger)
      expect(historyTrigger).toHaveAttribute('aria-expanded', 'false')

      rerender(renderPartsTree(parts, message, {}, config(false)))
      expect(screen.getByTestId('completed-process-trigger')).toHaveAttribute('aria-expanded', 'false')
    })

    it('starts a long completed history collapsed', () => {
      const parts = Array.from({ length: 81 }, (_, index) => toolPart(`read-${index}`))
      renderParts(parts as unknown as CherryMessagePart[])

      const historyTrigger = screen.getByTestId('completed-process-trigger')
      expect(historyTrigger).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryAllByTestId('mock-message-tools')).toHaveLength(0)

      fireEvent.click(historyTrigger)
      expect(historyTrigger).toHaveAttribute('aria-expanded', 'true')
      expandCollapsedChildToolGroups()
      expect(screen.queryAllByTestId('mock-message-tools').length).toBeGreaterThan(0)
    })

    it('reveals completed thinking behind the process summary for a reasoning-and-answer message', () => {
      renderParts([
        { type: 'reasoning', text: 'Deep thought', state: 'done' },
        { type: 'text', text: 'final answer' }
      ] as unknown as CherryMessagePart[])

      expect(screen.getByText('final answer')).toBeInTheDocument()
      const historyTrigger = screen.getByTestId('completed-process-trigger')
      expect(historyTrigger).not.toHaveTextContent('Deep thought')
      expect(screen.queryByTestId('mock-thinking-block')).toBeNull()

      fireEvent.click(historyTrigger)
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Deep thought')
      expect(screen.getByTestId('mock-thinking-block')).toHaveAttribute('data-streaming', 'false')
    })

    it('shows a recovered result as processed while preserving the failed tool detail', () => {
      renderParts(
        [
          toolPart('failed', 'output-error'),
          toolPart('cleanup'),
          { type: 'text', text: 'Recovered answer' }
        ] as unknown as CherryMessagePart[],
        msg({ updatedAt: '2026-01-01T00:00:01Z' })
      )

      const historyTrigger = screen.getByRole('button', { name: '2 tool calls 1 second' })
      fireEvent.click(historyTrigger)
      expandCollapsedChildToolGroups()

      const failedTool = screen
        .getAllByTestId('mock-message-tools')
        .find((node) => node.getAttribute('data-tool-name') === 'failed')
      expect(failedTool).toHaveAttribute('data-status', 'error')
    })

    it('shows a failed MCP tool in the collapsed summary and expanded tool row', () => {
      renderParts([
        {
          type: 'dynamic-tool',
          toolCallId: 'read-notes',
          toolName: 'mcp__notes__read',
          state: 'output-error',
          input: { filePath: 'notes.md' },
          errorText: 'File not found',
          callProviderMetadata: {
            cherry: { tool: { type: 'mcp', name: 'read', serverId: 'notes', serverName: 'notes' } }
          }
        }
      ])

      fireEvent.click(screen.getByRole('button', { name: 'Error' }))
      expandCollapsedChildToolGroups()
      expect(screen.getByTestId('mock-message-tools')).toHaveAttribute('data-status', 'error')
    })

    it('keeps terminal reasoning alongside the process error', () => {
      renderParts([
        { type: 'text', text: 'partial answer' },
        { type: 'reasoning', text: 'Investigating', state: 'done' },
        { type: 'data-error', data: { name: 'Err', message: 'failed after reasoning' } }
      ] as unknown as CherryMessagePart[])

      const historyTrigger = screen.getByRole('button', { name: 'Error' })
      expect(historyTrigger).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByTestId('mock-error-block')).toBeNull()
      fireEvent.click(historyTrigger)
      expectNodeBefore(screen.getByText('partial answer'), screen.getByTestId('mock-thinking-block'))
      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Investigating')
      expect(screen.getByTestId('mock-error-block')).toHaveAttribute('data-error-message', 'failed after reasoning')
    })

    it('keeps prose between tools inside their expandable history when intermediate text is off', () => {
      renderParts([
        toolPart('read'),
        { type: 'text', text: 'stable final answer' },
        toolPart('cleanup')
      ] as unknown as CherryMessagePart[])

      expect(screen.queryByText('stable final answer')).toBeNull()
      fireEvent.click(screen.getByTestId('completed-process-trigger'))
      expandCollapsedChildToolGroups()
      const [read, cleanup] = screen.getAllByTestId('mock-message-tools')
      expectNodeBefore(read, screen.getByText('stable final answer'))
      expectNodeBefore(screen.getByText('stable final answer'), cleanup)
    })

    it('keeps non-process value parts visible beside collapsed tools', () => {
      renderParts([
        { type: 'file', url: 'file:///process.pdf', mediaType: 'application/pdf', filename: 'process.pdf' },
        toolPart('read'),
        { type: 'text', text: 'final answer' }
      ] as unknown as CherryMessagePart[])

      expect(screen.queryByTestId('mock-attachments')).toBeNull()
      expect(screen.getByText('final answer')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('completed-process-trigger'))
      expect(screen.getByTestId('mock-attachments')).toHaveAttribute('data-file-name', 'process.pdf')
    })

    it('keeps adjacent reasoning blocks inside the completed tool group', () => {
      renderParts([
        toolPart('read'),
        ...Array.from({ length: 4 }, (_, index) => ({
          type: 'reasoning',
          text: `thought ${index + 1}`,
          state: 'done'
        })),
        { type: 'text', text: 'final answer' }
      ] as unknown as CherryMessagePart[])

      fireEvent.click(screen.getByTestId('completed-process-trigger'))
      expandCollapsedChildToolGroups()

      expect(screen.getAllByTestId('mock-thinking-block')).toHaveLength(4)
      expect(screen.getByText('thought 4')).toBeInTheDocument()
      expect(screen.getByText('final answer')).toBeInTheDocument()
    })

    it('seals unfinished reasoning and tools when a terminal snapshot lacks end chunks', () => {
      renderParts([
        { type: 'reasoning', text: 'Interrupted thought', state: 'streaming' },
        toolPart('unfinished', 'input-streaming'),
        { type: 'text', text: 'partial answer' }
      ] as unknown as CherryMessagePart[])

      fireEvent.click(screen.getByTestId('completed-process-trigger'))
      expandCollapsedChildToolGroups()

      expect(screen.getByTestId('mock-thinking-block')).toHaveTextContent('Interrupted thought')
      expect(screen.getByTestId('mock-thinking-block')).toHaveAttribute('data-streaming', 'false')
      expect(screen.getByTestId('mock-message-tools')).toHaveAttribute('data-status', 'cancelled')
    })

    it('does not lose special value parts around completed process history', async () => {
      renderParts([
        toolPart('read'),
        { type: 'data-code', data: { content: 'answer()', language: 'ts' } },
        { type: 'data-compact', data: { content: 'summary', compactedContent: 'compacted source' } },
        { type: 'data-translation', data: { content: 'translated answer' } },
        { type: 'data-compaction-anchor', data: { trigger: 'auto', completedAt: '2026-01-01' } },
        { type: 'data-error', data: { name: 'Err', message: 'visible error' } },
        { type: 'file', url: 'https://img.test/result.png', mediaType: 'image/png' },
        { type: 'file', url: 'file:///result.pdf', mediaType: 'application/pdf', filename: 'result.pdf' },
        { type: 'data-video', data: { filePath: '/tmp/result.mp4' } },
        toolPart('cleanup')
      ] as unknown as CherryMessagePart[])

      expect(screen.getByTestId('mock-markdown').textContent).toContain('answer()')
      expect(screen.getByTestId('mock-compact-block')).toHaveTextContent('summary|compacted source')
      expect(screen.getByTestId('mock-translation-block')).toHaveTextContent('translated answer')
      expect(screen.getByRole('separator')).toBeInTheDocument()
      expect(screen.getByTestId('mock-error-block')).toHaveAttribute('data-error-message', 'visible error')
      expect(screen.getByTestId('mock-image-block')).toBeInTheDocument()
      expect(screen.getByTestId('mock-attachments')).toHaveAttribute('data-file-name', 'result.pdf')
      expect(await screen.findByTestId('mock-message-video')).toHaveAttribute('data-file-path', '/tmp/result.mp4')
      expect(screen.getAllByTestId('completed-process-trigger')).toHaveLength(2)
    })

    it('removes this message translation through the inline delete when the action is available', () => {
      const removeMessageTranslation = vi.fn()
      renderParts(
        [{ type: 'data-translation', data: { content: 'translated answer' } }] as unknown as CherryMessagePart[],
        msg({ id: 'msg-translated' }),
        { removeMessageTranslation }
      )

      const block = screen.getByTestId('mock-translation-block')
      expect(block).toHaveAttribute('data-has-delete', 'true')
      fireEvent.click(block)
      expect(removeMessageTranslation).toHaveBeenCalledWith('msg-translated')
    })
  })
})
