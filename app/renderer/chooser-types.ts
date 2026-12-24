// The chooser's type rail, pure (unit-tested): the kinds of tab the chooser can open, each with its prefix; the one
// state of "which type", reached by four doors that all land in setType (a click on the rail, a prefix typed in the
// empty field, Ctrl+↑/↓, Backspace on the empty field); the live hint, shown only when the type was chosen by a click
// and gone as soon as the person types; and which items each type lists. app/renderer/chooser.ts renders it.
import type { ChooserItem } from './chooser-rules.ts'
import { baseName, dirName, type Detected } from './chooser-detect.ts'

/** 'all' is "Tudo"; the rest are the types of the rail. */
export type ChooserScope = 'all' | 'profile' | 'note' | 'web' | 'file' | 'channel' | 'screen' | 'issue' | 'board'

export interface ChooserType {
  scope: Exclude<ChooserScope, 'all'>
  /** The character that, typed in the empty field, picks this type. */
  prefix: string
  label: string
  /** A Phosphor icon name of icons.ts. */
  icon: string
  /** False: the type is on the rail but nothing opens it yet; choosing it lists "em breve". */
  ready: boolean
  /** The title over the type's list of things that already exist. Absent: the type keeps its own groups (Perfis). */
  existing?: string
}

/** The rail in order, after "Tudo". A type turned off here stays on the rail and lists "em breve". */
export const CHOOSER_TYPES: readonly ChooserType[] = [
  { scope: 'profile', prefix: '>', label: 'Perfis', icon: 'sparkle', ready: true },
  { scope: 'note', prefix: '~', label: 'Notas', icon: 'note-pencil', ready: true, existing: 'Notas que já existem' },
  { scope: 'web', prefix: '@', label: 'Navegador', icon: 'globe-simple', ready: true, existing: 'Guias que já existem' },
  { scope: 'file', prefix: '/', label: 'Arquivos', icon: 'file', ready: true, existing: 'Arquivos que já existem' },
  { scope: 'channel', prefix: '#', label: 'Canais', icon: 'chats-circle', ready: true, existing: 'Canais que já existem' },
  { scope: 'screen', prefix: ':', label: 'Telas', icon: 'gear-six', ready: true, existing: 'Telas que já existem' },
]

/**
 * The issue type: not on the fixed rail. It is present only while an extension has registered a source for it
 * (TetherUi.chooser.source('issue', …)); see presentTypes.
 */
export const ISSUE_TYPE: ChooserType = { scope: 'issue', prefix: '!', label: 'Issues', icon: 'flag', ready: true, existing: 'Issues que já existem' }

/** The board type (the board of issues): present only while an extension registered a source for 'board', like the issue type. */
export const BOARD_TYPE: ChooserType = { scope: 'board', prefix: '*', label: 'Quadros', icon: 'columns', ready: true, existing: 'Quadros que já existem' }

/**
 * The types of the rail right now: the fixed ones, plus the issue type when `hasSource('issue')` and the board type when
 * `hasSource('board')`. Read when a chooser opens (no timer, no scan): registering or withdrawing the source shows from the
 * next opening.
 */
export function presentTypes(hasSource: (scope: ChooserType['scope']) => boolean): readonly ChooserType[] {
  const issue = hasSource(ISSUE_TYPE.scope)
  const board = hasSource(BOARD_TYPE.scope)
  return issue || board ? [...CHOOSER_TYPES, ...(issue ? [ISSUE_TYPE] : []), ...(board ? [BOARD_TYPE] : [])] : CHOOSER_TYPES
}

export const ALL_TYPE = { scope: 'all' as const, label: 'Tudo', icon: 'cards' }

export const SOON_TEXT = 'em breve'

/** The type a typed character picks, or undefined. */
export function typeOfPrefix(ch: string, types: readonly ChooserType[] = CHOOSER_TYPES): ChooserType | undefined {
  return types.find(t => t.prefix === ch)
}

/** A type by its scope, present or not (a row of a source keeps its name even if the source is gone). */
export function typeOf(scope: ChooserScope): ChooserType | undefined {
  return CHOOSER_TYPES.find(t => t.scope === scope) ?? (scope === ISSUE_TYPE.scope ? ISSUE_TYPE : scope === BOARD_TYPE.scope ? BOARD_TYPE : undefined)
}

/** The prefix of a type ('' for Tudo). */
export function prefixOf(scope: ChooserScope): string {
  return typeOf(scope)?.prefix ?? ''
}

/** The label of a scope, "Tudo" included. */
export function labelOf(scope: ChooserScope): string {
  return typeOf(scope)?.label ?? ALL_TYPE.label
}

/** Tudo, then the rail's types: the ring Ctrl+↑/↓ walks. */
export function typeCycle(types: readonly ChooserType[] = CHOOSER_TYPES): readonly ChooserScope[] {
  return ['all', ...types.map(t => t.scope)]
}

/** The ring of the fixed types (no issue source). */
export const TYPE_CYCLE: readonly ChooserScope[] = typeCycle()

export function cycleType(scope: ChooserScope, step: 1 | -1, types: readonly ChooserType[] = CHOOSER_TYPES): ChooserScope {
  const ring = types === CHOOSER_TYPES ? TYPE_CYCLE : typeCycle(types)
  const i = ring.indexOf(scope)
  return ring[(i + step + ring.length) % ring.length]!
}

// ---------- the one state ----------

export interface TypeState {
  scope: ChooserScope
  /** The type whose live hint shows: set only when the type was chosen by a click, cleared by typing. */
  teach: ChooserScope | undefined
}

export const INITIAL_TYPE: TypeState = { scope: 'all', teach: undefined }

/** The only place the type changes. A click on a real type teaches its prefix; the keyboard never does (the person already knows it). */
export function setType(scope: ChooserScope, how: 'click' | 'key'): TypeState {
  return { scope, teach: how === 'click' && scope !== 'all' ? scope : undefined }
}

/** The person typed in the field: the hint goes away, the type stays. */
export function typed(state: TypeState): TypeState {
  return state.teach === undefined ? state : { scope: state.scope, teach: undefined }
}

/** The live hint's line, or undefined when it does not show. */
export function teachText(state: TypeState): string | undefined {
  const t = state.teach ? typeOf(state.teach) : undefined
  return t ? `Sem o mouse: digite ${t.prefix} no campo vazio e chega em ${t.label}.` : undefined
}

/** The chip in the field (prefix + name), or undefined for Tudo. */
export function chipOf(scope: ChooserScope): { prefix: string; label: string } | undefined {
  const t = typeOf(scope)
  return t ? { prefix: t.prefix, label: t.label } : undefined
}

export interface TypeKey { key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; shiftKey?: boolean }

/** What a key in the search field means for the type: a new type, the cheat sheet, or nothing (the key goes on as usual). */
export function typeKey(state: TypeState, ev: TypeKey, fieldEmpty: boolean, types: readonly ChooserType[] = CHOOSER_TYPES): { set: ChooserScope } | { cheat: true } | undefined {
  if (ev.ctrlKey && !ev.altKey && !ev.metaKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) return { set: cycleType(state.scope, ev.key === 'ArrowDown' ? 1 : -1, types) }
  if (ev.ctrlKey || ev.altKey || ev.metaKey || !fieldEmpty) return undefined
  if (ev.key === 'Backspace') return state.scope !== 'all' ? { set: 'all' } : undefined
  if (ev.key === '?') return { cheat: true }
  const t = typeOfPrefix(ev.key, types)
  return t && t.scope !== state.scope ? { set: t.scope } : undefined
}

// ---------- what each type lists ----------

/**
 * The type an item belongs to: a profile is Perfis, and so are the person's agents; a source's row (kind `src:<scope>`) and a recognized paste
 * (`paste:<scope>`) the type they name; a contributed item the type its group names ('note' → Notas); the rest only in Tudo.
 */
export function scopeOfItem(item: ChooserItem): ChooserScope {
  if (item.kind === 'profile' || item.kind === 'account') return 'profile'
  const m = /^(?:src|paste):(\w+)$/.exec(item.kind)
  if (m) return typeOf(m[1] as ChooserScope)?.scope ?? 'all'
  return typeOf(item.group as ChooserScope)?.scope ?? 'all'
}

/**
 * Whether the digits 1–9 are text in this type instead of marking the numbered row: in Canais a "#" may be followed by a
 * number ("#16", an issue), so its rows carry no digit.
 */
export const digitsAreText = (scope: ChooserScope): boolean => scope === 'channel'

/**
 * The items a type lists. Tudo lists everything when searched; without a query it keeps the sources' rows out except
 * their "começar algo novo" ones (`primary`), so the profiles keep the digits 1–9.
 */
export function scopeItems(items: readonly ChooserItem[], scope: ChooserScope, query = ''): ChooserItem[] {
  if (scope !== 'all') {
    // The prefix and the text together may name a row of another type: "#16" in Canais is also the issue 16.
    const typed = query.trim(), prefix = prefixOf(scope)
    const whole = typed.startsWith(prefix) ? typed : prefix + typed
    return items.filter(i => scopeOfItem(i) === scope || i.exact?.includes(whole))
  }
  if (query.trim()) return [...items]
  return items.filter(i => !i.kind.startsWith('src:') || i.primary)
}

// ---------- the sources' rows and the recognized paste ----------

/** One row a source gives a type (the browser's recent tabs, the channels, the screens, the recent files). */
export interface ChooserSourceItem {
  /** Unique in its source; the row's id is `src:<scope>:<id>`. */
  id: string
  name: string
  hint: string
  icon: string
  /** The heading the row is listed under ("Guias recentes", "Canais"). */
  section: { label: string; icon: string }
  keywords?: readonly string[]
  /** The texts that name this row and no other ("#16", "16"): typed whole, the row comes first. */
  exact?: readonly string[]
  primary?: boolean
  tag?: string
  /** A seal beside the name, in the accent ("novo"). */
  seal?: string
  badge?: string
  /** What the open button says ("Abrir guia", "Criar canal…"); default "Abrir <name>". */
  button?: { verb: 'create' | 'open'; name: string }
  /** A file: the core opens it with its viewer (the source has nothing to do). */
  path?: string
  /** A row that does something (a picker) instead of naming a thing that exists: listed above the existing ones. */
  action?: boolean
}

/** What a source answers: its rows now, or later (a request to the daemon). */
export type ChooserSourceResult = readonly ChooserSourceItem[] | Promise<readonly ChooserSourceItem[]>

const fold = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export function sourceItemOf(scope: Exclude<ChooserScope, 'all'>, s: ChooserSourceItem): ChooserItem {
  const words = [...(s.keywords ?? []), ...fold(s.name).split(/[^\p{L}\p{N}]+/u)].filter(Boolean)
  return {
    id: `src:${scope}:${s.id}`, kind: `src:${scope}`, group: `src:${scope}:${s.section.label}`, name: s.name, hint: s.hint, hintNone: false,
    icon: s.icon, keywords: [...new Set(words.map(fold))], unsafe: false, default: false, button: s.button ?? { verb: 'open', name: s.name },
    section: s.section, ...(s.exact ? { exact: s.exact.map(fold) } : {}), ...(s.primary ? { primary: true } : {}), ...(s.tag ? { tag: s.tag } : {}), ...(s.seal ? { seal: s.seal } : {}), ...(s.badge ? { badge: s.badge } : {}), ...(s.action ? { action: true } : {}),
  }
}

/** The type a recognized text points at. */
export function scopeOfDetected(d: Detected): ChooserScope {
  return d.type === 'file' ? 'file' : 'web'
}

/** The row of a recognized text: "Abrir <arquivo>" with its viewer, or "Abrir <endereço>". Shown in Tudo and in its own type. */
export function detectedItem(d: Detected | undefined, scope: ChooserScope): ChooserItem | undefined {
  if (!d || (scope !== 'all' && scope !== scopeOfDetected(d))) return undefined
  if (d.type === 'file') {
    const name = baseName(d.path)
    return { id: `paste:file:${d.path}`, kind: 'paste:file', group: 'paste', name: `Abrir ${name}`, hint: `${d.viewer.label} · ${dirName(d.path)}`, hintNone: false, icon: d.viewer.icon, keywords: [], unsafe: false, default: false, button: { verb: 'open', name }, tag: d.viewer.short, detected: true }
  }
  return { id: `paste:web:${d.url}`, kind: 'paste:web', group: 'paste', name: `Abrir ${d.url}`, hint: 'no navegador do tether', hintNone: false, icon: 'globe-simple', keywords: [], unsafe: false, default: false, button: { verb: 'open', name: d.url }, tag: 'Navegador', detected: true }
}

/** The dashed chip of a recognized text when no type is chosen ("arquivo detectado"), or undefined. */
export function detectedChip(d: Detected | undefined, scope: ChooserScope): string | undefined {
  if (!d || scope !== 'all') return undefined
  return d.type === 'file' ? 'arquivo detectado' : 'endereço detectado'
}

/** A type on the rail that nothing opens yet ("em breve"). */
export function isSoon(scope: ChooserScope): boolean {
  const t = typeOf(scope)
  return !!t && !t.ready
}

/**
 * The app's screens the chooser offers (Telas): only the pane types that already open as a tab, listed when their pane
 * type is registered (an extension turned off takes its screen away). `type` is the pane type's id.
 */
export const CHOOSER_SCREENS: readonly { type: string; name: string; hint: string; icon: string; keywords: readonly string[] }[] = [
  { type: 'settings', name: 'Configurações', hint: 'Ctrl+,', icon: 'gear-six', keywords: ['configuracoes', 'ajustes', 'preferencias', 'settings'] },
  { type: 'keybindings', name: 'Atalhos de teclado', hint: 'Ctrl+K Ctrl+S', icon: 'keyboard', keywords: ['atalhos', 'teclas', 'keybindings'] },
  { type: 'perf', name: 'Desempenho', hint: 'laço, memória e quadros longos', icon: 'clock', keywords: ['desempenho', 'performance', 'memoria'] },
  { type: 'extensions', name: 'Extensões', hint: 'o que está ligado e o que não', icon: 'puzzle-piece', keywords: ['extensoes', 'extensions', 'plugins'] },
  { type: 'quick-actions', name: 'Ações rápidas', hint: 'menus e barras: ocultar, fixar, ordem', icon: 'sliders-horizontal', keywords: ['acoes', 'rapidas', 'menus', 'barras'] },
]
