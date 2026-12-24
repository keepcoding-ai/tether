// The first meeting of a machine and a repository that already has content (engine.ts `cycle`): the repository arrives first,
// and only then does this machine say what it has. Pure rules of what goes in:
//   - what the app creates by itself (an untouched desk, a factory profile nothing uses) stays out;
//   - what only this machine has goes in, whole entities and single settings, desks in the order, shortcuts, labels alike;
//   - the same thing set differently on both is a clash: the repository's stands, and the caller keeps the local one in the trash.
import { serializeEntity } from '../storage/entity-store.ts'

type Obj = Record<string, unknown>
type Entities = Record<string, Record<string, unknown>>
const isObject = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
const same = (a: unknown, b: unknown): boolean => serializeEntity(a) === serializeEntity(b)

/** The desk of a fresh app as the renderer makes it (app/renderer/layout.ts emptyDesk; the unit test holds the two together). */
const FRESH_DESK = { name: 'Mesa 1', color: 'blue' }
const FRESH_DESK_KEYS = new Set(['id', 'name', 'color', 'frames', 'activeFrame', 'pads'])

function leaves(node: unknown): number {
  if (!isObject(node)) return 0
  return Array.isArray(node.data) ? node.data.reduce((n: number, c) => n + leaves(c), 0) : 1
}

/** A desk of layout.json as the app creates it: its name and colour, one frame, no pane, no pad. Anything else on it is the person's. */
export function isUntouchedDesk(desk: unknown): boolean {
  if (!isObject(desk) || Object.keys(desk).some((k) => !FRESH_DESK_KEYS.has(k))) return false
  if (desk.name !== FRESH_DESK.name || desk.color !== FRESH_DESK.color) return false
  if (desk.pads !== undefined && !(isObject(desk.pads) && Object.keys(desk.pads).length === 0)) return false
  const { frames } = desk
  if (!isObject(frames) || !isObject(frames.grid) || !isObject(frames.views) || leaves(frames.grid.root) !== 1) return false
  return Object.values(frames.views).every((v) => isObject(v) && isObject(v.panels) && Object.keys(v.panels).length === 0)
}

interface Joined { value: unknown; clash: boolean }

/** What makes two items of a list the same thing: a label or emblem by its id, a shortcut by its keys and where they count. */
const identity = (x: unknown): string | undefined =>
  !isObject(x) ? undefined : typeof x.id === 'string' ? `id ${x.id}` : typeof x.key === 'string' ? `key ${x.key} ${JSON.stringify(x.where ?? null)}` : undefined

/** `theirs` plus what only `mine` has. `lists`: a list takes the items it lacks; otherwise a list is one value. */
function join(theirs: unknown, mine: unknown, lists: boolean): Joined {
  if (same(theirs, mine)) return { value: theirs, clash: false }
  if (isObject(theirs) && isObject(mine)) {
    const value: Obj = { ...theirs }
    let clash = false
    for (const [k, v] of Object.entries(mine)) {
      const j = Object.hasOwn(theirs, k) ? join(theirs[k], v, lists) : { value: v, clash: false }
      Object.defineProperty(value, k, { value: j.value, enumerable: true, writable: true, configurable: true })
      clash ||= j.clash
    }
    return { value, clash }
  }
  if (lists && Array.isArray(theirs) && Array.isArray(mine)) {
    const ids = new Set(theirs.map(identity).filter((x) => x !== undefined))
    const missing = mine.filter((m) => !theirs.some((t) => same(t, m)))
    const fresh = missing.filter((m) => { const id = identity(m); return id === undefined || !ids.has(id) })
    return { value: [...theirs, ...fresh], clash: fresh.length < missing.length }
  }
  return { value: theirs, clash: true }
}

/** The entities that are one value for the whole machine: joined piece by piece. In settings.json a list is one choice. */
const JOINED: Readonly<Record<string, { lists: boolean } | undefined>> = {
  'layout/order': { lists: true }, 'layout/workspace': { lists: true }, 'layout/emblems': { lists: true }, 'layout/labels': { lists: true },
  'profiles.meta/order': { lists: true }, 'settings/keybindings': { lists: true }, 'settings/settings': { lists: false },
}

export interface Meeting {
  /** What this machine writes into the folder: nothing when it only has what the app creates. */
  write: Entities
  /** The local entities the repository's version stood over. */
  clashes: { collection: string; id: string; mine: unknown }[]
}

/**
 * `mine`: this machine's projection; `theirs`: the folder as the repository brought it; `unreadable`: entities of the folder that
 * could not be read (`<collection>/<id>`: they stand); `freshDesks`: uids of the untouched desks; `factory`: the factory profiles as entities.
 */
export function meet(mine: Entities, theirs: Entities, opts: { unreadable: readonly string[]; freshDesks: ReadonlySet<string>; factory: Record<string, unknown> }): Meeting {
  const { factory } = opts
  const has = (collection: string, id: string): boolean => Object.hasOwn(theirs[collection] ?? {}, id)
  const isFactory = (id: string, value: unknown): boolean => Object.hasOwn(factory, id) && same(factory[id], value)
  const out = new Set<string>()
  // With no other desk to show, the app would make an untouched one again: then this one stays.
  const desks = Object.keys(mine.desks ?? {})
  if (Object.keys(theirs.desks ?? {}).length > 0 || desks.some((uid) => !opts.freshDesks.has(uid))) for (const uid of opts.freshDesks) out.add(uid)
  const used = new Set(Object.values(mine.slots ?? {}).map((s) => (isObject(s) ? s.profileId : undefined)))
  for (const [id, p] of Object.entries(mine.profiles ?? {})) if (isFactory(id, p) && !used.has(id)) out.add(id)

  const r: Meeting = { write: {}, clashes: [] }
  const write = (collection: string, id: string, value: unknown): void => { (r.write[collection] ??= {})[id] = value }
  for (const [collection, byId] of Object.entries(mine)) {
    for (const [id, own] of Object.entries(byId)) {
      if ((collection === 'desks' || collection === 'profiles') && out.has(id)) continue
      const key = `${collection}/${id}`
      if (opts.unreadable.includes(key)) { r.clashes.push({ collection, id, mine: own }); continue }
      const value = (key === 'layout/order' || key === 'profiles.meta/order') && isObject(own) && Array.isArray(own.ids) ? { ...own, ids: own.ids.filter((x) => !out.has(x as string)) } : own
      if (!has(collection, id)) {
        if (!isEmpty(value)) write(collection, id, value)
        continue
      }
      const their = theirs[collection]![id]
      if (same(their, value)) continue
      if (collection === 'profiles' && isFactory(id, their)) { write(collection, id, value); continue }
      const how = JOINED[key]
      const j: Joined = how ? join(their, value, how.lists) : { value: their, clash: true }
      if (!same(j.value, their)) write(collection, id, j.value)
      if (j.clash) r.clashes.push({ collection, id, mine: own })
    }
  }
  return r
}

/** `{}`, or an object whose every value is an empty list: what the app writes when the person chose nothing. */
const isEmpty = (x: unknown): boolean => isObject(x) && Object.values(x).every((v) => Array.isArray(v) && v.length === 0)
