// The habits of the desks (src/daemon/door/habits.ts): the one keeper of desk-habits.json and recent-folders.json, its two pipe
// requests (`habits`, `habit`), the pruning by the desk map and the `create` that remembers where it was born. Test home only.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DeskService } from '../../src/daemon/door/desks.ts'
import { HabitKeeper, habitsPath, recentFoldersPath } from '../../src/daemon/door/habits.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const dirs: string[] = []
const fresh = (): string => { const d = mkdtempSync(join(tmpdir(), 'tether-habits-')); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const keeperIn = (home: string): HabitKeeper => {
  const k = new HabitKeeper({ log: () => {}, canonical: (p) => p })
  k.attach(home)
  return k
}
const json = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))
const map = (...ids: string[]): DeskMap => ({ desks: ids.map((id) => ({ id, name: id, kind: 'queue' as const, panes: [] })), drawer: [] })

describe('HabitKeeper', () => {
  test('the note destination: the desk and the overall one, the folder canonical, an invalid shape ignored, forgotten with the desk', async () => {
    const home = fresh()
    const k = keeperIn(home)
    await k.note({ deskId: 'a', note: { id: 'other', folder: 'C:\Notes' } })
    await k.note({ deskId: 'b', note: { id: 'home' } })
    await k.note({ deskId: 'a', note: { id: 'bogus' } as never })
    assert.deepEqual((await k.habits('a')).desk.note, { id: 'other', folder: 'C:\Notes' })
    assert.deepEqual((await k.habits('b')).desk.note, { id: 'home' })
    assert.deepEqual((await k.habits('c')).desk.note, undefined)
    assert.deepEqual((await k.habits()).global.note, { id: 'home' }, 'the newest one overall')
    const again = keeperIn(home)
    assert.deepEqual((await again.habits('a')).desk.note, { id: 'other', folder: 'C:\Notes' }, 'it is in the file')
    assert.deepEqual((await again.habits()).global.note, { id: 'home' })
    await again.prune(map('b'))
    assert.deepEqual((await again.habits('a')).desk.note, undefined)
  })

  test('the pipe `habit` takes a note and refuses a bad one', async () => {
    const k = keeperIn(fresh())
    await k.handleHabit({ t: 'habit', id: 1, deskId: 'a', note: { id: 'project' } } as never, {} as never)
    assert.deepEqual((await k.habits('a')).desk.note, { id: 'project' })
    await assert.rejects(async () => k.handleHabit({ t: 'habit', id: 2, note: { id: 'other', folder: 3 } } as never, {} as never), /note/)
  })

  test('a note goes to the desk and to the overall habit, newest first, without repeating (ignoring case)', async () => {
    const home = fresh()
    const k = keeperIn(home)
    await k.note({ deskId: 'a', folder: 'C:\\Proj\\One', profileId: 'p1' })
    await k.note({ deskId: 'a', folder: 'C:\\Proj\\Two', profileId: 'p2' })
    await k.note({ deskId: 'b', folder: 'c:\\proj\\one' })
    const h = await k.habits('a')
    assert.deepEqual(h.desk, { folders: ['C:\\Proj\\Two', 'C:\\Proj\\One'], profiles: ['p2', 'p1'] })
    assert.deepEqual(h.global, { folders: ['c:\\proj\\one', 'C:\\Proj\\Two'], profiles: ['p2', 'p1'] })
    assert.deepEqual((await k.habits('b')).desk, { folders: ['c:\\proj\\one'], profiles: [] })
    assert.deepEqual(json(recentFoldersPath(home)), ['c:\\proj\\one', 'C:\\Proj\\Two'], 'the overall folders keep the old file, a plain list')
  })

  test('limits: 12 folders and 3 profiles, per desk and overall', async () => {
    const k = keeperIn(fresh())
    for (let i = 0; i < 15; i++) await k.note({ deskId: 'a', folder: `/f/${i}`, profileId: `p${i}` })
    const h = await k.habits('a')
    for (const part of [h.desk, h.global]) {
      assert.equal(part.folders.length, 12)
      assert.equal(part.folders[0], '/f/14')
      assert.deepEqual(part.profiles, ['p14', 'p13', 'p12'])
    }
  })

  test('no desk, or a desk with no record: the desk part is empty and the overall one is there', async () => {
    const k = keeperIn(fresh())
    await k.note({ folder: '/x' })
    assert.deepEqual(await k.habits(), { desk: { folders: [], profiles: [] }, global: { folders: ['/x'], profiles: [] } })
    assert.deepEqual((await k.habits('nobody')).desk, { folders: [], profiles: [] })
  })

  test('survives a restart; reads an old recent-folders.json and dedupes it ignoring case', async () => {
    const home = fresh()
    writeFileSync(recentFoldersPath(home), JSON.stringify(['/A', '/a', '/B']))
    const k = keeperIn(home)
    await k.note({ deskId: 'd', folder: '/C', profileId: 'p' })
    const again = keeperIn(home)
    assert.deepEqual(await again.habits('d'), { desk: { folders: ['/C'], profiles: ['p'] }, global: { folders: ['/C', '/A', '/B'], profiles: ['p'] } })
  })

  test('a desk that is not in the map is pruned when the map arrives', async () => {
    const home = fresh()
    const k = keeperIn(home)
    await k.note({ deskId: 'a', folder: '/1' })
    await k.note({ deskId: 'b', folder: '/2' })
    await k.prune(map('b'))
    assert.deepEqual((await k.habits('a')).desk, { folders: [], profiles: [] })
    assert.deepEqual((await k.habits('b')).desk.folders, ['/2'])
    assert.deepEqual(Object.keys((json(habitsPath(home)) as { desks: object }).desks), ['b'])
    assert.deepEqual((await k.habits()).global.folders, ['/2', '/1'], 'the overall folders stay')
  })

  test('the old list of recent profiles migrates after what is there, and changes no desk', async () => {
    const k = keeperIn(fresh())
    await k.note({ deskId: 'a', profileId: 'new' })
    await k.note({ profiles: ['old1', 'old2', 'new', 'old3'] })
    const h = await k.habits('a')
    assert.deepEqual(h.global.profiles, ['new', 'old1', 'old2'])
    assert.deepEqual(h.desk.profiles, ['new'])
  })
})

describe('the pipe requests', () => {
  const service = (): DeskService => {
    const svc = new DeskService({ log: () => {}, canonical: (p) => p })
    const home = fresh()
    ;(svc as unknown as { port: unknown }).port = { home, broadcast: () => {}, list: () => [], meta: () => undefined, stateOf: () => undefined }
    ;(svc as unknown as { resolveReady(): void }).resolveReady()
    svc.habits.attach(home)
    return svc
  }
  const habit = async (svc: DeskService, body: Record<string, unknown>) => svc.habits.handleHabit({ t: 'habit', id: 1, ...body } as never, undefined as never)
  const habits = async (svc: DeskService, body: Record<string, unknown> = {}) => svc.habits.handleHabits({ t: 'habits', id: 2, ...body } as never, undefined as never)

  test('habit writes the desk and the overall one; habits answers both', async () => {
    const svc = service()
    await habit(svc, { deskId: 'd1', folder: '/p', profileId: 'x' })
    assert.deepEqual(await habits(svc, { deskId: 'd1' }), { habits: { desk: { folders: ['/p'], profiles: ['x'] }, global: { folders: ['/p'], profiles: ['x'] } } })
    assert.deepEqual(await habits(svc), { habits: { desk: { folders: [], profiles: [] }, global: { folders: ['/p'], profiles: ['x'] } } })
  })

  test('a desk the map no longer has is pruned when a map arrives through desk-map', async () => {
    const svc = service()
    await habit(svc, { deskId: 'gone', folder: '/g' })
    await habit(svc, { deskId: 'kept', folder: '/k' })
    await svc.handleMap({ t: 'desk-map', id: 3, map: map('kept') } as never, undefined as never)
    await svc.habits.flush()
    assert.deepEqual((await habits(svc, { deskId: 'gone' }) as { habits: { desk: unknown } }).habits.desk, { folders: [], profiles: [] })
    assert.deepEqual((await habits(svc, { deskId: 'kept' }) as { habits: { desk: { folders: string[] } } }).habits.desk.folders, ['/k'])
  })

  test('what is not text is refused', async () => {
    const svc = service()
    await assert.rejects(habit(svc, { folder: 3 }), /folder/)
    await assert.rejects(habit(svc, { profiles: 'x' }), /profiles/)
    await assert.rejects(habits(svc, { deskId: 5 }), /deskId/)
  })
})

describe('the pipe create remembers where the pane was born', () => {
  let home: string
  let daemon: Daemon
  let rec: Recorder
  before(async () => {
    home = tempHome()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, door: new DoorHost({ log: () => {} }), log: () => {} })
    rec = await Recorder.connect(daemon.pipe)
    await rec.client.request({ t: 'desk-map', map: map('d1', 'd2') })
  })
  after(async () => { rec?.close(); await daemon?.close(); await removeHome(home) })

  test('create with a desk: the folder goes to that desk and overall; the pipe answers habits', async () => {
    await rec.client.request({ t: 'create', kind: 'shell', cwd: home, desk: 'd2' } as never)
    await waitUntil(() => { try { return (json(habitsPath(home)) as { desks: Record<string, unknown> }).desks.d2 !== undefined } catch { return false } }, 5000, 'habits of d2 on disk')
    const r = await rec.client.request({ t: 'habits', deskId: 'd2' } as never)
    assert.equal(r.habits?.desk.folders.length, 1)
    assert.deepEqual(r.habits?.global.folders, r.habits?.desk.folders)
    assert.equal((await rec.client.request({ t: 'habits', deskId: 'd1' } as never)).habits?.desk.folders.length, 0)
  })
})
