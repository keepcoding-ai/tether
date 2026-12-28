// The device's half of the family `house` (src/remote/afar/house.ts): the agents, the desks and what the house keeps on them.
// Everything the renderer asks again and again (`list`, `desks-get`, `object-get`, `pause-get`) is answered from what is held
// here, read whole once a session and kept by the events; so a renderer that redraws costs the phone's network nothing.
import type { AttentionState } from '../../../../app/shared/os-notify.ts'
import { AttentionHistory } from '../../../../app/shared/os-notify.ts'
import type { TetherApi } from '../../../../app/shared/api.ts'
import type { DeskMap, SlotState } from '../../../../src/daemon/protocol.ts'
import type { PauseBatch } from '../../../../src/daemon/pause.ts'
import { type HouseDesk, type HouseMapRest, type HouseObject, type HouseProfile, type HouseSlot } from '../../../../src/remote/afar/house.ts'
import { APP_ACT_FIELDS, appActAnswer, parseAppAct, type AppActOp } from '../../../../src/remote/app-acts.ts'
import { Mirror, pages, Refused, type AfarWire, type DeviceFamily } from './kinds.ts'

type HouseApi = Pick<TetherApi, 'attentionGet' | 'onAttention' | 'attentionSeen' | 'listProfiles'>

const objectId = (o: Pick<HouseObject, 'kind' | 'id' | 'key'>): string => `${o.kind}/${o.id}/${o.key}`

/** The acts of the PC's desks this screen sends (HOUSE_ASKS `ext regency/act`). */
const SENT: ReadonlySet<string> = new Set(Object.keys(APP_ACT_FIELDS).filter((n) => /^(desks|owners)\./.test(n) || /^panes\.(hibernate|suspend|move|close)$/.test(n)) as AppActOp[])

/** What only the device decides about the bell. */
export interface BellMute { until(): number | undefined; onChange(listener: () => void): void }

export function houseFamily(wire: AfarWire, mute: BellMute): DeviceFamily<HouseApi> {
  const { call, act, emit } = wire
  // ---- the bell: who finished or waits, as the slots say it; what was looked at in its menu is this screen's
  const bell = new AttentionHistory()
  const bellListeners = new Set<(s: AttentionState) => void>()
  const bellNow = (): AttentionState => { const until = mute.until(); return { items: bell.list(), unseen: bell.unseen, ...(until !== undefined ? { mutedUntil: until } : {}) } }
  const bellSay = (): void => { const s = bellNow(); for (const l of [...bellListeners]) l(s) }
  mute.onChange(bellSay)
  const ring = (slot: HouseSlot | undefined, was: HouseSlot | undefined, slotId: string): boolean => {
    const now = slot?.attention
    if (now === undefined || slot === undefined) return bell.settle(slotId, undefined)
    if (now === was?.attention) return false
    bell.add({ slotId, label: slot.name ?? slot.title ?? slot.kind, kind: now }, Date.now())
    return true
  }

  // ---- the slots
  const slots = new Mirror<HouseSlot>((put) => pages(wire, 'house.slots', {}, (p) => {
    const rows = p.slots as HouseSlot[]
    for (const s of rows) put(s.slotId, s)
    return rows[rows.length - 1]?.slotId
  }))
  /** The renderer reads a slot as tetherd says it; what a device does not get is simply not there. */
  const asState = (s: HouseSlot): SlotState => s as unknown as SlotState

  // ---- the desks
  let rest: HouseMapRest | undefined
  const desks = new Mirror<HouseDesk>((put) => pages(wire, 'house.desks', {}, (p) => {
    if (p.rest) rest = p.rest as HouseMapRest
    const rows = p.desks as HouseDesk[]
    for (const d of rows) put(d.id, d)
    return rows[rows.length - 1]?.id
  }))
  const mapNow = (): DeskMap | undefined => {
    if (!rest) return undefined
    const { order, ...more } = rest
    return { desks: order.flatMap((id) => desks.at.get(id) ?? []), ...more } as unknown as DeskMap
  }

  // ---- what an extension keeps on them
  const objects = new Mirror<HouseObject>((put) => pages(wire, 'house.objects', { ext: 'for-agents' }, (p) => {
    const rows = p.objects as HouseObject[]
    for (const o of rows) put(objectId(o), o)
    const last = rows[rows.length - 1]
    return last && objectId(last)
  }))

  // ---- the pause
  const pause = new Mirror<PauseBatch | null>(async (put) => { put('', (await call('house.pause')).pause as PauseBatch | null) })

  /** The person's acts on the PC's desks, by the line each one has; an act this screen does not send is refused here. */
  const regencyAct = async (args: Readonly<Record<string, unknown>>): Promise<unknown> => {
    const a = parseAppAct(args)
    if (!a || !SENT.has(a.act)) throw new Refused('bad-request')
    const { act: line, ...body } = a
    return appActAnswer(await act(line, body))
  }

  return {
    ext: { 'regency/act': regencyAct },
    requests: {
      start: async ({ slotId, choice }) => { await act('agents.start', { slotId, ...(choice === undefined ? {} : { choice }) }); return {} },
      stop: async ({ slotId, why }) => {
        // Only "Encerrar": to hibernate or to suspend goes by the pane's own act.
        if (why !== undefined && why !== 'end') throw new Refused('bad-request')
        await act('agents.stop', { slotId })
        return {}
      },
      restart: async ({ slotId }) => { await act('agents.restart', { slotId }); return {} },
      forget: async ({ slotId }) => { await act('agents.forget', { slotId }); return {} },
      'rename-slot': async ({ slotId, name }) => { await act('agents.rename', { slotId, name }); return {} },
      list: async () => {
        const first = !slots.whole
        const at = await slots.all()
        if (first) { for (const [id, s] of at) ring(s, undefined, id); bellSay() }
        return { slots: [...at.values()].map(asState) }
      },
      'desks-get': async () => { await desks.all(); const map = mapNow(); return map ? { desks: map } : {} },
      'agent-names': async () => ({ agentNames: { ...(await call('house.names')).names as Record<string, string>, ...Object.fromEntries([...slots.at].flatMap(([id, s]) => (s.name ? [[id, s.name]] : []))) } }),
      'object-get': async ({ ext }) => {
        const out: { desk: Record<string, Record<string, unknown>>; pane: Record<string, Record<string, unknown>> } = { desk: {}, pane: {} }
        // The data of any other extension stays at home: here it keeps nothing.
        if (ext === 'for-agents') for (const o of (await objects.all()).values()) (out[o.kind][o.id] ??= {})[o.key] = o.value
        return { objects: out }
      },
      'pause-get': async () => ({ pause: (await pause.all()).get('') ?? null }),
      habits: async ({ deskId }) => ({ habits: (await call('house.habits', typeof deskId === 'string' ? { deskId } : {})).habits as never }),
      seen: async ({ slotId }) => { await call('house.seen', { slotId }); return {} },
      unseen: async ({ slotId, off }) => { await call('house.unseen', { slotId, ...(off ? { off: true } : {}) }); return {} },
    },
    events: {
      'house.slots.changed': (b) => {
        let rang = false
        for (const s of b.slots as HouseSlot[]) {
          rang = ring(s, slots.at.get(s.slotId), s.slotId) || rang
          slots.set(s.slotId, s)
          emit({ t: 'state', slot: asState(s) })
        }
        for (const id of b.gone as string[]) { rang = ring(undefined, undefined, id) || rang; slots.set(id, undefined); emit({ t: 'removed', slotId: id }) }
        if (rang) bellSay()
      },
      'house.desks.changed': (b) => {
        for (const d of b.desks as HouseDesk[]) desks.set(d.id, d)
        if (b.rest) {
          rest = b.rest as HouseMapRest
          for (const id of [...desks.at.keys()]) if (!rest.order.includes(id)) desks.set(id, undefined)
        }
        const map = desks.whole ? mapNow() : undefined
        if (map) emit({ t: 'desks', map })
      },
      'house.objects.changed': (b) => {
        for (const o of b.objects as HouseObject[]) {
          objects.set(objectId(o), 'value' in o ? o : undefined)
          emit({ t: 'object', ext: o.ext, kind: o.kind, objectId: o.id, key: o.key, ...('value' in o ? { value: o.value } : {}) })
        }
      },
      'house.pause.changed': (b) => { const batch = b.pause as PauseBatch | null; pause.set('', batch); if (batch) emit({ t: 'pause', batch }) },
    },
    api: {
      attentionGet: async () => bellNow(),
      onAttention: (l) => { bellListeners.add(l); return () => { bellListeners.delete(l) } },
      // A pane was looked at: the renderer says `seen` to the house by itself. Here only the menu's own mark changes.
      attentionSeen: (slotId) => { if (bell.markSeen(slotId)) bellSay() },
      listProfiles: async () => {
        try { return { profiles: ((await call('house.profiles')).profiles as HouseProfile[]) as never } } catch { return { profiles: [] } }
      },
    },
    lost: () => { for (const m of [slots, desks, objects, pause]) m.lost(); rest = undefined },
  }
}
