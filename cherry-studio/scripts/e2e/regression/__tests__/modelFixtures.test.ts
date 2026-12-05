import { createOpenAI } from '@ai-sdk/openai'
import { LLMock } from '@copilotkit/aimock'
import { generateText, stepCountIs, tool } from 'ai'
import { afterEach, beforeEach } from 'vitest'
import * as z from 'zod'

import { addModelFixtures } from '../modelFixtures'

let mock: LLMock
beforeEach(async () => {
  mock = new LLMock({ port: 0, host: '127.0.0.1', strict: true, logLevel: 'silent' })
  addModelFixtures(mock)
  await mock.start()
})
afterEach(async () => {
  await mock.stop()
})
const openai = () => createOpenAI({ baseURL: `http://127.0.0.1:${mock.port}/v1`, apiKey: 'mock' }).chat('mock-chat')

it('discovers the exposed MCP tool and uses its actual result before answering', async () => {
  const result = await generateText({
    model: openai(),
    prompt: 'Call the everything MCP server get-sum tool with a=31415 and b=27182, then report its result.',
    tools: {
      tool_search: tool({
        inputSchema: z.object({ query: z.string(), verbose: z.literal(true) }),
        execute: () => 'mcp:everything\n  - mcp__everything__get_sum — Add two numbers'
      }),
      tool_invoke: tool({
        inputSchema: z.object({
          name: z.literal('mcp__everything__get_sum'),
          params: z.object({ a: z.literal(31415), b: z.literal(27182) })
        }),
        execute: ({ params }) => String(params.a + params.b)
      })
    },
    stopWhen: stepCountIs(4)
  })
  expect(result.text).toBe('58597')
  expect(result.steps).toHaveLength(3)
})

it('passes the listed knowledge base ID to retrieval and quotes the returned source', async () => {
  const result = await generateText({
    model: openai(),
    prompt: 'What is the regression knowledge answer? Include the exact marker and cite the source file.',
    tools: {
      kb_list: tool({
        inputSchema: z.object({}),
        execute: () => JSON.stringify({ items: [{ id: 'case-owned-base', name: 'Fixture' }] })
      }),
      kb_search: tool({
        inputSchema: z.object({ query: z.string(), baseIds: z.tuple([z.literal('case-owned-base')]) }),
        execute: () =>
          JSON.stringify([{ id: 'source-1', title: 'ground-truth.txt', content: 'CHERRY_KNOWLEDGE_58597' }])
      })
    },
    stopWhen: stepCountIs(4)
  })
  expect(result.text).toContain('CHERRY_KNOWLEDGE_58597')
  expect(result.text).toContain('ground-truth.txt')
  expect(result.text).toContain('[cite:source-1]')
  expect(result.steps).toHaveLength(3)
})

it('recalls the exported note from its case-owned base and cites the retrieved hit', async () => {
  const result = await generateText({
    model: openai(),
    prompt:
      'What is the observatory access code? Search the attached knowledge base and cite the note.' +
      'The user attached knowledge base "Note export MP-79" (id: note-base).',
    tools: {
      kb_list: tool({
        inputSchema: z.object({}),
        execute: () =>
          JSON.stringify({
            items: [
              { id: 'other', name: 'Other base' },
              { id: 'note-base', name: 'Note export MP-79' }
            ]
          })
      }),
      kb_search: tool({
        inputSchema: z.object({
          query: z.literal('observatory access code'),
          baseIds: z.tuple([z.literal('note-base')])
        }),
        execute: () =>
          JSON.stringify([
            { id: 'other-hit', title: 'Unrelated', content: 'ORCHID-555-731' },
            { id: 'note-hit', title: 'MP79 Observatory 123', content: 'The observatory access code is ORCHID-456-731.' }
          ])
      })
    },
    stopWhen: stepCountIs(4)
  })
  expect(result.text).toContain('ORCHID-456-731')
  expect(result.text).toContain('[cite:note-hit]')
  expect(result.text).not.toContain('ORCHID-555-731')
})

it('only acknowledges the tool settings search after receiving actual search results', async () => {
  const query = 'Cherry Studio Electron GitHub'
  const options = {
    model: openai(),
    prompt: `Call web_search exactly once with the query "${query}". Do not call web_fetch. After the tool returns, include SEARCH_COMPLETE in your answer.`,
    stopWhen: stepCountIs(3),
    maxRetries: 0
  }
  const search = (hits: { id: string; title: string; content: string }[]) => ({
    web_search: tool({
      inputSchema: z.object({ query: z.literal(query) }),
      execute: () => JSON.stringify(hits)
    })
  })
  const result = await generateText({
    ...options,
    tools: search([{ id: 'source-1', title: 'Cherry Studio', content: 'Repository' }])
  })
  expect(result.text).toBe('SEARCH_COMPLETE')
  await expect(generateText({ ...options, tools: search([]) })).rejects.toThrow()
})

it('rejects a prompt outside the reviewed scenario fixtures', async () => {
  const response = await fetch(`http://127.0.0.1:${mock.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'mock-chat',
      messages: [{ role: 'user', content: 'make up an unregistered successful response' }]
    })
  })
  expect(response.status).toBe(503)
  await response.text()
})

it('detects the fixture document language from the actual system envelope instead of echoing its content', async () => {
  const result = await generateText({
    model: openai(),
    system:
      "Your task is to precisely identify the language used in the user's input text.\n<text>\nCherry regression PDF: PDF_TRANSLATION_MARKER_314159\n</text>",
    prompt: 'follow system prompt'
  })
  expect(result.text).toBe('en-us')
})
