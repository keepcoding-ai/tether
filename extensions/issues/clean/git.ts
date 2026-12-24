// What git says would be lost. Every question is read-only and takes no optional lock; an answer git does not give is a refusal,
// never "clean". The one thing written, after a removal, is git's own record of the linked worktree that was removed.
import { execFile } from 'node:child_process'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { keyOf, within, type Json, type Refusal } from './guards.ts'
import { childOf, errnoOf, long, type CleanFs, type Scan } from './walk.ts'

export type GitRunner = (cwd: string, args: string[]) => Promise<{ code: number | null; out: string }>
export type GitCode = 'git-changes' | 'git-changes-inside' | 'git-tracked-inside' | 'git-unpushed' | 'git-stash' | 'git-detached' | 'git-locked' | 'git-worktrees' | 'git-unreadable'
type Problem = { path: string; problem: GitCode; [fact: string]: Json }

/** A linked worktree that goes with the target, and where its repository keeps the record of it. */
export interface WorktreeRecord { path: string; record: string; repository: string }
export interface RecordOff { path: string; off: boolean; why?: string }

const GIT_TIMEOUT_MS = 60_000
/** Runs git itself, without the variables that would point it at another repository. */
export const runGit: GitRunner = (cwd, args) => new Promise((done) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)))
  execFile('git', args, { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
    (e, out) => done({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out }))
})

// No fsmonitor: git would start a daemon that stays with its feet in the folder.
const COMMON = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.longpaths=true', '-c', 'log.showSignature=false']
const SAMPLE = 10
/** What is under `path` (from the top, `/` between the parts), as it is written; on Windows in any letter case, since the index keeps the case it was added with. */
const under = (path: string): string[] => ['--', `:(literal${process.platform === 'win32' ? ',icase' : ''})${path}`]

class Unreadable extends Error {}
type Ask = (args: string[], alsoOk?: number) => Promise<{ code: number; out: string }>
const asker = (run: GitRunner, cwd: string, gitDir?: string): Ask => async (args, alsoOk) => {
  const r = await run(cwd, [...COMMON, ...(gitDir === undefined ? [] : [`--git-dir=${gitDir}`]), ...args])
  if (r.code !== 0 && (r.code === null || r.code !== alsoOk)) throw new Unreadable(`${args[0]} ${String(r.code)}`)
  return { code: r.code, out: r.out }
}
const lines = (out: string): string[] => out.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l !== '')

export interface JudgeOptions {
  /** The target's path now, and the name of the marker a removal leaves in its root. */
  root: string
  marker: string
  /** An earlier removal took part of it: what is missing is not somebody's work. */
  halfRemoved: boolean
}

/** The changes under `dir`, without those of the repositories judged by themselves. */
async function changes(ask: Ask, dir: string, o: JudgeOptions, repos: Scan['repos'], only: string[] = []): Promise<string[]> {
  const { out } = await ask(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none', '--no-renames', ...only])
  const own = new Set(repos.map((r) => keyOf(r.path)))
  const marker = keyOf(childOf(o.root, o.marker))
  return out.split('\0').filter((l) => l !== '').filter((l) => {
    const at = keyOf(resolve(dir, l.slice(3)))
    return !(l.startsWith('??') && (at === marker || own.has(at))) && !(o.halfRemoved && l.startsWith(' D'))
  })
}

async function judgeRepo(run: GitRunner, fs: CleanFs, repo: Scan['repos'][number], o: JudgeOptions, repos: Scan['repos']): Promise<{ problems: Problem[]; record?: WorktreeRecord }> {
  const problems: Problem[] = []
  const bad = (problem: GitCode, facts: Record<string, Json> = {}): void => { problems.push({ path: repo.path, problem, ...facts }) }
  const ask = asker(run, repo.path, repo.bare ? repo.path : undefined)
  const [gitDir, commonDir, top] = lines((await ask(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', ...(repo.bare ? [] : ['--show-toplevel'])])).out)
  if (!gitDir || !commonDir) throw new Unreadable('rev-parse')
  if (!repo.bare) {
    // A broken .git makes git answer for the repository around it.
    if (!top || keyOf(await fs.realpath(long(resolve(top)))) !== keyOf(repo.path)) throw new Unreadable('show-toplevel')
    const changed = await changes(ask, repo.path, o, repos)
    if (changed.length > 0) bad('git-changes', { count: changed.length, sample: changed.slice(0, SAMPLE) })
  }
  if (keyOf(gitDir) !== keyOf(commonDir)) { // a linked worktree: its commits live in the repository, which stays
    const locked = await fs.lstat(long(childOf(resolve(gitDir), 'locked'))).then(() => true, (e: unknown) => { if (errnoOf(e) === 'ENOENT') return false; throw e })
    if (locked) bad('git-locked')
    if ((await ask(['symbolic-ref', '-q', 'HEAD'], 1)).code === 1) {
      const commit = lines((await ask(['rev-parse', '--verify', 'HEAD'])).out)[0]!
      const kept = lines((await ask(['for-each-ref', `--contains=${commit}`, '--count=1', '--format=%(refname)', 'refs/heads', 'refs/remotes'])).out)
      if (kept.length === 0) bad('git-detached', { commit })
    }
    // Where the repository believes the worktree is: that is the record to take off, by that name.
    const recorded = dirname(resolve(gitDir, (await fs.readFile(long(childOf(resolve(gitDir), 'gitdir')), 'utf8')).trim()))
    return { problems, record: { path: recorded, record: resolve(gitDir), repository: resolve(commonDir) } }
  }
  const unpushed = lines((await ask(['log', '--no-patch', '--source', '--format=%S', '--exclude=refs/stash', '--all', '--not', '--remotes'])).out)
  if (unpushed.length > 0) bad('git-unpushed', { count: unpushed.length, sample: [...new Set(unpushed)].slice(0, SAMPLE) })
  if (lines((await ask(['for-each-ref', '--format=%(refname)', 'refs/stash'])).out).length > 0) {
    bad('git-stash', { count: Math.max(1, lines((await ask(['rev-list', '--walk-reflogs', 'refs/stash'])).out).length) })
  }
  // Worktrees elsewhere live off this repository: without it they lose their history.
  const listed = lines((await ask(['worktree', 'list', '--porcelain'])).out).filter((l) => l.startsWith('worktree ')).slice(1).map((l) => resolve(l.slice(9)))
  const away: string[] = []
  for (const path of listed) {
    if (within(keyOf(path), keyOf(o.root))) continue
    if (await fs.lstat(long(path)).then(() => true, (e: unknown) => errnoOf(e) !== 'ENOENT')) away.push(path)
  }
  if (away.length > 0) bad('git-worktrees', { count: away.length, sample: away.slice(0, SAMPLE) })
  return { problems }
}

/** The nearest folder above `path` with a `.git`. */
async function repoAbove(fs: CleanFs, path: string): Promise<string | undefined> {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    try { await fs.lstat(long(childOf(dir, '.git'))); return dir } catch (e) { if (errnoOf(e) !== 'ENOENT') throw e }
    if (dirname(dir) === dir) return undefined
  }
}

/** Everything git has to say about removing `o.root`: a refusal with every repository that holds work, or the records to take off after. */
export async function judgeGit(run: GitRunner, fs: CleanFs, repos: Scan['repos'], o: JudgeOptions): Promise<{ refusal?: Refusal<GitCode>; records: WorktreeRecord[] }> {
  const problems: Problem[] = []
  const records: WorktreeRecord[] = []
  const guarded = async (path: string, act: () => Promise<void>): Promise<void> => {
    try { await act() } catch (e) { problems.push({ path, problem: 'git-unreadable', why: e instanceof Unreadable ? e.message : errnoOf(e) }) }
  }
  for (const repo of repos) {
    await guarded(repo.path, async () => {
      const r = await judgeRepo(run, fs, repo, o, repos)
      problems.push(...r.problems)
      if (r.record) records.push(r.record)
    })
  }
  // Inside somebody's repository only what git ignores may go: a versioned file, even clean, is part of the project.
  await guarded(o.root, async () => {
    const top = await repoAbove(fs, o.root)
    if (top === undefined) return
    const ask = asker(run, top)
    const said = lines((await ask(['rev-parse', '--path-format=absolute', '--show-toplevel'])).out)[0]
    if (!said || keyOf(await fs.realpath(long(resolve(said)))) !== keyOf(await fs.realpath(long(top)))) throw new Unreadable('show-toplevel')
    if (lines((await ask(['rev-parse', '--verify', 'HEAD'])).out).length === 0) throw new Unreadable('HEAD') // no commit yet: nothing to judge by
    const only = under(relative(top, o.root).replace(/\\/g, '/'))
    const tracked = (await ask(['ls-files', '-z', ...only])).out.split('\0').filter((l) => l !== '')
    if (tracked.length > 0) problems.push({ path: top, problem: 'git-tracked-inside', count: tracked.length, sample: tracked.slice(0, SAMPLE) })
    if (repos.some((r) => keyOf(r.path) === keyOf(o.root))) return // a repository itself: its changes were judged by its own git
    const changed = await changes(ask, top, o, repos, only)
    if (changed.length > 0) problems.push({ path: top, problem: 'git-changes-inside', count: changed.length, sample: changed.slice(0, SAMPLE) })
  })
  if (problems.length === 0) return { records }
  return { refusal: { code: problems[0]!.problem, facts: { path: o.root, repos: problems.slice(0, 20), count: problems.length } }, records: [] }
}

/**
 * Takes off the record of one removed worktree, and only that one (`prune` would take other people's). git removes the folder too
 * when it is there, so nothing is asked of it unless the folder is gone.
 */
export async function takeRecordOff(run: GitRunner, fs: CleanFs, r: WorktreeRecord): Promise<RecordOff> {
  const there = (path: string): Promise<boolean> => fs.lstat(long(path)).then(() => true, (e: unknown) => { if (errnoOf(e) === 'ENOENT') return false; throw e })
  const left = (why: string): RecordOff => ({ path: r.path, off: false, why })
  try {
    if (!isAbsolute(r.path) || !isAbsolute(r.record) || !isAbsolute(r.repository)) return left('bad-record')
    if (!(await there(r.record))) return { path: r.path, off: true }
    if (await there(r.path)) return left('path-in-use')
    const said = await run(r.repository, [...COMMON, `--git-dir=${r.repository}`, 'worktree', 'remove', '--', r.path])
    return (await there(r.record)) ? left(`git ${String(said.code)}`) : { path: r.path, off: true }
  } catch (e) { return left(errnoOf(e)) }
}
