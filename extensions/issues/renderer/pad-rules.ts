// The pure rules of the pad "Issues" (renderer/pad.ts): the moment an issue is in, the groups and their order, the search terms and
// the filter chips with their suggestions, the cut of a long group, the words of a row, the months of the closed view and the strip.
// No DOM, no clock (`now` comes in), no requests; the names and words are the ones of the validated page (tether-issue-concept).
// A rule that looks at an issue reads its Summary only: the pad never holds a document.
import { EXTERNAL_HINT, openHint, type LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import type { Summary } from '../schema.ts'
import { deskAway, ownerAway } from '../away-rules.ts'
import { newerSummary } from './doc-rules.ts'
import { choicesText, waitingPause } from './view-rules.ts'
import { BLOCKED_ISSUES, PAUSE_MANY, PROP_LABEL, STAGE_MANY, TAG_WORD, STAGE_NAME, PAUSE_NAME, WITH_BLOCKED_STEP } from '../words.ts'

export const DAY = 864e5
/** An open issue with no change for this many days is "parada". */
export const STALE_DAYS = 5
/** How many of "Espera você" show before the row "mais N". */
export const TOP = 5

// ---- words ---------------------------------------------------------------------------------

/** Lower case without accents: what a search compares. */
export const fold = (s: string): string => [...String(s)].map((c) => c.normalize('NFD')[0]!.toLowerCase()).join('')
export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** How long ago, as the page says it: "instantes", "12 min", "3 h", "4 d", "2 meses". */
export function ago(at: number, now: number): string {
  const m = (now - at) / 6e4
  if (m < 1) return 'instantes'
  if (m < 60) return `${Math.round(m)} min`
  if (m < 1440) return `${Math.round(m / 60)} h`
  const d = Math.round(m / 1440)
  return d < 60 ? `${d} d` : `${Math.round(d / 30)} meses`
}
/** "agora" in the first minute, else `ago`. */
export const since = (at: number, now: number): string => (now - at < 6e4 ? 'agora' : ago(at, now))

export const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'] as const
/** "12 dez". */
export function dayWords(at: number): string {
  const d = new Date(at)
  return `${d.getDate()} ${MONTHS[d.getMonth()]!.slice(0, 3)}`
}

/** When the issue last changed (ms). */
export const touchedAt = (s: Pick<Summary, 'updated'>): number => Date.parse(s.updated)
/** Since when the person is waited for (ms): `askSince`, else the last change. */
export const waitAt = (s: Pick<Summary, 'askSince' | 'updated'>): number => Date.parse(s.askSince ?? s.updated)

/**
 * An issue the person is answering in the list, or just answered: it still waits for her, and since when it did as the box opened
 * (`since`, ms), whatever her answer changed. So its row keeps its place in "Esperam você" and what it says of the wait.
 */
export const heldRow = (s: Summary, since: number): Summary => ({ ...s, withYou: s.withYou || 1, askSince: new Date(since).toISOString() })
/** After "Desfazer": the summary says the question is open again (it waits for her, and since no later than it did). */
export const waitsAgain = (s: Summary, since: number): boolean => s.withYou > 0 && waitAt(s) <= since

// ---- the moment ----------------------------------------------------------------------------

const cap = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1)
export type Moment = 'you' | 'doing' | 'impeded' | 'presenting' | 'stale' | 'planning' | 'suspended' | 'hibernated'
/** The groups of "momento", in the page's order. */
export const MOMENTS: readonly (readonly [Moment, string])[] = [
  ['you', 'Esperam você'], ['doing', cap(STAGE_MANY.doing)], ['impeded', cap(STAGE_MANY.impeded)], ['presenting', cap(STAGE_MANY.presenting)], ['stale', 'Paradas'], ['planning', cap(STAGE_MANY.planning)], ['suspended', cap(PAUSE_MANY.suspended)], ['hibernated', cap(PAUSE_MANY.hibernated)],
]
/** Groups that start folded while nothing is searched. */
export const SHUT: ReadonlySet<string> = new Set(['suspended', 'hibernated'])

/** The group an open issue is in: what waits for the person first, then a pause, then no change for days, then the stage. */
export function momentOf(s: Summary, now: number): Moment {
  if (s.withYou > 0) return 'you'
  if (s.pause) return s.pause.kind
  if (now - touchedAt(s) >= STALE_DAYS * DAY) return 'stale'
  return s.stage === 'closed' ? 'planning' : s.stage
}

/** The word of a `stateOf` key, as the pad shows it. */
export function stateWord(state: string): string {
  if (state === 'blocked') return WITH_BLOCKED_STEP
  if (state === 'suspended' || state === 'hibernated') return PAUSE_NAME[state]
  return STAGE_NAME[state as keyof typeof STAGE_NAME] ?? state
}

/** The state word beside the title: a pause, "blocked" when a step is blocked and none is doing in an issue that is not `impeded` (a delivery came back), else the stage. */
export function stateOf(s: Summary): string {
  if (s.stage === 'closed') return 'closed'
  if (s.pause) return s.pause.kind
  return s.stage !== 'impeded' && s.counts.blocked > 0 && s.counts.doing === 0 ? 'blocked' : s.stage
}
/** Impeded, or with a blocked step and none doing; an issue at rest is not. */
export const isBlocked = (s: Summary): boolean => { const state = stateOf(s); return state === 'impeded' || state === 'blocked' }

// ---- search terms and filters --------------------------------------------------------------

export type TermKind = 'tag' | 'owner' | 'desk'
/** A word of the search: in any field, in one (`k`), or `no`, the number of one issue (`#16`). */
export interface Term { k?: TermKind | 'no'; w: string }
const PREFIX: Record<string, TermKind> = { tag: 'tag', etiqueta: 'tag', '#': 'tag', dono: 'owner', '@': 'owner', mesa: 'desk', '※': 'desk' }
/** The words of the search; `etiqueta:x` (and `tag:x`, still), `#x`, `dono:x`, `@x`, `mesa:x` and `※x` look only at that field. `#16`, digits alone, is the issue 16: a tag of that name is `etiqueta:16`. */
export function parseTerms(q: string): Term[] {
  return fold(q).split(/\s+/).filter(Boolean).map((w) => {
    const no = /^#(\d+)$/.exec(w)
    if (no) return { k: 'no', w: no[1]! }
    const m = /^(tag:|etiqueta:|dono:|mesa:|[#@※])(.+)$/.exec(w)
    return m ? { k: PREFIX[m[1]!.replace(':', '')]!, w: m[2]! } : { w }
  })
}

/** The words the daemon searches for these terms: the plain ones, and a number as the daemon has it ("#16"). */
export const daemonWords = (terms: readonly Term[]): string[] => terms.flatMap((t) => (t.k === undefined ? [t.w] : t.k === 'no' ? [`#${t.w}`] : []))

/** The number of the one issue the search names with `#16`; undefined when it names none. */
export function numberAsked(terms: readonly Term[]): number | undefined {
  const t = terms.find((x) => x.k === 'no')
  return t && (Number(t.w) || undefined)
}

/** What the rules need to know of the world: the name of a desk (`''` or absent: out of every desk). */
export interface Names { desk(id: string | undefined): string }
const ownerName = (s: Summary): string => s.ownerName ?? ''

/** Does the term hold for the issue? A term with no field looks at the number (whole), title, owner, tags and desk. */
export function hit(s: Summary, t: Term, names: Names): boolean {
  const o = fold(ownerName(s)), d = fold(s.away?.desk ?? names.desk(s.desk)), g = s.tags.map(fold)
  if (t.k === 'tag') return g.some((x) => x.startsWith(t.w))
  if (t.k === 'owner') return o.includes(t.w)
  if (t.k === 'desk') return d.startsWith(t.w)
  if (t.k === 'no') return s.number > 0 && s.number === Number(t.w)
  return (s.number > 0 && String(s.number) === t.w) || fold(s.title).includes(t.w) || o.includes(t.w) || g.some((x) => x.startsWith(t.w)) || d.startsWith(t.w)
}

export type FilterKind = TermKind | 'ask' | 'blocked'
export interface Filter { k: FilterKind; v: string }
export const FILTER_WORD: Record<FilterKind, string> = { tag: TAG_WORD.one, owner: PROP_LABEL.owner, desk: PROP_LABEL.desk, ask: '', blocked: '' }

export function filterHolds(s: Summary, f: Filter): boolean {
  if (f.k === 'tag') return s.tags.includes(f.v)
  if (f.k === 'owner') return s.owner === f.v
  if (f.k === 'desk') return deskKey(s) === f.v
  if (f.k === 'ask') return s.withYou > 0
  return isBlocked(s)
}
/** Every term holds, and for each kind of filter at least one of that kind holds (two owners are "either"; an owner and a tag are "both"). */
export function passes(s: Summary, terms: readonly Term[], filters: readonly Filter[], names: Names): boolean {
  if (!terms.every((t) => hit(s, t, names))) return false
  const kinds = new Set(filters.map((f) => f.k))
  for (const k of kinds) if (!filters.some((f) => f.k === k && filterHolds(s, f))) return false
  return true
}

/** How many of the items pass the search alone, with the filter chips left out (what "Sem os filtros aparecem N" offers). */
export function withoutChips(items: Iterable<Summary>, terms: readonly Term[], names: Names): number {
  let n = 0
  for (const s of items) if (passes(s, terms, [], names)) n++
  return n
}

/** The issues a `#16` search names (two, when two machines numbered alike), after a reading or an event brought `got`: whatever its moment, unless it has another number or is an older state than the held one. */
export function namedNext(held: readonly Summary[], number: number | undefined, got: Summary): readonly Summary[] {
  if (got.number !== number) return held
  const was = held.find((s) => s.id === got.id)
  if (!was) return [...held, got]
  return newerSummary(was, got) ? held.map((s) => (s === was ? got : s)) : held
}

/**
 * Where each named issue goes, given the open ones the list already shows: with them (it is hibernated, or not among the held ones), with
 * the closed ones, or nowhere (already there, or a term or a chip leaves it out). `uncounted`: how many the totals leave out (hibernated).
 */
export function placeNamed(named: readonly Summary[], listed: readonly Summary[], terms: readonly Term[], filters: readonly Filter[], names: Names): { open: readonly Summary[]; closed: readonly Summary[]; uncounted: number } {
  const placed = numberAsked(terms) === undefined ? [] : named.filter((n) => passes(n, terms, filters, names) && !listed.some((s) => s.id === n.id))
  const open = placed.filter((s) => s.stage !== 'closed')
  return { open: open.length > 0 ? [...listed, ...open] : listed, closed: placed.filter((s) => s.stage === 'closed'), uncounted: open.filter((s) => s.pause?.kind === 'hibernated').length }
}

export const isFiltering = (q: string, filters: readonly Filter[]): boolean => q.trim() !== '' || filters.length > 0

/** The words on a chip. */
export function chipName(f: Filter, names: Names & { owner(id: string): string }): string {
  if (f.k === 'owner') return names.owner(f.v)
  if (f.k === 'desk') return deskTitle(f.v, names)
  if (f.k === 'ask') return 'espera você'
  if (f.k === 'blocked') return BLOCKED_ISSUES[1]
  return f.v
}

/** A row of the "Filtrar" block of the ⋯ menu: the filter it turns on or off, its words, how many of the open issues it holds, and whether it is on. */
export interface FilterRow { k: FilterKind; v: string; label: string; count: number; on: boolean }
export interface FilterMenu { quick: FilterRow[]; tags: FilterRow[]; owners: FilterRow[]; desks: FilterRow[] }

/**
 * The rows of "Filtrar": the two quick ones ("espera você", "impedidas"), then the tags, owners and desks of the open issues, each with its
 * count. A tag, owner or desk no open issue holds is left out unless it is already a filter (so it can be taken off).
 */
export function filterMenuOf(items: readonly Summary[], filters: readonly Filter[], pool: { owners: ReadonlyMap<string, string>; desks: ReadonlyMap<string, string>; tags: readonly string[] }, deskNone = 'fora de mesa'): FilterMenu {
  const row = (k: FilterKind, v: string, label: string): FilterRow => ({ k, v, label, count: items.reduce((n, s) => n + (filterHolds(s, { k, v }) ? 1 : 0), 0), on: filters.some((f) => f.k === k && f.v === v) })
  const keep = (rows: FilterRow[]): FilterRow[] => rows.filter((r) => r.count > 0 || r.on)
  return {
    quick: [row('ask', '', 'Só o que espera você'), row('blocked', '', `Só as ${BLOCKED_ISSUES[1]}`)],
    tags: keep(pool.tags.map((t) => row('tag', t, t))),
    owners: keep([...pool.owners].map(([id, name]) => row('owner', id, name))),
    desks: keep([...[...pool.desks].map(([id, name]) => row('desk', id, name)), row('desk', '', deskNone)]),
  }
}

/** How a kind of the "Filtrar" block shows in the ⋯: a submenu of its values, or, with exactly one value (the core turns a one-item submenu into the item), that one row named for its kind. */
export type FilterEntry = { shape: 'submenu'; id: string; icon: string; label: string; rows: FilterRow[] } | { shape: 'row'; id: string; icon: string; label: string; row: FilterRow }
export function filterEntryOf(id: string, icon: string, label: string, rows: readonly FilterRow[]): FilterEntry {
  const only = rows.length === 1 ? rows[0] : undefined
  if (only) return { shape: 'row', id, icon, label: `${label}: ${only.label} (${only.count})`, row: only }
  return { shape: 'submenu', id, icon, label, rows: [...rows] }
}

/** The one toggle of the group row: shut them all when any is open, open them all when none is. */
export const foldAllTo = (open: readonly boolean[]): { label: 'Recolher os grupos' | 'Abrir os grupos'; open: boolean } => open.some(Boolean) ? { label: 'Recolher os grupos', open: false } : { label: 'Abrir os grupos', open: true }

export interface Suggestion { k: TermKind; v: string; c: number; name: string }
/** The owners, desks and tags the last word of the search starts (a prefix of any of its words), with how many issues each would leave. At most 3. */
export function suggest(q: string, items: readonly Summary[], pool: { owners: ReadonlyMap<string, string>; desks: ReadonlyMap<string, string>; tags: readonly string[] }, have: readonly Filter[]): Suggestion[] {
  const t = parseTerms(q).pop()
  if (!t || (t.w.length < 2 && !t.k)) return []
  const out: Suggestion[] = []
  const starts = (name: string): boolean => fold(name).split(/[-\s]/).some((p) => p.startsWith(t.w))
  const sources: [TermKind, [string, string][]][] = [
    ['owner', [...pool.owners]], ['desk', [...pool.desks]], ['tag', pool.tags.map((x) => [x, x] as [string, string])],
  ]
  for (const [k, entries] of sources) {
    if (t.k && t.k !== k) continue
    for (const [v, name] of entries) {
      if (!starts(name) || have.some((f) => f.k === k && f.v === v)) continue
      const c = items.reduce((n, s) => n + (filterHolds(s, { k, v }) ? 1 : 0), 0)
      if (c > 0) out.push({ k, v, c, name })
    }
  }
  return out.slice(0, 3)
}

/** The title cut in runs, the ones a plain word of the search matches marked (the pad builds spans from text, never HTML). */
export function highlight(title: string, terms: readonly Term[]): { text: string; on: boolean }[] {
  const f = fold(title)
  if (f.length !== title.length) return [{ text: title, on: false }]
  const on = new Uint8Array(title.length)
  for (const t of terms) {
    if (t.k) continue
    let p = f.indexOf(t.w)
    while (p >= 0) { on.fill(1, p, p + t.w.length); p = f.indexOf(t.w, p + t.w.length) }
  }
  const out: { text: string; on: boolean }[] = []
  for (let k = 0; k < title.length;) {
    let e = k
    while (e < title.length && on[e] === on[k]) e++
    out.push({ text: title.slice(k, e), on: on[k] === 1 })
    k = e
  }
  return out
}

// ---- groups and order ----------------------------------------------------------------------

export type By = 'moment' | 'desk' | 'owner' | 'tag'
export const BYS: readonly (readonly [By, string])[] = [['moment', PROP_LABEL.state], ['desk', PROP_LABEL.desk], ['owner', PROP_LABEL.owner], ['tag', TAG_WORD.one]]
export type Order = 'ask' | 'recent' | 'old' | 'name'
export const ORDERS: readonly (readonly [Order, string])[] = [['ask', 'O que espera você primeiro'], ['recent', 'Mexidas há pouco'], ['old', 'Paradas há mais tempo'], ['name', 'Nome']]

const AWAY_DESK = '\0'
/** The desk an issue is under: its id, "" when in none; one of another machine goes by its name, apart from every id. */
export const deskKey = (s: Pick<Summary, 'desk' | 'away'>): string => s.desk ?? (s.away?.desk === undefined ? '' : `${AWAY_DESK}${s.away.desk}`)
const deskTitle = (key: string, names: Names): string => (key.startsWith(AWAY_DESK) ? deskAway({ away: { desk: key.slice(1) } })! : names.desk(key || undefined) || 'fora de mesa')

export interface Group { key: string; title: string; items: Summary[] }

/** "momento" keeps every group in the page's order (empty ones included: the pad drops them); the others order by size, the nameless last. */
export function groupsOf(by: By, items: readonly Summary[], now: number, names: Names): Group[] {
  if (by === 'moment') return MOMENTS.map(([k, title]) => ({ key: k, title, items: items.filter((s) => momentOf(s, now) === k) }))
  const m = new Map<string, Summary[]>()
  const put = (k: string, s: Summary): void => { const l = m.get(k); if (l) l.push(s); else m.set(k, [s]) }
  for (const s of items) {
    if (by === 'tag') { if (s.tags.length > 0) for (const t of s.tags) put(t, s); else put('', s) }
    else put(by === 'desk' ? deskKey(s) : s.owner ?? '', s)
  }
  const title = (k: string, list: Summary[]): string => (by === 'tag' ? k || `sem ${TAG_WORD.one}` : by === 'desk' ? deskTitle(k, names) : k === '' ? 'sem dono' : ownerAway(list[0]!) ?? (ownerName(list[0]!) || k))
  return [...m].map(([key, list]) => ({ key, title: title(key, list), items: list }))
    .sort((a, b) => Number(a.key === '') - Number(b.key === '') || b.items.length - a.items.length || a.title.localeCompare(b.title, 'pt'))
}

const ORDER: Record<Order, (a: Summary, b: Summary) => number> = {
  ask: (a, b) => Number(b.withYou > 0) - Number(a.withYou > 0) || touchedAt(b) - touchedAt(a),
  recent: (a, b) => touchedAt(b) - touchedAt(a),
  old: (a, b) => touchedAt(a) - touchedAt(b),
  name: (a, b) => a.title.localeCompare(b.title, 'pt'),
}
/** The order inside a group: who waits for the person goes oldest-wait first; "Paradas" with an ask puts the asks first, the longest still first. */
export function sortGroup(by: By, key: string, items: Summary[], order: Order): Summary[] {
  if (by === 'moment' && key === 'you') return items.sort((a, b) => waitAt(a) - waitAt(b))
  if (by === 'moment' && key === 'stale' && order === 'ask') return items.sort((a, b) => Number(b.withYou > 0) - Number(a.withYou > 0) || touchedAt(a) - touchedAt(b))
  return items.sort(ORDER[order])
}

/** A search of digits alone ("16") names an issue: it goes first in its group, and its group before the others. Any other search changes nothing. */
export function numberFirst(groups: readonly Group[], terms: readonly Term[]): readonly Group[] {
  const w = terms.length === 1 && !terms[0]!.k ? terms[0]!.w : ''
  if (!/^\d+$/.test(w)) return groups
  const named = (s: Summary): boolean => s.number > 0 && String(s.number) === w
  const first = <T>(list: readonly T[], is: (x: T) => boolean): T[] => [...list.filter(is), ...list.filter((x) => !is(x))]
  return first(groups.map((g) => ({ ...g, items: first(g.items, named) })), (g) => g.items[0] !== undefined && named(g.items[0]))
}

/** Is the group open? The person's fold wins; else a shut group starts folded, unless the list is searched. */
export function isOpen(folds: Readonly<Record<string, boolean>>, key: string, shut: boolean, filtering: boolean): boolean {
  return folds[key] ?? !(shut && !filtering)
}

/**
 * The cut of a long group: the first `keep` of `items` (already in order) while it is not `expanded`. `extra` is how many the cut
 * leaves out (what "mais N" says; with the group expanded it is the same number, for "só as N mais antigas"). Any list may use it.
 */
export function cutOldest<T>(items: readonly T[], keep: number, expanded: boolean, stays?: (item: T) => boolean, age?: (item: T) => number): { shown: readonly T[]; extra: number; cut: boolean } {
  const cut = items.length > keep
  if (!cut || expanded) return { shown: items, extra: cut ? items.length - keep : 0, cut }
  // With `age` (a time: smaller is older) the kept ones are the `keep` oldest, shown in the order the group already has.
  let kept: Set<T> | undefined
  if (age) kept = new Set([...items].sort((a, b) => age(a) - age(b)).slice(0, keep))
  // The ones past the cut that `stays` (being answered) keep their rows; the rest stay cut.
  let n = 0
  const shown = items.filter((it) => (kept ? kept.has(it) : n++ < keep) || (stays?.(it) ?? false))
  return { shown, extra: items.length - shown.length, cut }
}

// ---- a row ---------------------------------------------------------------------------------

/** `c`: the versions of another machine to choose from. */
export interface Asks { q: number; d: number; c?: number }
export const asksOf = (s: Pick<Summary, 'questions' | 'delivered' | 'choices'>): Asks => ({ q: s.questions, d: s.delivered, c: s.choices ?? 0 })
/** "2 perguntas, 1 entrega e 2 versões para escolher" (the pill's words). */
export function askWords(a: Asks): string {
  const said = [a.q > 0 ? plural(a.q, 'pergunta', 'perguntas') : '', a.d > 0 ? plural(a.d, 'entrega', 'entregas') : '', choicesText({ choices: a.c })].filter(Boolean)
  return said.length > 1 ? `${said.slice(0, -1).join(', ')} e ${said.at(-1)}` : said[0] ?? ''
}

export interface Say {
  lead: string; text: string
  /** The attachment a waiting delivery points to (the row draws it as a button). */
  file?: string
  /** A waiting delivery with no attachment: its item, the row's button "entrega" that opens the issue at it. */
  item?: string
}
/**
 * What the second line says: what waits (for the person), else what is stuck or goes on. `lead` is the bold word ("Pergunta"), may be empty.
 * A delivery says its title, and its file when it has one (the daemon takes the file off when the attachment leaves the issue), else its item.
 */
export function sayOf(s: Summary, now: number): Say {
  if (s.stage === 'closed') return { lead: '', text: choicesText(s) || outcomeOf(s) }
  // What waits is only the choice between versions: a delivery somebody else checks is not hers to be told of.
  if (s.withYou > 0 && s.withYou === s.choices) return { lead: '', text: choicesText(s) }
  if (s.withYou > 0) {
    if (s.questions > 0 && s.question) return { lead: 'Pergunta', text: s.question }
    if (s.delivered > 0 && s.delivery) return { lead: 'Entrega', text: s.delivery.text, ...(s.delivery.file ? { file: s.delivery.file } : { item: s.delivery.id }) }
    if (s.delivered > 0) return { lead: 'Entrega', text: s.delivered === 1 ? 'uma para conferir' : `${s.delivered} para conferir` }
    const wait = waitingPause(s)
    if (wait) return { lead: '', text: wait }
  }
  return { lead: '', text: nowOf(s) }
}

/** The tooltip of a delivery's own button (no attachment): its title, then one line per gesture. */
export function deliveryTip(text: string, mac: boolean): string {
  return [`Entrega: ${text}`, 'Clique: espiar', `${openHint(mac)}: abrir em guia`, `${EXTERNAL_HINT}: abrir em guia`].join('\n')
}

/** What a gesture on a delivery's own button asks: the issue at the item in a tab (the gestures that open a file in a tab), else in the quick view. */
export const deliveryHow = (how: LinkHow): 'peek' | 'open' => (how === 'open' || how === 'external' ? 'open' : 'peek')

/** What goes on: the pause, else the task being done, else who checks the deliveries, else what is left. */
export function nowOf(s: Summary): string {
  if (s.pause) return s.pause.kind === 'suspended' ? 'parada até voltar' : 'dormindo até você chamar'
  if (s.now) return s.now
  if (s.delivered > 0) return `${s.toName} confere ${plural(s.delivered, 'entrega', 'entregas')}`
  if (s.counts.planned > 0) return `${plural(s.counts.planned, 'tarefa planejada', 'tarefas planejadas')}`
  return s.counts.done > 0 ? 'tudo feito' : 'ainda se decide o que fazer'
}

/** The end of a row: when it closed, or "há N" for a stale or paused one, or "done/live" tasks, else how long ago it moved. */
export function valueOf(s: Summary, now: number): { text: string; tip: string } {
  const at = touchedAt(s)
  if (s.stage === 'closed') { const c = s.closedAt ? Date.parse(s.closedAt) : at; return { text: dayWords(c), tip: `Encerrada em ${dayWords(c)}` } }
  const live = s.counts.done + s.counts.doing + s.counts.blocked + s.counts.planned
  const old = momentOf(s, now) === 'stale' || s.pause !== undefined
  const tasks = s.counts.done > 0 && !old ? ` ${s.counts.done} de ${live} tarefas feitas` : ''
  return {
    text: old ? `há ${ago(at, now)}` : s.counts.done > 0 ? `${s.counts.done}/${live}` : since(at, now),
    tip: `${old ? 'Sem mudança' : 'Mexida'} há ${ago(at, now)}${tasks ? `.${tasks}` : ''}`,
  }
}
/** How long the person has been waited for ("há 12 min"). */
export const waitedFor = (s: Summary, now: number): string => `há ${ago(waitAt(s), now)}`

// ---- the closed ones -----------------------------------------------------------------------

/** What the closing said, or who approved it. */
export const outcomeOf = (s: Pick<Summary, 'outcome' | 'toName'>): string => s.outcome || `aprovada por ${s.toName}`
export const closedAt = (s: Summary): number => (s.closedAt ? Date.parse(s.closedAt) : touchedAt(s))

export interface Month { key: string; title: string; items: Summary[] }
/** The closed issues by month of closing, the newest month and the newest issue first; a month of another year says the year. */
export function monthsOf(items: readonly Summary[], now: number): Month[] {
  const year = new Date(now).getFullYear()
  const m = new Map<string, Summary[]>()
  for (const s of [...items].sort((a, b) => closedAt(b) - closedAt(a))) {
    const d = new Date(closedAt(s))
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const l = m.get(key)
    if (l) l.push(s); else m.set(key, [s])
  }
  return [...m].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([key, list]) => {
    const [y, mo] = key.split('-').map(Number) as [number, number]
    return { key, title: y === year ? MONTHS[mo - 1]! : `${MONTHS[mo - 1]!} de ${y}`, items: list }
  })
}
/** The two most recent months start open; the others folded (a search opens them all). */
export const monthOpen = (folds: Readonly<Record<string, boolean>>, key: string, index: number, searching: boolean): boolean => searching || (folds[key] ?? index < 2)

// ---- the window of the list ----------------------------------------------------------------

/** Where each row starts, from the heights of the rows (`n + 1` numbers: the last is the list's height). Rows have a fixed height each, so the window is arithmetic. */
export function topsOf(heights: readonly number[]): number[] {
  const tops = new Array<number>(heights.length + 1)
  tops[0] = 0
  for (let i = 0; i < heights.length; i++) tops[i + 1] = tops[i]! + heights[i]!
  return tops
}
/** The row that covers `px` (clamped to the rows there are), by binary search. */
export function rowAt(tops: readonly number[], px: number): number {
  const n = tops.length - 1
  if (n <= 0) return 0
  let lo = 0, hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (tops[mid]! <= px) lo = mid
    else hi = mid - 1
  }
  return lo
}

// ---- the strip and the bar ------------------------------------------------------------------

/**
 * The issue counts as "waits for you" for the pad's strip and the rail's number: open, not hibernated, something for the person; or
 * closed with versions of a part to choose from, as nobody else can tell her of it. One rule for both.
 */
export const waitsForYou = (s: Summary): boolean => (s.stage === 'closed' ? (s.choices ?? 0) > 0 : s.withYou > 0 && s.pause?.kind !== 'hibernated')
/** The pad's list holds it: open and not hibernated, or closed and waiting for her. */
export const inList = (s: Summary): boolean => (s.stage === 'closed' ? waitsForYou(s) : s.pause?.kind !== 'hibernated')
/** What waits for the person in one issue, by kind: in a closed one only the choices. */
export const waitsIn = (s: Summary): Asks => { const a = asksOf(s); return s.stage === 'closed' ? { ...a, q: 0, d: 0 } : a }
export interface Strip { n: number; q: number; d: number; c: number; text: string }
/** "3 esperam você · 2 perguntas · 1 entrega"; empty when nobody waits. */
export function stripOf(items: Iterable<Summary>): Strip {
  let n = 0, q = 0, d = 0, c = 0
  for (const s of items) { if (waitsForYou(s)) n++; const a = waitsIn(s); q += a.q; d += a.d; c += a.c ?? 0 }
  return { n, q, d, c, text: stripWords(n, q, d, c) }
}
/** The strip's words from the counts (the pad keeps them per event, so it never scans the list for them). */
export const stripWords = (n: number, q: number, d: number, c = 0): string =>
  n === 0 ? '' : `${n} ${n === 1 ? 'espera' : 'esperam'} você${q ? ` · ${plural(q, 'pergunta', 'perguntas')}` : ''}${d ? ` · ${plural(d, 'entrega', 'entregas')}` : ''}${c ? ` · ${choicesText({ choices: c })}` : ''}`
/** The strip shows when someone waits and the first group does not already say it (the default view). */
export const stripShows = (n: number, by: By, filtering: boolean, inner: boolean): boolean => n > 0 && !inner && !(by === 'moment' && !filtering)
/** The bar's context: "3 esperam você" (nothing at zero). */
export const contextOf = (n: number): string => (n > 0 ? `${n} ${n === 1 ? 'espera' : 'esperam'} você` : '')

/** "N à vista, M de fora" (`all`: the open issues there are). */
export const outWords = (shown: number, all: number): string => `${shown} à vista, ${all - shown} de fora`

// ---- keys of the list --------------------------------------------------------------------

/** Only Shift may ride along: the pad never takes a key chorded with Ctrl, Alt or Meta. */
export const plainKey = (m: { ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean => !m.ctrlKey && !m.altKey && !m.metaKey

/** What a key does in the search field: down goes to the first row, Enter opens it, Backspace in an empty field takes the last chip off. */
export type SearchKey = 'first-focus' | 'first-open' | 'chip-pop'
export function searchKeyOf(key: string, empty: boolean, chips: number): SearchKey | undefined {
  if (key === 'ArrowDown') return 'first-focus'
  if (key === 'Enter') return 'first-open'
  if (key === 'Backspace' && empty && chips > 0) return 'chip-pop'
  return undefined
}

/** The "Agrupar por" radios as a radio group: left and right move to the neighbour (round the ring) and select it. */
export function byStep(key: string, by: By): By | undefined {
  const d = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0
  if (d === 0) return undefined
  const at = BYS.findIndex((b) => b[0] === by)
  return BYS[(at + d + BYS.length) % BYS.length]![0]
}

/** The number on the "issues" switch button: how many wait for the person, shown only while the workflows side is up. */
export const flipCount = (side: 'issues' | 'workflows', waiting: number): number => (side === 'workflows' && waiting > 0 ? waiting : 0)
