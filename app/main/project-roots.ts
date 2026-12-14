// Which project folders Ctrl+P lists besides the active one: no file listed twice, no pile of linked worktrees.
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, parse, resolve } from 'node:path'
import { isInside } from './file-index.ts'
import type { ProjectRef } from '../shared/quick-open.ts'

const GIT_TIMEOUT_MS = 5000
const CASE_SENSITIVE = process.platform === 'linux'

/** Comparison key: absolute, no trailing separator, folded to lower case except on linux. */
const keyOf = (p: string): string => (CASE_SENSITIVE ? resolve(p) : resolve(p).toLowerCase())

const isDir = (p: string): Promise<boolean> => stat(p).then((s) => s.isDirectory(), () => false)
const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false)

/** True when `path` is `root` itself or under it. */
const within = (root: string, path: string): boolean => keyOf(root) === keyOf(path) || isInside(root, path)

/** Nearest folder from `from` upwards (itself included when `self`) that has a `.git` entry, never leaving `limit`. */
async function repoTop(from: string, self: boolean, limit?: string): Promise<string | undefined> {
  let cur = resolve(from)
  if (!self) {
    const up = dirname(cur)
    if (up === cur) return undefined
    cur = up
  }
  for (;;) {
    if (limit !== undefined && !within(limit, cur)) return undefined
    if (await exists(resolve(cur, '.git'))) return cur
    const up = dirname(cur)
    if (up === cur) return undefined
    cur = up
  }
}

/** `git check-ignore -q`: true only on exit 0. Git missing, a refused path or a timeout all mean "not ignored". */
function gitIgnores(top: string, target: string): Promise<boolean> {
  return new Promise((done) => {
    try {
      execFile('git', ['-C', top, 'check-ignore', '-q', '--', target], { windowsHide: true, timeout: GIT_TIMEOUT_MS }, (err) => done(err === null))
    } catch { done(false) }
  })
}

/**
 * Is `target` left out of the listing of `outer` by a .gitignore? One call from `outer` is not enough (git refuses paths inside
 * a submodule), so each repository top between them is asked about the current target, then becomes the target.
 */
async function ignoredWithin(outer: string, target: string): Promise<boolean> {
  let cur = target
  for (;;) {
    const top = await repoTop(cur, false, outer)
    if (top === undefined) return false
    if (await gitIgnores(top, cur)) return true
    cur = top
  }
}

export interface RepoInfo { linked: boolean; common?: string; main?: string }

/** The `.git` entry of the repository enclosing `folder`: where its git dir is and, for a linked worktree, where its main checkout is. */
export async function repoInfo(folder: string): Promise<RepoInfo | undefined> {
  try {
    const top = await repoTop(folder, true)
    if (top === undefined) return undefined
    const dotGit = resolve(top, '.git')
    if ((await stat(dotGit)).isDirectory()) return { linked: false, common: dotGit, main: top }
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(dotGit, 'utf8'))
    if (m === null) return undefined
    const gitdir = resolve(top, m[1]!)
    // A submodule's gitdir ends in /modules/<name>; only a linked worktree has /worktrees/<name> after it.
    if (!`${gitdir.replaceAll('\\', '/')}/`.includes('/worktrees/')) return { linked: false, common: gitdir }
    const common = resolve(gitdir, (await readFile(resolve(gitdir, 'commondir'), 'utf8').catch(() => '../..')).trim())
    const cfg = /^\s*worktree\s*=\s*(.+?)\s*$/m.exec(await readFile(resolve(common, 'config'), 'utf8').catch(() => ''))
    const main = cfg !== null ? resolve(common, cfg[1]!) : basename(common) === '.git' ? dirname(common) : undefined
    return { linked: true, common, ...(main !== undefined ? { main } : {}) }
  } catch {
    return undefined
  }
}

/** The other roots to list for `active`, in the given order: existing, distinct, not swallowing, not nested, one worktree per repository. */
export async function searchRoots(projects: readonly ProjectRef[], active: string, opts: { home?: string } = {}): Promise<ProjectRef[]> {
  const home = resolve(opts.home ?? homedir())
  const activeKey = keyOf(active)

  // 1. existing directories, once each, never the active one
  const seen = new Set<string>([activeKey])
  const distinct: ProjectRef[] = []
  for (const p of projects) {
    const k = keyOf(p.path)
    if (seen.has(k)) continue
    seen.add(k)
    if (await isDir(p.path)) distinct.push(p)
  }

  // 2. a file-system root, the home folder and its ancestors would swallow everything
  const bounded = distinct.filter((p) => {
    const abs = resolve(p.path)
    return parse(abs).root !== abs && !within(abs, home)
  })

  // 3. nested in a listed root (or the active one): covered by it, unless a .gitignore hides it there and it is a repo of its own.
  // Shallow folders are decided first, in parallel per depth, because only a folder that stays can cover another.
  const depth = (p: string): number => resolve(p).split(/[\\/]+/).length
  const levels = [...new Set(bounded.map((p) => depth(p.path)))].sort((x, y) => x - y)
  const stays = new Set<ProjectRef>()
  for (const level of levels) {
    const row = bounded.filter((p) => depth(p.path) === level)
    const verdicts = await Promise.all(row.map(async (p) => {
      const covering = [active, ...[...stays].map((s) => s.path)].filter((o) => isInside(o, p.path))
      if (covering.length === 0) return true
      if (!(await exists(resolve(p.path, '.git')))) return false
      for (const o of covering) if (!(await ignoredWithin(o, p.path))) return false
      return true
    }))
    row.forEach((p, i) => { if (verdicts[i]) stays.add(p) })
  }
  const unnested = bounded.filter((p) => stays.has(p))

  // 4. linked worktrees: dropped when their main checkout is listed or the active root is the same repository; else one per repository
  const activeInfo = await repoInfo(active)
  const infos = await Promise.all(unnested.map((p) => repoInfo(p.path)))
  const listed = [active, ...unnested.map((p) => p.path)]
  const kept = new Set<string>()
  const out: ProjectRef[] = []
  unnested.forEach((p, i) => {
    const info = infos[i]
    if (info?.linked === true && info.common !== undefined) {
      const common = keyOf(info.common)
      if (info.main !== undefined && listed.some((r) => within(r, info.main!))) return
      if (activeInfo?.common !== undefined && keyOf(activeInfo.common) === common) return
      if (kept.has(common)) return
      kept.add(common)
    }
    out.push(p)
  })
  return out
}
