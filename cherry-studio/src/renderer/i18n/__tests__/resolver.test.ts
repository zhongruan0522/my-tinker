import dayjs from 'dayjs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { appLanguageOptions, isAppLanguage } from '@renderer/i18n/languages'
import i18n, { initI18n, setDayjsLocale } from '@renderer/i18n/resolver'
import { DOCTOR_CHECK_CATALOG, DOCTOR_CHECK_IDS } from '@shared/types/doctor'
import { doctorCheckDetailKey, doctorCheckTitleKey } from '@shared/utils/doctor'

// The global renderer setup already calls initI18n(); these tests assert the
// lazy-load contract (on-demand pack loading, fallback, idempotency) explicitly.
// The mock preference language is zh-CN (tests/__mocks__/renderer/PreferenceService).
describe('renderer i18n lazy init', () => {
  let originalLanguage: string

  beforeAll(() => {
    // Capture after the global setup's initI18n() has run — at module-collection
    // time lazy init hasn't fired yet, so i18n.language would still be undefined.
    originalLanguage = i18n.language
  })

  afterAll(async () => {
    await i18n.changeLanguage(originalLanguage)
  })

  it('initializes with the preference language and loads its pack on demand', async () => {
    await initI18n()
    await i18n.changeLanguage('zh-CN')

    expect(i18n.language).toBe('zh-CN')
    expect(i18n.hasResourceBundle('zh-CN', 'translation')).toBe(true)
    expect(i18n.t('common.copy')).toBe('复制')
  })

  it('lazy-loads a not-yet-loaded pack when switching language', async () => {
    await i18n.changeLanguage('en-US')

    expect(i18n.language).toBe('en-US')
    expect(i18n.hasResourceBundle('en-US', 'translation')).toBe(true)
    expect(i18n.t('common.copy')).toBe('Copy')
  })

  it('offers every picker language and loads its text when selected', async () => {
    for (const option of appLanguageOptions) {
      expect(isAppLanguage(option.value)).toBe(true)
      await i18n.changeLanguage(option.value)

      expect(i18n.hasResourceBundle(option.value, 'translation')).toBe(true)
      expect(i18n.t('common.copy')).not.toBe('common.copy')
    }
  })

  it('formats dates in Chinese after switching the date locale', () => {
    const originalLocale = dayjs.locale()
    try {
      setDayjsLocale('zh-CN')
      expect(dayjs('2026-11-18').format('MMMM dddd')).toBe('十一月 星期三')
    } finally {
      dayjs.locale(originalLocale)
    }
  })

  it('defines English labels for every Doctor check and declared detail', async () => {
    await i18n.changeLanguage('en-US')

    for (const checkId of DOCTOR_CHECK_IDS) {
      const titleKey = doctorCheckTitleKey(checkId)
      expect(i18n.exists(titleKey), 'Missing Doctor title: ' + titleKey).toBe(true)

      for (const variant of DOCTOR_CHECK_CATALOG[checkId].details) {
        const detailKey = doctorCheckDetailKey(checkId, variant)
        expect(i18n.exists(detailKey), 'Missing Doctor detail: ' + detailKey).toBe(true)
      }
    }
  })

  it('falls back to en-US for a non-catalog language without throwing', async () => {
    await expect(i18n.changeLanguage('en-GB')).resolves.toBeTypeOf('function')

    // en-GB has no pack; resolution falls through the fallback chain to en-US.
    expect(i18n.t('common.copy')).toBe('Copy')
  })
})
