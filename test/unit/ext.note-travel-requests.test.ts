// The requests of the notes that travel (#84), through the extension's own activate: only the app has them, the events say no text of a
// note, and the editor's `saved` is enough for a note to go.
import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { activate } from '../../extensions/note/daemon.ts'
import type { NotesTravel } from '../../extensions/note/travel-rules.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { machine } from './synced-machine.ts'
import { QUIET, sleep } from './note-travel-rig.ts'

function tether() {
  const m = machine('machine-a')
  const folder = join(m.home, 'notas')
  const requests = new Map<string, (a: unknown, ctx: { client: string }) => Promise<unknown>>()
  const events: { name: string; payload: unknown; to?: string }[] = []
  const settings: Record<string, unknown> = {}
  let started = (): void => {}
  const all = activate({
    io: fsIo, home: m.home, synced: m.synced, log: () => {}, settings: { get: () => settings },
    desks: { map: () => undefined }, events: { emit: (name: string, payload: unknown, o?: { to?: string }) => { events.push({ name, payload, ...o }) } },
    requests: { handle: (name: string, run: never) => { requests.set(name, run); return { dispose() {} } } },
    onStarted: (l: () => void) => { started = l; return { dispose() {} } },
  } as unknown as TetherDaemon, { folder, quiet: QUIET })
  const ask = async <T = NotesTravel>(name: string, args?: unknown, client = 'app'): Promise<T> => await requests.get(name)!(args, { client }) as T
  return { m, folder, ask, events, settings, start: () => started(), stop: () => { for (const d of all) d.dispose() } }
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
