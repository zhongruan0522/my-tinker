import { setupTestDatabase } from '@test-helpers/db'
import { and, eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'

import { preferenceTable } from '@data/db/schemas/preference'
import { seeders } from '@data/db/seeding/seederRegistry'
import { SeedRunner } from '@data/db/seeding/SeedRunner'
import type { SelectionActionItem } from '@shared/data/preference/preferenceTypes'

const ACTION_ITEMS_KEY = 'feature.selection.action_items'
const ACTION_ITEM_SEEDERS = seeders.filter(
  ({ name }) => name === 'selectionActionItemsUpgrade' || name === 'preference'
)

describe('SelectionActionItemsUpgradeSeeder', () => {
  const dbh = setupTestDatabase()

  const readActionItems = () =>
    dbh.db
      .select({ value: preferenceTable.value })
      .from(preferenceTable)
      .where(and(eq(preferenceTable.scope, 'default'), eq(preferenceTable.key, ACTION_ITEMS_KEY)))
      .get()?.value as SelectionActionItem[] | undefined

  const writeActionItems = (value: unknown[]) => {
    dbh.db.insert(preferenceTable).values({ scope: 'default', key: ACTION_ITEMS_KEY, value }).run()
  }

  it('keeps existing built-in items in order across repeated upgrades', () => {
    const existing: SelectionActionItem[] = [
      { id: 'search', name: 'selection.action.builtin.search', enabled: true, isBuiltIn: true, icon: 'search' },
      { id: 'translate', name: 'selection.action.builtin.translate', enabled: false, isBuiltIn: true }
    ]
    writeActionItems(existing)

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)
    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()).toEqual(existing)
  })

  it('gives legacy custom actions the runner their assistant id implied', () => {
    writeActionItems([
      { id: 'user-1', name: 'Vocabulary', enabled: true, isBuiltIn: false, prompt: 'Add {{text}}', assistantId: 'a-1' },
      { id: 'user-2', name: 'Polish', enabled: true, isBuiltIn: false, assistantId: '' },
      { id: 'user-3', name: 'Research', enabled: false, isBuiltIn: false }
    ])

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()?.map(({ id, runner }) => ({ id, runner }))).toEqual([
      { id: 'user-1', runner: 'assistant' },
      { id: 'user-2', runner: 'default' },
      { id: 'user-3', runner: 'default' }
    ])
  })

  it('drops a null entry instead of failing startup', () => {
    writeActionItems([null, { id: 'user-1', name: 'Polish', enabled: true, isBuiltIn: false, assistantId: 'a-1' }])

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()?.map(({ id, runner }) => ({ id, runner }))).toEqual([
      { id: 'user-1', runner: 'assistant' }
    ])
  })

  it('leaves an already upgraded action list unchanged', () => {
    const upgraded: SelectionActionItem[] = [
      { id: 'user-1', name: 'Research', enabled: true, isBuiltIn: false, runner: 'default', assistantId: 'a-1' }
    ]
    writeActionItems(upgraded)

    new SeedRunner(dbh.db).runAll(ACTION_ITEM_SEEDERS)

    expect(readActionItems()).toEqual(upgraded)
  })
})
