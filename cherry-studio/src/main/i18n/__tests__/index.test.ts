import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { app } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getAppLanguage, t } from '@main/i18n'
import { defaultLanguage } from '@shared/utils/languages'

describe('main i18n', () => {
  beforeEach(() => {
    MockMainPreferenceServiceUtils.resetMocks()
  })

  describe('getAppLanguage', () => {
    it('uses the app.language preference when set', () => {
      MockMainPreferenceServiceUtils.setPreferenceValue('app.language', 'zh-CN')
      expect(getAppLanguage()).toBe('zh-CN')
    })

    it('falls back to the system locale (app.getLocale) when no preference is set', () => {
      // The shared electron mock returns 'en-US' from app.getLocale().
      expect(getAppLanguage()).toBe('en-US')
    })

    it.each([
      ['zh-HK', 'zh-CN'],
      ['zh-MO', 'zh-CN'],
      ['zh-Hant', 'zh-CN'],
      ['zh-Hant-CN', 'zh-CN'],
      ['zh-Hans-TW', 'zh-CN'],
      ['zh-SG', 'zh-CN'],
      ['zh', 'zh-CN']
    ] as const)('maps the Chinese system locale %s to %s', (systemLocale, expected) => {
      vi.mocked(app.getLocale).mockReturnValueOnce(systemLocale)
      expect(getAppLanguage()).toBe(expected)
    })

    it('falls back to the default language when the system locale is not in the catalog', () => {
      vi.mocked(app.getLocale).mockReturnValueOnce('xx-YY')
      const resolved = getAppLanguage()
      expect(resolved).toBe(defaultLanguage)
    })
  })

  describe('t', () => {
    it('resolves a key in the current language', () => {
      MockMainPreferenceServiceUtils.setPreferenceValue('app.language', 'zh-CN')
      expect(t('dialog.save_file')).toBe('保存文件')
    })

    it('selects the catalog from the preference language', () => {
      MockMainPreferenceServiceUtils.setPreferenceValue('app.language', 'en-US')
      expect(t('dialog.save_file')).toBe('Save File')
    })

    it('interpolates {{var}} placeholders', () => {
      MockMainPreferenceServiceUtils.setPreferenceValue('app.language', 'en-US')
      expect(t('notification.center.version_available', { version: '2.1.0' })).toBe('Cherry Studio 2.1.0 is available')
    })

    it('leaves placeholders without a matching param intact', () => {
      MockMainPreferenceServiceUtils.setPreferenceValue('app.language', 'en-US')
      expect(t('notification.center.version_available', { other: 'x' })).toBe('Cherry Studio {{version}} is available')
    })

    it('returns the key itself when it is missing from the catalog', () => {
      MockMainPreferenceServiceUtils.setPreferenceValue('app.language', 'en-US')
      // Missing everywhere: resolves neither the current language nor the en-US fallback.
      expect(t('does.not.exist')).toBe('does.not.exist')
    })

    it('resolves against an explicit language override, ignoring app.language', () => {
      // The API gateway's docs render one translation per requested language,
      // independent of the app's own language — this is what makes that possible.
      MockMainPreferenceServiceUtils.setPreferenceValue('app.language', 'en-US')
      expect(t('dialog.save_file', undefined, 'zh-CN')).toBe('保存文件')
      expect(t('dialog.save_file', undefined, 'en-US')).toBe('Save File')
    })
  })
})
