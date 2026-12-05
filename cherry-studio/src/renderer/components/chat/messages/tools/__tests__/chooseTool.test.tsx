import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { CherryMessagePart } from '@shared/data/types/message'

import MessageTools from '../MessageTools'
import { buildToolResponseFromPart } from '../toolResponse'

// The generic card reads approval state and typography from hooks that need list-level data.
vi.mock('../hooks/useToolApproval', () => ({
  useToolApproval: () => ({
    isWaiting: false,
    isExecuting: false,
    isSubmitting: false,
    confirm: vi.fn(),
    cancel: vi.fn()
  })
}))

vi.mock('@renderer/components/chat/messages/MessageListProvider', () => ({
  useOptionalMessageListActions: () => ({}),
  useOptionalMessageListTopicId: () => undefined,
  useOptionalMessageListUi: () => ({}),
  useMessageRenderConfig: () => ({ messageFont: 'sans-serif', fontSize: 14 })
}))

vi.mock('@renderer/hooks/useCodeStyle', () => ({
  useCodeStyle: () => ({ highlightCode: async (code: string) => `<pre>${code}</pre>` })
}))

describe('tool response classification', () => {
  it('classifies an AI SDK dynamic image tool as builtin', () => {
    const part = {
      type: 'dynamic-tool',
      toolCallId: 'image-call',
      toolName: 'generate_image',
      state: 'output-available',
      input: { prompt: 'a cat' },
      output: [{ id: 'file-1', name: 'cat.png' }]
    } as unknown as CherryMessagePart

    const response = buildToolResponseFromPart(part)
    expect(response?.tool.type).toBe('builtin')
  })
})

// Provider history must not vanish just because its tool name is absent from the current runtime registry.
it('renders completed provider calls through the standard input/output tool card', async () => {
  const response = buildToolResponseFromPart({
    type: 'dynamic-tool',
    toolName: 'deepseek_search',
    toolCallId: 'provider-search',
    state: 'output-available',
    input: { queries: ['Original question'] },
    output: { status: 'FINISHED', results: [], snippet: 'Original evidence' },
    callProviderMetadata: { cherry: { tool: { type: 'provider' } } }
  })
  if (!response || response.tool.type !== 'provider') throw new Error('Expected provider tool')
  const { container } = render(<MessageTools toolResponse={response} />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /deepseek_search/ }))
  expect(await screen.findByText(/Original question/)).toBeVisible()
  await waitFor(() => {
    expect(container.textContent).toContain('"status": "FINISHED"')
    expect(container.textContent).toContain('"results": []')
    expect(container.textContent).toContain('"snippet": "Original evidence"')
  })
})
