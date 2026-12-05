import { and, asc, eq, isNull, notInArray } from 'drizzle-orm'

import { pinTable } from '@data/db/schemas/pin'
import { preferenceTable } from '@data/db/schemas/preference'
import { topicTable } from '@data/db/schemas/topic'
import type { ConversationListSort } from '@shared/data/types/conversationList'

import type { DbType, ISeeder } from '../../types'

export class ConversationListSortSeeder implements ISeeder {
  readonly name = 'conversationListSort'
  readonly description = 'Preserve existing conversation order when initializing independent sorting'
  readonly version = '1'

  run(db: DbType): void {
    const key = 'chat.topics.sort'
    const existing = db
      .select({ key: preferenceTable.key })
      .from(preferenceTable)
      .where(and(eq(preferenceTable.scope, 'default'), eq(preferenceTable.key, key)))
      .get()
    if (existing) return

    const pins = db.select({ id: pinTable.entityId }).from(pinTable).where(eq(pinTable.entityType, 'topic'))
    const rows = db
      .select({ createdAt: topicTable.createdAt })
      .from(topicTable)
      .where(and(isNull(topicTable.deletedAt), notInArray(topicTable.id, pins)))
      .orderBy(asc(topicTable.orderKey), asc(topicTable.id))
      .all()
    const customOrder = rows.some((row, index) => index > 0 && row.createdAt > rows[index - 1].createdAt)
    const value: ConversationListSort = customOrder ? { by: 'orderKey' } : { by: 'lastActivityAt', direction: 'desc' }
    db.insert(preferenceTable).values({ scope: 'default', key, value }).run()
  }
}
