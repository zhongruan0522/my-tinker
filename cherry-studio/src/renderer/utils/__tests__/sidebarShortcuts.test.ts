import { describe, expect, it } from 'vitest'

import { createSidebarShortcutId, type SidebarShortcutItem } from '@shared/data/preference/preferenceTypes'

import {
  addSidebarShortcut,
  createSidebarShortcutTarget,
  getSidebarDefaultLandingUrl,
  getOrderedLaunchpadApps,
  getSidebarShortcutResourceIds,
  getVisibleSidebarShortcutItems,
  normalizeSidebarShortcutItems,
  removeSidebarShortcut,
  reorderSidebarShortcuts
} from '../sidebar'

const shortcut = (providerId: string, resourceId: string, activationId?: string): SidebarShortcutItem => {
  const target = createSidebarShortcutTarget(providerId, resourceId, activationId)
  return { type: 'shortcut', id: createSidebarShortcutId(target), target }
}

describe('sidebar shortcut storage transforms', () => {
  it('inserts a new marketplace after paintings without resetting a saved launchpad order', () => {
    const order = getOrderedLaunchpadApps(['files', 'paintings', 'translate', 'knowledge'])
    expect(order.slice(0, 5)).toEqual(['files', 'paintings', 'marketplace', 'translate', 'knowledge'])
    expect(getOrderedLaunchpadApps(['marketplace', ...order]).slice(0, 4)).toEqual([
      'marketplace',
      'files',
      'paintings',
      'translate'
    ])
  })
  it('preserves prototype-named future items without treating them as legacy resource types', () => {
    const future = ['constructor', 'toString', '__proto__'].map((type) => ({ type, id: `future-${type}` }))
    expect(normalizeSidebarShortcutItems(future)).toEqual(future)
    expect(getVisibleSidebarShortcutItems(future)).toEqual([])
  })
  it('migrates legacy leaves, deduplicates them, and preserves future top-level items', () => {
    const future = { type: 'group', id: 'future', children: ['x'] }
    const result = normalizeSidebarShortcutItems([
      { type: 'assistant', id: 'assistant-1', fallbackLabel: 'Researcher' },
      { type: 'assistant', id: 'assistant-1' },
      future,
      { type: 'shortcut', id: 'stale-id', target: shortcut('core.prompt', 'prompt-1').target }
    ])

    expect(result).toEqual([
      { ...shortcut('core.assistant', 'assistant-1'), fallbackLabel: 'Researcher' },
      future,
      shortcut('core.prompt', 'prompt-1')
    ])
    expect(getVisibleSidebarShortcutItems(result)).not.toContain(future)
  })

  it('allows different activations for one resource but rejects an exact duplicate', () => {
    const reveal = createSidebarShortcutTarget('core.prompt', 'prompt-1')
    const insert = createSidebarShortcutTarget('core.prompt', 'prompt-1', 'insert')
    const result = addSidebarShortcut(addSidebarShortcut([], reveal), insert)

    expect(result.map((item) => item.id)).toEqual([createSidebarShortcutId(reveal), createSidebarShortcutId(insert)])
    expect(addSidebarShortcut(result, reveal)).toEqual(result)
  })

  it('drops shortcuts for resources that are no longer exposed in the sidebar', () => {
    const assistant = shortcut('core.assistant', 'assistant-1')

    expect(
      normalizeSidebarShortcutItems([
        shortcut('core.skill', 'skill-1'),
        shortcut('core.mcp-server', 'server-1'),
        shortcut('core.provider', 'provider-1'),
        shortcut('core.agent', 'agent-1'),
        shortcut('core.agent-session', 'session-1'),
        shortcut('core.mini-app', 'mini-app-1'),
        shortcut('core.code-cli', 'claude-code'),
        shortcut('core.local-agent', 'openclaw'),
        assistant
      ])
    ).toEqual([assistant])
  })

  it('removes the last built-in app and preserves other resource and future slots', () => {
    const assistant = shortcut('core.app', 'assistants')
    const knowledgeBase = shortcut('core.knowledge-base', 'knowledge-base-1')
    const topic = shortcut('core.topic', 'topic-1')
    const future = { type: 'group', id: 'future' } as unknown as SidebarShortcutItem
    const stored = [knowledgeBase, future, assistant, topic]

    expect(removeSidebarShortcut(stored, assistant.target)).toEqual([knowledgeBase, future, topic])
    expect(reorderSidebarShortcuts(stored, [topic, assistant, knowledgeBase])).toEqual([
      topic,
      future,
      assistant,
      knowledgeBase
    ])
  })

  it('collects resource ids for one provider only', () => {
    const stored = [
      shortcut('core.topic', 'topic-1'),
      shortcut('core.assistant', 'assistant-1'),
      shortcut('core.topic', 'topic-3')
    ]

    expect(getSidebarShortcutResourceIds(stored, 'core.topic')).toEqual(new Set(['topic-1', 'topic-3']))
  })

  it('uses the first built-in app shortcut as the startup destination', () => {
    const stored = [
      shortcut('core.assistant', 'assistant-1'),
      shortcut('core.app', 'paintings'),
      shortcut('core.app', 'assistants')
    ]

    expect(getSidebarDefaultLandingUrl(stored, 'openai')).toBe('/app/paintings/openai')
    expect(getSidebarDefaultLandingUrl([shortcut('core.assistant', 'assistant-1')], 'openai')).toBe('')
  })
})
