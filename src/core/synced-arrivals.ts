// What a sync brought to the extensions' folders (`<sync folder>/extensions/<id>/`, api.synced), by extension: the engine keeps it
// in its state until it is handed over, and tetherd tells each extension its own part. Pure: no disk, no process.
import { SYNC_EXTENSIONS_DIR } from './storage/areas.ts'

/**
 * By extension id, the paths of its folder that changed ('/' separators), or `'all'` when there were too many to list. `'all'` in
 * the place of the map: a merge was cut short and nobody knows what it changed, so every extension reads its folder again.
 */
export type SyncedArrivals = 'all' | Record<string, string[] | 'all'>

/** Beyond this many paths an extension is told to read everything again: a first restore brings thousands. */
export const ARRIVED_PATHS_MAX = 500

/** `before` plus the paths of a pull (relative to the sync folder; those outside the extensions' folders do not count). Undefined: nothing arrived. */
export function addArrivals(before: SyncedArrivals | undefined, paths: Iterable<string>): SyncedArrivals | undefined {
  if (before === 'all') return 'all'
  const byId = new Map<string, Set<string> | 'all'>(Object.entries(before ?? {}).map(([id, own]) => [id, own === 'all' ? own : new Set(own)]))
  for (const path of paths) {
    const [top, id, ...rest] = path.split('/')
    if (top !== SYNC_EXTENSIONS_DIR || !id || rest.length === 0) continue
    const own = byId.get(id) ?? new Set<string>()
    byId.set(id, own)
    if (own === 'all') continue
    own.add(rest.join('/'))
    if (own.size > ARRIVED_PATHS_MAX) byId.set(id, 'all')
  }
  return byId.size === 0 ? undefined : Object.fromEntries<string[] | 'all'>([...byId].map(([id, own]) => [id, own === 'all' ? own : [...own].sort()]))
}

/** The value read from a file or a pipe, when it has the shape. */
export function parseArrivals(raw: unknown): SyncedArrivals | undefined {
  if (raw === 'all') return raw
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const entries = Object.entries(raw)
  const ok = entries.every(([, own]) => own === 'all' || (Array.isArray(own) && own.every((p) => typeof p === 'string')))
  return ok && entries.length > 0 ? raw as SyncedArrivals : undefined
}
