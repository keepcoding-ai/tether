// What an extension's verb may show and touch for whoever called it, for the extensions whose operations work with the whole
// tether in sight (issues, boards, efforts). The verb runs outside any scope, so that what it sets off (a notice, a listener, a
// clock) sees everything, and where a reference becomes a thing it asks the caller's `Sight`. No sight: nothing is hidden (the
// person, a pane of the house, a being with the person's power). What a sight hides answers as what does not exist.
import type { VerbCaller } from '../../../src/daemon/ext-api.ts'
import type { DeskMap, SlotState } from '../../../src/daemon/protocol.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { beingByRef, beingIsThere, hasPersonsPower, isBeingId, readableBeingId, type BeingsApi } from './beings.ts'
import { sourcesInside } from './files.ts'

export type SightApi = Partial<Pick<TetherDaemon, 'reach' | 'slots'>>

export interface Sight {
  sees(kind: string, id: string): boolean
  /** The caller itself: a being, or a pane that comes from one. */
  self: string
  /** Only for a being: the folders whose files it may hand over, those of the panes it reaches. A pane reads the disk by itself. */
  folders?(): string[]
}

/** The sight of an isolated being, or of a pane that comes from one; undefined when nothing is hidden from the caller. */
export function sightOf(api: SightApi, caller: VerbCaller): Sight | undefined {
  const being = caller.being?.id ?? api.reach?.current()
  if (being === undefined || api.reach?.sees(being, { kind: 'person', id: 'person' }) === true) return undefined
  const sees = (kind: string, id: string): boolean => api.reach?.sees(being, { kind, id }) === true
  return {
    sees, self: caller.slotId,
    ...(caller.being ? { folders: () => (api.slots?.list() ?? []).filter((s) => sees('pane', s.slotId)).flatMap((s) => (s.cwd ? [s.cwd] : [])) } : {}),
  }
}

/** Runs a verb with the whole tether in sight; `sightOf` is asked before, inside the caller's scope. */
export const unscoped = <T>(api: SightApi, fn: () => T): T => (api.reach ? api.reach.outside(fn) : fn())

/** The caller is a being with the person's power: what the rules keep for the person is its too, under its own name. */
export const actsAsPerson = (api: SightApi, caller: VerbCaller): boolean => caller.being !== undefined && hasPersonsPower(api as BeingsApi, caller.being.id)

interface Reads { slots: Pick<TetherDaemon['slots'], 'get' | 'list'>; desks?: { map(): DeskMap | undefined } }

/** `ctx` as the caller sees it: the panes and desks out of its sight are not there; every being is. */
export function seenBy<C extends Reads>(ctx: C, sight: Sight | undefined): C & { sight?: Sight } {
  if (!sight) return ctx
  const { slots, desks } = ctx
  return {
    ...ctx, sight,
    slots: {
      get: (id) => (isBeingId(id) || sight.sees('pane', id) ? slots.get(id) : undefined),
      list: () => slots.list().filter((s) => sight.sees('pane', s.slotId)),
    },
    desks: { ...desks, map: () => { const m = desks?.map(); return { ...m, desks: (m?.desks ?? []).filter((d) => sight.sees('desk', d.id)), drawer: [] } } },
  }
}

/** The slots plus the registered beings, each as a slot that is always there: an extension names, notifies and hands things to one as to an agent. */
export function slotsWithBeings<S extends Pick<TetherDaemon['slots'], 'get'>>(slots: S, api: Pick<TetherDaemon, 'delivery'> & Partial<Pick<TetherDaemon, 'reach'>>): S {
  const get = (id: string): SlotState | undefined => slots.get(id)
    ?? (isBeingId(id) && beingIsThere(api, id) ? { slotId: id, kind: 'being', name: api.reach?.nameOf?.(id) || readableBeingId(id), cwd: '', status: 'running' } as SlotState : undefined)
  if (!slots) return slots
  return new Proxy(slots, { get: (t, key) => { if (key === 'get') return get; const v = Reflect.get(t, key) as unknown; return typeof v === 'function' ? v.bind(t) : v } })
}

/** The id of a registered being by its id, or by its name as the id spells it. */
export const beingRef = (api: Pick<TetherDaemon, 'delivery'>) => (ref: string): string | undefined => beingByRef({ delivery: api.delivery }, ref)

/** The file a being hands over by its path, links resolved, when it is inside a folder of its own; undefined for one outside and for one that is not there. */
export async function ownFile(sight: Sight, path: string): Promise<string | undefined> {
  if (!sight.folders) return path
  const r = await sourcesInside(sight.folders(), [{ path }])
  return r.ok ? r.files[0]!.path : undefined
}
