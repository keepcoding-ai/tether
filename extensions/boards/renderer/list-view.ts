// The board seen as a list: a header of columns (issue, momento, agora, owner, tags, mexida), the rows, and the groups. Read only: a
// click on a header sorts what is in sight (passing: it is not saved and touches no order), a click on a group folds it, a click on a row
// opens the issue (the pane's one listener reads `data-open`). Only what is shown is built: a group gives LIST_FIRST rows and "mais"
// gives more; a folded group builds none. A row is rebuilt only when its signature changes; the others stay as they are (reconcile).
// The rules (order, groups) are view-rules.ts; this file only turns them into nodes. No requests, no timers.
import { icon } from '../../../app/renderer/icons.ts'
import type { Summary } from '../../issues/schema.ts'
import {
  GROUP_LABEL, LIST_FIRST, MORE_STEP, SORT_KEYS, daysStill, foldKey, groupsOf, newestFirst, nextSort, sortItems, tokenOf,
  type Grouping, type SortKey, type SortState, type Token,
} from '../view-rules.ts'
import { cardView, type CardView } from './card.ts'
import { el, reconcile, setHidden } from './dom.ts'


export interface RowView extends CardView {
  token: Token
  /** Days without change, said in the "agora" column of the tidy group "paradas". */
  stale: number | undefined
}

/** What a row says of an issue: the card's words plus the moment and, in the group "paradas", the days still. */
export function rowView(s: Summary, now: number, inStale: boolean): RowView {
  return { ...cardView(s, now), token: tokenOf(s), stale: inStale ? daysStill(s, now) : undefined }
}
export const rowSig = (v: RowView): string => JSON.stringify(v)

/** The columns of the header, in order. `tags` has no order of its own. */
export const COLUMNS: readonly { key: SortKey | 'tags'; cls: string; label: string }[] = [
  { key: 'title', cls: 'bd-l-t', label: 'issue' }, { key: 'moment', cls: 'bd-l-m', label: 'momento' }, { key: 'me', cls: 'bd-l-y', label: 'agora' },
  { key: 'owner', cls: 'bd-l-o', label: 'owner' }, { key: 'tags', cls: 'bd-l-g', label: 'tags' }, { key: 'changed', cls: 'bd-l-w', label: 'mexida' },
]

const ALL = '\0all'
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** What the list needs from the pane at each paint. */
export interface ListInput {
  items: readonly Summary[]
  now: number
  grouping: Grouping
  /** Fold keys (`<grouping>.<group>`) that are shut. */
  shut: ReadonlySet<string>
}

interface GroupEl { key: string; section: HTMLElement; head: HTMLButtonElement | undefined; label: HTMLElement | undefined; count: HTMLElement | undefined; rows: HTMLElement; more: HTMLButtonElement; sig: string }

export function buildRow(v: RowView): HTMLElement {
  const row = el('div', 'bd-lr')
  row.dataset.open = v.id
  const t = el('span', 'bd-l-t')
  const b = el('button', 'bd-lt', v.title)
  b.type = 'button'
  b.title = `${v.title}\nClique: abrir a issue`
  t.append(b)
  const m = el('span', 'bd-l-m')
  m.append(el('span', `bd-md ${v.token}`), el('span', 'bd-lmt', v.token))
  const y = el('span', 'bd-l-y')
  if (v.waits) {
    const w = el('span', 'bd-cm')
    w.append(el('span', 'bd-dotm'), el('span', '', v.waits))
    y.append(w)
  } else if (v.stale !== undefined) {
    const n = el('span', 'bd-cn')
    n.append(icon('clock'), el('span', '', `há ${v.stale} dias sem mudança`))
    y.append(n)
  } else if (v.now) {
    const n = el('span', `bd-cn ${v.now.kind === 'blocked' ? 'bk' : ''}`)
    n.append(icon(v.now.kind === 'blocked' ? 'question' : v.now.kind === 'check' ? 'check' : 'circle-half'), el('span', '', v.now.text))
    n.title = v.now.text
    y.append(n)
  }
  const o = el('span', 'bd-l-o')
  const who = el('span', 'bd-who')
  who.append(icon('robot'), el('span', '', v.owner))
  o.append(who)
  const g = el('span', 'bd-l-g')
  for (const tag of v.tags) g.append(el('span', 'bd-tag', tag))
  if (v.moreTags > 0) g.append(el('span', 'bd-dim', `+${v.moreTags}`))
  const w = el('span', 'bd-l-w')
  const time = el('time', '', v.when)
  time.title = v.whenTitle
  w.append(time)
  row.append(t, m, y, o, g, w)
  return row
}

export class ListView {
  readonly element = el('div', 'bd-list')
  /** Rows built since the view was made (the tests count these). */
  built = 0
  private readonly bar = el('div', 'bd-lbar')
  private readonly groupBtn = el('button', 'bd-lgrp')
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

  constructor() {
    this.groupBtn.type = 'button'
    this.groupBtn.dataset.act = 'group'
    this.groupBtn.setAttribute('aria-haspopup', 'menu')
    this.bar.append(el('span', 'bd-sp'), this.groupBtn)
    for (const c of COLUMNS) {
      const cell = el('span', c.cls)
      if (c.key === 'tags') cell.textContent = c.label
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
    this.body.append(this.empty)
    this.element.append(this.bar, this.head, this.body)
  }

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
    const ordered = this.sort ? sortItems(inp.items, this.sort) : [...inp.items].sort(newestFirst)
    const grouped = inp.grouping === 'none' ? undefined : groupsOf(ordered, inp.grouping, inp.now)
    const list = grouped ?? [{ key: ALL, label: '', items: ordered }]
    setHidden(this.empty, list.some((g) => g.items.length > 0))
    const keep = new Set<string>()
    list.forEach((g, i) => {
      keep.add(g.key)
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
      const views = g.items.slice(0, cap).map((s) => rowView(s, inp.now, inp.grouping === 'tidy' && g.key === 'stale'))
      this.built += reconcile(ge.rows, views, (v) => v.id, rowSig, buildRow).length
      const left = g.items.length - views.length
      setHidden(ge.more, left <= 0)
      if (left > 0) ge.more.replaceChildren(icon('caret-down'), el('span', '', left > MORE_STEP ? `mais ${MORE_STEP} de ${left}` : `mais ${left}`))
    })
    for (const [k, ge] of this.groups) if (!keep.has(k)) { ge.section.remove(); this.groups.delete(k) }
  }

  private groupLabel(by: Grouping, key: string, label: string): Node[] {
    const out: Node[] = []
    if (by === 'agent' && key !== '') out.push(icon('robot'))
    if (by === 'tag' && key !== '') { out.push(el('span', 'bd-tag', label)); return out }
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
      section.append(h)
    }
    section.append(rows, more)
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
      this.groupBtn.replaceChildren(icon('tag'), el('span', '', grouping === 'none' ? 'Agrupar' : `Agrupar: ${GROUP_LABEL[grouping]}`), icon('caret-down'))
      this.groupBtn.title = 'Juntar as linhas em grupos, só para olhar'
    }
  }
}
