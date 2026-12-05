import path from 'node:path'

import { application } from '@application'
import { fileErrorCodes } from '@shared/ipc/errors/file'
import { IpcError } from '@shared/ipc/errors/IpcError'
import { type AbsoluteFilePath, AbsoluteFilePathSchema } from '@shared/types/file'

import { type DefaultOpenContext, safeOpen } from '../system'

function expandHomePath(rawPath: string): string {
  if (!rawPath.startsWith('~/') && !rawPath.startsWith('~\\')) return rawPath
  return path.join(application.getPath('sys.home'), rawPath.slice(2))
}

function unavailableTarget(rawPath: string, reason: 'relative' | 'invalid'): IpcError {
  return new IpcError(fileErrorCodes.OPEN_TARGET_UNAVAILABLE, `Refusing to open an unusable path: ${rawPath}`, {
    path: rawPath,
    reason
  })
}

/**
 * Turn a renderer-supplied path text into the absolute path to open. A relative path is refused:
 * the process cwd is meaningless in a packaged app, so resolving one would be a guess.
 */
export function resolveRequestedPath(rawPath: string): AbsoluteFilePath {
  const expanded = expandHomePath(rawPath.trim())
  if (!expanded) throw unavailableTarget(rawPath, 'invalid')
  if (!path.isAbsolute(expanded)) throw unavailableTarget(rawPath, 'relative')

  const parsed = AbsoluteFilePathSchema.safeParse(expanded)
  if (!parsed.success) throw unavailableTarget(rawPath, 'invalid')
  return parsed.data
}

/**
 * Open a renderer-supplied path with the system default app.
 *
 * Every raw-path entry point (`system.shell.open_path`) funnels through here, so an unusable path
 * can never reach `shell.openPath` — see `assertOpenableTarget` for why that matters on Linux.
 */
export async function openRequestPath(rawPath: string, context?: DefaultOpenContext): Promise<void> {
  return safeOpen(resolveRequestedPath(rawPath), context)
}
