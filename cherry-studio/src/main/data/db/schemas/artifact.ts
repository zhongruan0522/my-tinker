import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

import { uuidPrimaryKey } from './_columnHelpers'
import { topicTable } from './topic'

/** Images an Assistant generates in a topic with \`generate_image\`, owned by that topic. */
export const artifactTable = sqliteTable(
  'artifact',
  {
    id: uuidPrimaryKey(),
    topicId: text()
      .notNull()
      .references(() => topicTable.id, { onDelete: 'cascade' }),
    /** Managed file. No FK: an output must not keep its file from cleanup, and a removed file shows as
     * unavailable (see persistentFileRefTablesBySourceType). */
    fileEntryId: text().notNull(),
    title: text().notNull(),
    // Null when the size was unknown at report time.
    size: integer(),
    // When the image was generated; for images indexed from older messages, the time of their message.
    reportedAt: integer().notNull().$defaultFn(Date.now)
  },
  (t) => [index('artifact_topic_idx').on(t.topicId), index('artifact_file_entry_idx').on(t.fileEntryId)]
)

export type ArtifactRow = typeof artifactTable.$inferSelect
