import { isWin } from '@renderer/utils/platform'

const isUncPath = (path: string): boolean => /^(?:\\\\|\/\/)[^\\/]+[\\/]+[^\\/]+/.test(path.trim())

// `\` separates Windows drive, UNC, and relative paths on Windows (`isWin`;
// the main window has no Node `process`). A POSIX path keeps `\` literal.
const backslashIsSeparator = (path: string): boolean => {
  const trimmed = path.trim()
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return false
  if (/^[A-Za-z]:[/\\]/.test(trimmed) || isUncPath(trimmed)) return true
  return isWin
}

const pathSegmentPattern = (path: string): RegExp => (backslashIsSeparator(path) ? /[/\\]+/ : /\/+/)

export const getPathBasename = (path: string): string => {
  const withoutTrailing = path.replace(backslashIsSeparator(path) ? /[\\/]+$/ : /\/+$/, '')
  if (!withoutTrailing) return path
  const segments = withoutTrailing.split(pathSegmentPattern(withoutTrailing)).filter(Boolean)
  return segments.at(-1) ?? withoutTrailing
}
