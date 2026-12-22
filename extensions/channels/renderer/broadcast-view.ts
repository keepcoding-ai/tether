// The broadcast's screen (`!`, P8b), the DOM part: the target row of the box (the packs, "N vão receber", the type and the mode),
// what goes on the owner's message (its seals, kind and mode, n/m, "leram", the breakdown, the waves, the groups to mark, the
// round's close) and the list of a quick question. The broadcast IS the channel's timeline (channel-pane.ts rowEl): these only add
// to the owner's row. No daemon: the pane gives the data and the gestures; every builder makes a fresh element, painted in place.
import { glyph, type GlyphName } from './glyphs.ts'
import {
  BROADCAST_TEXT, DOT_TEXT, PACK_TEXT, packKey, packOn, roundLabel, STATE_ONE, STATE_SEAL, STATE_WORDS, warningsOf, WAVES, type IdentityDot, type OwnerView, type Pack, type Packs, type PackWarning, type QuickRow, type Reach, type RoundGroup,
} from './broadcast-rules.ts'
import type { TargetState } from '../rules.ts'

export type BroadcastKind = 'question' | 'quick' | 'poll'
export type BroadcastMode = 'closed' | 'open'

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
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
  /** The row "+ mesas" opens is open, with these desks. */
  adding: boolean
  desks: ReadonlyArray<{ id: string; name: string }>
}

export interface TargetRowActs {
  /** Opens the box, on a pack when given. */
  box(pack?: Pack): void
  toggle(pack: Pack): void
  /** Opens or closes the row of the desks. */
  addDesks(): void
  /** The gesture of a warning line. */
  warned(act: NonNullable<PackWarning['action']>['act']): void
  giveBack(): void
  dropPlus(): void
  kind(k: BroadcastKind): void
  mode(m: BroadcastMode): void
}

/** A control of the target row with a stable name (`data-act`), by which the keyboard finds it again after the row is redrawn. */
function actButton(act: string, className: string, text: string | undefined, run: () => void): HTMLButtonElement {
  const b = button(className, text)
  b.dataset.act = act
  b.addEventListener('click', run)
  return b
}

/** What a redraw of the row must not lose: the control with the keyboard (its `data-act`) and how far the desks are scrolled. */
export interface TargetPlace { act?: string; scroll: number }

export function targetPlace(row: Element | null): TargetPlace {
  const at = document.activeElement
  const act = at instanceof HTMLElement && row?.contains(at) ? at.dataset.act : undefined
  return { ...(act !== undefined ? { act } : {}), scroll: row?.querySelector('.bc-seal-row')?.scrollTop ?? 0 }
}

/** Puts it back in the new row; a control that is gone gives the keyboard to the total. */
export function restoreTargetPlace(row: HTMLElement, place: TargetPlace): void {
  if (place.act !== undefined) {
    const all = [...row.querySelectorAll<HTMLElement>('[data-act]')]
    ;(all.find(b => b.dataset.act === place.act) ?? all.find(b => b.dataset.act === 'sum'))?.focus({ preventScroll: true })
  }
  const desks = row.querySelector('.bc-seal-row')
  if (desks) desks.scrollTop = place.scroll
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

/** The row "+ mesas" opens: a toggle per desk with how many of it receive; none pressed, every desk is in. */
function deskRowEl(s: TargetRowState, toggle: TargetRowActs['toggle']): HTMLElement {
  const row = el('div', 'bc-seal-row')
  row.append(el('span', 'bc-lb', PACK_TEXT.box.desks(s.packs.desks.length)))
  for (const d of s.desks) {
    const pack: Pack = { kind: 'desk', id: d.id, name: d.name }
    const b = actButton(packKey(pack), 'bc-fchip', undefined, () => toggle(pack))
    b.setAttribute('aria-pressed', String(packOn(s.packs, pack)))
    const c = s.reach?.desks.get(d.id)
    b.append(`${d.name} `, el('b', '', c ? `${c.n} de ${c.of}` : '…'))
    row.append(b)
  }
  return row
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
  const add = actButton('desks', 'bc-add', undefined, () => on.addDesks())
  add.title = PACK_TEXT.addDesksTitle
  add.setAttribute('aria-expanded', String(s.adding))
  add.append(glyph('plus'), PACK_TEXT.addDesks)
  row.append(add)
  const n = s.reach?.ids.length
  const sum = actButton('sum', `bc-sum${n === 0 ? ' none' : ''}`, PACK_TEXT.sum(n), () => on.box())
  sum.title = PACK_TEXT.sumTitle
  row.append(sum)
  root.append(row)
  if (s.adding) root.append(deskRowEl(s, on.toggle))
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

export interface OwnerExtras {
  seq: number
  seals: readonly string[]
  kind: 'message' | 'quick' | 'poll'
  mode: BroadcastMode
  view: OwnerView
  groups: readonly RoundGroup[]
  marked(g: RoundGroup): boolean
  /** The agents of a group whose names are open; undefined while closed. */
  names(g: RoundGroup): readonly GroupName[] | undefined
  /** How many have not replied, and whether they are known already (the round's targets were read). */
  missing: number
  canChase: boolean
  /** The round: open (with its close), closed, or not known yet. */
  round: 'open' | 'closed' | undefined
}

export interface OwnerActs {
  /** Opens the box with the message's target. */
  box(): void
  mark(g: RoundGroup): void
  /** Opens or closes a group's names. */
  names(g: RoundGroup): void
  /** "Falar só com quem falta": they become the target. */
  chase(): void
  close(): void
}

/** What the broadcast puts on the owner's message: the target's seals, kind and mode, the groups to mark, who is missing, n/m, "leram", the breakdown, the waves. */
export function ownerExtrasEl(o: OwnerExtras, on: OwnerActs): HTMLElement {
  const root = el('div', 'bc-x')
  root.dataset.seq = String(o.seq)
  const head = el('div', 'bc-row')
  const seals = el('span', 'bc-seals')
  for (const t of o.seals) {
    const chip = el('span', 'bc-seal')
    const b = button('bc-seal-b', t)
    b.title = BROADCAST_TEXT.sealTitle
    b.addEventListener('click', () => on.box())
    chip.append(b)
    seals.append(chip)
  }
  const mode = el('span', 'bc-tag mode')
  mode.append(glyph(o.mode === 'closed' ? 'bc-lock' : 'bc-eye'), BROADCAST_TEXT.modes[o.mode])
  head.append(seals, el('span', 'bc-tag', `msg ${o.seq} · ${BROADCAST_TEXT.kindTag[o.kind]}`), mode)

  const nm = el('div', 'bc-nm')
  const big = el('span', 'bc-big', String(o.view.n))
  big.append(el('small', '', `/${o.view.m}`))
  nm.append(big, el('span', 'bc-lbl', BROADCAST_TEXT.replied), el('span', 'bc-brk', o.view.breakdown))
  const read = el('div', 'bc-nm bc-read')
  read.append(el('span', 'bc-lbl', BROADCAST_TEXT.read(o.view.read, o.view.m)), el('span', 'bc-brk', BROADCAST_TEXT.readHint))
  root.append(head, groupsEl(o, on))
  if (o.missing > 0) {
    const chase = button('ch-btn bc-chase', PACK_TEXT.chase(o.missing))
    chase.disabled = !o.canChase
    chase.addEventListener('click', () => on.chase())
    root.append(chase)
  }
  root.append(nm, read)

  if (o.view.waves) {
    const waves = el('div', 'bc-waves')
    for (const w of o.view.waves) {
      const wv = el('div', 'bc-wv')
      wv.dataset.w = w.wave
      const h = el('div', 'bc-wh')
      h.append(el('span', 'bc-wdot'), el('b', '', w.label), el('span', '', w.status), el('span', 'bc-wn', `${w.got}/${w.tot}`))
      const bar = el('div', 'bc-bar')
      const fill = el('i', '')
      fill.style.width = `${w.tot ? (w.got / w.tot) * 100 : 0}%`
      bar.append(fill)
      wv.append(h, bar)
      waves.append(wv)
    }
    root.append(waves)
  }

  if (o.round !== undefined) {
    const bar = el('div', 'bc-closed')
    if (o.round === 'open') {
      bar.append(glyph('bc-clock'), BROADCAST_TEXT.open, el('span', 'bc-sp'))
      const close = button('ch-btn bc-close', BROADCAST_TEXT.closeRound)
      close.addEventListener('click', () => on.close())
      bar.append(close)
    } else {
      bar.append(glyph('bc-check'), [BROADCAST_TEXT.closed, ...(o.mode === 'open' && o.kind !== 'poll' ? [BROADCAST_TEXT.closedOpenMode] : [])].join(' · '))
    }
    root.append(bar)
  }
  return root
}

/** The groups of the message (receberam, the options, responderam, faltam): the box marks it as a pack, the count opens its names. */
function groupsEl(o: OwnerExtras, on: OwnerActs): HTMLElement {
  const root = el('div', 'bc-tally')
  const most = Math.max(1, o.view.m)
  for (const g of o.groups) {
    const marked = o.marked(g)
    const line = el('div', `bc-tl${marked ? ' on' : ''}${g.what === 'notReplied' ? ' nr' : ''}`)
    line.dataset.what = g.what
    if (g.n !== undefined) line.dataset.n = String(g.n)
    const pick = button('bc-tl-pick')
    pick.setAttribute('role', 'checkbox')
    pick.setAttribute('aria-checked', String(marked))
    const cb = el('span', 'bc-cb')
    if (marked) cb.append(glyph('bc-check'))
    pick.append(cb, el('span', 'bc-tl-lab', g.label))
    pick.addEventListener('click', () => on.mark(g))
    const bar = el('span', 'bc-tl-bar')
    const fill = el('i', '')
    fill.style.width = `${g.count !== undefined ? (g.count / most) * 100 : 0}%`
    bar.append(fill)
    const names = o.names(g)
    const count = g.count !== undefined ? String(g.count) : '…'
    const n = button('bc-tl-n', count)
    n.setAttribute('aria-expanded', String(names !== undefined))
    n.setAttribute('aria-label', BROADCAST_TEXT.groupNames(g.label, count))
    n.append(glyph('caret-down'))
    n.addEventListener('click', () => on.names(g))
    line.append(pick, bar, n)
    root.append(line)
    if (!names) continue
    const list = el('ul', 'bc-names')
    list.setAttribute('aria-label', g.label)
    if (names.length === 0) list.append(el('li', '', BROADCAST_TEXT.groupEmpty))
    for (const a of names) {
      const li = el('li', '')
      if (a.state) { li.dataset.st = a.state; li.title = STATE_ONE[a.state] }
      const where = [...(a.desk ? [a.desk] : []), ...(a.state === 'asleep' ? [BROADCAST_TEXT.groupAsleep] : [])].join(', ')
      li.append(el('span', 'bc-wdot'), a.name, ...(where ? [el('small', '', where)] : []))
      list.append(li)
    }
    root.append(list)
  }
  return root
}

export interface QuickListParts {
  seq: number
  rows: { replied: readonly QuickRow[]; missing: readonly QuickRow[] }
  /** The identity cells of an agent (engine and emblem or letter). */
  cells(id: string, name: string): HTMLElement[]
  /** The reply as a channel's speech (markdown, links, files), for "ver inteira". */
  speech(seq: number): HTMLElement | undefined
  isOpen(id: string): boolean
  toggle(id: string): void
}

/**
 * The quick question's list under the owner's message: "RESPONDERAM · N", one row per agent (identity with "mesa X" under it, the
 * state's seal, the first line of the reply as written and "ver inteira"), then "SEM RESPOSTA · N". Never grouped by meaning.
 */
export function quickListEl(p: QuickListParts): HTMLElement {
  const list = el('ul', 'bc-roll')
  list.dataset.seq = String(p.seq)
  const section = (text: string): HTMLElement => el('li', 'bc-roll-sec', text)
  const row = (r: QuickRow): HTMLElement => {
    const li = el('li', r.state === 'replied' ? 'bc-rr' : 'bc-rr na')
    li.dataset.id = r.id
    const idc = el('span', 'bc-idc')
    const nmc = el('span', 'bc-nmc')
    nmc.append(el('b', '', r.name), el('span', '', [r.desk ? BROADCAST_TEXT.desk(r.desk) : BROADCAST_TEXT.noDesk, ...(r.back ? [BROADCAST_TEXT.backToSleep] : [])].join(' · ')))
    idc.append(identityDot(p.cells(r.id, r.name), r.dot, r.name), nmc)
    const seal = el('span', 'bc-rs')
    seal.dataset.s = r.state
    if (r.state === 'replied') seal.append(glyph('bc-check'))
    seal.append(STATE_SEAL[r.state])
    const ans = el('span', 'bc-ans')
    if (r.reply) {
      ans.append(el('span', 'bc-ans-t', r.reply.line))
      if (r.reply.more) {
        const open = p.isOpen(r.id)
        const more = button('bc-more', open ? BROADCAST_TEXT.less : BROADCAST_TEXT.more)
        more.setAttribute('aria-expanded', String(open))
        more.addEventListener('click', () => p.toggle(r.id))
        ans.append(more)
      }
    }
    li.append(idc, seal, ans)
    if (r.reply?.more && p.isOpen(r.id)) {
      const full = p.speech(r.reply.seq)
      if (full) { full.classList.add('bc-full'); li.append(full) }
    }
    return li
  }
  if (p.rows.replied.length) list.append(section(BROADCAST_TEXT.rollReplied(p.rows.replied.length)), ...p.rows.replied.map(row))
  if (p.rows.missing.length) list.append(section(BROADCAST_TEXT.rollMissing(p.rows.missing.length)), ...p.rows.missing.map(row))
  return list
}
