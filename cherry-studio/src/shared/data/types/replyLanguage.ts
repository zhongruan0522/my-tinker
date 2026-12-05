import * as z from 'zod'

/** Tri-state reply language: follow the global setting, no constraint, or a custom label. */
export type ReplyLanguageMode = 'inherit' | 'off' | 'custom'

/**
 * Human-readable reply-language label ("English", "ไทย"), not an app locale code.
 * Shared by an Assistant's `settings.replyLanguage` and the global `assistant.language` preference.
 */
export const ReplyLanguageSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .refine((value) => !/[\r\n\u2028\u2029]/.test(value), { message: 'Language must be a single line' })
export type ReplyLanguage = z.infer<typeof ReplyLanguageSchema>

/** Trimmed, non-empty, length-bounded label via the shared schema; null when invalid. */
export function normalizeReplyLanguageInput(raw: unknown): string | null {
  const result = ReplyLanguageSchema.safeParse(raw)
  return result.success ? result.data : null
}
