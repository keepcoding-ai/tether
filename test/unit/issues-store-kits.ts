// The two records of the issues behind one door, for the suites that say how a record behaves whatever it keeps on disk: today's
// (extensions/issues/daemon/store.ts, over node's io) and the one that travels (daemon/synced/store.ts, over the real api.synced
// with its folder in memory, synced-memory.ts: a file for each item makes a real disk slow to test on). A home outlives the stores opened on it. A test that reads files belongs to the tests of one of them.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after } from 'node:test'
import type { DaemonIo, DaemonSynced } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openIssuesStore, type IssuesStore, type StoreOptions } from '../../extensions/issues/daemon/store.ts'
import { openSyncedIssuesStore, type SyncedIssuesStore, type SyncedStoreOptions } from '../../extensions/issues/daemon/synced/store.ts'
import { askQuestion } from '../../extensions/issues/item-rules.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { IssueEvent } from '../../extensions/issues/schema.ts'
import type { Machine } from './synced-machine.ts'
import { memoryMachine } from './synced-memory.ts'
import { removeAll } from './temp-homes.ts'

export const GUGA = { id: 'user', name: 'Guga' }
export const ANA = { id: 'a1', name: 'Ana Júlia' }
export const BIA = { id: 'b1', name: 'bia' }
export const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
export const create = (s: IssuesStore, title = 'Deploy', extra: object = {}) => s.create({ title, person: GUGA, ...extra }, ANA)
export const askIn = (s: IssuesStore, id: string, question: string, who = ANA) => s.actOnItems(id, who, (doc, stamp) => askQuestion(doc, { question }, stamp))
export const sorted = async (s: IssuesStore) => (await s.list({ closed: true, limit: 200 })).issues

export interface OpenOptions extends Pick<StoreOptions, 'ask'> { hour?: number; seed?: number }
export interface Opened<S extends IssuesStore = IssuesStore> {
  s: S
  events: IssueEvent[]
  logs: string[]
  /** What was written of the issues, in order, by file name. Emptied by the test. */
  writes: string[]
}
/** What a home may refuse to write: the activity, or the issue's own properties. */
export type Down = 'activity' | 'issue'
export interface StoreHome {
  /** One minute per reading of the clock, from `hour`; ids in sequence from `seed`. */
  open(o?: OpenOptions): Opened
  down: Down | undefined
}
export interface Kit { name: string; home(): Promise<StoreHome> }

const homes: string[] = []
after(() => removeAll(homes))

export function wired<S extends IssuesStore>(o: OpenOptions, make: (common: Pick<StoreOptions, 'now' | 'random' | 'log' | 'ask'>) => S, writes: string[]): Opened<S> {
  const logs: string[] = []
  let tick = 0
  let n = o.seed ?? 0
  const s = make({ log: (m) => logs.push(m), ...(o.ask ? { ask: o.ask } : {}), now: () => new Date(Date.UTC(2026, 11, 12, o.hour ?? 8, tick++)), random: () => (n++).toString(36).padStart(7, '0') })
  const events: IssueEvent[] = []
  s.onChange((e) => events.push(IssueEvent.parse(e)))
  return { s, events, logs, writes }
}

const today: Kit = {
  name: 'today\'s record',
  async home() {
    const home = await mkdtemp(join(tmpdir(), 'tether-issues-kit-'))
    homes.push(home)
    const self: StoreHome = {
      down: undefined,
      open(o = {}) {
        const writes: string[] = []
        const io: DaemonIo = {
          ...fsIo,
          writeTextAtomic: async (path, text) => {
            if (self.down === 'issue' && path.endsWith('ISSUE.md')) throw new Error('caiu')
            if (!/(?:index|closed)\.json$/.test(path)) writes.push(basename(path))
            await fsIo.writeTextAtomic(path, text)
          },
          appendText: async (path, text) => { if (self.down === 'activity') throw new Error('disco cheio'); writes.push(basename(path)); await fsIo.appendText(path, text) },
        }
        return wired(o, (common) => openIssuesStore({ ...common, io, home, flushMs: 60_000 }), writes)
      },
    }
    return self
  },
}

/** `synced` with a hand on its writes; `on` may refuse one. */
export const watched = (synced: DaemonSynced, on: (path: string) => void): DaemonSynced => ({
  ...synced,
  write: async (path, data, options) => { on(path); return synced.write(path, data, options) },
  writeNew: async (files) => { const all = [...files]; for (const [path] of all) on(path); return synced.writeNew(all) },
  appendLine: async (path, line) => { on(path); await synced.appendLine(path, line) },
})

/** The store that travels, on a machine: opened again, `synced` is a new one over the same folder, as after a restart. */
export function openOn(m: Pick<Machine, 'home' | 'restart'> & { io?: DaemonIo }, numbers: { last: number }, o: OpenOptions & Partial<SyncedStoreOptions> & { on?: (path: string) => void } = {}): Opened<SyncedIssuesStore> {
  const { hour, seed, ask, on, synced: given, ...more } = o
  const writes: string[] = []
  const synced = watched(given ?? m.restart(), (path) => { on?.(path); writes.push(path.split('/').slice(2).join('/')) })
  return wired({ ...(hour === undefined ? {} : { hour }), ...(seed === undefined ? {} : { seed }), ...(ask ? { ask } : {}) },
    (common) => openSyncedIssuesStore({ ...common, io: m.io ?? fsIo, home: m.home, synced, numbers: { next: () => ++numbers.last }, ...more }), writes)
}

export const travels: Kit = {
  name: 'the record that travels',
  async home() {
    const m = memoryMachine('machine-a')
    const numbers = { last: 0 }
    const self: StoreHome = {
      down: undefined,
      open: (o = {}) => openOn(m, numbers, { ...o, on: (path) => {
        if (self.down === 'activity' && path.includes('/atividade/')) throw new Error('disco cheio')
        if (self.down === 'issue' && /\/(?:registro|partes\/(?:estado|gente|lugar|etiquetas|visao|descricao))\.json$/.test(path)) throw new Error('caiu')
      } }),
    }
    return self
  },
}

export const KITS: readonly Kit[] = [today, travels]

/** In the activity each machine reads, the lines the agents of the other wrote are away, the person's never; and no file says so. */
export async function awayOnEach(id: string, ...both: [m: { id: string; synced: DaemonSynced }, s: SyncedIssuesStore][]): Promise<void> {
  for (const [m, s] of both) {
    const others: string[] = []
    for (const [{ id: writer }] of both) {
      const lines = ((await m.synced.tryReadText(`registros/${id}/atividade/${writer}.jsonl`)) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
      assert.ok(lines.every((l) => !('away' in l) && !('n' in l)), 'what is only read reached the disk')
      if (writer !== m.id) others.push(...lines.filter((l) => l.by !== 'user').map((l) => `${l.em} ${l.by} ${l.text}`))
    }
    const away = (await s.activity(id, { limit: 200 })).filter((e) => e.away).map((e) => `${e.at} ${e.by} ${e.text}`)
    assert.deepEqual(away.sort(), others.sort(), `away on ${m.id}`)
  }
}
