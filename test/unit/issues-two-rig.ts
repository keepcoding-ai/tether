// Two machines with the operations and the verbs of the issues over the record that travels (synced-machine.ts): each has its own
// panes, its own channels and its own deliveries, as two tethers of one person do.
import type { DeliveryMessage } from '../../src/daemon/door/types.ts'
import type { VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { ArrivedPorts } from '../../extensions/issues/daemon/arrived.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { openOn, type Opened } from './issues-store-kits.ts'
import type { SyncedIssuesStore, SyncedStoreOptions } from '../../extensions/issues/daemon/synced/store.ts'
import { machine, type Machine } from './synced-machine.ts'

export const slot = (slotId: string, name: string, more: object = {}): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running', ...more }) as unknown as SlotState

export interface Place {
  /** What telling an arrival needs (daemon/arrived.ts). */
  arrival: ArrivedPorts
  m: Machine; opened: Opened<SyncedIssuesStore>; ctx: ops.IssuesCtx
  slots: SlotState[]; rooms: Record<string, string>; desks: Record<string, string>
  sent: { slot: string; msg: DeliveryMessage }[]; said: { id: string; body: string }[]; joins: string[]; woken: string[]
  /** The next deliveries are refused, as when the door is shut. */
  shut: boolean
  verb(who: string, name: string, args: Record<string, unknown>): Promise<VerbResult>
  /** The tether starts again over the same home. */
  restart(o?: Partial<SyncedStoreOptions>): Promise<void>
  settled(): Promise<void>
}

export function place(id: string, o: { slots: SlotState[]; rooms?: Record<string, string>; desks?: Record<string, string>; hour?: number; seed?: number; last?: number; store?: (p: Place) => Partial<SyncedStoreOptions> }): Place {
  const m = machine(id)
  const numbers = { last: o.last ?? 0 }
  let boots = 0
  const p = { m, slots: o.slots, rooms: o.rooms ?? {}, desks: o.desks ?? {}, sent: [], said: [], joins: [], woken: [], shut: false } as unknown as Place
  let notifier: ReturnType<typeof createNotifier>
  const verbs = new Map<string, VerbContribution>()
  const start = (more: Partial<SyncedStoreOptions> = {}): void => {
    notifier = createNotifier({
      deliver: async (slotId, msg) => { if (p.shut) throw new Error('porta fechada'); p.sent.push({ slot: slotId, msg }); return { id: `r${p.sent.length}`, slotId, state: 'inside', at: '' } },
      pending: () => [], cancel: () => false,
    }, () => {})
    p.opened = openOn(m, numbers, {
      hour: (o.hour ?? 8) + boots, seed: (o.seed ?? 0) + boots++ * 1000, names: { channel: (c) => p.rooms[c], desk: (d) => p.desks[d] }, ...o.store?.(p), ...more,
    })
    const chan = (c: string): object | undefined => (p.rooms[c] === undefined ? undefined : { id: c, name: p.rooms[c] })
    const channels = {
      nameOf: () => 'Guga', store: { get: chan, findOpen: (n: string) => chan(Object.keys(p.rooms).find((c) => p.rooms[c] === n) ?? '') },
      join: async (who: string, c: string) => { p.joins.push(`${who}@${c}`); return { ok: true } },
      system: { say: async (c: string, i: { body: string }) => { p.said.push({ id: c, body: i.body }); return { ok: true } } },
    } as unknown as ops.ChannelsPort
    p.ctx = {
      store: p.opened.s, slots: { get: (s) => p.slots.find((x) => x.slotId === s), list: () => p.slots }, channels: () => Promise.resolve(channels), notifier,
      desks: { map: () => ({ desks: Object.entries(p.desks).map(([d, name]) => ({ id: d, name, panes: [] })) }) as never },
      clock: { wake: (s) => { p.woken.push(s) }, lastCheck: () => undefined },
    }
    p.arrival = { notifier, clock: p.ctx.clock! }
    verbs.clear()
    registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: () => {} }, Promise.resolve(p.ctx))
  }
  p.verb = (who, name, args) => verbs.get(name)!.run({ slotId: who, state: p.slots.find((s) => s.slotId === who)!, via: 'mcp', proven: true }, args) as Promise<VerbResult>
  p.restart = async (more) => { await p.opened.s.dispose(); start(more); await p.opened.s.ready }
  p.settled = () => notifier.settled()
  start()
  return p
}

/** `to` takes what `from` has, and its record is told. */
export const bring = async (to: Place, from: Place): Promise<void> => { await to.opened.s.arrived(await to.m.arrive(from.m)) }
