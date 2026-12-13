// The broadcast's screen (`!`, P8b), the DOM part: the target row of the box (seals, "N agentes", "+ selo", the type and the mode),
// what goes on the owner's message (its seals, kind and mode, n/m, "leram", the breakdown, the three waves, the boxes to mark, the
// round's close) and the list of a quick question. The broadcast IS the channel's timeline (channel-pane.ts rowEl): these only add
// to the owner's row. No daemon: the pane gives the data and the gestures; every builder makes a fresh element, painted in place.
import { glyph, type GlyphName } from './glyphs.ts'
import {
  BROADCAST_TEXT, DOT_TEXT, sealKey, WAVES, sealLabel, STATE_SEAL, type IdentityDot, type OwnerView, type QuickRow, type Seal, type TallyRow,
} from './broadcast-rules.ts'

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
  seals: readonly Seal[]
  /** How many agents the seals reach; undefined while a pack is not known yet. */
  count: number | undefined
  kind: BroadcastKind
  mode: BroadcastMode
  /** The poll form is open (the type says Enquete). */
  pollOpen: boolean
  /** The "+ selo" row is open under the seals, with these desks. */
  adding?: boolean
  desks?: ReadonlyArray<{ id: string; name: string }>
}

export interface TargetRowActs {
  sum(): void
  seal(key: string): void
  unseal(key: string): void
  add(): void
  /** A chip of the "+ selo" row: its seal on or off. */
  toggle(seal: Seal): void
  kind(k: BroadcastKind): void
  mode(m: BroadcastMode): void
}

/** The target row over the box: "para" [seals] [N agentes] [+ selo], then the type and the mode, then what they mean. */
export function targetRowEl(s: TargetRowState, on: TargetRowActs): HTMLElement {
  const root = el('div', 'bc-target')
  const seals = el('div', 'bc-seals')
  seals.append(el('span', 'bc-lb', 'para'))
  if (s.seals.length === 0) {
    const all = el('span', 'bc-seal')
    const b = button('bc-seal-b', BROADCAST_TEXT.everyone)
    b.title = BROADCAST_TEXT.sumTitle
    b.addEventListener('click', () => on.sum())
    all.append(b)
    seals.append(all)
  }
  for (const seal of s.seals) {
    const key = sealKey(seal)
    const label = sealLabel(seal)
    const chip = el('span', `bc-seal${seal.kind === 'pack' ? ' pack' : ''}`)
    chip.dataset.seal = key
    if (seal.kind === 'state') { chip.dataset.st = seal.state; chip.append(el('span', 'bc-wdot')) }
    const b = button('bc-seal-b', label)
    b.title = BROADCAST_TEXT.sealTitle
    b.addEventListener('click', () => on.seal(key))
    const x = button('bc-seal-x')
    x.title = BROADCAST_TEXT.sealOff(label)
    x.setAttribute('aria-label', BROADCAST_TEXT.sealOff(label))
    x.append(glyph('x'))
    x.addEventListener('click', () => on.unseal(key))
    chip.append(b, x)
    seals.append(chip)
  }
  const sum = button('bc-sum', BROADCAST_TEXT.agents(s.count))
  sum.title = BROADCAST_TEXT.sumTitle
  sum.addEventListener('click', () => on.sum())
  const add = button('bc-add')
  add.title = BROADCAST_TEXT.addSealTitle
  add.setAttribute('aria-expanded', String(s.adding === true))
  add.append(glyph('plus'), BROADCAST_TEXT.addSeal)
  add.addEventListener('click', () => on.add())
  seals.append(sum, add)
  root.append(seals)
  if (s.adding) root.append(sealRowEl(s.seals, s.desks ?? [], on.toggle))

  const kinds = el('div', 'bc-kinds')
  const kindGroup = el('span', 'bc-group')
  kindGroup.setAttribute('role', 'radiogroup')
  kindGroup.setAttribute('aria-label', BROADCAST_TEXT.kindLabel)
  const shown: BroadcastKind = s.pollOpen ? 'poll' : s.kind
  for (const k of ['question', 'quick', 'poll'] as const) {
    const b = button(`ch-btn bc-kind${k === shown ? ' on' : ''}`, BROADCAST_TEXT.kinds[k])
    b.dataset.kind = k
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

export interface OwnerExtras {
  seq: number
  seals: readonly string[]
  kind: 'message' | 'quick' | 'poll'
  mode: BroadcastMode
  view: OwnerView
  tally: readonly TallyRow[]
  marked(row: TallyRow): boolean
  /** The round: open (with its close), closed, or not known yet. */
  round: 'open' | 'closed' | undefined
}

export interface OwnerActs {
  /** Opens the box with the message's target, or with a pack of it. */
  box(row?: TallyRow): void
  mark(row: TallyRow): void
  close(): void
}

/** The "+ selo" row: "mesa" and a toggle chip per desk, then "estado" and a chip per state with its dot; pressed = a seal. */
function sealRowEl(seals: readonly Seal[], desks: ReadonlyArray<{ id: string; name: string }>, toggle: (s: Seal) => void): HTMLElement {
  const row = el('div', 'bc-seal-row')
  const on = new Set(seals.map(sealKey))
  const chip = (seal: Seal, text: string): HTMLButtonElement => {
    const b = button('bc-fchip')
    b.dataset.seal = sealKey(seal)
    b.setAttribute('aria-pressed', String(on.has(sealKey(seal))))
    if (seal.kind === 'state') { b.dataset.st = seal.state; b.append(el('span', 'bc-wdot')) }
    b.append(text)
    b.addEventListener('click', () => toggle(seal))
    return b
  }
  if (desks.length) row.append(el('span', 'bc-lb', BROADCAST_TEXT.sealRow.desk), ...desks.map(d => chip({ kind: 'desk', id: d.id, name: d.name }, d.name)))
  row.append(el('span', 'bc-lb', BROADCAST_TEXT.sealRow.state), ...WAVES.map(st => chip({ kind: 'state', state: st }, BROADCAST_TEXT.sealRow.states[st])))
  return row
}

/** What the broadcast puts on the owner's message: the target's seals, kind and mode, n/m, "leram", the breakdown, the waves, the boxes. */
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
  root.append(head, nm, read)

  if (o.view.waves) {
    const waves = el('div', 'bc-waves')
    for (const w of o.view.waves) {
      const wv = el('div', `bc-wv${w.tot === 0 ? ' idle' : ''}`)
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

  const tally = el('div', 'bc-tally')
  tally.append(el('div', 'bc-tl-h', BROADCAST_TEXT.tallyHead))
  const most = Math.max(1, o.view.m)
  for (const row of o.tally) {
    const on_ = o.marked(row)
    const line = el('div', `bc-tl${on_ ? ' on' : ''}${row.what === 'notReplied' ? ' nr' : ''}`)
    line.dataset.what = row.what
    if (row.n !== undefined) line.dataset.n = String(row.n)
    const pick = button('bc-tl-pick')
    pick.setAttribute('role', 'checkbox')
    pick.setAttribute('aria-checked', String(on_))
    const cb = el('span', 'bc-cb')
    if (on_) cb.append(glyph('bc-check'))
    pick.append(cb, el('span', 'bc-tl-lab', row.label))
    pick.addEventListener('click', () => on.mark(row))
    const bar = el('span', 'bc-tl-bar')
    const fill = el('i', '')
    fill.style.width = `${row.count !== undefined ? (row.count / most) * 100 : 0}%`
    bar.append(fill)
    const n = button('bc-tl-n', row.count !== undefined ? String(row.count) : '…')
    n.title = BROADCAST_TEXT.sealTitle
    n.addEventListener('click', () => on.box(row))
    line.append(pick, bar, n)
    tally.append(line)
  }
  root.append(tally)

  if (o.round !== undefined) {
    const bar = el('div', 'bc-closed')
    if (o.round === 'open') {
      bar.append(glyph('bc-clock'), BROADCAST_TEXT.open, el('span', 'bc-sp'))
      const close = button('ch-btn bc-close', BROADCAST_TEXT.closeRound)
      close.addEventListener('click', () => on.close())
      bar.append(close)
    } else {
      const left = o.view.m - o.view.n
      bar.append(glyph('bc-check'), [BROADCAST_TEXT.closed, ...(o.mode === 'open' && o.kind !== 'poll' ? [BROADCAST_TEXT.closedOpenMode] : []), ...(left > 0 ? [BROADCAST_TEXT.missing(left)] : [])].join(' · '))
    }
    root.append(bar)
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
