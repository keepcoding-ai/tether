// The broadcast's screen (`!`, P8b), the DOM part: the target row of the box (the packs, "N vão receber", the type and the mode),
// what goes on the owner's message (its seals, kind and mode on the author's line; the scoreboard, one line that opens on the groups to
// mark, the waves and the round's close) and the answers of a quick question. The broadcast IS the channel's timeline (channel-pane.ts rowEl): these only add
// to the owner's row. No daemon: the pane gives the data and the gestures; every builder makes a fresh element, painted in place.
import { glyph, type GlyphName } from './glyphs.ts'
import {
  BROADCAST_TEXT, DOT_TEXT, PACK_TEXT, packKey, packOn, roundLabel, STATE_ONE, STATE_SEAL, STATE_WORDS, summaryWords, warningsOf, WAVES, type IdentityDot, type OwnerView, type Pack, type Packs, type PackWarning, type QuickRow, type Reach, type RoundGroup,
} from './broadcast-rules.ts'
import type { TargetState } from '../rules.ts'

export type BroadcastKind = 'question' | 'quick' | 'poll'
export type BroadcastMode = 'closed' | 'open'

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const button = (className: string, text?: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  return b
}

/** An identity with its state on it: the dot in the corner (pulsing while woken), the words as its title. */
export function identityDot(cells: readonly HTMLElement[], dot: IdentityDot | undefined, name: string): HTMLElement {
  const idm = el('span', 'bc-idm')
  idm.append(...cells)
  if (dot) {
    idm.dataset.st = dot
    const zz = el('span', 'bc-zz')
    const g: GlyphName | undefined = dot === 'suspenso' ? 'bc-pause' : dot === 'hibernando' ? 'bc-moon' : undefined
    if (g) zz.append(glyph(g))
    idm.append(zz)
    idm.title = `${name}: ${DOT_TEXT[dot]}`
  }
  return idm
}

export interface TargetRowState {
  packs: Packs
  /** Whom the packs reach; undefined while a round of theirs is not read yet. */
  reach: Reach | undefined
  kind: BroadcastKind
  mode: BroadcastMode
  /** The poll form is open (the type says Enquete). */
  pollOpen: boolean
}

export interface TargetRowActs {
  /** Opens the box "Quem recebe": on a pack, on the desks, or on the list of who receives. */
  box(at?: Pack | 'desks'): void
  toggle(pack: Pack): void
  /** The gesture of a warning line. */
  warned(act: NonNullable<PackWarning['action']>['act']): void
  giveBack(): void
  dropPlus(): void
  kind(k: BroadcastKind): void
  mode(m: BroadcastMode): void
}

/** A control with a stable name (`data-act`), by which the keyboard finds it again after its piece is redrawn. */
function actButton(act: string, className: string, text: string | undefined, run: () => void): HTMLButtonElement {
  const b = button(className, text)
  b.dataset.act = act
  b.addEventListener('click', run)
  return b
}

/** The control of `root` with the keyboard, by its stable name: what a redraw of `root` must not lose. */
export function focusedAct(root: Element | null): string | undefined {
  const at = document.activeElement
  return at instanceof HTMLElement && root?.contains(at) ? at.dataset.act : undefined
}

/** Gives the keyboard to that control in the new `root`; when it is gone, to `orElse`, or to the first control there is. */
export function focusAct(root: HTMLElement, act: string, orElse?: string): void {
  const all = [...root.querySelectorAll<HTMLElement>('[data-act]')]
  ;(all.find(b => b.dataset.act === act) ?? all.find(b => b.dataset.act === orElse) ?? all[0])?.focus({ preventScroll: true })
}

/** A chip with its way out: the label opens the box, the x takes it off. */
function chipEl(o: { key: string; label: string; className?: string; off: string }, open: () => void, drop: () => void): HTMLElement {
  const chip = el('span', `bc-seal${o.className ? ` ${o.className}` : ''}`)
  chip.dataset.pack = o.key
  const b = actButton(`open:${o.key}`, 'bc-seal-b', o.label, open)
  b.title = BROADCAST_TEXT.sealTitle
  const x = actButton(`off:${o.key}`, 'bc-seal-x', undefined, drop)
  x.title = o.off
  x.setAttribute('aria-label', o.off)
  x.append(glyph('x'))
  chip.append(b, x)
  return chip
}

/** The lines under the packs: nobody receives, the hibernated that will be woken, the ones left out; each with its gesture. */
export function warningEls(reach: Reach, run: TargetRowActs['warned']): HTMLElement[] {
  return warningsOf(reach).map(w => {
    const line = el('div', `bc-warn${w.kind === 'leftOut' ? '' : ' amber'}`)
    line.dataset.w = w.kind
    line.append(glyph(w.kind === 'nobody' ? 'warning' : 'bc-moon'), el('span', '', w.text))
    const action = w.action
    if (action) line.append(actButton(action.act, 'bc-warn-b', action.label, () => run(action.act)))
    return line
  })
}

/** The target row over the box: "para" [states] | [desks] [groups] [menos N] [mais N] [+ mesas] [N vão receber], then the type and the mode, then what they mean. */
export function targetRowEl(s: TargetRowState, on: TargetRowActs): HTMLElement {
  const root = el('div', 'bc-target')
  const row = el('div', 'bc-seals')
  row.append(el('span', 'bc-lb', 'para'))
  for (const state of WAVES) {
    const pack: Pack = { kind: 'state', state }
    const pressed = packOn(s.packs, pack)
    const b = actButton(packKey(pack), 'bc-fchip', undefined, () => on.toggle(pack))
    b.dataset.st = state
    b.setAttribute('aria-pressed', String(pressed))
    if (pressed) { const mark = el('span', 'bc-on'); mark.append(glyph('bc-check')); b.append(mark) }
    b.append(el('span', 'bc-wdot'), `${STATE_WORDS[state]} `, el('b', '', s.reach ? String(s.reach.states[state].n) : '…'))
    row.append(b)
  }
  row.append(el('span', 'bc-rule'))
  for (const d of s.packs.desks) {
    const pack: Pack = { kind: 'desk', ...d }
    row.append(chipEl({ key: packKey(pack), label: BROADCAST_TEXT.desk(d.name), off: PACK_TEXT.dropDesk(d.name) }, () => on.box(pack), () => on.toggle(pack)))
  }
  for (const round of s.packs.rounds) {
    const pack: Pack = { kind: 'round', round }
    row.append(chipEl({ key: packKey(pack), label: roundLabel(round), className: 'pack', off: PACK_TEXT.dropRound(round) }, () => on.box(pack), () => on.toggle(pack)))
  }
  const minus = s.reach?.minus.length ?? 0, plus = s.reach?.plus.length ?? 0
  if (minus) row.append(chipEl({ key: 'minus', label: PACK_TEXT.minus(minus), className: 'ex', off: PACK_TEXT.giveBack(minus) }, () => on.box(), () => on.giveBack()))
  if (plus) row.append(chipEl({ key: 'plus', label: PACK_TEXT.plus(plus), className: 'ex', off: PACK_TEXT.dropPlus }, () => on.box(), () => on.dropPlus()))
  const add = actButton('desks', 'bc-add', undefined, () => on.box('desks'))
  add.title = PACK_TEXT.addDesksTitle
  add.setAttribute('aria-haspopup', 'dialog')
  add.append(glyph('plus'), PACK_TEXT.addDesks)
  row.append(add)
  const n = s.reach?.ids.length
  const sum = actButton('sum', `bc-sum${n === 0 ? ' none' : ''}`, PACK_TEXT.sum(n), () => on.box())
  sum.title = PACK_TEXT.sumTitle
  sum.setAttribute('aria-haspopup', 'dialog')
  row.append(sum)
  root.append(row)
  if (s.reach) root.append(...warningEls(s.reach, on.warned))

  const kinds = el('div', 'bc-kinds')
  const kindGroup = el('span', 'bc-group')
  kindGroup.setAttribute('role', 'radiogroup')
  kindGroup.setAttribute('aria-label', BROADCAST_TEXT.kindLabel)
  const shown: BroadcastKind = s.pollOpen ? 'poll' : s.kind
  for (const k of ['question', 'quick', 'poll'] as const) {
    const b = button(`ch-btn bc-kind${k === shown ? ' on' : ''}`, BROADCAST_TEXT.kinds[k])
    b.dataset.kind = k
    b.dataset.act = `kind:${k}`
    b.setAttribute('role', 'radio')
    b.setAttribute('aria-checked', String(k === shown))
    b.addEventListener('click', () => on.kind(k))
    kindGroup.append(b)
  }
  const modeGroup = el('span', 'bc-group')
  modeGroup.setAttribute('role', 'radiogroup')
  modeGroup.setAttribute('aria-label', BROADCAST_TEXT.modeLabel)
  for (const m of ['closed', 'open'] as const) {
    const b = button(`ch-btn bc-mode${m === s.mode ? ' on' : ''}`)
    b.dataset.mode = m
    b.dataset.act = `mode:${m}`
    b.setAttribute('role', 'radio')
    b.setAttribute('aria-checked', String(m === s.mode))
    b.append(glyph(m === 'closed' ? 'bc-lock' : 'bc-eye'), BROADCAST_TEXT.modes[m] + (m === 'closed' ? BROADCAST_TEXT.modeDefault : ''))
    b.addEventListener('click', () => on.mode(m))
    modeGroup.append(b)
  }
  kinds.append(el('span', 'bc-lb', BROADCAST_TEXT.kindLabel.toLowerCase()), kindGroup, el('span', 'bc-lb', BROADCAST_TEXT.modeLabel.toLowerCase()), modeGroup)
  const hint = el('div', 'bc-hint')
  hint.append(el('b', '', `${BROADCAST_TEXT.kinds[shown]}, ${BROADCAST_TEXT.modes[s.mode]}: `), `${BROADCAST_TEXT.hint[shown]} ${BROADCAST_TEXT.hint[s.mode]}`)
  root.append(kinds, hint)
  return root
}

/** One agent in the open list of a group. */
export interface GroupName { name: string; desk?: string; state?: TargetState }

export interface OwnerHead {
  seq: number
  seals: readonly string[]
  kind: 'message' | 'quick' | 'poll'
  mode: BroadcastMode
}

/** On the author's line: the target's seals (each opens the box on this message's groups), "msg N · kind" and the mode. */
export function ownerHeadEl(o: OwnerHead, box: () => void): HTMLElement {
  const root = el('span', 'bc-head')
  root.dataset.seq = String(o.seq)
  for (const [i, t] of o.seals.entries()) {
    const chip = el('span', 'bc-seal')
    const b = actButton(`seal:${i}`, 'bc-seal-b', t, box)
    b.title = BROADCAST_TEXT.sealTitle
    chip.append(b)
    root.append(chip)
  }
  const mode = el('span', 'bc-tag mode')
  mode.append(glyph(o.mode === 'closed' ? 'bc-lock' : 'bc-eye'), BROADCAST_TEXT.modes[o.mode])
  root.append(el('span', 'bc-tag', `msg ${o.seq} · ${BROADCAST_TEXT.kindTag[o.kind]}`), mode)
  return root
}

export interface OwnerRound {
  seq: number
  kind: OwnerHead['kind']
  mode: BroadcastMode
  view: OwnerView
  /** The scoreboard's detail is open. */
  open: boolean
  groups: readonly RoundGroup[]
  marked(g: RoundGroup): boolean
  /** The agents of a group whose names are open; undefined while closed. */
  names(g: RoundGroup): readonly GroupName[] | undefined
  /** Everyone the message was for, while "para N agentes" is open. */
  target: readonly GroupName[] | undefined
  /** Whether who has not replied is known already (the round's targets were read). */
  canChase: boolean
  /** The round: open (with its close), closed, or not known yet. */
  round: 'open' | 'closed' | undefined
  /** A quick question's answers. */
  quick?: QuickListParts
}

export interface OwnerActs {
  /** Opens or closes the scoreboard's detail. */
  board(): void
  mark(g: RoundGroup): void
  /** Opens or closes a group's names. */
  names(g: RoundGroup): void
  /** "Falar só com quem falta": they become the target. */
  chase(): void
  close(): void
}

/** What the broadcast puts under the owner's message: who it was for (while open), the scoreboard and, for a quick question, its answers. */
export function ownerRoundEl(o: OwnerRound, on: OwnerActs): HTMLElement {
  const root = el('div', 'bc-round')
  root.dataset.seq = String(o.seq)
  if (o.target) root.append(namesEl(BROADCAST_TEXT.targetNames, o.target))
  const pair = el('div', `bc-pair${o.quick ? ' beside' : ''}`)
  pair.append(boardEl(o, on), ...(o.quick ? [quickListEl(o.quick, () => chaseButton(o.quick!.rows.missing.length, o, on))] : []))
  root.append(pair)
  return root
}

function chaseButton(n: number, o: OwnerRound, on: OwnerActs): HTMLButtonElement {
  const b = actButton('chase', 'ch-btn bc-chase', PACK_TEXT.chase(n), () => on.chase())
  b.disabled = !o.canChase
  return b
}

/** The scoreboard: its line (a button), the round's gestures and, while open, the groups, "leram" and the waves. */
function boardEl(o: OwnerRound, on: OwnerActs): HTMLElement {
  const root = el('div', `bc-x${o.open ? ' open' : ''}`)
  root.dataset.seq = String(o.seq)
  const words = summaryWords(o.view, o.round)
  const line = actButton('board', 'bc-line', undefined, () => on.board())
  line.setAttribute('aria-expanded', String(o.open))
  const text = el('span', 'bc-line-t')
  const big = el('span', 'bc-big')
  big.append(el('b', '', words.count), ` ${BROADCAST_TEXT.replied}`)
  text.append(big)
  if (words.missing || words.round) {
    const sub = el('span', 'bc-sub')
    if (words.missing) sub.append(el('em', '', words.missing))
    if (words.round) sub.append(`${words.missing ? ' · ' : ''}${words.round}`)
    text.append(sub)
  }
  line.append(text, glyph('caret-down'))
  root.append(line)

  // With no answers beside it the gestures follow the line, always in sight. A quick question's foot is under the detail (channels.css
  // hides it while stacked and closed), and its chase is in the answers' own section.
  const foot = el('div', 'bc-foot')
  const missing = o.view.m - o.view.n
  if (!o.quick && missing > 0) foot.append(chaseButton(missing, o, on))
  if (o.round === 'open') foot.append(actButton('close', 'ch-btn bc-close', BROADCAST_TEXT.closeRound, () => on.close()))
  if (!o.quick && foot.childNodes.length) root.append(foot)

  if (o.open) {
    const detail = el('div', 'bc-det')
    detail.append(groupsEl(o, on))
    if (o.view.waves?.length) {
      const waves = el('div', 'bc-waves')
      for (const w of o.view.waves) {
        const wv = el('div', 'bc-wv')
        wv.dataset.w = w.wave
        wv.append(el('span', 'bc-wdot'), el('b', '', w.label), el('span', '', w.status), el('span', 'bc-wn', `${w.got}/${w.tot}`))
        waves.append(wv)
      }
      detail.append(waves)
    }
    if (o.round === 'closed' && o.mode === 'open' && o.kind !== 'poll') detail.append(el('div', 'bc-note', BROADCAST_TEXT.closedOpenMode))
    root.append(detail)
  }
  if (o.quick && foot.childNodes.length) root.append(foot)
  return root
}

/** A list of agents by name, each with its state and desk: to read only. */
function namesEl(label: string, names: readonly GroupName[]): HTMLElement {
  const list = el('ul', 'bc-names')
  list.setAttribute('aria-label', label)
  if (names.length === 0) list.append(el('li', '', BROADCAST_TEXT.groupEmpty))
  for (const a of names) {
    const li = el('li', '')
    if (a.state) li.dataset.st = a.state
    li.title = [a.name, ...(a.desk ? [a.desk] : []), ...(a.state ? [STATE_ONE[a.state]] : [])].join(' · ')
    const where = [...(a.desk ? [a.desk] : []), ...(a.state === 'asleep' ? [BROADCAST_TEXT.groupAsleep] : [])].join(', ')
    li.append(el('span', 'bc-wdot'), el('span', 'bc-name', a.name), ...(where ? [el('small', '', where)] : []))
    list.append(li)
  }
  return list
}

/** The groups of the message (receberam, the options, responderam, faltam): the box marks it as a pack, the count opens its names. "leram" is only told. */
function groupsEl(o: OwnerRound, on: OwnerActs): HTMLElement {
  const root = el('div', 'bc-tally')
  for (const g of o.groups) {
    const marked = o.marked(g)
    const line = el('div', `bc-tl${marked ? ' on' : ''}`)
    line.dataset.what = g.what
    if (g.n !== undefined) line.dataset.n = String(g.n)
    const key = packKey({ kind: 'round', round: g })
    const pick = actButton(`mark:${key}`, 'bc-tl-pick', undefined, () => on.mark(g))
    pick.setAttribute('role', 'checkbox')
    pick.setAttribute('aria-checked', String(marked))
    const cb = el('span', 'bc-cb')
    if (marked) cb.append(glyph('bc-check'))
    const lab = el('span', 'bc-tl-lab', g.label)
    lab.title = g.label
    pick.append(cb, lab)
    const names = o.names(g)
    const count = g.count !== undefined ? String(g.count) : '…'
    const n = actButton(`names:${key}`, 'bc-tl-n', count, () => on.names(g))
    n.setAttribute('aria-expanded', String(names !== undefined))
    n.setAttribute('aria-label', BROADCAST_TEXT.groupNames(g.label, count))
    n.append(glyph('caret-down'))
    line.append(pick, n)
    root.append(line)
    if (names) root.append(namesEl(g.label, names))
    if (g.what === 'received') {
      const read = el('div', 'bc-tl ro')
      read.dataset.what = 'read'
      read.title = BROADCAST_TEXT.readHint
      read.append(el('span', 'bc-tl-lab', BROADCAST_TEXT.read), el('span', 'bc-tl-n', String(o.view.read)))
      root.append(read)
    }
  }
  return root
}

export interface QuickListParts {
  rows: { replied: readonly QuickRow[]; missing: readonly QuickRow[] }
  /** The identity cells of an agent (engine and emblem or letter). */
  cells(id: string, name: string): HTMLElement[]
  /** The reply as a channel's speech (markdown, links, files). */
  reply(seq: number): HTMLElement | undefined
  isOpen(id: string): boolean
  toggle(id: string): void
}

/**
 * The quick question's answers: one row per agent (identity with "mesa X" under it, the whole reply as written; a very long one starts
 * folded), then "SEM RESPOSTA" with its chase and who is missing, each with the state's seal. Never grouped by meaning.
 */
function quickListEl(p: QuickListParts, chase: () => HTMLElement): HTMLElement {
  const list = el('ul', 'bc-roll')
  const row = (r: QuickRow): HTMLElement => {
    const li = el('li', r.reply ? 'bc-rr' : 'bc-rr na')
    li.dataset.id = r.id
    const idc = el('span', 'bc-idc')
    const nmc = el('span', 'bc-nmc')
    nmc.append(el('b', '', r.name), el('span', '', [r.desk ? BROADCAST_TEXT.desk(r.desk) : BROADCAST_TEXT.noDesk, ...(r.back ? [BROADCAST_TEXT.backToSleep] : [])].join(' · ')))
    idc.append(identityDot(p.cells(r.id, r.name), r.dot, r.name), nmc)
    li.append(idc)
    if (!r.reply) {
      const seal = el('span', 'bc-rs', STATE_SEAL[r.state])
      seal.dataset.s = r.state
      li.append(seal)
      return li
    }
    const open = !r.reply.long || p.isOpen(r.id)
    const ans = el('div', `bc-ans${open ? '' : ' folded'}`)
    const said = p.reply(r.reply.seq)
    if (said) ans.append(said)
    if (r.reply.long) {
      const more = actButton(`more:${r.id}`, 'bc-more', open ? BROADCAST_TEXT.less : BROADCAST_TEXT.more, () => p.toggle(r.id))
      more.setAttribute('aria-expanded', String(open))
      ans.append(more)
    }
    li.append(ans)
    return li
  }
  list.append(...p.rows.replied.map(row))
  if (p.rows.missing.length) {
    const head = el('li', 'bc-roll-sec', BROADCAST_TEXT.rollMissing)
    head.append(chase())
    list.append(head, ...p.rows.missing.map(row))
  }
  return list
}
