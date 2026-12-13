// The only ways to write the menu-state document. Pure: each takes a document and returns a new one, never touching the
// input. They write only what differs from the layer above: a pin with every default is just `{ id }`, a named surface
// keeps a list only while it differs from the one of '*', and an empty surface is dropped.
//
// A change made on a named surface is written on that surface: the list it changes is copied from '*' when the surface
// had none, and from then on that list overrides '*' there. A change made on '*' reaches every surface that inherits.
// `preset`: the app's pins for the surface (preset.ts), the layer under the written pins: the shown list is the written pins
// plus the preset pins the person never took off (`unpinned`). Unpinning a preset pin records its id in `unpinned`; pinning
// it again clears it. The pins are dropped from the surface when the shown list comes back to what the layer above gives.
import { ALL_SURFACES, fullPin, stateFor, type MenuStateDocInput, type MenuStateInput, type Pin, type PinInput, type PinSide } from './schema.ts'

export type Mark = 'hide' | 'star' | 'pin'
export type PinPatch = Partial<Pick<Pin, 'side' | 'menuSide' | 'mode' | 'text'>>

/** A pin as it is written: only the fields that differ from the defaults. */
export function minimalPin(p: PinInput): PinInput {
  const out: PinInput = { id: p.id }
  if (p.side !== undefined && p.side !== 'right') out.side = p.side
  if (p.menuSide !== undefined && p.menuSide !== 'left') out.menuSide = p.menuSide
  if (p.mode !== undefined && p.mode !== 'none') out.mode = p.mode
  if (p.text === true) out.text = true
  return out
}

type ListKey = 'pins' | 'starred' | 'hidden' | 'unpinned'

const samePins = (a: readonly PinInput[], b: readonly PinInput[]) =>
  a.length === b.length && a.every((p, i) => JSON.stringify(fullPin(p)) === JSON.stringify(fullPin(b[i]!)))
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** The document with one list of one surface replaced, written minimally. */
function writeList(doc: MenuStateDocInput, surface: string, key: ListKey, list: PinInput[] | string[], preset?: readonly PinInput[]): MenuStateDocInput {
  const menus = { ...doc.menus }
  const entry: MenuStateInput = { ...menus[surface] }
  const value = key === 'pins' ? (list as PinInput[]).map(minimalPin) : [...(list as string[])]
  let inherited: boolean
  if (surface === ALL_SURFACES) {
    inherited = value.length === 0
  } else {
    const above = stateFor(doc, ALL_SURFACES, preset)
    inherited = key === 'pins'
      ? samePins(value as PinInput[], above.pins)
      : sameIds(value as string[], key === 'unpinned' ? (doc.menus?.[ALL_SURFACES]?.unpinned ?? []) : above[key])
  }
  if (inherited) delete entry[key]
  else (entry as Record<ListKey, unknown>)[key] = value
  if (Object.keys(entry).length === 0) delete menus[surface]
  else menus[surface] = entry
  return { ...doc, menus }
}

/** The unpinned ids a surface shows: its own list when written, else the one of '*'. */
function surfaceUnpinned(doc: MenuStateDocInput, surface: string): string[] {
  const own = surface === ALL_SURFACES ? undefined : doc.menus?.[surface]
  return [...(own?.unpinned ?? doc.menus?.[ALL_SURFACES]?.unpinned ?? [])]
}

function toggle(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter(x => x !== id) : [...list, id]
}

/** Moves `id` before `beforeId` (to the end when null or not in the list). */
function moveIn<T>(list: readonly T[], idOf: (x: T) => string, id: string, beforeId: string | null, change?: (x: T) => T): T[] | undefined {
  const item = list.find(x => idOf(x) === id)
  if (item === undefined) return undefined
  const rest = list.filter(x => idOf(x) !== id)
  const at = beforeId === null ? -1 : rest.findIndex(x => idOf(x) === beforeId)
  const moved = change ? change(item) : item
  if (at < 0) rest.push(moved)
  else rest.splice(at, 0, moved)
  return rest
}

/** Toggles one mark of an action or group on a surface. Refusing to hide a close row is the caller's choice. */
export function setMark(doc: MenuStateDocInput, surface: string, id: string, mark: Mark, preset?: readonly PinInput[]): MenuStateDocInput {
  const state = stateFor(doc, surface, preset)
  if (mark === 'pin') {
    const pinned = state.pins.some(p => p.id === id)
    const wasOff = surfaceUnpinned(doc, surface)
    // Only a preset pin needs remembering: any other id simply leaves the written list.
    const off = pinned
      ? ((preset ?? []).some(p => p.id === id) && !wasOff.includes(id) ? [...wasOff, id] : wasOff)
      : wasOff.filter(x => x !== id)
    const withPins = writeList(doc, surface, 'pins', pinned ? state.pins.filter(p => p.id !== id) : [...state.pins, { id }], preset)
    return writeList(withPins, surface, 'unpinned', off)
  }
  const key = mark === 'star' ? 'starred' : 'hidden'
  return writeList(doc, surface, key, toggle(state[key], id))
}

/** Changes the look of a pin (side, mode, text). An action not pinned yet is pinned with the patch, at the end. */
export function setPin(doc: MenuStateDocInput, surface: string, id: string, patch: PinPatch, preset?: readonly PinInput[]): MenuStateDocInput {
  const state = stateFor(doc, surface, preset)
  const pinned = state.pins.some(p => p.id === id)
  const pins = pinned
    ? state.pins.map(p => (p.id === id ? { ...p, ...patch } : p))
    : [...state.pins, fullPin({ id, ...patch })]
  return writeList(doc, surface, 'pins', pins, preset)
}

/**
 * Moves a pin before another (to the end when null), optionally to a side: the bar's `side`, or the menu strip's `menuSide`
 * when `field` says so (the order is one list for both). A pin that is not there changes nothing.
 */
export function movePin(doc: MenuStateDocInput, surface: string, id: string, beforeId: string | null, side?: PinSide, preset?: readonly PinInput[], field: 'side' | 'menuSide' = 'side'): MenuStateDocInput {
  const pins = moveIn(stateFor(doc, surface, preset).pins, p => p.id, id, beforeId, side ? p => ({ ...p, [field]: side }) : undefined)
  return pins ? writeList(doc, surface, 'pins', pins, preset) : doc
}

/** Moves a quick row before another (to the end when null). An id that is not starred changes nothing. */
export function moveStar(doc: MenuStateDocInput, surface: string, id: string, beforeId: string | null): MenuStateDocInput {
  const starred = moveIn(stateFor(doc, surface).starred, x => x, id, beforeId)
  return starred ? writeList(doc, surface, 'starred', starred) : doc
}

/**
 * Starts a surface from the marks other surfaces wrote for the same actions: when `target` has no entry, it gets the union of
 * the marks of `sources` (pins by first appearance, starred, hidden) restricted to the action `ids`; the sources are left as
 * they are. A surface that already has an entry, or no mark to take, returns the same document.
 */
export function seedSurface(doc: MenuStateDocInput, target: string, sources: readonly string[], ids: readonly string[]): MenuStateDocInput {
  if (doc.menus?.[target]) return doc
  const keep = new Set(ids)
  const entry: MenuStateInput = {}
  const pins: PinInput[] = [], starred: string[] = [], hidden: string[] = []
  for (const s of sources) {
    const from = doc.menus?.[s]
    if (!from) continue
    for (const p of from.pins ?? []) if (keep.has(p.id) && !pins.some(q => q.id === p.id)) pins.push(minimalPin(p))
    for (const id of from.starred ?? []) if (keep.has(id) && !starred.includes(id)) starred.push(id)
    for (const id of from.hidden ?? []) if (keep.has(id) && !hidden.includes(id)) hidden.push(id)
  }
  if (pins.length) entry.pins = pins
  if (starred.length) entry.starred = starred
  if (hidden.length) entry.hidden = hidden
  if (Object.keys(entry).length === 0) return doc
  return { ...doc, menus: { ...doc.menus, [target]: entry } }
}
