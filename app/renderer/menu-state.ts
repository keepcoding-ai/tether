// The renderer's one door to the menu-state document (the person's marks on the menus), kept in the preferences as `ui.menus`.
// Reads come from a cache of the last value main echoed; writes go through the pure mutations of shared/actions/mutate.ts and
// `setUi`, so a change made elsewhere (another window, the file edited by hand) reaches the cache by the same `onUi` echo.
import { MenuStateDoc, type MenuStateDocInput, type PinInput, type PinSide } from '../shared/actions/schema.ts'
import { moveStar, movePin, setMark, setPin, type Mark, type PinPatch } from '../shared/actions/mutate.ts'
import { DEFAULT_UI, normalizeMenus, type UiSettings } from '../shared/ui-settings.ts'

type Api = Pick<Window['tether'], 'getUi' | 'setUi' | 'onUi'>

let api: Api | undefined
let ui: UiSettings = DEFAULT_UI
let ready: Promise<void> | undefined
const listeners = new Set<() => void>()

function receive(next: UiSettings): void {
  const changed = JSON.stringify(next.menus) !== JSON.stringify(ui.menus)
  ui = next
  if (changed) for (const cb of [...listeners]) cb()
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

/** Calls back whenever the document changes, by a write here or from outside; returns the unsubscribe. */
export function onMenuStateChange(cb: () => void): () => void {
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
