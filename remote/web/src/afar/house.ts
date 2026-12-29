// The device's half of the family `house` (src/remote/afar/house.ts): the agents, the desks and what the house keeps on them.
// Everything the renderer asks again and again (`list`, `desks-get`, `object-get`, `pause-get`) is answered from what is held
// here, read whole once and kept by the events; so a renderer that redraws costs the phone's network nothing. After a time away the slots,
// the desks and the keys come by what changed meanwhile.
import type { AttentionState } from '../../../../app/shared/os-notify.ts'
import { AttentionHistory } from '../../../../app/shared/os-notify.ts'
import { slotLabel } from '../../../../app/shared/tray.ts'
import type { TetherApi } from '../../../../app/shared/api.ts'
import type { DeskMap, SlotState } from '../../../../src/daemon/protocol.ts'
import type { PauseBatch } from '../../../../src/daemon/pause.ts'
import { type HouseAsk, type HouseDesk, type HouseLabel, type HouseLink, type HouseMapRest, type HouseObject, type HouseProc, type HouseProfile, type HouseSlot } from '../../../../src/remote/afar/house.ts'
import { ASK_ITEMS_EVENT, type AskItemsEvent } from '../../../../app/shared/ask-rules.ts'
import { runQuery, type SessionsQuery } from '../../../../src/daemon/sessions-query.ts'
import { SessionsIndex } from '../../../../src/daemon/sessions-index.ts'
import type { ProcState } from '../../../../src/daemon/procs.ts'
import { APP_ACT_FIELDS, appActAnswer, parseAppAct, seenName, type AppActOp } from '../../../../src/remote/app-acts.ts'
import type { HouseDigest } from './digest.ts'
import { listed, Refused, single, type AfarWire, type DeviceFamily } from './kinds.ts'

type HouseApi = Pick<TetherApi, 'attentionGet' | 'onAttention' | 'attentionSeen' | 'listProfiles'>

const objectId = (o: Pick<HouseObject, 'kind' | 'id' | 'key'>): string => `${o.kind}/${o.id}/${o.key}`

/** An order brought up to date: each desk still there after the one it came after, or the one `links` says it comes after now. */
function ordered(order: readonly string[], links: ReadonlyMap<string, string>, has: (id: string) => boolean): string[] {
  const next = new Map<string, string>()
  order.forEach((id, i) => { if (has(id) && !links.has(id)) next.set(order[i - 1] ?? '', id) })
  for (const [id, after] of links) if (has(id)) next.set(after, id)
  const out: string[] = []
  for (let id = next.get(''); id !== undefined && out.length < next.size; id = next.get(id)) out.push(id)
  return out
}

/** The acts of the PC's desks this screen sends (HOUSE_ASKS `ext regency/act`). */
const SENT: ReadonlySet<string> = new Set(Object.keys(APP_ACT_FIELDS).filter((n) => /^(desks|owners)\./.test(n) || /^panes\.(hibernate|suspend|move|close)$/.test(n)) as AppActOp[])

/** What only the device decides about the bell. */
export interface BellMute { until(): number | undefined; onChange(listener: () => void): void }

export function houseFamily(wire: AfarWire, mute: BellMute, digest?: Pick<HouseDigest, 'onAgents'>): DeviceFamily<HouseApi> {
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
    // It waits since its turn ended, when the house says so: a screen opened later does not call it news of now.
    bell.add({ slotId, label: slotLabel(asState(slot)), kind: now }, Date.parse(slot.idleSince ?? '') || Date.now())
    return true
  }

  // ---- the slots
  const slots = listed<HouseSlot>(wire, 'house.slots', 'slots', (s) => s.slotId)
  /** The renderer reads a slot as tetherd says it; what a device does not get is simply not there. */
  const asState = (s: HouseSlot): SlotState => s as unknown as SlotState

  // Until the slots come, or come again, the bell rings by the digest: it brings who needs the person before all the others.
  digest?.onAgents((rows, whole) => {
    if (slots.whole) return
    let rang = false
    const had = new Map(bell.list().map((e) => [e.slotId, e.kind]))
    if (whole) for (const id of had.keys()) if (!rows.has(id)) { bell.remove(id); rang = true }
    for (const a of [...rows.values()].sort((x, y) => x.since.localeCompare(y.since))) {
      // A question is no attention of the slot's, and one that failed rings nothing: the slots say the rest of both.
      const kind = a.state === 'stopped' ? 'done' : a.state === 'waiting' && a.asks === undefined ? 'waiting' : undefined
      if (!kind || had.get(a.id) === kind) continue
      bell.add({ slotId: a.id, label: a.name, kind }, Date.parse(a.since) || Date.now())
      rang = true
    }
    if (rang) bellSay()
  })

  // ---- the desks
  /** The rest of the map is held among them, under an id no desk has: it changes with them, by the same mark. */
  const REST = '/rest'
  type MapRow = HouseDesk | (HouseMapRest & { id: typeof REST })
  const isDesk = (r: MapRow): r is HouseDesk => r.id !== REST
  const restOf = (at: ReadonlyMap<string, MapRow>): HouseMapRest | undefined => { const r = at.get(REST); return r && !isDesk(r) ? r : undefined }
  /** The desks that changed place since the mark, by the one each comes after now. */
  let links = new Map<string, string>()
  const desks = listed<MapRow>(wire, 'house.desks', 'desks', (d) => d.id, {
    also: (p, h, end) => {
      const was = restOf(h.at)
      if (!Array.isArray(p.gone)) { links = new Map(); if (p.rest) h.at.set(REST, { ...p.rest as HouseMapRest, id: REST }); return }
      if (!was) return false
      const { order } = was
      const now = p.rest ? { ...p.rest as Omit<HouseMapRest, 'order'>, order } : was
      for (const l of (p.links ?? []) as HouseLink[]) links.set(l.id, l.after)
      if (!end) { h.at.set(REST, { ...now, id: REST }); return }
      const next = ordered(order, links, (id) => h.at.has(id))
      links = new Map()
      if (next.length !== h.at.size - 1) return false
      h.at.set(REST, { ...now, order: next, id: REST })
      return
    },
  })
  const mapNow = (): DeskMap | undefined => {
    const rest = desks.at.get(REST)
    if (!rest || isDesk(rest)) return undefined
    const { order, id: _, ...more } = rest
    const all = labels.at.get('')
    return { desks: order.flatMap((id) => desks.at.get(id) ?? []), ...more, ...(all ? { labels: all } : {}) } as unknown as DeskMap
  }
  const sayMap = (): void => { const map = desks.whole ? mapNow() : undefined; if (map) emit({ t: 'desks', map }) }

  // ---- the catalog of labels, in the map: the app reads it beside the desks. Its icon stays home, so each has the plain one
  const labels = single<Record<string, string>[] | undefined>(async () => iconed((await call('house.labels')).labels))
  const iconed = (v: unknown): Record<string, string>[] | undefined => (Array.isArray(v) ? (v as HouseLabel[]).map((l) => ({ ...l, icon: 'tag' })) : undefined)

  // ---- what an extension keeps on them
  const objects = listed<HouseObject>(wire, 'house.objects', 'objects', objectId, { body: { ext: 'for-agents' } })

  // ---- the pause
  const pause = single<PauseBatch | null>(async () => (await call('house.pause')).pause as PauseBatch | null)

  // ---- what an agent tells or asks the person
  const asks = listed<HouseAsk>(wire, 'house.asks', 'asks', (a) => a.id)
  const asksNow = (): AskItemsEvent => ({ items: [...asks.at.values()] })

  // ---- the background processes
  const procs = listed<HouseProc>(wire, 'house.procs', 'procs', (p) => p.name)
  const asProc = (p: HouseProc): ProcState => p as unknown as ProcState
  /** A process after an act: as the house tells it here, never by the act's own answer, which is another screen's. */
  const procBody = (name: unknown): { proc?: ProcState } => { const p = procs.at.get(String(name)); return p ? { proc: asProc(p) } : {} }
  /** Stop, restart or forget: going ahead of the others' uses is a line of its own; to wait for them is not done from afar. */
  const guarded = (line: 'procs.stop' | 'procs.restart' | 'procs.forget') => async ({ name, reason, force, waitMs }: Readonly<Record<string, unknown>>) => {
    if (waitMs !== undefined) throw new Refused('not-implemented')
    if (force !== undefined) await act(`${line}-force`, { name, reason: force })
    else await act(line, { name, ...(reason !== undefined && line !== 'procs.forget' ? { reason } : {}) })
    return procBody(name)
  }

  // ---- the sessions: counted and searched here, over the slots this device has
  let index: SessionsIndex | undefined
  const sessions = async (): Promise<SessionsIndex> => {
    const at = await slots.all()
    if (!index) { index = new SessionsIndex(); for (const s of at.values()) index.upsert(asState(s)) }
    return index
  }

  // ---- the owners' gestures of the app's menus, as the acts of the PC's desks
  /** Where a target is, and the desk's name as this screen shows it. */
  const placeOf = async (kind: unknown, target: unknown): Promise<{ deskId: string; seen: string; paneId?: string }> => {
    const all = [...(await desks.all()).values()].filter(isDesk)
    const desk = kind === 'desk' ? all.find((d) => d.id === target) : all.find((d) => d.panes.some((p) => p.id === target))
    if (!desk) throw new Refused(kind === 'desk' ? 'unknown-desk' : 'unknown-pane')
    return { deskId: desk.id, seen: seenName(desk.name), ...(kind === 'desk' ? {} : { paneId: String(target) }) }
  }
  const GESTURE_ACTS: Readonly<Record<string, 'owners.revoke' | 'owners.take' | 'owners.return'>> = { revoke: 'owners.revoke', take: 'owners.take', return: 'owners.return', resume: 'owners.return' }

  /** The person's acts on the PC's desks, by the line each one has; an act this screen does not send is refused here. */
  const regencyAct = async (args: Readonly<Record<string, unknown>>): Promise<unknown> => {
    const a = parseAppAct(args)
    if (!a || !SENT.has(a.act)) throw new Refused('bad-request')
    const { act: line, ...body } = a
    return appActAnswer(await act(line, body))
  }

  return {
    ext: {
      'regency/act': regencyAct,
      'core/ask:items': async () => { await asks.all(); return asksNow() },
      'core/ask:answer': async ({ id, outcome, optionId, actionId, values, text }) => {
        // A notice's time that ran out here is this card's: at the PC it runs its own.
        if (outcome === 'expired') return {}
        await act('house.ask-answer', { id, outcome, ...(optionId !== undefined ? { optionId } : {}), ...(actionId !== undefined ? { actionId } : {}), ...(values !== undefined ? { values } : {}), ...(text !== undefined ? { text } : {}) })
        return {}
      },
      'for-agents/give': async ({ kind, id, to }) => { await act('owners.give', { ...(await placeOf(kind, id)), to }); return {} },
      'for-agents/gesture': async ({ do: gesture, kind, id, all }) => {
        const line = typeof gesture === 'string' && Object.hasOwn(GESTURE_ACTS, gesture) ? GESTURE_ACTS[gesture] : undefined
        if (!line || all !== undefined) throw new Refused('not-implemented')
        await act(line, await placeOf(kind, id))
        return {}
      },
    },
    requests: {
      'sessions-summary': async () => ({ summary: (await sessions()).summary() }),
      'sessions-query': async ({ query }) => {
        const at = await sessions()
        return { sessions: runQuery({ index: at, slot: (id) => { const s = slots.at.get(id); return s && asState(s) }, slots: () => [...slots.at.values()].map(asState) }, (query ?? {}) as SessionsQuery, Date.now()) }
      },
      'pause-start': async ({ slotIds, deadlineMs, release }) => {
        // From afar the pause is of every agent at work.
        if (slotIds !== undefined || release !== undefined) throw new Refused('not-implemented')
        try { await act('house.pause-start', deadlineMs === undefined ? {} : { deadlineMs }) } catch (e) {
          // A house of before knows no deadline and does nothing: whoever asked may pause without one, and say so.
          if (deadlineMs !== undefined && e instanceof Refused && e.code === 'bad-request') throw new Refused('not-implemented')
          throw e
        }
        return {}
      },
      'pause-resume': async ({ slotIds }) => { if (slotIds !== undefined) throw new Refused('not-implemented'); await act('house.pause-resume'); return {} },
      'pause-cancel': async () => { await act('house.pause-cancel'); return {} },
      'pause-remove': async ({ slotId }) => { await act('house.pause-remove', { slotId }); return {} },
      'pause-more-answer': async ({ slotId, accept }) => { await act('house.pause-more', { slotId, accept }); return {} },
      'ronda-get': async ({ slotId }) => ({ ronda: (await call('ronda.get', { slotId })).ronda as never }),
      'ronda-set': async ({ slotId, interval, nudge, criterion }) => {
        const r = await act('ronda.set', { slotId, ...(interval !== undefined ? { interval } : {}), ...(nudge !== undefined ? { nudge } : {}), ...(criterion !== undefined ? { criterion } : {}) })
        return { ronda: r.ronda, rondaOutcome: r.outcome } as never
      },
      'ronda-off': async ({ slotId }) => { const r = await act('ronda.off', { slotId }); return { ronda: r.ronda, rondaOutcome: r.outcome } as never },
      'proc-list': async () => ({ procs: [...(await procs.all()).values()].map(asProc) }),
      'proc-info': async ({ name }) => ({ ...procBody(name), events: (await call('procs.info', { name })).events as never }),
      'proc-start': async ({ name, recipe }) => {
        // To start one the house knows; a new one has its own form in the other screen.
        if (recipe !== undefined) throw new Refused('not-implemented')
        await act('procs.start', { name })
        return procBody(name)
      },
      'proc-stop': guarded('procs.stop'),
      'proc-restart': guarded('procs.restart'),
      'proc-forget': guarded('procs.forget'),
      'proc-use': async ({ name, duration, purpose }) => { await act('procs.use', { name, duration, purpose }); return procBody(name) },
      'proc-release': async ({ name }) => { await act('procs.release', { name }); return procBody(name) },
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
        if (first) {
          // Read again after a reconnection: what still calls keeps its notice as it was (seen or not), what went leaves.
          const had = new Map(bell.list().map((e) => [e.slotId, e.kind]))
          for (const id of had.keys()) if (!at.has(id)) bell.remove(id)
          for (const [id, s] of [...at].sort((a, b) => (a[1].idleSince ?? '').localeCompare(b[1].idleSince ?? ''))) ring(s, had.get(id) === s.attention ? s : undefined, id)
          bellSay()
        }
        return { slots: [...at.values()].map(asState) }
      },
      'desks-get': async () => {
        // The desks do not wait for the labels, which a house of before does not have: they come after, in the map told again.
        if (!labels.whole) void labels.all().then(sayMap, () => {})
        await desks.all()
        const map = mapNow()
        return map ? { desks: map } : {}
      },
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
        const was = new Map((b.slots as HouseSlot[]).map((s) => [s.slotId, slots.at.get(s.slotId)]))
        slots.tell((at) => { for (const s of b.slots as HouseSlot[]) at.set(s.slotId, s); for (const id of b.gone as string[]) at.delete(id) }, b)
        for (const s of b.slots as HouseSlot[]) {
          rang = ring(s, was.get(s.slotId), s.slotId) || rang
          index?.upsert(asState(s))
          emit({ t: 'state', slot: asState(s) })
        }
        for (const id of b.gone as string[]) { rang = ring(undefined, undefined, id) || rang; index?.remove(id); emit({ t: 'removed', slotId: id }) }
        if (index) emit({ t: 'sessions-changed', v: index.summaryVersion })
        if (rang) bellSay()
      },
      'house.desks.changed': (b) => {
        desks.tell((at) => {
          for (const d of b.desks as HouseDesk[]) at.set(d.id, d)
          if (!b.rest) return
          const rest = b.rest as HouseMapRest, left = new Set(at.keys())
          for (const id of rest.order) left.delete(id)
          for (const id of left) at.delete(id)
          at.set(REST, { ...rest, id: REST })
        }, b)
        sayMap()
      },
      'house.labels.changed': (b) => { labels.set('', iconed(b.labels)); sayMap() },
      'house.objects.changed': (b) => {
        objects.tell((at) => { for (const o of b.objects as HouseObject[]) if ('value' in o) at.set(objectId(o), o); else at.delete(objectId(o)) }, b)
        for (const o of b.objects as HouseObject[]) {
          emit({ t: 'object', ext: o.ext, kind: o.kind, objectId: o.id, key: o.key, ...('value' in o ? { value: o.value } : {}) })
        }
      },
      'house.asks.changed': (b) => {
        for (const a of b.asks as HouseAsk[]) asks.set(a.id, a)
        for (const id of b.gone as string[]) asks.set(id, undefined)
        if (asks.whole) emit({ t: 'ext-event', ext: 'core', name: ASK_ITEMS_EVENT, payload: asksNow() })
      },
      'house.procs.changed': (b) => {
        for (const p of b.procs as HouseProc[]) { procs.set(p.name, p); emit({ t: 'proc', proc: asProc(p) }) }
        for (const name of b.gone as string[]) { procs.set(name, undefined); emit({ t: 'proc-removed', name }) }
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
    lost: () => { for (const m of [slots, desks, labels, objects, pause, asks, procs]) m.lost(); index = undefined },
  }
}
