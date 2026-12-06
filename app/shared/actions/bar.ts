// The action bar is the strip of pins taken to the header of a thing. Pure: where each pin goes, and in which order the
// bar gives pins up when it runs out of room. The ⋮ is the drawer's and never leaves.
import type { PinMode, PinSide } from './schema.ts'

/** The pins of each side, in the strip's order. */
export function barLayout<P extends { side: PinSide }>(strip: readonly P[]): { left: P[]; right: P[] } {
  return { left: strip.filter(p => p.side === 'left'), right: strip.filter(p => p.side === 'right') }
}

/**
 * A pin's tooltip: its own `tip` when the label alone does not say the reach ("Pausar" → "Pausar todas as guias dos
 * agentes"), else its label; then its shortcut when it has one.
 */
export function pinTip(label: string, hint?: string, tip?: string): string {
  const words = tip || label
  return hint ? `${words} (${hint})` : words
}

/** The order modes give up room in: the plainest first, the primary last. */
export const COLLAPSE_MODES: readonly PinMode[] = ['none', 'secondary', 'risk', 'accent', 'primary']

export interface CollapseStep {
  id: string
  step: 'drop-text' | 'hide'
}

/** What collapsing needs to know of a pin. */
export interface CollapsiblePin {
  id: string
  mode: PinMode
  text: boolean
  /** A pin without an icon keeps its text: it can only leave whole. Default true. */
  hasIcon?: boolean
}

/**
 * The steps a bar takes, one at a time, while it lacks room: first every pin with an icon and a text drops its text,
 * then pins leave whole. Both passes go by mode (see `COLLAPSE_MODES`) and, within a mode, from the end to the start.
 */
export function collapseOrder(pins: readonly CollapsiblePin[]): CollapseStep[] {
  const ordered = COLLAPSE_MODES.flatMap(mode => pins.filter(p => p.mode === mode).reverse())
  return [
    ...ordered.filter(p => p.text && p.hasIcon !== false).map(p => ({ id: p.id, step: 'drop-text' as const })),
    ...ordered.map(p => ({ id: p.id, step: 'hide' as const })),
  ]
}
