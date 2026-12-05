import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { lstat, realpath } from '@main/utils/file'
import { type AbsoluteFilePath, AbsoluteFilePathSchema } from '@shared/types/file'

interface WebviewRequestDetails {
  readonly resourceType: string
  readonly url: string
  readonly webContents?: { readonly id: number }
  readonly webContentsId?: number
}

const MAIN_FRAME = 'mainFrame'

interface AuthorizedFileRoot {
  readonly lexical: AbsoluteFilePath
  readonly canonical: AbsoluteFilePath
}

export function isAllowedHtmlFileEntryUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl === 'about:blank') return true
  const filePath = parseLocalFileUrl(rawUrl)
  return Boolean(filePath && isHtmlPath(filePath))
}

/**
 * File access granted only after a user explicitly opens a local HTML file.
 * The HTML artifact preview profile remains data-only and never uses this policy.
 */
export class HtmlFileRequestPolicy {
  private readonly rootByWebContentsId = new Map<number, Promise<AuthorizedFileRoot | undefined>>()

  async isAllowed(details: WebviewRequestDetails): Promise<boolean> {
    if (details.url === 'about:blank') return true
    const webContentsId = getWebContentsId(details)
    if (webContentsId === undefined) return false

    const url = parseUrl(details.url)
    if (!url) return false

    if (details.resourceType === MAIN_FRAME) {
      if (url.protocol !== 'file:') return false
      let authorizedRootPromise = this.rootByWebContentsId.get(webContentsId)
      if (!authorizedRootPromise) {
        authorizedRootPromise = authorizeInitialFileRoot(url)
        this.rootByWebContentsId.set(webContentsId, authorizedRootPromise)
        const authorizedRoot = await authorizedRootPromise
        if (!authorizedRoot && this.rootByWebContentsId.get(webContentsId) === authorizedRootPromise) {
          this.rootByWebContentsId.delete(webContentsId)
        }
        return Boolean(authorizedRoot)
      }

      const authorizedRoot = await authorizedRootPromise
      return authorizedRoot ? isAllowedFile(url, authorizedRoot, true) : false
    }

    const authorizedRootPromise = this.rootByWebContentsId.get(webContentsId)
    if (!authorizedRootPromise) return false
    const authorizedRoot = await authorizedRootPromise
    if (!authorizedRoot) return false

    if (url.protocol === 'file:') {
      return isAllowedFile(url, authorizedRoot, false)
    }

    return url.protocol === 'data:' || url.protocol === 'blob:'
  }

  forget(webContentsId: number): void {
    this.rootByWebContentsId.delete(webContentsId)
  }

  clear(): void {
    this.rootByWebContentsId.clear()
  }
}

export function isCanonicalPathInside(candidate: string, root: string): boolean {
  if (candidate === root) return true
  const rootWithSeparator = root.endsWith(path.sep) ? root : `${root}${path.sep}`
  return candidate.startsWith(rootWithSeparator)
}

export function parseLocalFileUrl(rawUrl: string | URL): AbsoluteFilePath | undefined {
  const url = typeof rawUrl === 'string' ? parseUrl(rawUrl) : rawUrl
  if (
    !url ||
    url.protocol !== 'file:' ||
    url.hostname ||
    url.username ||
    url.password ||
    url.pathname.startsWith('//')
  ) {
    return undefined
  }

  try {
    const filePath = fileURLToPath(url)
    if (filePath.startsWith('//') || filePath.startsWith('\\\\')) return undefined
    return AbsoluteFilePathSchema.parse(path.normalize(filePath))
  } catch {
    return undefined
  }
}

function getWebContentsId(details: WebviewRequestDetails): number | undefined {
  const webContentsId = details.webContentsId ?? details.webContents?.id
  return typeof webContentsId === 'number' && webContentsId > 0 ? webContentsId : undefined
}

function parseUrl(rawUrl: string): URL | undefined {
  try {
    return new URL(rawUrl)
  } catch {
    return undefined
  }
}

async function authorizeInitialFileRoot(url: URL): Promise<AuthorizedFileRoot | undefined> {
  const lexicalPath = parseLocalFileUrl(url)
  if (!lexicalPath || !isHtmlPath(lexicalPath)) return undefined

  const lexicalRoot = AbsoluteFilePathSchema.parse(path.dirname(lexicalPath))
  try {
    const rootMetadata = await lstat(lexicalRoot)
    if (!rootMetadata.isDirectory || rootMetadata.isSymbolicLink) return undefined

    const fileMetadata = await lstat(lexicalPath)
    if (!fileMetadata.isFile || fileMetadata.isSymbolicLink) return undefined

    const [canonicalRoot, canonicalPath] = await Promise.all([realpath(lexicalRoot), realpath(lexicalPath)])
    if (!isCanonicalPathInside(canonicalPath, canonicalRoot)) return undefined
    return { lexical: lexicalRoot, canonical: canonicalRoot }
  } catch {
    return undefined
  }
}

async function isAllowedFile(url: URL, authorizedRoot: AuthorizedFileRoot, requireHtml: boolean): Promise<boolean> {
  const lexicalPath = parseLocalFileUrl(url)
  if (
    !lexicalPath ||
    (requireHtml && !isHtmlPath(lexicalPath)) ||
    !isCanonicalPathInside(lexicalPath, authorizedRoot.lexical)
  ) {
    return false
  }

  try {
    const rootMetadata = await lstat(authorizedRoot.lexical)
    if (!rootMetadata.isDirectory || rootMetadata.isSymbolicLink) return false

    let currentPath = authorizedRoot.lexical
    let currentMetadata = rootMetadata
    const rootWithSeparator = authorizedRoot.lexical.endsWith(path.sep)
      ? authorizedRoot.lexical
      : `${authorizedRoot.lexical}${path.sep}`
    const pathSegments =
      lexicalPath === authorizedRoot.lexical ? [] : lexicalPath.slice(rootWithSeparator.length).split(path.sep)

    for (const segment of pathSegments) {
      currentPath = AbsoluteFilePathSchema.parse(path.join(currentPath, segment))
      currentMetadata = await lstat(currentPath)
      if (currentMetadata.isSymbolicLink) return false
      if (currentPath !== lexicalPath && !currentMetadata.isDirectory) return false
    }

    if (requireHtml && !currentMetadata.isFile) return false
    const canonicalPath = await realpath(lexicalPath)
    return isCanonicalPathInside(canonicalPath, authorizedRoot.canonical)
  } catch {
    return false
  }
}

function isHtmlPath(filePath: string): boolean {
  return ['.htm', '.html'].includes(path.extname(filePath).toLowerCase())
}
