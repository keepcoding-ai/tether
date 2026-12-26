// Which names, folders and links a local page may use. Pure text: nothing here touches the disk, so a UNC or device spelling is
// refused before the system could act on it. Every function takes the platform, so the Windows rules run in tests anywhere.
import { posix, win32, type PlatformPath } from 'node:path'
import type { Refusal } from './refusal.ts'

export type Platform = NodeJS.Platform

export function pathsOf(platform: Platform): PlatformPath {
  return platform === 'win32' ? win32 : posix
}

const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\..*)?$/i
/** The shape of a generated 8.3 name (`ENV~1`, `INVENT~1.KEY`). A long name of the same shape is refused with it. */
const SHORT = /^(?=[^.]{2,8}(?:\.|$))[^.]*~\d+(?:\.[^.]{0,3})?$/
const LOCAL_WIN32 = /^[A-Za-z]:[\\/]/

/** A name the system could read as something else than that name: separators, streams and drives (`:`), devices, `..`. */
function unsafeName(name: string): Refusal | undefined {
  if (name === '' || name === '.' || name === '..') return 'bad-name'
  if (/[\x00-\x1f\x7f"*:<>?|\\/]/.test(name)) return 'bad-name'
  if (/[. ]$/.test(name)) return 'bad-name'
  if (DEVICE.test(name)) return 'device'
  return undefined
}

/** Why a name below the folder may not be used, or undefined. The same rule for the name asked and for the real one. */
export function nameRefusal(name: string): Refusal | undefined {
  const unsafe = unsafeName(name)
  if (unsafe) return unsafe
  if (/^\.env/i.test(name) || /\.keys$/i.test(name)) return 'secret'
  if (name.startsWith('.')) return 'hidden'
  if (SHORT.test(name)) return 'short-name'
  return undefined
}

/** The first refusal among the names, or undefined when all of them may be used. */
export function namesRefusal(names: readonly string[]): Refusal | undefined {
  for (const name of names) {
    const why = nameRefusal(name)
    if (why) return why
  }
  return undefined
}

/** Why an absolute path may not even be looked at while the folder itself is resolved, or undefined. */
export function pathRefusal(path: string, platform: Platform): Refusal | undefined {
  if (path.includes('\0')) return 'bad-name'
  if (platform !== 'win32') {
    if (!path.startsWith('/')) return 'not-absolute'
    return /^\/(dev|proc|sys)(\/|$)/.test(posix.resolve(path)) ? 'device' : undefined
  }
  if (/^[\\/]/.test(path)) return 'network' // UNC, `\\?\`, `\\.\`, `\??\` (and `\x`, which depends on the current drive)
  if (!LOCAL_WIN32.test(path)) return 'not-absolute'
  for (const name of win32.resolve(path).slice(3).split('\\')) {
    const why = name === '' ? undefined : unsafeName(name)
    if (why) return why
  }
  return undefined
}

/**
 * The path of one file that is served alone, or undefined when it is not one: a drive's path (`\\?\C:\…` read as it) or a
 * network share's, `..` resolved, with no device and no stream in its names.
 */
export function plainPath(path: string, platform: Platform): string | undefined {
  if (path.includes('\0')) return undefined
  if (platform !== 'win32') return pathRefusal(path, platform) === undefined ? posix.resolve(path) : undefined
  let local = path.replace(/\//g, '\\')
  if (/^\\\\\?\\[A-Za-z]:\\/.test(local)) local = local.slice(4)
  if (!LOCAL_WIN32.test(local) && !/^\\\\[A-Za-z0-9._-]*[A-Za-z0-9_-]\\[^\\]/.test(local)) return undefined
  const full = win32.resolve(local)
  const names = full.slice(win32.parse(full).root.length).split('\\')
  return names.some(name => unsafeName(name) !== undefined) ? undefined : full
}

/**
 * Why a folder may not be opened, or undefined. Its own names may be hidden (worktrees and folders such as `.tmp` are normal
 * places for a page); below it they may not. `homes`: every known path of the person's folder.
 */
export function rootRefusal(root: string, homes: readonly string[], platform: Platform): Refusal | undefined {
  const why = pathRefusal(root, platform)
  if (why) return why
  const paths = pathsOf(platform)
  const path = paths.resolve(root)
  if (path === paths.parse(path).root) return 'drive-root'
  // The home's own names are not judged: one that breaks a rule (a user called `aux.silva`) still has to be protected.
  for (const home of homes) {
    if (paths.isAbsolute(home) && namesUnder(path, home, platform)) return 'home'
  }
  return undefined
}

function fold(path: string, platform: Platform): string {
  return platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path
}

/**
 * The names that lead from `root` to `path` ([] for the root itself), or undefined when it is outside. It compares as the file
 * system usually does, so it may only choose where to look: whether an open file is inside is told by `realNamesUnder`.
 */
export function namesUnder(root: string, path: string, platform: Platform): string[] | undefined {
  const paths = pathsOf(platform)
  const full = paths.resolve(path)
  const rel = paths.relative(fold(paths.resolve(root), platform), fold(full, platform))
  if (rel === '') return []
  if (paths.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${paths.sep}`)) return undefined
  return full.split(paths.sep).slice(-rel.split(paths.sep).length)
}

/**
 * The same for two paths the system itself told of open handles: letter by letter. Both come in the case kept on the disk, and
 * folding would take `Work` for `work` (two folders, where the directory is case-sensitive) or the Kelvin sign for a `k`.
 */
export function realNamesUnder(realRoot: string, realPath: string, platform: Platform): string[] | undefined {
  const { sep } = pathsOf(platform)
  return realPath.startsWith(realRoot + sep) ? realPath.slice(realRoot.length + 1).split(sep) : undefined
}

/** Where a link found in `dir` points, as an absolute local path, or undefined (UNC, device, volume id, drive-relative). */
export function linkTarget(dir: string, target: string, platform: Platform): string | undefined {
  if (platform !== 'win32') return posix.resolve(dir, target)
  let path = target.replace(/\//g, '\\')
  if (/^\\(\\|\?)\?\\[A-Za-z]:\\/.test(path)) path = path.slice(4)
  if (path.startsWith('\\')) return undefined
  if (!LOCAL_WIN32.test(path)) {
    if (/^[A-Za-z]:/.test(path)) return undefined
    path = win32.join(dir, path)
  }
  return LOCAL_WIN32.test(path) ? win32.resolve(path) : undefined
}
