import { useMemo } from 'react'

import type { MessageStreamingLayers, MessageToolApprovalInput } from '@renderer/components/chat/messages/types'
import { type MessagePartRows, messagePartEntries, messagePartsAt } from '@renderer/utils/message/messagePartRows'
import type { CherryMessagePart } from '@shared/data/types/message'

import type { ComposerOverride } from './ComposerContext'
import { createPermissionRequestComposerOverride } from './variants/PermissionRequestComposer'
import { findNextPendingPermissionRequest, isPendingApprovalPart } from './variants/permissionRequestComposerRequest'

type ToolApprovalComposerOverridesOptions = {
  partsByMessageId: MessagePartRows
  streamingLayers?: MessageStreamingLayers
  onRespond: (input: MessageToolApprovalInput) => void | Promise<void>
}

export function useToolApprovalComposerOverrides({
  partsByMessageId,
  streamingLayers,
  onRespond
}: ToolApprovalComposerOverridesOptions): readonly ComposerOverride[] {
  const history = streamingLayers?.historyPartsByMessageId
  const historyWithApprovals = useMemo(() => {
    const candidates: [string, CherryMessagePart[]][] = []
    if (history) {
      for (const [id, parts] of messagePartEntries(history)) {
        if (parts.some(isPendingApprovalPart)) {
          candidates.push([id, parts])
        }
      }
    }
    return candidates
  }, [history])
  const liveIds = streamingLayers?.liveMessageIds
  const settledHistoryParts = useMemo(() => {
    if (!liveIds) return null
    const live = new Set(liveIds)
    return Object.fromEntries(historyWithApprovals.filter(([id]) => !live.has(id)))
  }, [historyWithApprovals, liveIds])
  const currentParts = useMemo<MessagePartRows>(() => {
    if (!streamingLayers) return partsByMessageId

    const liveParts: Record<string, CherryMessagePart[]> = {}
    for (const messageId of streamingLayers.liveMessageIds) {
      const parts = messagePartsAt(partsByMessageId, messageId)
      if (parts) liveParts[messageId] = parts
    }
    return liveParts
  }, [streamingLayers, partsByMessageId])
  const historyPermissionRequest = useMemo(
    () => (settledHistoryParts ? findNextPendingPermissionRequest(settledHistoryParts) : null),
    [settledHistoryParts]
  )
  const currentPermissionRequest = useMemo(() => findNextPendingPermissionRequest(currentParts), [currentParts])
  const permissionRequest = currentPermissionRequest ?? historyPermissionRequest

  return useMemo(
    () =>
      permissionRequest ? [createPermissionRequestComposerOverride({ request: permissionRequest, onRespond })] : [],
    [onRespond, permissionRequest]
  )
}
