// The rows of the pad "Issues" (renderer/pad.ts): the DOM of a group's header, of an issue's row and of the row "mais N", made once and
// bound only when what they say changed (a bind that writes the same value still costs a mutation record, so it writes nothing).
// The heights are fixed, so the list is a window (VirtualRows): a row exists only while it is in view or pooled.
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import type { LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import { fileIcon } from '../../../app/shared/quick-open.ts'
import type { RowEl } from '../../../app/renderer/resource-pad.ts'
import type { Summary } from '../schema.ts'
import { blockedIssuesCount, issueNo, issueSpoken, TAB_OPEN_TIP } from '../words.ts'
import { attachGesture, attachTip, openAttachment } from './block-rules.ts'
import { packageMark } from './marks.ts'
import { headCount } from './pad-cut-rules.ts'
import { ownerAway } from '../away-rules.ts'
import { createdText } from './view-rules.ts'
import { askWords, asksOf, deliveryHow, deliveryTip, highlight, isBlocked, momentOf, outcomeOf, sayOf, stateOf, stateWord, valueOf, waitedFor, type Say, type Term } from './pad-rules.ts'

/** The rows' heights (px): a group's header, an issue's row, the row of an issue that waits for the person (two lines of text), the row "mais N". */
export const HEIGHT = { group: 34, issue: 48, you: 64, more: 30, ask: 116, done: 38 } as const

export interface GroupItem {
  kind: 'group'; key: string
  /** The fold key (`by.group`, `m.<month>`). */
  gkey: string
  title: string; count: number; open: boolean; you: boolean
  /** The list is cut: the group may hold more than the pad knows ("N+"). */
  more?: boolean
  /** What waits for the person inside, shown while folded. */
  asks: number; blocked: number
  /** The line at the end ("2 perguntas · 1 entrega"). */
  note: string
  /** The agent a group by "dono" stands for. */
  owner: { slot: string; name: string } | undefined
}
export interface IssueItem { kind: 'issue'; key: string; id: string; you: boolean; closed: boolean }
/** The row "mais N" (`open`: the group shows all, and the row says "só as `keep` mais antigas"). */
export interface MoreItem { kind: 'more'; key: string; gkey: string; open: boolean; extra: number; keep: number }
/** The box under a row that waits for the person (the answer, or the check of a delivery), and, after the act, the note that keeps its room. */
export interface BoxItem { kind: 'box'; key: string; id: string; done: boolean }
export type PadItem = GroupItem | IssueItem | MoreItem | BoxItem

export const heightOf = (it: PadItem): number =>
  (it.kind === 'group' ? HEIGHT.group : it.kind === 'more' ? HEIGHT.more : it.kind === 'box' ? (it.done ? HEIGHT.done : HEIGHT.ask) : it.you ? HEIGHT.you : HEIGHT.issue)

/** What a box says now (the pad's state of that issue's resolving; a bind reads it, and writes only what changed). */
export interface BoxView {
  /** `q`: a question; `d`: a delivery; `done`: the act is done and the note stays. */
  mode: 'q' | 'd' | 'done'
  lead: string
  text: string
  placeholder: string
  ok: string
  /** True when the field has text (the button then says "Responder"). */
  typed: boolean
  draft: string
  /** Bumped when the field must take `draft` again (a box opened); typing does not bump it. */
  ver: number
  undo: boolean
  busy: boolean
  note: string
}

/** What binding needs of the pad. */
export interface RowEnv {
  summary(id: string): Summary | undefined
  now(): number
  terms(): readonly Term[]
  /** The list is not grouped by moment, or the search names one issue (`#16`): every open row says its state. */
  loose(): boolean
  /** Another issue at sight has this one's number. */
  twin?(id: string): boolean
  /** The agent's mark and name as the list draws it; `key` says when it must be drawn again. */
  chip(slot: string | undefined, name: string | undefined, bare: boolean): { key: string; build(): HTMLElement | undefined }
  /** The issue has its tab open now. */
  tabOpen(id: string): boolean
  /** The issue is chosen (multi-select). */
  picked(id: string): boolean
  /** Every issue of the group is chosen. */
  groupPicked(gkey: string): boolean
  /** The box of the issue, or undefined when it has none. */
  box(id: string): BoxView | undefined
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** Cmd is the link key on macOS (the file's tip says it). */
  mac?: boolean
}

type Row = RowEl & { _sig?: string; _ask?: string; _own?: string; _terms?: string; _ver?: number; _said?: string; _file?: string }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const button = (className: string, action: string, label?: string): HTMLButtonElement => {
  const b = el('button', className)
  b.type = 'button'
  b.dataset.a = action
  if (label) { b.title = label; b.setAttribute('aria-label', label) }
  return b
}
const setText = (e: HTMLElement, text: string): void => { if (e.textContent !== text) e.textContent = text }
const setHidden = (e: HTMLElement, hidden: boolean): void => { if (e.hidden !== hidden) e.hidden = hidden }
const setTitle = (e: HTMLElement, title: string): void => { if (e.title !== title) e.title = title }

// ---- create ---------------------------------------------------------------------------------

export function createRow(kind: string): RowEl {
  if (kind === 'group') {
    const b = button('ip-g', 'fold')
    const caret = el('span', 'ip-gc')
    caret.append(icon('caret-right'))
    const sel = el('span', 'ip-gsel')
    sel.dataset.a = 'selgrp'
    sel.setAttribute('role', 'button')
    b.append(caret, el('span', 'ip-gt'), el('span', 'ip-gn'), el('span', 'ip-cnt'), el('b', 'ip-st blocked'), el('span', 'ip-gs'), sel)
    return b
  }
  if (kind === 'box') {
    const box = el('div', 'ip-bx')
    box.dataset.a = 'bx'
    const line = el('p', 'ip-bx-s')
    line.append(el('b', ''), el('span', ''))
    const field = el('input', 'ip-bx-in')
    field.type = 'text'
    field.autocomplete = 'off'
    field.spellcheck = false
    const buttons = el('div', 'ip-bx-b')
    const ok = button('ip-btn pri', 'bxok')
    const back = button('ip-btn', 'bxback')
    back.textContent = 'Devolver'
    const undo = button('ip-btn quiet', 'bxundo')
    undo.textContent = 'Desfazer'
    undo.title = 'Desfazer (Ctrl+Z)'
    const cancel = button('ip-btn quiet', 'bxx')
    cancel.textContent = 'Fechar'
    buttons.append(ok, back, undo, cancel)
    box.append(line, field, el('p', 'ip-bx-n'), buttons)
    return box
  }
  if (kind === 'more') {
    const b = button('ip-m', 'more')
    const caret = el('span', 'ip-gc')
    caret.append(icon('caret-right'))
    b.append(caret, el('span', 'ip-mt'))
    return b
  }
  const root = el('div', 'ip-row')
  // A press anywhere on the row opens the issue; the buttons inside answer first (the pad reads the nearest `data-a`).
  root.dataset.a = 'row'
  const main = el('span', 'ip-rm')
  const l1 = el('span', 'ip-l1')
  const title = button('ip-rt', 'row')
  const res = button('ip-res', 'resolve')
  const tabOn = el('span', 'ip-tabon')
  tabOn.title = TAB_OPEN_TIP
  tabOn.append(icon('tabs'), el('span', 'ip-vh', TAB_OPEN_TIP))
  tabOn.hidden = true
  // The number is drawn apart and the title's accessible name says it ("issue 16: ..."), so it is heard once.
  const no = el('span', 'ip-no')
  no.setAttribute('aria-hidden', 'true')
  l1.append(no, title, tabOn, el('span', 'ip-ask'), res)
  const l2 = el('span', 'ip-l2')
  const say = el('span', 'ip-rs')
  // The file of a waiting delivery sits between "Entrega:" and its title (hidden when there is none).
  const file = button('ip-fb', 'file')
  file.tabIndex = -1
  file.hidden = true
  say.append(el('b', 'ip-al'), file, el('span', 'ip-rst'))
  l2.append(el('span', 'ip-ro'), el('b', 'ip-st'), say, el('span', 'ip-rv'))
  main.append(l1, l2)
  const acts = el('span', 'ip-acts')
  const reopen = button('ip-ic tx', 'reopen', 'Reabrir: volta para a lista')
  reopen.append(icon('arrow-counter-clockwise'), el('span', 'ip-ict', 'Reabrir'))
  const tab = button('ip-ic', 'tab', 'Abrir em guia (Ctrl+Enter)')
  tab.append(icon('arrow-square-out'))
  const more = button('ip-ic', 'menu', 'Ações da issue (M)')
  more.setAttribute('aria-haspopup', 'menu')
  more.append(icon('dots-three'))
  acts.append(reopen, tab, more)
  root.append(main, acts)
  return root
}

// ---- bind -----------------------------------------------------------------------------------

export function bindRow(row: RowEl, item: PadItem, env: RowEnv): void {
  const r = row as Row
  if (item.kind === 'group') bindGroup(r, item, env)
  else if (item.kind === 'more') bindMore(r, item)
  else if (item.kind === 'box') bindBox(r, item, env)
  else bindIssue(r, item, env)
}

function bindGroup(r: Row, g: GroupItem, env: RowEnv): void {
  const all = env.groupPicked(g.gkey)
  const sig = [g.gkey, g.title, g.count, g.more === true, g.open, g.you, g.asks, g.blocked, g.note, all, g.owner ? env.chip(g.owner.slot, g.owner.name, true).key : ''].join('\u0001')
  if (r._sig === sig) return
  r._sig = sig
  r.dataset.g = g.gkey
  const sel = r.lastElementChild as HTMLElement
  setText(sel, all ? 'soltar grupo' : 'escolher grupo')
  r.classList.toggle('you', g.you)
  r.classList.toggle('open', g.open)
  r.setAttribute('aria-expanded', String(g.open))
  // An owner's group carries the agent's mark before its name: the mark is taken out (or put in) first, and only then are the parts counted, or a row that
  // stood for an owner would read the mark as the title.
  const own = g.owner ? env.chip(g.owner.slot, g.owner.name, true) : undefined
  if ((own?.key ?? '') !== (r._own ?? '')) {
    r._own = own?.key ?? ''
    r.querySelector('.ip-go')?.remove()
    const mark = own?.build()
    if (mark) { const box = el('span', 'ip-go'); box.append(mark); r.querySelector('.ip-gt')!.before(box) }
  }
  const [, t, n, cnt, blocked, note] = Array.from(r.children).filter((c) => !c.classList.contains('ip-go')) as HTMLElement[]
  const title = t!
  setText(title, g.title)
  setText(n!, headCount(g.count, g.more === true))
  const showAsks = !g.open && g.asks > 0 && !g.you
  setHidden(cnt!, !showAsks)
  if (showAsks) { setText(cnt!, String(g.asks)); setTitle(cnt!, `${g.asks} aqui dentro ${g.asks === 1 ? 'espera' : 'esperam'} você`) }
  const showBlocked = !g.open && g.blocked > 0
  setHidden(blocked!, !showBlocked)
  if (showBlocked) setText(blocked!, blockedIssuesCount(g.blocked))
  setText(note!, g.note)
}

function bindMore(r: Row, m: MoreItem): void {
  const sig = `${m.gkey}|${m.open}|${m.extra}|${m.keep}`
  if (r._sig === sig) return
  r._sig = sig
  r.dataset.g = m.gkey
  r.classList.toggle('open', m.open)
  r.setAttribute('aria-expanded', String(m.open))
  setText(r.lastElementChild as HTMLElement, m.open ? `só as ${m.keep} mais antigas` : `mais ${m.extra}`)
}

function bindBox(r: Row, b: BoxItem, env: RowEnv): void {
  const v = env.box(b.id)
  if (!v) return
  const sig = [b.key, v.mode, v.lead, v.text, v.placeholder, v.ok, v.typed, v.undo, v.busy, v.note].join('\u0001')
  const [line, field, note, buttons] = Array.from(r.children) as HTMLElement[]
  const input = field as HTMLInputElement
  // The field takes the draft again only when the box was opened anew (a recycled row shows the draft its issue holds).
  if (r._ver !== v.ver || r.dataset.id !== b.id) { r._ver = v.ver; if (input.value !== v.draft) input.value = v.draft }
  r.dataset.id = b.id
  if (r._sig === sig) return
  r._sig = sig
  r.dataset.mode = v.mode
  const [lead, text] = Array.from(line!.children) as HTMLElement[]
  setText(lead!, v.lead)
  // Only when the words change: typing binds the box too, and a link under the keyboard stays.
  if (r._said !== v.text) { r._said = v.text; text!.replaceChildren(env.linkify(v.text)) }
  setHidden(input, v.mode === 'done')
  if (input.placeholder !== v.placeholder) input.placeholder = v.placeholder
  input.disabled = v.busy
  setText(note!, v.note)
  setHidden(note!, v.note === '')
  const [ok, back, undo, cancel] = Array.from(buttons!.children) as HTMLButtonElement[]
  setText(ok!, v.ok)
  setHidden(ok!, v.mode === 'done')
  ok!.disabled = v.busy
  setHidden(back!, v.mode !== 'd')
  back!.disabled = v.busy
  setHidden(undo!, !v.undo)
  setHidden(cancel!, false)
  setText(cancel!, v.mode === 'done' ? 'Fechar' : 'Cancelar')
}

function pill(s: Summary): HTMLElement[] {
  const a = asksOf(s)
  const out: HTMLElement[] = []
  const one = (n: number, mark: SVGSVGElement): void => {
    const box = el('span', 'ip-ak')
    box.append(mark)
    if (n > 1) { const c = el('span', '', String(n)); c.setAttribute('aria-hidden', 'true'); box.append(c) }
    out.push(box)
  }
  if (a.q > 0) one(a.q, icon('question'))
  if (a.d > 0) one(a.d, packageMark())
  if (a.c) one(a.c, icon('columns'))
  return out
}

/**
 * The button of a delivery: its file (its kind's icon and its name, the tip of an attachment's name), or, with no attachment, the
 * delivery itself ("entrega", the note's icon, `data-item`). `data-icon` names the icon drawn. Redone only when what it shows changed.
 */
function bindFile(r: Row, b: HTMLElement, say: Pick<Say, 'text' | 'file' | 'item'>, mac: boolean): void {
  const { file: name, item } = say
  setHidden(b, name === undefined && item === undefined)
  const key = name !== undefined ? `f|${name}|${mac}` : item !== undefined ? `d|${item}|${say.text}|${mac}` : ''
  if (r._file === key) return
  r._file = key
  delete b.dataset.file
  delete b.dataset.item
  delete b.dataset.icon
  if (name !== undefined) {
    const kind = fileIcon(name) as IconName
    b.replaceChildren(icon(kind), el('span', 'ip-fbn', name))
    b.dataset.icon = kind
    b.dataset.file = name
    b.title = attachTip(name, '', mac)
  } else if (item !== undefined) {
    b.replaceChildren(icon('file-text'), el('span', 'ip-fbn', 'entrega'))
    b.dataset.icon = 'file-text'
    b.dataset.item = item
    b.title = deliveryTip(say.text, mac)
  } else { b.replaceChildren(); b.removeAttribute('title') }
}

/** What opening a delivery's file asks of the pad: where the issue's file is, the app's one door for a file, the line for a refusal. */
export interface FilePorts {
  pathOf(issue: string, name: string): Promise<string>
  open(path: string, how: LinkHow): void
  /** A delivery with no attachment: the issue at that item, in the quick view (`peek`) or in a tab (`open`). */
  item(issue: string, item: string, how: 'peek' | 'open'): void
  say(text: string): void
  mac: boolean
}

/**
 * A press on a delivery's file in a row (a click, or the middle button): the gesture an attachment's name takes, and the file opened that way.
 * A delivery with no attachment opens the issue at its item: a click peeks, the gestures that open a file in a tab open it in a tab.
 * True when the press was on a file (the row then does not open the issue).
 */
export function fileGesture(e: MouseEvent, p: FilePorts): boolean {
  const b = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-a]')
  const name = b?.dataset.a === 'file' ? b.dataset.file : undefined
  const item = b?.dataset.a === 'file' ? b.dataset.item : undefined
  const issue = b?.closest<HTMLElement>('.ip-row')?.dataset.id
  if ((name === undefined && item === undefined) || issue === undefined) return false
  const how = attachGesture(e, p.mac)
  if (how === undefined) return true
  e.preventDefault()
  if (name !== undefined) void openAttachment(p, issue, name, how)
  else if (item !== undefined) p.item(issue, item, deliveryHow(how))
  return true
}

function bindIssue(r: Row, item: IssueItem, env: RowEnv): void {
  const s = env.summary(item.id)
  if (!s) return
  const now = env.now()
  const terms = env.terms()
  const termsSig = terms.map((t) => `${t.k ?? ''}:${t.w}`).join(' ')
  const say = sayOf(s, now)
  const value = item.closed ? valueOf(s, now) : item.you ? { text: waitedFor(s, now), tip: `Espera você ${waitedFor(s, now)}` } : valueOf(s, now)
  const state = stateOf(s)
  const away = ownerAway(s)
  const owner = away === undefined ? env.chip(s.owner, s.ownerName, true) : { key: `away|${away}`, build: () => { const e = el('span', 'aid-name', away); e.title = away; return e } }
  // The state word shows for a blocked issue, and for every row when the list is not grouped by moment (the group no longer says it) or the search names an issue.
  const showState = item.closed ? false : isBlocked(s) || env.loose()
  const picked = env.picked(item.id)
  const resolving = env.box(item.id) !== undefined
  const resWord = item.you && !item.closed && !resolving ? (s.questions > 0 ? 'Responder' : s.delivered > 0 ? 'Conferir' : '') : ''
  const tabbed = env.tabOpen(item.id)
  // Two issues of one number: when each was created tells them apart.
  const made = env.twin?.(item.id) ? createdText(s, now) : ''
  const sig = [item.key, item.you, item.closed, picked, tabbed, resWord, made, s.number, s.title, s.questions, s.delivered, s.choices ?? 0, say.lead, say.text, say.file ?? '', say.item ?? '', value.text, value.tip, showState ? state : '', owner.key, termsSig, momentOf(s, now)].join('\u0001')
  if (r._sig === sig) return
  r._sig = sig
  r.dataset.id = item.id
  r.classList.toggle('you', item.you)
  r.classList.toggle('closed', item.closed)
  r.classList.toggle('sel', picked)
  r.setAttribute('aria-selected', String(picked))
  const [main, acts] = Array.from(r.children) as HTMLElement[]
  const [l1, l2] = Array.from(main!.children) as HTMLElement[]
  const [no, title, tabOn, ask, res] = Array.from(l1!.children) as HTMLElement[]
  setText(no!, issueNo(s.number))
  setHidden(tabOn!, !tabbed)
  setHidden(res!, resWord === '')
  if (resWord) setText(res!, resWord)
  if (r._terms !== `${s.title}\u0001${termsSig}`) {
    r._terms = `${s.title}\u0001${termsSig}`
    const runs = highlight(s.title, terms)
    if (runs.every((x) => !x.on)) setText(title!, s.title)
    else title!.replaceChildren(...runs.map((x) => (x.on ? el('mark', '', x.text) : document.createTextNode(x.text))))
  }
  const spoken = made ? `${issueSpoken(s)}, ${made}` : issueSpoken(s)
  setTitle(title!, spoken)
  if (title!.getAttribute('aria-label') !== spoken) title!.setAttribute('aria-label', spoken)
  // The pill: what waits for the person, by kind.
  const askSig = `${s.questions}|${s.delivered}|${s.choices ?? 0}`
  if (r._ask !== askSig) {
    r._ask = askSig
    const marks = pill(s)
    ask!.replaceChildren(...marks)
    const words = askWords(asksOf(s))
    if (words) { const vh = el('span', 'ip-vh', `espera você: ${words}`); ask!.append(vh); ask!.title = `Espera você: ${words}` } else ask!.removeAttribute('title')
    setHidden(ask!, marks.length === 0)
  }
  const [own, st, sayBox, val] = Array.from(l2!.children) as HTMLElement[]
  if (r._own !== owner.key) {
    r._own = owner.key
    const chip = owner.build()
    own!.replaceChildren(...(chip ? [chip] : []))
  }
  setHidden(st!, !showState)
  if (showState) { setText(st!, stateWord(state)); st!.className = `ip-st ${state}` }
  const [lead, file, text] = Array.from(sayBox!.children) as HTMLElement[]
  const before = [made, say.lead ? `${say.lead}:` : ''].filter(Boolean).join(' · ')
  setText(lead!, made && !say.lead && say.text ? `${made} ·` : before)
  setHidden(lead!, before === '')
  bindFile(r, file!, say, env.mac === true)
  // With a button (the file, or the delivery itself), a row that waits says the title on a line of its own; a one-line row says the button alone.
  const button = say.file !== undefined || say.item !== undefined
  sayBox!.classList.toggle('dv', button)
  setText(text!, say.text)
  setHidden(text!, button && !item.you)
  setTitle(sayBox!, say.lead ? `${say.lead}: ${say.text}` : say.text)
  setText(val!, value.text)
  setTitle(val!, value.tip)
  const [reopen] = Array.from(acts!.children) as HTMLElement[]
  setHidden(reopen!, !item.closed)
  // The outcome of a closed one is not an ask: the line says it plain.
  if (item.closed && !s.choices) setTitle(sayBox!, outcomeOf(s))
}
