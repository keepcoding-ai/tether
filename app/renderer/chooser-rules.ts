// The chooser's data, pure (unit-tested): what it offers (the launch profiles, the items extensions contribute —
// the note's two ways a note is born —, the empty pane in the contextless popup), how a typed query ranks them (prefix → start of a word → subsequence →
// alias: "bash", "pwsh", "nota", "dev"), how the list is laid out (Recentes first, then the groups in the profile
// manager's order, numbered 1–9 as shown), which folder applies (the profile's own until the field is touched),
// what the open button says, and the Esc ladder. app/renderer/chooser.ts renders it; main.ts resolves a Choice.
import { stripTether } from '../shared/tether-folder.ts'
import type { Profile, ProfileInput } from '../../src/daemon/protocol.ts'
import type { ProfileAgent } from '../../src/core/profile.ts'
import { isUnsafe } from '../../src/core/unsafe.ts'
import { foldChars, foldQuery, fuzzyMatch } from './fuzzy.ts'
import { agentUi, shownAgentNames } from './agent-ui.ts'
import type { ChooserGroupContribution, ChooserItemContribution } from '../../extensions/types.ts'

/** A Phosphor icon name of icons.ts (IconName). Not imported: icons.ts pulls the SVG assets, and this module stays pure for the unit tests. */
type IconName = string

export const CHOICE_PREFIX = 'kind:'

/** The core's own item kind ('empty'), or the id of an item an extension contributes ('note-new'). */
export type ChoiceKind = string

/** What the person picked in the chooser. */
export type Choice =
  | { kind: 'profile'; profile: Profile; ref?: undefined; query?: undefined; adjusted?: AdjustedChoice }
  /** `query`: for a source's row, the text typed when it was picked (the source finds the row again with it). */
  /** `allowed`: the person said yes to what opening it asks for (work-panel.ts). */
  | { kind: ChoiceKind; profile?: undefined; ref?: string; query?: string; allowed?: boolean }

/** A profile opened with its line adjusted (chooser-adjust.ts): the args for this tab only, or the new profile to save and open. */
export interface AdjustedChoice {
  args: string[]
  save?: ProfileInput
}

/** The id prefix of a row a chooser source gives (`src:<scope>:<id>`) and of a row the field recognized (`paste:file:<path>`, `paste:web:<url>`). */
export const SOURCE_PREFIX = 'src:'
export const PASTE_PREFIX = 'paste:'

// ---------- contributions ----------
// The items extensions offer (their manifest's `contributes.chooser`), in activation order: a group each, after the
// agents' groups and before the empty pane. Contributed at startup by the renderer's extension host.

const contributedGroups: ChooserGroupContribution[] = []
const contributedItems: ChooserItem[] = []

/** A contributed item as the chooser lists it (id `kind:<id>`). */
export function chooserItemOf(c: ChooserItemContribution): ChooserItem {
  return { id: `${CHOICE_PREFIX}${c.id}`, kind: c.id, group: c.group, name: c.name, hint: c.hint, hintNone: false, icon: c.icon, keywords: [...c.keywords], unsafe: false, default: false, button: { ...c.button } }
}

export function contributeChooser(c: { groups: readonly ChooserGroupContribution[]; items: readonly ChooserItemContribution[] }): () => void {
  const groups = c.groups.map(g => ({ ...g }))
  const items = c.items.map(chooserItemOf)
  contributedGroups.push(...groups)
  contributedItems.push(...items)
  return () => {
    for (const g of groups) { const i = contributedGroups.indexOf(g); if (i !== -1) contributedGroups.splice(i, 1) }
    for (const it of items) { const i = contributedItems.indexOf(it); if (i !== -1) contributedItems.splice(i, 1) }
  }
}

/** The choice an item id names, or undefined for nothing / an unknown profile or kind. */
export function choiceOf(value: string | undefined, profiles: readonly Profile[]): Choice | undefined {
  if (!value) return undefined
  // A source's row or a recognized paste: the kind names who resolves it, the ref what (an id, a path, an address).
  for (const prefix of [SOURCE_PREFIX, PASTE_PREFIX]) {
    if (!value.startsWith(prefix)) continue
    const rest = value.slice(prefix.length)
    const at = rest.indexOf(':')
    if (at <= 0 || at === rest.length - 1) return undefined
    return { kind: `${prefix}${rest.slice(0, at)}`, ref: rest.slice(at + 1) }
  }
  if (value.startsWith(CHOICE_PREFIX)) {
    const kind = value.slice(CHOICE_PREFIX.length)
    return kind === 'empty' || contributedItems.some(i => i.kind === kind) ? { kind } : undefined
  }
  const profile = profiles.find(p => p.id === value)
  return profile ? { kind: 'profile', profile } : undefined
}

/** Whether a choice needs the folder field filled: a process needs a cwd; a note and an empty pane fall back to the person's folder. */
export function choiceNeedsFolder(choice: Choice): boolean {
  return choice.kind === 'profile'
}

// ---------- items ----------

/** An agent's name, an extension's group id ('note'), or 'empty'. */
export type ItemGroup = ProfileAgent | string
/** The agents' groups in the profile manager's order; contributed groups follow, then (popup only) the empty pane. */
/** The agents' groups (the shown agents, registration order: agent-ui.ts motorShown) and the shell's. */
const agentGroups = (): ItemGroup[] => [...shownAgentNames(), 'shell']
/** An agent with no AgentUi (its extension is off) shows under its own name. */
const groupLabel = (g: ItemGroup): string => (g === 'shell' ? 'Shell' : g === 'empty' ? 'Vazio' : agentUi(g)?.label ?? contributedGroups.find(c => c.id === g)?.label ?? g)
const groupIcon = (g: ItemGroup): IconName => (g === 'shell' ? 'terminal-window' : g === 'empty' ? 'plus' : (agentUi(g)?.icon as IconName | undefined) ?? (contributedGroups.find(c => c.id === g)?.icon as IconName | undefined) ?? 'terminal-window')
/** Every group in reading order: the agents, other agents, the contributed groups, anything else, the empty pane. */
function groupOrder(items: readonly ChooserItem[]): ItemGroup[] {
  const contributed = contributedGroups.map(g => g.id)
  const known = agentGroups()
  const agents = [...known, ...new Set(items.filter(i => i.kind === 'profile').map(i => i.group).filter(g => !known.includes(g)))]
  const rest = [...new Set(items.map(i => i.group).filter(g => !agents.includes(g) && !contributed.includes(g) && g !== 'empty'))]
  return [...agents, ...contributed, ...rest, 'empty']
}


export interface ChooserItem {
  /** A profile id, or `kind:<kind>` (the value `choiceOf` reads). */
  id: string
  /** 'profile', 'empty', or a contributed item's id. */
  kind: ChoiceKind
  group: ItemGroup
  name: string
  /** The small line under the name: the args of a profile, a description otherwise. */
  hint: string
  /** The hint is a placeholder ("sem argumentos"), shown muted. */
  hintNone: boolean
  icon: IconName
  /** Folded words the alias match reads (never shown). */
  keywords: string[]
  unsafe: boolean
  default: boolean
  /** The profile's own folder, suggested while the folder field is untouched. */
  cwd?: string
  /** What the open button says for a non-profile item ("Criar nota", "Abrir nota…"). */
  button?: { verb: 'create' | 'open'; name: string }
  /** The heading of the item's group when the group id is not a known one (a source's "Guias recentes"). */
  section?: { label: string; icon: IconName }
  /** Listed in Tudo without a query (the "começar algo novo" rows); the other source rows show in Tudo only when searched. */
  primary?: boolean
  /** A short tag on the row: the viewer a file opens in ("Navegador"). */
  tag?: string
  /** A seal beside the name, in the accent ("novo"). */
  seal?: string
  /** A count on the row (a channel's unread lines). */
  badge?: string
  /** The texts that name this row and no other ("#16", "16"), folded: typed whole, the row comes first. */
  exact?: readonly string[]
  /** Shown with a dashed border: recognized from the field's text. */
  detected?: boolean
  /** A source's row that does something (a picker) instead of naming a thing that exists: listed above the existing ones. */
  action?: boolean
  /** What Enter and the main button do with this row, in place of "Abrir <name>" ("Entrar", "Conversar com Sara"); `button`: a button on the row does it in one click. */
  act?: { verb: string; name?: string; button?: boolean }
  /** The ways to open this one row (a person's agent), shown on it while it is highlighted; the row's own `act` is the one whose id is the row's. */
  ways?: readonly ItemWay[]
  /** A letter in the icon's place (a person's agent). */
  initial?: string
}

/** One way to open a row: the id it is picked by, what its button says and what it is called read alone. */
export interface ItemWay { id: string; label: string; full: string; act: NonNullable<ChooserItem['act']> }

const fold = (s: string): string => foldChars(s).join('')
const words = (s: string): string[] => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** Aliases by what the profile is: shell names people type, the unsafe flag's nicknames, the agent's. */
function profileKeywords(p: Profile, unsafe: boolean): string[] {
  const out = [...words(p.name), ...words(groupLabel(p.agent)), p.agent]
  const name = fold(p.name)
  out.push(...(agentUi(p.agent)?.keywords ?? []))
  if (p.agent === 'shell') out.push('terminal', 'console', 'prompt')
  if (name.includes('powershell') || name.includes('pwsh')) out.push('pwsh', 'ps', 'powershell')
  if (name.includes('bash')) out.push('sh', 'git', 'bash')
  if (name.includes('cmd')) out.push('prompt', 'dos')
  if (unsafe) out.push('dev', 'yolo', 'sem', 'restricoes', 'dangerously', 'skip', 'permissions')
  return [...new Set(out)]
}

function formatArgs(args: readonly string[]): string {
  return args.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')
}

/** A profile as an item: the args line (a shell profile shows its executable's args too), the unsafe and default marks. */
export function profileItem(p: Profile): ChooserItem {
  const args = p.agent === 'shell' && p.shell ? [...p.shell.args, ...p.args] : p.args
  const unsafe = isUnsafe(p.args)
  const hint = args.length ? formatArgs(args) : p.agent === 'shell' && !p.shell ? 'shell padrão' : 'sem argumentos'
  return { id: p.id, kind: 'profile', group: p.agent, name: p.name, hint, hintNone: args.length === 0, icon: groupIcon(p.agent), keywords: profileKeywords(p, unsafe), unsafe, default: !!p.default, ...(p.cwd ? { cwd: p.cwd } : {}) }
}

export const EMPTY_ITEM: ChooserItem = { id: `${CHOICE_PREFIX}empty`, kind: 'empty', group: 'empty', name: 'Vazio — escolher depois', hint: 'só o espaço, na posição escolhida; o que abre nele se decide lá dentro', hintNone: false, icon: 'plus', keywords: ['vazio', 'espaco', 'depois', 'empty', 'lugar'], unsafe: false, default: false, button: { verb: 'create', name: 'vazio' } }

/** Everything a chooser offers: the profiles, the extensions' items, and the empty pane where it makes sense (the contextless popup). */
export function chooserItems(profiles: readonly Profile[], opts: { empty: boolean }): ChooserItem[] {
  const out: ChooserItem[] = []
  const known = agentGroups()
  for (const agent of known) for (const p of profiles) if (p.agent === agent) out.push(profileItem(p))
  out.push(...contributedItems)
  if (opts.empty) out.push(EMPTY_ITEM)
  return out
}

// ---------- matching ----------

export interface ItemMatch {
  /** 0 prefix of the name · 1 start of a word of the name · 2 subsequence of the name · 3 an alias. Lower ranks first. */
  score: 0 | 1 | 2 | 3
  /** UTF-16 indexes into the name, for the highlight (empty for an alias match). */
  positions: number[]
}

const isWordChar = (c: string): boolean => c !== '' && /[\p{L}\p{N}]/u.test(c)

/** The item against a query (case and accents folded, spaces of the query ignored), or undefined when it does not match. */
export function matchItem(item: ChooserItem, query: string): ItemMatch | undefined {
  if (foldQuery(query).length === 0) return { score: 0, positions: [] }
  // Prefix and word start keep the query's inner spaces ("claude modo" is a prefix of "Claude modo dev"); the subsequence drops them.
  const q = foldChars(query.trim()).filter(c => c !== '')
  const t = foldChars(item.name)
  const offsets: number[] = []
  let off = 0
  for (const ch of item.name) { offsets.push(off); off += ch.length }
  const at = (start: number): boolean => q.every((c, i) => t[start + i] === c)
  const span = (start: number): number[] => q.map((_, i) => offsets[start + i]!)
  if (at(0)) return { score: 0, positions: span(0) }
  for (let i = 1; i + q.length <= t.length; i++) if (!isWordChar(t[i - 1]!) && at(i)) return { score: 1, positions: span(i) }
  const fuzzy = fuzzyMatch(query, item.name)
  if (fuzzy) return { score: 2, positions: fuzzy.positions }
  const terms = fold(query).split(/\s+/).filter(Boolean)
  if (terms.length && terms.every(w => item.keywords.some(k => k.startsWith(w)))) return { score: 3, positions: [] }
  return undefined
}

// ---------- the list ----------

export const MAX_RECENT = 3

export type ChooserRow =
  | { kind: 'sep'; /** Which group, for the ones told apart. */ id?: string; label: string; icon: IconName; recent: boolean }
  | { kind: 'item'; item: ChooserItem; positions: number[]; recent: boolean; n: number | undefined }

/**
 * The rows the list shows. Without a query: Recentes (the last profiles opened, up to 3, profiles only, not
 * repeated below) then the groups in order. With a query: the row it names exactly (`exact`), then the matches by rank, recents first
 * among equals, no separators. Items are numbered 1–9 in the order shown (what the person sees is what the digit opens).
 */
export function chooserRows(items: readonly ChooserItem[], query: string, recentIds: readonly string[]): ChooserRow[] {
  const rows: ChooserRow[] = []
  const recentRank = (id: string): number => { const i = recentIds.indexOf(id); return i < 0 ? Number.MAX_SAFE_INTEGER : i }
  if (foldQuery(query).length === 0) {
    const recent = recentIds.map(id => items.find(it => it.id === id && it.kind === 'profile')).filter((it): it is ChooserItem => !!it).slice(0, MAX_RECENT)
    if (recent.length) {
      rows.push({ kind: 'sep', label: 'Recentes', icon: 'clock-counter-clockwise', recent: true })
      for (const item of recent) rows.push({ kind: 'item', item, positions: [], recent: true, n: undefined })
    }
    for (const group of groupOrder(items)) {
      const list = items.filter(it => it.group === group && !recent.includes(it))
      if (list.length === 0) continue
      const section = list[0]!.section
      rows.push({ kind: 'sep', label: section?.label ?? groupLabel(group), icon: section?.icon ?? groupIcon(group), recent: false })
      for (const item of list) rows.push({ kind: 'item', item, positions: [], recent: false, n: undefined })
    }
  } else {
    const hits = items.map((item, order) => ({ item, order, m: matchItem(item, query) })).filter((h): h is { item: ChooserItem; order: number; m: ItemMatch } => !!h.m)
    const asked = fold(query.trim())
    const other = (it: ChooserItem): number => (it.exact?.includes(asked) ? 0 : 1)
    hits.sort((a, b) => other(a.item) - other(b.item) || a.m.score - b.m.score || recentRank(a.item.id) - recentRank(b.item.id) || a.order - b.order)
    for (const h of hits) rows.push({ kind: 'item', item: h.item, positions: h.m.positions, recent: recentIds.includes(h.item.id), n: undefined })
  }
  let n = 0
  for (const r of rows) if (r.kind === 'item') { n++; r.n = n <= 9 ? n : undefined }
  return rows
}

/** The headings a type puts over its two top parts; the existing things' title is the type's own (ChooserType.existing). */
const CREATE_HEADING = { label: 'Novo', icon: 'plus' }
const ACTION_HEADING = { label: 'Abrir', icon: 'folder-open' }

/**
 * The rows of one chosen type: the row the text names exactly, then the rows that create (verb 'create', all of them,
 * whatever was typed), then the other actions, then the things that already exist under `existing`. The last two are
 * filtered and ranked by the text. The first row is the default highlight, so Enter creates unless the text names a row.
 * The type's `prefix` may have been taken by the type itself ("#" picks Canais), so a row is also named by prefix + text.
 */
export function typeRows(items: readonly ChooserItem[], query: string, existing: { label: string; icon: IconName }, prefix = ''): ChooserRow[] {
  const searched = foldQuery(query).length > 0
  const asked = fold(query.trim())
  const whole = asked.startsWith(prefix) ? asked : prefix + asked
  const exact = searched ? items.filter(it => it.exact?.includes(asked) || it.exact?.includes(whole)) : []
  const rest = items.filter(it => !exact.includes(it))
  const creates = (it: ChooserItem): boolean => it.button?.verb === 'create'
  const exists = (it: ChooserItem): boolean => !creates(it) && !it.action && it.kind.startsWith(SOURCE_PREFIX)
  const row = (item: ChooserItem, positions: number[]): ChooserRow => ({ kind: 'item', item, positions, recent: false, n: undefined })
  const positionsOf = (item: ChooserItem): number[] => (searched ? matchItem(item, query)?.positions ?? [] : [])
  const matched = (list: readonly ChooserItem[]): ChooserRow[] => {
    if (!searched) return list.map(it => row(it, []))
    const hits = list.flatMap((item, order) => { const m = matchItem(item, query); return m ? [{ item, order, m }] : [] })
    hits.sort((a, b) => a.m.score - b.m.score || a.order - b.order)
    return hits.map(h => row(h.item, h.m.positions))
  }
  const out: ChooserRow[] = exact.map(it => row(it, positionsOf(it)))
  const part = (heading: { label: string; icon: IconName }, rows: ChooserRow[]): void => {
    if (rows.length) out.push({ kind: 'sep', ...heading, recent: false }, ...rows)
  }
  part(CREATE_HEADING, rest.filter(creates).map(it => row(it, positionsOf(it))))
  part(ACTION_HEADING, matched(rest.filter(it => !creates(it) && !exists(it))))
  part(existing, matched(rest.filter(exists)))
  let n = 0
  for (const r of out) if (r.kind === 'item') { n++; r.n = n <= 9 ? n : undefined }
  return out
}

/** The rows with a recognized paste first (it is what the person just gave), renumbered 1–9 as shown. */
export function withDetectedRow(rows: readonly ChooserRow[], item: ChooserItem | undefined): ChooserRow[] {
  if (!item) return [...rows]
  const out: ChooserRow[] = [{ kind: 'item', item, positions: [], recent: false, n: undefined }, ...rows.map(r => ({ ...r }))]
  let n = 0
  for (const r of out) if (r.kind === 'item') { n++; r.n = n <= 9 ? n : undefined }
  return out
}

/** The rows with no digit of their own: where a digit is text to search (chooser-types.ts digitsAreText). */
export function withoutDigits(rows: readonly ChooserRow[]): ChooserRow[] {
  return rows.map(r => (r.kind === 'item' ? { ...r, n: undefined } : r))
}

/** The items of the rows, in order (what ↑/↓ and the digits walk). */
export function rowItems(rows: readonly ChooserRow[]): ChooserItem[] {
  return rows.flatMap(r => (r.kind === 'item' ? [r.item] : []))
}

/** The item a digit key (1–9) opens in the list as shown, or undefined. */
export function itemForDigit(rows: readonly ChooserRow[], key: string): ChooserItem | undefined {
  if (!/^[1-9]$/.test(key)) return undefined
  const n = Number(key)
  for (const r of rows) if (r.kind === 'item' && r.n === n) return r.item
  return undefined
}

/** The recents after opening `id`: most recent first, no repeats, at most MAX_RECENT. Only profiles count. */
export function rememberProfile(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter(x => x !== id)].slice(0, MAX_RECENT)
}

// ---------- the key hints ----------

/** The pane widths (px) where the hint line changes: below HINTS_SHORT the words go; below HINTS_TIGHT only the actions stay. Mirrored in styles.css. */
export const HINTS_SHORT = 450
export const HINTS_TIGHT = 300

export interface ChooserHint {
  id: string
  /** An action does something (a digit opens the numbered profile, Esc cancels); an info only tells (arrows, prefixes). */
  kind: 'action' | 'info'
  keys: string[]
  /** The word that stands in the place of keys (the paste hint). */
  lead?: string
  /** The words after the keys, dropped when the pane is short. */
  text: string
  /** Shown only in a short pane, where the buttons that carry the same key lose it. */
  shortOnly?: boolean
  /** Shown only in a wide pane. */
  wideOnly?: boolean
}

/**
 * The hint line, in order: the actions first, then the infos, so that when room runs out the line is cut from the end and
 * the infos go before the actions. `prefixes` are the type prefixes of the rail.
 */
export function chooserHints(o: { prefixes: readonly string[]; cancel: boolean; keepEmpty: boolean }): ChooserHint[] {
  const out: ChooserHint[] = [{ id: 'digits', kind: 'action', keys: ['1', '9'], text: ' seleciona' }]
  if (o.keepEmpty) out.push({ id: 'keep', kind: 'action', keys: ['Ctrl+↵'], text: ' vazia', shortOnly: true })
  if (o.cancel) out.push({ id: 'cancel', kind: 'action', keys: ['Esc'], text: ' cancela', shortOnly: true })
  out.push(
    { id: 'arrows', kind: 'info', keys: ['↑', '↓'], text: '' },
    { id: 'types', kind: 'info', keys: [...o.prefixes], text: ' tipo', wideOnly: true },
    { id: 'adjust', kind: 'info', keys: ['Tab'], text: ' ajusta' },
    { id: 'paste', kind: 'info', keys: [], lead: 'colar', text: ' caminho ou endereço', wideOnly: true },
    { id: 'cheat', kind: 'info', keys: ['?'], text: ' cola' },
  )
  return out
}

/** The hints that show at a pane width (px), in order, each with the words it keeps (a short pane keeps only the words of the short-only ones). The digits of the profiles never leave. */
export function visibleHints(hints: readonly ChooserHint[], width: number): { hint: ChooserHint; text: string }[] {
  const short = width <= HINTS_SHORT
  return hints
    .filter(h => (width > HINTS_TIGHT || h.kind === 'action') && !(h.shortOnly && !short) && !(h.wideOnly && short))
    .map(hint => ({ hint, text: short && !hint.shortOnly ? '' : hint.text }))
}

// ---------- folder, button, Esc ----------

/** The folder that applies to an item: the profile's own first (unless the person edited the field), else what the field holds (the desk's habit, then the overall one). */
export function effectiveFolder(item: ChooserItem | undefined, folder: string, touched: boolean): { folder: string; fromProfile: boolean } {
  // A suggested folder inside `.tether` is cut there (app/shared/tether-folder.ts); a folder the person chose is kept.
  if (!touched && item?.cwd) return { folder: stripTether(item.cwd), fromProfile: true }
  return { folder: touched ? folder : stripTether(folder), fromProfile: false }
}

/** What the primary button says for the highlighted item ("Abrir Claude", "Criar nota", "Abrir nota…"; the busy form while opening). */
export function openLabel(item: ChooserItem | undefined, busy = false): { verb: string; name: string } {
  if (!item) return { verb: busy ? 'Abrindo' : 'Abrir', name: '' }
  if (item.act) return { verb: busy ? `${item.act.verb}…` : item.act.verb, name: busy ? '' : item.act.name ?? '' }
  const create = item.button?.verb === 'create'
  const verb = busy ? (create ? 'Criando' : 'Abrindo') : create ? 'Criar' : 'Abrir'
  const name = item.kind === 'profile' ? item.name : item.button?.name ?? item.name
  // A name that already ends in "…" (the "Nova issue…" line) keeps one ellipsis while busy.
  return { verb, name: busy && !name.endsWith('…') ? `${name}…` : name }
}

/**
 * The Esc ladder: the sign-in goes back to the list (it goes on by itself); an adjusted command line goes back to the search; the cheat sheet closes; text in the search clears it; an open folder list closes; a chosen type goes
 * back to Tudo; else the chooser cancels (what that means is the host's: the origin).
 */
export function escLayer(state: { query: string; recentsOpen: boolean; cheat?: boolean; typed?: boolean; adjust?: boolean; signIn?: boolean }): 'close-sign-in' | 'close-adjust' | 'close-cheat' | 'clear' | 'close-recents' | 'clear-type' | 'cancel' {
  if (state.signIn) return 'close-sign-in'
  if (state.adjust) return 'close-adjust'
  if (state.cheat) return 'close-cheat'
  if (state.query) return 'clear'
  if (state.recentsOpen) return 'close-recents'
  if (state.typed) return 'clear-type'
  return 'cancel'
}

/** The recent folders that contain the typed text (folded), all of them for an empty filter. */
export function filterFolders(folders: readonly string[], filter: string): string[] {
  const f = fold(filter.trim())
  return f ? folders.filter(x => fold(x).includes(f)) : [...folders]
}
