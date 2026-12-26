// The requests of the notes that travel (#84), through the extension's own activate: only the app has them, the events say no text of a
// note, and the editor's `saved` is enough for a note to go.
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { activate } from '../../extensions/note/daemon.ts'
import type { NotesTravelling } from '../../extensions/note/daemon/travel.ts'
import type { NotesTravel } from '../../extensions/note/travel-rules.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { machine } from './synced-machine.ts'
import { QUIET, sleep } from './note-travel-rig.ts'

/** `old`: a tether before API 1.23, whose settings tell no change. */
function tether(old = false) {
  const m = machine('machine-a')
  const folder = join(m.home, 'notas')
  const requests = new Map<string, (a: unknown, ctx: { client: string }) => Promise<unknown>>()
  const events: { name: string; payload: unknown; to?: string }[] = []
  const settings: Record<string, unknown> = {}
  const heard = new Set<() => void>()
  let started = (): void => {}
  const all = activate({
    io: fsIo, home: m.home, synced: m.synced, log: () => {}, settings: { get: () => settings, ...(old ? {} : { onDidChange: (l: () => void) => { heard.add(l); return { dispose: () => { heard.delete(l) } } } }) },
    desks: { map: () => undefined }, events: { emit: (name: string, payload: unknown, o?: { to?: string }) => { events.push({ name, payload, ...o }) } },
    requests: { handle: (name: string, run: never) => { requests.set(name, run); return { dispose() {} } } },
    onStarted: (l: () => void) => { started = l; return { dispose() {} } },
  } as unknown as TetherDaemon, { folder, quiet: QUIET })
  const ask = async <T = NotesTravel>(name: string, args?: unknown, client = 'app'): Promise<T> => await requests.get(name)!(args, { client }) as T
  /** settings.json came to say this. */
  const say = (key: string, value: unknown): void => { settings[key] = value; for (const l of [...heard]) l() }
  const sent = async (): Promise<number> => (await m.synced.list('registros')).filter((f) => f.path.endsWith('/registro.json')).length
  /** No pass is running nor due, so all that was to be told was. */
  const settled = (): Promise<void> => all.find((d): d is NotesTravelling => 'settled' in d)!.settled()
  return { m, folder, settled, ask, events, settings, say, sent, heard, start: () => started(), stop: () => { for (const d of all) d.dispose() } }
}

test('off, asked, on: the start and a save do nothing before "levar"; then the save is enough', async () => {
  const t = tether()
  await mkdir(t.folder)
  const file = join(t.folder, 'Roteiro.md')
  await writeFile(file, 'um')
  t.start()
  assert.equal((await t.ask('travel')).state, 'off')
  t.settings.sync = { travel: true }
  const asked = await t.ask('travel', { count: true })
  assert.deepEqual([asked.state, asked.total], ['ask', 1])
  await t.ask('saved', { path: file })
  await sleep(QUIET * 4)
  assert.deepEqual(await readdir(t.m.home), ['notas'])
  t.settings.sync = { travel: true, travelNotes: true }
  await t.ask('saved', { path: file })
  for (let i = 0; i < 200 && (await t.m.synced.list('registros')).length < 3; i++) await sleep(10)
  assert.equal((await t.m.synced.list('registros')).length, 3)
  for (let i = 0; i < 200 && (await t.ask('travel')).at === undefined; i++) await sleep(10)
  assert.ok(t.events.length > 0)
  assert.ok(t.events.every((e) => e.to === 'person' && !JSON.stringify(e.payload).includes('Roteiro')), JSON.stringify(t.events))
  t.stop()
})

const until = async (cond: () => Promise<boolean>): Promise<boolean> => { for (let i = 0; i < 300; i++) { if (await cond()) return true; await sleep(10) } return false }

test('the setting changed by anybody, with no request: on, the first trip begins; off, it stops; another setting costs nothing', async () => {
  const t = tether()
  await mkdir(t.folder)
  await writeFile(join(t.folder, 'uma.md'), 'um')
  t.start()
  t.say('sync', { travel: true })
  await sleep(QUIET * 4)
  assert.deepEqual([await readdir(t.m.home), t.events.at(-1)!.payload], [['notas'], { kind: 'notes', state: 'ask' }])
  t.say('sync', { travel: true, travelNotes: true })
  assert.ok(await until(async () => await t.sent() === 1), 'the first trip')
  await t.settled()

  const { at } = await t.ask('travel')
  const told = t.events.length
  t.say('browser', { serveToAgents: false })
  t.say('sync', { travel: true, travelNotes: true, other: 1 })
  await sleep(QUIET * 4)
  await t.settled()
  assert.deepEqual([(await t.ask('travel')).at, t.events.length], [at, told], 'no pass, nothing told')

  t.say('sync', { travel: false, travelNotes: true })
  assert.deepEqual(t.events.at(-1)!.payload, { kind: 'notes', state: 'off' })
  await writeFile(join(t.folder, 'duas.md'), 'dois')
  await t.ask('travel-touched')
  await sleep(QUIET * 4)
  assert.equal(await t.sent(), 1)

  t.say('note', { personalFolder: join(t.m.home, 'outra') })
  t.say('sync', { travel: true, travelNotes: true })
  await sleep(QUIET * 4)
  assert.deepEqual([(await t.ask('travel')).elsewhere, await t.sent()], [true, 1], 'on, over another folder')
  t.say('note', {})
  assert.ok(await until(async () => await t.sent() === 2), 'the usual folder again')
  t.stop()
  assert.equal(t.heard.size, 0)
})

test('a tether that tells no change of the settings: they wait for the look, as before', async () => {
  const t = tether(true)
  await mkdir(t.folder)
  await writeFile(join(t.folder, 'uma.md'), 'um')
  t.start()
  t.say('sync', { travel: true, travelNotes: true })
  await sleep(QUIET * 4)
  assert.equal(await t.sent(), 0)
  await t.ask('travel-look')
  assert.ok(await until(async () => await t.sent() === 1))
  t.stop()
})

test('only the app asks, and what is wrong is refused in words', async () => {
  const t = tether()
  t.settings.sync = { travel: true, travelNotes: true }
  for (const name of ['travel', 'travel-look', 'travel-path', 'travel-touched', 'travel-held', 'travel-gone', 'travel-merged']) await assert.rejects(t.ask(name, {}, 'remote'), { code: 'not-moderator' })
  await assert.rejects(t.ask('travel-path', { path: 'x.md' }), { code: 'bad-arg' })
  await assert.rejects(t.ask('travel-gone', { say: 'x' }), { code: 'bad-arg' })
  await assert.rejects(t.ask('travel-both', { note: 'a.md', other: 'b.md' }), { code: 'bad-arg' })
  await assert.rejects(t.ask('travel-held', { id: 'x', say: 'carry' }), { code: 'bad-state' })
  assert.deepEqual(await t.ask('travel-path', { path: join(t.folder, 'x.md') }), { removed: false })
  t.stop()
})
