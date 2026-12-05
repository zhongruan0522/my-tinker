import { and, eq, inArray } from 'drizzle-orm'

import { assistantTable } from '@data/db/schemas/assistant'
import { assistantMcpServerTable } from '@data/db/schemas/assistantRelations'
import { mcpServerTable } from '@data/db/schemas/mcpServer'
import { BuiltinMcpServerNames } from '@shared/utils/mcp'

import type { DbType, ISeeder } from '../../types'

export class BrowserCapabilityUpgradeSeeder implements ISeeder {
  readonly name = 'browserCapabilityUpgrade'
  readonly description = 'Move legacy browser bindings to conversation browser capabilities'
  readonly version = '1'

  run(db: DbType): void {
    const servers = db
      .select()
      .from(mcpServerTable)
      .where(and(eq(mcpServerTable.type, 'inMemory'), eq(mcpServerTable.name, BuiltinMcpServerNames.browser)))
      .all()
    if (!servers.length) return
    const ids = servers.map((server) => server.id)
    const restricted = new Set(
      servers
        .filter((server) => !server.isActive || server.disabledTools?.length || server.disabledAutoApproveTools?.length)
        .map((server) => server.id)
    )
    db.transaction((tx) => {
      const assistantLinks = tx
        .select()
        .from(assistantMcpServerTable)
        .where(inArray(assistantMcpServerTable.mcpServerId, ids))
        .all()
      for (const assistant of tx.select().from(assistantTable).all()) {
        if (assistant.settings.enableBrowser !== undefined) continue
        const linked = assistantLinks.filter((link) => link.assistantId === assistant.id)
        if (!linked.length && assistant.settings.mcpMode !== 'auto') continue
        const enabled =
          assistant.settings.mcpMode !== 'disabled' &&
          (assistant.settings.mcpMode === 'auto'
            ? restricted.size === 0
            : linked.every((link) => !restricted.has(link.mcpServerId)))
        tx.update(assistantTable)
          .set({ settings: { ...assistant.settings, enableBrowser: enabled } })
          .where(eq(assistantTable.id, assistant.id))
          .run()
      }
      tx.delete(assistantMcpServerTable).where(inArray(assistantMcpServerTable.mcpServerId, ids)).run()
      tx.update(mcpServerTable).set({ isActive: false }).where(inArray(mcpServerTable.id, ids)).run()
    })
  }
}
