import { and, asc, eq, or, type SQL, sql } from 'drizzle-orm'

import { application } from '@application'
import { notifyDataApiDataChange } from '@data/dataApiDataChange'
import {
  type AgentGlobalSkillRow,
  agentGlobalSkillTable,
  type InsertAgentGlobalSkillRow
} from '@data/db/schemas/agentGlobalSkill'
import type { DbOrTx } from '@data/db/types'
import { registerDataService } from '@data/services/dataServiceRegistry'
import { timestampToISO } from '@data/services/utils/rowMappers'
import { type InstalledSkill, type ListSkillsQuery } from '@shared/data/api/schemas/skills'

/**
 * DataApi service for the `agent_global_skill` table.
 *
 * Pure DB CRUD — no filesystem, HTTP, or symlink work. The workflow service
 * `services/skills/SkillService` builds on top of this for install /
 * uninstall / toggle, owning all FS-side effects.
 */
export class AgentGlobalSkillService {
  private get db() {
    return application.get('DbService').getDb()
  }

  getById(id: string): InstalledSkill | null {
    return this.getByIdTx(this.db, id)
  }

  getByIdTx(tx: DbOrTx, id: string): InstalledSkill | null {
    const rows = tx.select().from(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, id)).limit(1).all()
    if (!rows[0]) return null
    return this.rowToInstalledSkill(rows[0])
  }

  getByFolderName(folderName: string): InstalledSkill | null {
    const rows = this.db
      .select()
      .from(agentGlobalSkillTable)
      .where(eq(agentGlobalSkillTable.folderName, folderName))
      .limit(1)
      .all()
    if (!rows[0]) return null
    return this.rowToInstalledSkill(rows[0])
  }

  /** List skills with an optional `search` filter over `name` / `description`. */
  list(query: ListSkillsQuery = {}): InstalledSkill[] {
    const conditions: SQL[] = []

    if (query.search) {
      const pattern = `%${query.search.replace(/[\\%_]/g, '\\$&')}%`
      const nameMatch = sql`${agentGlobalSkillTable.name} LIKE ${pattern} ESCAPE '\\'`
      const descMatch = sql`${agentGlobalSkillTable.description} LIKE ${pattern} ESCAPE '\\'`
      const searchClause = or(nameMatch, descMatch)
      if (searchClause) conditions.push(searchClause)
    }

    const rows =
      conditions.length > 0
        ? this.db
            .select()
            .from(agentGlobalSkillTable)
            .where(and(...conditions))
            .orderBy(asc(agentGlobalSkillTable.createdAt))
            .all()
        : this.db.select().from(agentGlobalSkillTable).orderBy(asc(agentGlobalSkillTable.createdAt)).all()
    return rows.map((row) => this.rowToInstalledSkill(row))
  }

  /** Every row from `agent_global_skill`, ordered by createdAt. */
  listAll(): InstalledSkill[] {
    const rows = this.db.select().from(agentGlobalSkillTable).orderBy(asc(agentGlobalSkillTable.createdAt)).all()
    return rows.map((row) => this.rowToInstalledSkill(row))
  }

  insert(values: InsertAgentGlobalSkillRow): AgentGlobalSkillRow {
    return this.insertTx(application.get('DbService').getDb(), values)
  }

  insertTx(tx: DbOrTx, values: InsertAgentGlobalSkillRow): AgentGlobalSkillRow {
    const [inserted] = tx
      .insert(agentGlobalSkillTable)
      .values({ isEnabled: true, ...values })
      .returning()
      .all()
    if (!inserted) throw new Error(`Failed to insert agent_global_skill row: ${values.folderName}`)
    return inserted
  }

  update(id: string, patch: Partial<Omit<InsertAgentGlobalSkillRow, 'id' | 'createdAt' | 'updatedAt'>>): void {
    this.updateTx(application.get('DbService').getDb(), id, patch)
  }

  updateGlobalEnabled(id: string, isGlobalEnabled: boolean): InstalledSkill | null {
    const [updated] = this.db
      .update(agentGlobalSkillTable)
      .set({ isEnabled: isGlobalEnabled })
      .where(eq(agentGlobalSkillTable.id, id))
      .returning()
      .all()
    if (!updated) return null

    notifyDataApiDataChange([
      { endpoint: '/skills', kind: 'projection', entityIds: [id] },
      { endpoint: '/skills/:skillId', entityIds: [id] }
    ])
    return this.rowToInstalledSkill(updated)
  }

  updateMirrorEnabled(id: string, mirrorEnabled: boolean): InstalledSkill | null {
    const [updated] = this.db
      .update(agentGlobalSkillTable)
      .set({ mirrorEnabled })
      .where(eq(agentGlobalSkillTable.id, id))
      .returning()
      .all()
    if (!updated) return null

    notifyDataApiDataChange([
      { endpoint: '/skills', kind: 'projection', entityIds: [id] },
      { endpoint: '/skills/:skillId', entityIds: [id] }
    ])
    return this.rowToInstalledSkill(updated)
  }

  updateTx(
    tx: DbOrTx,
    id: string,
    patch: Partial<Omit<InsertAgentGlobalSkillRow, 'id' | 'createdAt' | 'updatedAt'>>
  ): void {
    tx.update(agentGlobalSkillTable).set(patch).where(eq(agentGlobalSkillTable.id, id)).run()
  }

  /** Hard delete a global-skill row. */
  deleteById(id: string): void {
    this.deleteByIdTx(application.get('DbService').getDb(), id)
  }

  deleteByIdTx(tx: DbOrTx, id: string): void {
    tx.delete(agentGlobalSkillTable).where(eq(agentGlobalSkillTable.id, id)).run()
  }

  notifySkillProjectionChange(skillId: string): void {
    notifyDataApiDataChange([
      { endpoint: '/skills', kind: 'projection', entityIds: [skillId] },
      { endpoint: '/skills/:skillId', entityIds: [skillId] }
    ])
  }

  notifySkillMembershipChange(skillId: string): void {
    notifyDataApiDataChange([
      { endpoint: '/skills', kind: 'membership', entityIds: [skillId] },
      { endpoint: '/skills/:skillId', entityIds: [skillId] }
    ])
  }

  private rowToInstalledSkill(row: AgentGlobalSkillRow): InstalledSkill {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      folderName: row.folderName,
      source: row.source,
      sourceUrl: row.sourceUrl,
      namespace: row.namespace,
      author: row.author,
      version: row.version,
      sourceTags: row.tags,
      contentHash: row.contentHash,
      isGlobalEnabled: row.isEnabled,
      mirrorEnabled: row.mirrorEnabled,
      createdAt: timestampToISO(row.createdAt),
      updatedAt: timestampToISO(row.updatedAt)
    }
  }
}

export const agentGlobalSkillService = new AgentGlobalSkillService()

// Self-register so the skill workflow service, which would otherwise form an import cycle, can
// resolve this sibling lazily through the registry.
registerDataService('AgentGlobalSkillService', agentGlobalSkillService)
