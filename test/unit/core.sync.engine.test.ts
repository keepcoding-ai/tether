import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { emptyDesk } from '../../app/renderer/layout.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import type { Profile } from '../../src/core/profile.ts'
import { createSyncEngine, FolderRefused, outsideExtensions, requestImport, type ApplyPlan, type SyncEngine, type Working } from '../../src/core/sync/engine.ts'
import { KEYRING_FILE, setPassphrase, unlockPassphrase } from '../../src/core/sync/keyring.ts'
import { memoryKeyStore, type KeyStore } from '../../src/core/sync/keystore.ts'
import { encodeKey, LOCKED_NOTE, newKey, type KeyRing } from '../../src/core/sync/seal.ts'
import { readPlaceMap, writePlaceMap } from '../../src/core/sync/places.ts'
import { SyncError, type PullConflict, type SyncProvider } from '../../src/core/sync/provider.ts'
import { addArrivals, ARRIVED_PATHS_MAX, type SyncedArrivals } from '../../src/core/synced-arrivals.ts'
import { createGitProvider } from '../../src/core/sync/providers/git.ts'
import { isUntouchedDesk } from '../../src/core/sync/first-meeting.ts'

let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-engine-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

// ---- files ------------------------------------------------------------------------------------------------------

/** Every file under `dir` ('/' separators), skipping `.git`. */
function scan(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string): void => {
    let entries
    try { entries = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name === '.git') continue
      const full = join(d, e.name)
      if (e.isDirectory()) walk(full)
      else out.set(relative(dir, full).split('\\').join('/'), readFileSync(full, 'utf8'))
    }
  }
  walk(dir)
  return out
}

function mtimes(dir: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const rel of scan(dir).keys()) out.set(rel, statSync(join(dir, ...rel.split('/'))).mtimeMs)
  return out
}

function put(dir: string, rel: string, text: string): void {
  const file = join(dir, ...rel.split('/'))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

// ---- an in-memory remote with a git-like provider over the folder ------------------------------------------------

interface Remote { files: Map<string, string>; version: number; commits: number }
const newRemote = (): Remote => ({ files: new Map(), version: 0, commits: 0 })

interface FakeProvider extends SyncProvider {
  calls: string[]
  active: number
  maxActive: number
  beforePush?: () => Promise<void> | void
  gate?: Promise<void>
}

function fakeProvider(dir: string, remote: Remote): FakeProvider {
  let synced = new Map<string, string>() // the folder as of the last pull/push
  let seen = -1 // remote version this machine merged
  let linked = false
  const enter = async (p: FakeProvider, name: string): Promise<void> => {
    p.calls.push(name)
    p.active++
    p.maxActive = Math.max(p.maxActive, p.active)
    await new Promise((r) => setTimeout(r, 2))
    if (p.gate) await p.gate
  }
  const p: FakeProvider = {
    kind: 'fake',
    calls: [],
    active: 0,
    maxActive: 0,
    async connect() {
      await enter(p, 'connect')
      linked = true
      p.active--
      return { remoteEmpty: remote.version === 0 }
    },
    async pull() {
      await enter(p, 'pull')
      try {
        const local = scan(dir)
        const changed: string[] = []
        const conflicts: PullConflict[] = []
        if (seen !== remote.version) {
          for (const path of new Set([...remote.files.keys(), ...synced.keys()])) {
            const theirs = remote.files.get(path)
            if (theirs === synced.get(path)) continue // the remote did not change it
            const mine = local.get(path)
            if (mine !== synced.get(path) && mine !== theirs) conflicts.push({ path, trashed: mine !== undefined })
            if (mine === theirs) continue
            if (theirs === undefined) rmSync(join(dir, ...path.split('/')), { force: true })
            else put(dir, path, theirs)
            changed.push(path)
          }
          synced = new Map(remote.files) // local changes that did not collide stay pending for the push
          seen = remote.version
        }
        return { changed: changed.sort(), conflicts }
      } finally { p.active-- }
    },
    async push() {
      await enter(p, 'push')
      try {
        if (p.beforePush) { const hook = p.beforePush; p.beforePush = undefined; await hook() }
        const local = scan(dir)
        const same = local.size === synced.size && [...local].every(([k, v]) => synced.get(k) === v)
        if (same && seen === remote.version) return { pushed: false }
        if (seen !== remote.version) return { pushed: false, reason: 'behind' as const }
        remote.files = new Map(local)
        remote.version++
        remote.commits++
        synced = new Map(local)
        seen = remote.version
        return { pushed: true }
      } finally { p.active-- }
    },
    async status() {
      return { connected: linked, dirty: 0, ahead: 0, behind: 0 }
    },
    async disconnect() { linked = false },
  }
  return p
}

// ---- a machine: folder, home, working files in memory ----------------------------------------------------------

interface Machine {
  name: string
  dir: string
  home: string
  user: string
  work: Working
  plans: ApplyPlan[]
  reads: number
  factory: Profile[]
  engine: SyncEngine
  provider: SyncProvider
}

function emptyWork(): Working {
  return { profiles: [], layout: { v: 4, desks: [], activeDesk: '' }, slots: [], settings: { theme: 'dark' }, keybindings: undefined }
}

/** The key every machine of a test shares unless the test gives its own store (paired machines). */
const PAIRED: KeyRing = { keys: [newKey()] }

function machine(name: string, makeProvider: (dir: string) => SyncProvider, work: Working = emptyWork(), keys: KeyStore = memoryKeyStore(PAIRED)): Machine {
  const base = join(root, `${name}-${++seq}`)
  const m = {
    name,
    dir: join(base, 'sync'),
    home: join(base, 'tether'),
    user: join(base, 'user'), // this machine's home dir
    work,
    plans: [] as ApplyPlan[],
    reads: 0,
    factory: [] as Profile[],
  } as Machine
  mkdirSync(m.dir, { recursive: true })
  m.provider = makeProvider(m.dir)
  let n = 0
  m.engine = createSyncEngine({
    dir: m.dir,
    home: m.home,
    provider: m.provider,
    keys,
    opts: { homedir: m.user, newUid: () => `${name}${++n}` },
    ports: {
      async read() { m.reads++; return structuredClone(m.work) },
      factoryProfiles: () => structuredClone(m.factory),
      async apply(plan) {
        assert.ok(Object.keys(plan).length > 0, 'apply called with an empty plan')
        m.plans.push(structuredClone(plan))
        if (plan.profiles) m.work.profiles = structuredClone(plan.profiles)
        if (plan.layout) m.work.layout = structuredClone(plan.layout)
        if (plan.settings) m.work.settings = structuredClone(plan.settings)
        if (plan.keybindings !== undefined) m.work.keybindings = structuredClone(plan.keybindings)
        if (plan.slots) {
          for (const r of plan.slots.rename) {
            const s = m.work.slots.find((x) => x.slotId === r.slotId)!
            if (r.name === undefined) delete s.name
            else s.name = r.name
          }
          m.work.slots.push(...structuredClone(plan.slots.create))
        }
      },
    },
  })
  return m
}

/** A path inside this machine's home dir (the built-in `home` place). */
const at = (m: Machine, ...segs: string[]): string => join(m.user, ...segs)

function terminal(slot: string, cwd: string): Record<string, unknown> {
  return { id: slot, contentComponent: 'terminal', params: { slotId: slot, hint: { kind: 'claude', cwd } }, title: slot }
}

function desk(id: string, name: string, panels: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    name,
    frames: {
      grid: { root: { type: 'leaf', data: { id: 'f1' } } },
      views: { f1: { grid: { root: { type: 'leaf', data: { views: Object.keys(panels) } } }, panels } },
    },
  }
}

function slot(id: string, cwd: string, name?: string): SlotMeta {
  return { v: 1, slotId: id, agent: 'claude', cwd, args: [], createdAt: '2026-11-23T10:00:00.000Z', ...(name ? { name } : {}) }
}

function profile(id: string, cwd?: string): Profile {
  return { id, name: id.toUpperCase(), agent: 'claude', args: ['--x'], ...(cwd ? { cwd } : {}) }
}

/** Machine A with one desk holding slot s1, and one profile; both inside its home dir. */
function seedA(m: Machine): void {
  m.work.layout = { v: 4, desks: [desk('desk-1', 'Mesa A', { s1: terminal('s1', at(m, 'work', 'proj')) })], activeDesk: 'desk-1' }
  m.work.slots = [slot('s1', at(m, 'work', 'proj'), 'Alfa'), slot('loose', at(m, 'work'))]
  m.work.profiles = [profile('main', at(m, 'work'))]
}

const deskNames = (m: Machine): string[] => (m.work.layout.desks as { name: string }[]).map((d) => d.name)

function assertNoAbsolutePaths(files: Map<string, string>): void {
  for (const [path, text] of files) {
    assert.doesNotMatch(text, /[A-Za-z]:[\\/]|"\/(?:Users|home|tmp|var|private)\//, `absolute path in ${path}`)
    assert.ok(!text.includes(root) && !text.includes(root.replaceAll('\\', '\\\\')), `machine folder in ${path}`)
  }
}

// ---- tests with the in-memory provider ---------------------------------------------------------------------------

describe('sync engine (in-memory provider)', () => {
  test('first sync exports one file per entity, persists the maps, and leaks no machine path', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    seedA(a)
    const r = await a.engine.connect()
    assert.equal(r.connect?.remoteEmpty, true)
    assert.equal(r.pushed, true)
    assert.deepEqual(r.written, ['desks/a1', 'layout/order', 'profiles.meta/order', 'profiles/main', 'settings/settings', 'slots/s1'])
    assert.deepEqual([...remote.files.keys()].sort(), r.written.map((k) => `${k}.json`))
    assert.equal(remote.files.has('slots/loose.json'), false, 'a slot on no desk stays')
    assertNoAbsolutePaths(remote.files)
    assert.deepEqual(JSON.parse(readFileSync(join(a.home, 'desk-ids.json'), 'utf8')).ids, { 'desk-1': 'a1' })
    assert.ok(existsSync(join(a.home, 'sync-state.json')))
    assert.equal(a.plans.length, 0)
  })

  test('idempotent: a second sync rewrites nothing, applies nothing, commits nothing', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    seedA(a)
    await a.engine.connect()
    await b.engine.connect() // b receives (an import happened, so the base went through the import path)
    for (const m of [a, b]) {
      await m.engine.sync()
      const commits = remote.commits
      const plans = m.plans.length
      const before = mtimes(m.dir)
      const stateBefore = readFileSync(join(m.home, 'sync-state.json'), 'utf8')
      await new Promise((r) => setTimeout(r, 20))
      const r = await m.engine.sync()
      assert.deepEqual(r.written, [], `${m.name} wrote`)
      assert.deepEqual(r.removed, [])
      assert.equal(r.pushed, false)
      assert.deepEqual(r.pulled, [])
      assert.equal(m.plans.length, plans, `${m.name} applied`)
      assert.equal(remote.commits, commits, `${m.name} committed`)
      assert.deepEqual(mtimes(m.dir), before)
      assert.equal(readFileSync(join(m.home, 'sync-state.json'), 'utf8'), stateBefore)
    }
  })

  test('two machines: B receives desk, slot and profile; B renames, A sees it', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    seedA(a)
    b.work.settings = { theme: 'light', window: { x: 1 } }
    await a.engine.connect()
    const rb = await b.engine.connect()
    assert.equal(rb.connect?.remoteEmpty, false)
    assert.deepEqual(rb.applied, { profiles: true, layout: true, slots: true, settings: true, keybindings: false, habits: false })
    assert.deepEqual(deskNames(b), ['Mesa A'])
    assert.deepEqual(rb.arrivedDesks, ['desk-1'])
    assert.equal(b.work.profiles[0]?.cwd, at(b, 'work'))
    assert.deepEqual(b.work.slots.map((s) => [s.slotId, s.cwd, s.name]), [['s1', at(b, 'work', 'proj'), 'Alfa']])
    assert.deepEqual(b.work.settings, { theme: 'dark', window: { x: 1 } }, 'the persistent wins; the window stays')

    ;(b.work.layout.desks as { name: string }[])[0]!.name = 'Mesa B'
    const r2 = await b.engine.sync()
    assert.deepEqual(r2.written, ['desks/a1'])
    assert.equal(r2.pushed, true)
    const ra = await a.engine.sync()
    assert.deepEqual(ra.pulled, ['desks/a1.json'])
    assert.deepEqual(deskNames(a), ['Mesa B'])
    assert.deepEqual(ra.applied, { profiles: false, layout: true, slots: false, settings: false, keybindings: false, habits: false })
    assert.equal((a.work.layout.desks as { id: string }[])[0]!.id, 'desk-1', 'the local id stays')
  })

  test('a local keybindings edit made after the export survives an import of the older folder copy', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    seedA(a)
    a.work.keybindings = [{ key: 'ctrl+k', command: 'old' }]
    await a.engine.connect()
    await b.engine.connect()
    assert.deepEqual(b.work.keybindings, [{ key: 'ctrl+k', command: 'old' }])

    // A pushes a newer version; B edits locally before importing it.
    a.work.keybindings = [{ key: 'ctrl+k', command: 'fromA' }]
    await a.engine.sync()
    await b.provider.pull() // the folder now holds A's version
    b.work.keybindings = [{ key: 'ctrl+j', command: 'mine' }] // edited after B's last export
    await b.engine.importAll()
    assert.deepEqual(b.work.keybindings, [{ key: 'ctrl+j', command: 'mine' }], 'the unsent local edit wins')
    await b.engine.sync()
    const text = readFileSync(join(b.dir, 'settings', 'keybindings.json'), 'utf8')
    assert.match(text, /mine/, 'and it is exported on the next cycle')
  })

  test('a removal propagates: profile and desk gone on A disappear on B', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    seedA(a)
    a.work.profiles.push(profile('extra'))
    ;(a.work.layout.desks as unknown[]).push(desk('desk-2', 'Mesa 2', {}))
    await a.engine.connect()
    await b.engine.connect()
    assert.deepEqual(b.work.profiles.map((p) => p.id), ['main', 'extra'])
    assert.deepEqual(deskNames(b), ['Mesa A', 'Mesa 2'])

    a.work.profiles = a.work.profiles.filter((p) => p.id !== 'extra')
    a.work.layout.desks = (a.work.layout.desks as { id: string }[]).filter((d) => d.id !== 'desk-2')
    const ra = await a.engine.sync()
    assert.deepEqual(ra.removed, ['desks/a2', 'profiles/extra'])
    assert.ok(!remote.files.has('desks/a2.json') && !remote.files.has('profiles/extra.json'))
    const rb = await b.engine.sync()
    assert.deepEqual(b.work.profiles.map((p) => p.id), ['main'])
    assert.deepEqual(deskNames(b), ['Mesa A'])
    assert.equal(rb.removedDesks.length, 1)
    assert.equal(existsSync(join(b.dir, 'desks', 'a2.json')), false)
  })

  test('ext/ and anything outside the owned collections is never touched', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    seedA(a)
    put(a.dir, 'ext/browser/state.json', '{"keep":true}\n')
    put(a.dir, 'notes.txt', 'mine\n')
    await a.engine.connect()
    a.work.profiles = []
    a.work.layout.desks = []
    a.work.slots = []
    const r = await a.engine.sync()
    assert.deepEqual(r.removed, ['desks/a1', 'profiles/main', 'slots/s1'])
    assert.equal(readFileSync(join(a.dir, 'ext', 'browser', 'state.json'), 'utf8'), '{"keep":true}\n')
    assert.equal(readFileSync(join(a.dir, 'notes.txt'), 'utf8'), 'mine\n')
    assert.ok(remote.files.has('ext/browser/state.json'))
  })

  test('an arrangement that is not v4 leaves desks, layout and slots alone', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    seedA(a)
    await a.engine.connect()
    a.work.layout = { v: 3 }
    const r = await a.engine.sync()
    assert.deepEqual(r.removed, [])
    assert.ok(r.skipped.includes('layout'))
    assert.ok(existsSync(join(a.dir, 'desks', 'a1.json')) && existsSync(join(a.dir, 'slots', 's1.json')))
  })

  test('a slot whose place is unmapped stays pending, is not created, and its entity is not deleted', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    const proj = join(root, `outside-${++seq}`, 'proj') // outside A's home dir: travels under its own place
    a.work.layout = { v: 4, desks: [desk('desk-1', 'Mesa', { s9: terminal('s9', proj) })], activeDesk: 'desk-1' }
    a.work.slots = [slot('s9', proj)]
    await a.engine.connect()
    assert.deepEqual(Object.keys(readPlaceMap(a.home)), ['proj'])

    const rb = await b.engine.connect()
    assert.deepEqual(rb.pending, [{ slotId: 's9', place: 'proj' }])
    assert.deepEqual(rb.unmappedPlaces, ['proj'])
    assert.equal(b.work.slots.length, 0)
    assert.equal(b.plans[0]?.slots, undefined)
    assert.deepEqual(rb.born, [])

    const again = await b.engine.sync()
    assert.deepEqual(again.removed, [])
    assert.ok(existsSync(join(b.dir, 'slots', 's9.json')))
    assert.ok(remote.files.has('slots/s9.json'))
    assert.ok(remote.files.get('desks/a1.json')!.includes('"place": "proj"'), 'the pane keeps its place in the remote')

    const there = join(root, `b-proj-${++seq}`)
    writePlaceMap(b.home, { proj: there })
    const im = await b.engine.importAll()
    assert.deepEqual(im.pending, [])
    assert.deepEqual(im.born, ['s9'], 'it left the waiting list by being created')
    assert.deepEqual(b.work.slots.map((s) => [s.slotId, s.cwd]), [['s9', there]])
    const last = await b.engine.sync()
    assert.deepEqual([last.written, last.removed, last.pushed], [[], [], false])
    assert.deepEqual(last.born, [], 'a birth is told once')
    a.work.slots[0]!.name = 'Outro'
    await a.engine.sync()
    const renamed = await b.engine.sync()
    assert.deepEqual([renamed.applied.slots, renamed.born], [true, []], 'a rename is not a birth')
  })

  test('giveFolder: the place gets the folder, every slot that waited for it is born, and what was here is not rewritten', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    const proj = join(root, `outside-${++seq}`, 'proj')
    const homeOf = (id: string): string => (JSON.parse(readFileSync(join(b.dir, 'slots', `${id}.json`), 'utf8')) as { cwd: { place: string } }).cwd.place
    a.work.slots = [slot('s7', at(a, 'obra')), slot('s8', proj), slot('s9', join(proj, 'sub'))]
    a.work.layout = { v: 4, desks: [desk('desk-1', 'Mesa', Object.fromEntries(a.work.slots.map((s) => [s.slotId, terminal(s.slotId, s.cwd)])))], activeDesk: 'desk-1' }
    await a.engine.connect()
    await b.engine.connect()
    const again = await b.engine.sync()
    assert.deepEqual(again.pending.map((p) => p.slotId), ['s8', 's9'], 'a cycle with nothing to import still says who waits')

    const obra = at(b, 'obra')
    mkdirSync(obra, { recursive: true })
    const refused = (code: string) => (e: unknown): boolean => e instanceof FolderRefused && e.code === code
    await assert.rejects(b.engine.giveFolder('s7', obra), refused('not-waiting'))
    await assert.rejects(b.engine.giveFolder('s9', obra), refused('not-inside'))
    await assert.rejects(b.engine.giveFolder('s8', join(obra, 'x')), refused('no-folder'))
    await assert.rejects(b.engine.giveFolder('s8', at(b, '')), refused('home'))
    assert.deepEqual(readPlaceMap(b.home), {}, 'a refusal changes nothing')

    // The folder is one B already uses under its home: s7 keeps travelling as home.
    mkdirSync(join(obra, 'sub'))
    const r = await b.engine.giveFolder('s9', join(obra, 'sub')) // the pane's own folder: the place is the one above
    assert.deepEqual([r.born, r.pending], [['s8', 's9'], []])
    assert.deepEqual(readPlaceMap(b.home), { proj: obra })
    assert.deepEqual(b.work.slots.map((s) => [s.slotId, s.cwd]), [['s7', obra], ['s8', obra], ['s9', join(obra, 'sub')]])
    const after = await b.engine.sync()
    assert.deepEqual([after.written, after.removed, after.pending], [[], [], []])
    assert.equal(homeOf('s7'), 'home')
    assert.equal(homeOf('s8'), 'proj')
    await a.engine.sync()
    assert.deepEqual(a.work.slots.map((s) => s.cwd), [at(a, 'obra'), proj, join(proj, 'sub')])
  })

  test('a waiting slot that leaves without being created is not born; one found created by an import cut short is', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    const proj = join(root, `outside-${++seq}`, 'proj')
    a.work.layout = { v: 4, desks: [desk('desk-1', 'Mesa', { s8: terminal('s8', proj), s9: terminal('s9', proj) })], activeDesk: 'desk-1' }
    a.work.slots = [slot('s8', proj), slot('s9', proj)]
    await a.engine.connect()
    assert.equal((await b.engine.connect()).pending.length, 2)
    b.work.slots.push(slot('s8', at(b, 'proj')))
    assert.deepEqual((await b.engine.sync()).born, ['s8'])
    a.work.layout = { v: 4, desks: [desk('desk-1', 'Mesa', {})], activeDesk: 'desk-1' }
    a.work.slots = []
    await a.engine.sync()
    const gone = await b.engine.sync()
    assert.deepEqual([gone.pending, gone.born], [[], []])
  })

  test('behind: the push retries after a pull and lands the other machine\'s change too', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    seedA(a)
    await a.engine.connect()
    await b.engine.connect()
    ;(a.work.layout.desks as { name: string }[])[0]!.name = 'Nome A'
    b.work.profiles.push(profile('from-b'))
    const pa = a.provider as FakeProvider
    pa.beforePush = async () => { await b.engine.sync() } // B lands first, between A's pull and A's push
    pa.calls.length = 0
    const r = await a.engine.sync()
    assert.equal(r.pushed, true)
    assert.equal(r.behind, false)
    assert.deepEqual(pa.calls, ['pull', 'push', 'pull', 'push'])
    assert.ok(r.pulled.includes('profiles/from-b.json'))
    assert.ok(r.applied.profiles)
    assert.deepEqual(a.work.profiles.map((p) => p.id), ['main', 'from-b'])
    await b.engine.sync()
    assert.deepEqual(deskNames(b), ['Nome A'])
  })

  test('behind forever: gives up after three retries and says so', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    seedA(a)
    await a.engine.connect()
    a.work.profiles.push(profile('more'))
    const pa = a.provider as FakeProvider
    const realPush = pa.push
    pa.push = async () => { pa.calls.push('push'); return { pushed: false, reason: 'behind' } }
    pa.calls.length = 0
    const r = await a.engine.sync()
    assert.deepEqual([r.pushed, r.behind], [false, true])
    assert.equal(pa.calls.filter((c) => c === 'push').length, 4)
    pa.push = realPush
  })

  test('concurrent calls run one at a time; syncs asked while one waits join it', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    seedA(a)
    await a.engine.connect()
    const pa = a.provider as FakeProvider
    pa.calls.length = 0
    pa.maxActive = 0

    const [x, y, z] = [a.engine.sync(), a.engine.sync(), a.engine.sync()]
    assert.equal(x, y)
    assert.equal(y, z)
    await x
    assert.deepEqual(pa.calls, ['pull', 'push'])

    pa.calls.length = 0
    let open!: () => void
    pa.gate = new Promise((r) => { open = r })
    const first = a.engine.sync()
    while (pa.calls.length === 0) await new Promise((r) => setTimeout(r, 1)) // the first sync is inside pull
    const second = a.engine.sync()
    const third = a.engine.sync()
    const exp = a.engine.exportAll()
    assert.notEqual(first, second)
    assert.equal(second, third)
    pa.gate = undefined
    open()
    await Promise.all([first, second, third, exp])
    assert.deepEqual(pa.calls, ['pull', 'push', 'pull', 'push'])
    assert.equal(pa.maxActive, 1)
  })

  test('a failed apply is retried on the next sync even with nothing new in the remote', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    seedA(a)
    await a.engine.connect()
    let fail = true
    const b = machine('b', (d) => fakeProvider(d, remote))
    const engineB = createSyncEngine({
      dir: b.dir, home: b.home, provider: b.provider, opts: { homedir: b.user },
      ports: {
        read: async () => structuredClone(b.work),
        apply: async (plan) => { if (fail) throw new Error('disk full'); b.plans.push(plan); if (plan.layout) b.work.layout = plan.layout },
      },
    })
    await assert.rejects(engineB.connect(), /disk full/)
    fail = false
    const r = await engineB.sync()
    assert.deepEqual(r.pulled, [])
    assert.ok(r.applied.layout)
    assert.deepEqual(deskNames(b), ['Mesa A'])
  })
})

describe('sync engine: what arrived for the extensions', () => {
  /** A machine whose hook records what it is told, and the remote's files changed by "another machine". */
  function listening() {
    const remote = newRemote()
    const told: SyncedArrivals[] = []
    const m = machine('m', (d) => fakeProvider(d, remote))
    const hook = { fail: false }
    const start = (provider: SyncProvider = m.provider): SyncEngine => createSyncEngine({
      dir: m.dir, home: m.home, provider, keys: memoryKeyStore(PAIRED), opts: { homedir: m.user },
      ports: { read: async () => structuredClone(m.work), apply: async () => {} },
      onArrived: async (a) => { (m.provider as FakeProvider).calls.push('told'); if (hook.fail) throw new Error('no one there'); told.push(a) },
    })
    const theirs = (files: Record<string, string | undefined>): void => {
      for (const [path, text] of Object.entries(files)) { if (text === undefined) remote.files.delete(path); else remote.files.set(path, text) }
      remote.version++
    }
    const calls = (): string[] => (m.provider as FakeProvider).calls.splice(0)
    return { m, told, hook, start, theirs, calls }
  }

  test('added, changed, removed and in conflict: told once, by extension, between the pull and the push', async () => {
    const h = listening()
    const engine = h.start()
    h.theirs({ 'extensions/issues/a.json': '1', 'extensions/issues/r/b.json': '1', 'extensions/issues/c.json': '1', 'extensions/note/n.md': '1' })
    await engine.connect()
    assert.deepEqual(h.told.splice(0), [{ issues: ['a.json', 'c.json', 'r/b.json'], note: ['n.md'] }])
    assert.deepEqual(h.calls(), ['connect', 'pull', 'told', 'pull', 'push']) // the first look at the repository found nothing of the engine's own: a normal cycle follows
    put(h.m.dir, 'extensions/issues/c.json', 'mine')
    h.theirs({ 'extensions/issues/a.json': undefined, 'extensions/issues/r/b.json': '2', 'extensions/issues/c.json': 'theirs', 'extensions/issues/new.json': '1', 'settings/other.json': '{}' })
    assert.deepEqual((await engine.sync()).conflicts, [{ path: 'extensions/issues/c.json', trashed: true }])
    assert.deepEqual(h.told.splice(0), [{ issues: ['a.json', 'c.json', 'new.json', 'r/b.json'] }])
    put(h.m.dir, 'extensions/issues/own.json', 'mine') // only sent: nothing arrived
    await engine.sync()
    assert.deepEqual(h.told, [])
  })

  test('not taken: the sync goes on, and the next one tells it again with what else arrived', async () => {
    const h = listening()
    h.hook.fail = true
    h.theirs({ 'extensions/issues/a.json': '1' })
    await h.start().connect()
    h.theirs({ 'extensions/issues/b.json': '1' })
    await h.start().sync()
    h.hook.fail = false
    await h.start().sync() // another process, nothing new in the remote
    assert.deepEqual(h.told.splice(0), [{ issues: ['a.json', 'b.json'] }])
    await h.start().sync()
    assert.deepEqual(h.told, [])
  })

  test('a pull cut short after its merge: the next sync says everything may have changed; one that never reached the remote says nothing', async () => {
    const h = listening()
    await h.start().connect()
    const failing = (error: Error, merge: boolean): SyncProvider => ({ ...h.m.provider, pull: async () => { if (merge) await h.m.provider.pull(); throw error } })
    await assert.rejects(h.start(failing(new SyncError('network', 'offline'), false)).sync())
    await h.start().sync()
    assert.deepEqual(h.told, [])
    h.theirs({ 'extensions/issues/a.json': '1' })
    await assert.rejects(h.start(failing(new Error('died'), true)).sync())
    await assert.rejects(h.start(failing(new SyncError('network', 'offline'), false)).sync())
    await h.start().sync()
    assert.deepEqual(h.told.splice(0), ['all'])
    await h.start().sync()
    assert.deepEqual(h.told, [])
  })

  test('the first meeting of a new machine with a repository hands it the extensions\' files, and the arrivals outlive an import cut short', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    seedA(a)
    put(a.dir, 'extensions/issues/r/a.json', '1')
    await a.engine.connect()
    const b = machine('b', (d) => fakeProvider(d, remote))
    const told: SyncedArrivals[] = []
    let taking = false
    let failing = true
    const start = (): SyncEngine => createSyncEngine({
      dir: b.dir, home: b.home, provider: b.provider, keys: memoryKeyStore(PAIRED), opts: { homedir: b.user },
      ports: { read: async () => structuredClone(b.work), apply: async (plan) => { if (failing) throw new Error('disk full'); if (plan.layout) b.work.layout = plan.layout } },
      onArrived: async (x) => { if (!taking) throw new Error('no tetherd'); told.push(x) },
    })
    await assert.rejects(start().connect(), /disk full/)
    failing = false
    await start().sync() // imports: the state is written whole again
    assert.deepEqual(deskNames(b), ['Mesa A'])
    taking = true
    await start().sync()
    assert.deepEqual(told, [{ issues: ['r/a.json'] }])

    // And with a tetherd from the start: in the same cycle.
    const c = machine('c', (d) => fakeProvider(d, remote))
    const toldC: SyncedArrivals[] = []
    await createSyncEngine({
      dir: c.dir, home: c.home, provider: c.provider, keys: memoryKeyStore(PAIRED), opts: { homedir: c.user },
      ports: { read: async () => structuredClone(c.work), apply: async () => {} }, onArrived: async (x) => { toldC.push(x) },
    }).connect()
    assert.deepEqual(toldC, [{ issues: ['r/a.json'] }])
    assert.equal(told.length, 1)
  })

  test('a pull cut short after its merge: the next sync imports what it left in the folder', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    seedA(a)
    await a.engine.connect()
    await b.engine.connect()
    a.work.layout.desks = [desk('desk-1', 'Obra', { s1: terminal('s1', at(a, 'work', 'proj')) })]
    await a.engine.sync()
    const pull = b.provider.pull
    b.provider.pull = async () => { await pull(); throw Object.assign(new SyncError('network', 'git hung'), { merging: true }) }
    await assert.rejects(b.engine.sync())
    assert.deepEqual(deskNames(b), ['Mesa A'])
    b.provider.pull = pull
    const r = await b.engine.sync()
    assert.deepEqual(r.pulled, [])
    assert.deepEqual(deskNames(b), ['Obra'])
  })

  test('too many paths of one extension: it is told to read everything, the others keep their list', () => {
    const many = Array.from({ length: ARRIVED_PATHS_MAX + 1 }, (_, i) => `extensions/issues/${i}.json`)
    const all = addArrivals(undefined, [...many, 'extensions/note/n.md', 'extensions/stray', 'desks/a1.json'])
    assert.deepEqual(all, { issues: 'all', note: ['n.md'] })
    assert.deepEqual(addArrivals(all, ['extensions/issues/x.json', 'extensions/note/m.md']), { issues: 'all', note: ['m.md', 'n.md'] })
    assert.equal((addArrivals(undefined, many.slice(1)) as Record<string, string[]>).issues!.length, ARRIVED_PATHS_MAX)
    assert.equal(addArrivals(undefined, ['desks/a1.json']), undefined)
  })
})

// ---- a machine that never synced meets a repository -----------------------------------------------------------------

describe('sync engine: the first meeting of a machine and a repository', () => {
  const FACTORY: Profile[] = [
    { id: 'claude', name: 'Claude', agent: 'claude', args: [], default: true },
    { id: 'powershell', name: 'PowerShell', agent: 'shell', args: [], shell: { command: 'C:\\Program Files\\pwsh.exe', args: ['-NoLogo'] }, default: true },
  ]
  /** What the app leaves on disk by itself: one empty desk, the factory profiles, no choice of settings. */
  function fresh(m: Machine): void {
    m.factory = FACTORY
    m.work = { profiles: structuredClone(FACTORY), layout: { v: 4, desks: [emptyDesk()], activeDesk: 'desk-1', deskSeq: 1, workspace: { pinned: [] } } as unknown as Working['layout'], slots: [], settings: { window: { x: 1 } }, keybindings: undefined, habits: {} }
  }
  const pair = async (): Promise<{ remote: Remote; a: Machine; b: Machine }> => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    fresh(a)
    seedA(a)
    a.work.layout.workspace = { pinned: [] }
    a.work.settings = { theme: 'dark', terminal: { fontSize: 14 } }
    await a.engine.connect()
    fresh(b)
    return { remote, a, b }
  }

  test('only what the app creates by itself: it takes the repository, with no conflict, no extra desk and nothing sent', async () => {
    const { remote, a, b } = await pair()
    const before = new Map(remote.files)
    const r = await b.engine.connect()
    assert.deepEqual(r.conflicts, [])
    assert.deepEqual([r.written, r.removed, r.pushed], [[], [], false])
    assert.deepEqual(deskNames(b), ['Mesa A'])
    assert.equal(b.work.layout.activeDesk, (b.work.layout.desks as { id: string }[])[0]!.id)
    assert.deepEqual(b.work.profiles.map((p) => p.id), ['main'])
    assert.deepEqual(b.work.settings, { theme: 'dark', terminal: { fontSize: 14 }, window: { x: 1 } })
    const again = await b.engine.sync()
    assert.deepEqual([again.written, again.pushed], [[], false], 'nor in the next sync')
    assert.deepEqual(remote.files, before)
    await a.engine.sync()
    assert.deepEqual(deskNames(a), ['Mesa A'])
  })

  test('an import cut short does not send the factory things in the next sync', async () => {
    const { remote, b } = await pair()
    const before = new Map(remote.files)
    const push = b.plans.push
    b.plans.push = () => { throw new Error('disk full') }
    await assert.rejects(b.engine.connect(), /disk full/)
    b.plans.push = push
    const r = await b.engine.sync()
    assert.deepEqual([r.written, r.conflicts], [[], []])
    assert.deepEqual(deskNames(b), ['Mesa A'])
    assert.deepEqual(remote.files, before)
  })

  test('what the person made there stays and is sent: pane, named desk, profile, setting, shortcut; the untouched desk is left out', async () => {
    const { a, b } = await pair()
    a.work.keybindings = [{ key: 'ctrl+k', command: 'a' }]
    await a.engine.sync()
    b.work.layout.desks = [emptyDesk(), { ...emptyDesk('desk-2', 'Obra') }, desk('desk-3', 'Mesa 2', { s9: terminal('s9', at(b, 'x')) })]
    b.work.layout.deskSeq = 3
    b.work.slots = [{ ...slot('s9', at(b, 'x')), profileId: 'claude' }]
    b.work.profiles.push(profile('mine'))
    b.work.settings = { terminal: { cursor: 'bar' }, ui: { zoom: 2 } }
    b.work.keybindings = [{ key: 'ctrl+j', command: 'b' }]
    const r = await b.engine.connect()
    assert.deepEqual(r.conflicts, [])
    assert.equal(r.pushed, true)
    const settings = { theme: 'dark', terminal: { fontSize: 14, cursor: 'bar' }, ui: { zoom: 2 } }
    await a.engine.sync()
    for (const m of [a, b]) {
      assert.deepEqual(deskNames(m), ['Mesa A', 'Obra', 'Mesa 2'], m.name)
      assert.deepEqual(m.work.slots.map((s) => s.slotId).filter((id) => id !== 'loose').sort(), ['s1', 's9'])
      assert.deepEqual(m.work.profiles.map((p) => p.id), ['main', 'claude', 'mine'], 'a factory profile goes only with the pane that uses it')
      assert.deepEqual(m.work.settings, settings)
      assert.deepEqual(m.work.keybindings, [{ key: 'ctrl+k', command: 'a' }, { key: 'ctrl+j', command: 'b' }])
    }
  })

  test('the same thing set differently on both: the repository wins, the local one is in the trash and the report says so', async () => {
    const { b } = await pair()
    b.work.settings = { theme: 'light', ui: { zoom: 2 } }
    const r = await b.engine.connect()
    assert.deepEqual(r.conflicts, [{ path: 'settings/settings.json', trashed: true }])
    assert.deepEqual(b.work.settings, { theme: 'dark', terminal: { fontSize: 14 }, ui: { zoom: 2 } })
    const kept = [...scan(join(b.home, 'sync-trash'))]
    assert.equal(kept.length, 1)
    assert.match(kept[0]![0], /\/settings\/settings\.json$/)
    assert.equal(JSON.parse(kept[0]![1]).theme, 'light')
  })

  test('a factory profile the person changed wins over the untouched one of the repository', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    fresh(a)
    await a.engine.connect()
    fresh(b)
    b.work.profiles[0]!.name = 'Meu Claude'
    const r = await b.engine.connect()
    assert.deepEqual(r.conflicts, [])
    await a.engine.sync()
    for (const m of [a, b]) assert.equal(m.work.profiles.find((p) => p.id === 'claude')?.name, 'Meu Claude')
  })

  test('the first machine in an empty repository sends everything, its untouched desk and factory profiles included', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    fresh(a)
    const r = await a.engine.connect()
    assert.equal(r.pushed, true)
    assert.deepEqual([...remote.files.keys()].sort(), ['desks/a1.json', 'layout/order.json', 'layout/workspace.json', 'profiles.meta/order.json', 'profiles/claude.json', 'profiles/powershell.json', 'settings/settings.json'])
    assert.equal(a.plans.length, 0)
  })

  test('an untouched desk is the one the app makes, and nothing the person did to it', () => {
    const d = emptyDesk() as unknown as Record<string, unknown>
    const views = { 'frame-1': { grid: { root: { type: 'branch', data: [] } }, panels: {} } }
    assert.equal(isUntouchedDesk(d), true)
    assert.equal(isUntouchedDesk({ ...d, pads: {}, frames: { ...(d.frames as object), views } }), true, 'as the app saves it')
    const leaf = { type: 'leaf', data: { id: 'f' } }
    for (const [what, x] of Object.entries({
      name: { ...d, name: 'Obra' }, colour: { ...d, color: 'red' }, pad: { ...d, pads: { notes: { text: 'x' } } }, agent: { ...d, agent: true },
      arrangement: { ...d, padArrangement: {} }, frames: { ...d, frames: { grid: { root: { type: 'branch', data: [leaf, leaf] } }, views: {} } },
      pane: desk('desk-1', 'Mesa 1', { s1: terminal('s1', 'C:\\x') }),
    })) assert.equal(isUntouchedDesk(x), false, what)
  })
})

// ---- end to end with git and a local bare remote -----------------------------------------------------------------

describe('sync engine (git provider, bare remote)', () => {
  test('A creates, B connects and receives, B renames, A sees; no absolute path in the bare', async () => {
    const bare = join(root, `remote-${++seq}.git`)
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
    const gitFor = (name: string) => (dir: string) =>
      createGitProvider({ dir, url: bare, trashDir: join(dirname(dir), 'trash'), machine: name, now: () => Date.UTC(2026, 10, 23) })
    const a = machine('a', gitFor('a'))
    const b = machine('b', gitFor('b'))
    seedA(a)

    const ra = await a.engine.connect()
    assert.deepEqual([ra.connect?.remoteEmpty, ra.pushed], [true, true])

    const rb = await b.engine.connect()
    assert.equal(rb.connect?.remoteEmpty, false)
    assert.deepEqual(deskNames(b), ['Mesa A'])
    assert.deepEqual(b.work.profiles.map((p) => [p.id, p.cwd]), [['main', at(b, 'work')]])
    assert.deepEqual(b.work.slots.map((s) => s.slotId), ['s1'])

    ;(b.work.layout.desks as { name: string }[])[0]!.name = 'Renomeada em B'
    const rb2 = await b.engine.sync()
    assert.equal(rb2.pushed, true)
    const ra2 = await a.engine.sync()
    assert.deepEqual(ra2.pulled, ['desks/a1.json'])
    assert.deepEqual(deskNames(a), ['Renomeada em B'])

    const log = (): string => execFileSync('git', ['--git-dir', bare, 'rev-list', '--count', 'main'], { encoding: 'utf8' }).trim()
    const commits = log()
    const again = await a.engine.sync()
    assert.deepEqual([again.written, again.pushed, log()], [[], false, commits])

    const names = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).split('\n').filter(Boolean)
    const files = new Map(names.map((n) => [n, execFileSync('git', ['--git-dir', bare, 'show', `main:${n}`], { encoding: 'utf8' })]))
    assert.ok(files.size >= 6)
    assertNoAbsolutePaths(files)
  })
})

// ---- sealed fields ---------------------------------------------------------------------------------------------------

const MAGIC = 'https://mail.example.test/login?token=magic-link-0123456789'
const MAIL_TITLE = 'Entrar - Correio da pessoa'

function browserTab(id: string, url = MAGIC, title = MAIL_TITLE): Record<string, unknown> {
  return { id, contentComponent: 'browser-web', tabComponent: 'browser-web-tab', title, params: { tabId: `tab-${id}`, ownerSlotId: 's1', url, title } }
}

/** Machine A with one desk holding a terminal and a browser tab. */
function seedTabs(m: Machine): void {
  seedA(m)
  m.work.layout = { v: 4, desks: [desk('desk-1', 'Mesa A', { s1: terminal('s1', at(m, 'work', 'proj')), w1: browserTab('w1') })], activeDesk: 'desk-1' }
}

const paneOf = (m: Machine, id: string): Record<string, any> => (m.work.layout.desks as any[])[0].frames.views.f1.panels[id]

function keyForms(ring: KeyRing): string[] {
  return ring.keys.flatMap((k) => [encodeKey(k), k.bytes.toString('hex'), k.bytes.toString('base64'), k.bytes.toString('base64url')])
}

/** A store whose load always fails (no DPAPI, a locked Keychain…). */
const brokenStore = (): KeyStore => ({ where: 'teste', load: async () => { throw new Error('o cofre do sistema não respondeu') }, save: async () => { throw new Error('não') }, warning: () => undefined })

describe('sync engine: sealed fields', () => {
  test('(c, e) the tab address and titles reach the remote only sealed; a machine with the key gets them back; the key is nowhere in the folder or the report', async () => {
    const remote = newRemote()
    const ring: KeyRing = { keys: [newKey()] }
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore(ring))
    const b = machine('b', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore(ring))
    seedTabs(a)
    const ra = await a.engine.connect()
    const deskFile = remote.files.get('desks/a1.json')!
    assert.ok(deskFile.includes('enc:v1:'))
    for (const plain of ['magic-link', 'mail.example.test', 'Correio']) assert.ok(![...remote.files.values()].some((t) => t.includes(plain)), plain)
    assert.ok(deskFile.includes('"tabId": "tab-w1"') || deskFile.includes('"tabId":"tab-w1"'), 'ids stay readable')
    const rb = await b.engine.connect()
    assert.equal(paneOf(b, 'w1').params.url, MAGIC)
    assert.equal(paneOf(b, 'w1').params.title, MAIL_TITLE)
    assert.equal(paneOf(b, 'w1').title, MAIL_TITLE)
    assert.deepEqual(rb.locked, [])
    for (const form of keyForms(ring)) {
      for (const [path, text] of [...remote.files, ...scan(a.home), ...scan(b.home)]) assert.ok(!text.includes(form), `key in ${path}`)
      assert.ok(!JSON.stringify(ra).includes(form) && !JSON.stringify(rb).includes(form), 'key in a report')
    }
    // nothing new: the ciphertext is reused, nothing is rewritten nor committed
    const commits = remote.commits
    const again = await a.engine.sync()
    assert.deepEqual(again.written, [])
    assert.equal(remote.commits, commits)
    assert.equal(remote.files.get('desks/a1.json'), deskFile)
  })

  test('(c) a machine without the key: the desk arrives whole, the tab without address and with the note; its syncs send the ciphertext back unchanged', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore({ keys: [newKey()] }))
    const c = machine('c', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore())
    seedTabs(a)
    await a.engine.connect()
    const deskFile = remote.files.get('desks/a1.json')!
    const rc = await c.engine.connect()
    assert.deepEqual(deskNames(c), ['Mesa A'])
    assert.equal(paneOf(c, 's1').params.slotId, 's1')
    assert.equal(paneOf(c, 'w1').params.url, undefined)
    assert.equal(paneOf(c, 'w1').params.title, LOCKED_NOTE)
    assert.equal(paneOf(c, 'w1').title, LOCKED_NOTE)
    assert.deepEqual(rc.locked.filter((l) => l.path.startsWith('desks/')).map((l) => `${l.reason} ${l.path}`), [
      'no-key desks/a1/frames/views/f1/panels/w1/params/url', // secret-guard:allow
      'no-key desks/a1/frames/views/f1/panels/w1/params/title', // secret-guard:allow
      'no-key desks/a1/frames/views/f1/panels/w1/title', // secret-guard:allow
    ])
    c.work.settings = { theme: 'light' }
    await c.engine.sync()
    await c.engine.sync()
    assert.equal(remote.files.get('desks/a1.json'), deskFile, 'the ciphertext went back byte for byte')
    await a.engine.sync()
    assert.equal(paneOf(a, 'w1').params.url, MAGIC)
  })

  test('(d) a tampered ciphertext in the remote: the field is locked as bad, the rest of the sync goes on', async () => {
    const remote = newRemote()
    const ring: KeyRing = { keys: [newKey()] }
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore(ring))
    seedTabs(a)
    await a.engine.connect()
    const doc = JSON.parse(remote.files.get('desks/a1.json')!)
    const pane = doc.frames.views.f1.panels.w1
    const blob = Buffer.from(pane.params.url.slice(7), 'base64url')
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 0x01
    pane.params.url = `enc:v1:${blob.toString('base64url')}`
    remote.files.set('desks/a1.json', JSON.stringify(doc, null, 2) + '\n')
    remote.version++
    const b = machine('b', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore(ring))
    const rb = await b.engine.connect()
    assert.deepEqual(rb.locked, [{ path: 'desks/a1/frames/views/f1/panels/w1/params/url', reason: 'bad' }]) // secret-guard:allow
    assert.equal(paneOf(b, 'w1').params.title, MAIL_TITLE)
    assert.deepEqual(deskNames(b), ['Mesa A'])
  })

  test('no key store: the desk with a tab is held on the machine (nothing in clear goes out), the rest syncs, and it goes once a key is there', async () => {
    const remote = newRemote()
    const store = memoryKeyStore()
    let broken = true
    const keys: KeyStore = { where: 'teste', load: () => (broken ? brokenStore().load() : store.load()), save: (r) => store.save(r), warning: () => undefined }
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), keys)
    seedTabs(a)
    const r = await a.engine.connect()
    assert.deepEqual(r.held, ['desks/a1', 'profiles/main']) // the profile's args go sealed too
    assert.match(r.warnings.join('\n'), /ficaram nesta máquina: o cofre do sistema não respondeu/)
    assert.equal(remote.files.has('desks/a1.json'), false)
    assert.ok(remote.files.has('settings/settings.json') && remote.files.has('layout/order.json'))
    assert.ok(![...remote.files.values()].some((t) => t.includes('magic-link')))
    await a.engine.sync() // still broken: still held, never marked as sent
    assert.equal(remote.files.has('desks/a1.json'), false)
    broken = false
    // a new run (the CLI runs one engine per sync) finds the store working again
    const r2 = await createSyncEngine({ dir: a.dir, home: a.home, provider: a.provider, keys, opts: { homedir: a.user }, ports: { read: async () => structuredClone(a.work), apply: async () => undefined } }).sync()
    assert.deepEqual(r2.held, [])
    assert.ok(remote.files.get('desks/a1.json')!.includes('enc:v1:'))
  })

  test('an entity written in clear by an older tether is sealed in place on the next export', async () => {
    const remote = newRemote()
    const ring: KeyRing = { keys: [newKey()] }
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore(ring))
    seedTabs(a)
    await a.engine.connect()
    // what an older tether wrote: the same desk in clear, in the folder, with the base saying "unchanged here"
    const file = join(a.dir, 'desks', 'a1.json')
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    Object.assign(doc.frames.views.f1.panels.w1, browserTab('w1'))
    writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')
    const r = await a.engine.exportAll()
    assert.deepEqual(r.written, ['desks/a1'])
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes('magic-link') && text.includes('enc:v1:'))
  })
})

describe('sync engine: sealed args of profiles and slots', () => {
  const TOKEN_ARGS = ['--mcp-config', 'https://mcp.example.test/sse?token=args-secret-42']

  test('(c) profile and slot args reach the remote only sealed; a machine with the key gets them back; nothing new rewrites nothing', async () => {
    const remote = newRemote()
    const ring: KeyRing = { keys: [newKey()] }
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore(ring))
    const b = machine('b', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore(ring))
    seedA(a)
    a.work.profiles[0]!.args = [...TOKEN_ARGS]
    a.work.slots[0]!.args = [...TOKEN_ARGS]
    await a.engine.connect()
    const prof = JSON.parse(remote.files.get('profiles/main.json')!)
    const slotDoc = JSON.parse(remote.files.get('slots/s1.json')!)
    assert.ok(prof.args.startsWith('enc:v1:') && slotDoc.args.startsWith('enc:v1:'))
    assert.equal(prof.name, 'MAIN', 'the rest stays readable')
    assert.ok(![...remote.files.values()].some((t) => t.includes('args-secret') || t.includes('mcp.example')))
    await b.engine.connect()
    assert.deepEqual(b.work.profiles.find((p) => p.id === 'main')!.args, TOKEN_ARGS)
    assert.deepEqual(b.work.slots.find((m) => m.slotId === 's1')!.args, TOKEN_ARGS)
    const files = new Map(remote.files)
    const again = await a.engine.sync()
    assert.deepEqual(again.written, [])
    assert.deepEqual(remote.files, files)
  })

  test('(c) without the key: a profile or slot it does not have stays out; one it has keeps its own args; the folder copy is untouched; the rest syncs', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore({ keys: [newKey()] }))
    const c = machine('c', (d) => fakeProvider(d, remote), emptyWork(), memoryKeyStore({ keys: [newKey()] }))
    seedA(a)
    a.work.profiles = [{ ...profile('main', at(a, 'work')), args: [...TOKEN_ARGS] }, { ...profile('shared'), args: [...TOKEN_ARGS] }]
    a.work.slots[0]!.args = [...TOKEN_ARGS]
    await a.engine.connect()
    c.work.profiles = [{ ...profile('shared'), args: ['--mine'] }]
    const files = new Map(remote.files)
    const rc = await c.engine.connect()
    assert.deepEqual(c.work.profiles.map((p) => `${p.id} ${p.args.join(' ')}`), ['shared --mine'])
    assert.equal(c.work.slots.some((m) => m.slotId === 's1'), false, 'the slot waits for the key')
    assert.deepEqual(deskNames(c), ['Mesa A'])
    assert.deepEqual(rc.locked.map((l) => `${l.reason} ${l.path}`).sort(), [
      'no-key profiles/main/args', 'no-key profiles/shared/args', 'no-key slots/s1/args',
    ])
    await c.engine.sync()
    for (const k of ['profiles/main.json', 'profiles/shared.json', 'slots/s1.json']) assert.equal(remote.files.get(k), files.get(k), k)
  })
})

// ---- the sync passphrase across machines (src/core/sync/keyring.ts) ------------------------------------------------------

describe('sync engine: the passphrase of the sync', () => {
  const FAST = { N: 2 ** 10, r: 8, p: 1 }
  const PASS = 'senha da sincronização de teste'
  const B_URL = 'https://b.example.test/painel?sessao=abc'
  /** A browser pane by id, on any desk of the machine. */
  const pane = (m: Machine, id: string): Record<string, any> | undefined => {
    for (const d of m.work.layout.desks as any[]) { const p = d.frames.views.f1.panels[id]; if (p) return p }
    return undefined
  }

  test('two machines of M1 (a key each), the passphrase set on one and typed on the other: each opens the other\'s tabs, and a new machine opens both after typing it once', async () => {
    const remote = newRemote()
    const ka = memoryKeyStore({ keys: [newKey()] })
    const kb = memoryKeyStore({ keys: [newKey()] })
    const kc = memoryKeyStore()
    const a = machine('a', (d) => fakeProvider(d, remote), emptyWork(), ka)
    const b = machine('b', (d) => fakeProvider(d, remote), emptyWork(), kb)
    seedTabs(a)
    await a.engine.connect()
    const ra = await a.engine.sync()
    assert.equal(ra.keyring?.state, 'none', 'no passphrase yet')
    await setPassphrase({ dir: a.dir, keys: ka, kdf: FAST }, PASS)
    await a.engine.sync()
    assert.ok(remote.files.has(KEYRING_FILE), 'the locked ring reached the remote')

    // B had sealed its own tab with its own key (M1) before joining
    b.work.layout = { v: 4, desks: [desk('desk-b', 'Mesa B', { w2: browserTab('w2', B_URL, 'Painel B') })], activeDesk: 'desk-b' }
    const rb = await b.engine.connect()
    assert.equal(rb.keyring?.state, 'needs-passphrase')
    assert.equal(pane(b, 'w1')?.params.url, undefined, 'A\'s tab is closed on B without the passphrase')
    const u = await unlockPassphrase({ dir: b.dir, keys: kb }, PASS)
    assert.deepEqual(u, { gained: 1, sent: 1 })
    requestImport(b.home)
    const rb2 = await b.engine.sync()
    assert.equal(rb2.keyring?.state, 'open')
    assert.equal(pane(b, 'w1')?.params.url, MAGIC, 'A\'s tab opened on B')

    // A's next sync takes B's key from the ring without asking: B's tab opens on A
    const ra2 = await a.engine.sync()
    assert.equal(ra2.keyring?.gained, 1)
    assert.equal(pane(a, 'w2')?.params.url, B_URL)

    // A restored tether: no key, no passphrase yet; everything arrives, the tabs locked; after the passphrase, all open
    const c = machine('c', (d) => fakeProvider(d, remote), emptyWork(), kc)
    const rc = await c.engine.connect()
    assert.equal(rc.keyring?.state, 'needs-passphrase')
    assert.deepEqual(deskNames(c).sort(), ['Mesa A', 'Mesa B'])
    assert.equal(pane(c, 'w1')?.params.title, LOCKED_NOTE)
    await unlockPassphrase({ dir: c.dir, keys: kc }, PASS)
    requestImport(c.home)
    const rc2 = await c.engine.sync()
    assert.deepEqual(rc2.locked, [])
    assert.equal(pane(c, 'w1')?.params.url, MAGIC)
    assert.equal(pane(c, 'w2')?.params.url, B_URL)
    assert.equal(pane(c, 'w2')?.title, 'Painel B')
    for (const [path, text] of remote.files) assert.ok(!text.includes(PASS) && !/tsk1:/.test(text), `nothing in clear in ${path}`)
  })
})

// ---- the on/off choice of an extension from outside stays on its machine -----------------------------------------

describe('sync engine: choices of extensions from outside', () => {
  const entry = (id: string): Record<string, unknown> => ({ id, version: '1', displayName: id, hosts: ['main'], paneTypes: [], digest: 'b'.repeat(16), source: 'C:/x', installedAt: '', files: { 'manifest.json': 'a'.repeat(64) } })
  const registry = (m: Machine, text: string): void => put(m.home, 'extensions/installed.json', text)
  const chosen = (m: Machine, key: 'enabled' | 'disabled' = 'enabled'): unknown => (m.work.settings.extensions as Record<string, unknown> | undefined)?.[key]
  const remoteSettings = (remote: Remote): { extensions?: Record<string, unknown> } => JSON.parse(remote.files.get('settings/settings.json')!)

  test('an old machine that does not know a new product extension sends it back and loses nothing', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const old = machine('old', (d) => fakeProvider(d, remote)) // no registry: no id is from outside
    a.work.settings = { theme: 'dark', extensions: { enabled: ['note', 'brand-new'] } }
    await a.engine.connect()
    await old.engine.connect()
    assert.deepEqual(chosen(old), ['note', 'brand-new'])
    old.work.settings = { ...old.work.settings, theme: 'light' }
    await old.engine.sync()
    await a.engine.sync()
    assert.deepEqual(remoteSettings(remote).extensions, { enabled: ['note', 'brand-new'] })
    assert.deepEqual(chosen(a), ['note', 'brand-new'])
    assert.equal(a.work.settings.theme, 'light')
  })

  test('the registry of this machine says who is from outside: its choice never travels, and one that arrives is ignored', async () => {
    const remote = newRemote()
    const a = machine('a', (d) => fakeProvider(d, remote))
    const b = machine('b', (d) => fakeProvider(d, remote))
    registry(a, JSON.stringify({ v: 1, extensions: [entry('pomodoro')] }))
    registry(b, JSON.stringify({ v: 1, extensions: [entry('pomodoro')] }))
    a.work.settings = { theme: 'dark', extensions: { enabled: ['note', 'pomodoro'], disabled: ['pomodoro2'] } }
    b.work.settings = { theme: 'dark', extensions: { disabled: ['pomodoro'] } }
    await a.engine.connect()
    assert.deepEqual(remoteSettings(remote).extensions, { enabled: ['note'], disabled: ['pomodoro2'] })
    await b.engine.connect()
    assert.deepEqual(chosen(b), ['note'])
    assert.deepEqual(chosen(b, 'disabled'), ['pomodoro2', 'pomodoro'])
    // an old machine's copy that carries the id as enabled turns nothing on here
    remote.files.set('settings/settings.json', JSON.stringify({ theme: 'dark', extensions: { enabled: ['note', 'pomodoro'] } }))
    remote.version++
    await b.engine.sync()
    assert.deepEqual(chosen(b, 'disabled'), ['pomodoro'])
    assert.equal((chosen(b) as string[]).includes('pomodoro'), false)
  })

  test('outsideExtensions: installed, removed and failed-with-id are outside, minus the product; no registry, none', () => {
    const base = join(root, `registry-${++seq}`)
    const text = JSON.stringify({ v: 1, extensions: [entry('ins'), entry('note'), { id: 'broken' }], removed: [{ id: 'gone', displayName: 'g', version: '1', hosts: ['main'], paneTypes: [], removedAt: '2026-12-01T00:00:00Z' }] })
    put(base, 'extensions/installed.json', text)
    const out = outsideExtensions(base, ['note'])
    assert.deepEqual(['ins', 'note', 'broken', 'gone', 'other'].map(out), [true, false, true, true, false])
    assert.equal(outsideExtensions(join(base, 'nowhere'), ['note'])('ins'), false)
  })

  test('a registry that exists but cannot be understood makes every non-product id outside', () => {
    for (const text of ['{', '{"v":2,"extensions":[]}', '[]']) {
      const base = join(root, `registry-${++seq}`)
      put(base, 'extensions/installed.json', text)
      const out = outsideExtensions(base, ['note'])
      assert.deepEqual(['note', 'whatever'].map(out), [false, true], text)
    }
  })
})

test('no exported file carries a session title; the given name travels', async () => {
  const remote = newRemote()
  const a = machine('a', (d) => fakeProvider(d, remote))
  seedA(a)
  const panels = (a.work.layout.desks as any[])[0].frames.views.f1.panels
  const [first] = Object.keys(panels)
  panels[first!].title = 'SESSION-TITLE-SECRET'
  panels['900'] = { ...terminal('900', panels[first!].params.hint.cwd), title: 'Nome dado' }
  ;(a.work.layout.desks as any[])[0].frames.views.f1.grid.root.data.views.push('900')
  a.work.slots.push(slot('900', panels[first!].params.hint.cwd, 'Nome dado'))
  await a.engine.sync()
  const files = [...scan(a.dir).values()].join('\n')
  assert.doesNotMatch(files, /SESSION-TITLE-SECRET/)
  assert.match(files, /"title": ?"Nome dado"/)
})
