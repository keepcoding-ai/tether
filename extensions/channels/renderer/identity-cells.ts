// Who is who in a channel, and what leads each name: the one place that decides it and draws it. An agent has its engine's icon and,
// in a square, its emblem or letter; a soul has only the emblem or letter, in a circle; the person, a circle with a person in it.
import { bareMark, engineSeal } from '../../../app/renderer/agent-identity.ts'
import type { Identity } from '../../../app/renderer/agent-identity-rules.ts'
import { isBeingId } from '../../../src/being-id.ts'
import { USER } from '../rules.ts'
import { glyph } from './glyphs.ts'

export interface CellOptions {
  /** The owner's ring: on an agent's engine icon, on a soul's circle. */
  crown?: boolean
  /** One of an agent's two cells, where there is room for one. A soul and the person have only their circle. */
  only?: 'engine' | 'mark'
}

const span = (className: string): HTMLElement => {
  const e = document.createElement('span')
  e.className = className
  return e
}

/** The engine's cell: the app's engine seal in it, or the robot when the app does not know the agent. The cell speaks for the seal. */
function engineCell(ident: Identity): HTMLElement {
  const cell = span('ch-em')
  if (ident.kind === '') { cell.append(glyph('robot')); return cell }
  const seal = engineSeal(ident)
  for (const a of ['title', 'role', 'aria-label', 'data-engine']) seal.removeAttribute(a)
  cell.dataset.engine = ident.kind
  cell.title = ident.engine.label
  cell.setAttribute('role', 'img')
  cell.setAttribute('aria-label', ident.engine.label)
  cell.append(seal)
  return cell
}

/** The emblem's chip or the letter's square. */
function markCell(ident: Identity): HTMLElement {
  const m = bareMark(ident.mark)
  if (ident.mark.type === 'emblem') { m.classList.add('ch-emblem'); m.title = ident.mark.emblem.name }
  return m
}

/** The cells before a name, in their order. `id`: the person's (USER), a soul's or an agent's. */
export function identityCells(id: string, ident: Identity, opts: CellOptions = {}): HTMLElement[] {
  if (id === USER) {
    const me = span('ch-em me ch-round')
    me.append(glyph('user'))
    return [me]
  }
  if (isBeingId(id)) {
    const face = markCell(ident)
    face.classList.add('ch-round')
    if (opts.crown) face.classList.add('crown')
    return [face]
  }
  if (opts.only === 'mark') return [markCell(ident)]
  const engine = engineCell(ident)
  if (opts.crown) engine.classList.add('crown')
  return opts.only === 'engine' ? [engine] : [engine, markCell(ident)]
}
