// Which folders Ctrl+P lists besides the active one, proven on real folders and real git repositories in the temp dir.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { searchRoots } from '../../app/main/project-roots.ts'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'tether-roots-')))
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t']
const git = (cwd: string, ...a: string[]): void => { execFileSync('git', [...ID, '-c', 'protocol.file.allow=always', ...a], { cwd, stdio: 'pipe', windowsHide: true }) }
const dir = (...p: string[]): string => { const d = join(base, ...p); mkdirSync(d, { recursive: true }); return d }
const names = async (list: string[], active: string, home = join(base, 'nohome')): Promise<string[]> =>
  (await searchRoots(list.map((path) => ({ path, name: path })), active, { home })).map((r) => r.path)

for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE|GIT_)/.test(k)) delete process.env[k]

// main/ is a repo ignoring .tmp/, with a submodule workspace/tether that has two linked worktrees inside .tmp/wt/
const main = join(base, 'main')
const sub = join(main, 'workspace', 'tether')
const wt1 = join(main, '.tmp', 'wt', 'one')
const wt2 = join(main, '.tmp', 'wt', 'two')
const plain = join(main, '.tmp', 'plain')
const souless = join(main, '.tmp', 'souless')
// a second repo with its own linked worktrees outside any other root
const solo = join(base, 'solo')
const soloA = join(base, 'solo-a')
const soloB = join(base, 'solo-b')

before(() => {
  const origin = dir('origin')
  git(origin, 'init', '-q')
  writeFileSync(join(origin, 'a.txt'), 'a')
  git(origin, 'add', 'a.txt'); git(origin, 'commit', '-q', '-m', 'init')
  dir('main'); git(main, 'init', '-q')
  writeFileSync(join(main, '.gitignore'), '.tmp/\n')
  git(main, 'add', '.gitignore'); git(main, 'commit', '-q', '-m', 'init')
  git(main, 'submodule', 'add', '-q', origin, 'workspace/tether'); git(main, 'commit', '-q', '-m', 'sub')
  dir('main', '.tmp', 'wt')
  git(sub, 'worktree', 'add', '-q', '-b', 'w1', wt1)
  git(sub, 'worktree', 'add', '-q', '-b', 'w2', wt2)
  dir('main', '.tmp', 'plain')
  dir('main', '.tmp', 'souless'); git(souless, 'init', '-q')
  dir('solo'); git(solo, 'init', '-q'); writeFileSync(join(solo, 'a'), 'a'); git(solo, 'add', 'a'); git(solo, 'commit', '-q', '-m', 'i')
  git(solo, 'worktree', 'add', '-q', '-b', 'sa', soloA)
  git(solo, 'worktree', 'add', '-q', '-b', 'sb', soloB)
})
after(() => { rmSync(base, { recursive: true, force: true }) })

test('rule 1: missing folders, duplicates (case, slash) and the active root are dropped; the order is kept', async () => {
  const a = dir('a'); const b = dir('b'); const c = dir('c')
  const file = join(base, 'file.txt'); writeFileSync(file, 'x')
  const out = await names([c, join(base, 'gone'), file, a, a + '/', a.toUpperCase(), b, join(base, 'active')], dir('active'))
  const expected = process.platform === 'linux' ? [c, a, a.toUpperCase(), b] : [c, a, b]
  assert.deepEqual(out.filter((p) => !p.endsWith('/')), expected.filter(() => true))
})

test('rule 1: the active root never comes back, whatever its spelling', async () => {
  const act = dir('act2')
  assert.deepEqual(await names([act, act + '/'], act), [])
})

test('rule 2: a drive root, the home folder and its ancestors are dropped', async () => {
  const home = dir('homeish', 'user')
  const other = dir('homeish', 'other')
  const out = await names([parse(base).root, join(base, 'homeish'), home, other], dir('act3'), home)
  assert.deepEqual(out, [other])
})

test('rule 3: a plain folder inside another root or the active root is covered by it', async () => {
  const outer = dir('outer'); const inner = dir('outer', 'inner'); const deep = dir('outer', 'inner', 'deep')
  assert.deepEqual(await names([inner, outer, deep], dir('act4')), [outer])
  assert.deepEqual(await names([inner], outer), [])
})

test('rule 3: a submodule inside the outer repo is covered (not ignored)', async () => {
  assert.deepEqual(await names([sub], main), [])
})

test('rule 3: an ignored folder without its own .git is dropped; with its own repo it is kept', async () => {
  assert.deepEqual(await names([plain, souless, join(main, '.tmp')], main), [souless])
})

test('rule 3: an ignored folder is dropped when the outer root is only a remaining root, not the active one', async () => {
  assert.deepEqual(await names([main, plain, souless], dir('act5')), [main, souless])
})

test('rule 3: without git history of the outer root being a repo, nothing is ignored', async () => {
  const outer = dir('norepo'); const inner = dir('norepo', 'repo'); mkdirSync(join(inner, '.git'))
  assert.deepEqual(await names([inner], outer), [])
})

test('rule 4: worktrees of a submodule inside the ignored .tmp/wt are dropped when the main checkout is listed', async () => {
  assert.deepEqual(await names([wt1, wt2], main), [])
  assert.deepEqual(await names([wt1, wt2, main], dir('act6')), [main])
})

test('rule 4: ... or when the main checkout is inside a listed root', async () => {
  assert.deepEqual(await names([wt1, wt2, join(main, 'workspace')], dir('act7')), [join(main, 'workspace')])
})

test('rule 4: ... or when the active root is the same repository', async () => {
  assert.deepEqual(await names([wt1, wt2], sub), [])
  assert.deepEqual(await names([wt2], wt1), [])
})

test('rule 4: otherwise only the first worktree of the repository stays', async () => {
  assert.deepEqual(await names([wt2, wt1], dir('act8')), [wt2])
  assert.deepEqual(await names([soloB, soloA], dir('act9')), [soloB])
})

test('rule 4: worktrees of a plain repo are dropped when its main checkout is listed', async () => {
  assert.deepEqual(await names([soloA, solo, soloB], dir('act10')), [solo])
})

test('rule 4: a submodule checkout is not a linked worktree', async () => {
  const other = dir('act11')
  assert.deepEqual(await names([sub], other), [sub])
})

test('a broken .git file makes the folder an ordinary one, never a failure', async () => {
  const bad = dir('bad'); writeFileSync(join(bad, '.git'), 'gitdir: /nowhere/worktrees/x')
  const unreadable = dir('bad2'); mkdirSync(join(unreadable, '.git'))
  assert.deepEqual(await names([bad, unreadable], dir('act12')), [bad, unreadable])
})
