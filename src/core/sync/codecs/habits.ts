// Codec of the desk habits (desk-habits.json): the folders and launch profiles each desk was opened with lately travel under the
// desk's own uid (the one the layout codec uses), one entity per desk in the collection `desk-habits`.
//   - folders travel as PlaceRefs (never an absolute path); a folder that cannot become a place stays on the machine and is
//     reported in `localFolders`.
//   - a folder whose place has no map here is not lost on import: it waits in the desk's `pendingFolders` (outside the
//     suggestions) and is exported again as it came; once the place gets a map the next import turns it back into a folder.
//   - profile ids travel as they are. One that does not exist on this machine stays in the list: the rule that suggests a
//     profile (core/desk-habits) skips the ids it does not know.
//   - the overall habits (the global folders and profiles) never travel: they are this machine's.
// Pure: no file, no daemon. The keeper (daemon/door/habits.ts) is the one writer of desk-habits.json.
import { ensureRef, fromRef, HOME_PLACE, isPlaceName, type PlaceMap, type PlaceOpts, type PlaceRef } from '../places-core.ts'
import type { DeskIds } from './layout.ts'

export const HABIT_FOLDERS_MAX = 12
export const HABIT_PROFILES_MAX = 3

/** The habit of a desk as the working file holds it. `pendingFolders`: folders of places that have no map on this machine. */
export interface HabitWork { folders: string[]; profiles: string[]; pendingFolders?: PlaceRef[] }
/** Local desk id → its habit. */
export type HabitsWork = Record<string, HabitWork>

export interface SyncedHabit { id: string; folders: PlaceRef[]; profiles: string[] }

/**
 * How an incoming habit meets the one already here: `keep` (edited here since the last sync: the incoming one is older),
 * `merge` (never synced: both count) or `replace` (the incoming one is the truth).
 */
export type HabitMode = 'keep' | 'merge' | 'replace'

export const HABITS_COLLECTION = 'desk-habits'

type SyncEntities = Record<string, Record<string, unknown>>
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s !== '') : [])

export function isPlaceRef(x: unknown): x is PlaceRef {
  return isObject(x) && (isPlaceName(x.place) || x.place === HOME_PLACE) && typeof x.rel === 'string'
    && !/^[\\/]|^[a-zA-Z]:/.test(x.rel) && !x.rel.split(/[\\/]/).includes('..')
}

const refKey = (r: PlaceRef): string => `${r.place}|${r.rel.toLowerCase()}`

function uniqueRefs(refs: readonly PlaceRef[]): PlaceRef[] {
  const seen = new Set<string>()
  const out: PlaceRef[] = []
  for (const r of refs) if (!seen.has(refKey(r))) { seen.add(refKey(r)); out.push({ place: r.place, rel: r.rel }) }
  return out
}

function uniqueText(list: readonly string[], fold: boolean): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const s of list) {
    const k = fold ? s.toLowerCase() : s
    if (!seen.has(k)) { seen.add(k); out.push(s) }
  }
  return out
}

/** The pending folders of a habit as the file holds them: the valid refs only. */
export const pendingOf = (raw: unknown): PlaceRef[] => (Array.isArray(raw) ? uniqueRefs(raw.filter(isPlaceRef)) : [])

/** desk-habits.json as the working habits (every desk that has a record), for the engine's read. */
export function habitsWorkOf(doc: unknown): HabitsWork {
  const out: HabitsWork = {}
  const desks = isObject(doc) && isObject(doc.desks) ? doc.desks : {}
  for (const [id, h] of Object.entries(desks)) {
    if (!isObject(h)) continue
    const pending = pendingOf(h.pendingFolders)
    out[id] = {
      folders: strings(h.folders).slice(0, HABIT_FOLDERS_MAX),
      profiles: strings(h.profiles).slice(0, HABIT_PROFILES_MAX),
      ...(pending.length ? { pendingFolders: pending } : {}),
    }
  }
  return out
}

const isAbsoluteFor = (path: string, opts?: PlaceOpts): boolean =>
  (opts?.platform ?? process.platform) === 'win32' ? /^([a-zA-Z]:[\\/]|\\\\)/.test(path) : path.startsWith('/')

/** One entity per desk that has a uid (a desk that only exists here exports no habit). */
export function exportHabits(
  habits: HabitsWork,
  ids: DeskIds,
  map: PlaceMap,
  opts?: PlaceOpts,
): { entities: SyncEntities; map: PlaceMap; localFolders: string[] } {
  const out: Record<string, unknown> = {}
  const localFolders: string[] = []
  let current = map
  for (const localId of Object.keys(habits).sort()) {
    const uid = Object.hasOwn(ids, localId) ? ids[localId] : undefined
    const h = habits[localId]
    if (uid === undefined || h === undefined) continue
    const refs: PlaceRef[] = []
    let stayed = false
    for (const f of h.folders) {
      if (!isAbsoluteFor(f, opts)) { stayed = true; continue }
      const r = ensureRef(f, current, opts)
      current = r.map
      refs.push(r.ref)
    }
    if (stayed) localFolders.push(localId)
    const folders = uniqueRefs([...refs, ...(h.pendingFolders ?? [])]).slice(0, HABIT_FOLDERS_MAX)
    const profiles = uniqueText(h.profiles, false).slice(0, HABIT_PROFILES_MAX)
    if (folders.length === 0 && profiles.length === 0) continue
    out[uid] = { id: uid, folders, profiles } satisfies SyncedHabit
  }
  return { entities: { [HABITS_COLLECTION]: out }, map: current, localFolders }
}

function asSynced(key: string, x: unknown): SyncedHabit | undefined {
  if (!isObject(x) || x.id !== key || !Array.isArray(x.folders) || !x.folders.every(isPlaceRef)) return undefined
  if (!Array.isArray(x.profiles) || !x.profiles.every((p) => typeof p === 'string')) return undefined
  return x as unknown as SyncedHabit
}

/**
 * The habits that arrive. `ids` is local desk id → uid as it stands after the layout import; `modes` says how each desk's
 * habit meets what is here (absent: replace). Only the desks whose habit changes are in `habits`; the entity of a desk this
 * machine does not have is left alone (it stays in the folder).
 */
export function importHabits(
  entities: SyncEntities,
  current: HabitsWork,
  ids: DeskIds,
  map: PlaceMap,
  modes: ReadonlyMap<string, HabitMode>,
  opts?: PlaceOpts,
): { habits: HabitsWork; unmappedPlaces: string[]; skipped: string[] } {
  const raw = entities[HABITS_COLLECTION] ?? {}
  const byUid = new Map<string, string>()
  for (const [localId, uid] of Object.entries(ids)) if (!byUid.has(uid)) byUid.set(uid, localId)
  const habits: HabitsWork = {}
  const unmapped = new Set<string>()
  const skipped: string[] = []
  for (const uid of Object.keys(raw).sort()) {
    const s = asSynced(uid, raw[uid])
    if (!s) { skipped.push(uid); continue }
    const localId = byUid.get(uid)
    const mode = modes.get(uid) ?? 'replace'
    if (localId === undefined || mode === 'keep') continue
    const mine = current[localId]
    const paths: string[] = []
    const waiting: PlaceRef[] = []
    for (const ref of s.folders) {
      const path = fromRef(ref, map, opts)
      if (path === undefined) { waiting.push(ref); unmapped.add(ref.place) } else paths.push(path)
    }
    let profiles = s.profiles
    if (mode === 'merge' && mine) {
      paths.push(...mine.folders)
      profiles = [...profiles, ...mine.profiles]
      waiting.push(...(mine.pendingFolders ?? []))
    }
    const next: HabitWork = {
      folders: uniqueText(paths, true).slice(0, HABIT_FOLDERS_MAX),
      profiles: uniqueText(profiles, false).slice(0, HABIT_PROFILES_MAX),
    }
    const pending = uniqueRefs(waiting).filter((r) => fromRef(r, map, opts) === undefined).slice(0, Math.max(0, HABIT_FOLDERS_MAX - next.folders.length))
    if (pending.length) next.pendingFolders = pending
    const before: HabitWork = { folders: mine?.folders ?? [], profiles: mine?.profiles ?? [], ...(mine?.pendingFolders?.length ? { pendingFolders: mine.pendingFolders } : {}) }
    if (JSON.stringify(next) !== JSON.stringify(before)) habits[localId] = next
  }
  return { habits, unmappedPlaces: [...unmapped].sort(), skipped }
}
