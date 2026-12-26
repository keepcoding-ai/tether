// The disk side of local pages (no Electron): a folder opened once, and then its files, each one
//   1. checked as text (address.ts), before any disk access;
//   2. walked one name at a time: lstat, and a link is read, never followed by the system. Its target must be a local path
//      inside the folder, and the walk starts again there. Nothing outside the folder, and no UNC target, is touched;
//   3. opened ONCE. The rest is judged on the open handle (its real path, the name rules again, a regular file with a single
//      name on the disk), and the caller reads from that same handle.
// What another process swaps between 2 and 3 is caught in 3. One thing is not: the system follows a link put there in that gap
// while it opens, so a link to a network share would be contacted (and then refused) by the opening itself.
import { constants, type Stats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { newLocalPageId, parseAddress, type AddressRoot } from './address.ts'
import { createFinalPath, type FinalPath } from './final-path.ts'
import { linkTarget, namesRefusal, namesUnder, pathRefusal, pathsOf, realNamesUnder, rootRefusal, type Platform } from './path-rules.ts'
import { Refused } from './refusal.ts'

export interface LocalFs {
  lstat(path: string): Promise<Pick<Stats, 'isDirectory' | 'isFile' | 'isSymbolicLink'>>
  readlink(path: string): Promise<string>
  open(path: string, flags: number): Promise<FileHandle>
}

/** Replaced only by the tests: a disk that counts touches, a swap right before the opening, a check that fails. */
export interface LocalFileDeps {
  fs: LocalFs
  finalPath: FinalPath
  platform: Platform
  /** The person's folder, by every path known for it. */
  homes: readonly string[]
}

const DISK: LocalFs = { lstat: path => fsp.lstat(path), readlink: path => fsp.readlink(path), open: (path, flags) => fsp.open(path, flags) }
const finalPathOfHandle = createFinalPath()

function withDefaults(deps: Partial<LocalFileDeps>): LocalFileDeps {
  return {
    fs: deps.fs ?? DISK,
    finalPath: deps.finalPath ?? finalPathOfHandle,
    platform: deps.platform ?? process.platform,
    homes: deps.homes ?? knownHomes(),
  }
}

/** The environment's home and the account's: either one may have been moved. */
function knownHomes(): string[] {
  const homes = [homedir()]
  try { homes.push(userInfo().homedir) } catch { /* an account without an entry: the environment's stands */ }
  return homes.filter(home => home !== '')
}

// A plain read. Where they exist: never through a final link, and never waiting on a pipe put in the file's place.
const READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const MAX_LINKS = 16

/** A folder a page may read from, until it is revoked. Made by openLocalRoot, or by openLoneFile for one file. */
export class LocalRoot implements AddressRoot {
  readonly id: string = newLocalPageId()
  /** The real path, fixed when the folder was opened. */
  readonly path: string
  readonly askedPath: string
  /** Only one file is served, `path` itself, by this name: nothing beside it exists for the page. */
  readonly only: string | undefined
  #revoked = false
  readonly #onRevoke = new Set<() => void>()

  constructor(path: string, askedPath: string, only?: string) {
    this.path = path
    this.askedPath = askedPath
    this.only = only
  }

  get revoked(): boolean { return this.#revoked }

  /** Nothing more is delivered, not even the rest of an answer under way. What a page already loaded stays in it: close it too. */
  revoke(): void {
    this.#revoked = true
    const stops = [...this.#onRevoke]
    this.#onRevoke.clear()
    for (const stop of stops) stop()
  }

  /** Runs `stop` when the folder is revoked (now, if it already was). Answers how to forget it. */
  whenRevoked(stop: () => void): () => void {
    if (this.#revoked) { stop(); return () => {} }
    this.#onRevoke.add(stop)
    return () => { this.#onRevoke.delete(stop) }
  }
}

/**
 * The path the names lead to from `start`, with no link in it. `confined`: links may only stay under `start`, by allowed names;
 * otherwise (the folder itself being resolved) they may lead to any local path.
 */
async function walk(start: string, names: readonly string[], confined: boolean, { fs, platform }: LocalFileDeps): Promise<string> {
  const paths = pathsOf(platform)
  const pending = [...names]
  let current = start
  let links = 0
  while (pending.length > 0) {
    const next = paths.join(current, pending.shift()!)
    const st = await fs.lstat(next).catch(() => { throw new Refused('not-found') })
    if (!st.isSymbolicLink()) {
      if (pending.length > 0 && !st.isDirectory()) throw new Refused('not-found')
      // What is not a file is never opened (a pipe or a device could answer to the opening alone).
      if (confined && pending.length === 0 && !st.isFile()) throw new Refused('not-file')
      current = next
      continue
    }
    if (++links > MAX_LINKS) throw new Refused('too-many-links')
    const target = linkTarget(current, await fs.readlink(next).catch(() => { throw new Refused('not-found') }), platform)
    if (target === undefined) throw new Refused(confined ? 'link-outside' : 'network')
    const base = confined ? start : paths.parse(target).root
    const rest = namesUnder(base, target, platform)
    if (!rest) throw new Refused('link-outside')
    const why = confined ? namesRefusal(rest) : pathRefusal(target, platform)
    if (why) throw new Refused(why)
    pending.unshift(...rest)
    current = base
  }
  // A link to the folder itself leaves nothing to open.
  if (confined && current === start) throw new Refused('not-file')
  return current
}

async function openForReading(path: string, { fs }: LocalFileDeps, flags = READ): Promise<FileHandle> {
  return fs.open(path, flags).catch(() => { throw new Refused('not-found') })
}

/** The real path of a folder, asked of its handle. */
async function realFolder(path: string, deps: LocalFileDeps, flags?: number): Promise<string> {
  const handle = await openForReading(path, deps, flags)
  try {
    if (!(await handle.stat()).isDirectory()) throw new Refused('not-folder')
    return await deps.finalPath(handle.fd)
  } finally {
    await handle.close()
  }
}

/** The homes plus their real paths. They are the system's own choice, so here it may follow the links (a moved profile). */
async function withRealHomes(deps: LocalFileDeps): Promise<string[]> {
  const homes = [...deps.homes]
  for (const home of deps.homes) {
    const why = pathRefusal(home, deps.platform)
    if (why === 'network' || why === 'not-absolute') continue // a network share cannot be under a local folder: not contacted
    try { homes.push(await realFolder(home, deps, constants.O_RDONLY)) } catch { /* it does not exist: its text still counts */ }
  }
  return homes
}

/** The real path of a local folder, any but a network one: what other real paths are compared with. Throws Refused. */
export async function openRealFolder(dir: string, deps: Partial<LocalFileDeps> = {}): Promise<string> {
  const all = withDefaults({ homes: [], ...deps })
  const why = pathRefusal(dir, all.platform)
  if (why) throw new Refused(why)
  const asked = pathsOf(all.platform).resolve(dir)
  const drive = pathsOf(all.platform).parse(asked).root
  return realFolder(await walk(drive, namesUnder(drive, asked, all.platform) ?? [], false, all), all)
}

/** The system opens it as it opens anything for this account: links followed, whatever its folder. A pipe is not waited for. */
const READ_ALONE = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)

/** The file `path` (path-rules.ts `plainPath`) as the only one its page may read. Throws Refused. */
export async function openLoneFile(path: string, deps: Partial<LocalFileDeps> = {}): Promise<LocalRoot> {
  const all = withDefaults({ homes: [], ...deps })
  const handle = await openForReading(path, all, READ_ALONE)
  try {
    if (!(await handle.stat()).isFile()) throw new Refused('not-file')
  } finally { await handle.close() }
  return new LocalRoot(path, path, `page${/\.[A-Za-z0-9]{1,8}$/.exec(path)?.[0] ?? ''}`)
}

async function openOnly(root: LocalRoot, names: readonly string[], all: LocalFileDeps): Promise<LocalFile> {
  if (names.length !== 1 || names[0] !== root.only) throw new Refused('outside')
  const handle = await openForReading(root.path, all, READ_ALONE)
  try {
    const st = await handle.stat()
    if (!st.isFile()) throw new Refused('not-file')
    if (root.revoked) throw new Refused('revoked')
    return { handle, size: st.size, path: root.path, name: names[0]! }
  } catch (err) {
    await handle.close().catch(() => { /* already closed */ })
    throw err
  }
}

/** Opens `dir` as a page's folder: the rules hold for the path as given and for the real one. Throws Refused. */
export async function openLocalRoot(dir: string, deps: Partial<LocalFileDeps> = {}): Promise<LocalRoot> {
  const all = withDefaults(deps)
  const { platform } = all
  const refuse = (path: string, homes: readonly string[]): void => {
    const why = rootRefusal(path, homes, platform)
    if (why) throw new Refused(why)
  }
  refuse(dir, all.homes)
  const asked = pathsOf(platform).resolve(dir)
  const drive = pathsOf(platform).parse(asked).root
  const walked = await walk(drive, namesUnder(drive, asked, platform) ?? [], false, all)
  refuse(walked, all.homes)
  const real = await realFolder(walked, all)
  refuse(real, await withRealHomes(all))
  return new LocalRoot(real, asked)
}

/** An open file of the folder. Whoever gets it closes `handle`. */
export interface LocalFile {
  handle: FileHandle
  size: number
  /** Where it really is. */
  path: string
  /** The name it was asked by (what its type is told from). */
  name: string
}

/** Opens the file of an address of `root`. Throws Refused, and then nothing stays open. */
export async function openLocalFile(root: LocalRoot, url: string, deps: Partial<LocalFileDeps> = {}): Promise<LocalFile> {
  const all = withDefaults({ homes: [], ...deps })
  if (root.revoked) throw new Refused('revoked')
  const names = parseAddress(url, root.id)
  if (root.only !== undefined) return openOnly(root, names, all)
  const handle = await openForReading(await walk(root.path, names, true, all), all)
  try {
    const path = await all.finalPath(handle.fd)
    // After the path: Linux tells a deleted file as "name (deleted)", which would hide the end of its name; here it has no link left.
    const st = await handle.stat({ bigint: true })
    if (!st.isFile()) throw new Refused('not-file')
    if (st.nlink !== 1n) throw new Refused('hard-link')
    const real = realNamesUnder(root.path, path, all.platform)
    if (!real) throw new Refused('outside')
    const why = namesRefusal(real)
    if (why) throw new Refused(why)
    if (root.revoked) throw new Refused('revoked')
    return { handle, size: Number(st.size), path, name: names[names.length - 1]! }
  } catch (err) {
    await handle.close().catch(() => { /* already closed */ })
    throw err
  }
}
