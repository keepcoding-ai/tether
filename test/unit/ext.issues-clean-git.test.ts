// What git would lose with a folder (extensions/issues/clean/git.ts), asked of real repositories made in a mkdtemp of this run:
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

test('a main repository: changed, untracked, unpushed, stashed; clean and pushed it goes', async () => {
  const r = await repo()
  await fs.writeFile(join(r, 'a.txt'), 'b')
  await fs.writeFile(join(r, 'new.txt'), 'n')
  const [p] = await refused(r, 'git-changes')
  assert.deepEqual([p!.path, p!.count, p!.sample], [r, 2, [' M a.txt', '?? new.txt']])
  await fs.unlink(join(r, 'new.txt'))
  git(r, 'stash', '-q')
  assert.equal((await refused(r, 'git-stash'))[0]!.count, 1)
  git(r, 'stash', 'drop', '-q')
  git(r, 'checkout', '-q', '-b', 'side')
  git(r, 'commit', '-q', '--allow-empty', '-m', 'one')
  git(r, 'commit', '-q', '--allow-empty', '-m', 'two')
  git(r, 'checkout', '-q', 'main')
  const [u] = await refused(r, 'git-unpushed')
  assert.deepEqual([u!.count, u!.sample], [2, ['refs/heads/side']])
  await track(r, 'side')
  await fs.mkdir(join(r, 'ignored'))
  await fs.writeFile(join(r, 'ignored', 'x'), 'x')
  assert.equal((await remove(r)).result, 'removed')
  assert.equal(await exists(r), false)
})

test('a repository with no remote, deep in the target; one without commits is nothing', async () => {
  const d = join(box, 'holder')
  await fs.mkdir(join(d, 'x', 'y'), { recursive: true })
  const r = await repo(false)
  await fs.rename(r, join(d, 'x', 'y', 'inner'))
  assert.equal((await refused(d, 'git-unpushed'))[0]!.path, join(d, 'x', 'y', 'inner'))
  const empty = join(box, 'empty')
  await fs.mkdir(empty)
  git(empty, 'init', '-q')
  assert.equal((await remove(empty)).result, 'removed')
  const bare = join(box, 'bare.git')
  git(box, 'clone', '-q', '--bare', join(d, 'x', 'y', 'inner'), bare)
  await refused(bare, 'git-unpushed')
})

test('inside a repository: what git ignores goes, what it sees as somebody\'s work stays; .git itself is never a target', async () => {
  const r = await repo()
  await fs.mkdir(join(r, 'ignored', 'x'), { recursive: true })
  await fs.writeFile(join(r, 'ignored', 'x', 'f'), 'f')
  assert.equal((await remove(join(r, 'ignored', 'x'))).result, 'removed')
  await fs.mkdir(join(r, 'new'))
  await fs.writeFile(join(r, 'new', 'f'), 'f')
  const [p] = await refused(join(r, 'new'), 'git-changes-inside')
  assert.deepEqual([p!.path, p!.sample], [r, ['?? new/f']])
  const file = await remove(join(r, 'new', 'f'), {}, 'file')
  assert.equal(file.result === 'refused' && file.code, 'git-changes-inside')
  for (const at of ['.git', '.git/refs']) { const out = await remove(join(r, at)); assert.equal(out.result === 'refused' && out.code, 'git-internals') }
})

test('asking changes nothing in the repository', async () => {
  const r = await repo()
  await fs.writeFile(join(r, 'a.txt'), 'a') // same bytes, another date: a plain `status` would rewrite the index
  await fs.writeFile(join(r, 'new'), 'n')
  const index = async (): Promise<string> => `${(await fs.stat(join(r, '.git', 'index'))).mtimeMs} ${await fs.readFile(join(r, '.git', 'index'), 'hex')}`
  const was = await index()
  await refused(r, 'git-changes')
  assert.equal(await index(), was)
})
