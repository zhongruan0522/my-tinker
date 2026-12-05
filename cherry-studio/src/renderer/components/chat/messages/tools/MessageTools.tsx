import type { McpToolResponse, NormalToolResponse } from '@renderer/types/mcpTool'
import type { McpTool } from '@renderer/types/tool'

import { getAutomationReplKind } from './automation/automationRepl'
import MessageMcpTool from './mcp/MessageMcpTool'
import MessageTool, { canRenderMessageToolResponse } from './MessageTool'

interface Props {
  toolResponse: McpToolResponse | NormalToolResponse
}

/**
 * In-process cherry and automation tools are MCP-typed but have dedicated cards (web search,
 * knowledge, automation script) — those route through `chooseTool`. Every other tool keeps the
 * generic card.
 */
const DEDICATED_TOOL_SERVERS = new Set(['cherry-tools'])

function rendersDedicatedCard(toolResponse: McpToolResponse | NormalToolResponse): boolean {
  if (getAutomationReplKind(toolResponse.tool)) return true
  if (toolResponse.tool.type !== 'mcp') return canRenderMessageToolResponse(toolResponse as NormalToolResponse)
  return (
    DEDICATED_TOOL_SERVERS.has((toolResponse.tool as McpTool).serverId) &&
    canRenderMessageToolResponse(toolResponse as NormalToolResponse)
  )
}

export default function MessageTools({ toolResponse }: Props) {
  if (rendersDedicatedCard(toolResponse)) {
    return <MessageTool toolResponse={toolResponse as NormalToolResponse} />
  }
  return <MessageMcpTool toolResponse={toolResponse} />
}
