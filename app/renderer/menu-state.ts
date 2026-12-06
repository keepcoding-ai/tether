// The renderer's one door to the menu-state document (the person's marks on the menus), kept in the preferences as `ui.menus`.
// Reads come from a cache of the last value main echoed; writes go through the pure mutations of shared/actions/mutate.ts and
// `setUi`, so a change made elsewhere (another window, the file edited by hand) reaches the cache by the same `onUi` echo.
import { ALL_SURFACES, MenuStateDoc, type MenuStateDocInput, type PinInput, type PinSide } from '../shared/actions/schema.ts'
import { moveStar, movePin, seedSurface, setMark, setPin, type Mark, type PinPatch } from '../shared/actions/mutate.ts'
import { DEFAULT_UI, normalizeMenus, type UiSettings } from '../shared/ui-settings.ts'

type Api = Pick<Window['tether'], 'getUi' | 'setUi' | 'onUi'>

let api: Api | undefined
let ui: UiSettings = DEFAULT_UI
let ready: Promise<void> | undefined
const listeners = new Set<(change: MenuStateChange) => void>()

/**
 * What a change of the document touched. The document is per surface (a surface reads its own entry, falling back to the
 * shared one, `*`): a change to one surface's entry touches that surface only; a change to `*` or to the document around
 * the entries touches every surface.
 */
export interface MenuStateChange { touches(surface: string): boolean }

const EVERY: MenuStateChange = { touches: () => true }

/** The change from `prev` to `next` (raw `ui.menus` values), or none when they read the same. */
export function menuStateChange(prev: unknown, next: unknown): MenuStateChange | undefined {
  if (JSON.stringify(prev) === JSON.stringify(next)) return undefined
  const a = normalizeMenus(prev), b = normalizeMenus(next)
  const around = (d: MenuStateDocInput): string => JSON.stringify({ ...d, menus: undefined })
  if (around(a) !== around(b)) return EVERY
  const am = a.menus ?? {}, bm = b.menus ?? {}
  const surfaces = new Set<string>()
  for (const k of new Set([...Object.keys(am), ...Object.keys(bm)])) if (JSON.stringify(am[k]) !== JSON.stringify(bm[k])) surfaces.add(k)
  if (surfaces.size === 0) return undefined
  if (surfaces.has(ALL_SURFACES)) return EVERY
  return { touches: s => surfaces.has(s) }
}

function receive(next: UiSettings): void {
  const change = menuStateChange(ui.menus, next.menus)
  ui = next
  if (change) for (const cb of [...listeners]) cb(change)
}

/** Connects to main once (lazily, on first use); `tether` is injectable for tests. */
export function connectMenuState(tether?: Api): Promise<void> {
  if (ready) return ready
  tether ??= window.tether
  api = tether
  tether.onUi(receive)
  ready = tether.getUi().then(receive)
  return ready
}

/** Forgets the connection (tests). */
export function resetMenuState(): void { api = undefined; ready = undefined; ui = DEFAULT_UI; listeners.clear() }

/** The last document read; empty until the first read lands. */
export function getMenuState(): MenuStateDoc {
  void connectMenuState()
  return MenuStateDoc.parse(normalizeMenus(ui.menus))
}

/**
 * Calls back whenever the document changes, by a write here or from outside, saying which surfaces the change touched (a
 * listener of one surface skips the others); returns the unsubscribe.
 */
export function onMenuStateChange(cb: (change: MenuStateChange) => void): () => void {
  void connectMenuState()
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/** Waits for the first read (so a write never starts from the empty default), applies the mutation, writes and notifies. */
async function write(mutate: (doc: MenuStateDocInput) => MenuStateDocInput): Promise<void> {
  await connectMenuState()
  const menus = mutate(ui.menus)
  const next = { ...ui, menus }
  api!.setUi(next)
  receive(next)
}

/** `preset`: the app's pins for the surface (shared/actions/preset.ts), when it has one. */
export const applyMark = (surface: string, id: string, mark: Mark, preset?: readonly PinInput[]): Promise<void> => write(d => setMark(d, surface, id, mark, preset))
export const applyPin = (surface: string, id: string, patch: PinPatch, preset?: readonly PinInput[]): Promise<void> => write(d => setPin(d, surface, id, patch, preset))
export const applyMovePin = (surface: string, id: string, beforeId: string | null, side?: PinSide, preset?: readonly PinInput[]): Promise<void> => write(d => movePin(d, surface, id, beforeId, side, preset))
export const applyMoveStar = (surface: string, id: string, beforeId: string | null): Promise<void> => write(d => moveStar(d, surface, id, beforeId))

/** Starts `target` from the marks of the `sources` surfaces on the given action ids when it has none (shared/actions/mutate.ts seedSurface); writes nothing when there is nothing to seed. */
export async function seedMenuSurface(target: string, ids: readonly string[], sourcePrefix: string): Promise<void> {
  await connectMenuState()
  const doc = normalizeMenus(ui.menus)
  if (doc.menus?.[target] || doc.seeded?.includes(target)) return
  // Seeded once: recorded even when there was nothing to take, so marks the person later removes stay removed.
  const seeded = seedSurface(doc, target, Object.keys(doc.menus ?? {}).filter(k => k.startsWith(sourcePrefix)), ids)
  const next = { ...seeded, seeded: [...(doc.seeded ?? []), target] }
  const nextUi = { ...ui, menus: next }
  api!.setUi(nextUi)
  receive(nextUi)
}
