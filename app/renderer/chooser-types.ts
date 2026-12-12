// The chooser's type rail, pure (unit-tested): the kinds of tab the chooser can open, each with its prefix; the one
// state of "which type", reached by four doors that all land in setType (a click on the rail, a prefix typed in the
// empty field, Ctrl+↑/↓, Backspace on the empty field); the live hint, shown only when the type was chosen by a click
// and gone as soon as the person types; and which items each type lists. app/renderer/chooser.ts renders it.
import type { ChooserItem } from './chooser-rules.ts'

/** 'all' is "Tudo"; the rest are the types of the rail. */
export type ChooserScope = 'all' | 'profile' | 'note' | 'web' | 'file' | 'channel' | 'screen'

export interface ChooserType {
  scope: Exclude<ChooserScope, 'all'>
  /** The character that, typed in the empty field, picks this type. */
  prefix: string
  label: string
  /** A Phosphor icon name of icons.ts. */
  icon: string
  /** False: the type is on the rail but nothing opens it yet; choosing it lists "em breve". */
  ready: boolean
}

/** The rail in order, after "Tudo". The not-ready types are the seams the next steps fill (browser, files, channels, screens). */
export const CHOOSER_TYPES: readonly ChooserType[] = [
  { scope: 'profile', prefix: '>', label: 'Perfis', icon: 'sparkle', ready: true },
  { scope: 'note', prefix: '~', label: 'Notas', icon: 'note-pencil', ready: true },
  { scope: 'web', prefix: '@', label: 'Navegador', icon: 'globe-simple', ready: false },
  { scope: 'file', prefix: '/', label: 'Arquivos', icon: 'file', ready: false },
  { scope: 'channel', prefix: '#', label: 'Canais', icon: 'chats-circle', ready: false },
  { scope: 'screen', prefix: ':', label: 'Telas', icon: 'gear-six', ready: false },
]

export const ALL_TYPE = { scope: 'all' as const, label: 'Tudo', icon: 'cards' }

export const SOON_TEXT = 'em breve'

/** The type a typed character picks, or undefined. */
export function typeOfPrefix(ch: string): ChooserType | undefined {
  return CHOOSER_TYPES.find(t => t.prefix === ch)
}

export function typeOf(scope: ChooserScope): ChooserType | undefined {
  return CHOOSER_TYPES.find(t => t.scope === scope)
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
export const TYPE_CYCLE: readonly ChooserScope[] = ['all', ...CHOOSER_TYPES.map(t => t.scope)]

export function cycleType(scope: ChooserScope, step: 1 | -1): ChooserScope {
  const i = TYPE_CYCLE.indexOf(scope)
  return TYPE_CYCLE[(i + step + TYPE_CYCLE.length) % TYPE_CYCLE.length]!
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
export function typeKey(state: TypeState, ev: TypeKey, fieldEmpty: boolean): { set: ChooserScope } | { cheat: true } | undefined {
  if (ev.ctrlKey && !ev.altKey && !ev.metaKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) return { set: cycleType(state.scope, ev.key === 'ArrowDown' ? 1 : -1) }
  if (ev.ctrlKey || ev.altKey || ev.metaKey || !fieldEmpty) return undefined
  if (ev.key === 'Backspace') return state.scope !== 'all' ? { set: 'all' } : undefined
  if (ev.key === '?') return { cheat: true }
  const t = typeOfPrefix(ev.key)
  return t && t.scope !== state.scope ? { set: t.scope } : undefined
}

// ---------- what each type lists ----------

/** The type an item belongs to: a profile is Perfis; a contributed item is the type its group names ('note' → Notas); the rest only in Tudo. */
export function scopeOfItem(item: ChooserItem): ChooserScope {
  if (item.kind === 'profile') return 'profile'
  return typeOf(item.group as ChooserScope)?.scope ?? 'all'
}

/** The items a type lists: Tudo lists everything. */
export function scopeItems(items: readonly ChooserItem[], scope: ChooserScope): ChooserItem[] {
  return scope === 'all' ? [...items] : items.filter(i => scopeOfItem(i) === scope)
}

/** A type on the rail that nothing opens yet ("em breve"). */
export function isSoon(scope: ChooserScope): boolean {
  const t = typeOf(scope)
  return !!t && !t.ready
}
