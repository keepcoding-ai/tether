// When git does not answer, or a removal was left halfway (extensions/issues/clean/git.ts), with real repositories made in a mkdtemp of this run:
// work nobody else has refuses the removal, and a clean linked worktree goes with its own record and no other's.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fs, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { runGit } from '../../extensions/issues/clean/git.ts'
import { MARKER, removeAll, REMOVING, type CleanOptions, type Result } from '../../extensions/issues/clean/remove.ts'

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

test('git that does not answer is never clean', async () => {
  const r = await repo()
  const w = worktree(r, 'w')
  for (const git of [async () => ({ code: 128, out: '' }), async () => ({ code: null, out: '' }), async () => ({ code: 0, out: '' }), async () => { throw new Error('no git') }]) {
    const out = await remove(w, { git })
    assert.equal(out.result === 'refused' && out.code, 'git-unreadable')
  }
  // A broken .git inside a good repository: git would answer for the one around it.
  await fs.mkdir(join(r, 'ignored', 'odd', '.git'), { recursive: true })
  await refused(join(r, 'ignored', 'odd'), 'git-unreadable')
  // A worktree whose repository is gone.
  await fs.rename(r, `${r}-moved`)
  await refused(w, 'git-unreadable')
})

test('a worktree half removed is finished, with its record; work written in it afterwards is not', async () => {
  const r = await repo(false)
  const w = worktree(r, 'half')
  const bad = join(w + REMOVING, 'a.txt')
  const stuck = { unlink: (p: string) => (p.endsWith(bad) ? Promise.reject(Object.assign(new Error('x'), { code: 'EIO' })) : fs.unlink(p)) }
  const first = await remove(w, { fs: stuck })
  assert.ok(first.result === 'failed' && first.at === w, JSON.stringify(first))
  assert.deepEqual((await fs.readdir(w)).sort(), ['.git', MARKER, 'a.txt'].sort(), '.git waits for the rest')
  assert.equal((await records(r)).length, 1)
  await fs.writeFile(join(w, 'later.txt'), 'l')
  await refused(w, 'git-changes')
  await fs.unlink(join(w, 'later.txt'))
  // Cut short under the removing name, its .git already gone.
  await fs.rename(w, w + REMOVING)
  await fs.unlink(join(w + REMOVING, '.git'))
  const last = await remove(w)
  assert.ok(last.result === 'removed' && last.resumed, JSON.stringify(last))
  assert.deepEqual(last.records.map((x) => x.off), [true])
  assert.deepEqual(await records(r), [])
})

test('a record git refuses to take off is told, and the folder is gone all the same', async () => {
  const r = await repo(false)
  const w = worktree(r, 'left')
  const out = await remove(w, { git: (cwd, args) => (args.includes('remove') ? Promise.resolve({ code: 1, out: '' }) : runGit(cwd, args)) })
  assert.ok(out.result === 'removed')
  assert.deepEqual(out.records.map((x) => [x.off, x.why]), [[false, 'git 1']])
  assert.equal(await exists(w), false)
})
