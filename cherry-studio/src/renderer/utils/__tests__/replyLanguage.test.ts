import { describe, expect, it } from 'vitest'

import { ReplyLanguageSchema } from '@shared/data/types/replyLanguage'

import { REPLY_LANGUAGE_MAX_LENGTH, REPLY_LANGUAGE_PRESETS, validateReplyLanguageInput } from '../replyLanguage'

describe('validateReplyLanguageInput', () => {
  it('accepts a plain label', () => {
    expect(validateReplyLanguageInput('English')).toEqual({ ok: true, value: 'English' })
  })

  it('trims surrounding whitespace before validating', () => {
    expect(validateReplyLanguageInput('  ไทย  ')).toEqual({ ok: true, value: 'ไทย' })
  })

  it('rejects empty and whitespace-only input so blank drafts never persist', () => {
    expect(validateReplyLanguageInput('')).toEqual({ ok: false, errorKey: 'settings.reply_language.error.empty' })
    expect(validateReplyLanguageInput('   ')).toEqual({
      ok: false,
      errorKey: 'settings.reply_language.error.empty'
    })
  })

  it('rejects non-string input', () => {
    expect(validateReplyLanguageInput(null).ok).toBe(false)
    expect(validateReplyLanguageInput(42).ok).toBe(false)
  })

  it('caps labels at 50 chars to mirror ReplyLanguageSchema', () => {
    expect(validateReplyLanguageInput('a'.repeat(REPLY_LANGUAGE_MAX_LENGTH)).ok).toBe(true)
    expect(validateReplyLanguageInput('a'.repeat(REPLY_LANGUAGE_MAX_LENGTH + 1))).toEqual({
      ok: false,
      errorKey: 'settings.reply_language.error.too_long'
    })
  })

  // The last two cases embed U+2028 / U+2029 literally.
  it.each(['a\rb', 'a\nb', 'a b', 'a b'])('rejects multiline input %j', (raw) => {
    expect(validateReplyLanguageInput(raw)).toEqual({
      ok: false,
      errorKey: 'settings.reply_language.error.multiline'
    })
  })
})

describe('REPLY_LANGUAGE_PRESETS', () => {
  // Guards the preset list against schema drift: every preset must survive validation.
  it.each(REPLY_LANGUAGE_PRESETS)('preset %s validates', (preset) => {
    expect(validateReplyLanguageInput(preset)).toEqual({ ok: true, value: preset })
  })
})

describe('ReplyLanguageSchema parity', () => {
  // The renderer keeps validation dependency-free, so this pins the manual
  // checks to the shared contract — schema drift fails here, not in prod.
  it.each([
    'English',
    '  ไทย  ',
    '日本語',
    '',
    '   ',
    'a'.repeat(REPLY_LANGUAGE_MAX_LENGTH),
    'a'.repeat(REPLY_LANGUAGE_MAX_LENGTH + 1),
    'a\nb',
    'a\rb',
    'a\u2028b',
    'a\u2029b',
    null,
    undefined,
    42
  ])('agrees with ReplyLanguageSchema for %j', (raw) => {
    const manual = validateReplyLanguageInput(raw)
    const parsed = ReplyLanguageSchema.safeParse(raw)
    expect(manual.ok).toBe(parsed.success)
    if (manual.ok && parsed.success) expect(manual.value).toBe(parsed.data)
  })
})
