// The action bar of a record row in the agent-resources pads (resource-pad.ts): icons only, with a tooltip, in the order
// red → state → own, at most three, then the ⋯ (resource-pad-rules.ts rowBar). On hover it takes the value's place, at the
// row's height. Below NARROW_PX the root wears `is-narrow` and the CSS leaves the red one and the ⋯ (the ⋯ then holds the
// others: the mold asks rowBar with `narrow` when it opens).
// Cost: the buttons are built when a row is bound with a bar that differs from the one it shows (a signature compare), never
// on scroll of an unchanged row nor on a resize; no listener per button (the mold's one click listener per list reads
// `data-ract`).
import { icon, ICON_NAMES, type IconName } from './icons.ts'
import type { BarPlan } from './resource-pad-rules.ts'

/** The ⋯'s `data-ract`. */
export const MORE_ACT = 'more'
export const MORE_TIP = 'Mais ações'

const ICONS = new Set<string>(ICON_NAMES)
const iconOf = (name: string): SVGSVGElement => icon((ICONS.has(name) ? name : 'dots-three') as IconName)

type BarEl = HTMLElement & { _sig?: string }

export function createRowBar(): HTMLElement {
  const box = document.createElement('span')
  box.className = 'rpad-rbar'
  return box
}

/** The bar for this plan; nothing is touched when it is the one already shown. */
export function bindRowBar(el: HTMLElement, plan: BarPlan): void {
  const box = el as BarEl
  const sig = plan.icons.map(a => `${a.id}\u0000${a.slot}\u0000${a.icon}\u0000${a.tip}`).join('\u0001')
  if (box._sig === sig) return
  box._sig = sig
  const out: HTMLElement[] = plan.icons.map(a => button(a.id, a.tip, a.icon, a.slot))
  out.push(button(MORE_ACT, MORE_TIP, 'dots-three', 'more'))
  box.replaceChildren(...out)
}

/**
 * The "⋯" of a group header (an agent's menu), handed to the mold's groupExtra: the same glyph as the rows' "⋯", no listener of
 * its own (the mold's one click listener per list hands the click to the pad's onGroupActivate, which finds it by `className`).
 */
export function groupMoreButton(className: string, tip: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = className
  b.title = tip
  b.setAttribute('aria-label', tip)
  b.append(iconOf('dots-three'))
  return b
}

function button(act: string, tip: string, glyph: string, slot: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = `rpad-icon rpad-ract${slot === 'red' ? ' is-red' : ''}`
  b.dataset.ract = act
  b.dataset.slot = slot
  b.title = tip
  b.setAttribute('aria-label', tip)
  b.append(iconOf(glyph))
  return b
}
