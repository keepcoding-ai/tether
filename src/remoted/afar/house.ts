// The portal's half of the family `house` (src/remote/afar/house.ts): the agents, the desks and what the house keeps on them.
// The slots are the ones the portal already holds; the desks, the extensions' data and the pause are read from tetherd once,
// at the first device that asks, and kept by its events, which tell the whole map or one key. A device gets each thing whole
// by a read and, from then on, only what changed.
import { HOUSE_EVT, houseMap, houseObject, houseObjects, houseSlot, objectId, type HouseDesk, type HouseMapRest, type HouseObject, type HouseSlot, type ObjectExt } from '../../remote/afar/house.ts'
import { PAGE_CHARS } from '../../remote/afar/kinds.ts'
import type { AfarOp } from '../../remote/afar/index.ts'
import { RES_STATUS } from '../../remote/index.ts'
import type { DeskMap, SlotState } from '../../daemon/protocol.ts'
import { SharedRead } from '../reads.ts'
import { answer, badRequest, Changes, notImplemented, parts, refusal, refused, type AfarAnswer, type AfarDue, type AfarEvtName, type AfarFamily, type AfarHouse, type AfarNews } from './kinds.ts'

const ID = /^[\w.:-]{1,64}$/
const AFTER = /^[\w.:#@+/-]{1,300}$/
/** The names of old agents are the same for every device for a while. */
const NAMES_TTL_MS = 10_000
const EXT: ObjectExt = 'for-agents'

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
    if (!acts) return notImplemented()
    switch (op) {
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
