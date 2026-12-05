import type { NormalToolResponse } from '@renderer/types/mcpTool'
import { KB_SEARCH_TOOL_NAME, PROVIDER_WEB_SEARCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from '@shared/ai/builtinTools'

import { getAutomationReplKind } from './automation/automationRepl'
import { MessageAutomationRepl } from './automation/MessageAutomationRepl'
import { MessageKnowledgeSearchToolTitle } from './knowledge/MessageKnowledgeSearch'
import MessageMetaTool, { isMetaToolName } from './meta/MessageMetaTool'
import { isGenerateImageToolName } from './painting/generateImageTool'
import { MessageGenerateImageToolTitle } from './painting/MessageGenerateImage'
import { MessageWebSearchToolTitle } from './webSearch/MessageWebSearch'

const builtinToolsPrefix = 'builtin_'

export function chooseTool(toolResponse: NormalToolResponse): React.ReactNode | null {
  const toolName = toolResponse.tool.name
  if (getAutomationReplKind(toolResponse.tool)) return <MessageAutomationRepl toolResponse={toolResponse} />
  if (isMetaToolName(toolName)) {
    return <MessageMetaTool toolResponse={toolResponse} />
  }

  if (toolName === KB_SEARCH_TOOL_NAME) {
    return <MessageKnowledgeSearchToolTitle toolResponse={toolResponse} />
  }
  if (toolName === WEB_SEARCH_TOOL_NAME || toolName === PROVIDER_WEB_SEARCH_TOOL_NAME) {
    return <MessageWebSearchToolTitle toolResponse={toolResponse} />
  }
  if (isGenerateImageToolName(toolName)) {
    return <MessageGenerateImageToolTitle toolResponse={toolResponse} />
  }

  // Historical `builtin_*` prefix kept for messages already stored in DB.
  if (toolName.startsWith(builtinToolsPrefix)) {
    const suffix = toolName.slice(builtinToolsPrefix.length)
    switch (suffix) {
      case 'web_search':
      case 'web_search_preview':
        return <MessageWebSearchToolTitle toolResponse={toolResponse} />
      case 'knowledge_search':
        return <MessageKnowledgeSearchToolTitle toolResponse={toolResponse} />
      default:
        return null
    }
  }

  return null
}
