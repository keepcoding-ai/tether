// Removes folders and files one by one and says what happened to each. A recursive delete once went through a junction and erased
// source code, so here no tree is handed to anything recursive. A folder goes by these steps, each a condition of the next:
//
//   guards      the places that are never removed, and the work git would lose (guards.ts, git.ts): nothing is touched
//   lock probe  a program in use inside, then the rename to `<name>.tether-removing`: refused by the system means held, and
//               nothing has changed. Under the new name nobody finds the folder by accident either.
//   links       every link is undone by itself, and a second walk confirms that none is left
//   removal     our own walker, which asks each entry again what it is and enters no link
//
// A marker in the renamed root says that the guards were passed and which git records are to be taken off, so a removal cut short is
// taken up when its target is asked again. Input and output are plain data, and nothing of the daemon is imported: it is
// made for a short-lived process, since its disk calls hold the thread.
import { promises as nodeFs } from 'node:fs'
import { basename, dirname, parse, resolve, sep } from 'node:path'
import { addressRefusal, guardRefusal, keyOf, type Facts, type GuardCode, type Kind, type Others, type Places } from './guards.ts'
import { judgeGit, runGit, takeRecordOff, type GitCode, type GitRunner, type RecordOff, type WorktreeRecord } from './git.ts'
import { holders as findHolders, type Holder, type HolderFinder } from './holders.ts'
import { childOf, emptyFolder, errnoOf, isAbsent, isLockError, long, patiently, realFs, removeFile, scan, undoLink, walkerOf, type CleanFs, type Left, type Walker } from './walk.ts'

export interface Target { id: string; path: string; kind: Kind; /** ms: a target born before it is refused. */ notBefore?: number }
export interface CleanOptions {
  /** The person's projects: never removed, nor anything above them. */
  protected: string[]
  tetherHome: string
  home: string
  /** What other live owners linked: a target that is, contains or is inside one of these is refused. */
  others?: Others[]
  git?: GitRunner
  holders?: HolderFinder
  /** For tests: some calls of the disk replaced. */
  fs?: Partial<CleanFs>
}
export type RefusalCode = GuardCode | GitCode | 'wrong-kind' | 'both-names'
export type Stage = 'look' | 'rename' | 'links' | 'remove'

export type Outcome =
  | { result: 'removed'; /** Links undone inside it (or it was one). */ links: number; /** Records of git worktrees that went with it. */ records: RecordOff[]; resumed: boolean }
  | { result: 'gone' }
  | { result: 'refused'; code: RefusalCode; facts: Facts }
  | { result: 'held'; errno: string; holders: Holder[]; blind: number | 'all' | 'failed'; /** Where it is now. */ at: string }
  | {
    result: 'failed'; stage: Stage; errno: string; message: string
    /** Where what is left of it is now. */
    at: string
    /** What resisted, the first ones, and how many did. Empty: the failure was before anything was removed. */
    left: Left[]; leftCount: number
    /** Links already undone inside it. */
    links: number
    holders?: Holder[]; blind?: number | 'all' | 'failed'
  }
export type Result = { id: string; path: string } & Outcome

export const REMOVING = '.tether-removing'
export const MARKER = '.tether-removing.json'

interface Ctx { fs: CleanFs; git: GitRunner; find: HolderFinder; places: Places }
interface Marker { path: string; records: WorktreeRecord[] }

/** Removes each target in turn. It never throws: whatever goes wrong with one is its own result. */
export async function removeAll(targets: Target[], opts: CleanOptions): Promise<Result[]> {
  const results: Result[] = []
  let ctx: Ctx | undefined
  for (const t of targets) {
    let outcome: Outcome
    try {
      ctx ??= await contextOf(opts) // inside: places that cannot be known fail every target, and remove none
      outcome = await removeOne(t, ctx)
    } catch (e) { outcome = failure('look', e, String(t?.path)) }
    results.push({ id: t?.id, path: t?.path, ...outcome })
  }
  return results
}

function failure(stage: Stage, e: unknown, at: string, more: { left?: Left[]; leftCount?: number; links?: number } = {}): Outcome & { result: 'failed' } {
  return { result: 'failed', stage, errno: errnoOf(e), message: String((e as Error | undefined)?.message ?? e), at, left: more.left ?? [], leftCount: more.leftCount ?? 0, links: more.links ?? 0 }
}

async function contextOf(opts: CleanOptions): Promise<Ctx> {
  const fs: CleanFs = { ...realFs, ...opts.fs }
  /** A place as given and as the disk resolves it. One that is not there, or is on the network (no target is, and it could take a minute to answer), has its text only. */
  const forms = async (what: string, path: string): Promise<string[]> => {
    const bad = typeof path === 'string' ? addressRefusal(path)?.code : 'relative'
    if (bad === 'relative' || bad === 'bad-name') throw new Error(`${what} is not an absolute path: ${String(path)}`)
    if (bad === 'network' || bad === 'device') return [path]
    return [...new Set([resolve(path), await fs.realpath(long(resolve(path))).catch(() => resolve(path))])]
  }
  const all = async (what: string, paths: string[]): Promise<string[]> => (await Promise.all(paths.map((p) => forms(what, p)))).flat()
  const e = process.env
  const drive = e.SystemDrive ?? 'C:'
  const win = process.platform === 'win32'
  const set = (...paths: (string | undefined)[]): string[] => [...new Set(paths.filter((p): p is string => p !== undefined && p !== ''))]
  if (!Array.isArray(opts.protected)) throw new Error('protected is not a list')
  return {
    fs, git: opts.git ?? runGit, find: opts.holders ?? findHolders,
    places: {
      home: await forms('home', opts.home),
      tetherHome: await forms('tetherHome', opts.tetherHome),
      protected: await all('protected', opts.protected),
      system: await all('system', win ? set(e.SystemRoot, `${drive}\\Windows`, e.ProgramFiles, e['ProgramFiles(x86)'], e.ProgramW6432, `${drive}\\Program Files`, `${drive}\\Program Files (x86)`) : ['/bin', '/boot', '/dev', '/etc', '/lib', '/proc', '/sbin', '/sys', '/usr', '/System', '/Applications']),
      systemRoots: await all('system', win ? set(e.ProgramData, `${drive}\\ProgramData`, e.PUBLIC) : ['/var', '/opt', '/tmp', '/private/tmp', '/Library', '/Volumes', '/mnt', '/media', '/srv', '/run', '/root']),
      others: (await Promise.all((opts.others ?? []).map(async (o) => (await forms('others', o.path)).map((path) => ({ path, whose: o.whose }))))).flat(),
    },
  }
}
const sameName = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/**
 * `name` in the folder whose real path is `parent`: its real path, and whether it is a link. The real path of a plain entry is its
 * parent's plus its name, in other letter case or, for an 8.3 name, another name; a name the folder does list is no 8.3 name.
 */
async function resolveIn(fs: CleanFs, parent: string, name: string): Promise<{ path: string; link: boolean }> {
  const path = childOf(parent, name)
  if ((await fs.lstat(long(path))).isSymbolicLink()) return { path, link: true }
  if (process.platform !== 'win32') return { path, link: false }
  const real = await fs.realpath(long(path))
  if (real === path || (sameName(dirname(real), parent) && sameName(basename(real), name))) return { path: real, link: false }
  const short = name.includes('~') && sameName(dirname(real), parent) && !(await fs.readdir(long(parent), { withFileTypes: true })).some((e) => sameName(e.name, name))
  return short ? { path: real, link: false } : { path, link: true }
}

/** The real path of the folder a target is in, walked down from the drive so that a link on the way is seen. */
async function resolveParent(fs: CleanFs, dir: string): Promise<{ path: string; throughLink?: string }> {
  const root = parse(dir).root
  let path = await fs.realpath(root)
  for (const name of dir.slice(root.length).split(sep).filter((p) => p !== '')) {
    const next = await resolveIn(fs, path, name)
    if (next.link) return { path: await fs.realpath(long(dir)), throughLink: next.path }
    path = next.path
  }
  return { path }
}

const there = (fs: CleanFs, path: string): Promise<boolean> => fs.lstat(long(path)).then(() => true, (e: unknown) => { if (isAbsent(e)) return false; throw e })

async function removeOne(t: Target, ctx: Ctx): Promise<Outcome> {
  const { fs } = ctx
  if (typeof t.path !== 'string') return { result: 'refused', code: 'bad-name', facts: { path: String(t.path) } }
  const bad = addressRefusal(t.path)
  if (bad) return { result: 'refused', ...bad }
  if (t.kind !== 'folder' && t.kind !== 'file') return { result: 'refused', code: 'wrong-kind', facts: { path: t.path, asked: String(t.kind) } }
  const given = resolve(t.path.replace(/^\\\\\?\\/, ''))

  let parent: Awaited<ReturnType<typeof resolveParent>>
  try { parent = await resolveParent(fs, dirname(given)) } catch (e) { if (isAbsent(e)) return { result: 'gone' }; throw e }
  let me: { path: string; link: boolean } | undefined
  try { me = await resolveIn(fs, parent.path, basename(given)) } catch (e) { if (!isAbsent(e)) throw e }
  const real = me?.path ?? childOf(parent.path, basename(given))
  const moved = real + REMOVING
  // A removal cut short left it under the other name.
  const resumed = t.kind === 'folder' && (await there(fs, moved))
  if (!me && !resumed) return { result: 'gone' }
  if (me && resumed) return { result: 'refused', code: 'both-names', facts: { path: real, other: moved } }
  const at = me ? real : moved

  const st = await fs.lstat(long(at))
  const refusal = guardRefusal({ given, real, throughLink: parent.throughLink, born: st.birthtimeMs, notBefore: t.notBefore }, ctx.places)
  if (refusal) return { result: 'refused', ...refusal }

  if (me?.link) { // only the link: what it leads to is somebody else's
    try { await undoLink(fs, at) } catch (e) { return failure('links', e, at) }
    return { result: 'removed', links: 1, records: [], resumed: false }
  }
  if (st.isDirectory() !== (t.kind === 'folder')) return { result: 'refused', code: 'wrong-kind', facts: { path: real, asked: t.kind, is: st.isDirectory() ? 'folder' : 'file' } }
  return t.kind === 'file' ? removeOneFile(at, ctx) : removeFolder({ real, at, moved, resumed }, ctx)
}

async function whoHolds(ctx: Ctx, path: string): Promise<{ holders: Holder[]; blind: number | 'all' | 'failed' }> {
  try { return await ctx.find(path) } catch { return { holders: [], blind: 'failed' } } // not knowing who is no reason to lose the answer
}
const held = async (ctx: Ctx, e: unknown, at: string): Promise<Outcome> => ({ result: 'held', errno: errnoOf(e), ...(await whoHolds(ctx, at)), at })

async function removeOneFile(at: string, ctx: Ctx): Promise<Outcome> {
  const judged = await judgeGit(ctx.git, ctx.fs, [], { root: at, marker: MARKER, halfRemoved: false })
  if (judged.refusal) return { result: 'refused', ...judged.refusal }
  try { await removeFile(ctx.fs, at) } catch (e) { return isLockError(e) ? held(ctx, e, at) : failure('remove', e, at) }
  return { result: 'removed', links: 0, records: [], resumed: false }
}

async function readMarker(fs: CleanFs, dir: string, real: string): Promise<Marker | undefined> {
  try {
    const m = JSON.parse(await fs.readFile(long(childOf(dir, MARKER)), 'utf8')) as Marker
    if (keyOf(m.path) !== keyOf(real) || !Array.isArray(m.records)) return undefined
    return { path: m.path, records: m.records.filter((r) => [r?.path, r?.record, r?.repository].every((p) => typeof p === 'string')) }
  } catch { return undefined } // none, or not one of ours: git is asked everything
}

/** Windows renames a folder with a running program inside, and only then refuses to remove the program: opening it to write tells before. */
async function programInUse(programs: string[]): Promise<unknown> {
  if (process.platform !== 'win32') return undefined
  for (const path of programs) {
    try { await (await nodeFs.open(long(path), 'r+')).close() } catch (e) { if (errnoOf(e) === 'EBUSY') return e }
  }
  return undefined
}

async function removeFolder(f: { real: string; at: string; moved: string; resumed: boolean }, ctx: Ctx): Promise<Outcome> {
  const { fs } = ctx
  const { real, moved } = f
  let w: Walker = await walkerOf(fs, f.at)
  const seen = await scan(w, f.at)
  const marker = await readMarker(fs, f.at, real)
  let records = marker?.records ?? []
  // Under the removing name with a marker, git was asked before the first removal, and what is missing now is our own doing.
  if (!(f.resumed && marker)) {
    const judged = await judgeGit(ctx.git, fs, seen.repos, { root: f.at, marker: MARKER, halfRemoved: marker !== undefined })
    if (judged.refusal) return { result: 'refused', ...judged.refusal }
    records = [...records, ...judged.records.filter((r) => !records.some((o) => keyOf(o.record) === keyOf(r.record)))]
  }
  const busy = await programInUse(seen.programs)
  if (busy !== undefined) return held(ctx, busy, f.at)

  if (!f.resumed) {
    try { await patiently(() => fs.rename(long(real), long(moved))) } catch (e) {
      if (isAbsent(e) && !(await there(fs, real))) return { result: 'gone' }
      return isLockError(e) ? held(ctx, e, real) : failure('rename', e, real)
    }
  }

  let links = 0
  /** Gives the folder its name back, when nobody took it meanwhile, and says where it ended. */
  const back = async (stage: Stage, e: unknown, left: Left[] = [], leftCount = 0): Promise<Outcome> => {
    const lock = left.some((l) => isLockError({ code: l.errno })) ? await whoHolds(ctx, moved) : undefined
    let at = moved
    try { if (!(await there(fs, real))) { await patiently(() => fs.rename(long(moved), long(real))); at = real } } catch { /* it stays under the removing name, and is taken up from there */ }
    const named = left.map((l) => ({ ...l, path: at + l.path.slice(moved.length) }))
    return { ...failure(stage, e, at, { left: named, leftCount, links }), ...lock }
  }
  try {
    await fs.writeFile(long(childOf(moved, MARKER)), JSON.stringify({ path: real, records } satisfies Marker))
    w = await walkerOf(fs, moved)
  } catch (e) { return back('rename', e) }

  let linkAt = moved
  try {
    for (const link of (await scan(w, moved)).links) { linkAt = link; await undoLink(fs, link); links++ }
    linkAt = moved
    const still = (await scan(w, moved)).links
    if (still.length > 0) return await back('links', { code: 'ELINK', message: 'a link is left' }, still.slice(0, 20).map((path) => ({ path, errno: 'ELINK' })), still.length)
  } catch (e) { return back('links', e, [{ path: linkAt, errno: errnoOf(e) }], 1) }

  const { left, leftCount } = await emptyFolder(w, moved, MARKER)
  if (leftCount > 0) return back('remove', { code: left[0]!.errno, message: `${leftCount} left` }, left, leftCount)

  const off: RecordOff[] = []
  for (const r of records) off.push(await takeRecordOff(ctx.git, fs, r))
  try {
    await removeFile(fs, childOf(moved, MARKER))
    await patiently(() => fs.rmdir(long(moved)))
  } catch (e) { return { ...failure('remove', e, moved, { left: [{ path: moved, errno: errnoOf(e) }], leftCount: 1, links }), ...(await whoHolds(ctx, moved)) } }
  return { result: 'removed', links, records: off, resumed: f.resumed }
}
