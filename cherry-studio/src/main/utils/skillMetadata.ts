import * as z from 'zod'

/** Frontmatter and file facts of a skill folder, read from its SKILL.md. */
export const SkillFileMetadataSchema = z.object({
  // Identification
  sourcePath: z.string(), // e.g., "skills/my-skill"
  filename: z.string(), // folder name only, no extension (e.g., "my-skill")
  name: z.string(), // Display name from frontmatter or folder name
  slug: z.string().optional(), // Stable marketplace identifier from skill frontmatter

  // Content
  description: z.string().optional(),
  allowed_tools: z.array(z.string()).optional(), // from frontmatter
  tools: z.array(z.string()).optional(), // from frontmatter
  context: z.string().optional(), // skill execution context (for example, "fork")

  // Organization
  category: z.string(), // derived from parent folder name
  tags: z.array(z.string()).optional(),

  // Versioning
  version: z.string().optional(),
  author: z.string().optional(),

  // Metadata
  size: z.number(), // folder size in bytes
  contentHash: z.string() // SHA-256 hash of SKILL.md content for change detection
})

export type SkillFileMetadata = z.infer<typeof SkillFileMetadataSchema>
