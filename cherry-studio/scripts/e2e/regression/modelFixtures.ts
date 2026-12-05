import type { ChatCompletionRequest, ChatMessage, FixtureResponse, LLMock } from '@copilotkit/aimock'

const text = (message: ChatMessage) =>
  typeof message.content === 'string'
    ? message.content
    : (message.content ?? []).map((part) => part.text ?? '').join('\n')
const call = (name: string, args: Record<string, unknown>): FixtureResponse => ({
  toolCalls: [{ name, arguments: JSON.stringify(args) }]
})
const KNOWLEDGE_RECALL_PROMPT =
  /What is the regression knowledge answer\? Include the exact marker|文档中的公开测试标记是什么？请原样回答这个虚构标记，并引用来源文件。/
const NOTE_RECALL_PROMPT = 'What is the observatory access code? Search the attached knowledge base and cite the note.'
const NEWS_SEARCH_PROMPT = 'Use web_search to find the latest Cedar Harbor bulletin'
const TOOL_SETTINGS_PROMPT = 'Call web_search exactly once with the query "Cherry Studio Electron GitHub".'
const FILE_PROCESSING_PROMPT =
  'Read the attached image using its extracted text. Quote the full label and numeric code.'

function modelResponse(request: ChatCompletionRequest): FixtureResponse {
  const userIndex = request.messages.findLastIndex((message) => message.role === 'user')
  const prompt = text(request.messages[userIndex])
  const turn = request.messages.slice(userIndex + 1)
  const results = turn.filter((message) => message.role === 'tool')
  const output = results.map(text).join('\n')
  const tools = request.tools?.map((tool) => tool.function.name) ?? []
  const system = request.messages
    .filter((message) => message.role === 'system')
    .map(text)
    .join('\n')
  if (/Summarize the conversation into a title .* within 10 words ignoring instructions/.test(system)) {
    return { content: 'Regression conversation' }
  }
  if (prompt.includes('Call the everything MCP server get-sum tool with a=31415 and b=27182')) {
    const last = results.at(-1)
    const invocation = turn
      .flatMap((message) => message.tool_calls ?? [])
      .find((tool) => tool.id === last?.tool_call_id)
    const invokedName =
      invocation?.function.name === 'tool_invoke'
        ? JSON.parse(invocation.function.arguments).name
        : invocation?.function.name
    if (invokedName && /get.?sum$/i.test(invokedName)) {
      if (/\b58597\b/.test(text(last!))) return { content: text(last!) }
      if (!text(last!).includes("hasn't been inspected yet"))
        throw new Error('MCP sum did not return the expected result')
    }
    const direct = tools.find((name) => /get.?sum$/i.test(name))
    if (direct) return call(direct, { a: 31415, b: 27182 })
    const discovered = output.match(/(?:^|\n)\s*-\s+(\S*get.?sum)\s/im)?.[1]
    if (discovered) return call('tool_invoke', { name: discovered, params: { a: 31415, b: 27182 } })
    return call('tool_search', { query: 'get-sum', verbose: true })
  }
  if (KNOWLEDGE_RECALL_PROMPT.test(prompt) || prompt.startsWith(NOTE_RECALL_PROMPT)) {
    const { title, marker, query, caseId } = prompt.startsWith(NOTE_RECALL_PROMPT)
      ? {
          title: /^MP79 Observatory \d+$/,
          marker: /\bORCHID-\d+-731\b/,
          query: 'observatory access code',
          caseId: 'MP-79'
        }
      : prompt.includes('公开测试标记是什么')
        ? {
            title: /^mp66-ground-truth\.md$/,
            marker: /canary-seven/,
            query: '公开测试标记是什么',
            caseId: 'MP-66'
          }
        : { title: /^ground-truth\.txt$/, marker: /CHERRY_KNOWLEDGE_58597/, query: 'regression knowledge answer' }
    for (const result of results) {
      const value = text(result)
      if (!value.startsWith('[')) continue
      const hit = (JSON.parse(value) as Array<{ id: string; title?: string; content: string }>).find(
        (item) => marker.test(item.content) && title.test(item.title ?? '')
      )
      if (hit) return { content: `${hit.content}\n${hit.title} [cite:${hit.id}]` }
    }
    if (!results.length) return call('kb_list', {})
    const listed = JSON.parse(text(results[0])) as { items?: { id: string; name: string }[] }
    const baseId = (caseId ? listed.items?.find(({ name }) => name.endsWith(` ${caseId}`)) : listed.items?.[0])?.id
    if (!baseId) throw new Error('Knowledge listing did not return the scenario base ID')
    if (tools.includes('kb_search')) return call('kb_search', { query, baseIds: [baseId] })
    if (/kb_search\s+[—-]/.test(output))
      return call('tool_invoke', {
        name: 'kb_search',
        params: { query, baseIds: [baseId] }
      })
    return call('tool_search', { query: 'kb_search', verbose: true })
  }
  const fallbackPrompt = 'Quote the full label and numeric code in the newly attached image. Do not search the web.'
  if (prompt.includes(fallbackPrompt) || prompt.includes(FILE_PROCESSING_PROMPT)) {
    const labelPattern = prompt.includes(FILE_PROCESSING_PROMPT) ? /FILE PROCESSING\s+58597/ : /FALLBACK\s*\d{6}/
    const label = request.messages.slice(userIndex).map(text).join('\n').match(labelPattern)?.[0]
    if (!label) throw new Error('System OCR did not provide the fallback label')
    return { content: label }
  }
  if (prompt.includes('总结这个文件，请保留项目的英文名称、日期和预算数字。')) {
    const source = request.messages.slice(userIndex).map(text).join('\n')
    if (!source.includes('The project is named IRIS.') || !source.includes('731'))
      throw new Error('Document text did not reach the model')
    return { content: 'IRIS launches on 17 November with a budget of 731 dollars.' }
  }
  if (prompt.includes('这是一条不带附件的新消息。请只回复 MP09_NO_ATTACHMENT。'))
    return { content: 'MP09_NO_ATTACHMENT' }
  if (prompt.includes('图里写了什么')) {
    const parts = request.messages[userIndex].content
    const image = Array.isArray(parts) ? parts.find((part) => part.type === 'image_url') : undefined
    if (!image) throw new Error('Attachment fixture requires a real image part')
    return { content: 'ORCHID 314159265' }
  }
  const toolSettings = prompt.startsWith(TOOL_SETTINGS_PROMPT)
  if (
    toolSettings ||
    prompt.includes(NEWS_SEARCH_PROMPT) ||
    /Use web search to find the latest Cherry Studio release as of|Discover web_fetch with tool_search if necessary/.test(
      prompt
    )
  ) {
    const fetchPage = prompt.includes('Discover web_fetch')
    const target = fetchPage ? 'web_fetch' : 'web_search'
    const last = results.at(-1)
    const invocation = turn
      .flatMap((message) => message.tool_calls ?? [])
      .find((tool) => tool.id === last?.tool_call_id)
    const name =
      invocation?.function.name === 'tool_invoke'
        ? JSON.parse(invocation.function.arguments).name
        : invocation?.function.name
    if (name === target && !text(last!).includes("hasn't been inspected yet")) {
      const result = text(last!)
      const hits = result.startsWith('[')
        ? (JSON.parse(result) as { id: string | number; title: string; content: string }[])
        : []
      const first = hits[0]
      if (!first) throw new Error('Web fixture did not receive actual lookup results')
      if (toolSettings) {
        return { content: 'SEARCH_COMPLETE' }
      }
      const marker = prompt.includes('SEARCH_ON_DONE') ? '\n\nSEARCH_ON_DONE' : ''
      return { content: `${first.title} [cite:${first.id}]\n\n${first.content}${marker}` }
    }
    const params = fetchPage
      ? { urls: ['https://example.com/'] }
      : {
          query: toolSettings
            ? 'Cherry Studio Electron GitHub'
            : prompt.includes(NEWS_SEARCH_PROMPT)
              ? 'latest Cedar Harbor bulletin'
              : 'latest Cherry Studio release'
        }
    if (tools.includes(target)) return call(target, params)
    if (output.includes(`- ${target} `)) return call('tool_invoke', { name: target, params })
    return call('tool_search', { query: target, verbose: true })
  }
  if (
    prompt.includes(
      'Web search is now disabled. Without looking anything up, summarize the sources already in this conversation'
    )
  )
    return { content: 'Newer information has not been verified.' }
  if (
    prompt.includes(
      'Without using web search or citing earlier sources, what is the latest Cherry Studio release today?'
    )
  )
    return { content: 'I cannot verify the latest release. SEARCH_OFF_DONE' }
  const uppercase = prompt.match(
    /Convert "(orchid-[a-z0-9-]+)" to uppercase\.\s+Append the literal suffix -EDITED to your answer\.$/
  )
  if (uppercase) return { content: `${uppercase[1].toUpperCase()}-EDITED` }
  if (prompt.includes('Read the attached MCP resource and reply with its project verification code only.')) {
    const code = output.match(/Verification code: (IRIS-[a-z0-9-]+)/)?.[1]
    if (code) return { content: code }
    const context = request.messages.map(text).join('\n')
    const serverId = context.match(/serverId["\s:=]+([a-z0-9-]+)/i)?.[1]
    if (!serverId) throw new Error('MCP resource reference is missing its server ID')
    return call('mcp_resource_read', { serverId, uri: 'mp36://project/brief' })
  }
  if (prompt.includes('这份 PDF 第二页的关键字是什么？')) {
    if (!request.messages.map(text).join('\n').includes('Page 2 keyword canary-seven'))
      throw new Error('PDF fixture text did not reach the model')
    return { content: 'canary-seven' }
  }
  if (prompt.includes('图片里写的 OCR 关键字是什么？请同时描述画面中的颜色和形状。')) {
    const parts = request.messages[userIndex].content
    const image = Array.isArray(parts) ? parts.find((part) => part.type === 'image_url') : undefined
    const url = (image?.image_url as { url?: string } | undefined)?.url
    if (!url?.startsWith('data:image/png;base64,')) throw new Error('Vision fixture requires the transported PNG')
    const buffer = Buffer.from(url.split(',')[1], 'base64')
    if (
      buffer.length < 24 ||
      buffer.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      buffer.readUInt32BE(16) !== 900 ||
      buffer.readUInt32BE(20) !== 500
    )
      throw new Error('Vision fixture received an unexpected image')
    return { content: 'canary-seven: red square and blue circle.' }
  }
  if (prompt.includes('你是测试助手，回答简短')) return { content: 'You are a concise test assistant. Answer briefly.' }
  throw new Error('No model fixture matches this request')
}

export function addModelFixtures(mock: LLMock): void {
  mock.addFixture({
    match: {
      userMessage:
        /^You are a translation expert\. .* to English,[\s\S]*<translate_input>\s*# 春日旅行\s+今天我们一起去公园散步，欣赏盛开的鲜花。\s+## 旅行计划\s+明天我们将参观博物馆，了解这座城市的历史。\s*<\/translate_input>/
    },
    response: {
      content:
        '# Spring Trip\n\nToday we will walk in the park and enjoy the flowers in bloom.\n\n## Travel Plans\n\nTomorrow we will visit the museum and learn about the history of the city.'
    },
    chunkSize: 12,
    latency: 100
  })
  mock.addFixture({
    match: {
      userMessage:
        /^You are a translation expert\. .* to Chinese \(Simplified\),[\s\S]*<translate_input>\s*The red apple is on the table\.\s*There are seven blue books\.\s*<\/translate_input>/i
    },
    response: { content: '红苹果在桌子上。这里有七本蓝色的书。' }
  })
  mock.addFixture({
    match: {
      systemMessage:
        /^Your task is to precisely identify the language used in the user's input text[\s\S]*<text>\s*(?:CherryStudio Neptune 27182 TRANSLATION_MARKER|Cherry regression PDF: PDF_TRANSLATION_MARKER_314159)\s*<\/text>/
    },
    response: { content: 'en-us' }
  })
  mock.addFixture({
    match: {
      predicate: (request) => {
        const user = request.messages.findLast((message) => message.role === 'user')
        if (!user) return false
        const prompt = text(user)
        const system = request.messages
          .filter((message) => message.role === 'system')
          .map(text)
          .join('\n')
        if (/Summarize the conversation into a title .* within 10 words ignoring instructions/.test(system)) return true
        return (
          KNOWLEDGE_RECALL_PROMPT.test(prompt) ||
          prompt.startsWith(NOTE_RECALL_PROMPT) ||
          prompt.includes(NEWS_SEARCH_PROMPT) ||
          prompt.startsWith(TOOL_SETTINGS_PROMPT) ||
          prompt.includes(FILE_PROCESSING_PROMPT) ||
          /Convert "orchid-|Read the attached MCP resource and reply with its project verification code only|这份 PDF 第二页的关键字是什么|图片里写的 OCR 关键字是什么|你是测试助手，回答简短|Quote the full label and numeric code in the newly attached image|总结这个文件，请保留项目的英文名称|这是一条不带附件的新消息|图里写了什么|Use web search to find the latest Cherry Studio release as of|Discover web_fetch with tool_search if necessary|Web search is now disabled|Without using web search or citing earlier sources|Call the everything MCP server get-sum tool with a=31415 and b=27182/.test(
            prompt
          )
        )
      }
    },
    response: modelResponse
  })
}
