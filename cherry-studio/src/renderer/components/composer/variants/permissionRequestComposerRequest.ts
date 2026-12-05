import { isToolUIPart } from 'ai'

import {
  APPROVAL_REQUESTED,
  buildToolResponseFromPart,
  type ToolResponseLike
} from '@renderer/components/chat/messages/tools/toolResponse'
import type { MessageToolApprovalMatch } from '@renderer/components/chat/messages/types'
import { messagePartEntries, type MessagePartRows } from '@renderer/utils/message/messagePartRows'
import type { CherryMessagePart } from '@shared/data/types/message'

export type PermissionRequestComposerRequest = {
  messageId: string
  toolCallId: string
  approvalId: string
  title: string
  toolResponse: ToolResponseLike
  match: MessageToolApprovalMatch
}

type PermissionToolPart = CherryMessagePart & {
  toolCallId: string
  state?: string
  input?: unknown
  approval?: { id?: string; approved?: boolean }
}

/** States in which a call is already decided or finished, so it must never prompt again. */
const RESOLVED_TOOL_STATES: ReadonlySet<string> = new Set([
  'approval-responded',
  'output-available',
  'output-error',
  'output-denied'
])

function getToolDisplayName(toolResponse: ToolResponseLike): string {
  return toolResponse.tool.name
}

function getStringField(value: unknown, fields: string[]): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined

  const record = value as Record<string, unknown>
  for (const field of fields) {
    const candidate = record[field]
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }

  return undefined
}

function getPermissionTitle(part: PermissionToolPart, fallback: string): string {
  return getStringField(part.input, ['question', 'message', 'prompt', 'title', 'description', 'path']) ?? fallback
}

export function isPendingApprovalPart(part: CherryMessagePart): boolean {
  if (!isToolUIPart(part) || !part.approval?.id) return false
  // Some provider-executed tools carry an unresolved id before reporting approval-requested.
  return (
    part.state === APPROVAL_REQUESTED || (!RESOLVED_TOOL_STATES.has(part.state) && part.approval.approved === undefined)
  )
}

/** Return the FIFO head from the newest reply that has pending tool permissions. */
export function findNextPendingPermissionRequest(
  partsByMessageId: MessagePartRows
): PermissionRequestComposerRequest | null {
  const messages = [...messagePartEntries(partsByMessageId)]
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const [messageId, parts] = messages[messageIndex]

    for (const part of parts) {
      if (!isPendingApprovalPart(part)) continue

      const toolPart = part as PermissionToolPart
      const approvalId = toolPart.approval?.id
      if (!approvalId) continue
      const toolResponse = buildToolResponseFromPart(part)
      if (!toolResponse) continue

      return {
        messageId,
        toolCallId: toolPart.toolCallId,
        approvalId,
        title: getPermissionTitle(toolPart, getToolDisplayName(toolResponse)),
        toolResponse,
        match: {
          part,
          state: toolPart.state ?? '',
          toolCallId: toolPart.toolCallId,
          messageId,
          approvalId,
          input: toolPart.input
        }
      }
    }
  }

  return null
}
