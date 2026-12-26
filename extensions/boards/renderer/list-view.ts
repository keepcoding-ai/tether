// The board seen as a list: a header of columns (`COLUMNS`), the rows, and the groups. Read only: a
// click on a header sorts what is in sight (passing: it is not saved and touches no order), a click on a group folds it, a click on a row
// opens the issue (the pane's one listener reads `data-open`). Only what is shown is built: a group gives LIST_FIRST rows and "mais"
// gives more; a folded group builds none. A row is rebuilt only when its signature changes; the others stay as they are (reconcile).
// The rules (order, groups) are view-rules.ts and order-rules.ts; this file only turns them into nodes. No requests, no timers; the
// drag (list-drag.ts) lives only while a gesture is on. The list is in the board's own order unless a header sorts it (then there is no grip).
import { icon } from '../../../app/renderer/icons.ts'
import type { Summary } from '../../issues/schema.ts'

import {
  GROUP_LABEL, LIST_FIRST, MORE_STEP, SORT_KEYS, daysStill, foldKey, groupsOf, nextSort, sortItems, tokenName, tokenOf,
  type Grouping, type SortKey, type SortState, type Token,
} from '../view-rules.ts'
import { deskAway } from '../../issues/away-rules.ts'
import { orderItems, unknownIds, type Place } from '../order-rules.ts'
import { gapOf, type BatchView } from '../many-rules.ts'
import { answerSig, buildAnswer, type AnswerView } from './answer-view.ts'
import { buildNow, buildPlan, buildWaits, buildWho, cardView, openTip, titleButton, type CardView } from './card.ts'
import { buildDue, buildTurn, REVIEW_BY } from './turn-view.ts'
import { createDoneBox } from './done-box.ts'
import type { ClosedView } from '../closed-rules.ts'
import type { OwnerLinks } from './agent-piece.ts'
import { drawersLast } from './desk-names.ts'
import { el, reconcile, setHidden } from './dom.ts'
import { ListDrag } from './list-drag.ts'


export interface RowView extends CardView {
  token: Token
  /** Days without change, said in the "agora" column of the tidy group "paradas". */
  stale: number | undefined
  /** In a tidy group that says a cell is missing: that cell offers to fill it. */
  gap: 'tag' | 'owner' | undefined
  /** The name of the issue's desk; empty when it is in none. */
  desk: string
}

/** What a row says of an issue: the card's words plus the moment and, in the group "paradas", the days still. */
export function rowView(s: Summary, now: number, inStale: boolean, gap: 'tag' | 'owner' | undefined = undefined, deskName: (id: string) => string = (id) => id, links?: Pick<OwnerLinks, 'get' | 'identity' | 'drew'>, peeks = false): RowView {
  return { ...cardView(s, now, links, peeks), token: tokenOf(s), stale: inStale ? daysStill(s, now) : undefined, gap, desk: s.desk ? deskName(s.desk) : deskAway(s) ?? '' }
}
export const rowSig = (v: RowView): string => JSON.stringify(v)

/** The columns of the header, in order. The ones with no order of their own are not a `SortKey`. `review` is there only while a row has a deadline (`bd-dues`). */
export const COLUMNS: readonly { key: SortKey | 'plan' | 'review' | 'tags' | 'desk'; cls: string; label: string }[] = [
  { key: 'title', cls: 'bd-l-t', label: 'issue' }, { key: 'moment', cls: 'bd-l-m', label: 'momento' }, { key: 'plan', cls: 'bd-l-p', label: 'plano' }, { key: 'me', cls: 'bd-l-y', label: 'agora' },
  { key: 'review', cls: 'bd-l-v', label: REVIEW_BY }, { key: 'owner', cls: 'bd-l-o', label: 'dono' }, { key: 'tags', cls: 'bd-l-g', label: 'etiquetas' }, { key: 'desk', cls: 'bd-l-d', label: 'mesa' }, { key: 'changed', cls: 'bd-l-w', label: 'mexida' },
]

const ALL = '\0all'
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** What the list needs from the pane at each paint. */
export interface ListInput {
  /** The closed issues' view; `items` then holds only the closed ones shown as rows. */
  closed?: ClosedView
  /** What an owner's name needs to lead to the agent's tab; absent: plain text. */
  agentLinks?: OwnerLinks
  items: readonly Summary[]
  now: number
  grouping: Grouping
  /** Fold keys (`<grouping>.<group>`) that are shut. */
  shut: ReadonlySet<string>
  /** The board's own order (issue ids); absent: nobody placed a row yet, and the rows go newest first. */
  order: readonly string[] | undefined
  /** Issues that entered the cut after the pane was read: the ones the order does not know are "novas no fim". */
  fresh: ReadonlySet<string>
  /** The tidy-up is on (the grouping is then the tidy one) and what the list says when nothing is left. */
  tidy: boolean
  empty: string
  /** The name of a desk, by id (the app's; the id itself when the desk is gone). */
  deskName: (id: string) => string
  /** Alt+click peeks a row (the issues' acts are on). */
  peeks?: boolean
}

/** The one quiet line: what it says, the links beside it and how many other things wait behind "mais". */
export interface QuietLine { text: string; icon: Parameters<typeof icon>[0]; acts: { act: string; label: string; title?: string }[]; more: number; dim?: string }

/** The line of a sorted list, in the words of the pad. */
export const BY: Record<SortKey, string> = { changed: 'Por mexida', title: 'Por nome', owner: 'Por quem dirige', moment: 'Por momento', me: 'Com você primeiro' }

interface GroupEl { key: string; section: HTMLElement; head: HTMLButtonElement | undefined; label: HTMLElement | undefined; count: HTMLElement | undefined; rows: HTMLElement; more: HTMLButtonElement; sig: string }

export function buildRow(v: RowView, links?: OwnerLinks): HTMLElement {
  const row = el('div', v.turn ? 'bd-lr bd-im' : 'bd-lr')
  row.dataset.open = v.id
  const grip = el('span', 'bd-gr')
  grip.dataset.act = 'grip'
  grip.title = 'Arrastar (ou Alt+↑ e Alt+↓)'
  const t = el('span', 'bd-l-t')
  const b = titleButton('bd-lt', v, openTip(v.peeks))
  t.append(b)
  const m = el('span', 'bd-l-m')
  m.append(el('span', `bd-md ${v.token}`), el('span', 'bd-lmt', tokenName(v.token)))
  // The cell stays with no plan: the columns must not move.
  const p = el('span', 'bd-l-p')
  const plan = buildPlan(v.plan)
  if (plan) p.append(plan)
  const y = el('span', 'bd-l-y')
  // One line: what waits for the person wins, then the days of the group "paradas".
  if (v.turn?.turn === 'you') y.append(buildTurn(v.turn, v.turn.reason))
  else if (v.waits) y.append(buildWaits(v.waits))
  else if (v.stale !== undefined) {
    const n = el('span', 'bd-cn')
    n.append(icon('clock'), el('span', '', `há ${v.stale} dias sem mudança`))
    y.append(n)
  } else if (v.turn) y.append(buildTurn(v.turn, v.turn.reason))
  else if (v.now) y.append(buildNow(v.now, v.side))
  const o = el('span', 'bd-l-o')
  if (v.gap === 'owner') {
    const b = el('button', 'bd-gap', 'pôr dono')
    b.type = 'button'; b.dataset.act = 'pickat'; b.dataset.fd = 'owner'
    b.title = 'Dizer quem dirige (O)'
    o.append(b)
  } else {
    const who = buildWho(v, links)
    const oc = el('button', 'bd-oc')
    oc.type = 'button'; oc.dataset.act = 'pickat'; oc.dataset.fd = 'owner'
    oc.title = 'Mudar quem dirige (O)'
    oc.setAttribute('aria-label', 'Mudar quem dirige')
    oc.setAttribute('aria-haspopup', 'listbox')
    oc.append(icon('caret-down'))
    o.append(who, oc)
  }
  const g = el('span', 'bd-l-g')
  const tg = el('button', v.tags.length === 0 && v.gap !== 'tag' ? 'bd-tg bd-tg0' : 'bd-tg')
  tg.type = 'button'; tg.dataset.act = 'pickat'; tg.dataset.fd = 'tag'
  tg.title = v.tags.length === 0 ? 'Pôr uma etiqueta (T)' : 'Mudar as etiquetas (T)'
  tg.setAttribute('aria-label', v.tags.length === 0 ? 'Pôr uma etiqueta' : 'Mudar as etiquetas')
  tg.setAttribute('aria-haspopup', 'listbox')
  for (const tag of v.tags) tg.append(el('span', 'bd-tag', tag))
  if (v.moreTags > 0) tg.append(el('span', 'bd-dim', `+${v.moreTags}`))
  if (v.tags.length === 0) tg.append(icon('plus'), el('span', '', v.gap === 'tag' ? 'pôr etiqueta' : 'etiqueta'))
  g.append(tg)
  const d = el('span', 'bd-l-d')
  const dc = el('button', v.desk === '' ? 'bd-dk bd-dk0' : 'bd-dk')
  dc.type = 'button'; dc.dataset.act = 'pickat'; dc.dataset.fd = 'desk'
  dc.title = v.desk === '' ? 'Pôr numa mesa (D)' : `Na mesa ${v.desk}. Mudar (D)`
  dc.setAttribute('aria-label', v.desk === '' ? 'Pôr numa mesa' : 'Mudar a mesa')
  dc.setAttribute('aria-haspopup', 'listbox')
  if (v.desk === '') dc.append(icon('plus'), el('span', '', 'mesa'))
  else dc.append(icon('monitor'), el('span', '', v.desk))
  d.append(dc)
  const w = el('span', 'bd-l-w')
  const time = el('time', '', v.when)
  time.title = v.whenTitle
  w.append(time)
  const ck = el('button', 'bd-ck')
  ck.type = 'button'; ck.dataset.act = 'ck'
  ck.title = 'Escolher (Espaço). Shift: do último até aqui'
  ck.setAttribute('aria-label', 'Escolher esta issue')
  ck.append(icon('check'))
  row.append(grip, ck, t, m, p, y, buildDue(v.turn), o, g, d, w)
  return row
}

export class ListView {
  readonly element = el('div', 'bd-list')
  /** Rows built since the view was made (the tests count these). */
  built = 0
  private readonly bar = el('div', 'bd-lbar')
  private readonly groupBtn = el('button', 'bd-lgrp')
  private readonly line = el('div', 'bd-lq')
  private readonly undoBar = el('div', 'bd-ln')
  private readonly batch = el('div', 'bd-lbat')
  private readonly sure = el('div', 'bd-lsure')
  private batchSig = ''
  private sureSig = ''
  private chosen: ReadonlySet<string> = new Set()
  /** The closed ones past the latest five: under the groups (done-box.ts). */
  private readonly done = createDoneBox()
  /** The tidy-up is on: the groups are the tidy ones, and nothing here is the board's order. */
  private tidyOn = false
  private emptyText = ''
  private pendingCaps: ReadonlyMap<string, number> | undefined
  private readonly head = el('div', 'bd-lh')
  private readonly body = el('div', 'bd-scroll bd-lbody')
  private readonly heads = new Map<SortKey, HTMLButtonElement>()
  private readonly groups = new Map<string, GroupEl>()
  private readonly caps = new Map<string, number>()
  private readonly empty = el('p', 'bd-kz', 'nenhuma agora')
  /** The order a header chose: this pane's alone, to find things; never the board's (not in the record, not in another place). */
  private sort: SortState | undefined
  private sortSig = ''
  private groupSig = ''
  private lineSig = '\u0000'
  private undoSig = ''
  private readonly drag: ListDrag
  /** The ids in sight of each group, in the order shown (the plain list under ALL): what a move is measured against. */
  private readonly scopes = new Map<string, string[]>()
  /** The ids that entered and are not in the order yet, in the order shown. */
  news: string[] = []
  private cut: string[] = []
  private asked: { issue: string; row: HTMLElement; panel: HTMLElement } | undefined
  private askedFor: string | undefined

  constructor() {
    this.groupBtn.type = 'button'
    this.groupBtn.dataset.act = 'group'
    this.groupBtn.setAttribute('aria-haspopup', 'menu')
    this.bar.append(el('span', 'bd-sp'), this.groupBtn)
    for (const c of COLUMNS) {
      const cell = el('span', c.cls)
      if (c.key === 'plan' || c.key === 'review' || c.key === 'tags' || c.key === 'desk') cell.textContent = c.label
      else {
        const b = el('button')
        b.type = 'button'
        b.dataset.act = 'sort'
        b.dataset.k = c.key
        b.title = `Olhar por ${c.label}, sem mudar a ordem do quadro`
        b.append(el('span', '', c.label))
        this.heads.set(c.key, b)
        cell.append(b)
      }
      this.head.append(cell)
    }
    this.empty.hidden = true
    this.body.append(this.empty, this.done.element)
    this.line.hidden = true
    this.undoBar.hidden = true
    this.batch.hidden = true
    this.sure.hidden = true
    this.element.append(this.bar, this.line, this.head, this.body, this.batch, this.sure, this.undoBar)
    this.drag = new ListDrag({ list: this.element, body: this.body, sorted: () => this.passing(), drop: (id, gk, to) => { this.onDrop?.(id, gk, to) } })
  }

  /** A sort or the tidy-up is on: this order is not the board's, so nothing moves in it. */
  passing(): boolean { return this.sort !== undefined || this.tidyOn }

  /** The pane's answer to a drop. */
  onDrop: ((id: string, group: string | undefined, to: Place) => void) | undefined

  dispose(): void { this.drag.dispose() }

  /** Every id of the cut in the order shown (the sorted one, while a header sorts), before groups. */
  cutIds(): string[] { return this.cut }

  /** The sort a header chose, if any (passing, this place's alone). */
  sorted(): SortState | undefined { return this.sort }
  setSort(st: SortState | undefined): void { this.sort = st; this.caps.clear() }
  /** The ids in sight of a group (undefined: the plain list), in the order shown. */
  scopeOf(group: string | undefined): readonly string[] { return this.scopes.get(group ?? ALL) ?? [] }
  /** Every id in sight, in the order shown, once. */
  shownIds(): string[] { return [...new Set([...this.scopes.values()].flat())] }
  /** The group (undefined: none) a row node belongs to. */
  groupOfRow(row: HTMLElement): string | undefined { return row.closest<HTMLElement>('.bd-gg')?.dataset.gk }

  /** The row of an id in a group, if built. */
  rowEl(id: string, group: string | undefined): HTMLElement | undefined {
    const g = this.groups.get(group ?? ALL)
    return g ? ([...g.rows.children] as HTMLElement[]).find((n) => n.dataset.key === id) : undefined
  }

  /** The rows of a group go at least up to the index `at`, so the one that moved stays in sight. Call before the paint. */
  ensure(group: string | undefined, at: number): void {
    const k = group ?? ALL
    if (at >= (this.caps.get(k) ?? LIST_FIRST)) this.caps.set(k, at + 1)
  }

  /** Focus stays on the row that moved (the reconcile may have taken the node somewhere else). */
  focusRow(id: string, group: string | undefined): void {
    this.rowEl(id, group)?.querySelector<HTMLElement>('.bd-lt')?.focus({ preventScroll: true })
  }

  /** Brings a row into sight: its group shows rows up to it. Returns whether the paint must run again. */
  reveal(id: string): { group: string | undefined } | undefined {
    for (const [k, ids] of this.scopes) if (ids.includes(id)) return { group: k === ALL ? undefined : k }
    return undefined
  }

  scrollToRow(id: string, group: string | undefined): void {
    this.rowEl(id, group)?.scrollIntoView({ block: 'center' })
  }

  /** The quiet line: one, always; with nothing to say it is not there. */
  paintLine(say: QuietLine | undefined): void {
    const sig = say ? JSON.stringify(say) : ''
    if (sig === this.lineSig) return
    this.lineSig = sig
    setHidden(this.line, !say)
    if (!say) { this.line.replaceChildren(); return }
    const out: Element[] = [icon(say.icon), el('span', 'bd-lqt', say.text)]
    if (say.dim) out.push(el('span', 'bd-lqd', say.dim))
    for (const a of say.acts) { const b = el('button', 'bd-lnk', a.label); b.type = 'button'; b.dataset.act = a.act; if (a.title) b.title = a.title; out.push(b) }
    out.push(el('span', 'bd-sp'))
    if (say.more > 0) { const m = el('button', 'bd-lnk', `mais ${say.more}`); m.type = 'button'; m.dataset.act = 'lqmore'; m.setAttribute('aria-haspopup', 'menu'); out.push(m) }
    this.line.replaceChildren(...out)
  }

  /** The note at the foot: what was done to the order, and the way back. */
  paintUndo(text: string | undefined, undoable = true): void {
    const sig = text === undefined ? '' : `${undoable ? '1' : '0'}${text}`
    if (sig === this.undoSig) return
    this.undoSig = sig
    setHidden(this.undoBar, text === undefined)
    if (text === undefined) { this.undoBar.replaceChildren(); return }
    const t = el('span', 'bd-lnt', text)
    t.title = text
    const u = el('button', 'bd-lnk', 'Desfazer')
    u.type = 'button'
    u.dataset.act = 'lundo'
    u.title = 'Desfazer (Ctrl+Z)'
    u.hidden = !undoable
    const x = el('button', 'bd-lnk', '×')
    x.type = 'button'
    x.dataset.act = 'loff'
    x.title = 'Dispensar'
    x.setAttribute('aria-label', 'Dispensar')
    this.undoBar.replaceChildren(t, u, x)
  }

  /**
   * The panel of the issue being answered, inside its row (one node in one row). Rebuilt only when what it says changes; the keyboard goes
   * into its field when it appears and the focus was nowhere or in this pane. Call after `paint`: a rebuilt row loses its panel.
   */
  paintAsk(open: { issue: string; view: AnswerView } | undefined): void {
    const was = this.asked
    if (was && (!open || was.issue !== open.issue || !was.row.isConnected)) {
      if (was.row.isConnected) { was.panel.remove(); was.row.classList.remove('bd-asked') }
      this.asked = undefined
    }
    if (!open) { this.askedFor = undefined; return }
    const at = this.reveal(open.issue)
    const row = at && this.rowEl(open.issue, at.group)
    if (!row) return
    const sig = answerSig(open.view)
    const have = row.querySelector<HTMLElement>(':scope > .bd-ra')
    if (have && have.dataset.sig === sig) { this.asked = { issue: open.issue, row, panel: have }; return }
    const panel = buildAnswer(open.view)
    panel.dataset.sig = sig
    if (have) have.replaceWith(panel); else row.append(panel)
    row.classList.add('bd-asked')
    const fresh = this.askedFor !== open.issue
    this.askedFor = open.issue
    this.asked = { issue: open.issue, row, panel }
    const field = panel.querySelector<HTMLInputElement>('input')
    const on = document.activeElement
    if (field && (!on || on === document.body || this.element.contains(on))) field.focus({ preventScroll: true })
    if (fresh) panel.scrollIntoView({ block: 'nearest' })
  }

  /** The keyboard into the field of the open panel. */
  focusAsk(): void { this.asked?.panel.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }) }

  /** The issue whose panel is open now. */
  askedIssue(): string | undefined { return this.asked?.issue }

  /** The order in sight, for the pane's snapshot. */
  rowsByGroup(): Record<string, string[]> {
    const out: Record<string, string[]> = {}
    for (const [k, g] of this.groups) out[k === ALL ? '' : k] = [...g.rows.children].map((n) => (n as HTMLElement).dataset.key ?? '')
    return out
  }

  /** A click on a header. Starts each column over at the first rows (the order changed). */
  sortBy(k: SortKey): void {
    this.sort = nextSort(this.sort, k)
    this.caps.clear()
  }

  /** The grouping changed: the groups start over at the first rows. */
  regrouped(): void { this.caps.clear() }

  /** "mais" of one group. */
  more(group: string): void { this.caps.set(group, (this.caps.get(group) ?? LIST_FIRST) + MORE_STEP) }

  paint(inp: ListInput): void {
    this.paintHeader(inp.grouping)
    const own = orderItems(inp.order, inp.items)
    const ordered = this.sort ? sortItems(own, this.sort) : own
    this.news = inp.fresh.size > 0 ? unknownIds(inp.order, own.map((s) => s.id)).filter((id) => inp.fresh.has(id)) : []
    this.tidyOn = inp.tidy
    if (inp.empty !== this.emptyText) { this.emptyText = inp.empty; this.empty.textContent = inp.empty }
    this.element.classList.toggle('bd-sorted', this.passing())
    this.scopes.clear()
    this.cut = ordered.map((x) => x.id)
    const made = inp.grouping === 'none' ? undefined : groupsOf(ordered, inp.grouping, inp.now, inp.deskName)
    const grouped = made && inp.grouping === 'desk' ? drawersLast(made) : made
    const list = grouped ?? [{ key: ALL, label: '', items: ordered }]
    this.done.update(inp.closed, inp.now)
    setHidden(this.empty, list.some((g) => g.items.length > 0) || !this.done.element.hidden)
    const keep = new Set<string>()
    let dues = false
    list.forEach((g, i) => {
      keep.add(g.key)
      this.scopes.set(g.key, g.items.map((s) => s.id))
      const ge = this.groupEl(g.key, grouped !== undefined)
      if (this.body.children[i + 1] !== ge.section) this.body.insertBefore(ge.section, this.body.children[i + 1] ?? null)
      const shut = grouped !== undefined && inp.shut.has(foldKey(inp.grouping, g.key))
      if (ge.head && ge.label && ge.count) {
        const sig = `${g.label}|${g.items.length}|${shut}|${inp.grouping}|${g.key}`
        if (sig !== ge.sig) {
          ge.sig = sig
          ge.head.setAttribute('aria-expanded', String(!shut))
          ge.head.title = shut ? 'Abrir' : 'Recolher'
          ge.head.dataset.g = g.key
          ge.label.replaceChildren(...this.groupLabel(inp.grouping, g.key, g.label))
          ge.count.textContent = String(g.items.length)
          ge.section.setAttribute('aria-label', `${g.label}, ${plural(g.items.length, 'issue', 'issues')}`)
        }
      }
      if (ge.more.dataset.g !== g.key) ge.more.dataset.g = g.key
      if (shut) { if (ge.rows.firstChild) ge.rows.replaceChildren(); setHidden(ge.more, true); return }
      const cap = this.caps.get(g.key) ?? LIST_FIRST
      const gap = gapOf(g.key, inp.grouping)
      const views = g.items.slice(0, cap).map((s) => rowView(s, inp.now, inp.grouping === 'tidy' && g.key === 'stale', gap, inp.deskName, inp.agentLinks, inp.peeks))
      dues ||= views.some((v) => v.turn?.due !== undefined)
      const made = reconcile(ge.rows, views, (v) => v.id, rowSig, (v) => buildRow(v, inp.agentLinks))
      this.built += made.length
      if (this.chosen.size > 0) for (const n of made) if (this.chosen.has(n.dataset.key ?? '')) this.mark(n, true)
      const left = g.items.length - views.length
      setHidden(ge.more, left <= 0)
      if (left > 0) ge.more.replaceChildren(icon('caret-down'), el('span', '', left > MORE_STEP ? `mais ${MORE_STEP} de ${left}` : `mais ${left}`))
    })
    for (const [k, ge] of this.groups) if (!keep.has(k)) { ge.section.remove(); this.groups.delete(k) }
    if (this.element.classList.contains('bd-dues') !== dues) this.element.classList.toggle('bd-dues', dues)
    this.groupMarks()
  }

  // ---- choosing ----------------------------------------------------------------------------------

  private mark(row: HTMLElement, on: boolean): void {
    row.classList.toggle('bd-ch', on)
    row.setAttribute('aria-selected', String(on))
  }

  /** What is chosen now: only the rows whose state changed are written. */
  setChosen(set: ReadonlySet<string>): void {
    if (set === this.chosen) return
    this.chosen = set
    this.element.classList.toggle('bd-picking', set.size > 0)
    for (const row of this.body.querySelectorAll<HTMLElement>('.bd-lr')) {
      const on = set.has(row.dataset.key ?? '')
      if (row.classList.contains('bd-ch') !== on) this.mark(row, on)
    }
    this.groupMarks()
  }

  /** The box of each group's head: all of it chosen, some of it, none. */
  private groupMarks(): void {
    for (const [k, ge] of this.groups) {
      if (!ge.head) continue
      const ids = this.scopes.get(k) ?? []
      const n = ids.reduce((c, x) => c + (this.chosen.has(x) ? 1 : 0), 0)
      const all = ids.length > 0 && n === ids.length
      const half = n > 0 && !all
      const box = ge.section.querySelector('.bd-gck')
      if (!box) continue
      if (box.classList.contains('bd-on') !== all) box.classList.toggle('bd-on', all)
      if (box.classList.contains('bd-half') !== half) box.classList.toggle('bd-half', half)
    }
  }

  /** The batch bar: what is chosen and the acts that fit; with nothing chosen it is not there. */
  paintBatch(v: BatchView | undefined): void {
    const sig = v ? JSON.stringify(v) : ''
    if (sig === this.batchSig) return
    this.batchSig = sig
    setHidden(this.batch, !v)
    if (!v) { this.batch.replaceChildren(); return }
    const head = el('span', 'bd-lbn')
    head.append(el('b', '', v.n === 1 ? '1 escolhida' : `${v.n} escolhidas`))
    if (v.hidden > 0) head.append(el('span', 'bd-dim', `${v.hidden} fora da vista`))
    const out: Element[] = [head, el('span', 'bd-sp')]
    for (const a of v.acts) {
      const b = el('button', 'bd-btn')
      b.type = 'button'; b.dataset.act = 'bmany'; b.dataset.k = a.kind
      b.title = a.title
      b.append(icon(a.icon), el('span', '', a.label))
      if (a.fit) b.append(el('i', '', a.fit))
      if (a.kind !== 'close' && a.kind !== 'suspend') b.setAttribute('aria-haspopup', 'listbox')
      out.push(b)
    }
    const off = el('button', 'bd-lnk')
    off.type = 'button'; off.dataset.act = 'boff'
    off.title = 'Soltar as escolhidas (Esc)'
    off.append('Soltar ', el('kbd', '', 'Esc'))
    out.push(off)
    this.batch.replaceChildren(...out)
  }

  /** The question before an act on more than 20 issues. */
  paintSure(q: { text: string; detail: string; go: string; input?: string; toggle?: { label: string; on: boolean } } | undefined): void {
    const sig = q ? JSON.stringify(q) : ''
    if (sig === this.sureSig) return
    this.sureSig = sig
    setHidden(this.sure, !q)
    if (!q) { this.sure.replaceChildren(); return }
    this.sure.setAttribute('role', 'alertdialog')
    this.sure.setAttribute('aria-label', q.text)
    const no = el('button', 'bd-btn', 'Cancelar')
    no.type = 'button'; no.dataset.act = 'sureno'
    const yes = el('button', 'bd-btn bd-pri', q.go)
    yes.type = 'button'; yes.dataset.act = 'sureyes'
    const t = el('span', 'bd-lsq')
    t.append(el('b', '', q.text), el('span', 'bd-dim', q.detail))
    if (q.toggle) {
      const tg = el('button', 'bd-lnk')
      tg.type = 'button'; tg.dataset.act = 'suretoggle'
      tg.setAttribute('role', 'checkbox'); tg.setAttribute('aria-checked', String(q.toggle.on))
      tg.append(icon(q.toggle.on ? 'check' : 'circle'), el('span', '', q.toggle.label))
      this.sure.replaceChildren(t, tg, el('span', 'bd-sp'), no, yes)
      yes.focus({ preventScroll: true })
      return
    }
    if (q.input === undefined) {
      this.sure.replaceChildren(t, el('span', 'bd-sp'), no, yes)
      yes.focus({ preventScroll: true })
      return
    }
    const why = el('input', 'bd-lsi')
    why.type = 'text'; why.placeholder = q.input; why.setAttribute('aria-label', q.input)
    this.sure.replaceChildren(t, why, el('span', 'bd-sp'), no, yes)
    why.focus({ preventScroll: true })
  }

  /** What was typed in the question's field (empty when it has none). */
  sureValue(): string { return this.sure.querySelector<HTMLInputElement>('.bd-lsi')?.value ?? '' }

  /** Where the list is now: the scroll, how many rows each group had built, and the row that has the keyboard (the tidy-up's way back). */
  here(): { top: number; caps: ReadonlyMap<string, number>; focus: string | undefined } {
    const on = document.activeElement
    return { top: this.body.scrollTop, caps: new Map(this.caps), focus: on && this.element.contains(on) ? on.closest<HTMLElement>('.bd-lr')?.dataset.key : undefined }
  }

  /** The rows each group had built, to be put back at the next paint (the grouping changes then, which starts them over). */
  restore(caps: ReadonlyMap<string, number>): void { this.pendingCaps = caps }
  scrollTo(top: number): void { this.body.scrollTop = top }

  /** The keyboard into the row of an issue, in whichever group it is built. */
  focusAny(id: string): boolean {
    for (const g of this.groups.values()) {
      const row = ([...g.rows.children] as HTMLElement[]).find((n) => n.dataset.key === id)
      const b = row?.querySelector<HTMLElement>('.bd-lt')
      if (b) { b.focus({ preventScroll: true }); return true }
    }
    return false
  }

  /** The list's own element for the chooser: it opens inside the place. */
  get host(): HTMLElement { return this.element }

  private groupLabel(by: Grouping, key: string, label: string): Node[] {
    const out: Node[] = []
    if (by === 'agent' && key !== '') out.push(icon('robot'))
    if (by === 'tag' && key !== '') { out.push(el('span', 'bd-tag', label)); return out }
    if (by === 'desk' && key !== '') out.push(icon('monitor'))
    out.push(el('span', 'bd-gt', label))
    if (by === 'tidy' && key === 'stale') out.push(el('span', 'bd-kn bd-gs', 'sem mudança há 5 dias ou mais'))
    return out
  }

  private groupEl(key: string, withHead: boolean): GroupEl {
    let g = this.groups.get(key)
    if (g && (g.head !== undefined) === withHead) return g
    g?.section.remove()
    const section = el('section', 'bd-gg')
    const rows = el('div', 'bd-lrows')
    const more = el('button', 'bd-more')
    more.type = 'button'
    more.dataset.act = 'lmore'
    more.hidden = true
    let head: HTMLButtonElement | undefined, label: HTMLElement | undefined, count: HTMLElement | undefined
    if (withHead) {
      const h = el('h3', 'bd-gh')
      head = el('button', 'bd-gb')
      head.type = 'button'
      head.dataset.act = 'gfold'
      label = el('span', 'bd-gl')
      count = el('span', 'bd-kn')
      head.append(icon('caret-right'), label, count)
      h.append(head)
      const gck = el('button', 'bd-gck')
      gck.type = 'button'; gck.dataset.act = 'gck'; gck.dataset.g = key
      gck.title = 'Escolher o grupo todo (Espaço)'
      gck.setAttribute('aria-label', 'Escolher o grupo todo')
      gck.append(icon('check'))
      h.append(gck)
      section.append(h)
    }
    section.append(rows, more)
    if (withHead) section.dataset.gk = key
    g = { key, section, head, label, count, rows, more, sig: '' }
    this.groups.set(key, g)
    return g
  }

  private paintHeader(grouping: Grouping): void {
    const sig = this.sort ? `${this.sort.sort}${this.sort.desc ? '-' : '+'}` : ''
    if (sig !== this.sortSig) {
      this.sortSig = sig
      this.caps.clear()
      for (const k of SORT_KEYS) {
        const b = this.heads.get(k)
        if (!b) continue
        const on = this.sort?.sort === k
        b.classList.toggle('on', on)
        if (on) b.setAttribute('aria-pressed', 'true'); else b.removeAttribute('aria-pressed')
        b.replaceChildren(el('span', '', COLUMNS.find((c) => c.key === k)!.label), ...(on ? [icon(this.sort!.desc ? 'caret-up' : 'caret-down')] : []))
      }
    }
    if (grouping !== this.groupSig) {
      this.groupSig = grouping
      this.caps.clear()
      if (this.pendingCaps) { for (const [k, v] of this.pendingCaps) this.caps.set(k, v); this.pendingCaps = undefined }
      this.groupBtn.replaceChildren(icon('tag'), el('span', '', grouping === 'none' ? 'Agrupar' : `Agrupar: ${GROUP_LABEL[grouping]}`), icon('caret-down'))
      this.groupBtn.title = 'Juntar as linhas em grupos, só para olhar'
    }
  }
}
