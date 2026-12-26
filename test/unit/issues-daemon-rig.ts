// The issues extension as tetherd runs it, `activate` of extensions/issues/daemon.ts, over a machine of synced-machine.ts: the setting on
// or off, the verbs and the requests by name, and what it told. No tetherd, no channels.
import type { DeliveryMessage } from '../../src/daemon/door/types.ts'
import type { TetherDaemon, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { activate, issuesReady } from '../../extensions/issues/daemon.ts'
import type { MigrationEvent, MigrationState } from '../../extensions/issues/daemon/travel.ts'
import type { Machine } from './synced-machine.ts'

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
export const SLOTS = [slot('a1', 'ana'), slot('b1', 'bia')]

export interface Tether {
  verb(name: string, args?: Record<string, unknown>, who?: string): Promise<VerbResult>
  /** A request of the person's screen. */
  ask<T = any>(name: string, args?: unknown, client?: string): Promise<T>
  state(): Promise<MigrationState>
  /** Resolves when nothing is being carried. */
  still(): Promise<MigrationState>
  events: { name: string; payload: any }[]
  told(): MigrationEvent[]
  sent: { slot: string; msg: DeliveryMessage }[]
  logs: string[]
  on: boolean
  door: ReturnType<typeof issuesReady>
  /** The paths the disk was asked for. */
  touched: string[]
  /** The extension ends, and what it was writing is on the disk. */
  stop(): Promise<void>
}

export interface TetherOptions { on?: boolean; /** An older core: no `api.synced`. */ old?: boolean; desks?: Record<string, string>; /** The setting was never written. */ unset?: boolean }

export function tether(m: Machine, o: TetherOptions = {}): Tether {
  let busy = 0
  let quiet = Date.now()
  const touched: string[] = []
  const counted = <T extends object>(x: T, seen?: string[]): T => new Proxy(x, {
    get(target, key) {
      const v = (target as Record<PropertyKey, unknown>)[key]
      if (typeof v !== 'function') return v
      return (...a: unknown[]) => {
        if (seen && typeof a[0] === 'string') seen.push(a[0].replaceAll('\\', '/'))
        const r = (v as (...a: unknown[]) => unknown).apply(target, a)
        if (r instanceof Promise) { busy++; r.then(() => {}, () => {}).then(() => { busy--; quiet = Date.now() }) }
        return r
      }
    },
  })
  const none = { dispose: () => {} }
  const verbs = new Map<string, VerbContribution>()
  const requests = new Map<string, (args: unknown, ctx: { client: string }) => Promise<unknown>>()
  let started!: () => void
  const t = { events: [], sent: [], logs: [], on: o.on ?? false, touched } as unknown as Tether
  const desks = { desks: Object.entries(o.desks ?? { desk1: 'Obra' }).map(([id, name]) => ({ id, name, kind: 'desk', panes: [] })), drawer: [] }
  const synced = { ...m.restart() }
  const api = {
    io: counted(fsIo, touched), home: m.home, ...(o.old ? {} : { synced: counted(synced) }), log: (x: string) => { t.logs.push(x) },
    settings: { get: (key: string) => (key === 'extensions' && !o.unset ? { issues: { travel: t.on } } : undefined) },
    slots: { get: (id: string) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS, userFree: () => true, start: async () => undefined },
    desks: { map: () => desks, deskOf: () => undefined },
    delivery: { deliver: async (slotId: string, msg: DeliveryMessage) => { t.sent.push({ slot: slotId, msg }); return { id: `r${t.sent.length}`, slotId, state: 'inside', at: '' } }, pending: () => [], cancel: () => false, hasTools: () => true },
    events: { emit: (name: string, payload: unknown) => { t.events.push({ name, payload }) } },
    verbs: { register: (v: VerbContribution) => { verbs.set(v.name, v); return none }, instructions: () => none },
    requests: { handle: (name: string, fn: never) => { requests.set(name, fn); return none } },
    onStarted: (l: () => void) => { started = l; return none },
  } as unknown as TetherDaemon
  const all = activate(api)
  started()
  t.door = issuesReady()
  t.verb = async (name, args = {}, who = 'a1') => await verbs.get(name)!.run({ slotId: who, state: SLOTS.find((s) => s.slotId === who)!, via: 'mcp', proven: true }, args) as VerbResult
  t.ask = async (name, args, client = 'app') => await requests.get(name)!(args, { client }) as never
  t.state = () => t.ask<MigrationState>('migration')
  t.still = async () => { for (;;) { const s = await t.state(); if (!s.moving) return s; await new Promise((r) => setTimeout(r, 5)) } }
  t.told = () => t.events.filter((e) => e.name === 'migration').map((e) => e.payload as MigrationEvent)
  t.stop = async () => {
    for (const d of all) d.dispose()
    quiet = Date.now()
    while (busy > 0 || Date.now() - quiet < 60) await new Promise((r) => setTimeout(r, 10))
  }
  return t
}
