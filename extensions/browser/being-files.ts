// A local file a being opens as a page (a being: an agent living outside the tether). How far it goes comes from tetherd
// (daemon.ts), never from what it asks:
//   total reach   any file this Windows account opens. A file whose folder may not be a page's (a drive's root, the person's own
//                 folder, a network share), or that the folder's rules refuse, is served alone: nothing beside it is.
//   isolated      only a file really inside a folder of its own panes: the path is judged as text before the disk is touched,
//                 then by the real place of the open folder and of the open file (local-page/files.ts).
//   a tab back    the same real folder it was born with, or nothing.
// The page is served from the folder of the file, in the being's own session (file-session.ts): in memory, offline, with none of
// the person's cookies, and nothing outside that folder. Every refusal is the same one.
import { openRealFolder, type LocalFileDeps } from '../../app/main/local-page/files.ts'
import { mimeOf } from '../../app/main/local-page/headers.ts'
import { namesUnder, pathRefusal, pathsOf, plainPath, type Platform } from '../../app/main/local-page/path-rules.ts'
import type { FileFolder, FileSessions } from './file-session.ts'
import { fileUrlOf, isFileUrl, type SavedFolder } from './tab-rules.ts'

/** What tetherd says of the being that asks. */
export type BeingReach = { total: true } | { folders: readonly string[] }
/** What lets a being's file tab be made: its reach at the act, or the folder a tab it already has was born with. */
export type FilePermit = BeingReach | SavedFolder

const PATH_MAX = 4096

/** The one answer to a file that is not there, not a file, or out of reach. */
export class BeingFileRefused extends Error {
  constructor() { super('file refused'); this.name = 'BeingFileRefused' }
}

/** What the browser draws by itself, told from the name: pages, images, PDF, sound, video and text. */
export function isShown(path: string): boolean {
  return /^(text|image|audio|video)\/|^application\/(pdf|json|xhtml\+xml)\b/.test(mimeOf(path.split(/[\\/]/).pop() ?? ''))
}

/** Whether the real path `path` is the real folder `root` or below it, letter by letter (both told by open handles). */
function within(root: string, path: string, platform: Platform): boolean {
  const { sep } = pathsOf(platform)
  const base = root.endsWith(sep) ? root.slice(0, -1) : root
  return path === base || path === root || path.startsWith(base + sep)
}

/** A path an isolated being may ask by: complete, of a local drive, with no `.` or `..`, no device and no stream in it. */
function isolatedPath(path: string, platform: Platform): boolean {
  if (pathRefusal(path, platform) !== undefined) return false
  return !path.split(platform === 'win32' ? /[\\/]/ : '/').some(name => name === '.' || name === '..')
}

export interface BeingPage { folder: FileFolder; address: string }

/** Opens the file `path` for the being `owner`. Throws BeingFileRefused, and then holds nothing. */
export async function openForBeing(files: FileSessions, owner: string, path: string, permit: FilePermit, deps: Partial<LocalFileDeps> = {}): Promise<BeingPage> {
  const platform = deps.platform ?? process.platform
  const paths = pathsOf(platform)

  const ready = async (folder: FileFolder): Promise<BeingPage> => {
    try {
      const address = folder.addressOf(path)
      if (address === undefined || await folder.check(address) !== undefined) throw new BeingFileRefused()
      folder.allow()
      await folder.open()
      return { folder, address }
    } catch { folder.release(); throw new BeingFileRefused() }
  }
  const inFolder = async (accepts: (real: string) => boolean): Promise<BeingPage> => {
    const folder = await files.acquire(paths.dirname(path), `slot:${owner}`, owner).catch(() => { throw new BeingFileRefused() })
    if (accepts(folder.realPath)) return ready(folder)
    folder.release()
    throw new BeingFileRefused()
  }
  const alone = async (born?: string): Promise<BeingPage> => {
    const plain = plainPath(path, platform)
    if (plain === undefined || (born !== undefined && plain !== born)) throw new BeingFileRefused()
    return ready(await files.acquireAlone(plain, `slot:${owner}`, owner).catch(() => { throw new BeingFileRefused() }))
  }

  if ('root' in permit) return permit.alone ? alone(permit.root) : inFolder(real => within(permit.root, real, platform))
  if ('total' in permit) return inFolder(() => true).catch(() => alone())

  if (!isolatedPath(path, platform)) throw new BeingFileRefused()
  const roots: string[] = []
  let asked = false
  for (const dir of permit.folders) {
    const real = await openRealFolder(dir, deps).catch(() => undefined)
    if (real === undefined) continue
    roots.push(real)
    asked ||= namesUnder(dir, path, platform) !== undefined || namesUnder(real, path, platform) !== undefined
  }
  if (!asked) throw new BeingFileRefused()
  return inFolder(real => roots.some(root => within(root, real, platform)))
}

/**
 * The `file:` address of the path a being asked by, or undefined when it may not ask by it. It is judged as it was written: an
 * address resolves `..` by itself.
 */
export function addressAsked(path: unknown, reach: BeingReach, platform: Platform = process.platform): string | undefined {
  if (typeof path !== 'string' || path.length > PATH_MAX) return undefined
  const asked = 'total' in reach ? plainPath(path, platform) : isolatedPath(path, platform) ? path : undefined
  const url = asked === undefined ? undefined : fileUrlOf(asked)
  return isFileUrl(url) ? url : undefined
}
