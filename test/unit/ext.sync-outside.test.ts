// The list of the extensions installed from outside between her machines (#84, extensions/sync/outside-*.ts), over two real homes and
// the real api.synced. The rule: nothing that arrives installs, turns on, fetches or runs anything.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { placeOf } from '../../app/main/kept-folder.ts'
import type { Elsewhere } from '../../app/shared/extension-install.ts'
import { activate } from '../../extensions/sync/daemon.ts'
import { manifest, TRAVEL_KEY } from '../../extensions/sync/manifest.ts'
import { LIST_MAX_BYTES, LIST_MAX_ENTRIES, ownOf, readList } from '../../extensions/sync/outside-rules.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo, fsSyncedDisk } from '../../src/daemon/ext-io.ts'
import { createSynced, SyncedChanges } from '../../src/daemon/ext-synced.ts'

const root = mkdtempSync(join(tmpdir(), 'tether-outside-'))
after(() => { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const SECRET_FOLDER = 'C:\\Users\\alguem\\segredo-da-pasta'
const own = ownOf([{ id: 'note', displayName: 'Nota' }, { id: 'channels', displayName: 'Canais' }], 'Tether')

const entry = (id: string, more: object = {}): object => ({
  id, displayName: 'Relatórios', hosts: ['main'], paneTypes: [], version: '1.2.0', digest: 'abcdef0123456789', source: SECRET_FOLDER, installedAt: '2026-12-01T00:00:00Z', files: { 'main.js': 'a'.repeat(64) }, ...more,
})

/** Everything under a folder: path → content. */
function tree(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {}
  return Object.fromEntries(readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((p) => statSync(join(dir, p)).isFile()).sort().map((p) => [p.replaceAll('\\', '/'), readFileSync(join(dir, p), 'utf8')]))
}

/** Waits for what nobody answers for; it never comes: the test fails. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; !done(); i++) { assert.ok(i < 500, 'it did not happen'); await new Promise((r) => { setTimeout(r, 10) }) }
}

let homes = 0
function house(id: string, extensions: Record<string, unknown> = { sync: { travel: true } }) {
  const home = join(root, `h${homes++}`)
  const folder = join(home, 'sync', 'extensions', 'sync')
  mkdirSync(home, { recursive: true })
  const settings = { extensions }
  const heard = new Set<() => void>()
  const log: string[] = []
  const writes: string[] = []
  const none = { dispose() {} }
  let started = (): void => {}
  let ask = async (_: unknown, _ctx: { client: string }): Promise<unknown> => undefined
  const synced = createSynced({
    id: 'sync', folder: async () => join(home, 'sync'), trash: join(home, 'sync-trash'), machine: async () => id, connected: async () => true, changes: new SyncedChanges({ ask: () => {}, log: () => {} }),
    disk: { ...fsSyncedDisk, writeBytes: async (p, b, o) => { const did = await fsSyncedDisk.writeBytes(p, b, o); if (did) writes.push(p); return did } },
  })
  // Reading is all it may do with the rest of the disk, and it is given no other door: any other call throws.
  const io = { tryReadText: fsIo.tryReadText, exists: fsIo.exists }
  const subs = activate({
    home, io, synced, brand: { name: 'Tether' }, log: (m: string) => { log.push(m) }, doctor: { register: () => none },
    settings: { get: (k: string) => (settings as Record<string, unknown>)[k], onDidChange: (l: () => void) => { heard.add(l); return none } },
    requests: { handle: (_: string, h: typeof ask) => { ask = h; return none } }, onStarted: (l: () => void) => { started = l; return none },
  } as unknown as TetherDaemon)
  assert.ok(subs.length >= 3)
  const elsewhere = async (client = 'app'): Promise<Elsewhere> => await ask(undefined, { client }) as Elsewhere
  return {
    home, folder, log, writes, elsewhere,
    file: join(folder, 'extensoes', `${id}.json`),
    install: (...entries: object[]) => { mkdirSync(join(home, 'extensions'), { recursive: true }); writeFileSync(join(home, 'extensions', 'installed.json'), JSON.stringify({ v: 1, extensions: entries })) },
    put: (machine: string, text: string) => { mkdirSync(join(folder, 'extensoes'), { recursive: true }); writeFileSync(join(folder, 'extensoes', `${machine}.json`), text) },
    set: async (next: Record<string, unknown>) => { settings.extensions = next; for (const l of heard) l(); await elsewhere() },
    /** The same change with nobody asking for the list. */
    hear: (next: Record<string, unknown>) => { settings.extensions = next; for (const l of heard) l() },
    begin: () => { started() },
    start: async () => { started(); await elsewhere() },
    settings,
  }
}

test('the list goes with what she has and no path, source, link or file of this machine; the same list is not written again', async () => {
  const a = house(A, { enabled: ['relatorios'], sync: { travel: true } })
  a.install(entry('relatorios'), entry('minha', { displayName: 'Minha', digest: 'link', link: SECRET_FOLDER, files: {} }), entry('note'))
  a.begin()
  await until(() => a.writes.length === 1)
  const text = readFileSync(a.file, 'utf8')
  assert.deepEqual(JSON.parse(text), { v: 1, extensions: [
    { id: 'minha', linked: true, name: 'Minha', on: false, version: '1.2.0' },
    { digest: 'abcdef012345', id: 'relatorios', linked: false, name: 'Relatórios', on: true, version: '1.2.0' },
  ] })
  assert.doesNotMatch(text, /segredo|Users|\\\\|source|"link"|files|main\.js/)
  await a.start()
  await a.elsewhere()
  assert.equal(a.writes.length, 1)
  a.hear({ enabled: [], sync: { travel: true } })
  await until(() => a.writes.length === 2)
  assert.equal(JSON.parse(readFileSync(a.file, 'utf8')).extensions[1].on, false)
  a.install()
  await a.elsewhere()
  assert.deepEqual(JSON.parse(readFileSync(a.file, 'utf8')).extensions, [], 'the last one taken out: the others hear of it')
  assert.deepEqual([a.writes.length, a.log], [3, []])
})

test('with the setting off nothing is written nor told; no extension, no file; a registry that cannot be read leaves the list as it was', async () => {
  const off = house(A, {})
  off.install(entry('relatorios'))
  off.put(B, JSON.stringify({ v: 1, extensions: [{ id: 'outra', name: 'Outra' }] }))
  await off.start()
  assert.deepEqual(await off.elsewhere(), { known: false, machines: 0, items: [] })
  assert.equal(existsSync(off.file), false)
  off.hear({ sync: { travel: true } })
  await until(() => off.writes.length === 1) // turned on: it goes with nobody asking
  const none = house(A)
  await none.start()
  assert.equal(existsSync(none.file), false)
  const before = readFileSync(off.file, 'utf8')
  writeFileSync(join(off.home, 'extensions', 'installed.json'), '{ torto')
  await off.elsewhere()
  assert.equal(readFileSync(off.file, 'utf8'), before)
})

test('two machines: each reads the other, writes only its own, and only the app may ask', async () => {
  const [a, b] = [house(A, { enabled: ['relatorios'], sync: { travel: true } }), house(B)]
  a.install(entry('relatorios'))
  b.install(entry('outra', { displayName: 'Outra' }))
  await a.start()
  await b.start()
  cpSync(a.file, join(b.folder, 'extensoes', `${A}.json`))
  const arrived = readFileSync(a.file, 'utf8')
  assert.deepEqual(await b.elsewhere(), { known: true, machines: 1, items: [{ id: 'relatorios', name: 'Relatórios', versions: ['1.2.0'], on: 'on' }] })
  assert.equal(readFileSync(join(b.folder, 'extensoes', `${A}.json`), 'utf8'), arrived)
  assert.ok(b.writes.every((p) => p.endsWith(`${B}.json`)))
  for (const client of ['remote', 'cli', 'test']) await assert.rejects(b.elsewhere(client), { code: 'not-moderator' })
})

const HOSTILE: Record<string, string> = {
  broken: '{"v":1,"extensions":[', list: '[]', nothing: 'null', number: '7', wrong: JSON.stringify({ v: 1, extensions: { length: 9 } }),
  deep: '['.repeat(100_000), types: JSON.stringify({ v: 1, extensions: [null, 3, 'x', [], { id: 4 }, { id: ['relatorios'] }, { id: '../../x' }, { id: '__proto__' }, { id: 'ok', name: 7, version: {}, on: 'true', linked: 1 }] }),
  many: JSON.stringify({ v: 1, extensions: Array.from({ length: 3_000 }, (_, i) => ({ id: `e${i}`, name: 'x' })) }),
  big: JSON.stringify({ v: 1, extensions: [{ id: 'enorme', name: 'n'.repeat(LIST_MAX_BYTES) }] }),
}

test('what arrives writes nothing in the installed extensions nor in the settings, whatever it says, after a restart too', async () => {
  for (const [name, text] of [...Object.entries(HOSTILE), ['good', JSON.stringify({ v: 1, enabled: ['relatorios'], extensions: [{ id: 'relatorios', name: 'R', version: '1.0.0', on: true, source: 'https://mal.example/x.zip', link: '\\\\mal\\x', files: { 'main.js': 'x' } }] })]] as const) {
    const b = house(B, { enabled: ['minha'], sync: { travel: true } })
    b.install(entry('minha'))
    await b.start()
    const [installed, settings, home] = [tree(join(b.home, 'extensions')), JSON.stringify(b.settings), Object.keys(tree(b.home))]
    b.put(A, text)
    const said = await b.elsewhere()
    await b.start()
    await b.set({ ...b.settings.extensions })
    assert.deepEqual(tree(join(b.home, 'extensions')), installed, name)
    assert.equal(JSON.stringify(b.settings), settings, name)
    assert.deepEqual(Object.keys(tree(b.home)).sort(), [...home, `sync/extensions/sync/extensoes/${A}.json`].sort(), `${name}: no other file came to be`)
    assert.equal(b.writes.length, 1, `${name}: only its own list, once`)
    assert.deepEqual(b.log, [], name)
    assert.doesNotMatch(JSON.stringify(said), /mal|https|main\.js/, name)
  }
})

test('a hostile list says only what holds, in short plain words, and never of the tether\'s own', () => {
  assert.deepEqual(readList(HOSTILE.types!, own), [{ id: 'ok', name: 'ok', on: false, linked: false }])
  assert.equal(readList(HOSTILE.many!, own).length, LIST_MAX_ENTRIES)
  for (const name of ['broken', 'list', 'nothing', 'number', 'wrong', 'deep', 'big']) assert.deepEqual(readList(HOSTILE[name]!, own), [], name)
  const one = (e: object) => readList(JSON.stringify({ v: 1, extensions: [e] }), own)[0]
  assert.equal(one({ id: 'note', name: 'x' }), undefined, 'an id of the tether')
  for (const name of ['Nota', ' canais ', 'TETHER', 'T\u200Bether', '\uFF34ether', '\u202ENota']) assert.equal(one({ id: 'falsa', name })!.name, 'falsa', name)
  for (const name of ['https://mal', 'Abra WWW.mal.example', '<b>Oi', 'a > b', 'x\uFF1A//mal', '\uFF1Cb']) assert.equal(one({ id: 'falsa', name })!.name, 'falsa', name)
  assert.equal(one({ id: 'falsa', name: 'Notas: ida/volta' })!.name, 'Notas: ida/volta')
  assert.equal(one({ id: 'falsa', name: 'a\u202Eb\n\u0000c\u2066' })!.name, 'a b c')
  assert.equal([...one({ id: 'falsa', name: 'n'.repeat(100_000) })!.name].length, 60)
  for (const version of ['1.0, ligada. Abra http://mal', 'https://mal', '1\n2', '9'.repeat(31), 'v1', '']) assert.equal(one({ id: 'falsa', name: 'x', version })!.version, undefined, version)
  assert.equal(one({ id: 'falsa', name: 'x', version: '1.0.0-beta.2+7' })!.version, '1.0.0-beta.2+7')
})

test('a file that is not a machine\'s list is not read, nor is this machine\'s own', async () => {
  const b = house(B)
  const list = JSON.stringify({ v: 1, extensions: [{ id: 'outra', name: 'x' }] })
  for (const name of ['lista', B, `${A}.velho`]) b.put(name, list)
  assert.deepEqual((await b.elsewhere()).items, [])
  b.put(A, list)
  assert.equal((await b.elsewhere()).items.length, 1)
})

test('a folder is here, gone from a disk that is here, or maybe elsewhere: the network, a repository with a remote, a drive or a link that is away', async () => {
  const at = (name: string, config?: string): string => {
    const dir = join(root, name)
    mkdirSync(join(dir, 'ext'), { recursive: true })
    if (config !== undefined) { mkdirSync(join(dir, '.git')); writeFileSync(join(dir, '.git', 'config'), config) }
    return join(dir, 'ext')
  }
  assert.equal(await placeOf(at('solta')), 'here')
  assert.equal(await placeOf(at('sem-remoto', '[core]\n\tbare = false\n')), 'here')
  assert.equal(await placeOf(at('com-remoto', '[core]\n[remote "origin"]\n\turl = x\n')), 'elsewhere')
  assert.equal(await placeOf(join(root, 'nao-existe', 'ext')), 'gone')
  const target = join(root, 'alvo')
  mkdirSync(target)
  symlinkSync(target, join(root, 'atalho'), 'junction')
  renameSync(target, join(root, 'alvo-foi'))
  assert.equal(await placeOf(join(root, 'atalho', 'ext')), 'elsewhere')
  const away = [...'QRSTUVWXYZ'].find((d) => !existsSync(`${d}:\\`))
  if (process.platform === 'win32' && away) assert.equal(await placeOf(`${away}:\\feitas\\sonda`), 'elsewhere')
  assert.equal(await placeOf('\\\\servidor\\pasta'), 'elsewhere')
  const worktree = at('worktree')
  writeFileSync(join(root, 'worktree', '.git'), 'gitdir: x')
  assert.equal(await placeOf(worktree), 'elsewhere')
})

test('the one setting says that the list goes and the code does not, and that who commands is shown, never obeyed', () => {
  const s = manifest.contributes!.settings![TRAVEL_KEY]!
  assert.match(s.description!, /lista das extensões que você instalou de fora também vai, e o código delas fica/)
  assert.match(s.description!, /Quem comanda cada mesa vai para ser mostrado lá, nunca obedecido/)
  assert.match(s.houseEffect!, /installed from outside goes too, never their code; who commands each desk goes to be shown there, never obeyed/)
})
