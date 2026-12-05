import * as z from 'zod'

import type { ProfileStarter } from '@shared/data/cache/cacheValueTypes'

const StarterSchema = z.object({
  title: z.string().trim().min(1),
  hint: z.string().trim(),
  prompt: z.string().trim().min(1)
})

/** Assistant profile starters: opening questions and suggested next steps. */
export const ProfileStartersSchema = z.array(StarterSchema).min(4).max(4)
const RawStarterSchema = StarterSchema.extend({ hint: StarterSchema.shape.hint.catch('') })
const RawResponseSchema = z.object({ items: z.array(z.unknown()) })

export function parseProfileStarters(text: string): ProfileStarter[] | null {
  let json: unknown
  try {
    json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
  } catch {
    return null
  }
  const parsed = RawResponseSchema.safeParse(json)
  if (!parsed.success) return null
  const items = parsed.data.items.flatMap((item) => {
    const starter = RawStarterSchema.safeParse(item)
    return starter.success ? [starter.data] : []
  })
  return items.length >= 4 ? items.slice(0, 4) : null
}
