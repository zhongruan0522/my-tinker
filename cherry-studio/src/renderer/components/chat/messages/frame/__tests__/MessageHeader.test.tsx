import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Ui from '@cherrystudio/ui'
import type * as Naming from '@renderer/utils/naming'

import type { MessageListMeta } from '../../types'
import MessageHeader from '../MessageHeader'

const providerState = vi.hoisted(() => ({
  actions: {} as {
    selectMessage?: (messageId: string, selected: boolean) => void
    toggleAuthorProfile?: () => void
  },
  selection: undefined as { isMultiSelectMode: boolean; selectedMessageIds: string[] } | undefined,
  meta: {} as Partial<MessageListMeta>
}))

vi.mock('@cherrystudio/ui', async (original) => {
  const actual = await original<typeof Ui>()
  return {
    Avatar: actual.Avatar,
    AvatarFallback: actual.AvatarFallback,
    AvatarImage: actual.AvatarImage,
    EmojiIcon: actual.EmojiIcon,
    Badge: ({ asChild, children }: { asChild?: boolean; children?: ReactNode }) =>
      asChild ? <>{children}</> : <span>{children}</span>,
    Checkbox: ({
      className,
      ...props
    }: {
      className?: string
      checked?: boolean
      onCheckedChange?: (checked: boolean) => void
      [key: string]: unknown
    }) => {
      const domProps = { ...props }
      delete domProps.checked
      delete domProps.onCheckedChange

      return <div className={className} role="checkbox" {...domProps} />
    },
    EmojiAvatar: ({ children, className }: { children?: ReactNode; className?: string }) => (
      <div className={className}>{children}</div>
    ),
    Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>
  }
})

vi.mock('@renderer/utils/model', () => ({
  getModelLogoRef: () => undefined
}))

vi.mock('@renderer/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' })
}))

vi.mock('@renderer/utils/naming', async (original) => ({
  firstLetter: (value: string) => value.slice(0, 1),
  isEmoji: (await original<typeof Naming>()).isEmoji,
  removeLeadingEmoji: (value: string) => value
}))

vi.mock('../../MessageListProvider', () => ({
  useMessageListActions: () => providerState.actions,
  useOptionalMessageListActions: () => providerState.actions,
  useMessageListMeta: () => ({
    assistantProfile: undefined,
    userProfile: undefined,
    ...providerState.meta
  }),
  useMessageListSelection: () => providerState.selection,
  useMessageRenderConfig: () => ({
    userName: 'User',
    messageStyle: 'plain'
  })
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key
  })
}))

const createMessage = (role: 'assistant' | 'user' | 'system' = 'assistant', extra: Record<string, unknown> = {}) =>
  ({
    id: 'message-1',
    role,
    createdAt: new Date('2026-06-06T00:00:00.000Z').toISOString(),
    updatedAt: new Date('2026-06-06T00:00:00.000Z').toISOString(),
    ...extra
  }) as Parameters<typeof MessageHeader>[0]['message']

describe('MessageHeader', () => {
  beforeEach(() => {
    providerState.actions = {}
    providerState.selection = undefined
    providerState.meta = {}
  })

  it('attributes historical system records to the system instead of the user', () => {
    render(<MessageHeader message={createMessage('system')} />)
    expect(screen.getByText('chat.message.system')).toBeInTheDocument()
    expect(screen.queryByText('User')).not.toBeInTheDocument()
  })

  it('keeps the body DOM and focus when the author slot becomes visible', () => {
    const message = createMessage('assistant', { messageSnapshot: { id: 'assistant-1', name: 'Reply author' } })
    const body = <button type="button">Tool approval</button>
    const view = render(<MessageHeader message={message} showHeader={false} contentSlot={body} />)
    const tool = screen.getByRole('button', { name: 'Tool approval' })
    tool.focus()
    expect(screen.queryByText('Reply author')).not.toBeInTheDocument()
    view.rerender(<MessageHeader message={message} showHeader contentSlot={body} />)
    expect(screen.getByText('Reply author')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Tool approval' })).toBe(tool)
    expect(tool).toHaveFocus()
  })

  it('keeps the snapshot image and falls back to its emoji when the image fails to load', async () => {
    class LoadedImage {
      complete = true
      naturalWidth = 1
      src = ''
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal('Image', LoadedImage)
    providerState.meta = {
      assistantProfile: { name: 'Live', avatar: 'file:///live.webp' },
      assistantAvatarSources: new Map([['file:frozen', 'file:///frozen.webp']])
    }
    try {
      const message = createMessage('assistant', {
        messageSnapshot: { id: 'a1', name: 'Frozen', emoji: '🎓', avatarFileId: 'file:frozen' }
      })
      render(<MessageHeader message={message} />)
      expect(await screen.findByRole('img')).toHaveAttribute('src', 'file:///frozen.webp')
      fireEvent.error(screen.getByRole('img'))
      expect(screen.getAllByText('🎓')[0]).toBeVisible()
      expect(screen.queryByRole('img')).not.toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('falls back to the frozen emoji when its file is missing', () => {
    providerState.meta = { assistantProfile: { name: 'Live', avatar: 'file:///live.webp' } }
    render(
      <MessageHeader
        message={createMessage('assistant', {
          messageSnapshot: { id: 'a1', name: 'Frozen', emoji: '🎓', avatarFileId: 'file:missing' }
        })}
      />
    )
    expect(screen.getAllByText('🎓')[0]).toBeVisible()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('uses the live avatar when the message has no snapshot', async () => {
    class LoadedImage {
      complete = true
      naturalWidth = 1
      src = ''
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal('Image', LoadedImage)
    providerState.meta = { assistantProfile: { name: 'Live', avatar: 'file:///live.webp' } }
    try {
      render(<MessageHeader message={createMessage()} />)
      expect(await screen.findByRole('img')).toHaveAttribute('src', 'file:///live.webp')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('turns the assistant avatar into the profile toggle only when the conversation offers a profile', () => {
    providerState.meta = { assistantProfile: { name: 'Writer', avatar: '✍️' } }
    const { rerender } = render(<MessageHeader message={createMessage()} />)
    expect(screen.queryByRole('button', { name: 'chat.profile_pane.open' })).toBeNull()

    let opened = 0
    providerState.actions = { toggleAuthorProfile: () => opened++ }
    rerender(<MessageHeader message={createMessage('assistant', { id: 'message-2' })} />)
    fireEvent.click(screen.getByRole('button', { name: 'chat.profile_pane.open' }))
    expect(opened).toBe(1)

    // A user message never opens the Assistant's profile from its own avatar.
    rerender(<MessageHeader message={createMessage('user', { id: 'message-3' })} />)
    expect(screen.queryByRole('button', { name: 'chat.profile_pane.open' })).toBeNull()
  })
})
