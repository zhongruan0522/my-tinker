import { setupTestDatabase } from '@test-helpers/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { archiveHandlers } from '@data/api/handlers/archives'
import { assistantTable } from '@data/db/schemas/assistant'
import { fileEntryTable } from '@data/db/schemas/file'
import { paintingTable } from '@data/db/schemas/painting'
import { topicTable } from '@data/db/schemas/topic'
import { listArchives } from '@data/services/archive'
import { DEFAULT_ASSISTANT_SETTINGS } from '@shared/data/types/assistant'

const dbh = setupTestDatabase()

function seedArchive() {
  dbh.db
    .insert(assistantTable)
    .values({
      id: 'same',
      name: 'Assistant',
      emoji: '',
      settings: DEFAULT_ASSISTANT_SETTINGS,
      orderKey: 'a0',
      deletedAt: 200
    })
    .run()
  dbh.db
    .insert(topicTable)
    .values([
      { id: 'same', name: 'Topic', orderKey: 'a0', deletedAt: 600 },
      { id: 'active', name: 'Active topic', orderKey: 'a1' }
    ])
    .run()
  dbh.db
    .insert(paintingTable)
    .values({ id: 'same', prompt: 'Painting', providerId: 'test', orderKey: 'a0', deletedAt: 300 })
    .run()
  dbh.db
    .insert(fileEntryTable)
    .values([
      { id: 'same', name: 'File', ext: 'txt', origin: 'internal', size: 1, deletedAt: 100 },
      { id: 'external', name: 'External', origin: 'external', externalPath: '/archive-test/external' }
    ])
    .run()
}

describe('archive list', () => {
  it('pages across all domains without including active content', () => {
    seedArchive()
    const first = listArchives({ limit: 2 })
    const second = listArchives({ limit: 2, cursor: first.nextCursor })
    expect([...first.items, ...second.items].map(({ id, name }) => [id, name])).toEqual([
      ['topics:same', 'Topic'],
      ['paintings:same', 'Painting'],
      ['assistants:same', 'Assistant'],
      ['files:same', 'File.txt']
    ])
    expect(second.nextCursor).toBeUndefined()
  })

  it('does not skip same-time entries when the cursor row is restored between pages', () => {
    seedArchive()
    dbh.db.update(assistantTable).set({ deletedAt: 300 }).run()
    const first = listArchives({ limit: 2 })
    expect(first.items.map(({ id }) => id)).toEqual(['topics:same', 'assistants:same'])
    dbh.db.update(assistantTable).set({ deletedAt: null }).run()
    const second = listArchives({ limit: 2, cursor: first.nextCursor })
    expect(second.items.map(({ id }) => id)).toEqual(['paintings:same', 'files:same'])
  })

  it('rejects invalid page limits before querying', async () => {
    await expect(archiveHandlers['/archives'].GET({ query: { limit: 0 } })).rejects.toThrow()
    await expect(archiveHandlers['/archives'].GET({ query: { limit: 201 } })).rejects.toThrow()
  })

  it('attributes archived topics to their owner and filters by domain', () => {
    seedArchive()
    dbh.db.update(topicTable).set({ assistantId: 'same' }).where(eq(topicTable.id, 'same')).run()

    const byId = new Map(listArchives({ limit: 10 }).items.map((entry) => [entry.id, entry]))
    expect(byId.get('topics:same')).toMatchObject({ parentName: 'Assistant' })
    expect(byId.get('paintings:same')).toMatchObject({ parentName: null })

    expect(listArchives({ domain: 'paintings', limit: 10 }).items.map(({ domain }) => domain)).toEqual(['paintings'])
  })
})
