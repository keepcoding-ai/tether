import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { SyncError } from '../../src/core/sync/provider.ts'
import { createGitProvider, gitEnv, isolationArgs, maskUrl, subcommandOf } from '../../src/core/sync/providers/git.ts'

let root: string
let seq = 0

before(() => {
  root = mkdtempSync(join(tmpdir(), 'tether-sync-git-'))
})
after(() => {
  rmSync(root, { recursive: true, force: true })
})

function put(dir: string, rel: string, text: string): void {
  const file = join(dir, ...rel.split('/'))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}
const get = (dir: string, rel: string): string => readFileSync(join(dir, ...rel.split('/')), 'utf8')

function newRemote(): string {
  const dir = join(root, `remote-${++seq}.git`)
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dir])
  return dir
}

function machine(url: string, name: string, extra: { git?: string; env?: NodeJS.ProcessEnv } = {}) {
  const base = join(root, `${name}-${++seq}`)
  const dir = join(base, 'sync')
  const trashDir = join(base, 'trash')
  const provider = createGitProvider({ dir, url, trashDir, machine: name, now: () => Date.UTC(2026, 10, 23, 10, 0, 0), ...extra })
  return { dir, trashDir, provider }
}

function remoteFiles(remote: string): string[] {
  return execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' })
    .split('\n').filter(Boolean).sort()
}
const remoteShow = (remote: string, rel: string): string =>
  execFileSync('git', ['--git-dir', remote, 'show', `main:${rel}`], { encoding: 'utf8' })

/** Machine A publishes `files`; returns it connected. */
async function seeded(remote: string, files: Record<string, string>) {
  const a = machine(remote, 'a')
  for (const [k, v] of Object.entries(files)) put(a.dir, k, v)
  await a.provider.connect()
  assert.equal((await a.provider.push()).pushed, true)
  return a
}

describe('git provider', () => {
  test('first machine: empty remote, connect + push lands in the bare repo', async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    put(a.dir, 'desks/d1.json', '{"id":"d1"}')
    put(a.dir, 'settings.json', '{"v":1}')
    assert.deepEqual(await a.provider.connect(), { remoteEmpty: true })
    assert.deepEqual(await a.provider.connect(), { remoteEmpty: true }) // idempotent
    assert.deepEqual(await a.provider.push(), { pushed: true })
    assert.deepEqual(remoteFiles(remote), ['desks/d1.json', 'settings.json'])
    assert.equal(remoteShow(remote, 'desks/d1.json'), '{"id":"d1"}')
    assert.deepEqual(await a.provider.push(), { pushed: false }) // nothing to send
  })

  test('second machine with an empty folder receives everything', async () => {
    const remote = newRemote()
    await seeded(remote, { 'desks/d1.json': 'one', 'profiles/p1.json': 'two' })
    const b = machine(remote, 'b')
    assert.deepEqual(await b.provider.connect(), { remoteEmpty: false })
    const r = await b.provider.pull()
    assert.deepEqual(r, { changed: ['desks/d1.json', 'profiles/p1.json'], conflicts: [] })
    assert.equal(get(b.dir, 'desks/d1.json'), 'one')
  })

  test('different files on two machines converge', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'desks/d1.json': 'base' })
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    put(a.dir, 'desks/d2.json', 'from-a')
    put(b.dir, 'profiles/p2.json', 'from-b')
    assert.equal((await a.provider.push()).pushed, true)
    const pb = await b.provider.pull()
    assert.deepEqual(pb, { changed: ['desks/d2.json'], conflicts: [] })
    assert.equal((await b.provider.push()).pushed, true)
    assert.deepEqual((await a.provider.pull()).changed, ['profiles/p2.json'])
    assert.equal(get(a.dir, 'profiles/p2.json'), 'from-b')
    assert.equal(get(b.dir, 'desks/d2.json'), 'from-a')
    assert.deepEqual(remoteFiles(remote), ['desks/d1.json', 'desks/d2.json', 'profiles/p2.json'])
  })

  test('same entity on both: the remote wins and the local version goes to the trash', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'desks/d1.json': 'base\n' })
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    put(a.dir, 'desks/d1.json', 'remote edit\n')
    await a.provider.push()
    put(b.dir, 'desks/d1.json', 'local edit\n')
    const r = await b.provider.pull()
    assert.deepEqual(r.conflicts, [{ path: 'desks/d1.json', trashed: true }])
    assert.deepEqual(r.changed, ['desks/d1.json'])
    assert.equal(get(b.dir, 'desks/d1.json'), 'remote edit\n')
    const trashed = join(b.trashDir, '2026-11-23T100000.000Z', 'desks', 'd1.json')
    assert.equal(readFileSync(trashed, 'utf8'), 'local edit\n')
    assert.deepEqual((await b.provider.status()).dirty, 0)
    // the merge is concluded: a later push is accepted
    assert.equal((await b.provider.push()).pushed, true)
  })

  test('modify/delete: the remote deleted, local modified', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'desks/d1.json': 'base', 'desks/keep.json': 'k' })
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    rmSync(join(a.dir, 'desks', 'd1.json'))
    await a.provider.push()
    put(b.dir, 'desks/d1.json', 'local change')
    const r = await b.provider.pull()
    assert.deepEqual(r.conflicts, [{ path: 'desks/d1.json', trashed: true }])
    assert.equal(existsSync(join(b.dir, 'desks', 'd1.json')), false)
    assert.equal(readFileSync(join(b.trashDir, '2026-11-23T100000.000Z', 'desks', 'd1.json'), 'utf8'), 'local change')
    assert.equal(get(b.dir, 'desks/keep.json'), 'k')
  })

  test('modify/delete: the local deleted, remote modified (restored, nothing to trash)', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'desks/d1.json': 'base' })
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    put(a.dir, 'desks/d1.json', 'remote change')
    await a.provider.push()
    rmSync(join(b.dir, 'desks', 'd1.json'))
    const r = await b.provider.pull()
    assert.deepEqual(r.conflicts, [{ path: 'desks/d1.json', trashed: false }])
    assert.equal(get(b.dir, 'desks/d1.json'), 'remote change')
  })

  test('second machine with local files joins a remote with content (unrelated histories)', async () => {
    const remote = newRemote()
    await seeded(remote, { 'desks/d1.json': 'remote d1', 'settings.json': 'remote settings' })
    const b = machine(remote, 'b')
    put(b.dir, 'desks/d1.json', 'local d1')
    put(b.dir, 'profiles/mine.json', 'only local')
    assert.deepEqual(await b.provider.connect(), { remoteEmpty: false })
    const r = await b.provider.pull()
    assert.deepEqual(r.conflicts, [{ path: 'desks/d1.json', trashed: true }])
    assert.equal(get(b.dir, 'desks/d1.json'), 'remote d1')
    assert.equal(get(b.dir, 'settings.json'), 'remote settings')
    assert.equal(get(b.dir, 'profiles/mine.json'), 'only local')
    assert.deepEqual(r.changed, ['desks/d1.json', 'settings.json'])
    assert.equal((await b.provider.push()).pushed, true)
    assert.deepEqual(remoteFiles(remote), ['desks/d1.json', 'profiles/mine.json', 'settings.json'])
  })

  test('push rejected as behind, then passes after a pull', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'desks/d1.json': 'base' })
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    put(a.dir, 'desks/a.json', 'a')
    await a.provider.push()
    put(b.dir, 'desks/b.json', 'b')
    assert.deepEqual(await b.provider.push(), { pushed: false, reason: 'behind' })
    await b.provider.pull()
    assert.deepEqual(await b.provider.push(), { pushed: true })
    assert.deepEqual(remoteFiles(remote), ['desks/a.json', 'desks/b.json', 'desks/d1.json'])
  })

  test('pull with nothing new, and pull from an empty remote', async () => {
    const empty = machine(newRemote(), 'e')
    await empty.provider.connect()
    assert.deepEqual(await empty.provider.pull(), { changed: [], conflicts: [] })

    const remote = newRemote()
    const a = await seeded(remote, { 'x.json': '1' })
    assert.deepEqual(await a.provider.pull(), { changed: [], conflicts: [] })
  })

  test('status: dirty, ahead, behind (no network)', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'desks/d1.json': 'base' })
    assert.deepEqual(await a.provider.status(), { connected: true, url: remote, dirty: 0, ahead: 0, behind: 0 })
    put(a.dir, 'desks/d2.json', 'x')
    put(a.dir, 'desks/d3.json', 'y')
    assert.equal((await a.provider.status()).dirty, 2)
    await a.provider.pull() // commits the pending files
    const s = await a.provider.status()
    assert.deepEqual([s.dirty, s.ahead, s.behind], [0, 1, 0])

    const b = machine(remote, 'b')
    await b.provider.connect() // fetched, not merged
    assert.deepEqual(await b.provider.status().then((x) => [x.ahead, x.behind]), [0, 1])
  })

  test('status of a folder that was never connected', async () => {
    const m = machine(newRemote(), 'n')
    assert.deepEqual(await m.provider.status(), { connected: false, dirty: 0, ahead: 0, behind: 0 })
  })

  test('disconnect drops the remote and keeps files and .git', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'desks/d1.json': 'base' })
    await a.provider.disconnect()
    assert.equal((await a.provider.status()).connected, false)
    assert.equal(existsSync(join(a.dir, '.git')), true)
    assert.equal(get(a.dir, 'desks/d1.json'), 'base')
    await a.provider.disconnect() // idempotent
    assert.deepEqual(await a.provider.connect(), { remoteEmpty: false }) // reconnects
  })

  test('a missing git binary is git-missing', async () => {
    const m = machine(newRemote(), 'g', { git: 'git-that-does-not-exist-xyz' })
    await assert.rejects(m.provider.connect(), (e: unknown) => e instanceof SyncError && e.code === 'git-missing')
  })

  test('an unreachable remote is network, and credentials in the URL are masked', async () => {
    const url = 'https://user:s3cret@localhost:1/nope.git'
    const m = machine(url, 'u')
    await assert.rejects(m.provider.connect(), (e: unknown) => {
      assert.ok(e instanceof SyncError)
      assert.equal(e.code, 'network')
      assert.ok(!e.message.includes('s3cret'), e.message)
      return true
    })
    assert.equal((await m.provider.status()).url, 'https://***@localhost:1/nope.git')
  })

  test('maskUrl', () => {
    assert.equal(maskUrl('fatal: unable to access https://u:p@host/x.git/: boom'), 'fatal: unable to access https://***@host/x.git/: boom')
    assert.equal(maskUrl('git@github.com:a/b.git'), 'git@github.com:a/b.git')
  })
})

// ---- isolation from the person's git setup -------------------------------------------------------------------------

/**
 * A global git config that breaks every commit, merge and push of a naive caller: hooks that always fail (the kind a
 * global secret guard, husky or gitleaks installs), signing with a missing gpg, merge.ff=only, a global ignore of every
 * JSON file, a required filter that does not exist, colour always, a failing fsmonitor, and an identity rule that refuses
 * guessing; plus a GIT_DIR and an author left in the environment.
 */
function hostileEnv(): NodeJS.ProcessEnv {
  const dir = join(root, `hostile-${++seq}`)
  const hooks = join(dir, 'hooks')
  mkdirSync(hooks, { recursive: true })
  const fail = '#!/bin/sh\necho "hostile hook $0 refused" >&2\nexit 1\n'
  for (const h of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-merge-commit', 'post-merge', 'pre-push', 'reference-transaction', 'fsmonitor-watchman']) {
    writeFileSync(join(hooks, h), fail, { mode: 0o755 })
  }
  writeFileSync(join(dir, 'ignore'), '*.json\n')
  writeFileSync(join(dir, 'attributes'), '*.json filter=hostile\n')
  const slash = (p: string): string => p.replaceAll('\\', '/')
  writeFileSync(join(dir, 'gitconfig'), [
    '[core]', `\thooksPath = ${slash(hooks)}`, `\texcludesFile = ${slash(join(dir, 'ignore'))}`, `\tattributesFile = ${slash(join(dir, 'attributes'))}`,
    `\tfsmonitor = ${slash(join(hooks, 'fsmonitor-watchman'))}`,
    '[commit]', '\tgpgSign = true', '[tag]', '\tgpgSign = true', '[push]', '\tgpgSign = true', '[gpg]', '\tprogram = tether-no-such-gpg',
    '[merge]', '\tff = only', '\tverifySignatures = true', '[color]', '\tui = always',
    '[filter "hostile"]', '\tclean = tether-no-such-filter', '\trequired = true',
    '[user]', '\tuseConfigOnly = true', '[init]', `\ttemplateDir = ${slash(join(dir, 'template'))}`, '',
  ].join('\n'))
  mkdirSync(join(dir, 'template', 'hooks'), { recursive: true })
  writeFileSync(join(dir, 'template', 'hooks', 'pre-commit'), fail, { mode: 0o755 })
  return {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_DIR: join(dir, 'not-this-repo.git'), // a GIT_DIR left in the environment must not redirect the sync
    GIT_AUTHOR_NAME: 'Someone Else',
  }
}

const sealedDesk = '{"id":"a1","frames":{"views":{"f1":{"panels":{"w1":{"id":"w1","contentComponent":"browser-web","title":"enc:v1:AAAA","params":{"tabId":"t1","ownerSlotId":"s1","url":"enc:v1:AAAA","title":"enc:v1:AAAA"}}}}}}}'
const clearDesk = '{"id":"a1","frames":{"views":{"f1":{"panels":{"w1":{"id":"w1","contentComponent":"browser-web","title":"Banco","params":{"tabId":"t1","ownerSlotId":"s1","url":"https://bank.test/?token=abc123","title":"Banco"}}}}}}}'

describe('git provider: isolated from the person\'s git setup', () => {
  test('(a) a global hooks folder whose hooks always fail (and signing, merge.ff=only, global ignores): the sync commits, merges and pushes anyway', async () => {
    const remote = newRemote()
    // The bare remote stands for a server: it runs on this machine with the same environment, so it gets its own hooks
    // setting (a server's config is its own; what this test isolates is the client side).
    execFileSync('git', ['--git-dir', remote, 'config', 'core.hooksPath', join(root, `server-hooks-${++seq}`)])
    const env = hostileEnv()
    const a = machine(remote, 'a', { env })
    put(a.dir, 'desks/a1.json', sealedDesk)
    put(a.dir, 'settings/settings.json', '{"v":1}')
    await a.provider.connect()
    assert.deepEqual(await a.provider.push(), { pushed: true })
    assert.deepEqual(remoteFiles(remote), ['desks/a1.json', 'settings/settings.json'])
    // a second machine: both change the same file, so pull merges (and resolves a conflict) under the same hostile config
    const b = machine(remote, 'b', { env })
    await b.provider.connect()
    await b.provider.pull()
    put(a.dir, 'settings/settings.json', '{"v":2}')
    put(b.dir, 'settings/settings.json', '{"v":3}')
    put(b.dir, 'desks/b1.json', '{"id":"b1"}')
    assert.deepEqual(await a.provider.push(), { pushed: true })
    assert.deepEqual(await b.provider.push(), { pushed: false, reason: 'behind' })
    const r = await b.provider.pull()
    assert.deepEqual(r.conflicts, [{ path: 'settings/settings.json', trashed: true }])
    assert.deepEqual(await b.provider.push(), { pushed: true })
    assert.deepEqual(remoteFiles(remote), ['desks/a1.json', 'desks/b1.json', 'settings/settings.json'])
    const author = execFileSync('git', ['--git-dir', remote, 'log', '-1', '--format=%an <%ae>', 'main'], { encoding: 'utf8' }).trim()
    assert.equal(author, 'tether <tether@localhost>')
    assert.equal(existsSync(env.GIT_DIR!), false, 'the GIT_DIR of the environment was not used')
    assert.equal(existsSync(join(a.dir, '.git', 'hooks', 'pre-commit')), false, 'no template hook copied in')
  })

  test('(b) the tether\'s pre-commit refuses a sealed field in clear, naming file, field and next step, and nothing reaches the remote', async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    put(a.dir, 'settings/settings.json', '{"v":1}')
    await a.provider.connect()
    assert.deepEqual(await a.provider.push(), { pushed: true })
    put(a.dir, 'desks/a1.json', clearDesk)
    await assert.rejects(a.provider.push(), (e: unknown) => {
      assert.ok(e instanceof SyncError)
      assert.equal(e.code, 'guard')
      assert.match(e.message, /pre-commit do tether/)
      assert.match(e.message, /desks\/a1\.json → \/frames\/views\/f1\/panels\/w1\/params\/url/)
      assert.match(e.message, /desks\/a1\.json → \/frames\/views\/f1\/panels\/w1\/title/)
      assert.match(e.message, /Próximo passo/)
      assert.ok(!e.message.includes('abc123') && !e.message.includes('bank.test') && !e.message.includes('Banco'), e.message)
      return true
    })
    assert.deepEqual(remoteFiles(remote), ['settings/settings.json'])
    put(a.dir, 'desks/a1.json', sealedDesk) // sealed: passes
    assert.deepEqual(await a.provider.push(), { pushed: true })
    assert.deepEqual(remoteFiles(remote), ['desks/a1.json', 'settings/settings.json'])
  })

  test('(f) a git failure names the real subcommand and shows the whole cause', async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    await a.provider.connect()
    put(a.dir, 'settings/settings.json', '{"v":1}')
    writeFileSync(join(a.dir, '.git', 'index.lock'), '')
    await assert.rejects(a.provider.push(), (e: unknown) => {
      assert.ok(e instanceof SyncError)
      assert.equal(e.code, 'git')
      assert.match(e.message, /^git add falhou \(código 128\):\n/)
      assert.match(e.message, /index\.lock/)
      assert.ok(!e.message.includes('git -c'), e.message)
      return true
    })
    const iso = isolationArgs('H', 'E')
    assert.equal(subcommandOf([...iso, 'commit', '-q', '-m', 'x']), 'commit')
    assert.equal(subcommandOf(['-c', 'user.name=tether', 'merge', '--no-edit']), 'merge')
  })

  test('the environment: GIT_* that point elsewhere are dropped; config location and transport stay; tether is the author', () => {
    const env = gitEnv({ PATH: 'p', GIT_DIR: 'x', GIT_WORK_TREE: 'y', GIT_INDEX_FILE: 'z', GIT_CONFIG_PARAMETERS: "'user.name'='x'", GIT_CONFIG_COUNT: '1', GIT_CONFIG_GLOBAL: 'g', GIT_SSH_COMMAND: 'ssh -i k', GIT_ASKPASS: 'a', GIT_AUTHOR_NAME: 'me' })
    assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('GIT_')).sort(), [
      'GIT_ASKPASS', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_CONFIG_GLOBAL', 'GIT_OPTIONAL_LOCKS', 'GIT_PAGER', 'GIT_SSH_COMMAND', 'GIT_TERMINAL_PROMPT',
    ])
    assert.equal(env.GIT_AUTHOR_NAME, 'tether')
    assert.equal(env.PATH, 'p')
  })
})
