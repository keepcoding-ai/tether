// The surfaces seen in this session: for each surface id, the last catalog of actions its menu or its action bar showed
// (menu-tree.ts menuCatalog), with the level and the app's preset it came with. showContextMenu and the action bar note it
// as they draw; the quick-actions screen lists from it with no menu open. A surface never drawn has no entry: nothing about
// its actions is known, and nothing is invented. Pure (no DOM): the unit tests load it.
//
// Surfaces per instance ('pad:<padId>') are noted one by one, as their marks are written one by one. The registry keeps
// at most MAX_SURFACES, dropping the one seen longest ago, so it never grows with the number of things the session opened.
import type { Customization, Pin } from '../shared/actions/index.ts'
import type { MenuCatalog } from './menu-tree.ts'

export const MAX_SURFACES = 64

export interface SurfaceCatalog extends MenuCatalog {
  id: string
  /** The plain name a person reads for the surface, given where the surface is declared; absent: a core name or the generic one (rules in surface-names). */
  label?: string
  /** What the level lets the person change there. */
  customization: Customization
  /** The app's pins for the surface (shared/actions/preset.ts), when its rows declare them. */
  preset?: Pin[]
}

/** The names of the core's own string surfaces ('tab', 'desk', ...), declared by the menus that open them with no label. */
const CORE_SURFACE_NAMES: Readonly<Record<string, string>> = {
  tab: 'Menu da guia',
  desk: 'Menu da mesa',
  link: 'Menu do link',
  pad: 'Menu da prancheta',
  '*': 'Todos os menus',
}

/** What the screen says for a surface whose declaration gave no name: never its id. */
export const UNNAMED_SURFACE = 'Menu sem nome'

const seen = new Map<string, SurfaceCatalog>()
/** The ids in the order each was first noted (a surface keeps its place while it is seen again). */
const registered = new Set<string>()
const listeners = new Set<() => void>()

/** Notes what a surface showed. A note equal to the last one changes nothing (a menu redraws on every mark). */
export function noteSurface(c: SurfaceCatalog): void {
  const last = seen.get(c.id)
  // The menu and the bar of one surface both note it; the name given by either one is kept.
  const label = c.label ?? last?.label ?? CORE_SURFACE_NAMES[c.id]
  c = label !== undefined ? { ...c, label } : c
  const same = last !== undefined && JSON.stringify(last) === JSON.stringify(c)
  seen.delete(c.id)
  seen.set(c.id, c)
  registered.add(c.id)
  if (same) return
  while (seen.size > MAX_SURFACES) { const old = seen.keys().next().value!; seen.delete(old); registered.delete(old) }
  for (const cb of [...listeners]) cb()
}

/** The last catalog noted for a surface; undefined when it was never drawn in this session. */
export function surfaceCatalog(id: string): SurfaceCatalog | undefined {
  return seen.get(id)
}

/** The ids of the surfaces seen, the most recent last. */
export function seenSurfaces(): string[] {
  return [...seen.keys()]
}

/** The ids of the surfaces seen, in the order they were first noted. */
export function registeredSurfaces(): string[] {
  return [...registered]
}

/** Calls back when a surface is noted for the first time or shows something new; returns the unsubscribe. */
export function onSurfaceNoted(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

/** Opens the quick-actions screen on a surface: set by the extension that has the screen (extensions/quick-actions). */
export type QuickActionsOpener = (surface: string) => void
let opener: QuickActionsOpener | undefined

/** Called by the screen's extension on activation, and with undefined when it goes off. */
export function setQuickActionsOpener(o: QuickActionsOpener | undefined): void { opener = o }

/** The doors of a menu (its ⚙, its row "Ações rápidas…") open the screen here; false while no extension has it. */
export function openQuickActionsScreen(surface: string): boolean {
  if (!opener) return false
  opener(surface)
  return true
}

/** Forgets every surface (tests). */
export function resetSurfaces(): void {
  seen.clear()
  registered.clear()
  listeners.clear()
}
