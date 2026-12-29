// The portal's half of the family `house` (src/remote/afar/house.ts): the agents, the desks and what the house keeps on them.
// The slots are the ones the portal already holds; the desks, the extensions' data and the pause are read from tetherd once,
// at the first device that asks, and kept by its events, which tell the whole map or one key. A device gets each thing whole
// by a read and, from then on, only what changed.
import { ASK_ITEMS_EVENT, ASK_REPLY_MAX } from '../../../app/shared/ask-rules.ts'
import { ASK_OUTCOMES_AFAR, HOUSE_EVT, houseAsk, houseLabels, houseMap, houseObject, houseObjects, houseProc, houseSlot, objectId, type HouseAsk, type HouseDesk, type HouseLabel, type HouseMapRest, type HouseObject, type HouseProc, type HouseSlot, type ObjectExt } from '../../remote/afar/house.ts'
import { PAGE_CHARS } from '../../remote/afar/kinds.ts'
import type { AfarOp } from '../../remote/afar/index.ts'
import { RES_STATUS } from '../../remote/index.ts'
import type { DeskMap, SlotState } from '../../daemon/protocol.ts'
import { SharedRead } from '../reads.ts'
import { remoteMsOk } from '../reach.ts'
import { answer, badRequest, Changes, notImplemented, parts, refusal, refused, type AfarAnswer, type AfarDue, type AfarEvtName, type AfarFamily, type AfarHouse, type AfarNews } from './kinds.ts'

const ID = /^[\w.:-]{1,64}$/
const AFTER = /^[\w.:#@+/-]{1,300}$/
/** The names of old agents are the same for every device for a while. */
const NAMES_TTL_MS = 10_000
const EXT: ObjectExt = 'for-agents'
/** The tree changes at each step of an agent and its labels hardly ever: it is looked at again for them no sooner than this. */
const LABELS_GAP_MS = 10_000

export function houseFamily(h: AfarHouse): AfarFamily {
  const acts = h.acts
  // ---- what tetherd says once and then keeps up to date by its events
  let raw: DeskMap | undefined
  /** `raw` as a device sees it: made when somebody needs it, not at each word of tetherd. */
  let map: { desks: HouseDesk[]; rest: HouseMapRest } | undefined
  let objects: Map<string, HouseObject> | undefined
  /** The keys that changed while `object-get` was on its way: the event is newer than the answer. */
  let ahead: Map<string, HouseObject> | undefined
  let pause: { batch: unknown } | undefined
  let mapFlight: Promise<void> | undefined, objectsFlight: Promise<void> | undefined, pauseFlight: Promise<void> | undefined

  const slots = new Changes<HouseSlot>(), desks = new Changes<HouseDesk>(), rest = new Changes<HouseMapRest>(), keys = new Changes<HouseObject>()
  // ---- what an agent tells or asks the person, and the processes: whole at the first reader, then by tetherd's words
  let asks: Map<string, HouseAsk> | undefined, procs: Map<string, HouseProc> | undefined
  /** The processes told while `proc-list` was on its way. */
  let procsAhead: Map<string, HouseProc | undefined> | undefined
  let asksFlight: Promise<void> | undefined, procsFlight: Promise<void> | undefined
  const askNews = new Changes<HouseAsk>(), procNews = new Changes<HouseProc>()
  const asksOf = (payload: unknown): Map<string, HouseAsk> => {
    const items = (payload as { items?: unknown } | undefined)?.items
    return new Map((Array.isArray(items) ? items : []).flatMap((v) => { const a = houseAsk(v, h.home); return a ? [[a.id, a] as const] : [] }))
  }
  const readAsks = (): Promise<void> => (asksFlight ??= h.reads!.read('house.asks', {}).then((r) => { asks ??= asksOf(r) }).finally(() => { asksFlight = undefined }))
  const readProcs = (): Promise<void> => {
    if (procsFlight) return procsFlight
    const ahead = procsAhead = new Map()
    return (procsFlight = acts!.read({ t: 'proc-list' }).then((r) => {
      procs = new Map((Array.isArray(r.procs) ? r.procs : []).flatMap((v) => { const p = houseProc(v, h.home); return p ? [[p.name, p] as const] : [] }))
      for (const [name, p] of ahead) if (p === undefined) procs.delete(name); else procs.set(name, p)
    }).finally(() => { procsFlight = undefined; procsAhead = undefined }))
  }

  // ---- the catalog of labels, out of the tree the app publishes
  let labels: { all: HouseLabel[] | undefined } | undefined
  /** The tree changed after it was last read for them. */
  let labelsOld = false
  /** They are not as last told. */
  let labelsMarked = false
  let labelsAt = 0
  let labelsFlight: Promise<void> | undefined
  const readLabels = (): Promise<void> => {
    if (labelsFlight) return labelsFlight
    labelsOld = false
    labelsAt = h.now()
    return (labelsFlight = h.reads!.read('house.labels', {}).then((r) => {
      const all = houseLabels(r, h.home)
      if (labels && JSON.stringify(labels.all) !== JSON.stringify(all)) labelsMarked = true
      labels = { all }
    }, (e: unknown) => { labelsOld = true; throw e }).finally(() => { labelsFlight = undefined }))
  }

  /** The person's answer to an item, each field by its shape; undefined for a body that is not one. */
  const answerOf = (b: Record<string, unknown>): Record<string, unknown> | undefined => {
    const short = (v: unknown): boolean => v === undefined || (typeof v === 'string' && v.length <= 64)
    if (typeof b.id !== 'string' || !ID.test(b.id) || !(ASK_OUTCOMES_AFAR as readonly unknown[]).includes(b.outcome) || !short(b.optionId) || !short(b.actionId)) return undefined
    if (b.text !== undefined && (typeof b.text !== 'string' || b.text.length > ASK_REPLY_MAX)) return undefined
    const out: Record<string, unknown> = { id: b.id, outcome: b.outcome }
    for (const k of ['optionId', 'actionId', 'text']) if (b[k] !== undefined) out[k] = b[k]
    if (b.values === undefined) return out
    if (typeof b.values !== 'object' || b.values === null || Array.isArray(b.values)) return undefined
    const values = Object.entries(b.values)
    if (values.length > 12 || values.some(([k, v]) => k.length > 64 || !(typeof v === 'boolean' || (typeof v === 'string' && v.length <= 2000)))) return undefined
    return { ...out, values: Object.fromEntries(values) }
  }

  let pauseTold: string | undefined
  let pauseMarked = false

  const names = new SharedRead(async () => (await acts!.read({ t: 'agent-names' })).agentNames, { ttlMs: NAMES_TTL_MS, now: () => h.now() })

  /** The map as it is now; what a newer one may have changed is marked. */
  const mapNow = (): typeof map => {
    if (map || !raw) return map
    map = houseMap(raw, h.home)
    for (const d of map.desks) desks.mark(d.id)
    rest.mark('')
    return map
  }
  const readMap = (): Promise<void> => (mapFlight ??= acts!.read({ t: 'desks-get' }).then((r) => { if (r.desks) raw ??= r.desks as DeskMap }).finally(() => { mapFlight = undefined }))
  const readObjects = (): Promise<void> => {
    if (objectsFlight) return objectsFlight
    ahead = new Map()
    return (objectsFlight = acts!.read({ t: 'object-get', ext: EXT }).then((r) => {
      objects = new Map(houseObjects(EXT, r.objects, h.home).map((o) => [objectId(o), o]))
      for (const [id, o] of ahead ?? []) if (o.value === undefined) objects.delete(id); else objects.set(id, o)
    }).finally(() => { objectsFlight = undefined; ahead = undefined }))
  }
  const readPause = (): Promise<void> => (pauseFlight ??= acts!.read({ t: 'pause-get' }).then((r) => { pause ??= { batch: r.pause ?? null } }).finally(() => { pauseFlight = undefined }))

  const cursor = (body: Record<string, unknown>): string | undefined | false =>
    body.after === undefined ? undefined : typeof body.after === 'string' && AFTER.test(body.after) ? body.after : false

  async function serve(op: AfarOp, body: Record<string, unknown>, barred: () => boolean): Promise<AfarAnswer> {
    const after = cursor(body)
    if (after === false) return badRequest()
    switch (op) {
      case 'house.slots': {
        slots.read()
        return answer(op, { slots: [...h.slots()].flatMap((s) => houseSlot(s, h.home) ?? []), after }, { follow: [HOUSE_EVT.houseSlots.name] })
      }
      case 'house.extensions': return answer(op, { active: h.extensions })
      case 'house.profiles': return answer(op, { slots: h.slots(), home: h.home })
    }
    if (op === 'house.asks') {
      if (!h.reads) return notImplemented()
      if (!asks) await readAsks()
      askNews.read()
      return answer(op, { asks: [...asks!.values()], after }, { follow: [HOUSE_EVT.houseAsks.name] })
    }
    if (op === 'house.labels') {
      if (!h.reads) return notImplemented()
      if (!labels || labelsOld) await readLabels()
      return answer(op, { labels: labels!.all }, { follow: [HOUSE_EVT.houseLabels.name] })
    }
    if (op === 'house.ask-answer') {
      const a = answerOf(body)
      if (!a) return badRequest()
      if (!h.writes) return notImplemented()
      const target = asks?.get(a.id as string)?.slotId
      if (barred()) return refused(RES_STATUS.failed, 'failed', target)
      try { await h.writes.write(op, a).answer } catch (e) { return { ...refusal(e), ...(target !== undefined ? { target } : {}) } }
      return answer(op, {}, target !== undefined ? { target } : {})
    }
    if (!acts) return notImplemented()
    switch (op) {
      case 'house.procs': {
        if (!procs) await readProcs()
        procNews.read()
        return answer(op, { procs: [...procs!.values()], after }, { follow: [HOUSE_EVT.houseProcs.name] })
      }
      case 'house.pause-start':
      case 'house.pause-resume':
      case 'house.pause-cancel': {
        const { deadlineMs } = body
        if (deadlineMs !== undefined && !remoteMsOk(deadlineMs)) return badRequest()
        if (barred()) return refused(RES_STATUS.failed, 'failed')
        await acts.act(op === 'house.pause-start' ? { t: 'pause-start', ...(deadlineMs !== undefined ? { deadlineMs } : {}) } : op === 'house.pause-resume' ? { t: 'pause-resume' } : { t: 'pause-cancel' }).answer
        return answer(op, {})
      }
      case 'house.pause-remove':
      case 'house.pause-more': {
        const { slotId, accept } = body
        if (typeof slotId !== 'string' || !ID.test(slotId) || (op === 'house.pause-more' && typeof accept !== 'boolean')) return badRequest()
        if (barred()) return refused(RES_STATUS.failed, 'failed', slotId)
        try { await acts.act(op === 'house.pause-remove' ? { t: 'pause-remove', slotId } : { t: 'pause-more-answer', slotId, accept: accept as boolean }).answer } catch (e) { return { ...refusal(e), target: slotId } }
        return answer(op, {}, { target: slotId })
      }
      case 'house.desks': {
        if (!raw) await readMap()
        const now = mapNow()
        desks.read(); rest.read()
        return answer(op, { desks: now?.desks ?? [], rest: now?.rest, after }, { follow: [HOUSE_EVT.houseDesks.name] })
      }
      case 'house.objects': {
        if (body.ext !== EXT) return badRequest()
        if (!objects) await readObjects()
        keys.read()
        return answer(op, { objects: [...objects!.values()], after }, { follow: [HOUSE_EVT.houseObjects.name] })
      }
      case 'house.pause': {
        if (!pause) await readPause()
        if (pauseMarked) pauseTold = undefined
        return answer(op, { batch: pause!.batch, home: h.home }, { follow: [HOUSE_EVT.housePause.name] })
      }
      case 'house.names': {
        const all = await names.get()
        return answer(op, { names: all, known: new Set([...h.slots()].flatMap((s) => (s.name ? [s.slotId] : []))), home: h.home })
      }
      case 'house.habits': {
        const { deskId } = body
        if (deskId !== undefined && !(typeof deskId === 'string' && ID.test(deskId))) return badRequest()
        return answer(op, { habits: (await acts.read({ t: 'habits', ...(deskId !== undefined ? { deskId } : {}) })).habits })
      }
      case 'house.seen':
      case 'house.unseen': {
        const { slotId, off } = body
        if (typeof slotId !== 'string' || !ID.test(slotId) || (off !== undefined && off !== true)) return badRequest()
        if (barred()) return refused(RES_STATUS.failed, 'failed', slotId)
        const act = op === 'house.seen' ? { t: 'seen' as const, slotId } : { t: 'unseen' as const, slotId, ...(off ? { off } : {}) }
        try { await acts.act(act).answer } catch (e) { return { ...refusal(e), target: slotId } }
        return answer(op, {}, { target: slotId })
      }
    }
    return notImplemented()
  }

  return {
    serve,
    news(n: AfarNews): void {
      switch (n.t) {
        case 'slot': slots.mark(n.slotId); return
        case 'desks': raw = (n.map as DeskMap | null) ?? undefined; map = undefined; return
        case 'pause': pause = { batch: n.batch ?? null }; pauseMarked = true; return
        case 'proc': {
          const p = n.proc === undefined ? undefined : houseProc(n.proc, h.home)
          procsAhead?.set(n.name, p)
          if (!procs) return
          if (p) procs.set(n.name, p); else procs.delete(n.name)
          procNews.mark(n.name)
          return
        }
        case 'ext-event': {
          if (n.ext === 'regency' && n.name === 'tree.changed') { labelsOld = true; return }
          if (n.ext !== 'core' || n.name !== ASK_ITEMS_EVENT) return
          const was = asks
          asks = asksOf(n.payload)
          for (const id of [...(was?.keys() ?? []), ...asks.keys()]) askNews.mark(id)
          return
        }
        case 'object': {
          const o = houseObject(n, h.home)
          // An odd value of a key a device knows is told as gone: what it held is no longer what the house keeps.
          const row = o ?? houseObject({ ext: n.ext, kind: n.kind, id: n.id, key: n.key }, h.home)
          if (!row) return
          const id = objectId(row)
          ahead?.set(id, row)
          if (!objects) return
          if (row.value === undefined) objects.delete(id); else objects.set(id, row)
          keys.mark(id)
        }
      }
    },
    take(_nowMs, followed: (name: AfarEvtName) => boolean): AfarDue[] {
      const due: AfarDue[] = []
      if (!followed(HOUSE_EVT.houseSlots.name)) slots.forget()
      else {
        const at = new Map<string, SlotState>()
        if (slots.pending) for (const s of h.slots()) at.set(s.slotId, s)
        const { changed, gone } = slots.take((id) => { const s = at.get(id); return s && houseSlot(s, h.home) })
        parts(changed, PAGE_CHARS).forEach((rows, i) => due.push({ line: HOUSE_EVT.houseSlots, src: { slots: rows, gone: i === 0 ? gone : [] } }))
        if (changed.length === 0 && gone.length > 0) due.push({ line: HOUSE_EVT.houseSlots, src: { slots: [], gone } })
      }
      if (!followed(HOUSE_EVT.houseDesks.name)) { desks.forget(); rest.forget() }
      else {
        const now = mapNow()
        const at = new Map((now?.desks ?? []).map((d) => [d.id, d]))
        // A desk that is gone is out of the order, which goes with the rest of the map, after the desks it names.
        const changed = desks.take((id) => at.get(id)).changed
        const last = rest.take(() => now?.rest).changed[0]
        const rows = parts(changed, PAGE_CHARS)
        if (rows.length === 0 && last) rows.push([])
        rows.forEach((d, i) => due.push({ line: HOUSE_EVT.houseDesks, src: { desks: d, rest: i === rows.length - 1 ? last : undefined } }))
      }
      if (!followed(HOUSE_EVT.houseObjects.name)) keys.forget()
      else {
        const { changed, gone } = keys.take((id) => objects?.get(id))
        const lost = gone.map((id): HouseObject => { const [kind, ...r] = id.split('/'); const key = r.pop()!; return { ext: EXT, kind: kind as HouseObject['kind'], id: r.join('/'), key } })
        for (const rows of parts([...changed, ...lost], PAGE_CHARS)) due.push({ line: HOUSE_EVT.houseObjects, src: { objects: rows } })
      }
      if (!followed(HOUSE_EVT.houseAsks.name)) askNews.forget()
      else {
        const { changed, gone } = askNews.take((id) => asks?.get(id))
        const rows = parts(changed, PAGE_CHARS)
        if (rows.length === 0 && gone.length > 0) rows.push([])
        rows.forEach((r, i) => due.push({ line: HOUSE_EVT.houseAsks, src: { asks: r, gone: i === 0 ? gone : [] } }))
      }
      if (!followed(HOUSE_EVT.houseProcs.name)) procNews.forget()
      else {
        const { changed, gone } = procNews.take((name) => procs?.get(name))
        const rows = parts(changed, PAGE_CHARS)
        if (rows.length === 0 && gone.length > 0) rows.push([])
        rows.forEach((r, i) => due.push({ line: HOUSE_EVT.houseProcs, src: { procs: r, gone: i === 0 ? gone : [] } }))
      }
      if (!followed(HOUSE_EVT.houseLabels.name)) labelsMarked = false
      else {
        if (labelsOld && !labelsFlight && h.now() - labelsAt >= LABELS_GAP_MS) void readLabels().catch((e: Error) => h.log(`house.labels: ${e.message}`))
        if (labelsMarked) { labelsMarked = false; due.push({ line: HOUSE_EVT.houseLabels, src: { labels: labels?.all } }) }
      }
      if (!followed(HOUSE_EVT.housePause.name)) { pauseTold = undefined; pauseMarked = false }
      else if (pauseMarked) {
        pauseMarked = false
        const key = JSON.stringify(pause?.batch ?? null)
        if (key !== pauseTold) { pauseTold = key; due.push({ line: HOUSE_EVT.housePause, src: { batch: pause?.batch ?? null, home: h.home } }) }
      }
      return due
    },
  }
}
