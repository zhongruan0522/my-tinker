import { setupTestDatabase } from '@test-helpers/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { assistantTable } from '@data/db/schemas/assistant'
import { assistantMcpServerTable } from '@data/db/schemas/assistantRelations'
import { mcpServerTable } from '@data/db/schemas/mcpServer'
import { DEFAULT_ASSISTANT_SETTINGS } from '@shared/data/types/assistant'

import { BrowserCapabilityUpgradeSeeder } from '../browserCapabilityUpgradeSeeder'

describe('browser capability upgrade', () => {
  const dbh = setupTestDatabase()
  it('preserves old restrictions and external MCP bindings across repeated upgrades', () => {
    const db = dbh.db
    db.insert(mcpServerTable)
      .values([
        {
          id: 'builtin',
          name: '@cherry/browser',
          type: 'inMemory',
          isActive: true,
          disabledAutoApproveTools: ['click']
        },
        { id: 'remote', name: '@cherry/browser', type: 'streamableHttp', isActive: true }
      ])
      .run()
    db.insert(assistantTable)
      .values({ id: 'assistant', name: 'Assistant', emoji: '', orderKey: 'a0', settings: DEFAULT_ASSISTANT_SETTINGS })
      .run()
    db.insert(assistantMcpServerTable)
      .values(['builtin', 'remote'].map((mcpServerId) => ({ assistantId: 'assistant', mcpServerId })))
      .run()
    const upgrade = new BrowserCapabilityUpgradeSeeder()
    upgrade.run(db)
    expect(db.select().from(assistantTable).get()?.settings.enableBrowser).toBe(false)
    expect(
      db
        .select()
        .from(assistantMcpServerTable)
        .all()
        .map((row) => row.mcpServerId)
    ).toEqual(['remote'])
    expect(db.select().from(mcpServerTable).where(eq(mcpServerTable.id, 'remote')).get()?.isActive).toBe(true)
    db.update(assistantTable)
      .set({ settings: { ...DEFAULT_ASSISTANT_SETTINGS, enableBrowser: true } })
      .run()
    upgrade.run(db)
    expect(db.select().from(assistantTable).get()?.settings.enableBrowser).toBe(true)
  })
})
