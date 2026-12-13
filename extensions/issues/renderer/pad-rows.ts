// The rows of the pad "Issues" (renderer/pad.ts): the DOM of a group's header, of an issue's row and of the row "mais N", made once and
// bound only when what they say changed (a bind that writes the same value still costs a mutation record, so it writes nothing).
// The heights are fixed, so the list is a window (VirtualRows): a row exists only while it is in view or pooled.
import { icon } from '../../../app/renderer/icons.ts'
import type { RowEl } from '../../../app/renderer/resource-pad.ts'
import type { Summary } from '../schema.ts'
import { packageMark } from './marks.ts'
import { askWords, asksOf, highlight, momentOf, outcomeOf, sayOf, stateOf, valueOf, waitedFor, type Term } from './pad-rules.ts'

/** The rows' heights (px): a group's header, an issue's row, the row of an issue that waits for the person (two lines of text), the row "mais N". */
export const HEIGHT = { group: 34, issue: 48, you: 64, more: 30 } as const

export interface GroupItem {
  kind: 'group'; key: string
  /** The fold key (`by.group`, `m.<month>`). */
  gkey: string
  title: string; count: number; open: boolean; you: boolean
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
export type PadItem = GroupItem | IssueItem | MoreItem

export const heightOf = (it: PadItem): number => (it.kind === 'group' ? HEIGHT.group : it.kind === 'more' ? HEIGHT.more : it.you ? HEIGHT.you : HEIGHT.issue)

/** What binding needs of the pad. */
export interface RowEnv {
  summary(id: string): Summary | undefined
  now(): number
  terms(): readonly Term[]
  /** The list is not grouped by moment: every row says its state. */
  loose(): boolean
  /** The agent's mark and name as the list draws it; `key` says when it must be drawn again. */
  chip(slot: string | undefined, name: string | undefined, bare: boolean): { key: string; build(): HTMLElement | undefined }
}

type Row = RowEl & { _sig?: string; _ask?: string; _own?: string; _terms?: string }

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
    b.append(caret, el('span', 'ip-gt'), el('span', 'ip-gn'), el('span', 'ip-cnt'), el('b', 'ip-st blocked'), el('span', 'ip-gs'))
    return b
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
  l1.append(title, el('span', 'ip-ask'))
  const l2 = el('span', 'ip-l2')
  const say = el('span', 'ip-rs')
  say.append(el('b', 'ip-al'), el('span', 'ip-rst'))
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
  else bindIssue(r, item, env)
}

function bindGroup(r: Row, g: GroupItem, env: RowEnv): void {
  const sig = [g.gkey, g.title, g.count, g.open, g.you, g.asks, g.blocked, g.note, g.owner ? env.chip(g.owner.slot, g.owner.name, true).key : ''].join('\u0001')
  if (r._sig === sig) return
  r._sig = sig
  r.dataset.g = g.gkey
  r.classList.toggle('you', g.you)
  r.classList.toggle('open', g.open)
  r.setAttribute('aria-expanded', String(g.open))
  const [, t, n, cnt, blocked, note] = Array.from(r.children) as HTMLElement[]
  const title = t!
  // An owner's group carries the agent's mark before its name.
  const own = g.owner ? env.chip(g.owner.slot, g.owner.name, true) : undefined
  if ((own?.key ?? '') !== (r._own ?? '')) {
    r._own = own?.key ?? ''
    r.querySelector('.ip-go')?.remove()
    const mark = own?.build()
    if (mark) { const box = el('span', 'ip-go'); box.append(mark); title.before(box) }
  }
  setText(title, g.title)
  setText(n!, String(g.count))
  const showAsks = !g.open && g.asks > 0 && !g.you
  setHidden(cnt!, !showAsks)
  if (showAsks) { setText(cnt!, String(g.asks)); setTitle(cnt!, `${g.asks} aqui dentro ${g.asks === 1 ? 'espera' : 'esperam'} você`) }
  const showBlocked = !g.open && g.blocked > 0
  setHidden(blocked!, !showBlocked)
  if (showBlocked) setText(blocked!, `${g.blocked} blocked`)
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
  return out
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
  const owner = env.chip(s.owner, s.ownerName, true)
  // The state word shows for a blocked issue, and for every row when the list is not grouped by moment (the group no longer says it).
  const showState = item.closed ? false : state === 'blocked' || env.loose()
  const sig = [item.key, item.you, item.closed, s.title, s.questions, s.delivered, say.lead, say.text, value.text, value.tip, showState ? state : '', owner.key, termsSig, momentOf(s, now)].join('\u0001')
  if (r._sig === sig) return
  r._sig = sig
  r.dataset.id = item.id
  r.classList.toggle('you', item.you)
  r.classList.toggle('closed', item.closed)
  const [main, acts] = Array.from(r.children) as HTMLElement[]
  const [l1, l2] = Array.from(main!.children) as HTMLElement[]
  const [title, ask] = Array.from(l1!.children) as HTMLElement[]
  if (r._terms !== `${s.title}\u0001${termsSig}`) {
    r._terms = `${s.title}\u0001${termsSig}`
    const runs = highlight(s.title, terms)
    if (runs.every((x) => !x.on)) setText(title!, s.title)
    else title!.replaceChildren(...runs.map((x) => (x.on ? el('mark', '', x.text) : document.createTextNode(x.text))))
  }
  setTitle(title!, s.title)
  // The pill: what waits for the person, by kind.
  const askSig = `${s.questions}|${s.delivered}`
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
  if (showState) { setText(st!, state); st!.className = `ip-st ${state}` }
  const [lead, text] = Array.from(sayBox!.children) as HTMLElement[]
  setText(lead!, say.lead ? `${say.lead}:` : '')
  setHidden(lead!, !say.lead)
  setText(text!, say.text)
  setTitle(sayBox!, say.lead ? `${say.lead}: ${say.text}` : say.text)
  setText(val!, value.text)
  setTitle(val!, value.tip)
  const [reopen] = Array.from(acts!.children) as HTMLElement[]
  setHidden(reopen!, !item.closed)
  // The outcome of a closed one is not an ask: the line says it plain.
  if (item.closed) setTitle(sayBox!, outcomeOf(s))
}
