// The row that docks or floats a pad (`pad.dock`): one action of every pad's menu, pinned by the app, so its icon sits in the
// pad's bar as the last pin, right before the rule of "⋯" and X. It flips the same value the gear's "Pranchetas da direita"
// (Fixa / Flutua) sets (sidebars.ts setMode): the two doors stay in step. The icon shows the state: docked, the pad stuck to
// the frame's right edge (in the accent color, styles.css); floating, the pad loose in the middle. Pure (no DOM, no icons)
// so a unit can exercise it.
import type { PadMode } from './sidebar-rules.ts'

/** The row's stable id: the person's marks (pin, star, hide) live under it, whatever the label says. */
export const PAD_DOCK_ID = 'pad.dock'

/** The two icons (icons.ts `pad-docked`, `pad-floating`), drawn in Phosphor's regular frame (sidebar-simple's box). */
export const PAD_DOCKED_ICON = 'pad-docked'
export const PAD_FLOATING_ICON = 'pad-floating'

const FRAME = '<rect x="32" y="48" width="192" height="160" rx="8" fill="none" stroke="currentColor" stroke-width="16" stroke-linejoin="round"/>'
/** Docked: the frame, a rule and the pad filling the right edge. */
export const PAD_DOCKED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor">${FRAME}<path d="M160 48v160" fill="none" stroke="currentColor" stroke-width="16"/><rect x="160" y="48" width="64" height="160" opacity=".55"/></svg>`
/** Floating: the frame and the pad loose in the middle. */
export const PAD_FLOATING_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor">${FRAME}<rect x="116" y="80" width="76" height="96" rx="12" opacity=".55"/></svg>`

export interface PadDockRow {
  id: typeof PAD_DOCK_ID
  icon: typeof PAD_DOCKED_ICON | typeof PAD_FLOATING_ICON
  label: string
  tip: string
  pin: 'icon'
  run(): void
}

/** The other mode: what a click on the row sets. */
export function flippedMode(mode: PadMode): PadMode { return mode === 'float' ? 'sticky' : 'float' }

/** The row for a pad now in `mode`; `set` receives the mode the click asks for. */
export function padDockRow(mode: PadMode, set: (next: PadMode) => void): PadDockRow {
  const docked = mode !== 'float'
  return {
    id: PAD_DOCK_ID,
    icon: docked ? PAD_DOCKED_ICON : PAD_FLOATING_ICON,
    label: docked ? 'Deixar flutuar' : 'Fixar ao lado',
    tip: docked ? 'Fixo: clique para deixar flutuar' : 'Flutuando: clique para fixar',
    pin: 'icon',
    run: () => set(flippedMode(mode)),
  }
}
