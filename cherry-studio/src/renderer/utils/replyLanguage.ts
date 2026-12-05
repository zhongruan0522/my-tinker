export const REPLY_LANGUAGE_MAX_LENGTH = 50

export const REPLY_LANGUAGE_PRESETS: readonly string[] = [
  'English',
  '中文',
  '日本語',
  '한국어',
  'ไทย',
  'Français',
  'Deutsch',
  'Español',
  'Português',
  'Čeština',
  'Русский'
]

export type ReplyLanguageValidation = { ok: true; value: string } | { ok: false; errorKey: string }

// Mirrors ReplyLanguageSchema: trimmed 1-50 chars, rejects CR LF U+2028 U+2029.
const SINGLE_LINE_PATTERN = new RegExp('[\\r\\n\\u2028\\u2029]')

export function validateReplyLanguageInput(raw: unknown): ReplyLanguageValidation {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return { ok: false, errorKey: 'settings.reply_language.error.empty' }
  if (value.length > REPLY_LANGUAGE_MAX_LENGTH) return { ok: false, errorKey: 'settings.reply_language.error.too_long' }
  if (SINGLE_LINE_PATTERN.test(value)) return { ok: false, errorKey: 'settings.reply_language.error.multiline' }
  return { ok: true, value }
}
