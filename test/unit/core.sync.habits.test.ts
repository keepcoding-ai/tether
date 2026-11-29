import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { exportHabits, habitsWorkOf, importHabits, type HabitMode, type HabitsWork } from '../../src/core/sync/codecs/habits.ts'
import { createDiskPorts } from '../../src/core/sync/disk-ports.ts'
import { createSyncEngine, type SyncEngine } from '../../src/core/sync/engine.ts'
import { writePlaceMap } from '../../src/core/sync/places.ts'
import { createGitProvider } from '../../src/core/sync/providers/git.ts'
import { HabitKeeper } from '../../src/daemon/door/habits.ts'

let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-habits-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

const posix = { platform: 'linux' as const, homedir: '/h' }
const none: ReadonlyMap<string, HabitMode> = new Map()

describe('habits codec', () => {
  test('exports one entity per desk with a uid, folders as places, nothing absolute, the global left out', () => {
    const habits: HabitsWork = {
      'desk-1': { folders: ['/w/proj/x', '/elsewhere/y', 'relative/z'], profiles: ['main', 'main', 'b'] },
      'desk-7': { folders: ['/w/proj/q'], profiles: [] }, // no uid: this desk exists only here
    }
    const r = exportHabits(habits, { 'desk-1': 'u1' }, { proj: '/w/proj' }, posix)
    assert.deepEqual(Object.keys(r.entities['desk-habits']!), ['u1'])
    assert.deepEqual(r.entities['desk-habits']!['u1'], {
      id: 'u1',
      folders: [{ place: 'proj', rel: 'x' }, { place: 'y', rel: '' }],
      profiles: ['main', 'b'],
    })
    assert.deepEqual(r.map, { proj: '/w/proj', y: '/elsewhere/y' })
    assert.deepEqual(r.localFolders, ['desk-1'])
    assert.doesNotMatch(JSON.stringify(r.entities), /\/w\/|\/elsewhere/)
  })

  test('a pending folder is exported again as it came', () => {
    const pending = [{ place: 'far', rel: 'a/b' }]
    const r = exportHabits({ 'desk-1': { folders: ['/w/proj/x'], profiles: [], pendingFolders: pending } }, { 'desk-1': 'u1' }, { proj: '/w/proj' }, posix)
    assert.deepEqual((r.entities['desk-habits']!['u1'] as { folders: unknown }).folders, [{ place: 'proj', rel: 'x' }, { place: 'far', rel: 'a/b' }])
  })

  const entity = { id: 'u1', folders: [{ place: 'proj', rel: 'x' }, { place: 'far', rel: 'a' }], profiles: ['main', 'ghost'] }

  test('import: an unmapped place waits as pending, a missing profile stays, nothing else changes', () => {
    const r = importHabits({ 'desk-habits': { u1: entity } }, { 'desk-2': { folders: ['/k'], profiles: [] } }, { 'desk-1': 'u1', 'desk-2': 'u2' }, { proj: '/m/proj' }, none, posix)
    assert.deepEqual(r.habits, { 'desk-1': { folders: ['/m/proj/x'], profiles: ['main', 'ghost'], pendingFolders: [{ place: 'far', rel: 'a' }] } })
    assert.deepEqual(r.unmappedPlaces, ['far'])
  })

  test('import: once the place has a map the pending folder is a folder again', () => {
    const current: HabitsWork = { 'desk-1': { folders: ['/m/proj/x'], profiles: ['main', 'ghost'], pendingFolders: [{ place: 'far', rel: 'a' }] } }
    const r = importHabits({ 'desk-habits': { u1: entity } }, current, { 'desk-1': 'u1' }, { proj: '/m/proj', far: '/m/far' }, none, posix)
    assert.deepEqual(r.habits, { 'desk-1': { folders: ['/m/proj/x', '/m/far/a'], profiles: ['main', 'ghost'] } })
  })

  test('import: modes keep (edited here), merge (never synced) and replace', () => {
    const current: HabitsWork = { 'desk-1': { folders: ['/m/proj/mine'], profiles: ['mine'] } }
    const ids = { 'desk-1': 'u1' }
    const map = { proj: '/m/proj', far: '/m/far' }
    assert.deepEqual(importHabits({ 'desk-habits': { u1: entity } }, current, ids, map, new Map([['u1', 'keep' as const]]), posix).habits, {})
    assert.deepEqual(importHabits({ 'desk-habits': { u1: entity } }, current, ids, map, new Map([['u1', 'merge' as const]]), posix).habits['desk-1'],
      { folders: ['/m/proj/x', '/m/far/a', '/m/proj/mine'], profiles: ['main', 'ghost', 'mine'] })
    assert.deepEqual(importHabits({ 'desk-habits': { u1: entity } }, current, ids, map, none, posix).habits['desk-1'],
      { folders: ['/m/proj/x', '/m/far/a'], profiles: ['main', 'ghost'] })
  })

  test('import: a malformed entity is skipped; the entity of a desk not here is left alone', () => {
    const r = importHabits({ 'desk-habits': { u1: { id: 'other', folders: [], profiles: [] }, u9: { ...entity, id: 'u9' }, u3: { id: 'u3', folders: [{ place: 'proj', rel: '../x' }], profiles: [] } } }, {}, { 'desk-1': 'u1', 'desk-3': 'u3' }, {}, none, posix)
    assert.deepEqual(r.skipped, ['u1', 'u3'])
    assert.deepEqual(r.habits, {})
  })

  test('habitsWorkOf reads the keeper file and drops invalid pending refs', () => {
    const w = habitsWorkOf({ desks: { 'desk-1': { folders: ['/a', 3], profiles: ['p'], pendingFolders: [{ place: 'far', rel: 'a' }, { place: 'X!', rel: '' }, { place: 'far', rel: '/abs' }] }, bad: 4 }, profiles: ['g'] })
    assert.deepEqual(w, { 'desk-1': { folders: ['/a'], profiles: ['p'], pendingFolders: [{ place: 'far', rel: 'a' }] } })
  })
})

describe('habit keeper: what the sync brings', () => {
  test('apply replaces the desk, keeps the others and the overall ones; note keeps the pending folders; prune spares the arriving desk until a map names it', async () => {
    const home = join(root, `keeper-${++seq}`)
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'desk-habits.json'), JSON.stringify({ desks: { 'desk-9': { folders: ['/b1'], profiles: ['o'] } }, profiles: ['g'] }))
    writeFileSync(join(home, 'recent-folders.json'), JSON.stringify(['/global']))
    const keeper = new HabitKeeper({ log: () => {}, canonical: (p) => p })
    keeper.attach(home)
    await keeper.apply({ 'desk-1': { folders: ['/x'], profiles: ['p'], pendingFolders: [{ place: 'far', rel: 'a' }] } })
    await keeper.note({ deskId: 'desk-1', folder: '/y' })
    const file = JSON.parse(readFileSync(join(home, 'desk-habits.json'), 'utf8'))
    assert.deepEqual(file.desks['desk-1'], { folders: ['/y', '/x'], profiles: ['p'], pendingFolders: [{ place: 'far', rel: 'a' }] })
    assert.deepEqual(file.desks['desk-9'], { folders: ['/b1'], profiles: ['o'] })
    assert.deepEqual(file.profiles, ['g'])
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'recent-folders.json'), 'utf8')), ['/y', '/global'], 'the overall ones keep their own list')
    assert.deepEqual((await keeper.habits('desk-1')).desk, { folders: ['/y', '/x'], profiles: ['p'] }, 'the pending folders are not a suggestion')

    await keeper.note({ deskId: 'desk-1', note: { id: 'home' } })
    await keeper.apply({ 'desk-1': { folders: ['/x2'], profiles: [] } })
    assert.deepEqual((await keeper.habits('desk-1')).desk, { folders: ['/x2'], profiles: [], note: { id: 'home' } }, 'the note destination stays on the machine')
    await keeper.apply({ 'desk-1': { folders: ['/y', '/x'], profiles: ['p'], pendingFolders: [{ place: 'far', rel: 'a' }] } })
    await keeper.prune({ desks: [{ id: 'desk-9' }] } as never)
    assert.ok(JSON.parse(readFileSync(join(home, 'desk-habits.json'), 'utf8')).desks['desk-1'], 'spared: no map named it yet')
    await keeper.prune({ desks: [{ id: 'desk-1' }] } as never)
    await keeper.prune({ desks: [] } as never)
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(home, 'desk-habits.json'), 'utf8')).desks), [])
  })
})

describe('disk ports with no service', () => {
  test('apply writes the desks it brings, keeps the other desks, the overall habits and the note destinations', async () => {
    const home = join(root, `ports-${++seq}`)
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'desk-habits.json'), JSON.stringify({ desks: { 'desk-1': { folders: ['/old'], profiles: [], note: { id: 'home' } }, 'desk-9': { folders: ['/b'], profiles: ['o'] } }, profiles: ['g'], note: { id: 'project' } }))
    await createDiskPorts({ home, userDir: home }).apply({ habits: { 'desk-1': { folders: ['/new'], profiles: ['p'] }, 'desk-2': { folders: ['/n2'], profiles: [] } } })
    const file = JSON.parse(readFileSync(join(home, 'desk-habits.json'), 'utf8'))
    assert.deepEqual(file.desks, { 'desk-1': { folders: ['/new'], profiles: ['p'], note: { id: 'home' } }, 'desk-9': { folders: ['/b'], profiles: ['o'] }, 'desk-2': { folders: ['/n2'], profiles: [] } })
    assert.deepEqual([file.profiles, file.note], [['g'], { id: 'project' }])
  })
})

// ---- two homes, one bare remote, the real disk ports ------------------------------------------------------------------

interface Box { name: string; base: string; home: string; user: string; dir: string; engine: SyncEngine }

function newDesk(id: string, name: string): Record<string, unknown> {
  return { id, name, frames: { grid: { root: { type: 'leaf', data: { id: 'f1' } } }, views: { f1: { grid: { root: { type: 'leaf', data: { views: [] } } }, panels: {} } } } }
}

function box(name: string, bare: string): Box {
  const base = join(root, `${name}-${++seq}`)
  const b: Box = { name, base, home: join(base, 'tether'), user: join(base, 'user'), dir: join(base, 'sync'), engine: undefined as never }
  for (const d of [b.home, b.user, b.dir, join(base, 'userhome')]) mkdirSync(d, { recursive: true })
  let n = 0
  b.engine = createSyncEngine({
    dir: b.dir,
    home: b.home,
    provider: createGitProvider({ dir: b.dir, url: bare, trashDir: join(base, 'trash'), machine: name, now: () => Date.UTC(2026, 10, 28) }),
    ports: createDiskPorts({ home: b.home, userDir: b.user }),
    opts: { homedir: join(base, 'userhome'), newUid: () => `${name}${++n}` },
  })
  return b
}

const json = (file: string): any => JSON.parse(readFileSync(file, 'utf8'))
const habitsOf = (b: Box): any => json(join(b.home, 'desk-habits.json'))
const put = (file: string, value: unknown): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 2)) }
const lower = (xs: string[]): string[] => xs.map((x) => x.toLowerCase())

describe('habits travel with the desk (two homes)', () => {
  test('A -> B -> A: what was in B stays, the unmapped folder waits, nothing is duplicated or lost', async () => {
    const bare = join(root, `remote-${++seq}.git`)
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
    const a = box('a', bare)
    const b = box('b', bare)
    const aProj = join(a.base, 'proj')
    const aOnly = join(a.base, 'only-a')
    const bProj = join(b.base, 'proj')
    const bOnly = join(b.base, 'only-b')

    put(join(a.home, 'layout.json'), { v: 4, desks: [newDesk('desk-1', 'Mesa A')], activeDesk: 'desk-1' })
    writePlaceMap(a.home, { proj: aProj, onlya: aOnly })
    put(join(a.home, 'desk-habits.json'), { desks: { 'desk-1': { folders: [join(aProj, 'x'), join(aOnly, 'y'), join(aProj, 'z')], profiles: ['main', 'ghost'] } }, profiles: ['main'] })
    put(join(a.home, 'recent-folders.json'), [join(aProj, 'global-a')])

    put(join(b.home, 'layout.json'), { v: 4, desks: [newDesk('desk-9', 'Mesa B')], activeDesk: 'desk-9' })
    writePlaceMap(b.home, { proj: bProj })
    put(join(b.home, 'desk-habits.json'), { desks: { 'desk-9': { folders: [join(bProj, 'b1')], profiles: ['other'] } }, profiles: ['gb'] })
    put(join(b.home, 'recent-folders.json'), [join(bProj, 'global-b')])
    const bRecent = readFileSync(join(b.home, 'recent-folders.json'), 'utf8')

    await a.engine.connect()
    const rb = await b.engine.connect()
    assert.equal(rb.applied.habits, true)
    assert.ok(rb.unmappedPlaces.includes('onlya'))

    const arrived = (json(join(b.home, 'layout.json')).desks as { id: string; name: string }[]).find((d) => d.name === 'Mesa A')!.id
    let hb = habitsOf(b)
    assert.deepEqual(lower(hb.desks[arrived].folders), lower([join(bProj, 'x'), join(bProj, 'z')]))
    assert.deepEqual(hb.desks[arrived].pendingFolders, [{ place: 'onlya', rel: 'y' }])
    assert.deepEqual(hb.desks[arrived].profiles, ['main', 'ghost'])
    assert.deepEqual(hb.desks['desk-9'], { folders: [join(bProj, 'b1')], profiles: ['other'] }, 'what B had stays')
    assert.deepEqual(hb.profiles, ['gb'], 'the overall profiles stay on the machine')
    assert.equal(readFileSync(join(b.home, 'recent-folders.json'), 'utf8'), bRecent, 'the overall folders stay on the machine')
    assert.equal((json(join(b.home, 'layout.json')).desks as unknown[]).length, 2)

    // The bare holds no machine path.
    const names = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).split('\n').filter(Boolean)
    const habitFiles = names.filter((n) => n.startsWith('desk-habits/'))
    assert.equal(habitFiles.length, 2, 'one per desk: B sent its own on the way in')
    for (const n of habitFiles) assert.doesNotMatch(execFileSync('git', ['--git-dir', bare, 'show', `main:${n}`], { encoding: 'utf8' }), /[A-Za-z]:[\\/]|tether-sync-habits/)

    // Back: A takes B's desk habit in; A's own habit is exactly as it was.
    const aBefore = habitsOf(a).desks['desk-1']
    const ra2 = await a.engine.sync()
    assert.equal(ra2.applied.habits, true)
    const ha = habitsOf(a)
    assert.deepEqual(ha.desks['desk-1'], aBefore)
    assert.deepEqual(ha.profiles, ['main'])
    assert.equal(Object.keys(ha.desks).length, 2, 'the habit of B\'s desk came, nothing else')
    const again = await a.engine.sync()
    assert.deepEqual([again.written, again.removed, again.pushed, again.applied.habits], [[], [], false, false])
    const bAgain = await b.engine.sync()
    assert.deepEqual([bAgain.written, bAgain.removed, bAgain.applied.habits], [[], [], false])
    hb = habitsOf(b)
    assert.deepEqual(hb.desks[arrived].pendingFolders, [{ place: 'onlya', rel: 'y' }], 'still waiting, still not a suggestion')
    assert.equal(hb.desks[arrived].folders.length, 2)

    // The place gets a folder on B: the waiting one becomes a folder.
    writePlaceMap(b.home, { proj: bProj, onlya: bOnly })
    await b.engine.importAll()
    hb = habitsOf(b)
    assert.deepEqual(lower(hb.desks[arrived].folders), lower([join(bProj, 'x'), join(bOnly, 'y'), join(bProj, 'z')]))
    assert.equal(hb.desks[arrived].pendingFolders, undefined)
    assert.deepEqual(hb.desks['desk-9'], { folders: [join(bProj, 'b1')], profiles: ['other'] })
  })
})
