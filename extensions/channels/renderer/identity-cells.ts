// What leads each name in a channel, by the app's rule of who is who (agent-identity-rules.ts `whoIs`) and with its marks. An agent has
// its engine's icon and, in a square, its emblem or letter; a soul has only the emblem or letter, in a circle; the person, a circle
// with a person in it. `ch-round` says a circle to the channel's own rules.
import { bareMark, engineSeal } from '../../../app/renderer/agent-identity.ts'
import { whoIs, type Identity, type UserType } from '../../../app/renderer/agent-identity-rules.ts'
import type { LineFrom } from '../rules.ts'
import { glyph } from './glyphs.ts'

/** What the house says someone is; undefined when it does not. */
export type DeclaredType = LineFrom['type']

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

/** The emblem's chip or the letter's, a square or a circle by who it is. */
function markCell(ident: Identity, who: Exclude<UserType, 'human'>): HTMLElement {
  const m = bareMark(ident.mark, who)
  if (ident.mark.type === 'emblem') { m.classList.add('ch-emblem'); m.title = ident.mark.emblem.name }
  return m
}

/** The cells before a name, in their order. */
export function identityCells(id: string, type: DeclaredType, ident: Identity, opts: CellOptions = {}): HTMLElement[] {
  const who = whoIs(id, type)
  if (who === 'human') {
    const me = bareMark(ident.mark, who)
    me.classList.add('ch-em', 'me', 'ch-round')
    return [me]
  }
  if (who === 'soul') {
    const face = markCell(ident, who)
    face.classList.add('ch-round')
    if (opts.crown) face.classList.add('crown')
    return [face]
  }
  if (opts.only === 'mark') return [markCell(ident, who)]
  const engine = engineCell(ident)
  if (opts.crown) engine.classList.add('crown')
  return opts.only === 'engine' ? [engine] : [engine, markCell(ident, who)]
}
