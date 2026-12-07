import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveMigrationsPath } from '@test-helpers/db/internal/migrationsPath'
import Database from 'better-sqlite3'
import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { applyMigrations } from '@data/db/applyMigrations'
import { fileEntryTable } from '@data/db/schemas/file'
import { persistentRefAbsenceConditions } from '@data/db/schemas/fileRelations'
import { LegacyFileCleanupPolicySeeder } from '@data/db/seeding/seeders/legacyFileCleanupPolicySeeder'
import type { DbType } from '@data/db/types'

/**
 * Do migrations that rebuild populated tables preserve real data and derive
 * new columns correctly?
 *
 * `applyMigrations.test.ts` covers the runner: that it disables foreign keys
 * where the pragma applies, proven against a synthetic recreate (#17569). This
 * file covers individual migrations against real released baselines. Table
 * recreation can silently lose columns, constraints, indexes or child rows,
 * while backfills can produce plausible but incorrect values; none of that is
 * observable when migrating an empty database.
 */

/**
 * Build a migrations folder containing every entry before one target
 * migration, so a test can stop at that baseline and migrate forward across it.
 * Drizzle drives ordering from `meta/_journal.json`, so trimming that (and
 * copying the matching `.sql` files) is enough — no snapshot needed at runtime.
 *
 * The default target is the tip for a branch-local migration that may be
 * regenerated after a merge. Tests for an older shipped migration name it
 * explicitly; otherwise adding a later migration would silently stop testing
 * the populated migrate-forward path that file exists to prove.
 */
function baselineMigrationsFolder(into: string, beforeTag?: string): string {
  const source = resolveMigrationsPath()
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: Array<{ idx: number; tag: string }>
  }

  const targetIndex = beforeTag
    ? journal.entries.findIndex((entry) => entry.tag === beforeTag)
    : journal.entries.length - 1
  if (targetIndex < 0) throw new Error(`Migration not found: ${beforeTag}`)

  const kept = journal.entries.slice(0, targetIndex)
  mkdirSync(join(into, 'meta'), { recursive: true })
  writeFileSync(join(into, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: kept }))
  for (const entry of kept) {
    copyFileSync(join(source, `${entry.tag}.sql`), join(into, `${entry.tag}.sql`))
  }
  return into
}

describe('applyMigrations over a populated database', () => {
  let tempDir: string
  let sqlite: Database.Database
  let db: DbType

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'cs-migrate-populated-'))
    sqlite = new Database(join(tempDir, 'test.db'))
    db = drizzle({ client: sqlite, casing: 'snake_case' })
  })

  afterEach(() => {
    sqlite.close()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('keeps the skills of a populated database that predates migration 0030', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0030_skill_mirror_export'))
    sqlite
      .prepare(`INSERT INTO agent_global_skill
      (id, name, folder_name, source, content_hash, is_enabled, created_at, updated_at)
      VALUES ('existing-skill', 'Existing skill', 'existing-skill', 'local', 'hash', 1, 1000, 2000)`)
      .run()
    sqlite.close()
    sqlite = new Database(join(tempDir, 'test.db'))
    db = drizzle({ client: sqlite, casing: 'snake_case' })
    applyMigrations(db, resolveMigrationsPath())
    expect(sqlite.prepare('SELECT name, is_enabled, created_at, updated_at FROM agent_global_skill').all()).toEqual([
      { name: 'Existing skill', is_enabled: 1, created_at: 1000, updated_at: 2000 }
    ])
    sqlite.prepare('UPDATE agent_global_skill SET is_enabled = 0').run()
    applyMigrations(db, resolveMigrationsPath())
    expect(sqlite.prepare('SELECT is_enabled FROM agent_global_skill').get()).toEqual({ is_enabled: 0 })
    expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
  })

  it('adds diagnostic history to a populated database and retains it after reopening', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline')))
    const now = Date.now()
    sqlite
      .prepare(
        'INSERT INTO user_provider (provider_id, name, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('existing', 'Existing', 'a0', now, now)

    sqlite.close()
    sqlite = new Database(join(tempDir, 'test.db'))
    db = drizzle({ client: sqlite, casing: 'snake_case' })
    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare('SELECT name FROM user_provider WHERE provider_id = ?').get('existing')).toEqual({
      name: 'Existing'
    })
    sqlite
      .prepare('INSERT INTO diagnostic_report (report_id, submitted_at, processing_status) VALUES (?, ?, ?)')
      .run('report-1', now, 'pending')
    sqlite.close()
    sqlite = new Database(join(tempDir, 'test.db'))
    expect(sqlite.prepare('SELECT report_id, submitted_at, processing_status FROM diagnostic_report').all()).toEqual([
      { report_id: 'report-1', submitted_at: now, processing_status: 'pending' }
    ])
    expect(String(sqlite.pragma('integrity_check', { simple: true }))).toBe('ok')
  })

  it('preserves legacy paired devices', () => {
    sqlite.pragma('foreign_keys = ON')
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0025_remote-access'))
    const insertDevice = sqlite.prepare(`INSERT INTO api_gateway_paired_device
      (id, name, platform, token_hash, created_at, updated_at)
      VALUES (?, ?, 'ios', ?, 1000, 2000)`)
    for (const id of ['phone', 'tablet']) insertDevice.run(id, id, id)
    applyMigrations(db, resolveMigrationsPath())
    expect(sqlite.prepare('SELECT * FROM api_gateway_paired_device ORDER BY id').all()).toEqual(
      ['phone', 'tablet'].map((id) => ({
        id,
        name: id,
        platform: 'ios',
        created_at: 1000,
        updated_at: 2000,
        peer_identity: null,
        configuration_grant_id: null
      }))
    )
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
  })

  /** Seed rows that exercise both `file_entry` variants plus a child reference. */
  function seedBaselineRows(): void {
    const now = Date.now()
    sqlite
      .prepare(
        `INSERT INTO file_entry (id, origin, name, ext, size, external_path, created_at, updated_at, deleted_at)
         VALUES (?, 'internal', 'kept', 'png', 12, NULL, ?, ?, NULL)`
      )
      .run('11111111-1111-7111-8111-111111111111', now, now)
    sqlite
      .prepare(
        `INSERT INTO file_entry (id, origin, name, ext, size, external_path, created_at, updated_at, deleted_at)
         VALUES (?, 'external', 'linked', 'pdf', NULL, ?, ?, ?, NULL)`
      )
      .run('22222222-2222-7222-8222-222222222222', '/Users/me/linked.pdf', now, now)
    // A trashed internal row: `deleted_at` must survive the recreate too, or a
    // trashed file would silently reappear in the library after upgrading.
    sqlite
      .prepare(
        `INSERT INTO file_entry (id, origin, name, ext, size, external_path, created_at, updated_at, deleted_at)
         VALUES (?, 'internal', 'trashed', 'txt', 3, NULL, ?, ?, ?)`
      )
      .run('33333333-3333-7333-8333-333333333333', now, now, now)

    sqlite
      .prepare(
        `INSERT INTO user_provider (provider_id, name, order_key, created_at, updated_at)
         VALUES ('openai', 'OpenAI', 'a0', ?, ?)`
      )
      .run(now, now)
    sqlite
      .prepare(
        `INSERT INTO provider_logo_file_ref (id, file_entry_id, source_id, created_at, updated_at)
         VALUES (?, ?, 'openai', ?, ?)`
      )
      .run('44444444-4444-7444-8444-444444444444', '11111111-1111-7111-8111-111111111111', now, now)
  }

  it('widens the mcp_server install_source check to accept ai_assisted without dropping servers', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0019_colorful_gladiator'))
    const now = Date.now()
    const insert = sqlite.prepare(
      `INSERT INTO mcp_server (id, name, type, command, install_source, is_active, created_at, updated_at)
       VALUES (?, ?, 'stdio', 'npx', ?, 1, ?, ?)`
    )
    insert.run('55555555-5555-7555-8555-555555555555', 'hand-added', 'manual', now, now)
    insert.run('66666666-6666-7666-8666-666666666666', 'from-protocol', 'protocol', now, now)

    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare('SELECT name, install_source FROM mcp_server ORDER BY name').all()).toEqual([
      { name: 'from-protocol', install_source: 'protocol' },
      { name: 'hand-added', install_source: 'manual' }
    ])
    // The whole point of the migration: install_mcp_server writes this value, so
    // without it every AI-assisted install fails at insert time.
    expect(() =>
      insert.run('77777777-7777-7777-8777-777777777777', 'ai-installed', 'ai_assisted', now, now)
    ).not.toThrow()
    expect(() => insert.run('88888888-8888-7888-8888-888888888888', 'bogus', 'whatever', now, now)).toThrow()
  })

  it('keeps assistant usage records through the ai_usage_record rebuilds and rejects unknown source types', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0019_colorful_gladiator'))
    const now = Date.now()
    // A REALISTIC row, because the table carries four composite identity checks: an
    // `invocation` needs a provider and model, a non-null `source_type` needs a
    // `source_id`, and `explicit` attribution needs a key id and no auth method.
    const insert = sqlite.prepare(
      `INSERT INTO ai_usage_record (id, request_id, record_kind, request_count, provider_id, model_id,
                                    source_type, source_id, source_name, modality, api_key_id,
                                    api_key_attribution, total_tokens, created_at)
       VALUES (?, ?, 'invocation', 1, 'openai', 'gpt-4o', ?, ?, ?, 'language', 'key-1', 'explicit', ?, ?)`
    )
    insert.run('99999999-9999-7999-8999-999999999999', 'req-assistant', 'assistant', 'asst-1', 'Chat', 120, now)

    applyMigrations(db, resolveMigrationsPath())

    // 37 columns copied by hand in the generated SQL — the ledger is what the user reads
    // to see what each provider cost them, so a dropped row is money that never happened.
    expect(
      sqlite
        .prepare(
          'SELECT request_id, source_type, source_name, model_id, total_tokens FROM ai_usage_record ORDER BY request_id'
        )
        .all()
    ).toEqual([
      {
        request_id: 'req-assistant',
        source_type: 'assistant',
        source_name: 'Chat',
        model_id: 'gpt-4o',
        total_tokens: 120
      }
    ])
    expect(() =>
      insert.run('cccccccc-cccc-7ccc-8ccc-cccccccccccc', 'req-bogus', 'plugin', 'plugin-1', 'Plugin', 10, now)
    ).toThrow()
  })

  it('moves provider dialect overrides to their endpoints before dropping api_features', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0012_sink_endpoint_dialect'))
    const now = Date.now()
    const insert = sqlite.prepare(
      `INSERT INTO user_provider
        (provider_id, name, endpoint_configs, default_chat_endpoint, api_features, order_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    insert.run(
      'chat-relay',
      'Chat Relay',
      JSON.stringify({ 'openai-chat-completions': { baseUrl: 'https://chat.example/v1' } }),
      'openai-chat-completions',
      JSON.stringify({ streamOptions: false, developerRole: true, arrayContent: false }),
      'a0',
      now,
      now
    )
    insert.run(
      'responses-relay',
      'Responses Relay',
      null,
      'openai-responses',
      JSON.stringify({ streamOptions: false, developerRole: false }),
      'a1',
      now,
      now
    )
    insert.run(
      'anthropic-relay',
      'Anthropic Relay',
      null,
      'anthropic-messages',
      JSON.stringify({ streamOptions: false, developerRole: true }),
      'a2',
      now,
      now
    )

    applyMigrations(db, resolveMigrationsPath())

    const rows = sqlite
      .prepare('SELECT provider_id, endpoint_configs FROM user_provider ORDER BY order_key')
      .all() as Array<{ provider_id: string; endpoint_configs: string | null }>
    expect(
      rows.map((row) => [row.provider_id, row.endpoint_configs ? JSON.parse(row.endpoint_configs) : null])
    ).toEqual([
      [
        'chat-relay',
        {
          'openai-chat-completions': {
            baseUrl: 'https://chat.example/v1',
            dialect: { streamOptions: false, developerRole: true }
          }
        }
      ],
      ['responses-relay', { 'openai-responses': { dialect: { developerRole: false } } }],
      ['anthropic-relay', null]
    ])
    const columns = sqlite.pragma('table_info(user_provider)') as Array<{ name: string }>
    expect(columns.some(({ name }) => name === 'api_features')).toBe(false)
  })

  it('preserves every file_entry row and its references across the cleanup_policy recreate', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0004_fresh_roland_deschain'))
    seedBaselineRows()

    applyMigrations(db, resolveMigrationsPath())

    const rows = sqlite
      .prepare(
        `SELECT id, origin, name, ext, size, external_path, deleted_at, cleanup_policy FROM file_entry ORDER BY id`
      )
      .all() as Array<Record<string, unknown>>

    expect(rows.map((row) => row.id)).toEqual([
      '11111111-1111-7111-8111-111111111111',
      '22222222-2222-7222-8222-222222222222',
      '33333333-3333-7333-8333-333333333333'
    ])
    // Every column the recreate copied must round-trip — a column dropped from the
    // INSERT … SELECT list silently nulls it for every existing row.
    expect(rows[0]).toMatchObject({ origin: 'internal', name: 'kept', ext: 'png', size: 12, external_path: null })
    expect(rows[1]).toMatchObject({ origin: 'external', external_path: '/Users/me/linked.pdf', size: null })
    expect(rows[2]).toMatchObject({ name: 'trashed', deleted_at: expect.any(Number) })

    // Pre-existing rows predate the intent column, so they must land on the
    // conservative default: kept at zero refs, never auto-reclaimed. The opposite
    // default would hand a user's whole library to the cleanup pass on first boot.
    expect(rows.map((row) => row.cleanup_policy)).toEqual(['manual', 'manual', 'manual'])

    // The child row must still resolve. This is where the runner fix (#17569)
    // shows up on real data: before it, `DROP TABLE file_entry` cascaded every
    // ref away silently, and for this branch that meant every file then looked
    // unreferenced to the cleanup pass.
    const logoRefs = sqlite.prepare(`SELECT file_entry_id, source_id FROM provider_logo_file_ref`).all()
    expect(logoRefs).toEqual([{ file_entry_id: '11111111-1111-7111-8111-111111111111', source_id: 'openai' }])
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
    expect(String(sqlite.pragma('integrity_check', { simple: true }))).toBe('ok')
  })

  it('keeps the recreated table enforcing its constraints on new writes', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0004_fresh_roland_deschain'))
    seedBaselineRows()
    applyMigrations(db, resolveMigrationsPath())

    const now = Date.now()
    // The rebuilt table must carry the CHECKs forward, not just the columns.
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO file_entry (id, origin, name, ext, size, external_path, cleanup_policy, created_at, updated_at, deleted_at)
           VALUES (?, 'internal', 'bad', 'png', 1, NULL, 'bogus', ?, ?, NULL)`
        )
        .run('55555555-5555-7555-8555-555555555555', now, now)
    ).toThrow(/CHECK|constraint/i)

    // And the functional UNIQUE on lower(external_path) must survive the rename,
    // or two case-variant external entries could both be inserted.
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO file_entry (id, origin, name, ext, size, external_path, cleanup_policy, created_at, updated_at, deleted_at)
           VALUES (?, 'external', 'dupe', 'pdf', NULL, ?, 'manual', ?, ?, NULL)`
        )
        .run('66666666-6666-7666-8666-666666666666', '/Users/me/LINKED.pdf', now, now)
    ).toThrow(/UNIQUE|constraint/i)
  })

  it('uses the database migration completion as the cleanup-policy provenance boundary', () => {
    // Stop before 0003 adds cleanup_policy. This reproduces an rc.1 database whose one-shot
    // migration created a referenced file after the fixed journal timestamp used by the first
    // implementation of this backfill.
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0003_slow_proudstar'))
    const oldFixedCutoff = 1785514531244
    const fileCreatedAt = oldFixedCutoff + 60_000
    const migrationCompletedAt = fileCreatedAt + 60_000
    const fileEntryId = 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa'

    sqlite
      .prepare(
        `INSERT INTO file_entry
          (id, origin, name, ext, size, external_path, created_at, updated_at, deleted_at)
         VALUES (?, 'internal', 'late-rc1-logo', 'png', 1, NULL, ?, ?, NULL)`
      )
      .run(fileEntryId, fileCreatedAt, fileCreatedAt)
    sqlite
      .prepare(
        `INSERT INTO user_provider (provider_id, name, order_key, created_at, updated_at)
         VALUES ('late-rc1-provider', 'Late RC1', 'a0', ?, ?)`
      )
      .run(fileCreatedAt, fileCreatedAt)
    sqlite
      .prepare(
        `INSERT INTO provider_logo_file_ref (id, file_entry_id, source_id, created_at, updated_at)
         VALUES ('bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb', ?, 'late-rc1-provider', ?, ?)`
      )
      .run(fileEntryId, fileCreatedAt, fileCreatedAt)
    sqlite
      .prepare(
        `INSERT INTO app_state (key, value, description, created_at, updated_at)
         VALUES ('migration_v2_status', ?, NULL, ?, ?)`
      )
      .run(
        JSON.stringify({ status: 'completed', completedAt: migrationCompletedAt, version: '2.0.0', error: null }),
        migrationCompletedAt,
        migrationCompletedAt
      )

    applyMigrations(db, resolveMigrationsPath())
    new LegacyFileCleanupPolicySeeder().run(db)

    expect(sqlite.prepare(`SELECT cleanup_policy FROM file_entry WHERE id = ?`).get(fileEntryId)).toEqual({
      cleanup_policy: 'delete_when_unreferenced'
    })
  })

  it('backfills cleanup policy only for referenced files present at one-shot migration completion', () => {
    applyMigrations(db, resolveMigrationsPath())
    const migrationCompletedAt = 1785514531244
    const legacyReferenced = 'aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa'
    const legacyUnreferenced = 'bbbbbbbb-bbbb-7bbb-8bbb-bbbbbbbbbbbb'
    const recentReferenced = 'cccccccc-cccc-7ccc-8ccc-cccccccccccc'
    const legacyChat = 'dddddddd-dddd-7ddd-8ddd-dddddddddddd'
    const legacyPainting = 'eeeeeeee-eeee-7eee-8eee-eeeeeeeeeeee'
    const legacyReferencedLater = 'abababab-abab-7aba-8aba-abababababab'
    const legacyUserRetained = 'acacacac-acac-7aca-8aca-acacacacacac'
    const insertEntry = sqlite.prepare(
      `INSERT INTO file_entry
        (id, origin, name, ext, size, external_path, cleanup_policy, created_at, updated_at, deleted_at)
       VALUES (?, 'internal', ?, 'png', 1, NULL, 'manual', ?, ?, NULL)`
    )
    insertEntry.run(legacyReferenced, 'legacy-referenced', migrationCompletedAt - 1, migrationCompletedAt - 1)
    insertEntry.run(legacyUnreferenced, 'legacy-unreferenced', migrationCompletedAt - 1, migrationCompletedAt - 1)
    insertEntry.run(recentReferenced, 'recent-referenced', migrationCompletedAt + 1, migrationCompletedAt + 1)
    insertEntry.run(legacyChat, 'legacy-chat', migrationCompletedAt - 1, migrationCompletedAt - 1)
    insertEntry.run(legacyPainting, 'legacy-painting', migrationCompletedAt - 1, migrationCompletedAt - 1)
    insertEntry.run(
      legacyReferencedLater,
      'legacy-referenced-later',
      migrationCompletedAt - 1,
      migrationCompletedAt - 1
    )
    insertEntry.run(legacyUserRetained, 'legacy-user-retained', migrationCompletedAt - 1, migrationCompletedAt + 1)

    sqlite
      .prepare(
        `INSERT INTO app_state (key, value, description, created_at, updated_at)
         VALUES ('migration_v2_status', ?, NULL, ?, ?)`
      )
      .run(
        JSON.stringify({ status: 'completed', completedAt: migrationCompletedAt, version: '2.0.0', error: null }),
        migrationCompletedAt,
        migrationCompletedAt
      )

    const insertProvider = sqlite.prepare(
      `INSERT INTO user_provider (provider_id, name, order_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    insertProvider.run('legacy-provider', 'Legacy', 'a0', migrationCompletedAt - 1, migrationCompletedAt - 1)
    insertProvider.run('recent-provider', 'Recent', 'a1', migrationCompletedAt + 1, migrationCompletedAt + 1)
    insertProvider.run('later-provider', 'Later', 'a2', migrationCompletedAt + 1, migrationCompletedAt + 1)
    insertProvider.run('retained-provider', 'Retained', 'a3', migrationCompletedAt - 1, migrationCompletedAt - 1)
    const insertRef = sqlite.prepare(
      `INSERT INTO provider_logo_file_ref (id, file_entry_id, source_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    insertRef.run(
      '11111111-1111-7111-8111-111111111111',
      legacyReferenced,
      'legacy-provider',
      migrationCompletedAt - 1,
      migrationCompletedAt - 1
    )
    insertRef.run(
      '22222222-2222-7222-8222-222222222222',
      recentReferenced,
      'recent-provider',
      migrationCompletedAt + 1,
      migrationCompletedAt + 1
    )
    insertRef.run(
      '23232323-2323-7323-8323-232323232323',
      legacyReferencedLater,
      'later-provider',
      migrationCompletedAt + 1,
      migrationCompletedAt + 1
    )
    insertRef.run(
      '24242424-2424-7424-8424-242424242424',
      legacyUserRetained,
      'retained-provider',
      migrationCompletedAt - 1,
      migrationCompletedAt - 1
    )

    sqlite
      .prepare(
        `INSERT INTO topic (id, name, order_key, last_activity_at, created_at, updated_at)
         VALUES ('33333333-3333-7333-8333-333333333333', 'Legacy topic', 'a0', ?, ?, ?)`
      )
      .run(migrationCompletedAt - 1, migrationCompletedAt - 1, migrationCompletedAt - 1)
    sqlite
      .prepare(
        `INSERT INTO message
          (id, parent_id, topic_id, role, data, status, created_at, updated_at)
         VALUES
          ('44444444-4444-7444-8444-444444444444', NULL, '33333333-3333-7333-8333-333333333333',
           'root', '{"parts":[]}', 'success', ?, ?),
          ('55555555-5555-7555-8555-555555555555', '44444444-4444-7444-8444-444444444444',
           '33333333-3333-7333-8333-333333333333', 'user', '{"parts":[]}', 'success', ?, ?)`
      )
      .run(migrationCompletedAt - 1, migrationCompletedAt - 1, migrationCompletedAt - 1, migrationCompletedAt - 1)
    sqlite
      .prepare(
        `INSERT INTO chat_message_file_ref (id, file_entry_id, source_id, role, created_at, updated_at)
         VALUES ('66666666-6666-7666-8666-666666666666', ?, '55555555-5555-7555-8555-555555555555',
                 'attachment', ?, ?)`
      )
      .run(legacyChat, migrationCompletedAt - 1, migrationCompletedAt - 1)

    sqlite
      .prepare(
        `INSERT INTO painting (id, provider_id, prompt, order_key, created_at, updated_at)
         VALUES ('77777777-7777-7777-8777-777777777777', 'legacy-provider', 'Legacy painting', 'a0', ?, ?)`
      )
      .run(migrationCompletedAt - 1, migrationCompletedAt - 1)
    sqlite
      .prepare(
        `INSERT INTO painting_file_ref (id, file_entry_id, source_id, role, created_at, updated_at)
         VALUES ('88888888-8888-7888-8888-888888888888', ?, '77777777-7777-7777-8777-777777777777',
                 'output', ?, ?)`
      )
      .run(legacyPainting, migrationCompletedAt - 1, migrationCompletedAt - 1)

    new LegacyFileCleanupPolicySeeder().run(db)

    expect(sqlite.prepare(`SELECT name, cleanup_policy FROM file_entry ORDER BY name`).all()).toEqual([
      { name: 'legacy-chat', cleanup_policy: 'delete_when_unreferenced' },
      { name: 'legacy-painting', cleanup_policy: 'delete_when_unreferenced' },
      { name: 'legacy-referenced', cleanup_policy: 'delete_when_unreferenced' },
      { name: 'legacy-referenced-later', cleanup_policy: 'manual' },
      { name: 'legacy-unreferenced', cleanup_policy: 'manual' },
      { name: 'legacy-user-retained', cleanup_policy: 'manual' },
      { name: 'recent-referenced', cleanup_policy: 'manual' }
    ])
  })

  it('enables existing skills globally', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0008_abnormal_may_parker'))
    const now = Date.now()
    sqlite
      .prepare(
        `INSERT INTO agent_global_skill
          (id, name, folder_name, source, tags, content_hash, is_enabled, created_at, updated_at)
         VALUES ('skill-migrate', 'Skill', 'skill', 'local', '[]', 'hash', 0, ?, ?)`
      )
      .run(now, now)

    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare(`SELECT is_enabled FROM agent_global_skill WHERE id = 'skill-migrate'`).get()).toEqual({
      is_enabled: 1
    })
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
  })

  it('preserves populated prompts when adding visibility and bindings', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0015_chief_morgan_stark'))
    sqlite
      .prepare(
        `INSERT INTO prompt (id, title, content, order_key, created_at, updated_at)
         VALUES
          ('prompt-migrate-one', 'First title', 'First content', 'a0', 101, 201),
          ('prompt-migrate-two', 'Second title', 'Second content', 'a1', 102, 202)`
      )
      .run()

    applyMigrations(db, resolveMigrationsPath())

    expect(
      sqlite
        .prepare(
          `SELECT id, title, content, visibility, order_key, created_at, updated_at FROM prompt ORDER BY order_key`
        )
        .all()
    ).toEqual([
      {
        id: 'prompt-migrate-one',
        title: 'First title',
        content: 'First content',
        visibility: 'global',
        order_key: 'a0',
        created_at: 101,
        updated_at: 201
      },
      {
        id: 'prompt-migrate-two',
        title: 'Second title',
        content: 'Second content',
        visibility: 'global',
        order_key: 'a1',
        created_at: 102,
        updated_at: 202
      }
    ])

    const tableDefinitions = sqlite
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('prompt', 'prompt_binding')`)
      .all() as Array<{ name: string; sql: string }>
    expect(tableDefinitions.find((table) => table.name === 'prompt')?.sql).toContain('prompt_visibility_check')
    expect(tableDefinitions.find((table) => table.name === 'prompt_binding')?.sql).toContain(
      'prompt_binding_target_type_check'
    )
    expect(
      sqlite
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('prompt', 'prompt_binding')`)
        .all()
        .map((row) => (row as { name: string }).name)
    ).toEqual(
      expect.arrayContaining([
        'prompt_order_key_idx',
        'prompt_binding_target_idx',
        'prompt_binding_target_order_key_idx'
      ])
    )
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
  })

  it('backfills cancel_requested_at from updated_at only for cancel-requested job rows', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0020_wooden_fat_cobra'))
    const now = Date.now()
    const insert = sqlite.prepare(
      `INSERT INTO job
        (id, type, status, priority, queue, scheduled_at, started_at, finished_at, attempt, max_attempts, input, cancel_requested, metadata, created_at, updated_at)
       VALUES (?, 'trash.purge', ?, 0, 'trash.purge', ?, ?, ?, 0, 1, '{}', ?, '{}', ?, ?)`
    )
    // Leftover cancel-requested running row: the cancel tx was its last write,
    // so updated_at approximates the request time the new column records.
    insert.run('job-leftover', 'running', now - 9_000, now - 8_000, null, 1, now - 9_000, now - 5_000)
    // Live-cancelled terminal row: settled at updated_at.
    insert.run('job-cancelled', 'cancelled', now - 20_000, now - 19_000, now - 15_000, 1, now - 20_000, now - 15_000)
    // Terminal row whose updated_at was bumped by a post-terminal no-op cancel:
    // the backfill must cap at finished_at, not adopt the later bump.
    insert.run('job-noop-bumped', 'cancelled', now - 50_000, now - 49_000, now - 40_000, 1, now - 50_000, now - 10_000)
    insert.run('job-completed', 'completed', now - 30_000, now - 29_000, now - 25_000, 0, now - 30_000, now - 25_000)

    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare(`SELECT id, cancel_requested_at FROM job ORDER BY id`).all()).toEqual([
      { id: 'job-cancelled', cancel_requested_at: now - 15_000 },
      { id: 'job-completed', cancel_requested_at: null },
      { id: 'job-leftover', cancel_requested_at: now - 5_000 },
      { id: 'job-noop-bumped', cancel_requested_at: now - 40_000 }
    ])
  })

  it('backfills conversation activity from message phases without losing populated rows', () => {
    // Pinned to the 0007 backfill migration: the default tip baseline would drift
    // forward past it once a later migration exists, and the NOT NULL
    // last_activity_at recreate would reject the seed rows below.
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0007_flimsy_mentor'))

    sqlite
      .prepare(
        `INSERT INTO topic (id, name, order_key, created_at, updated_at)
         VALUES ('topic-activity', 'Topic', 'a0', 100, 900)`
      )
      .run()
    for (const row of [
      ['message-root', null, 'root', 'success', 100, 100],
      ['message-user', 'message-root', 'user', 'success', 200, 800],
      ['message-assistant', 'message-user', 'assistant', 'success', 300, 700],
      ['message-pending', 'message-assistant', 'assistant', 'pending', 400, 1200],
      ['message-system', 'message-assistant', 'system', 'success', 900, 900]
    ] as const) {
      sqlite
        .prepare(
          `INSERT INTO message
            (id, parent_id, topic_id, role, data, searchable_text, status, siblings_group_id, created_at, updated_at, deleted_at)
           VALUES (?, ?, 'topic-activity', ?, '{"parts":[]}', '', ?, 0, ?, ?, NULL)`
        )
        .run(...row)
    }
    sqlite
      .prepare(
        `INSERT INTO message
          (id, parent_id, topic_id, role, data, searchable_text, status, siblings_group_id, created_at, updated_at, deleted_at)
         VALUES ('message-deleted', 'message-assistant', 'topic-activity', 'assistant', '{"parts":[]}', '', 'success', 0, 500, 2000, 2000)`
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO topic (id, name, order_key, created_at, updated_at)
         VALUES ('topic-empty-activity', 'Empty Topic', 'a1', 125, 900)`
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO topic (id, name, order_key, created_at, updated_at)
         VALUES ('topic-deleted-only-activity', 'Deleted History Topic', 'a2', 150, 900)`
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO message
          (id, parent_id, topic_id, role, data, searchable_text, status, siblings_group_id, created_at, updated_at, deleted_at)
         VALUES
          ('deleted-only-root', NULL, 'topic-deleted-only-activity', 'root', '{"parts":[]}', '', 'success', 0, 150, 150, NULL),
          ('deleted-only-user', 'deleted-only-root', 'topic-deleted-only-activity', 'user', '{"parts":[]}', '', 'success', 0, 550, 3000, 3000),
          ('deleted-only-assistant', 'deleted-only-user', 'topic-deleted-only-activity', 'assistant', '{"parts":[]}', '', 'success', 0, 600, 4000, 4000)`
      )
      .run()

    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare(`SELECT last_activity_at FROM topic WHERE id = 'topic-activity'`).get()).toEqual({
      last_activity_at: 700
    })
    expect(sqlite.prepare(`SELECT last_activity_at FROM topic WHERE id = 'topic-empty-activity'`).get()).toEqual({
      last_activity_at: 125
    })
    expect(sqlite.prepare(`SELECT last_activity_at FROM topic WHERE id = 'topic-deleted-only-activity'`).get()).toEqual(
      { last_activity_at: 600 }
    )
    expect(sqlite.prepare(`SELECT count(*) AS count FROM message WHERE topic_id = 'topic-activity'`).get()).toEqual({
      count: 6
    })
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
    expect(String(sqlite.pragma('integrity_check', { simple: true }))).toBe('ok')
  })
  it('preserves pre-avatar chat data and refs while adding avatar ownership and the author role', () => {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0036_assistant_avatar'))
    const emoji = '👩🏽‍💻'
    sqlite
      .prepare(
        'INSERT INTO assistant (id, name, emoji, settings, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run('avatar-owner', 'Author', emoji, '{}', 'a0', 101, 202)
    sqlite
      .prepare(
        'INSERT INTO topic (id, name, assistant_id, order_key, last_activity_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run('avatar-topic', 'History', 'avatar-owner', 'a0', 303, 101, 303)
    sqlite
      .prepare(
        'INSERT INTO message (id, topic_id, parent_id, role, data, searchable_text, status, siblings_group_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run('avatar-root', 'avatar-topic', null, 'root', '{"parts":[]}', '', 'success', 0, 101, 101)
    const parts = JSON.stringify({
      parts: [
        {
          type: 'file',
          mediaType: 'image/webp',
          url: 'file:///legacy/image.webp',
          providerMetadata: { cherry: { fileEntryId: 'avatar-file-1' } }
        },
        {
          type: 'tool-fetch',
          state: 'output-available',
          toolCallId: 'call',
          input: {},
          output: { $persistedToolOutput: { fileEntryId: 'avatar-file-2' } }
        }
      ]
    })
    sqlite
      .prepare(
        'INSERT INTO message (id, topic_id, parent_id, role, data, message_snapshot, searchable_text, status, siblings_group_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        'avatar-message',
        'avatar-topic',
        'avatar-root',
        'assistant',
        parts,
        JSON.stringify({ id: 'avatar-owner', name: 'Author', emoji, model: { id: 'm', name: 'M', provider: 'p' } }),
        'legacy bytes',
        'success',
        0,
        202,
        303
      )
    const insertFile = sqlite.prepare(
      "INSERT INTO file_entry (id, origin, name, ext, size, cleanup_policy, created_at, updated_at) VALUES (?, 'internal', 'image', 'webp', 3, 'delete_when_unreferenced', 100, 200)"
    )
    insertFile.run('avatar-file-1')
    insertFile.run('avatar-file-2')
    const insertRef = sqlite.prepare(
      'INSERT INTO chat_message_file_ref (id, file_entry_id, source_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, 111, 222)'
    )
    insertRef.run('legacy-attachment', 'avatar-file-1', 'avatar-message', 'attachment')
    insertRef.run('legacy-output', 'avatar-file-2', 'avatar-message', 'tool_output')
    const tables = ['assistant', 'topic', 'message', 'file_entry', 'chat_message_file_ref']
    const before = tables.map((table) => sqlite.prepare('SELECT * FROM ' + table + ' ORDER BY id').all())
    sqlite.close()
    sqlite = new Database(join(tempDir, 'test.db'))
    db = drizzle({ client: sqlite, casing: 'snake_case' })
    applyMigrations(db, resolveMigrationsPath())
    expect(tables.map((table) => sqlite.prepare('SELECT * FROM ' + table + ' ORDER BY id').all())).toEqual(before)
    expect(sqlite.prepare('SELECT hex(emoji) AS bytes FROM assistant').get()).toEqual({
      bytes: Buffer.from(emoji).toString('hex').toUpperCase()
    })
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    const authorRef = sqlite.prepare(
      "INSERT INTO chat_message_file_ref (id, file_entry_id, source_id, role, created_at, updated_at) VALUES (?, ?, 'avatar-message', ?, 333, 444)"
    )
    authorRef.run('frozen-avatar', 'avatar-file-1', 'author_avatar')
    expect(() => authorRef.run('illegal', 'avatar-file-1', 'bad_role')).toThrow(/CHECK/)
    expect(() => authorRef.run('duplicate', 'avatar-file-1', 'author_avatar')).toThrow(/UNIQUE/)
    expect(() => authorRef.run('missing-file', 'missing', 'author_avatar')).toThrow(/FOREIGN KEY/)
    const ownerRef = sqlite.prepare(
      'INSERT INTO assistant_avatar_file_ref (id, file_entry_id, source_id, created_at, updated_at) VALUES (?, ?, ?, 333, 444)'
    )
    expect(() => ownerRef.run('missing-file', 'absent', 'avatar-owner')).toThrow(/FOREIGN KEY/)
    ownerRef.run('owner-slot', 'avatar-file-1', 'avatar-owner')
    expect(() => ownerRef.run('duplicate-slot', 'avatar-file-2', 'avatar-owner')).toThrow(/UNIQUE/)
    expect(() => ownerRef.run('missing-owner', 'avatar-file-1', 'absent')).toThrow(/FOREIGN KEY/)
    for (const [table, indexes] of [
      ['assistant_avatar_file_ref', ['aafr_entry_id_idx', 'aafr_source_id_idx']],
      ['chat_message_file_ref', ['cmfr_entry_id_idx', 'cmfr_source_id_idx', 'cmfr_unique_idx']]
    ] as const) {
      const actual = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name")
        .all(table)
      expect(actual).toEqual([...indexes].sort().map((name) => ({ name })))
      const fks = sqlite.pragma('foreign_key_list(' + table + ')') as Array<{ table: string; on_delete: string }>
      expect(
        fks.map((fk) => ({ table: fk.table, on_delete: fk.on_delete })).sort((a, b) => a.table.localeCompare(b.table))
      ).toEqual([
        { table: table === 'assistant_avatar_file_ref' ? 'assistant' : 'file_entry', on_delete: 'CASCADE' },
        { table: table === 'assistant_avatar_file_ref' ? 'file_entry' : 'message', on_delete: 'CASCADE' }
      ])
    }
    const after = tables.map((table) => sqlite.prepare('SELECT * FROM ' + table + ' ORDER BY id').all())
    applyMigrations(db, resolveMigrationsPath())
    expect(tables.map((table) => sqlite.prepare('SELECT * FROM ' + table + ' ORDER BY id').all())).toEqual(after)
    expect(sqlite.prepare('SELECT count(*) AS n FROM assistant_avatar_file_ref').get()).toEqual({ n: 1 })
    sqlite.prepare("DELETE FROM assistant WHERE id='avatar-owner'").run()
    expect(sqlite.prepare('SELECT * FROM assistant_avatar_file_ref').all()).toEqual([])
    expect(sqlite.prepare('SELECT count(*) AS n FROM chat_message_file_ref').get()).toEqual({ n: 3 })
    sqlite.prepare("DELETE FROM file_entry WHERE id='avatar-file-2'").run()
    expect(sqlite.prepare('SELECT count(*) AS n FROM chat_message_file_ref').get()).toEqual({ n: 2 })
    sqlite.prepare("DELETE FROM message WHERE id='avatar-message'").run()
    expect(sqlite.prepare('SELECT * FROM chat_message_file_ref').all()).toEqual([])
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
    expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
  })

  /** The tables the chain drops, plus the full-text index of agent session messages and its shadow tables. */
  const droppedTables = [
    'agent',
    'agent_avatar_file_ref',
    'agent_channel',
    'agent_channel_session',
    'agent_channel_task',
    'agent_knowledge_base',
    'agent_mcp_server',
    'agent_provider',
    'agent_provider_binding',
    'agent_runtime_backend',
    'agent_session',
    'agent_session_context',
    'agent_session_message',
    'agent_session_message_file_ref',
    'agent_session_message_part',
    'agent_session_tool_output',
    'agent_skill',
    'agent_workspace',
    'remote_command',
    'agent_session_message_fts',
    'agent_session_message_fts_config',
    'agent_session_message_fts_data',
    'agent_session_message_fts_docsize',
    'agent_session_message_fts_idx'
  ]

  /** The tables whose rows all belong to mini apps. */
  const miniAppTables = [
    'mini_app',
    'mini_app_file_ref',
    'mini_app_grant',
    'mini_app_installation',
    'mini_app_logo_file_ref'
  ]

  /** The table of the starred and expanded state of the notes sidebar. */
  const notesTables = ['note']

  function schemaObjectNames(type: string): Array<{ name: string; tbl_name: string }> {
    return sqlite
      .prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all(type) as Array<{ name: string; tbl_name: string }>
  }

  /** Every row of every table as sorted text, so two states of one database can be compared. */
  function databaseRows(): Record<string, string[]> {
    return Object.fromEntries(
      schemaObjectNames('table').map(({ name }) => [
        name,
        sqlite
          .prepare('SELECT * FROM "' + name + '"')
          .all()
          .map((row) => JSON.stringify(row))
          .sort()
      ])
    )
  }

  /** Runs one INSERT per row. */
  function insertRows(sql: string, rows: readonly (readonly unknown[])[]): void {
    const statement = sqlite.prepare(sql)
    for (const row of rows) statement.run(...row)
  }

  /** Brings the database to the baseline of migration 0044, where foreign keys are enforced while it is seeded. */
  function useAgentProviderStorageBaseline(): void {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0044_agent_provider_storage'))
    sqlite.pragma('foreign_keys = ON')
  }

  /** No row may point at a missing row, and running the chain again must leave every row as it is. */
  function expectHealthyMigratedDatabase(): void {
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
    expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
    const once = databaseRows()
    applyMigrations(db, resolveMigrationsPath())
    expect(databaseRows()).toEqual(once)
  }

  it('keeps chat, job, pin, tag, group, notification and state rows while dropping the agent tables', () => {
    useAgentProviderStorageBaseline()
    const now = Date.now()
    // Every database the app has started holds the triggers that feed the index of agent session messages.
    sqlite.exec(`CREATE TRIGGER agent_session_message_ai AFTER INSERT ON agent_session_message BEGIN
  UPDATE agent_session_message SET fts_rowid = (SELECT COALESCE(MAX(fts_rowid), 0) + 1 FROM agent_session_message) WHERE id = NEW.id;
  INSERT INTO agent_session_message_fts(rowid, searchable_text)
  SELECT fts_rowid, searchable_text FROM agent_session_message WHERE id = NEW.id;
END;
CREATE TRIGGER agent_session_message_ad AFTER DELETE ON agent_session_message BEGIN
  INSERT INTO agent_session_message_fts(agent_session_message_fts, rowid, searchable_text)
  VALUES ('delete', OLD.fts_rowid, OLD.searchable_text);
END;
CREATE TRIGGER agent_session_message_au AFTER UPDATE OF searchable_text ON agent_session_message
WHEN OLD.searchable_text IS NOT NEW.searchable_text BEGIN
  INSERT INTO agent_session_message_fts(agent_session_message_fts, rowid, searchable_text)
  VALUES ('delete', OLD.fts_rowid, OLD.searchable_text);
  INSERT INTO agent_session_message_fts(rowid, searchable_text) VALUES (NEW.fts_rowid, NEW.searchable_text);
END`)
    const insertUsage = `INSERT INTO ai_usage_record
      (id, request_id, record_kind, request_count, message_kind, message_id, provider_id, model_id,
       source_type, source_id, source_name, modality, api_key_attribution, total_tokens, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'language', 'unknown', ?, ?)`
    const insertNotification = `INSERT INTO notification_record
      (id, event_key, category, kind, title, message, created_at, read_at, target)
      VALUES (?, ?, 'system', 'task-result', ?, ?, ?, ?, ?)`
    const insertSchedule = `INSERT INTO job_schedule
      (id, type, name, trigger, job_input_template, catch_up_policy, created_at, updated_at)
      VALUES (?, ?, ?, ?, '{}', ?, ?, ?)`
    const insertJob = `INSERT INTO job
      (id, type, status, queue, schedule_id, scheduled_at, finished_at, input, created_at, updated_at)
      VALUES (?, ?, 'completed', ?, ?, ?, ?, '{}', ?, ?)`
    const insertFileRef = `INSERT INTO job_file_ref (id, file_entry_id, source_id, role, created_at, updated_at)
      VALUES (?, 'file-job', ?, 'input', ?, ?)`
    const insertGroup =
      'INSERT INTO "group" (id, entity_type, name, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    const insertTag = 'INSERT INTO tag (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)'
    const insertEntityTag =
      'INSERT INTO entity_tag (entity_type, entity_id, tag_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    const insertPin =
      'INSERT INTO pin (id, entity_type, entity_id, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    const insertState = 'INSERT INTO app_state (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)'
    const interval = JSON.stringify({ kind: 'interval', ms: 60_000 })
    const skipMissed = JSON.stringify({ kind: 'skip-missed' })

    // Rows that stay.
    insertRows(
      `INSERT INTO file_entry (id, origin, name, ext, size, created_at, updated_at)
      VALUES (?, 'internal', ?, 'png', 12, ?, ?)`,
      [
        ['file-artifact', 'output', now, now],
        ['file-job', 'input', now, now]
      ]
    )
    insertRows(insertGroup, [
      ['group-assistant', 'assistant', 'Work', 'a0', now, now],
      ['group-knowledge', 'knowledge', 'Papers', 'a1', now, now],
      ['group-topic', 'topic', 'Trips', 'a2', now, now]
    ])
    insertRows(
      `INSERT INTO assistant (id, name, emoji, settings, group_id, order_key, created_at, updated_at)
      VALUES ('assistant-1', 'Author', '👩🏽‍💻', '{}', 'group-assistant', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO knowledge_base
      (id, name, order_key, group_id, status, chunk_size, chunk_overlap, created_at, updated_at)
      VALUES ('knowledge-1', 'Manuals', 'a0', 'group-knowledge', 'completed', 1000, 200, ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO topic (id, name, assistant_id, order_key, last_activity_at, created_at, updated_at)
      VALUES ('topic-1', 'History', 'assistant-1', 'a0', ?, ?, ?)`,
      [[now, now, now]]
    )
    insertRows(
      `INSERT INTO artifact (id, topic_id, file_entry_id, title, size, reported_at)
      VALUES ('artifact-topic', 'topic-1', 'file-artifact', 'output.png', 12, ?)`,
      [[now]]
    )
    insertRows(insertUsage, [
      [
        'usage-chat',
        'request-chat',
        'invocation',
        1,
        'chat',
        'chat-message-1',
        'openai',
        'gpt-4o',
        'assistant',
        'assistant-1',
        'Author',
        120,
        now
      ],
      [
        'usage-legacy-chat',
        'request-legacy-chat',
        'legacy-aggregate',
        3,
        'chat',
        'chat-message-1',
        null,
        null,
        null,
        null,
        null,
        300,
        now
      ]
    ])
    insertRows(
      `INSERT INTO prompt (id, title, content, visibility, order_key, created_at, updated_at)
      VALUES ('prompt-1', 'Style', 'Be brief', 'global', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO prompt_binding (prompt_id, target_type, target_id, order_key, created_at, updated_at)
      VALUES ('prompt-1', 'assistant', 'assistant-1', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO api_gateway_paired_device
      (id, name, platform, created_at, updated_at, peer_identity, configuration_grant_id, agent_grant_id)
      VALUES ('phone', 'Phone', 'ios', ?, ?, NULL, 'grant-config', 'grant-agent')`,
      [[now, now]]
    )
    insertRows(insertSchedule, [['schedule-trash', 'trash.purge', '', interval, skipMissed, now, now]])
    insertRows(insertJob, [['job-trash', 'trash.purge', 'trash.purge', 'schedule-trash', now, now, now, now]])
    insertRows(insertFileRef, [['ref-trash', 'job-trash', now, now]])
    insertRows(insertTag, [
      ['tag-shared', 'shared', now, now],
      ['tag-work', 'work', now, now],
      ['tag-unused', 'later', now, now]
    ])
    insertRows(insertEntityTag, [
      ['assistant', 'assistant-1', 'tag-shared', now, now],
      ['assistant', 'assistant-1', 'tag-work', now, now]
    ])
    insertRows(insertPin, [
      ['pin-topic', 'topic', 'topic-1', 'a0', now, now],
      ['pin-assistant', 'assistant', 'assistant-1', 'a1', now, now]
    ])
    insertRows(insertNotification, [
      [
        'notification-topic',
        'task-result:["assistant","result-1"]',
        'Reply ready',
        'Author replied',
        now,
        null,
        JSON.stringify({ kind: 'conversation', conversationType: 'assistant', conversationId: 'topic-1' })
      ],
      [
        'notification-usage',
        'usage-budget',
        'Budget',
        '80% used',
        now,
        now,
        JSON.stringify({ kind: 'settings', tab: 'usage' })
      ],
      ['notification-release', 'release-1.2.0', 'Release', '1.2.0', now, null, null]
    ])
    insertRows(insertState, [
      ['seedRunner:bootstrapCompleted', '{"completedAt":1}', now, now],
      ['seed:preference', '{"version":"1"}', now, now],
      ['artifact:past-outputs:v2', '{"completedAt":1}', now, now],
      ['notification:consumed:task-result:["assistant","result-1"]', 'true', now, now]
    ])
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['chat.code.execution.enabled', 'false', now, now],
        ['app.browser.agent_control.enabled', 'true', now, now],
        ['feature.binary.tools', '[{"name":"uv"}]', now, now],
        ['app.language', '"zh-CN"', now, now]
      ]
    )
    const keptSql = [
      'SELECT id, topic_id, file_entry_id, title, size, reported_at FROM artifact ORDER BY id',
      'SELECT * FROM ai_usage_record ORDER BY id',
      'SELECT * FROM prompt_binding ORDER BY target_id',
      'SELECT id, name, platform, created_at, updated_at, peer_identity, configuration_grant_id FROM api_gateway_paired_device ORDER BY id',
      'SELECT * FROM job_schedule ORDER BY id',
      'SELECT * FROM job ORDER BY id',
      'SELECT * FROM job_file_ref ORDER BY id',
      'SELECT * FROM pin ORDER BY id',
      'SELECT * FROM tag ORDER BY id',
      'SELECT * FROM entity_tag ORDER BY entity_type, entity_id, tag_id',
      'SELECT * FROM "group" ORDER BY id',
      'SELECT * FROM notification_record ORDER BY id',
      'SELECT * FROM preference ORDER BY key',
      'SELECT * FROM app_state ORDER BY key'
    ]
    const keptRows = (): unknown[][] => keptSql.map((sql) => sqlite.prepare(sql).all())
    const before = keptRows()
    const tablesBefore = schemaObjectNames('table').map(({ name }) => name)

    // Rows of agents and scheduled tasks.
    insertRows(
      `INSERT INTO agent_workspace (id, name, path, type, order_key, created_at, updated_at)
      VALUES ('workspace-1', 'Research', '/tmp/research', 'user', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO agent (id, type, name, instructions, order_key, created_at, updated_at)
      VALUES ('agent-1', 'primary', 'Researcher', '', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO agent_session (id, agent_id, name, workspace_id, order_key, last_activity_at, created_at, updated_at)
      VALUES ('session-1', 'agent-1', 'Notes', 'workspace-1', 'a0', ?, ?, ?)`,
      [[now, now, now]]
    )
    insertRows(
      `INSERT INTO agent_session_message (id, session_id, role, data, searchable_text, status, created_at, updated_at)
      VALUES ('agent-message-1', 'session-1', 'root', '{"parts":[]}', 'agent output', 'success', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO artifact (id, agent_id, session_id, path, title, size, reported_at)
      VALUES ('artifact-session', 'agent-1', 'session-1', '/tmp/research/output.png', 'output.png', 12, ?)`,
      [[now]]
    )
    insertRows(insertUsage, [
      [
        'usage-agent-session',
        'request-agent-session',
        'invocation',
        1,
        'agent-session',
        'agent-message-1',
        'openai',
        'gpt-4o',
        'agent',
        'agent-1',
        'Researcher',
        300,
        now
      ],
      [
        'usage-agent-source',
        'request-agent-source',
        'invocation',
        1,
        null,
        null,
        'openai',
        'gpt-4o',
        'agent',
        'agent-1',
        'Researcher',
        400,
        now
      ],
      [
        'usage-local-runtime',
        'request-local-runtime',
        'invocation',
        1,
        null,
        null,
        'local-agent:kilo',
        'kilo',
        null,
        null,
        null,
        500,
        now
      ],
      [
        'usage-legacy-agent-session',
        'request-legacy-agent-session',
        'legacy-aggregate',
        2,
        'agent-session',
        'agent-message-1',
        null,
        null,
        'agent',
        'agent-1',
        'Researcher',
        600,
        now
      ]
    ])
    insertRows(
      `INSERT INTO prompt_binding (prompt_id, target_type, target_id, order_key, created_at, updated_at)
      VALUES ('prompt-1', 'agent', 'agent-1', 'a1', ?, ?)`,
      [[now, now]]
    )
    insertRows(insertSchedule, [['schedule-task', 'agent.task', 'daily-report', interval, skipMissed, now, now]])
    insertRows(insertJob, [
      ['job-task', 'agent.task', 'agent:agent-1', 'schedule-task', now, now, now, now],
      ['job-task-unscheduled', 'agent.task', 'agent:agent-1', null, now, now, now, now]
    ])
    insertRows(insertFileRef, [['ref-task', 'job-task', now, now]])
    insertRows(insertPin, [
      ['pin-agent', 'agent', 'agent-1', 'a2', now, now],
      ['pin-session', 'session', 'session-1', 'a3', now, now],
      ['pin-workspace', 'workspace', 'workspace-1', 'a4', now, now]
    ])
    insertRows(insertTag, [['tag-agent', 'agent only', now, now]])
    insertRows(insertEntityTag, [
      ['agent', 'agent-1', 'tag-agent', now, now],
      ['session', 'session-1', 'tag-agent', now, now],
      ['agent', 'agent-1', 'tag-shared', now, now]
    ])
    insertRows(insertGroup, [
      ['group-agent', 'agent', 'Research', 'a3', now, now],
      ['group-session', 'session', 'Notes', 'a4', now, now],
      ['group-workspace', 'workspace', 'Workspaces', 'a5', now, now]
    ])
    insertRows(
      `INSERT INTO assistant (id, name, emoji, settings, group_id, order_key, created_at, updated_at)
      VALUES ('assistant-2', 'Stray', '🧪', '{}', 'group-agent', 'a1', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO knowledge_base
      (id, name, order_key, group_id, status, chunk_size, chunk_overlap, created_at, updated_at)
      VALUES ('knowledge-2', 'Notes', 'a1', 'group-session', 'completed', 1000, 200, ?, ?)`,
      [[now, now]]
    )
    insertRows(insertNotification, [
      [
        'notification-task',
        'task-result:["scheduled-task","result-2"]',
        'Task failed',
        'daily-report failed',
        now,
        null,
        JSON.stringify({ kind: 'scheduled-task', taskId: 'schedule-task', runId: 'job-task' })
      ],
      [
        'notification-agent',
        'task-result:["agent","result-3"]',
        'Reply ready',
        'Researcher replied',
        now,
        null,
        JSON.stringify({ kind: 'conversation', conversationType: 'agent', conversationId: 'session-1' })
      ]
    ])
    insertRows(
      insertState,
      [
        'agent-import:operation:operation-1',
        'agent-import:latest:claude-code',
        'conversation-import:session:session-1',
        'conversation-import:message:session-1:message-1',
        'agent-runtime-migration:session-1',
        'artifact:past-outputs:relocated:workspace-1',
        'notification:consumed:task-result:["scheduled-task","result-2"]',
        'notification:consumed:task-result:["agent","result-3"]',
        'seed:retiredAgentRuntime',
        'seed:agentSessionContext',
        'seed:agentSessionMessageTree',
        'seed:cherryAssistant',
        'seed:cherryAssistantInstructionsUpgrade',
        'seed:cherrySupport',
        'seed:scheduled-tasks-shortcut'
      ].map((key) => [key, '{}', now, now])
    )
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['agent.session.display_mode', '"agent"', now, now],
        ['shortcut.agent.workspace.open', '{"binding":["CommandOrControl","O"],"enabled":true}', now, now]
      ]
    )
    expect(sqlite.prepare('SELECT count(*) AS count FROM agent_session_message_fts').get()).toEqual({ count: 1 })

    applyMigrations(db, resolveMigrationsPath())

    expect(keptRows()).toEqual(before)
    expect(schemaObjectNames('table').map(({ name }) => name)).toEqual(
      tablesBefore.filter(
        (name) => !droppedTables.includes(name) && !miniAppTables.includes(name) && !notesTables.includes(name)
      )
    )
    // No index, trigger or view belongs to a dropped table any more.
    expect(
      ['index', 'trigger', 'view']
        .flatMap((type) => schemaObjectNames(type).map(({ tbl_name }) => tbl_name))
        .filter((table) => droppedTables.includes(table))
    ).toEqual([])
    // An assistant or knowledge base grouped with an agent, an agent session or an agent workspace has no group.
    expect(sqlite.prepare('SELECT id, group_id FROM assistant ORDER BY id').all()).toEqual([
      { id: 'assistant-1', group_id: 'group-assistant' },
      { id: 'assistant-2', group_id: null }
    ])
    expect(sqlite.prepare('SELECT id, group_id FROM knowledge_base ORDER BY id').all()).toEqual([
      { id: 'knowledge-1', group_id: 'group-knowledge' },
      { id: 'knowledge-2', group_id: null }
    ])
    const columns = (table: string) =>
      (sqlite.pragma('table_info(' + table + ')') as Array<{ name: string }>).map(({ name }) => name)
    expect(columns('artifact')).toEqual(['id', 'topic_id', 'file_entry_id', 'title', 'size', 'reported_at'])
    expect(columns('api_gateway_paired_device')).toEqual([
      'id',
      'name',
      'platform',
      'created_at',
      'updated_at',
      'peer_identity',
      'configuration_grant_id'
    ])
    expectHealthyMigratedDatabase()
  })

  it('rewrites the preferences of agents and scheduled tasks to the current keys and value shapes', () => {
    useAgentProviderStorageBaseline()
    const now = Date.now()
    const insertPreference = sqlite.prepare(`INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`)
    const put = (key: string, value: unknown): void => {
      insertPreference.run(key, JSON.stringify(value), now, now)
    }
    const shortcut = (providerId: string, resourceId: string) => ({
      type: 'shortcut',
      id: `sidebar-shortcut:${providerId}:${resourceId}`,
      target: { kind: 'resource', locator: { providerId, resourceId } }
    })
    put('chat.code.execution.enabled', false)
    put('app.browser.agent_control.enabled', true)
    put('feature.binary.tools', [{ name: 'uv' }])
    put('app.language', null)
    const kept = sqlite.prepare('SELECT * FROM preference ORDER BY key').all()

    for (const [key, value] of Object.entries({
      'agent.commit_attribution.enabled': true,
      'agent.details.sections': [{ id: 'workspace', visible: true }],
      'agent.icon_type': 'emoji',
      'agent.input.suggestions.enabled': true,
      'agent.input.toolbar.pinned_tools': ['skills'],
      'agent.session.display_mode': 'agent',
      'agent.session.position': 'left',
      'agent.session.sort': { by: 'lastActivityAt', direction: 'desc' },
      'app.computer_use.agent_control.enabled': true,
      'app.computer_use.agent_control.global_input': false,
      'app.computer_use.approved_apps': ['com.example.app'],
      'chat.input.steer_shortcut': { binding: ['CommandOrControl', 'Enter'], enabled: true },
      'feature.agent.file_pane.auto_save': true,
      'feature.agent.file_pane.indent_guides': true,
      'feature.agent.file_pane.scroll_past_end': false,
      'feature.agent.file_pane.show_whitespace': false,
      'feature.agent.file_pane.tab_indent': true,
      'feature.agent.file_pane.tab_size': 2,
      'feature.agent.file_pane.tree_position': 'left',
      'feature.agent.file_pane.word_wrap': true,
      'shortcut.agent.workspace.open': { binding: ['CommandOrControl', 'O'], enabled: true }
    })) {
      put(key, value)
    }
    put('agent.language', '日本語')
    put('ui.sidebar_shortcut', [
      shortcut('core.app', 'agents'),
      shortcut('core.app', 'assistants'),
      { type: 'app', id: 'paintings' },
      { type: 'agent', id: 'agent-1', fallbackLabel: 'Research' },
      { ...shortcut('core.agent', 'agent-1'), fallbackLabel: 'Research' },
      shortcut('core.app', 'scheduled_tasks'),
      { type: 'app', id: 'scheduled_tasks' },
      shortcut('core.agent-session', 'session-1'),
      { ...shortcut('core.topic', 'topic-1'), fallbackLabel: 'History' },
      { type: 'assistant', id: 'assistant-1' }
    ])
    put('ui.launchpad.app_order', ['agents', 'paintings', 'scheduled_tasks', 'knowledge'])
    put('ui.sidebar.favorites', [
      { type: 'app', id: 'agents' },
      { type: 'app', id: 'paintings' },
      { type: 'agent', id: 'agent-1' },
      { type: 'assistant', id: 'assistant-1' },
      { type: 'app', id: 'scheduled_tasks' }
    ])
    const search = {
      id: 'search',
      name: 'selection.action.builtin.search',
      enabled: true,
      isBuiltIn: true,
      searchEngine: 'Google|https://www.google.com/search?q={{queryString}}'
    }
    put('feature.selection.action_items', [
      {
        id: 'translate',
        name: 'selection.action.builtin.translate',
        enabled: true,
        isBuiltIn: true,
        icon: 'languages'
      },
      {
        id: 'ask-agent',
        name: 'selection.action.builtin.ask_agent',
        enabled: true,
        isBuiltIn: true,
        icon: 'bot',
        agentId: 'agent-1'
      },
      search,
      {
        id: 'custom-agent',
        name: 'Draft a plan',
        enabled: true,
        isBuiltIn: false,
        runner: 'agent',
        prompt: 'Draft a plan for {{text}}',
        agentId: 'agent-1',
        agentWorkspace: { type: 'user', workspaceId: 'workspace-1' }
      },
      {
        id: 'custom-assistant',
        name: 'Summarize',
        enabled: false,
        isBuiltIn: false,
        runner: 'assistant',
        prompt: 'Summarize {{text}}',
        assistantId: 'assistant-1',
        agentId: 'agent-1',
        agentWorkspace: { type: 'system' }
      }
    ])

    applyMigrations(db, resolveMigrationsPath())

    const value = (key: string) =>
      (sqlite.prepare("SELECT value FROM preference WHERE scope = 'default' AND key = ?").get(key) as { value: string })
        .value
    expect(sqlite.prepare('SELECT key FROM preference ORDER BY key').all()).toEqual(
      [
        'app.browser.agent_control.enabled',
        'app.language',
        'assistant.language',
        'chat.code.execution.enabled',
        'feature.binary.tools',
        'feature.selection.action_items',
        'ui.launchpad.app_order',
        'ui.sidebar.favorites',
        'ui.sidebar_shortcut'
      ].map((key) => ({ key }))
    )
    expect(
      sqlite
        .prepare('SELECT * FROM preference WHERE key IN (?, ?, ?, ?) ORDER BY key')
        .all('app.browser.agent_control.enabled', 'app.language', 'chat.code.execution.enabled', 'feature.binary.tools')
    ).toEqual(kept)
    expect(value('assistant.language')).toBe('"日本語"')
    expect(JSON.parse(value('ui.sidebar_shortcut'))).toEqual([
      shortcut('core.app', 'assistants'),
      { type: 'app', id: 'paintings' },
      { ...shortcut('core.topic', 'topic-1'), fallbackLabel: 'History' },
      { type: 'assistant', id: 'assistant-1' }
    ])
    expect(value('ui.launchpad.app_order')).toBe('["paintings","knowledge"]')
    expect(JSON.parse(value('ui.sidebar.favorites'))).toEqual([
      { type: 'app', id: 'paintings' },
      { type: 'assistant', id: 'assistant-1' }
    ])
    expect(JSON.parse(value('feature.selection.action_items'))).toEqual([
      {
        id: 'translate',
        name: 'selection.action.builtin.translate',
        enabled: true,
        isBuiltIn: true,
        icon: 'languages'
      },
      search,
      {
        id: 'custom-assistant',
        name: 'Summarize',
        enabled: false,
        isBuiltIn: false,
        runner: 'assistant',
        prompt: 'Summarize {{text}}',
        assistantId: 'assistant-1'
      }
    ])
    expectHealthyMigratedDatabase()
  })

  it('keeps the stored reply language when the 0044 baseline already has assistant.language', () => {
    useAgentProviderStorageBaseline()
    const now = Date.now()
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['agent.language', '"日本語"', now, now],
        ['assistant.language', '"English"', now, now]
      ]
    )

    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare('SELECT * FROM preference').all()).toEqual([
      { scope: 'default', key: 'assistant.language', value: '"English"', created_at: now, updated_at: now }
    ])
    expectHealthyMigratedDatabase()
  })

  it('keeps the entries that are not objects when it rewrites a preference array', () => {
    useAgentProviderStorageBaseline()
    const now = Date.now()
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        [
          'ui.sidebar_shortcut',
          JSON.stringify([
            'pinned',
            {
              type: 'shortcut',
              target: { kind: 'resource', locator: { providerId: 'core.app', resourceId: 'agents' } }
            },
            { type: 'assistant', id: 'assistant-1' },
            null
          ]),
          now,
          now
        ],
        ['ui.launchpad.app_order', JSON.stringify(['agents', 'paintings', null]), now, now],
        [
          'feature.selection.action_items',
          JSON.stringify([{ id: 'ask-agent', isBuiltIn: true }, null, 'ask-agent']),
          now,
          now
        ]
      ]
    )

    applyMigrations(db, resolveMigrationsPath())

    const value = (key: string) =>
      (sqlite.prepare("SELECT value FROM preference WHERE scope = 'default' AND key = ?").get(key) as { value: string })
        .value
    expect(JSON.parse(value('ui.sidebar_shortcut'))).toEqual(['pinned', { type: 'assistant', id: 'assistant-1' }, null])
    expect(JSON.parse(value('ui.launchpad.app_order'))).toEqual(['paintings', null])
    expect(JSON.parse(value('feature.selection.action_items'))).toEqual([null, 'ask-agent'])
    expectHealthyMigratedDatabase()
  })

  it('leaves preference values that are not JSON arrays and notification targets that are not JSON as they are', () => {
    useAgentProviderStorageBaseline()
    const now = Date.now()
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['feature.selection.action_items', '{"id":"ask-agent","isBuiltIn":true}', now, now],
        ['ui.launchpad.app_order', '{"agents":true}', now, now],
        ['ui.sidebar.favorites', null, now, now],
        ['ui.sidebar_shortcut', '"agents"', now, now]
      ]
    )
    insertRows(
      `INSERT INTO notification_record (id, event_key, category, kind, title, message, created_at, target)
      VALUES (?, ?, 'system', 'notice', 'Title', 'Message', ?, ?)`,
      [
        ['notification-1', 'event-1', now, null],
        ['notification-2', 'event-2', now, 'not json']
      ]
    )
    const preferences = () => sqlite.prepare('SELECT * FROM preference ORDER BY key').all()
    const notifications = () => sqlite.prepare('SELECT * FROM notification_record ORDER BY id').all()
    const preferencesBefore = preferences()
    const notificationsBefore = notifications()

    applyMigrations(db, resolveMigrationsPath())

    expect(preferences()).toEqual(preferencesBefore)
    expect(notifications()).toEqual(notificationsBefore)
    expectHealthyMigratedDatabase()
  })

  it('enforces the artifact, ai_usage_record and prompt_binding constraints after upgrading from 0044', () => {
    useAgentProviderStorageBaseline()
    const now = Date.now()
    insertRows(
      `INSERT INTO file_entry (id, origin, name, ext, size, created_at, updated_at)
      VALUES ('file-1', 'internal', 'output', 'png', 12, ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO assistant (id, name, emoji, settings, order_key, created_at, updated_at)
      VALUES ('assistant-1', 'Author', '👩🏽‍💻', '{}', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO topic (id, name, assistant_id, order_key, last_activity_at, created_at, updated_at)
      VALUES ('topic-1', 'History', 'assistant-1', 'a0', ?, ?, ?)`,
      [[now, now, now]]
    )
    insertRows(
      `INSERT INTO prompt (id, title, content, visibility, order_key, created_at, updated_at)
      VALUES ('prompt-1', 'Style', 'Be brief', 'global', 'a0', ?, ?)`,
      [[now, now]]
    )
    applyMigrations(db, resolveMigrationsPath())

    const artifact = sqlite.prepare(`INSERT INTO artifact (id, topic_id, file_entry_id, title, size, reported_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
    expect(() => artifact.run('artifact-1', 'topic-1', 'file-1', 'output.png', 12, now)).not.toThrow()
    expect(() => artifact.run('artifact-2', null, 'file-1', 'output.png', 12, now)).toThrow(
      'NOT NULL constraint failed: artifact.topic_id'
    )
    expect(() => artifact.run('artifact-3', 'missing-topic', 'file-1', 'output.png', 12, now)).toThrow(
      'FOREIGN KEY constraint failed'
    )
    const usage = sqlite.prepare(`INSERT INTO ai_usage_record
      (id, request_id, record_kind, request_count, message_kind, message_id, provider_id, model_id,
       source_type, source_id, modality, api_key_attribution, created_at)
      VALUES (?, 'request', 'invocation', 1, ?, 'message-1', 'openai', 'gpt-4o', ?, 'source-1', 'language', 'unknown', ?)`)
    expect(() => usage.run('usage-1', 'chat', 'assistant', now)).not.toThrow()
    expect(() => usage.run('usage-2', 'agent-session', 'assistant', now)).toThrow(
      'CHECK constraint failed: ai_usage_record_message_kind_check'
    )
    expect(() => usage.run('usage-3', 'chat', 'agent', now)).toThrow(
      'CHECK constraint failed: ai_usage_record_source_type_check'
    )
    const binding =
      sqlite.prepare(`INSERT INTO prompt_binding (prompt_id, target_type, target_id, order_key, created_at, updated_at)
      VALUES ('prompt-1', ?, 'target-1', 'a0', ?, ?)`)
    expect(() => binding.run('assistant', now, now)).not.toThrow()
    expect(() => binding.run('agent', now, now)).toThrow('CHECK constraint failed: prompt_binding_target_type_check')
  })

  /** Brings the database to the baseline of migration 0045, where foreign keys are enforced while it is seeded. */
  function useAgentAndScheduledTaskRemovalBaseline(): void {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0045_remove_agents_and_scheduled_tasks'))
    sqlite.pragma('foreign_keys = ON')
  }

  it('keeps chat, knowledge, file and state rows while dropping the mini app tables and preferences', () => {
    useAgentAndScheduledTaskRemovalBaseline()
    const now = Date.now()
    const insertUsage = `INSERT INTO ai_usage_record
      (id, request_id, record_kind, request_count, message_kind, message_id, provider_id, model_id,
       source_type, source_id, source_name, modality, api_key_attribution, total_tokens, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'language', 'unknown', ?, ?)`
    const insertEntry = `INSERT INTO file_entry (id, origin, name, ext, size, cleanup_policy, created_at, updated_at)
      VALUES (?, 'internal', ?, 'png', 12, ?, ?, ?)`
    const insertState = 'INSERT INTO app_state (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)'
    const insertPreference = `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`
    const shortcut = (providerId: string, resourceId: string) => ({
      type: 'shortcut',
      id: `sidebar-shortcut:${providerId}:${resourceId}`,
      target: { kind: 'resource', locator: { providerId, resourceId } }
    })

    // Rows that stay.
    insertRows(insertEntry, [
      ['file-chat', 'attachment', 'delete_when_unreferenced', now, now],
      ['file-provider', 'provider logo', 'delete_when_unreferenced', now, now],
      ['file-manual', 'kept by hand', 'manual', now, now]
    ])
    insertRows(
      `INSERT INTO user_provider (provider_id, name, order_key, created_at, updated_at)
      VALUES ('openai', 'OpenAI', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO provider_logo_file_ref (id, file_entry_id, source_id, created_at, updated_at)
      VALUES ('ref-provider', 'file-provider', 'openai', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO assistant (id, name, emoji, settings, order_key, created_at, updated_at)
      VALUES ('assistant-1', 'Author', '👩🏽‍💻', '{}', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO knowledge_base (id, name, order_key, status, chunk_size, chunk_overlap, created_at, updated_at)
      VALUES ('knowledge-1', 'Manuals', 'a0', 'completed', 1000, 200, ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO topic (id, name, assistant_id, order_key, last_activity_at, created_at, updated_at)
      VALUES ('topic-1', 'History', 'assistant-1', 'a0', ?, ?, ?)`,
      [[now, now, now]]
    )
    insertRows(
      `INSERT INTO message (id, topic_id, parent_id, role, data, status, created_at, updated_at)
      VALUES (?, 'topic-1', ?, ?, '{"parts":[]}', 'success', ?, ?)`,
      [
        ['message-root', null, 'root', now, now],
        ['message-1', 'message-root', 'user', now, now]
      ]
    )
    insertRows(
      `INSERT INTO chat_message_file_ref (id, file_entry_id, source_id, role, created_at, updated_at)
      VALUES ('ref-chat', 'file-chat', 'message-1', 'attachment', ?, ?)`,
      [[now, now]]
    )
    insertRows(insertUsage, [
      [
        'usage-chat',
        'request-chat',
        'invocation',
        1,
        'chat',
        'message-1',
        'openai',
        'gpt-4o',
        'assistant',
        'assistant-1',
        'Author',
        120,
        now
      ]
    ])
    insertRows(insertState, [
      ['seed:preference', '{"version":"1"}', now, now],
      ['seed:sidebar-shortcut-migration', '{"version":"2"}', now, now]
    ])
    insertRows(insertPreference, [
      ['app.language', '"zh-CN"', now, now],
      ['app.notification.assistant.enabled', 'true', now, now]
    ])

    // Rows of mini apps.
    insertRows(insertEntry, [
      ['file-mini-app-logo', 'mini app logo', 'delete_when_unreferenced', now, now],
      ['file-mini-app-blob', 'blob', 'delete_when_unreferenced', now, now]
    ])
    insertRows(
      `INSERT INTO mini_app (app_id, kind, name, url, status, order_key, created_at, updated_at)
      VALUES ('com.example.alpha', 'site', 'Alpha', 'https://example.com/alpha', 'enabled', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO mini_app_installation
        (app_id, version, content_hash, source, source_url, source_origin, manifest_json, created_at, updated_at)
      VALUES ('com.example.alpha', '1.0.0', 'hash-1', 'url', 'https://example.com/alpha/manifest.json', 'https://example.com', '{}', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO mini_app_grant (id, app_id, permission, granted_version, created_at, updated_at)
      VALUES ('grant-1', 'com.example.alpha', 'ai.generate', '1.0.0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO mini_app_logo_file_ref (id, file_entry_id, source_id, created_at, updated_at)
      VALUES ('ref-mini-app-logo', 'file-mini-app-logo', 'com.example.alpha', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO mini_app_file_ref (id, file_entry_id, source_id, logical_name, created_at, updated_at)
      VALUES ('ref-mini-app-blob', 'file-mini-app-blob', 'com.example.alpha', 'blob', ?, ?)`,
      [[now, now]]
    )
    insertRows(insertUsage, [
      [
        'usage-mini-app',
        'request-mini-app',
        'invocation',
        1,
        null,
        null,
        'openai',
        'gpt-4o',
        'mini-app',
        'com.example.alpha',
        'Alpha',
        90,
        now
      ]
    ])
    insertRows(insertState, [['seed:miniApp', '{"version":"1"}', now, now]])
    insertRows(insertPreference, [
      ['app.notification.mini_app.enabled', 'true', now, now],
      ['feature.mini_app.check_updates_on_open', 'true', now, now],
      ['feature.mini_app.max_keep_alive', '3', now, now],
      ['feature.mini_app.open_link_external', 'false', now, now],
      ['feature.mini_app.region', '"auto"', now, now],
      [
        'ui.sidebar_shortcut',
        JSON.stringify([
          shortcut('core.mini-app', 'com.example.alpha'),
          shortcut('core.app', 'assistants'),
          shortcut('core.app', 'mini_app'),
          shortcut('core.assistant', 'assistant-1'),
          { type: 'mini_app', id: 'com.example.alpha' },
          { type: 'app', id: 'mini_app' },
          shortcut('core.topic', 'topic-1')
        ]),
        now,
        now
      ],
      [
        'ui.sidebar.favorites',
        JSON.stringify([
          { type: 'app', id: 'mini_app' },
          { type: 'app', id: 'paintings' },
          { type: 'mini_app', id: 'com.example.alpha' },
          { type: 'assistant', id: 'assistant-1' }
        ]),
        now,
        now
      ],
      ['ui.launchpad.app_order', JSON.stringify(['mini_app', 'paintings', 'mini_app', 'knowledge']), now, now]
    ])

    const keptSql = [
      'SELECT * FROM assistant ORDER BY id',
      'SELECT * FROM knowledge_base ORDER BY id',
      'SELECT * FROM topic ORDER BY id',
      'SELECT * FROM message ORDER BY id',
      'SELECT * FROM file_entry ORDER BY id',
      'SELECT * FROM chat_message_file_ref ORDER BY id',
      'SELECT * FROM provider_logo_file_ref ORDER BY id',
      "SELECT * FROM preference WHERE key IN ('app.language', 'app.notification.assistant.enabled') ORDER BY key",
      "SELECT * FROM app_state WHERE key <> 'seed:miniApp' ORDER BY key"
    ]
    const keptRows = (): unknown[][] => keptSql.map((sql) => sqlite.prepare(sql).all())
    const before = keptRows()
    const tablesBefore = schemaObjectNames('table').map(({ name }) => name)
    expect(sqlite.prepare('SELECT id, source_type FROM ai_usage_record ORDER BY id').all()).toEqual([
      { id: 'usage-chat', source_type: 'assistant' },
      { id: 'usage-mini-app', source_type: 'mini-app' }
    ])

    applyMigrations(db, resolveMigrationsPath())

    expect(keptRows()).toEqual(before)
    // The five tables are gone, and apart from what migrations 0045 and 0048 drop no table changed.
    expect(schemaObjectNames('table').map(({ name }) => name)).toEqual(
      tablesBefore.filter(
        (name) => !miniAppTables.includes(name) && !droppedTables.includes(name) && !notesTables.includes(name)
      )
    )
    // No index, trigger or view belongs to a dropped table any more.
    expect(
      ['index', 'trigger', 'view']
        .flatMap((type) => schemaObjectNames(type).map(({ tbl_name }) => tbl_name))
        .filter((table) => miniAppTables.includes(table) || droppedTables.includes(table))
    ).toEqual([])
    expect(sqlite.prepare('SELECT id, source_type FROM ai_usage_record ORDER BY id').all()).toEqual([
      { id: 'usage-chat', source_type: 'assistant' }
    ])
    expect(sqlite.prepare("SELECT key FROM app_state WHERE key LIKE 'seed:%' ORDER BY key").all()).toEqual([
      { key: 'seed:preference' },
      { key: 'seed:sidebar-shortcut-migration' }
    ])
    const value = (key: string) =>
      (sqlite.prepare("SELECT value FROM preference WHERE scope = 'default' AND key = ?").get(key) as { value: string })
        .value
    expect(sqlite.prepare('SELECT key FROM preference ORDER BY key').all()).toEqual(
      [
        'app.language',
        'app.notification.assistant.enabled',
        'ui.launchpad.app_order',
        'ui.sidebar.favorites',
        'ui.sidebar_shortcut'
      ].map((key) => ({ key }))
    )
    expect(JSON.parse(value('ui.sidebar_shortcut'))).toEqual([
      shortcut('core.app', 'assistants'),
      shortcut('core.assistant', 'assistant-1'),
      shortcut('core.topic', 'topic-1')
    ])
    expect(JSON.parse(value('ui.sidebar.favorites'))).toEqual([
      { type: 'app', id: 'paintings' },
      { type: 'assistant', id: 'assistant-1' }
    ])
    expect(value('ui.launchpad.app_order')).toBe('["paintings","knowledge"]')
    // The file entries of mini apps keep their row and their cleanup policy: with the
    // reference tables gone they are what the cleanup pass selects on, while a file
    // that another feature references is not.
    expect(
      db
        .select({ id: fileEntryTable.id })
        .from(fileEntryTable)
        .where(and(eq(fileEntryTable.cleanupPolicy, 'delete_when_unreferenced'), ...persistentRefAbsenceConditions()))
        .orderBy(fileEntryTable.id)
        .all()
    ).toEqual([{ id: 'file-mini-app-blob' }, { id: 'file-mini-app-logo' }])
    // The rebuilt table carries the narrowed check forward.
    const usage = sqlite.prepare(`INSERT INTO ai_usage_record
      (id, request_id, record_kind, request_count, source_type, source_id, modality, api_key_attribution, created_at)
      VALUES (?, 'request', 'invocation', 1, ?, 'com.example.alpha', 'language', 'unknown', ?)`)
    expect(() => usage.run('usage-2', 'mini-app', now)).toThrow(
      'CHECK constraint failed: ai_usage_record_source_type_check'
    )
    expectHealthyMigratedDatabase()
  })

  it('keeps the entries that are not mini app entries when it rewrites a preference array', () => {
    useAgentAndScheduledTaskRemovalBaseline()
    const now = Date.now()
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        [
          'ui.sidebar_shortcut',
          JSON.stringify([
            'pinned',
            {
              type: 'shortcut',
              target: { kind: 'resource', locator: { providerId: 'core.mini-app', resourceId: 'com.example.alpha' } }
            },
            {
              type: 'shortcut',
              target: { kind: 'resource', locator: { providerId: 'core.app', resourceId: 'mini_app' } }
            },
            { type: 'mini_app', id: 'com.example.alpha' },
            { type: 'app', id: 'mini_app' },
            {
              type: 'shortcut',
              target: { kind: 'resource', locator: { providerId: 'core.app', resourceId: 'paintings' } }
            },
            { type: 'app', id: 'paintings' },
            { type: 'assistant', id: 'assistant-1' },
            null
          ]),
          now,
          now
        ],
        [
          'ui.sidebar.favorites',
          JSON.stringify([
            { type: 'mini_app', id: 'com.example.alpha' },
            { type: 'app', id: 'mini_app' },
            { type: 'app', id: 'paintings' },
            'later',
            null
          ]),
          now,
          now
        ],
        ['ui.launchpad.app_order', JSON.stringify(['mini_app', 'paintings', null]), now, now]
      ]
    )

    applyMigrations(db, resolveMigrationsPath())

    const value = (key: string) =>
      (sqlite.prepare("SELECT value FROM preference WHERE scope = 'default' AND key = ?").get(key) as { value: string })
        .value
    expect(JSON.parse(value('ui.sidebar_shortcut'))).toEqual([
      'pinned',
      { type: 'shortcut', target: { kind: 'resource', locator: { providerId: 'core.app', resourceId: 'paintings' } } },
      { type: 'app', id: 'paintings' },
      { type: 'assistant', id: 'assistant-1' },
      null
    ])
    expect(JSON.parse(value('ui.sidebar.favorites'))).toEqual([{ type: 'app', id: 'paintings' }, 'later', null])
    expect(JSON.parse(value('ui.launchpad.app_order'))).toEqual(['paintings', null])
    expectHealthyMigratedDatabase()
  })

  /** Brings the database to the baseline of migration 0046, where foreign keys are enforced while it is seeded. */
  function useMiniAppRemovalBaseline(): void {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0046_remove_mini_apps'))
    sqlite.pragma('foreign_keys = ON')
  }

  it('keeps the rows of chat and knowledge bases while dropping the Claude Code provider with its models', () => {
    useMiniAppRemovalBaseline()
    const now = Date.now()
    // Each column that references a model holds a model of the provider, next to a row that references a model of a kept provider.
    insertRows(
      `INSERT INTO user_provider (provider_id, preset_provider_id, name, order_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
      [
        ['openai', 'openai', 'OpenAI', 'a0', now, now],
        ['claude-code', 'claude-code', 'Claude Code', 'a1', now, now]
      ]
    )
    insertRows(
      `INSERT INTO user_model (id, provider_id, model_id, preset_model_id, order_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        ['openai::gpt-4o', 'openai', 'gpt-4o', 'gpt-4o', 'a0', now, now],
        ['claude-code::claude-sonnet-4-5', 'claude-code', 'claude-sonnet-4-5', 'claude-sonnet-4-5', 'a0', now, now],
        ['claude-code::claude-opus-5', 'claude-code', 'claude-opus-5', 'claude-opus-5', 'a1', now, now]
      ]
    )
    insertRows(
      `INSERT INTO assistant (id, name, emoji, settings, model_id, order_key, created_at, updated_at)
      VALUES (?, ?, '👩🏽‍💻', '{}', ?, ?, ?, ?)`,
      [
        ['assistant-kept', 'Author', 'openai::gpt-4o', 'a0', now, now],
        ['assistant-claude-code', 'Coder', 'claude-code::claude-sonnet-4-5', 'a1', now, now]
      ]
    )
    insertRows(
      `INSERT INTO topic (id, name, assistant_id, order_key, last_activity_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        ['topic-kept', 'Trips', 'assistant-kept', 'a0', now, now, now],
        ['topic-claude-code', 'Coding', 'assistant-claude-code', 'a1', now, now, now]
      ]
    )
    insertRows(
      `INSERT INTO message (id, topic_id, parent_id, role, data, status, created_at, updated_at)
      VALUES (?, ?, NULL, 'root', '{"parts":[]}', 'success', ?, ?)`,
      [
        ['root-kept', 'topic-kept', now, now],
        ['root-claude-code', 'topic-claude-code', now, now]
      ]
    )
    insertRows(
      `INSERT INTO message (id, topic_id, parent_id, role, data, status, model_id, created_at, updated_at)
      VALUES (?, ?, ?, 'assistant', '{"parts":[]}', 'success', ?, ?, ?)`,
      [
        ['message-kept', 'topic-kept', 'root-kept', 'openai::gpt-4o', now, now],
        ['message-claude-code', 'topic-claude-code', 'root-claude-code', 'claude-code::claude-sonnet-4-5', now, now]
      ]
    )
    // A completed base pairs its embedding model with its dimensions.
    insertRows(
      `INSERT INTO knowledge_base
        (id, name, order_key, status, dimensions, embedding_model_id, rerank_model_id, chunk_size, chunk_overlap, created_at, updated_at)
      VALUES (?, ?, ?, 'completed', ?, ?, ?, 1000, 200, ?, ?)`,
      [
        ['knowledge-kept', 'Manuals', 'a0', 1536, 'openai::gpt-4o', 'openai::gpt-4o', now, now],
        ['knowledge-embedding', 'Papers', 'a1', 1536, 'claude-code::claude-sonnet-4-5', 'openai::gpt-4o', now, now],
        ['knowledge-rerank', 'Reports', 'a2', 1536, 'openai::gpt-4o', 'claude-code::claude-opus-5', now, now]
      ]
    )
    insertRows(
      `INSERT INTO file_entry (id, origin, name, ext, size, cleanup_policy, created_at, updated_at)
      VALUES (?, 'internal', ?, 'png', 12, 'manual', ?, ?)`,
      [
        ['file-openai', 'OpenAI logo', now, now],
        ['file-claude-code', 'Claude Code logo', now, now]
      ]
    )
    insertRows(
      `INSERT INTO provider_logo_file_ref (id, file_entry_id, source_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)`,
      [
        ['ref-openai', 'file-openai', 'openai', now, now],
        ['ref-claude-code', 'file-claude-code', 'claude-code', now, now]
      ]
    )
    insertRows(
      `INSERT INTO pin (id, entity_type, entity_id, order_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
      [
        ['pin-model-kept', 'model', 'openai::gpt-4o', 'a0', now, now],
        ['pin-model-claude-code', 'model', 'claude-code::claude-sonnet-4-5', 'a1', now, now],
        ['pin-topic-kept', 'topic', 'topic-claude-code', 'a2', now, now]
      ]
    )
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['chat.default_model_id', '"claude-code::claude-sonnet-4-5"', now, now],
        ['feature.quick_assistant.model_id', '"claude-code::claude-opus-5"', now, now],
        ['feature.translate.model_id', '"claude-code::claude-opus-5"', now, now],
        ['chat.context_settings.compress.model_id', '"openai::gpt-4o"', now, now]
      ]
    )
    const keptSql = [
      "SELECT * FROM user_provider WHERE provider_id = 'openai'",
      "SELECT * FROM user_model WHERE provider_id = 'openai'",
      'SELECT * FROM file_entry ORDER BY id',
      "SELECT * FROM provider_logo_file_ref WHERE source_id = 'openai'",
      "SELECT * FROM assistant WHERE id = 'assistant-kept'",
      'SELECT * FROM topic ORDER BY id',
      "SELECT * FROM message WHERE topic_id = 'topic-kept' ORDER BY id",
      "SELECT * FROM knowledge_base WHERE id = 'knowledge-kept'",
      "SELECT * FROM pin WHERE id <> 'pin-model-claude-code' ORDER BY id",
      "SELECT * FROM preference WHERE key = 'chat.context_settings.compress.model_id'"
    ]
    const keptRows = (): unknown[][] => keptSql.map((sql) => sqlite.prepare(sql).all())
    const before = keptRows()

    applyMigrations(db, resolveMigrationsPath())

    expect(keptRows()).toEqual(before)
    expect(sqlite.prepare('SELECT provider_id FROM user_provider').all()).toEqual([{ provider_id: 'openai' }])
    expect(sqlite.prepare('SELECT id FROM user_model').all()).toEqual([{ id: 'openai::gpt-4o' }])
    expect(sqlite.prepare('SELECT id FROM provider_logo_file_ref').all()).toEqual([{ id: 'ref-openai' }])
    expect(sqlite.prepare('SELECT id, model_id FROM assistant ORDER BY id').all()).toEqual([
      { id: 'assistant-claude-code', model_id: null },
      { id: 'assistant-kept', model_id: 'openai::gpt-4o' }
    ])
    expect(sqlite.prepare('SELECT id, model_id FROM message ORDER BY id').all()).toEqual([
      { id: 'message-claude-code', model_id: null },
      { id: 'message-kept', model_id: 'openai::gpt-4o' },
      { id: 'root-claude-code', model_id: null },
      { id: 'root-kept', model_id: null }
    ])
    expect(
      sqlite.prepare('SELECT id, dimensions, embedding_model_id, rerank_model_id FROM knowledge_base ORDER BY id').all()
    ).toEqual([
      { id: 'knowledge-embedding', dimensions: null, embedding_model_id: null, rerank_model_id: 'openai::gpt-4o' },
      {
        id: 'knowledge-kept',
        dimensions: 1536,
        embedding_model_id: 'openai::gpt-4o',
        rerank_model_id: 'openai::gpt-4o'
      },
      { id: 'knowledge-rerank', dimensions: 1536, embedding_model_id: 'openai::gpt-4o', rerank_model_id: null }
    ])
    expect(sqlite.prepare('SELECT id, entity_type, entity_id FROM pin ORDER BY id').all()).toEqual([
      { id: 'pin-model-kept', entity_type: 'model', entity_id: 'openai::gpt-4o' },
      { id: 'pin-topic-kept', entity_type: 'topic', entity_id: 'topic-claude-code' }
    ])
    expect(sqlite.prepare('SELECT key, value FROM preference ORDER BY key').all()).toEqual([
      { key: 'chat.context_settings.compress.model_id', value: '"openai::gpt-4o"' },
      { key: 'chat.default_model_id', value: null },
      { key: 'feature.quick_assistant.model_id', value: null },
      { key: 'feature.translate.model_id', value: null }
    ])
    expectHealthyMigratedDatabase()
  })

  /** The Claude Code provider with two models, next to a model of a kept provider. */
  function seedClaudeCodeProviderModels(): void {
    const now = Date.now()
    insertRows(
      `INSERT INTO user_provider (provider_id, preset_provider_id, name, order_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
      [
        ['openai', 'openai', 'OpenAI', 'a0', now, now],
        ['claude-code', 'claude-code', 'Claude Code', 'a1', now, now]
      ]
    )
    insertRows(
      `INSERT INTO user_model (id, provider_id, model_id, preset_model_id, order_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        ['openai::gpt-4o', 'openai', 'gpt-4o', 'gpt-4o', 'a0', now, now],
        ['claude-code::claude-sonnet-4-5', 'claude-code', 'claude-sonnet-4-5', 'claude-sonnet-4-5', 'a0', now, now],
        ['claude-code::claude-opus-5', 'claude-code', 'claude-opus-5', 'claude-opus-5', 'a1', now, now]
      ]
    )
  }

  it.each([
    [
      'next to models of other providers',
      ['openai::gpt-4o', 'claude-code::claude-sonnet-4-5', 'openai::gpt-4o-mini', 'claude-code::claude-opus-5'],
      ['openai::gpt-4o', 'openai::gpt-4o-mini']
    ],
    ['when the list holds no other model', ['claude-code::claude-opus-5', 'claude-code::claude-sonnet-4-5'], []]
  ])(
    'drops the models of the Claude Code provider from the fallback models %s and from the compression model',
    (_, fallbackModelIds, remainingModelIds) => {
      useMiniAppRemovalBaseline()
      seedClaudeCodeProviderModels()
      const now = Date.now()
      insertRows(
        `INSERT INTO preference (scope, key, value, created_at, updated_at)
        VALUES ('default', ?, ?, ?, ?)`,
        [
          ['chat.retry.fallback_model_ids', JSON.stringify(fallbackModelIds), now, now],
          ['chat.context_settings.compress.model_id', '"claude-code::claude-opus-5"', now, now],
          ['chat.default_model_id', '"openai::gpt-4o"', now, now],
          ['chat.retry.max_attempts', '3', now, now],
          ['chat.context_settings.enabled', 'true', now, now]
        ]
      )
      const keptSql =
        "SELECT * FROM preference WHERE key IN ('chat.default_model_id', 'chat.retry.max_attempts', 'chat.context_settings.enabled') ORDER BY key"
      const before = sqlite.prepare(keptSql).all()

      applyMigrations(db, resolveMigrationsPath())

      expect(sqlite.prepare(keptSql).all()).toEqual(before)
      expect(sqlite.prepare('SELECT key, value FROM preference ORDER BY key').all()).toEqual([
        // An unset compression model and an empty list of fallback models are the defaults of their preferences.
        { key: 'chat.context_settings.compress.model_id', value: null },
        { key: 'chat.context_settings.enabled', value: 'true' },
        { key: 'chat.default_model_id', value: '"openai::gpt-4o"' },
        { key: 'chat.retry.fallback_model_ids', value: JSON.stringify(remainingModelIds) },
        { key: 'chat.retry.max_attempts', value: '3' }
      ])
      expectHealthyMigratedDatabase()
    }
  )

  it.each([
    ['not JSON', 'not json'],
    ['null', null],
    ['a JSON object', '{"claude-code::claude-opus-5":true}']
  ])('leaves a fallback model list that is %s as it is', (_, value) => {
    useMiniAppRemovalBaseline()
    seedClaudeCodeProviderModels()
    const now = Date.now()
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [['chat.retry.fallback_model_ids', value, now, now]]
    )

    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare('SELECT * FROM preference').all()).toEqual([
      { scope: 'default', key: 'chat.retry.fallback_model_ids', value, created_at: now, updated_at: now }
    ])
    expectHealthyMigratedDatabase()
  })

  it('keeps the usage records of every auth method while dropping those of the Claude Code provider and of external CLI sign-ins', () => {
    useMiniAppRemovalBaseline()
    const now = Date.now()
    // `auth` attribution names its mechanism in auth_method; `explicit` and `matched` name an API key and no method.
    const insertAuth = `INSERT INTO ai_usage_record
      (id, request_id, record_kind, request_count, message_kind, message_id, provider_id, model_id,
       source_type, source_id, modality, api_key_attribution, auth_method, total_tokens, created_at)
      VALUES (?, ?, 'invocation', 1, 'chat', ?, ?, ?, 'assistant', 'assistant-1', 'language', 'auth', ?, ?, ?)`
    insertRows(insertAuth, [
      [
        'usage-api-key-aws',
        'request-api-key-aws',
        'message-1',
        'aws-bedrock',
        'claude-sonnet-4-5',
        'api-key-aws',
        110,
        now
      ],
      ['usage-iam-aws', 'request-iam-aws', 'message-1', 'aws-bedrock', 'claude-sonnet-4-5', 'iam-aws', 120, now],
      ['usage-iam-azure', 'request-iam-azure', 'message-1', 'azure-openai', 'gpt-4o', 'iam-azure', 130, now],
      ['usage-iam-gcp', 'request-iam-gcp', 'message-1', 'vertexai', 'gemini-2.5-pro', 'iam-gcp', 140, now],
      ['usage-oauth', 'request-oauth', 'message-1', 'anthropic', 'claude-sonnet-4-5', 'oauth', 150, now]
    ])
    insertRows(
      `INSERT INTO ai_usage_record
        (id, request_id, record_kind, request_count, message_kind, message_id, provider_id, model_id,
         source_type, source_id, modality, api_key_id, api_key_attribution, total_tokens, created_at)
        VALUES (?, ?, 'invocation', 1, 'chat', ?, 'openai', 'gpt-4o', 'assistant', 'assistant-1', 'language', ?, ?, ?, ?)`,
      [
        ['usage-explicit', 'request-explicit', 'message-2', 'key-1', 'explicit', 160, now],
        ['usage-matched', 'request-matched', 'message-2', 'key-1', 'matched', 170, now]
      ]
    )
    const insertUnknown = `INSERT INTO ai_usage_record
      (id, request_id, record_kind, request_count, message_kind, message_id, provider_id, model_id,
       source_type, source_id, modality, api_key_attribution, total_tokens, created_at)
      VALUES (?, ?, 'invocation', 1, 'chat', ?, ?, ?, 'assistant', 'assistant-1', 'language', 'unknown', ?, ?)`
    insertRows(insertUnknown, [['usage-unknown', 'request-unknown', 'message-3', 'openai', 'gpt-4o', 180, now]])
    const records = () => sqlite.prepare('SELECT * FROM ai_usage_record ORDER BY id').all()
    const before = records()

    // The auth method alone decides for a record of another provider, the provider id alone for a record without one.
    insertRows(insertAuth, [
      [
        'usage-claude-code',
        'request-claude-code',
        'message-4',
        'claude-code',
        'claude-sonnet-4-5',
        'external-cli',
        210,
        now
      ],
      [
        'usage-external-cli',
        'request-external-cli',
        'message-4',
        'anthropic',
        'claude-sonnet-4-5',
        'external-cli',
        220,
        now
      ]
    ])
    insertRows(insertUnknown, [
      [
        'usage-claude-code-unknown',
        'request-claude-code-unknown',
        'message-4',
        'claude-code',
        'claude-sonnet-4-5',
        230,
        now
      ]
    ])

    applyMigrations(db, resolveMigrationsPath())

    expect(records()).toEqual(before)
    // The rebuilt table carries the narrowed check forward.
    const insertAgain = sqlite.prepare(insertAuth)
    expect(() =>
      insertAgain.run(
        'usage-external-cli-again',
        'request-external-cli-again',
        'message-5',
        'anthropic',
        'claude-sonnet-4-5',
        'external-cli',
        10,
        now
      )
    ).toThrow('CHECK constraint failed: ai_usage_record_auth_method_check')
    insertAgain.run(
      'usage-oauth-again',
      'request-oauth-again',
      'message-5',
      'anthropic',
      'claude-sonnet-4-5',
      'oauth',
      10,
      now
    )
    expectHealthyMigratedDatabase()
  })

  it('keeps the skills of the library while dropping those of the coding CLIs', () => {
    useMiniAppRemovalBaseline()
    const now = Date.now()
    insertRows(
      `INSERT INTO agent_global_skill
        (id, name, description, folder_name, source, source_url, namespace, author, version, tags, content_hash, is_enabled, mirror_enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        [
          'skill-local',
          'Added by hand',
          'Notes of the user',
          'local-skill',
          'local',
          null,
          null,
          null,
          null,
          '["notes"]',
          'hash-local',
          1,
          0,
          now,
          now
        ],
        [
          'skill-browser',
          'Browser',
          null,
          'cherry-browser',
          'builtin',
          null,
          null,
          null,
          '1.0.0',
          '[]',
          'hash-browser',
          1,
          1,
          now,
          now
        ],
        [
          'skill-marketplace',
          'Frontend design',
          null,
          'frontend-design',
          'marketplace',
          'https://skills.example/design',
          'cherryin:design',
          null,
          null,
          '[]',
          'hash-marketplace',
          0,
          1,
          now,
          now
        ],
        [
          'skill-claude-code',
          'Claude Code guide',
          null,
          'claude-code-guide',
          'builtin',
          null,
          'code-cli:claude-code',
          null,
          null,
          '[]',
          'hash-claude-code',
          1,
          1,
          now,
          now
        ],
        [
          'skill-codex',
          'Codex guide',
          null,
          'codex-guide',
          'builtin',
          null,
          'code-cli:codex',
          null,
          null,
          '[]',
          'hash-codex',
          0,
          1,
          now,
          now
        ]
      ]
    )
    const keptSql = `SELECT id, name, description, folder_name, source, source_url, namespace, author, version, tags, content_hash, is_enabled, created_at, updated_at
      FROM agent_global_skill WHERE namespace IS NULL OR namespace NOT LIKE 'code-cli:%' ORDER BY id`
    const before = sqlite.prepare(keptSql).all()

    applyMigrations(db, resolveMigrationsPath())

    expect(sqlite.prepare(keptSql).all()).toEqual(before)
    expect(sqlite.prepare('SELECT id FROM agent_global_skill ORDER BY id').all()).toEqual([
      { id: 'skill-browser' },
      { id: 'skill-local' },
      { id: 'skill-marketplace' }
    ])
    const columns = (sqlite.pragma('table_info(agent_global_skill)') as Array<{ name: string }>).map(({ name }) => name)
    expect(columns).toEqual([
      'id',
      'name',
      'description',
      'folder_name',
      'source',
      'source_url',
      'namespace',
      'author',
      'version',
      'tags',
      'content_hash',
      'is_enabled',
      'created_at',
      'updated_at'
    ])
    expect(schemaObjectNames('index').filter(({ tbl_name }) => tbl_name === 'agent_global_skill')).toEqual(
      [
        'agent_global_skill_folder_name_unique',
        'agent_global_skill_is_enabled_idx',
        'agent_global_skill_source_idx'
      ].map((name) => ({ name, tbl_name: 'agent_global_skill' }))
    )
    // A folder name still names at most one skill.
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO agent_global_skill (id, name, folder_name, source, content_hash, created_at, updated_at)
          VALUES ('skill-dupe', 'Duplicate', 'local-skill', 'local', 'hash-dupe', ?, ?)`
        )
        .run(now, now)
    ).toThrow(/UNIQUE/)
    expectHealthyMigratedDatabase()
  })

  it('keeps the preferences of other features while dropping those of Code Mate', () => {
    useMiniAppRemovalBaseline()
    const now = Date.now()
    const shortcut = (providerId: string, resourceId: string) => ({
      type: 'shortcut',
      id: `sidebar-shortcut:${providerId}:${resourceId}`,
      target: { kind: 'resource', locator: { providerId, resourceId } }
    })
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['feature.code_cli.agent_order', '["cursor","claude-code"]', now, now],
        ['feature.code_cli.configs', '{"cursor":{"enabled":false}}', now, now],
        ['feature.code_cli.workspace', '{"cursor":{"path":"/tmp/project"}}', now, now],
        ['feature.openclaw.gateway_port', '18790', now, now],
        ['feature.openclaw.selected_model_id', 'null', now, now],
        ['agent.skills.external_export.enabled', 'false', now, now],
        ['app.language', '"zh-CN"', now, now],
        ['app.browser.agent_control.enabled', 'true', now, now],
        ['feature.binary.tools', '[{"name":"uv"}]', now, now],
        [
          'ui.sidebar_shortcut',
          JSON.stringify([
            shortcut('core.app', 'code_tools'),
            { type: 'app', id: 'code_tools' },
            shortcut('core.code-cli', 'claude-code'),
            { ...shortcut('core.local-agent', 'claude-code'), fallbackLabel: 'Claude Code' },
            'pinned',
            shortcut('core.app', 'assistants'),
            { type: 'app', id: 'paintings' },
            { ...shortcut('core.assistant', 'assistant-1'), fallbackLabel: 'Author' },
            shortcut('core.topic', 'topic-1'),
            null
          ]),
          now,
          now
        ],
        [
          'ui.sidebar.favorites',
          JSON.stringify([
            { type: 'app', id: 'code_tools' },
            { type: 'app', id: 'openclaw' },
            { type: 'app', id: 'paintings' },
            { type: 'assistant', id: 'assistant-1' }
          ]),
          now,
          now
        ],
        ['ui.launchpad.app_order', JSON.stringify(['code_tools', 'openclaw', 'paintings', null, 'knowledge']), now, now]
      ]
    )
    const keptSql =
      "SELECT * FROM preference WHERE key IN ('app.language', 'app.browser.agent_control.enabled', 'feature.binary.tools') ORDER BY key"
    const before = sqlite.prepare(keptSql).all()

    applyMigrations(db, resolveMigrationsPath())

    const value = (key: string) =>
      (sqlite.prepare("SELECT value FROM preference WHERE scope = 'default' AND key = ?").get(key) as { value: string })
        .value
    expect(sqlite.prepare('SELECT key FROM preference ORDER BY key').all()).toEqual(
      [
        'app.browser.agent_control.enabled',
        'app.language',
        'feature.binary.tools',
        'ui.launchpad.app_order',
        'ui.sidebar.favorites',
        'ui.sidebar_shortcut'
      ].map((key) => ({ key }))
    )
    expect(sqlite.prepare(keptSql).all()).toEqual(before)
    expect(JSON.parse(value('ui.sidebar_shortcut'))).toEqual([
      'pinned',
      shortcut('core.app', 'assistants'),
      { type: 'app', id: 'paintings' },
      { ...shortcut('core.assistant', 'assistant-1'), fallbackLabel: 'Author' },
      shortcut('core.topic', 'topic-1'),
      null
    ])
    expect(JSON.parse(value('ui.sidebar.favorites'))).toEqual([
      { type: 'app', id: 'paintings' },
      { type: 'assistant', id: 'assistant-1' }
    ])
    expect(JSON.parse(value('ui.launchpad.app_order'))).toEqual(['paintings', null, 'knowledge'])
    expectHealthyMigratedDatabase()
  })

  /** Brings the database to the baseline of migration 0047, where foreign keys are enforced while it is seeded. */
  function useCodeMateRemovalBaseline(): void {
    applyMigrations(db, baselineMigrationsFolder(join(tempDir, 'baseline'), '0047_remove_code_mate'))
    sqlite.pragma('foreign_keys = ON')
  }

  it('keeps the rows of chat and knowledge bases while dropping the note table', () => {
    useCodeMateRemovalBaseline()
    const now = Date.now()
    // A row holds the starred or expanded state of one note or folder below the notes directory.
    insertRows(
      `INSERT INTO note (id, root_path, path, is_starred, is_expanded, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        ['note-starred', '/users/me/Data/Notes', 'ideas.md', 1, 0, now, now],
        ['note-expanded', '/users/me/Data/Notes', 'projects', 0, 1, now, now],
        ['note-both', '/users/me/Data/Notes', 'projects/plan.md', 1, 1, now, now]
      ]
    )
    insertRows(
      `INSERT INTO assistant (id, name, emoji, settings, order_key, created_at, updated_at)
      VALUES ('assistant-1', 'Author', '👩🏽‍💻', '{}', 'a0', ?, ?)`,
      [[now, now]]
    )
    insertRows(
      `INSERT INTO topic (id, name, assistant_id, order_key, last_activity_at, created_at, updated_at)
      VALUES ('topic-1', 'History', 'assistant-1', 'a0', ?, ?, ?)`,
      [[now, now, now]]
    )
    insertRows(
      `INSERT INTO knowledge_base (id, name, order_key, status, chunk_size, chunk_overlap, created_at, updated_at)
      VALUES ('knowledge-1', 'Manuals', 'a0', 'completed', 1000, 200, ?, ?)`,
      [[now, now]]
    )
    const keptSql = ['SELECT * FROM assistant', 'SELECT * FROM topic', 'SELECT * FROM knowledge_base']
    const keptRows = (): unknown[][] => keptSql.map((sql) => sqlite.prepare(sql).all())
    const before = keptRows()

    applyMigrations(db, resolveMigrationsPath())

    expect(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'note'").get()
    ).toBeUndefined()
    expect(keptRows()).toEqual(before)
    expectHealthyMigratedDatabase()
  })

  it('keeps the preferences of other features while dropping those of Notes', () => {
    useCodeMateRemovalBaseline()
    const now = Date.now()
    const shortcut = (providerId: string, resourceId: string) => ({
      type: 'shortcut',
      id: `sidebar-shortcut:${providerId}:${resourceId}`,
      target: { kind: 'resource', locator: { providerId, resourceId } }
    })
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['feature.notes.default_edit_mode', '"preview"', now, now],
        ['feature.notes.default_view_mode', '"edit"', now, now],
        ['feature.notes.font_family', '"default"', now, now],
        ['feature.notes.font_size', '16', now, now],
        ['feature.notes.full_width', 'true', now, now],
        ['feature.notes.line_breaks', 'false', now, now],
        ['feature.notes.path', '"/users/me/Documents/Notes"', now, now],
        ['feature.notes.show_tab_status', 'true', now, now],
        ['feature.notes.show_table_of_contents', 'true', now, now],
        ['feature.notes.show_workspace', 'true', now, now],
        ['feature.notes.sort_type', '"sort_a2z"', now, now],
        ['shortcut.app.print', '{"binding":["CommandOrControl","P"],"enabled":true}', now, now],
        ['app.language', '"zh-CN"', now, now],
        ['data.integration.obsidian.default_vault', '"/users/me/Vault"', now, now],
        ['feature.binary.tools', '[{"name":"uv"}]', now, now],
        [
          'ui.sidebar_shortcut',
          JSON.stringify([
            shortcut('core.app', 'notes'),
            { type: 'app', id: 'notes' },
            'pinned',
            shortcut('core.app', 'files'),
            { type: 'app', id: 'paintings' },
            { ...shortcut('core.assistant', 'assistant-1'), fallbackLabel: 'Author' },
            shortcut('core.topic', 'topic-1'),
            null
          ]),
          now,
          now
        ],
        [
          'ui.sidebar.favorites',
          JSON.stringify([
            { type: 'app', id: 'notes' },
            { type: 'app', id: 'files' },
            { type: 'assistant', id: 'assistant-1' }
          ]),
          now,
          now
        ],
        ['ui.launchpad.app_order', JSON.stringify(['notes', 'files', null, 'knowledge']), now, now]
      ]
    )
    const keptSql =
      "SELECT * FROM preference WHERE key IN ('app.language', 'data.integration.obsidian.default_vault', 'feature.binary.tools') ORDER BY key"
    const before = sqlite.prepare(keptSql).all()

    applyMigrations(db, resolveMigrationsPath())

    const value = (key: string) =>
      (sqlite.prepare("SELECT value FROM preference WHERE scope = 'default' AND key = ?").get(key) as { value: string })
        .value
    expect(sqlite.prepare('SELECT key FROM preference ORDER BY key').all()).toEqual(
      [
        'app.language',
        'data.integration.obsidian.default_vault',
        'feature.binary.tools',
        'ui.launchpad.app_order',
        'ui.sidebar.favorites',
        'ui.sidebar_shortcut'
      ].map((key) => ({ key }))
    )
    expect(sqlite.prepare(keptSql).all()).toEqual(before)
    expect(JSON.parse(value('ui.sidebar_shortcut'))).toEqual([
      'pinned',
      shortcut('core.app', 'files'),
      { type: 'app', id: 'paintings' },
      { ...shortcut('core.assistant', 'assistant-1'), fallbackLabel: 'Author' },
      shortcut('core.topic', 'topic-1'),
      null
    ])
    expect(JSON.parse(value('ui.sidebar.favorites'))).toEqual([
      { type: 'app', id: 'files' },
      { type: 'assistant', id: 'assistant-1' }
    ])
    expect(JSON.parse(value('ui.launchpad.app_order'))).toEqual(['files', null, 'knowledge'])
    expectHealthyMigratedDatabase()
  })

  it.each([
    ['not JSON', 'not json'],
    ['null', null],
    ['a JSON object', '{"mini_app":true}']
  ])('leaves sidebar and launchpad values that are %s as they are', (_, value) => {
    useAgentAndScheduledTaskRemovalBaseline()
    const now = Date.now()
    insertRows(
      `INSERT INTO preference (scope, key, value, created_at, updated_at)
      VALUES ('default', ?, ?, ?, ?)`,
      [
        ['ui.sidebar_shortcut', value, now, now],
        ['ui.sidebar.favorites', value, now, now],
        ['ui.launchpad.app_order', value, now, now]
      ]
    )
    const preferences = () => sqlite.prepare('SELECT * FROM preference ORDER BY key').all()
    const before = preferences()

    applyMigrations(db, resolveMigrationsPath())

    expect(preferences()).toEqual(before)
    expectHealthyMigratedDatabase()
  })
})
