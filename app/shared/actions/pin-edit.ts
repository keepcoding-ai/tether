// Editing a pin where it stands: the pin's own menu (right-click on a pin of a bar or of a menu's strip) and dragging a
// pin to reorder it or to change its side. Pure: which rows the menu has at a level, and where a drag lands from the
// positions of the pins on screen. The drawers (action-bar.ts, main.ts menuStrip) read these and write by menu-state.ts.
import type { Customization, Pin, PinMode, PinSide } from './schema.ts'

/** The modes in the order the pin's menu offers them, with their names. */
export const PIN_MODES: readonly { mode: PinMode; label: string }[] = [
  { mode: 'none', label: 'Padrão' },
  { mode: 'secondary', label: 'Secundário' },
  { mode: 'primary', label: 'Primário' },
  { mode: 'risk', label: 'Risco' },
  { mode: 'accent', label: 'Destaque' },
]

export type PinMenuRow =
  | { id: `pin.mode.${PinMode}`; kind: 'mode'; mode: PinMode; label: string; checked: boolean }
  | { id: 'pin.text'; kind: 'text'; label: string; checked: boolean; disabled: boolean }
  | { id: `pin.side.${PinSide}`; kind: 'side'; side: PinSide; label: string; checked: boolean }
  | { id: 'pin.unpin'; kind: 'unpin'; label: string }
  | 'sep'

/**
 * The rows of a pin's menu at a level: none without the pin mark (the `fixo` level: no menu at all); only "Desafixar"
 * without the pin's style (`marcar`); with it the modes, "Mostrar texto" (disabled for an action without an icon: it is
 * always text), the sides, and "Desafixar" always last.
 */
export function pinMenuRows(c: Customization, pin: Pick<Pin, 'mode' | 'text' | 'side'> & Partial<Pick<Pin, 'menuSide'>>, hasIcon: boolean, field: 'side' | 'menuSide' = 'side'): PinMenuRow[] {
  const at = field === 'menuSide' ? (pin.menuSide ?? 'left') : pin.side
  if (!c.marks.pin) return []
  const unpin: PinMenuRow = { id: 'pin.unpin', kind: 'unpin', label: 'Desafixar' }
  if (!c.pinStyle) return [unpin]
  return [
    ...PIN_MODES.map(m => ({ id: `pin.mode.${m.mode}` as const, kind: 'mode' as const, mode: m.mode, label: m.label, checked: pin.mode === m.mode })),
    'sep',
    { id: 'pin.text', kind: 'text', label: 'Mostrar texto', checked: hasIcon ? pin.text : true, disabled: !hasIcon },
    'sep',
    { id: 'pin.side.left', kind: 'side', side: 'left', label: 'À esquerda', checked: at === 'left' },
    { id: 'pin.side.right', kind: 'side', side: 'right', label: 'À direita', checked: at === 'right' },
    'sep',
    unpin,
  ]
}

/** A pin as it stands on screen, in the order it is drawn (hidden pins left out). */
export interface PinSpot { id: string; side: PinSide; left: number; right: number }

/** Where a dragged pin lands: before `beforeId` (the end of the list when null), on `side` when the drop chose one. */
export interface PinDrop {
  beforeId: string | null
  side?: PinSide
  /** What to mark while dragging: an edge of a pin, or a half of the elastic space. */
  mark: { id: string; edge: 'before' | 'after' } | { gap: PinSide }
}

/**
 * Where a pin dragged to `x` lands. `gap`: the bar's elastic space between its two sides; over it, its left half ends
 * the left side and its right half starts the right one. Elsewhere the drop goes beside the pin under `x` (or the
 * nearest one), on that pin's side. Without `gap` (a menu's strip, where the sides do not show) the side never changes.
 * Undefined when there is nowhere else to go (the dragged pin alone, and no gap).
 */
export function pinDropAt(spots: readonly PinSpot[], dragId: string, x: number, gap?: { left: number; right: number }): PinDrop | undefined {
  const others = spots.filter(s => s.id !== dragId)
  if (gap && x >= gap.left && x <= gap.right) {
    if (x < (gap.left + gap.right) / 2) return { beforeId: null, side: 'left', mark: { gap: 'left' } }
    return { beforeId: others.find(s => s.side === 'right')?.id ?? null, side: 'right', mark: { gap: 'right' } }
  }
  if (others.length === 0) return undefined
  const distance = (s: PinSpot): number => (x < s.left ? s.left - x : x > s.right ? x - s.right : 0)
  const target = others.reduce((best, s) => (distance(s) < distance(best) ? s : best))
  const side = gap ? { side: target.side } : {}
  if (x < (target.left + target.right) / 2) return { beforeId: target.id, ...side, mark: { id: target.id, edge: 'before' } }
  const after = others.slice(others.indexOf(target) + 1).find(s => !gap || s.side === target.side)
  return { beforeId: after?.id ?? null, ...side, mark: { id: target.id, edge: 'after' } }
}

/** A drag starts only past this many pixels: a shorter move is still a click. */
export const DRAG_THRESHOLD = 4
