// What git says about a branch of a repository, read when asked and never kept in the effort. The questions of a person looking
// at an effort: how far ahead of the delivery branch, already merged there, sent to the remote, where the branch is open on this
// machine and whether that worktree has uncommitted changes. Git runs through a `GitRunner` (in tetherd: the executor's `gitRun`
// operation, never a process of the loop). The cost is bounded here: one read at a time per repository, at most `maxGit` git
// processes at once in the whole daemon, an answer kept `ttlMs` (a read inside it runs no git) in a table of at most `maxEntries`.
// No timer: nothing happens until somebody asks. Nothing here changes a repository.
import { normalize } from 'node:path'
import type { PlaceRef } from '../../../src/core/sync/places-core.ts'

export type GitRunner = (cwd: string, args: string[]) => Promise<{ code: number | null; out: string }>

/** The commits listed per branch. */
export const SUBJECTS_MAX = 20
/** Above this many commits ahead, "merged by patches" (git cherry) is not asked. */
export const CHERRY_MAX = 200
export const TTL_MS = 30_000
export const ENTRIES_MAX = 300
export const GIT_MAX = 4

/** What git says now; the repository and the branch are the caller's (it knows what it asked). */
export interface GitFacts {
  /** This machine's folder of the repository (only in the answer, never stored). */
  path?: string
  /** The folder is not a git repository on this machine (or is not there). */
  missing?: true
  /** The delivery branch the branch is measured against: the effort's, else the repository's default. */
  deliveryBranch?: string
  /** No delivery branch could be found (nor develop, main, master). */
  deliveryGone?: true
  /** Neither the branch nor `origin/<branch>` exists. */
  branchGone?: true
  /** Commits of the branch not in the delivery branch. */
  ahead?: number
  /** Their subjects, newest first, at most SUBJECTS_MAX. */
  subjects?: string[]
  /** Already in the delivery branch: `history` (it is an ancestor) or `patches` (cherry-picked: same changes, other hashes). */
  merged?: boolean
  mergedBy?: 'history' | 'patches'
  /** `origin/<branch>` exists. */
  pushed?: boolean
  /** Commits here not in `origin/<branch>`, and commits there not here (when both exist). */
  toPush?: number
  toPull?: number
  /** Where the branch is open on this machine (a worktree, the main one included), and whether it has uncommitted changes. */
  worktree?: { path: string; dirty: boolean; changes: number }
}

export interface CodeReader {
  read(path: string, branch: string, delivery: string | undefined, fresh?: boolean): Promise<GitFacts>
  /** How many answers are kept (a test and a gauge). */
  size(): number
}

export interface ReaderOptions {
  run: GitRunner
  maxGit?: number
  ttlMs?: number
  maxEntries?: number
  now?: () => number
}

const DEFAULTS = ['develop', 'main', 'master'] as const

const lines = (out: string): string[] => out.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l !== '')

/** Pure: the worktrees of `git worktree list --porcelain` by the branch they have open (full ref name). */
export function worktreesByBranch(out: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const block of out.split(/\r?\n\r?\n/)) {
    let path: string | undefined
    let branch: string | undefined
    let skip = false
    for (const l of lines(block)) {
      if (l.startsWith('worktree ')) path = l.slice('worktree '.length)
      else if (l.startsWith('branch ')) branch = l.slice('branch '.length)
      else if (l === 'bare' || l === 'prunable' || l.startsWith('prunable ')) skip = true
    }
    if (path !== undefined && branch !== undefined && !skip && !map.has(branch)) map.set(branch, path)
  }
  return map
}

export function createCodeReader(o: ReaderOptions): CodeReader {
  const maxGit = Math.max(1, o.maxGit ?? GIT_MAX)
  const ttl = o.ttlMs ?? TTL_MS
  const maxEntries = Math.max(1, o.maxEntries ?? ENTRIES_MAX)
  const now = o.now ?? ((): number => Date.now())

  // At most `maxGit` git processes at once in the whole daemon.
  let active = 0
  const waiting: Array<() => void> = []
  const git: GitRunner = async (cwd, args) => {
    if (active >= maxGit) await new Promise<void>((r) => waiting.push(r))
    active++
    try { return await o.run(cwd, args) } finally { active--; waiting.shift()?.() }
  }

  // One read at a time per repository; the key leaves the map when its chain drains.
  const chains = new Map<string, Promise<unknown>>()
  function turn<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(path) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => undefined)
    chains.set(path, tail)
    void tail.then(() => { if (chains.get(path) === tail) chains.delete(path) })
    return run
  }

  const cache = new Map<string, { at: number; facts: Promise<GitFacts> }>()
  function remember(key: string, facts: Promise<GitFacts>): void {
    cache.delete(key)
    cache.set(key, { at: now(), facts })
    if (cache.size <= maxEntries) return
    for (const [k, v] of cache) { if (now() - v.at >= ttl) cache.delete(k) } // the stale first,
    for (const k of cache.keys()) { if (cache.size <= maxEntries) break; cache.delete(k) } // then the oldest
  }

  async function facts(path: string, branch: string, delivery: string | undefined): Promise<GitFacts> {
    const out: GitFacts = { path }
    const rb = `refs/heads/${branch}`
    const ob = `refs/remotes/origin/${branch}`
    const patterns = [rb, ob, 'refs/remotes/origin/HEAD']
    for (const d of [...new Set([...(delivery ? [delivery] : []), ...DEFAULTS])]) patterns.push(`refs/heads/${d}`, `refs/remotes/origin/${d}`)
    const refsOf = async (pats: string[]): Promise<{ names: Set<string>; originHead?: string } | undefined> => {
      const r = await git(path, ['for-each-ref', '--format=%(refname)\t%(symref)', ...pats])
      if (r.code !== 0) return undefined
      const names = new Set<string>()
      let originHead: string | undefined
      for (const l of lines(r.out)) {
        const [name, sym] = l.split('\t')
        names.add(name!)
        if (name === 'refs/remotes/origin/HEAD' && sym?.startsWith('refs/remotes/origin/')) originHead = sym.slice('refs/remotes/origin/'.length)
      }
      return { names, ...(originHead ? { originHead } : {}) }
    }
    const first = await refsOf(patterns)
    if (!first) return { missing: true }
    const names = first.names

    // The delivery branch: the effort's, else origin's HEAD, else develop, main, master (whichever exists).
    const has = (d: string): boolean => names.has(`refs/heads/${d}`) || names.has(`refs/remotes/origin/${d}`)
    let dname = delivery ?? first.originHead
    if (dname !== undefined && !has(dname) && delivery === undefined) { // origin's HEAD names a branch outside the usual ones
      const more = await refsOf([`refs/heads/${dname}`, `refs/remotes/origin/${dname}`])
      for (const n of more?.names ?? []) names.add(n)
    }
    if (dname === undefined || (delivery === undefined && !has(dname))) dname = DEFAULTS.find(has)
    if (dname !== undefined) out.deliveryBranch = dname
    const dref = dname === undefined ? undefined : names.has(`refs/heads/${dname}`) ? `refs/heads/${dname}` : names.has(`refs/remotes/origin/${dname}`) ? `refs/remotes/origin/${dname}` : undefined
    if (dref === undefined) out.deliveryGone = true

    const local = names.has(rb)
    const remote = names.has(ob)
    if (!local && !remote) { out.branchGone = true; return out }
    const tip = local ? rb : ob

    if (dref !== undefined) {
      const count = await git(path, ['rev-list', '--count', `${dref}..${tip}`])
      const ahead = count.code === 0 ? Number.parseInt(count.out.trim(), 10) : NaN
      if (Number.isFinite(ahead)) {
        out.ahead = ahead
        if (ahead === 0) { out.merged = true; out.mergedBy = 'history'; out.subjects = [] } else {
          const log = await git(path, ['log', '--format=%s', '-n', String(SUBJECTS_MAX), `${dref}..${tip}`])
          out.subjects = log.code === 0 ? lines(log.out) : []
          out.merged = false
          if (ahead <= CHERRY_MAX) {
            const cherry = await git(path, ['cherry', dref, tip])
            const marks = cherry.code === 0 ? lines(cherry.out) : []
            if (marks.length > 0 && marks.every((l) => l.startsWith('-'))) { out.merged = true; out.mergedBy = 'patches' }
          }
        }
      }
    }

    out.pushed = remote
    if (remote && local) {
      const lr = await git(path, ['rev-list', '--left-right', '--count', `${ob}...${rb}`])
      const m = /^(\d+)\s+(\d+)/.exec(lr.out.trim())
      if (lr.code === 0 && m) { out.toPull = Number(m[1]); out.toPush = Number(m[2]) }
    } else if (remote) { out.toPush = 0; out.toPull = 0 }

    if (local) {
      const wl = await git(path, ['worktree', 'list', '--porcelain'])
      const listed = wl.code === 0 ? worktreesByBranch(wl.out).get(rb) : undefined
      const wt = listed === undefined ? undefined : normalize(listed) // git prints `C:/x/y` on Windows
      if (wt !== undefined) {
        const st = await git(wt, ['status', '--porcelain=v1', '--untracked-files=normal'])
        if (st.code === 0) { const changes = lines(st.out).length; out.worktree = { path: wt, dirty: changes > 0, changes } }
      }
    }
    return out
  }

  return {
    read(path, branch, delivery, fresh = false) {
      const key = `${path}\0${branch}\0${delivery ?? ''}`
      const hit = cache.get(key)
      if (hit && !fresh && now() - hit.at < ttl) return hit.facts
      const pending = turn(path, () => facts(path, branch, delivery)).catch((): GitFacts => ({ path, missing: true }))
      remember(key, pending)
      return pending
    },
    size: () => cache.size,
  }
}

/** The answer for one repository of an effort: what the effort keeps, with what git said. */
export type CodeState = GitFacts & { repo: PlaceRef; branch: string; delivery?: string; pr?: string }
