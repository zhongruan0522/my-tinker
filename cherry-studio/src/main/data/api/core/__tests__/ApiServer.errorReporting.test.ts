import { setupTestDatabase } from '@test-helpers/db'
import { mockMainLoggerService } from '@test-mocks/MainLoggerService'
import { describe, expect, it } from 'vitest'

import { tagTable } from '@main/data/db/schemas/tagging'
import { defaultHandlersFor, withSqliteErrors } from '@main/data/db/sqliteErrors'
import { DataApiError, DataApiErrorFactory, ErrorCode } from '@shared/data/api/errors'
import { hasReportingOwner, shouldReportFailure } from '@shared/utils/errorReporting'

import { ApiServer } from '../ApiServer'

function createServer(handler: () => unknown): ApiServer {
  return new (ApiServer as any)({ '/tags': { POST: handler } })
}

describe('DataApi failure classification boundary', () => {
  const dbh = setupTestDatabase()
  const request = { id: 'request', method: 'POST' as const, path: '/tags' }

  it.each([false, true])(
    'classifies an untranslated constraint as reportable, but keeps a translated conflict local (translated=%s)',
    async (translated) => {
      dbh.db.insert(tagTable).values({ name: 'private tag' }).run()
      const insertDuplicate = () => dbh.db.insert(tagTable).values({ name: 'private tag' }).run()
      const server = createServer(() =>
        translated ? withSqliteErrors(insertDuplicate, defaultHandlersFor('Tag', 'private tag')) : insertDuplicate()
      )

      const response = await server.handleRequest(request)
      expect(response.status).toBe(translated ? 409 : 500)
      const reconstructed = DataApiError.fromJSON(response.error!)
      expect(hasReportingOwner(reconstructed)).toBe(true)
      const entry = mockMainLoggerService.error.mock.calls.at(-1)![1]
      if (translated) expect(shouldReportFailure(entry.failure)).toBe(false)
      else {
        expect(entry.failure).toMatchObject({ kind: 'defect', reason: 'sqlite_constraint_unique' })
        expect(entry.errorMessage).not.toContain('private tag')
        expect(entry.stack).not.toMatch(/insert into|params:|private tag/)
      }
      expect(dbh.db.select().from(tagTable).all()).toHaveLength(1)
    }
  )

  it('classifies inconsistent data as reportable even though its HTTP status is 409', async () => {
    const server = createServer(() => {
      throw new DataApiError(ErrorCode.DATA_INCONSISTENT, 'private data', 409)
    })
    const response = await server.handleRequest(request)
    expect(response.status).toBe(409)
    const entry = mockMainLoggerService.error.mock.calls.at(-1)![1]
    expect(entry.failure?.kind).toBe('reliability')
    expect(response.error?.reportingHandled).toBe(true)
  })

  it('keeps middleware validation local and propagates its ownership to the client', async () => {
    const server = createServer(() => {
      throw new Error('handler must not run')
    })
    server.use({
      name: 'validate',
      priority: 5,
      execute: () => {
        throw DataApiErrorFactory.validation({ name: ['Required'] })
      }
    })
    const response = await server.handleRequest(request)
    expect(response.status).toBe(422)
    expect(response.error?.reportingHandled).toBe(true)
    const entry = mockMainLoggerService.error.mock.calls.at(-1)![1]
    expect(shouldReportFailure(entry.failure)).toBe(false)
  })

  it('classifies missing handlers as reportable instead of treating them as a missing user resource', async () => {
    const response = await createServer(() => undefined).handleRequest({ ...request, path: '/missing' })
    expect(response.status).toBe(404)
    const entry = mockMainLoggerService.error.mock.calls.at(-1)![1]
    expect(entry.failure?.reason).toBe('data_handler_missing')
  })
})
