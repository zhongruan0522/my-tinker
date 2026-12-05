import type { WebviewTag } from 'electron'

import { getBrowserStartPageUrl, rememberBrowserPageUrl } from '@renderer/services/browserStartPage'
import { normalizeBrowserEntryUrl } from '@shared/utils/browserUrl'
import { WebviewSecurityProfile } from '@shared/utils/webviewSecurity'

export interface TopicBrowserResource {
  topicId: string
  pageId: string
  sourceUrl: string
  securityProfile: WebviewSecurityProfile
  anchor: HTMLElement | null
  overlays: HTMLElement | null
  reloadKey?: number | string
  guest: WebviewTag | null
  bindingId?: string
  executing: boolean
  url: string
  title: string
  favicon?: string
  ready: boolean
  loading: boolean
  failed: boolean
  previewKey?: string
}

interface BrowserPages {
  pages: readonly TopicBrowserResource[]
  activePageId?: string
}
const emptyPages: readonly TopicBrowserResource[] = []

/** Guests outlive presentation subscriptions: a page keeps its guest while a tab shows its topic. */
export class TopicBrowserRuntimeService {
  private readonly owners = new Map<string, Set<string>>()
  private readonly topics = new Map<string, BrowserPages>()
  private readonly listeners = new Set<() => void>()
  private ids: readonly string[] = []

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getIds = () => this.ids
  hasTopic = (topicId: string) => this.topics.has(topicId)
  getPages = (topicId: string) => this.topics.get(topicId)?.pages ?? emptyPages
  get = (topicId: string, pageId = this.topics.get(topicId)?.activePageId) =>
    this.getPages(topicId).find((page) => page.pageId === pageId)

  declare(topicId: string, ownerTabId: string): void {
    for (const [previousTopicId, previousOwners] of this.owners) {
      if (previousTopicId === topicId || !previousOwners.delete(ownerTabId)) continue
      this.releaseUnowned(previousTopicId)
    }
    const owners = this.owners.get(topicId) ?? new Set<string>()
    owners.add(ownerTabId)
    this.owners.set(topicId, owners)
  }

  ensure(topicId: string, url?: string, profile: WebviewSecurityProfile = WebviewSecurityProfile.Browser): void {
    const existing = this.get(topicId)
    if (existing) {
      if (url) this.navigate(topicId, existing.pageId, url, profile)
    } else if (!this.hasTopic(topicId) || url) {
      this.openPage(topicId, url, profile)
    }
  }

  openStartPage(topicId: string): string | undefined {
    return this.openPage(topicId, getBrowserStartPageUrl(`topic:${topicId}`), undefined, { reuse: false })
  }

  openPage(
    topicId: string,
    url = 'about:blank',
    profile: WebviewSecurityProfile = WebviewSecurityProfile.Browser,
    options: { pageId?: string; activate?: boolean; previewKey?: string; reuse?: boolean } = {}
  ): string | undefined {
    if (!this.owners.has(topicId)) return
    if (url !== 'about:blank') url = normalizeBrowserEntryUrl(url)
    const pages = this.getPages(topicId)
    const securityProfile = url.startsWith('file:') ? WebviewSecurityProfile.HtmlFile : profile
    const existing = pages.find((page) =>
      options.pageId
        ? page.pageId === options.pageId
        : options.previewKey
          ? page.previewKey === options.previewKey
          : options.reuse !== false &&
            url !== 'about:blank' &&
            page.url === url &&
            page.securityProfile === securityProfile
    )
    const activate = options.activate ?? true
    if (existing) {
      if (options.previewKey || options.pageId) this.navigate(topicId, existing.pageId, url, securityProfile)
      if (activate) this.activate(topicId, existing.pageId)
      return existing.pageId
    }
    const pageId = options.pageId ?? crypto.randomUUID()
    const previous = this.topics.get(topicId)
    this.topics.set(topicId, {
      pages: [
        ...pages,
        {
          topicId,
          pageId,
          sourceUrl: url,
          securityProfile,
          url,
          title: '',
          anchor: null,
          overlays: null,
          guest: null,
          executing: false,
          ready: false,
          loading: true,
          failed: false,
          previewKey: options.previewKey
        }
      ],
      activePageId: activate || !previous?.activePageId ? pageId : previous.activePageId
    })
    this.ids = [...this.topics.keys()]
    this.emit()
    return pageId
  }

  navigate(topicId: string, pageId: string, url: string, profile?: WebviewSecurityProfile): void {
    const existing = this.get(topicId, pageId)
    if (!existing) return
    if (url !== 'about:blank') url = normalizeBrowserEntryUrl(url)
    const securityProfile = url.startsWith('file:')
      ? WebviewSecurityProfile.HtmlFile
      : (profile ??
        (existing.securityProfile === WebviewSecurityProfile.HtmlFile
          ? WebviewSecurityProfile.Browser
          : existing.securityProfile))
    this.update(topicId, { sourceUrl: url, securityProfile }, pageId)
  }

  activate(topicId: string, pageId: string): void {
    const topic = this.topics.get(topicId)
    if (!topic || topic.activePageId === pageId || !this.get(topicId, pageId)) return
    const page = this.get(topicId, pageId)
    if (page?.ready && page.securityProfile === WebviewSecurityProfile.Browser)
      rememberBrowserPageUrl(`topic:${topicId}`, page.url)
    this.topics.set(topicId, { ...topic, activePageId: pageId })
    this.emit()
  }

  closePage(topicId: string, pageId: string): void {
    this.closePages(topicId, [pageId])
  }

  closePages(topicId: string, pageIds: readonly string[]): void {
    const topic = this.topics.get(topicId)
    if (!topic) return
    const closed = new Set(pageIds)
    const pages = topic.pages.filter((page) => !closed.has(page.pageId))
    if (pages.length === topic.pages.length) return
    const activeIndex = topic.pages.findIndex((page) => page.pageId === topic.activePageId)
    this.topics.set(topicId, {
      pages,
      activePageId:
        topic.activePageId && closed.has(topic.activePageId)
          ? (topic.pages.slice(activeIndex + 1).find((page) => !closed.has(page.pageId)) ?? pages.at(-1))?.pageId
          : topic.activePageId
    })
    this.emit()
  }

  update(topicId: string, patch: Partial<Omit<TopicBrowserResource, 'topicId' | 'pageId'>>, pageId?: string): void {
    const existing = this.get(topicId, pageId)
    const topic = this.topics.get(topicId)
    if (
      !existing ||
      !topic ||
      Object.entries(patch).every(([key, value]) => existing[key as keyof TopicBrowserResource] === value)
    )
      return
    if (
      patch.url !== undefined &&
      existing.securityProfile === WebviewSecurityProfile.Browser &&
      topic.activePageId === existing.pageId
    )
      rememberBrowserPageUrl(`topic:${topicId}`, patch.url)
    this.topics.set(topicId, {
      ...topic,
      pages: topic.pages.map((page) => (page === existing ? { ...page, ...patch } : page))
    })
    this.emit()
  }

  syncOwners(topicByTab: ReadonlyMap<string, string>): void {
    this.owners.clear()
    for (const [tabId, topicId] of topicByTab) {
      const owners = this.owners.get(topicId) ?? new Set<string>()
      owners.add(tabId)
      this.owners.set(topicId, owners)
    }
    for (const topicId of this.topics.keys()) {
      if (!this.owners.has(topicId)) this.close(topicId)
    }
  }

  private releaseUnowned(topicId: string): void {
    if (this.owners.get(topicId)?.size) return
    this.close(topicId)
  }

  close(topicId: string): void {
    this.owners.delete(topicId)
    if (!this.topics.delete(topicId)) return
    this.ids = [...this.topics.keys()]
    this.emit()
  }

  dispose(): void {
    this.owners.clear()
    this.topics.clear()
    this.ids = []
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

export const topicBrowserRuntimeService = new TopicBrowserRuntimeService()
