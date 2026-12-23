// The toolbar's tab search (pure): which tabs match the typed text and in what order. Every tab counts, of any kind
// (agent, shell, browser, note, previews, screens, empty) and wherever it lives (desks, drawer, pads). The DOM is
// session-search.ts; main.ts feeds it the tabs, with the title and the extra searchable text of each (the place is
// looked up only for the rows shown). Below the tabs come the rows of the extensions' sources (TetherUi.search): asked
// through the chooser's feed, merged and kept selected here.
import { SourceFeed, type FeedOptions } from './chooser-feed.ts'
import type { SearchItem, SearchSource } from './ext-api.ts'
import { foldChars, fuzzyMatch } from './fuzzy.ts'
import { folderNameOf } from '../shared/agent-info.ts'
import type { Label } from '../shared/label-rules.ts'

export interface SearchTab {
  /** The pane id. */
  id: string
  /** What the tab shows; may be empty (then the row falls back to the id). */
  title: string
  /** More text that finds the tab without being shown highlighted (a browser's URL, a note's file path). */
  extra?: string | undefined
  /** The slot behind the tab is ended: the row is marked "encerrada". */
  ended?: true | undefined
  /** An ended session with no open pane: it is only listed (below every other tab), never jumped to. */
  listOnly?: true | undefined
  /** The labels the pane wears; their names find the tab too. */
  labels?: readonly Label[] | undefined
}

export interface SearchHit {
  id: string
  /** The text the row shows (the title, or the id when there is none). */
  label: string
  /** Indexes into `label` to highlight. */
  positions: number[]
  score: number
  ended?: true
  listOnly?: true
  labels?: readonly Label[]
}

/** What Enter or a click does on a row: a listed-only row just shows its id; nothing opens, reveals or revives. */
export function activationOf(hit: Pick<SearchHit, 'listOnly'>): 'jump' | 'show-id' {
  return hit.listOnly ? 'show-id' : 'jump'
}

/** The label of an ended session: the person's name > the session title > the last name seen > the folder. */
export function endedLabel(slot: { name?: string | undefined; title?: string | undefined; cwd: string }, lastSeen: string | undefined): string {
  return slot.name || slot.title || lastSeen || folderNameOf(slot.cwd)
}

/** Rows shown at most: the box is a jump, not a listing. */
export const SEARCH_LIMIT = 12

/** Bonus that puts an id prefix match above any fuzzy match of a title. */
const ID_PREFIX = 1000

const folded = (text: string): string => foldChars(text).join('')

/** Whether the label's name holds the typed text (no case, no accents). */
const labelMatches = (label: Label, query: string): boolean => query !== '' && folded(label.name).includes(folded(query))

/**
 * The panes wearing a label whose name holds the typed text, each with that label, in the input order (Ctrl+P's "guias").
 * Listed-only rows have no pane to focus and are left out; a pane's own name does not count.
 */
export function panesByLabel(query: string, tabs: readonly SearchTab[]): { tab: SearchTab; label: Label }[] {
  const q = query.trim()
  return tabs.flatMap(tab => {
    const label = tab.listOnly ? undefined : tab.labels?.find(l => labelMatches(l, q))
    return label ? [{ tab, label }] : []
  })
}

/** Whether the typed text names any of the labels: asked before reading every pane. */
export function namesLabel(query: string, labels: readonly Label[]): boolean {
  return labels.some(l => labelMatches(l, query.trim()))
}

/**
 * The matching tabs, best first: the fuzzy score on the title, or an id prefix (case-insensitive) which ranks on top.
 * A tab whose title does not match may still match on the name of a label it wears, and after those on its extra text
 * (substring, case-insensitive). Listed-only rows (ended sessions) come after every other row. Ties keep the input order
 * (the desks' order). An empty query lists nothing, unless `labelId` filters: then only the tabs wearing that label are
 * searched, all of them.
 */
export function searchTabs(query: string, tabs: readonly SearchTab[], limit = SEARCH_LIMIT, labelId?: string): SearchHit[] {
  const q = query.trim()
  if (q === '' && labelId === undefined) return []
  const lowered = q.toLowerCase()
  const hits: { hit: SearchHit; rank: number; index: number }[] = []
  tabs.forEach((t, index) => {
    if (labelId !== undefined && !t.labels?.some(l => l.id === labelId)) return
    const label = t.title.trim() || t.id
    const fm = q === '' ? undefined : fuzzyMatch(q, label)
    const idPrefix = q !== '' && t.id.toLowerCase().startsWith(lowered)
    // 0: the title or id; 1: a label's name; 2: the extra text.
    let rank = 0
    if (q !== '' && !fm && !idPrefix) {
      if (t.labels?.some(l => labelMatches(l, q))) rank = 1
      else if (t.extra?.toLowerCase().includes(lowered)) rank = 2
      else return
    }
    const score = rank > 0 ? -rank : (fm?.score ?? 0) + (idPrefix ? ID_PREFIX : 0)
    const hit: SearchHit = { id: t.id, label, positions: fm?.positions ?? [], score }
    if (t.ended) hit.ended = true
    if (t.listOnly) hit.listOnly = true
    if (t.labels?.length) hit.labels = t.labels
    hits.push({ hit, rank, index })
  })
  hits.sort((a, b) => Number(!!a.hit.listOnly) - Number(!!b.hit.listOnly) || a.rank - b.rank || b.hit.score - a.hit.score || a.index - b.index)
  return hits.slice(0, limit).map(h => h.hit)
}

/** Chips a search row shows before "+N". */
export const ROW_CHIPS = 2

/** A row's chips: the filtering label first, then those the typed text names, then the rest; `rest` names what "+N" hides. */
export function rowChips(labels: readonly Label[], query: string, labelId?: string): { shown: Label[]; more: number; rest: string } {
  const q = query.trim()
  const weight = (l: Label): number => l.id === labelId ? 0 : labelMatches(l, q) ? 1 : 2
  const ordered = [...labels].sort((a, b) => weight(a) - weight(b))
  const hidden = ordered.slice(ROW_CHIPS)
  return { shown: ordered.slice(0, ROW_CHIPS), more: hidden.length, rest: hidden.map(l => l.name).join(', ') }
}

/** Rows of each source's group at most. */
export const SOURCE_LIMIT = 5

/** What one source says about the typed text; `waiting`: its items are of an older text. */
export interface SourceAnswer { source: SearchSource; items: readonly SearchItem[]; waiting: boolean }

/** What the sources say while the box is open. */
export class SearchAnswers {
  private feed: SourceFeed<SearchItem, SearchItem, string> | undefined
  private readonly opts: Omit<FeedOptions<SearchItem, SearchItem, string>, 'rowOf' | 'exact'>

  constructor(opts: Omit<FeedOptions<SearchItem, SearchItem, string>, 'rowOf' | 'exact'>) { this.opts = opts }

  /** The answers for `text`, asking who must be asked. An empty text asks nobody and drops every wait. */
  read(sources: readonly SearchSource[], text: string): SourceAnswer[] {
    const query = text.trim()
    if (query === '' || sources.length === 0) { this.close(); return [] }
    const feed = this.feed ??= new SourceFeed<SearchItem, SearchItem, string>({
      report: (label, q, err) => console.error(`search source ${label} (query "${q}")`, err),
      ...this.opts,
      rowOf: (_, item) => item,
      exact: true,
    })
    return sources.map(source => ({ source, items: feed.read([{ scope: source.label, source }], query), waiting: feed.waiting(source, query) }))
  }

  /** The box closed: no wait stays, and what arrives later draws nothing. */
  close(): void {
    this.feed?.dispose()
    this.feed = undefined
  }
}

/** A selectable row: a tab (`detail`: what items of its pane add to its right text) or a source's item. */
export interface TabRow { tab: SearchHit; detail?: string; source?: undefined; item?: undefined }
export interface ItemRow { source: SearchSource; item: SearchItem; tab?: undefined; detail?: undefined }
export type SearchRow = TabRow | ItemRow

export interface SearchList {
  tabs: TabRow[]
  groups: { label: string; rows: ItemRow[] }[]
  /** Every selectable row, in the order drawn. */
  rows: SearchRow[]
}

/**
 * The tabs, then one group per source. An item whose pane is an open tab among the rows is not repeated: its detail goes
 * to the tab's row. Items of an older text stay only while their name holds every word typed, so Enter never opens a row
 * that does not fit.
 */
export function searchList(query: string, hits: readonly SearchHit[], answers: readonly SourceAnswer[]): SearchList {
  const tabs: TabRow[] = hits.map(tab => ({ tab }))
  const open = new Map(tabs.filter(r => !r.tab.listOnly).map(r => [r.tab.id, r]))
  const words = folded(query).split(/\s+/).filter(Boolean)
  const groups: SearchList['groups'] = []
  for (const { source, items, waiting } of answers) {
    const rows: ItemRow[] = []
    for (const item of items) {
      const tab = item.paneId === undefined ? undefined : open.get(item.paneId)
      if (tab) {
        if (item.detail) tab.detail = tab.detail ? `${tab.detail} · ${item.detail}` : item.detail
        continue
      }
      if (rows.length === SOURCE_LIMIT) continue
      const name = waiting ? folded(item.name) : ''
      if (!waiting || words.every(w => name.includes(w))) rows.push({ source, item })
    }
    if (rows.length > 0) groups.push({ label: source.label, rows })
  }
  return { tabs, groups, rows: [...tabs, ...groups.flatMap(g => g.rows)] }
}

/** The right text of a tab's row. */
export function tabPlaceText(place: string | undefined, ended: boolean | undefined, detail: string | undefined): string {
  return [place, ended ? 'encerrada' : undefined, detail].filter(Boolean).join(' · ')
}

/** The same row in another listing: a tab by its pane, an item by its source and id. */
export function sameRow(a: SearchRow, b: SearchRow): boolean {
  return a.tab ? a.tab.id === b.tab?.id : a.source === b.source && a.item.id === b.item?.id
}

/** The selection after rows came or went: the same row wherever it is now, else the first. */
export function keptSelection(rows: readonly SearchRow[], selected: SearchRow | undefined): number {
  const i = selected ? rows.findIndex(r => sameRow(selected, r)) : -1
  return i >= 0 ? i : rows.length > 0 ? 0 : -1
}

/** The box's placeholder: the tabs and the noun of each source. */
export function searchPlaceholder(nouns: readonly string[]): string {
  const all = [...new Set(['guia', ...nouns])]
  const last = all.pop()!
  return `Buscar ${all.length > 0 ? `${all.join(', ')} ou ${last}` : last}…`
}

/** What the open list says when it has no row; undefined when it has one. */
export function emptyText(rows: number, waiting: boolean, sources: number): string | undefined {
  if (rows > 0) return undefined
  if (waiting) return 'Buscando…'
  return sources === 0 ? 'Nenhuma guia encontrada' : 'Nada encontrado'
}

/** The next selected row for ↑ (-1) / ↓ (+1), wrapping; -1 when there are no rows. */
export function moveSelection(current: number, delta: number, count: number): number {
  if (count === 0) return -1
  if (current < 0) return delta > 0 ? 0 : count - 1
  return (current + delta + count) % count
}
