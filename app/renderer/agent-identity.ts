// The agent's identity drawn: [engine icon] [emblem OR letter] name (agent-identity-rules.ts has the facts). One piece for
// every list of the app and its extensions, so the same agent reads the same everywhere. A tight place takes the compact
// form: the emblem or letter at full size and the engine as a small seal on its corner. A soul and the person are a circle, with
// no engine in either form.
import { ICON_NAMES, icon, type IconName } from './icons.ts'
import { emblemBadge, emblemOfPanel } from './tab-emblems.ts'
import { identityLabel, identityOf, type Identity, type IdentityInput, type IdentityMark, type UserType } from './agent-identity-rules.ts'
import { hueOf } from './agent-hue.ts'
import { agentRowOf, type AgentRowInput, type RowSeal } from './agent-row-rules.ts'

export { identityOf, letterOf, whoIs, type Identity, type IdentityInput, type UserType } from './agent-identity-rules.ts'
export { agentRowOf, stateSealOf, stateSeals, tabSeals, type AgentRowInput, type RowSeal } from './agent-row-rules.ts'

export interface MarkOptions {
  /** The engine as a seal on the mark's corner, for a place that cannot hold the pair side by side. */
  compact?: boolean
  /** A ring around the mark: the owner of a channel. */
  crown?: boolean
  /** The agent's state on the mark's corner (agent-row-rules.ts `badge`): it takes no width on the line. */
  badge?: RowSeal | undefined
}

/** The letter square: the agent's initial in its own hue (`--aid-hue`), the size of an emblem chip. */
export function letterSquare(letter: string, hue: number): HTMLElement {
  const el = document.createElement('span')
  el.className = 'aid-letter'
  el.style.setProperty('--aid-hue', String(hue))
  el.textContent = letter
  el.setAttribute('aria-hidden', 'true')
  return el
}

function engineIcon(id: Identity): HTMLElement {
  const cell = document.createElement('span')
  cell.className = 'aid-eng'
  const name = (ICON_NAMES as readonly string[]).includes(id.engine.icon) ? id.engine.icon as IconName : 'terminal-window'
  cell.append(icon(name))
  cell.title = id.engine.label
  cell.setAttribute('role', 'img')
  cell.setAttribute('aria-label', id.engine.label)
  cell.dataset.engine = id.kind
  return cell
}

/**
 * The emblem's chip or the letter's square itself, with no wrapper (a row that places and spaces it by its own rules): a circle for a
 * soul, and for the person a circle with a person in it.
 */
export function bareMark(m: IdentityMark, type: UserType = 'agent'): HTMLElement {
  if (type === 'human') {
    const me = document.createElement('span')
    me.className = 'aid-person aid-round'
    me.append(icon('user'))
    return me
  }
  const el = m.type === 'letter' ? letterSquare(m.letter, m.hue) : emblemBadge(m.emblem)
  if (m.type === 'emblem') el.classList.add('aid-emblem')
  if (type === 'soul') el.classList.add('aid-round')
  return el
}

/** The engine's icon as a small seal for the corner of a mark (the tight places); the parent must be `position: relative`. */
export function engineSeal(id: Identity): HTMLElement {
  const seal = engineIcon(id)
  seal.classList.add('aid-seal')
  return seal
}

/** Only the emblem-or-letter mark (for a list that already draws the engine's icon itself). */
export function markOf(id: Pick<Identity, 'mark'> & Partial<Pick<Identity, 'type'>>, opts: Pick<MarkOptions, 'crown' | 'badge'> = {}): HTMLElement {
  const m = id.mark
  const mark = document.createElement('span')
  const round = id.type === 'soul' || id.type === 'human'
  mark.className = `aid-mark${round ? ' aid-round' : ''}${opts.crown ? ' crown' : ''}`
  mark.dataset.mark = id.type === 'human' ? 'person' : m.type
  mark.append(bareMark(m, id.type))
  if (opts.crown && m.type === 'letter') mark.style.setProperty('--aid-hue', String(m.hue))
  if (opts.badge) mark.append(stateBadge(opts.badge))
  return mark
}

/**
 * The state as one badge on the avatar's corner: action (orange, "!"), work (green, pulse) or free (hollow grey), each with its
 * own shape so the colour is not the only sign. Out of the flow (CSS `.aid-badge`): the line has the same width with or without it.
 */
export function stateBadge(seal: RowSeal): HTMLElement {
  const el = document.createElement('b')
  el.className = 'aid-badge'
  el.dataset.state = seal.state ?? 'idle'
  el.title = seal.tip
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', seal.tip)
  return el
}

/** The pair without the name: the engine's icon, then the emblem or the letter; of a soul or the person, only the circle. */
export function identityMark(id: Identity, opts: MarkOptions = {}): HTMLElement {
  const box = document.createElement('span')
  box.className = `aid${opts.compact ? ' compact' : ''}`
  const mark = markOf(id, opts)
  box.dataset.mark = mark.dataset.mark
  if (id.type !== 'agent') { box.append(mark); return box }
  box.dataset.engine = id.kind
  const eng = engineIcon(id)
  box.append(...(opts.compact ? [mark, eng] : [eng, mark]))
  return box
}

/** The whole identity: the pair and the name, one inline unit (the name is plain text; a list that links it draws its own). */
export function identityView(input: IdentityInput, opts: MarkOptions = {}): HTMLElement {
  const id = identityOf(input)
  const root = document.createElement('span')
  root.className = 'aid-view'
  root.title = identityLabel(id)
  const name = document.createElement('span')
  name.className = 'aid-name'
  name.textContent = id.name
  root.append(identityMark(id, opts), name)
  return root
}

/** One seal of a row: its icon (else the state's dot and word, else the owner's letter), tooltip and tone. */
export function rowSeal(seal: RowSeal): HTMLElement {
  const el = document.createElement('span')
  el.className = 'arow-seal'
  el.dataset.seal = seal.kind
  el.dataset.tone = seal.tone
  if (seal.state) el.dataset.state = seal.state
  if (seal.icon) {
    el.append(icon((ICON_NAMES as readonly string[]).includes(seal.icon) ? seal.icon as IconName : 'circle'))
  } else if (seal.kind === 'state') {
    const dot = document.createElement('span')
    dot.className = 'arow-dot'
    el.append(dot, seal.text ?? '')
  } else {
    if (seal.agent) el.style.setProperty('--aid-hue', String(hueOf(seal.agent)))
    el.append(seal.text ?? '')
  }
  el.title = seal.tip
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', seal.tip)
  return el
}

/** The seals of a row, in their order (agent-row-rules.ts); empty when there are none. */
export function rowSeals(seals: readonly RowSeal[]): HTMLElement {
  const box = document.createElement('span')
  box.className = 'arow-seals'
  box.append(...seals.map(rowSeal))
  return box
}

/**
 * The line that names an agent in a list: `{engine}{emblem|letter} {name} … {seals}`. Identity on the left, the agent's state
 * (and its tab's, when given) on the right, all read from its slot (agent-row-rules.ts agentRowOf): a list with no tab draws
 * the same line. `nameEl` lets a list keep its own name element (its class, its italics); absent: plain text.
 */
export function agentRow(input: AgentRowInput, now: number, nameEl?: HTMLElement): HTMLElement {
  const m = agentRowOf(input, now)
  const root = document.createElement('span')
  root.className = 'arow'
  root.dataset.mark = m.identity.mark.type
  const name = nameEl ?? document.createElement('span')
  name.classList.add('aid-name')
  if (!nameEl) name.textContent = m.identity.name
  root.title = identityLabel(m.identity)
  root.append(identityMark(m.identity, { ...(m.badge ? { badge: m.badge } : {}) }), name, rowSeals(m.tail))
  return root
}

/** Where a list finds a profile's extensions (`profile.extensions`, by profile id); computer use reads them. */
export type ProfileExtensionsOf = (profileId: string) => Record<string, unknown> | undefined

/** A row's input from the slot the renderer holds: the emblem the agent wears now and its profile's extensions. */
export function slotRowInput(slot: AgentRowInput['slot'], profileExtensions?: ProfileExtensionsOf, extra: Partial<AgentRowInput> = {}): AgentRowInput {
  return {
    slot,
    emblem: emblemOfPanel(slot.slotId),
    profileExtensions: slot.profileId ? profileExtensions?.(slot.profileId) : undefined,
    ...extra,
  }
}

/** What a pad's group header (resource-pad.ts `ownerMark`) needs: redraw only when the identity's type, engine, emblem or letter changed. */
export function ownerMarkOf(identityFor: (owner: string) => Identity | undefined): { key(owner: string): string; build(owner: string): HTMLElement | undefined } {
  return {
    key: owner => {
      const id = identityFor(owner)
      if (!id) return ''
      const m = id.mark
      return `${id.type}|${id.kind}|${m.type === 'emblem' ? `e${m.emblem.name}${m.emblem.color}${m.emblem.icon}` : `l${m.letter}${m.hue}`}`
    },
    build: owner => { const id = identityFor(owner); return id ? identityMark(id) : undefined },
  }
}
