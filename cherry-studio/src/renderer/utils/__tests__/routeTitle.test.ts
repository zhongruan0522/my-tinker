import { beforeEach, describe, expect, it, vi } from 'vitest'

// Mock i18n before importing the module
vi.mock('@renderer/i18n/resolver', () => ({
  default: {
    t: vi.fn((key: string) => {
      const translations: Record<string, string> = {
        'title.chat': '对话',
        'title.paintings': '绘画',
        'title.translate': '翻译',
        'webPage.title': '网页',
        'title.knowledge': '知识库',
        'title.files': '文件',
        'apiGateway.title': '统一网关',
        'title.notes': '笔记',
        'settings.about.releases.title': '更新日志',
        'title.settings': '设置'
      }
      return translations[key] || key
    })
  }
}))

import { getDefaultRouteTitle, getRouteTitleKey, isTopLevelRoute } from '../routeTitle'

describe('routeTitle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('localizes the gateway tab title', () => {
    expect(getRouteTitleKey('/app/api-gateway')).toBe('apiGateway.title')
    expect(getDefaultRouteTitle('/app/api-gateway')).toBe('统一网关')
    expect(isTopLevelRoute('/app/api-gateway')).toBe(true)
  })

  it('titles a transient web page tab generically without treating it as a top-level route', () => {
    expect(getRouteTitleKey('/app/web/user-guide')).toBe('webPage.title')
    expect(getDefaultRouteTitle('/app/web/user-guide')).toBe('网页')
    expect(isTopLevelRoute('/app/web/user-guide')).toBe(false)
  })

  describe('getDefaultRouteTitle', () => {
    describe('unknown routes', () => {
      it('should return last segment for unknown routes', () => {
        expect(getDefaultRouteTitle('/unknown')).toBe('unknown')
        expect(getDefaultRouteTitle('/app/retired')).toBe('retired')
        expect(getDefaultRouteTitle('/foo/bar/baz')).toBe('baz')
      })

      it('should return pathname for root-like unknown routes', () => {
        expect(getDefaultRouteTitle('/x')).toBe('x')
      })
    })

    describe('edge cases', () => {
      it('should reject double slashes (protocol-relative URL)', () => {
        // '//chat' is a protocol-relative URL, so 'chat' parses as the host,
        // not an app-route path. parseAppRouteUrl rejects it and the title
        // falls back to the empty string.
        expect(getDefaultRouteTitle('//chat')).toBe('')
      })
    })
  })

  describe('getRouteTitleKey', () => {
    describe('unknown routes', () => {
      it('should return undefined for unknown routes', () => {
        expect(getRouteTitleKey('/unknown')).toBeUndefined()
        expect(getRouteTitleKey('/app/retired')).toBeUndefined()
        expect(getRouteTitleKey('/foo/bar')).toBeUndefined()
      })
    })
  })

  describe('isTopLevelRoute', () => {
    it('returns true only for bare top-level route tabs', () => {
      expect(isTopLevelRoute('/app/chat')).toBe(true)
      expect(isTopLevelRoute('/app/paintings')).toBe(true)
      expect(isTopLevelRoute('/app/release-notes')).toBe(true)
      expect(isTopLevelRoute('/app/chat?topicId=123')).toBe(false)
      expect(isTopLevelRoute('/app/paintings#section')).toBe(false)
      expect(isTopLevelRoute('/app/chat/topic-123')).toBe(false)
    })
  })
})
