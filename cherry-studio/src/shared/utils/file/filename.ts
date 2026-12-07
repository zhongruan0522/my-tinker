/**
 * Filename predicates + sanitization — pure-string utilities usable from both
 * main and renderer.
 *
 * Two layers, deliberately separated:
 *
 * - **Spec** — `isValidPosixFileName` / `isValidWindowsFileName`: can this name
 *   exist on that filesystem? Ask this about a path you ALREADY HAVE (a scanned
 *   file, a stored row, a cross-platform migration check). `@shared/utils/file/pathSpec`
 *   builds on these.
 * - **Production** — `sanitizeFilename`: turns a proposed name into one that can
 *   be written on Windows, macOS and Linux alike. It applies the spec rules plus
 *   judgement calls, notably macOS's `:`, which is a Finder display convention
 *   and not a filesystem limit (`touch 'a:b.txt'` works).
 *
 * Conflating the two silently rejects real files: a macOS file honestly named
 * `a:b.txt` is legal on disk and must not fail a shape check just because
 * `sanitizeFilename` would rewrite it.
 *
 * Platform notes:
 * - Windows: rejects `< > : " / \ | ? *` and reserved names (CON / PRN /
 *   AUX / NUL / COM1-9 / LPT1-9), plus filenames ending in `.` or space.
 * - macOS: `sanitizeFilename` also replaces `:` — convention only, see above.
 * - Linux / other Unix: additionally rejects `/`.
 * - All platforms: rejects empty strings and embedded `NUL` (`\0`) characters.
 * - Length (> 255) is honoured by `sanitizeFilename` alone; see
 *   {@link FILE_NAME_MAX_LENGTH} for why the spec predicates leave it out.
 */

import { clampSurrogateBoundary } from '@shared/utils/text'

/**
 * Filesystem limit, in UTF-16 code units.
 *
 * Deliberately imprecise and left as-is: Linux caps `NAME_MAX` at 255 **bytes**,
 * so 85 CJK characters already exceed it while `.length` reports 85. macOS and
 * Windows count UTF-16 units, where this is exact. Tightening it would reject
 * names that current code accepts, which needs its own assessment.
 *
 * Best-effort, and used only where a name is being PRODUCED
 * (`sanitizeFilename` truncates). The spec predicates below deliberately do NOT
 * apply it.
 *
 * The line those predicates draw is namespace vs capacity:
 *
 * - A **namespace** rule belongs to the platform's path parser and holds on every
 *   volume it mounts. NTFS itself stores `a<b` and trailing dots quite happily —
 *   it is Win32 that refuses to name them. A string can be judged against these.
 * - A **capacity** rule belongs to the FILESYSTEM. `NAME_MAX` is 255 bytes on
 *   ext4 and 255 UTF-16 units on APFS, and the same Linux box mounting a FAT32
 *   stick gets a third answer. Nothing in the string says which volume it will
 *   land on, so no string-only predicate can decide it — and one that pretends to
 *   would reject real files (255 CJK characters is 765 bytes: fine on APFS,
 *   impossible on ext4).
 *
 * Windows happens to be uniform at 255 UTF-16 units across NTFS / FAT32 / exFAT /
 * ReFS, so a Windows-only check would be accurate today — but it would still be a
 * volume property being asserted by a name predicate, and it is what made a value
 * already sitting in the database stop parsing on read (see the
 * `KnowledgeRelativePathSchema` read path). Too long is `ENAMETOOLONG` at write
 * time, in the same bucket as a full disk.
 */
export const FILE_NAME_MAX_LENGTH = 255

/**
 * Characters Windows forbids anywhere in a filename. Includes both separators.
 *
 * Deliberately excludes the control range, which Windows also forbids:
 * {@link WINDOWS_CONTROL_CHARS} carries the rest, and the Windows predicate
 * tests the two separately.
 */
const WINDOWS_INVALID_CHARS = /[<>:"/\\|?*]/

/**
 * ASCII control characters, which Win32 forbids in a filename (U+0001–U+001F on
 * top of NUL). POSIX has no such rule — every byte but `/` and `\0` is an
 * ordinary filename character there — so this belongs only to the Windows
 * predicate.
 */
// oxlint-disable-next-line no-control-regex
const WINDOWS_CONTROL_CHARS = /[\x00-\x1f]/

/** Windows device names, reserved with or without an extension (`CON`, `COM1.txt`). */
const WINDOWS_RESERVED_NAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i

/**
 * Whether a single path SEGMENT can exist on a POSIX filesystem.
 *
 * POSIX forbids exactly two things in a filename — `/` and `\0`. Everything
 * else (`:`, `\`, `<`, trailing dots and spaces, `CON`) is an ordinary
 * character sequence.
 *
 * macOS and Linux agree on all of that: `sanitizeFilename` replaces `:` as a
 * Finder display convention, not as a filesystem rule, so that is not a
 * predicate here. They do NOT agree on `NAME_MAX` — bytes on ext4, UTF-16 units
 * on APFS — which is why this predicate is the two platforms' shared subset and
 * says nothing about length ({@link FILE_NAME_MAX_LENGTH} explains why no layer
 * here can). Splitting into per-OS predicates would not fix that: the limit is a
 * property of the mounted volume, not of the OS.
 *
 * This is the SPEC half — "could this name exist on disk". Consumers validating
 * an EXISTING path (migration checks, path-shape schemas) want this one; a name
 * that is being produced for writing goes through `sanitizeFilename`.
 */
export function isValidPosixFileName(name: string): boolean {
  return name.length > 0 && !name.includes('\0') && !name.includes('/')
}

/**
 * Whether a single path SEGMENT can exist on a Windows filesystem.
 *
 * Strictly narrower than {@link isValidPosixFileName}: Windows forbids
 * `< > : " / \ | ? *`, every ASCII control character, the reserved device
 * names, and trailing `.` or space. A name legal on POSIX is therefore often
 * illegal here — which is exactly the question a cross-platform migration has to
 * ask before restoring a Linux backup onto Windows.
 *
 * Every rule here is a Win32 NAMESPACE rule, so the answer holds on any volume
 * Windows mounts. Length is a volume property and is left out for the reason
 * given at {@link FILE_NAME_MAX_LENGTH}, so this proves "Win32 will not refuse
 * to name it", not "it will fit".
 *
 * Spec half, same as above — no convention rules.
 */
export function isValidWindowsFileName(name: string): boolean {
  return (
    name.length > 0 &&
    !WINDOWS_CONTROL_CHARS.test(name) &&
    !WINDOWS_INVALID_CHARS.test(name) &&
    !WINDOWS_RESERVED_NAMES.test(name) &&
    !name.endsWith('.') &&
    !name.endsWith(' ')
  )
}

/**
 * Replace forbidden characters in a filename so the result can be written on
 * any of Windows / macOS / Linux. Returns the empty string for empty input,
 * and `'untitled'` if every character was sanitised away.
 *
 * Steps (in order):
 * 1. Replace `< > : " / \ | ? *` and ASCII control chars (0x00-0x1f) with `replacement`.
 * 2. Replace Windows-reserved prefixes (CON / PRN / AUX / NUL / COM1-9 /
 *    LPT1-9) — preserves the trailing `.<ext>` or end-of-string.
 * 3. Truncate to 255 characters (filesystem limit).
 * 4. Trim trailing whitespace and dots (Windows convention) — runs after
 *    truncation so a cut cannot leave an exposed interior space/dot at the end.
 */
export function sanitizeFilename(fileName: string, replacement = '_'): string {
  if (!fileName) return ''

  let sanitized = fileName
    // Not `WINDOWS_INVALID_CHARS`: this one also strips ASCII control characters
    // and is global.
    // oxlint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, replacement)
    .replace(WINDOWS_RESERVED_NAMES, `${replacement}$2`)

  // 255 is a UTF-16 budget; cutting between a surrogate pair would leave a lone
  // half that Node writes as U+FFFD, so the on-disk name stops matching.
  sanitized = sanitized.slice(0, clampSurrogateBoundary(sanitized, FILE_NAME_MAX_LENGTH)).replace(/[\s.]+$/, '')

  if (!sanitized) {
    sanitized = 'untitled'
  }

  return sanitized
}
