import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { SYNCED_FILE_MAX } from '../../src/core/storage/areas.ts'
import { SyncError } from '../../src/core/sync/provider.ts'
import { createGitProvider, gitEnv, isolationArgs, maskUrl, subcommandOf, type GitProviderOpts } from '../../src/core/sync/providers/git.ts'
import { importScript, inBatches, parseRaw, remoteSteps, withoutProgress } from '../../src/core/sync/providers/git-batches.ts'
import { isolationPaths } from '../../src/core/sync/providers/git-isolation.ts'
import { markRunning, recoverRepository } from '../../src/core/sync/providers/git-recovery.ts'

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

function machine(url: string, name: string, extra: Partial<GitProviderOpts> = {}) {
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

// ---- many files, long calls, cut cycles ----------------------------------------------------------------------------

const X = 'extensions/x'
/** Small limits: packs from 2 files on, 3 files or 5000 bytes a step. */
const SMALL = { bulkFiles: 2, batch: { files: 3, bytes: 5_000 } }
/** What each commit of the remote changed, the oldest first. */
const remoteLog = (remote: string): string[][] =>
  execFileSync('git', ['--git-dir', remote, 'log', '--reverse', '-m', '--first-parent', '--no-renames', '--format=%x00', '--name-only', 'main'], { encoding: 'utf8' })
    .split('\0').slice(1).map((c) => c.split('\n').filter(Boolean))
const isTimeout = (e: unknown): boolean => e instanceof SyncError && e.code === 'timeout'
/** A hook of the remote, which is a server of its own. */
function serverHook(remote: string, script: string): void {
  const hooks = join(root, `server-hooks-${++seq}`)
  mkdirSync(hooks)
  writeFileSync(join(hooks, 'pre-receive'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  execFileSync('git', ['--git-dir', remote, 'config', 'core.hooksPath', hooks])
}

describe('git provider: what goes in steps', () => {
  test('the steps: the collections first and together, the files by the limits, a big one by itself, what left at the end', () => {
    assert.deepEqual(inBatches([1, 1, 1, 1, 9, 1], (n) => n, { files: 3, bytes: 5 }), [[1, 1, 1], [1], [9], [1]])
    const e = (path: string, sha?: string) => ({ path, mode: sha ? '100644' : '000000', sha })
    const steps = remoteSteps([e('desks/a.json', '1'), e(`${X}/a`), e(`${X}/b`, '1'), e(`${X}/c`), e(`${X}/c/d`, '1'), e(`${X}/e`, '9'), e('slots/s.json')], (sha) => Number(sha), { files: 9, bytes: 5 })
    assert.deepEqual(steps.map((s) => s.map((x) => x.path)), [['slots/s.json', 'desks/a.json'], [`${X}/b`, `${X}/c/d`], [`${X}/e`], [`${X}/a`]])
    const thing = ['registro.json', 'partes/p.json', 'atividade/m.jsonl', 'anexos/z.png'].map((f) => e(`${X}/t/${f}`, '1')) // as a diff.orderFile may give them
    assert.deepEqual(remoteSteps(thing, () => 1, { files: 2, bytes: 5 }).flat().map((x) => x.path.slice(X.length + 3)), ['anexos/z.png', 'atividade/m.jsonl', 'partes/p.json', 'registro.json'])
    assert.deepEqual(parseRaw(':100644 000000 aa 00 D\0x y\0:000000 100644 00 bb A\0ç\0'), [{ path: 'x y', mode: '000000', sha: undefined }, { path: 'ç', mode: '100644', sha: 'bb' }])
    assert.match(importScript([{ ref: 'r', mark: 1, message: 'é', changes: [e('a "b"\\c', 'ff')] }]), /data 2\né\nM 100644 ff "a \\"b\\"\\\\c"\n/)
    assert.equal(withoutProgress('Writing objects:  50% (1/2)\rWriting objects: 100% (2/2), done.\nfatal: boom\n'), 'fatal: boom\n')
  })

  test('many files go in several commits, each within the limits, and arrive byte for byte', async () => {
    const remote = newRemote()
    const a = machine(remote, 'a', SMALL)
    put(a.dir, 'desks/d1.json', '1')
    put(a.dir, 'slots/s1.json', '1')
    put(a.dir, '.gitignore', '*.log\n')
    const bytes = Buffer.from(Uint8Array.from({ length: 9_000 }, (_, i) => (i * 31 + (i >> 8)) % 256))
    for (let i = 0; i < 7; i++) put(a.dir, `${X}/r${i}/r.json`, `{"n":${i}}\r\n`)
    put(a.dir, `${X}/held.log`, 'ignored by the repository')
    writeFileSync(join(a.dir, ...X.split('/'), 'big.bin'), bytes)
    await a.provider.connect()
    assert.deepEqual(await a.provider.push(), { pushed: true })
    const log = remoteLog(remote)
    assert.deepEqual(log[0], ['.gitignore', 'desks/d1.json', 'slots/s1.json'])
    assert.deepEqual(log.slice(1).map((c) => c.length), [1, 3, 3, 2])
    assert.deepEqual(log[1], [`${X}/big.bin`])
    const s = await a.provider.status()
    assert.deepEqual([s.dirty, s.ahead, s.behind], [0, 0, 0])
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    assert.ok(readFileSync(join(b.dir, ...X.split('/'), 'big.bin')).equals(bytes))
    assert.equal(get(b.dir, `${X}/r6/r.json`), '{"n":6}\r\n')
    // Taken out and moved, with new ones: what left goes last.
    rmSync(join(a.dir, ...X.split('/'), 'r0'), { recursive: true })
    put(a.dir, `${X}/r1/s/moved.json`, 'x')
    for (let i = 7; i < 11; i++) put(a.dir, `${X}/r${i}/r.json`, `y${i}`)
    await a.provider.pull()
    assert.deepEqual(await a.provider.push(), { pushed: true })
    assert.deepEqual(remoteLog(remote).at(-1), [`${X}/r0/r.json`])
  })

  test('a file staged into a pack still merges by lines, in the engine\'s own collections', async () => {
    const remote = newRemote()
    const a = machine(remote, 'a', SMALL)
    const text = Array.from({ length: 40 }, (_, i) => `line ${i}\n`)
    const lines = (n: number, v: string): string => text.map((l, i) => (i === n ? `${v}\n` : l)).join('')
    for (const f of ['p', 'q', 'r']) put(a.dir, `desks/${f}.txt`, text.join(''))
    await a.provider.connect()
    await a.provider.push()
    const b = machine(remote, 'b', SMALL)
    await b.provider.connect()
    await b.provider.pull()
    for (const f of ['p', 'q', 'r']) { put(a.dir, `desks/${f}.txt`, lines(2, 'from a')); put(b.dir, `desks/${f}.txt`, lines(35, 'from b')) }
    await a.provider.pull()
    await a.provider.push()
    assert.deepEqual((await b.provider.pull()).conflicts, [])
    assert.equal(get(b.dir, `desks/p.txt`), text.map((l, i) => (i === 2 ? 'from a\n' : i === 35 ? 'from b\n' : l)).join(''))
  })

  test('cut in the middle of the third push: the first two steps are there, and the next cycle goes on, with what the person changed since', async () => {
    const remote = newRemote()
    const count = join(root, `count-${++seq}`).replaceAll('\\', '/')
    serverHook(remote, `echo x >> "${count}"\nif [ "$(wc -l < "${count}")" -eq 3 ]; then sleep 60; exit 1; fi`)
    const a = machine(remote, 'a', { ...SMALL, silenceMs: 15_000 })
    for (let i = 0; i < 9; i++) put(a.dir, `${X}/${i}.json`, String(i))
    await a.provider.connect()
    await assert.rejects(a.provider.push(), (e: unknown) => {
      assert.ok(e instanceof SyncError && e.code === 'timeout' && e.resumable, String(e))
      assert.match(e.message, /continua de onde esta parou/)
      return true
    })
    assert.equal(remoteFiles(remote).length, 6)
    put(a.dir, `${X}/0.json`, 'changed after it was sent')
    const again = createGitProvider({ dir: a.dir, url: remote, trashDir: a.trashDir, machine: 'a', ...SMALL })
    assert.deepEqual((await again.pull()).conflicts, [])
    assert.deepEqual(await again.push(), { pushed: true })
    assert.equal(remoteFiles(remote).length, 9)
    assert.equal(remoteShow(remote, `${X}/0.json`), 'changed after it was sent')
    assert.ok(!existsSync(a.trashDir))
  })

  test('another machine sends between the steps: behind, a merge without conflicts, and the rest goes', async () => {
    const remote = newRemote()
    const a = machine(remote, 'a', { ...SMALL, pushBudgetMs: 0 })
    for (let i = 0; i < 9; i++) put(a.dir, `${X}/${i}.json`, String(i))
    await a.provider.connect()
    assert.deepEqual(await a.provider.push(), { pushed: true, more: true })
    assert.equal(remoteFiles(remote).length, 3)
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    put(b.dir, `${X}/b.json`, 'b')
    put(b.dir, `${X}/0.json`, 'b changed one already sent')
    assert.deepEqual(await b.provider.push(), { pushed: true })
    assert.deepEqual(await a.provider.push(), { pushed: false, reason: 'behind' })
    assert.deepEqual((await a.provider.pull()).conflicts, [])
    assert.deepEqual(await a.provider.push(), { pushed: true, more: true })
    assert.deepEqual(await a.provider.push(), { pushed: true })
    assert.deepEqual(remoteFiles(remote), [...Array.from({ length: 9 }, (_, i) => `${X}/${i}.json`), `${X}/b.json`])
    assert.equal(get(a.dir, `${X}/0.json`), 'b changed one already sent')
    assert.equal((await a.provider.status()).ahead, 0)
  })
})

describe('git provider: an extension\'s file is joined whole, never by lines', () => {
  const STAMP = '2026-11-23T100000.000Z'
  const json = (first: string, last: string): string => `{\n  "a": "${first}",\n${Array.from({ length: 30 }, (_, i) => `  "k${i}": ${i},\n`).join('')}  "z": "${last}"\n}\n`
  const trashed = (m: { trashDir: string }, rel: string, folder = STAMP): string => get(join(m.trashDir, folder), rel)
  async function pair(files: Record<string, string>) {
    const remote = newRemote()
    const a = await seeded(remote, files)
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    return { remote, a, b }
  }

  test('changes far apart: a conflict with both versions whole, whatever the .gitattributes of the repository says; the engine\'s own still join', async () => {
    const { a, b, remote } = await pair({ [`${X}/deep/er/r.json`]: json('1', '1'), 'desks/d.json': json('1', '1'), '.gitattributes': '* merge=union\n', [`${X}/.gitattributes`]: '*.json merge=text\n' })
    // A repository made before this rule: the old attributes, replaced by the next cycle.
    writeFileSync(join(b.dir, '.git', 'info', 'attributes'), '* -text !eol -ident !filter !working-tree-encoding !merge\n')
    for (const f of [`${X}/deep/er/r.json`, 'desks/d.json']) { put(a.dir, f, json('from a', '1')); put(b.dir, f, json('1', 'from b')) }
    await a.provider.push()
    assert.deepEqual((await b.provider.pull()).conflicts, [{ path: `${X}/deep/er/r.json`, trashed: true }])
    assert.equal(get(b.dir, `${X}/deep/er/r.json`), json('from a', '1'))
    assert.equal(trashed(b, `${X}/deep/er/r.json`), json('1', 'from b'))
    assert.equal(existsSync(join(b.trashDir, `${STAMP}-late`)), false, 'what the merge left there is no late write')
    assert.equal(get(b.dir, 'desks/d.json'), json('from a', 'from b'))
    assert.deepEqual(await b.provider.push(), { pushed: true })
    assert.equal(remoteShow(remote, `${X}/deep/er/r.json`), json('from a', '1'))
    assert.deepEqual((await a.provider.pull()).conflicts, [], 'decided once')
  })

  test('added on both, removed on one side and changed on the other, and the same change on both', async () => {
    const { a, b } = await pair({ [`${X}/gone-there.json`]: 'base', [`${X}/gone-here.json`]: 'base', [`${X}/same.json`]: json('1', '1') })
    for (const [m, name] of [[a, 'a'], [b, 'b']] as const) {
      put(m.dir, `${X}/new.json`, `new from ${name}`)
      put(m.dir, `${X}/new-same.json`, 'the same')
      put(m.dir, `${X}/same.json`, json('2', '2'))
    }
    rmSync(join(a.dir, ...X.split('/'), 'gone-there.json'))
    put(a.dir, `${X}/gone-here.json`, 'changed by a')
    put(b.dir, `${X}/gone-there.json`, 'changed by b')
    rmSync(join(b.dir, ...X.split('/'), 'gone-here.json'))
    await a.provider.push()
    assert.deepEqual((await b.provider.pull()).conflicts, [
      { path: `${X}/gone-here.json`, trashed: false }, { path: `${X}/gone-there.json`, trashed: true }, { path: `${X}/new.json`, trashed: true },
    ])
    assert.equal(get(b.dir, `${X}/gone-here.json`), 'changed by a')
    assert.equal(existsSync(join(b.dir, ...X.split('/'), 'gone-there.json')), false)
    assert.equal(trashed(b, `${X}/gone-there.json`), 'changed by b')
    assert.equal(get(b.dir, `${X}/new.json`), 'new from a')
    assert.equal(trashed(b, `${X}/new.json`), 'new from b')
    assert.equal(get(b.dir, `${X}/same.json`), json('2', '2'))
    assert.equal(existsSync(join(b.trashDir, `${STAMP}-late`)), false)
    assert.equal((await b.provider.status()).dirty, 0)
  })

  test('two machines that never met: only what differs is a conflict', async () => {
    const remote = newRemote()
    await seeded(remote, { [`${X}/same.json`]: json('1', '1'), [`${X}/other.json`]: json('a', '1') })
    const b = machine(remote, 'b')
    put(b.dir, `${X}/same.json`, json('1', '1'))
    put(b.dir, `${X}/other.json`, json('1', 'b'))
    await b.provider.connect()
    assert.deepEqual((await b.provider.pull()).conflicts, [{ path: `${X}/other.json`, trashed: true }])
    assert.equal(trashed(b, `${X}/other.json`), json('1', 'b'))
  })
})

describe('git provider: a file too big for the remote', () => {
  const big = (dir: string, rel: string): void => { put(dir, rel, 'big'); truncateSync(join(dir, ...rel.split('/')), SYNCED_FILE_MAX + 1) }

  test('it stays here, said in every push, and the rest goes; smaller, it goes too', async () => {
    const remote = newRemote()
    const a = machine(remote, 'a', SMALL)
    put(a.dir, '.gitignore', '*.log\n')
    for (const f of ['1.json', '2.json', '3.json']) put(a.dir, `${X}/${f}`, f)
    const [plain, ignored, staged] = [`${X}/a [1].bin`, `${X}/b.log`, `${X}/staged.bin`] as const
    for (const f of [plain, ignored, staged]) big(a.dir, f)
    await a.provider.connect()
    execFileSync('git', ['add', '--', staged], { cwd: a.dir })
    assert.deepEqual(await a.provider.push(), { pushed: true, tooBig: [plain, ignored, staged] })
    const small = ['.gitignore', `${X}/1.json`, `${X}/2.json`, `${X}/3.json`]
    assert.deepEqual(remoteFiles(remote), small)
    assert.deepEqual(await a.provider.push(), { pushed: false, tooBig: [plain, ignored, staged] })
    writeFileSync(join(a.dir, ...plain.split('/')), 'small now')
    assert.deepEqual(await a.provider.push(), { pushed: true, tooBig: [ignored, staged] })
    assert.deepEqual(remoteFiles(remote), [...small, plain].sort())
    // One the remote has that grew: the remote keeps what it had.
    big(a.dir, `${X}/1.json`)
    put(a.dir, `${X}/2.json`, 'changed')
    assert.deepEqual((await a.provider.push()).tooBig, [`${X}/1.json`, ignored, staged])
    assert.equal(remoteShow(remote, `${X}/1.json`), '1.json')
    assert.equal(remoteShow(remote, `${X}/2.json`), 'changed')
  })

  test('the remote brings another version of it: that one comes, the big one goes to the trash, and nothing stops', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { [`${X}/grew.bin`]: 'base', [`${X}/kept.bin`]: 'base' })
    const b = machine(remote, 'b')
    await b.provider.connect()
    await b.provider.pull()
    for (const f of ['grew.bin', 'kept.bin', 'new.bin']) big(b.dir, `${X}/${f}`)
    put(a.dir, `${X}/grew.bin`, 'from a')
    put(a.dir, `${X}/new.bin`, 'from a too')
    await a.provider.push()
    const r = await b.provider.pull()
    assert.deepEqual(r.conflicts, [{ path: `${X}/grew.bin`, trashed: true }, { path: `${X}/new.bin`, trashed: true }])
    assert.deepEqual([get(b.dir, `${X}/grew.bin`), get(b.dir, `${X}/new.bin`)], ['from a', 'from a too'])
    for (const f of ['grew.bin', 'new.bin']) assert.equal(statSync(join(b.trashDir, '2026-11-23T100000.000Z-late', ...X.split('/'), f)).size, SYNCED_FILE_MAX + 1)
    assert.equal(statSync(join(b.dir, ...X.split('/'), 'kept.bin')).size, SYNCED_FILE_MAX + 1)
    assert.deepEqual(await b.provider.push(), { pushed: false, tooBig: [`${X}/kept.bin`] }, 'said also with nothing to send')
  })
})

describe('git provider: a git that hangs, and what it leaves', () => {
  /** A remote behind an ssh that runs this script instead. */
  const withSsh = (code: string, extra: Partial<GitProviderOpts>) => {
    const script = join(root, `ssh-${++seq}.cjs`)
    writeFileSync(script, code)
    const slash = (p: string): string => `"${p.replaceAll('\\', '/')}"`
    return machine('ssh://nobody@host.invalid/x.git', 's', { env: { ...process.env, GIT_SSH_COMMAND: `${slash(process.execPath)} ${slash(script)}`, GIT_SSH_VARIANT: 'simple' }, ...extra })
  }
  const TALKS = "let n = 0; setInterval(() => { process.stderr.write('still here\\n'); if (++n === 20) process.exit(1) }, 250)"

  test('silence ends a call; one that keeps talking lasts longer than that, up to the ceiling; neither is a network error', async () => {
    await assert.rejects(withSsh('setTimeout(() => {}, 30000)', { silenceMs: 2_000 }).provider.connect(), (e: unknown) => isTimeout(e) && !(e as SyncError).resumable)
    let signs = 0
    await assert.rejects(withSsh(TALKS, { silenceMs: 3_000, onSign: () => { signs++ } }).provider.connect(), (e: unknown) => e instanceof SyncError && e.code === 'network')
    assert.ok(signs > 5)
    await assert.rejects(withSsh(TALKS, { silenceMs: 3_000, ceilingMs: 3_500 }).provider.connect(), isTimeout)
  })

  test('a lock goes only when its owner is known dead, or is older than any call of ours, with no git of ours alive', async () => {
    const remote = newRemote()
    const { dir } = await seeded(remote, { 'x.json': '1' })
    const lock = join(dir, '.git', 'index.lock')
    const pack = join(dir, '.git', 'objects', 'pack', 'tmp_pack_abc')
    const none = async (): Promise<string[]> => ['C:\\other\\git.exe status']
    const run = (commandLines: () => Promise<string[]>) => recoverRepository(dir, { ceilingMs: 600_000, commandLines, settleMs: 50 })
    writeFileSync(lock, '')
    writeFileSync(pack, 'half')
    await run(async () => assert.fail('nothing to ask'))
    assert.ok(existsSync(lock) && existsSync(pack), 'young, and nobody of ours was killed')
    markRunning(dir)
    await run(async () => { throw new Error('no list') })
    assert.ok(existsSync(lock), 'unknown is not dead')
    await assert.rejects(run(async () => [`git -c core.hooksPath=${isolationPaths(dir).hooksDir} add -A`]), (e: unknown) => isTimeout(e) && (e as SyncError).resumable === true)
    assert.ok(existsSync(lock) && existsSync(pack))
    await run(none)
    assert.ok(!existsSync(lock) && !existsSync(pack), 'its owner is dead')
    writeFileSync(lock, '')
    await run(none)
    assert.ok(existsSync(lock), 'the mark went with the first')
    const old = statSync(lock).mtimeMs / 1000 - 601
    utimesSync(lock, old, old)
    await run(none)
    assert.ok(!existsSync(lock))
  })

  test('a lock left by a killed git does not stop the next cycle', async () => {
    const remote = newRemote()
    const a = await seeded(remote, { 'x.json': '1' })
    markRunning(a.dir)
    writeFileSync(join(a.dir, '.git', 'index.lock'), '')
    put(a.dir, 'x.json', '2')
    assert.deepEqual(await a.provider.push(), { pushed: true })
    assert.equal(remoteShow(remote, 'x.json'), '2')
  })
})
