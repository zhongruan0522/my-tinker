import * as z from 'zod'

export const ARTIFACT_KINDS = ['page', 'media', 'file'] as const
export const ArtifactKindSchema = z.enum(ARTIFACT_KINDS)
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>

/** An image an Assistant generated in one of its topics. */
export const ArtifactEntitySchema = z.strictObject({
  id: z.string(),
  /** The topic the image was generated in. */
  sourceId: z.string(),
  sourceName: z.string(),
  /** Managed file. */
  fileEntryId: z.string(),
  title: z.string(),
  kind: ArtifactKindSchema,
  /** Bytes when known at report time. */
  size: z.number().int().nonnegative().optional(),
  reportedAt: z.string()
})
export type ArtifactEntity = z.infer<typeof ArtifactEntitySchema>

export const ListArtifactsQuerySchema = z.strictObject({
  kind: ArtifactKindSchema.optional()
})
export type ListArtifactsQuery = z.infer<typeof ListArtifactsQuerySchema>

export const ARTIFACT_LIST_LIMIT = 200

export interface ArtifactList {
  /** The most recent outputs of the requested kind, newest first, at most {@link ARTIFACT_LIST_LIMIT}. */
  items: ArtifactEntity[]
  /** Totals of every kind, regardless of the requested kind. */
  counts: Record<'all' | ArtifactKind, number>
}

export type ArtifactSchemas = {
  /** Outputs of one Assistant across its live topics. Written by the `generate_image` tool. */
  '/assistants/:id/artifacts': {
    GET: {
      params: { id: string }
      query?: ListArtifactsQuery
      response: ArtifactList
    }
  }
}
