// Walking a folder without ever leaving it. What counts as a link is decided here, once: anything that makes a name lead somewhere
// else (junction, symbolic link, mounted volume). On Windows lstat alone is not enough: a junction written with a volume's GUID, and
// a mounted volume, look like plain folders to it. readdir tells every reparse point, and the real path of a plain folder is its
// parent's plus its name, so a folder is entered only when all three agree. A folder this file wrongly takes for a link is harmless:
// undoing it is a non-recursive rmdir, which fails on a folder with something in it.
import { chmodSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync, type Dirent, type Stats } from 'node:fs'
import { sep, toNamespacedPath } from 'node:path'

export interface CleanFs {
  lstat(path: string): Promise<Stats>
  readdir(path: string, o: { withFileTypes: true }): Promise<Dirent[]>
  realpath(path: string): Promise<string>
  rename(from: string, to: string): Promise<void>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
  chmod(path: string, mode: number): Promise<void>
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, text: string): Promise<void>
}
/**
 * The disk itself, by direct calls: a tree is thousands of tiny ones, and each trip through the thread pool costs ten times the call.
 * They hold the thread, so a removal belongs in a process of its own, never in a loop that serves others.
 */
export const realFs: CleanFs = {
  lstat: async (path) => lstatSync(path),
  readdir: async (path, o) => readdirSync(path, o),
  realpath: async (path) => realpathSync.native(path),
  rename: async (from, to) => renameSync(from, to),
  unlink: async (path) => unlinkSync(path),
  rmdir: async (path) => rmdirSync(path),
  chmod: async (path, mode) => chmodSync(path, mode),
  readFile: async (path, encoding) => readFileSync(path, encoding),
  writeFile: async (path, text) => writeFileSync(path, text),
}

const isWin = process.platform === 'win32'
/** The form given to the system: past 260 characters and with trailing dots, a Windows path only works as `\\?\`. */
export const long = (path: string): string => (isWin ? toNamespacedPath(path) : path)
export const childOf = (dir: string, name: string): string => (dir.endsWith(sep) ? dir + name : dir + sep + name)
export const errnoOf = (e: unknown): string => String((e as NodeJS.ErrnoException | undefined)?.code ?? (e as Error | undefined)?.message ?? e)
export const isAbsent = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(errnoOf(e))

/** Mount points of this system by path (Linux: a bind mount in the same file system is invisible to lstat). Windows and others: empty. */
export async function mountPoints(fs: CleanFs): Promise<ReadonlySet<string>> {
  if (process.platform !== 'linux') return new Set()
  const text = await fs.readFile('/proc/self/mountinfo', 'utf8')
  return new Set(text.split('\n').map((l) => l.split(' ')[4]).filter((p) => p !== undefined).map((p) => p.replace(/\\(\d{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))))
}

export interface Walker { fs: CleanFs; /** The volume of the root. */ dev: number; mounts: ReadonlySet<string> }
export async function walkerOf(fs: CleanFs, root: string): Promise<Walker> {
  return { fs, dev: (await fs.lstat(long(root))).dev, mounts: await mountPoints(fs) }
}

/** `path` (its parent's real path and its exact name) is, right now, a plain folder of the same volume. */
export async function isPlainFolder(w: Walker, path: string): Promise<boolean> {
  const st = await w.fs.lstat(long(path))
  if (st.isSymbolicLink() || !st.isDirectory() || st.dev !== w.dev || w.mounts.has(path)) return false
  return !isWin || (await w.fs.realpath(long(path))) === path
}

export type EntryKind = 'link' | 'folder' | 'file'
/** What an entry is, asked of the system now. */
export async function entryKind(w: Walker, path: string, entry: Dirent): Promise<EntryKind> {
  if (entry.isSymbolicLink()) return 'link'
  const st = await w.fs.lstat(long(path))
  if (st.isSymbolicLink()) return 'link'
  if (!st.isDirectory()) return 'file'
  return (await isPlainFolder(w, path)) ? 'folder' : 'link'
}

export interface Scan {
  links: string[]
  /** Folders with a `.git` of any kind, and bare repositories. */
  repos: { path: string; bare: boolean }[]
  /** Programs and libraries: a running one does not stop a rename, but cannot be removed. */
  programs: string[]
  entries: number
}
const PROGRAM = /\.(exe|dll|node|pyd|com|scr|ocx|cpl|sys)$/i

/** Everything under `root` that matters before a removal. Throws at the first folder it cannot read: what was not seen is never assumed clean. */
export async function scan(w: Walker, root: string): Promise<Scan> {
  const out: Scan = { links: [], repos: [], programs: [], entries: 0 }
  if (!(await isPlainFolder(w, root))) throw Object.assign(new Error('the root is not a plain folder'), { code: 'ELINK' })
  const todo = [root]
  for (let dir = todo.pop(); dir !== undefined; dir = todo.pop()) {
    const entries = await w.fs.readdir(long(dir), { withFileTypes: true })
    const names = new Set(entries.map((e) => (isWin ? e.name.toLowerCase() : e.name)))
    if (names.has('.git')) out.repos.push({ path: dir, bare: false })
    // The .git folder of a repository found above is not a second one; one kept in .git/modules is.
    else if (names.has('head') || names.has('HEAD')) {
      if (names.has('objects') && names.has('refs') && !/[\\/]\.git$/i.test(dir)) out.repos.push({ path: dir, bare: true })
    }
    for (const e of entries) {
      out.entries++
      const path = childOf(dir, e.name)
      if (e.isFile()) { if (PROGRAM.test(e.name)) out.programs.push(path); continue } // readdir marks every reparse point as a link: a plain file is one
      const kind = await entryKind(w, path, e)
      if (kind === 'link') out.links.push(path)
      else if (kind === 'folder') todo.push(path)
    }
  }
  return out
}

const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'ETXTBSY'])
export const isLockError = (e: unknown): boolean => LOCKED.has(errnoOf(e))
export const PATIENCE: readonly number[] = [50, 100, 200, 400]
/** Runs `act`, trying a refusal again for a moment: an antivirus or an indexer lets go by itself. */
export async function patiently(act: () => Promise<void>, waits: readonly number[] = PATIENCE): Promise<void> {
  for (let i = 0; ; i++) {
    try { return await act() } catch (e) {
      if (i >= waits.length || !isLockError(e)) throw e
      await new Promise((r) => setTimeout(r, waits[i]))
    }
  }
}

/** Undoes the link itself, never what it leads to: neither call is recursive, and neither follows a link. */
export async function undoLink(fs: CleanFs, path: string): Promise<void> {
  await patiently(async () => {
    try { await fs.unlink(long(path)) } catch (e) {
      if (isAbsent(e)) return
      try { await fs.rmdir(long(path)) } catch (e2) { throw errnoOf(e2) === 'ENOTDIR' ? e : e2 }
    }
  })
  try { await fs.lstat(long(path)) } catch (e) { if (errnoOf(e) === 'ENOENT') return; throw e }
  throw Object.assign(new Error('the link is still there'), { code: 'EEXIST' })
}

export async function removeFile(fs: CleanFs, path: string, waits?: readonly number[]): Promise<void> {
  try { await fs.unlink(long(path)); return } catch (e) {
    if (errnoOf(e) === 'ENOENT') return
    if (!isLockError(e)) throw e
  }
  // Never chmod through a link: only a file that lstat still shows as one.
  if ((await fs.lstat(long(path))).isFile()) await fs.chmod(long(path), 0o666).catch(() => {})
  await patiently(async () => { try { await fs.unlink(long(path)) } catch (e) { if (errnoOf(e) !== 'ENOENT') throw e } }, waits)
}

export interface Left { path: string; errno: string }
export interface Emptied { /** What resisted, the first ones. */ left: Left[]; leftCount: number }
const LEFT_MAX = 20

/**
 * Empties `root` of everything but `keep` (a name directly in it). Each entry is asked again what it is; a link met here (none was
 * left a moment ago) stops everything. What resists does not stop the rest, except that a `.git` goes last and only from a folder
 * otherwise empty, so git can still answer for what stayed.
 */
export async function emptyFolder(w: Walker, root: string, keep: string): Promise<Emptied> {
  const out: Emptied = { left: [], leftCount: 0 }
  let stop = false
  const resist = (path: string, errno: string): void => { if (++out.leftCount <= LEFT_MAX) out.left.push({ path, errno }) }
  const linkMet = (path: string): void => { stop = true; resist(path, 'ELINK') }
  const one = async (path: string, entry: Dirent): Promise<void> => {
    if (stop) return
    try {
      const kind = await entryKind(w, path, entry)
      if (kind === 'link') return linkMet(path)
      if (kind === 'file') return await removeFile(w.fs, path, out.leftCount > LEFT_MAX ? [] : PATIENCE)
      if (await empty(path)) await patiently(() => w.fs.rmdir(long(path)))
    } catch (e) { if (errnoOf(e) !== 'ENOENT') resist(path, errnoOf(e)) }
  }
  /** True when nothing stayed in it. */
  const empty = async (dir: string): Promise<boolean> => {
    const before = out.leftCount
    const entries = (await w.fs.readdir(long(dir), { withFileTypes: true })).filter((e) => dir !== root || e.name !== keep)
    if (!(await isPlainFolder(w, dir))) { linkMet(dir); return false } // swapped while it was read
    const git = entries.filter((e) => e.name.toLowerCase() === '.git')
    const files = entries.filter((e) => e.isFile() && !git.includes(e))
    for (const e of files) await one(childOf(dir, e.name), e)
    for (const e of entries) if (!e.isFile() && !git.includes(e)) await one(childOf(dir, e.name), e)
    if (out.leftCount === before) for (const e of git) await one(childOf(dir, e.name), e)
    return !stop && out.leftCount === before
  }
  try { await empty(root) } catch (e) { resist(root, errnoOf(e)) }
  return out
}
