// Linked worktrees in the removal of a folder (extensions/issues/clean/git.ts), with real repositories made in a mkdtemp of this run:
// work nobody else has refuses the removal, and a clean linked worktree goes with its own record and no other's.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fs, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { removeAll, type CleanOptions, type Result } from '../../extensions/issues/clean/remove.ts'

const box = await fs.mkdtemp(join(realpathSync.native(tmpdir()), 'tether-clean-git-'))
after(() => fs.rm(box, { recursive: true, force: true, maxRetries: 5 }))

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const exists = (p: string): Promise<boolean> => fs.lstat(p).then(() => true, () => false)
let n = 0
const template = join(box, 'template')
await fs.mkdir(template)
git(template, 'init', '-q', '-b', 'main')
await fs.writeFile(join(template, 'a.txt'), 'a')
await fs.writeFile(join(template, '.gitignore'), 'ignored/\n')
git(template, 'add', '.')
git(template, 'commit', '-q', '-m', 'a')
/** A repository with one commit, copied from the template; a remote-tracking branch has it, unless told otherwise. */
async function repo(pushed = true): Promise<string> {
  const d = join(box, `r${n++}`)
  await fs.cp(template, d, { recursive: true })
  if (pushed) await track(d, 'main')
  return d
}
/** What a push leaves here: the remote-tracking branch. */
async function track(d: string, branch: string): Promise<void> {
  await fs.mkdir(join(d, '.git', 'refs', 'remotes', 'origin'), { recursive: true })
  await fs.copyFile(join(d, '.git', 'refs', 'heads', branch), join(d, '.git', 'refs', 'remotes', 'origin', branch))
}
const worktree = (r: string, name: string, ...how: string[]): string => { const w = join(box, `${name}${n++}`); git(r, 'worktree', 'add', '-q', ...(how.length ? how : ['-b', name]), w); return w }
const remove = async (path: string, more: Partial<CleanOptions> = {}, kind: 'folder' | 'file' = 'folder'): Promise<Result> =>
  (await removeAll([{ id: 'x', path, kind }], { protected: [], home: join(box, 'home'), tetherHome: join(box, 'tether'), holders: async () => ({ holders: [], blind: 0 }), ...more }))[0]!
/** Refused with these problems, and still there. */
async function refused(path: string, ...problems: string[]): Promise<Record<string, any>[]> {
  const r = await remove(path)
  assert.ok(r.result === 'refused', JSON.stringify(r))
  const repos = r.facts.repos as Record<string, any>[]
  assert.deepEqual(repos.map((p) => p.problem), problems, JSON.stringify(repos))
  assert.equal(r.code, problems[0])
  assert.ok(await exists(path))
  return repos
}
const records = (r: string): Promise<string[]> => fs.readdir(join(r, '.git', 'worktrees')).catch(() => [])

test('a clean linked worktree goes with its record, and no other record does', async () => {
  const r = await repo(false)
  const mine = worktree(r, 'mine')
  const theirs = worktree(r, 'theirs')
  const lost = worktree(r, 'lost')
  await fs.rename(lost, `${lost}-moved`) // prunable: `worktree prune` would take it
  const before = await records(r)
  assert.equal(before.length, 3)
  git(mine, 'commit', '-q', '--allow-empty', '-m', 'in the branch, which stays')
  const out = await remove(mine)
  assert.ok(out.result === 'removed', JSON.stringify(out))
  assert.deepEqual(out.records.map((x) => x.off), [true])
  assert.equal(await exists(mine), false)
  assert.equal((await records(r)).length, 2)
  assert.ok(git(r, 'branch', '--list', 'mine').includes('mine'), 'the branch stays')
  assert.equal(git(theirs, 'status', '--porcelain'), '')
})

test('a linked worktree: dirty, locked, detached on a commit of no branch; and one that holds another folder up', async () => {
  const r = await repo(false)
  const d = join(box, 'group')
  await fs.mkdir(d)
  const w = join(d, 'w')
  git(r, 'worktree', 'add', '-q', '--detach', w)
  git(r, 'worktree', 'lock', w)
  await fs.writeFile(join(w, 'n.txt'), 'n')
  await refused(d, 'git-changes', 'git-locked')
  git(r, 'worktree', 'unlock', w)
  git(w, 'add', '.')
  git(w, 'commit', '-q', '-m', 'n')
  const [p] = await refused(d, 'git-detached')
  assert.equal(p!.commit, git(w, 'rev-parse', 'HEAD'))
  git(r, 'branch', 'keeps', p!.commit as string)
  assert.equal((await remove(d)).result, 'removed')
  assert.deepEqual(await records(r), [])
})

test('a repository whose worktrees live elsewhere stays; with them inside the target it goes', async () => {
  const r = await repo()
  const w = worktree(r, 'away')
  const [p] = await refused(r, 'git-worktrees')
  assert.equal(p!.count, 1)
  git(r, 'worktree', 'remove', w)
  git(r, 'branch', '-q', '-D', 'away')
  git(r, 'worktree', 'add', '-q', '--detach', join(r, 'ignored', 'w'))
  assert.equal((await remove(r)).result, 'removed')
})
