// The note's preferences, as one declarative list: the ones a tab can set for itself over the general setting
// (`extensions.note.<id>`, and the tab's own value in the pane params under the same id, app/shared/notes.ts).
// The settings screen's sections and the tab's own "Nesta guia" box both read this list, so a preference is named, grouped and
// offered in one place. The tab's mode and language are not preferences: they have no general value to differ from.
// Pure.
import type { NoteMode, NoteOutlineShape, NoteOutlineSide, NoteRichFont, NoteRichWidth } from './notes.ts'
import { NOTE_MODE_LABELS, NOTE_MODES } from './notes.ts'

/** The groups the settings screen shows the note's settings in, and the box lists them by. Markdown's own come in two levels. */
export type NotePrefGroup = 'general' | 'markdown' | 'formatted' | 'rich'

/** The name of each group as a person reads it (the section titles of the settings screen). */
export const NOTE_PREF_GROUP_TITLES: Readonly<Record<NotePrefGroup, string>> = {
  general: 'Geral',
  markdown: 'Markdown',
  formatted: 'Markdown › Formatado',
  rich: 'Markdown › Rico',
}

/** Every preference's value as the editor runs with it. */
export interface NotePrefs {
  wordWrap: boolean
  minimap: boolean
  lineNumbers: boolean
  outline: NoteOutlineShape
  outlineSide: NoteOutlineSide
  bigHeadings: boolean
  richFont: NoteRichFont
  richWidth: NoteRichWidth
  fitNarrow: boolean
  collapseFrontmatter: boolean
}

export type NotePrefId = keyof NotePrefs

/** A tab's own values: a preference it does not set is absent (it follows the general one). */
export type NotePrefOverrides = Partial<NotePrefs>

export interface NotePrefOption { value: string; label: string }

interface NotePrefCommon {
  id: NotePrefId
  group: NotePrefGroup
  /** What the box says next to the control (short); the settings screen has its own longer title in the manifest. */
  label: string
  /** The app's icon (app/renderer/icons.ts) of the preference's row in the note's menu and of its pin in the note's bar. */
  icon: string
  /** The file kinds it acts on: markdown notes (the markdown editor), other files (Monaco), or both. */
  languages: 'markdown' | 'code' | 'any'
  /** The modes it acts on. */
  modes: readonly NoteMode[]
}

export type NotePrefDef = NotePrefCommon & (
  | { kind: 'switch'; default: boolean }
  | { kind: 'choice'; default: string; options: readonly NotePrefOption[] }
)

const TEXT_MODES: readonly NoteMode[] = ['raw', 'formatted']

/** The list, in the order the box shows it. */
export const NOTE_PREFS: readonly NotePrefDef[] = [
  { id: 'wordWrap', group: 'general', label: 'Quebra de linha', icon: 'arrow-elbow-down-left', kind: 'switch', default: true, languages: 'any', modes: TEXT_MODES },
  { id: 'minimap', group: 'general', label: 'Minimapa', icon: 'map-trifold', kind: 'switch', default: true, languages: 'any', modes: TEXT_MODES },
  { id: 'lineNumbers', group: 'general', label: 'Números de linha', icon: 'list-numbers', kind: 'switch', default: true, languages: 'any', modes: TEXT_MODES },
  {
    id: 'outline', group: 'markdown', label: 'Sumário', icon: 'list-bullets', kind: 'choice', default: 'menu', languages: 'markdown', modes: NOTE_MODES,
    options: [{ value: 'menu', label: 'Caixinha' }, { value: 'side', label: 'Lateral' }],
  },
  {
    id: 'outlineSide', group: 'markdown', label: 'Lado da lateral', icon: 'sidebar-simple', kind: 'choice', default: 'left', languages: 'markdown', modes: NOTE_MODES,
    options: [{ value: 'left', label: 'Esquerda' }, { value: 'right', label: 'Direita' }],
  },
  { id: 'bigHeadings', group: 'formatted', label: 'Títulos maiores', icon: 'arrows-out-line-vertical', kind: 'switch', default: true, languages: 'markdown', modes: ['formatted'] },
  {
    id: 'richFont', group: 'rich', label: 'Fonte do texto', icon: 'text-aa', kind: 'choice', default: 'ui', languages: 'markdown', modes: ['rich'],
    options: [{ value: 'ui', label: 'Da interface' }, { value: 'serif', label: 'Serifada' }],
  },
  {
    id: 'richWidth', group: 'rich', label: 'Largura do texto', icon: 'arrows-left-right', kind: 'choice', default: 'medium', languages: 'markdown', modes: ['rich'],
    options: [{ value: 'narrow', label: 'Estreita' }, { value: 'medium', label: 'Média' }, { value: 'wide', label: 'Larga' }, { value: 'full', label: 'Inteira' }],
  },
  { id: 'fitNarrow', group: 'rich', label: 'Ajustar à guia estreita', icon: 'arrows-in-simple', kind: 'switch', default: true, languages: 'markdown', modes: ['rich'] },
  { id: 'collapseFrontmatter', group: 'rich', label: 'Recolher propriedades', icon: 'arrows-in-line-vertical', kind: 'switch', default: true, languages: 'markdown', modes: ['rich'] },
]

const BY_ID = new Map<NotePrefId, NotePrefDef>(NOTE_PREFS.map(d => [d.id, d]))

export function notePrefDef(id: NotePrefId): NotePrefDef {
  return BY_ID.get(id)!
}

/** The values the list declares: what the general settings are until the person changes them. */
export const NOTE_PREF_DEFAULTS: Readonly<NotePrefs> = Object.fromEntries(NOTE_PREFS.map(d => [d.id, d.default])) as unknown as NotePrefs

/** The values a choice offers, as the manifest's `enum`, and the labels a person reads for them. */
export function notePrefChoices(id: NotePrefId): { values: string[]; labels: string[] } {
  const def = notePrefDef(id)
  const options = def.kind === 'choice' ? def.options : []
  return { values: options.map(o => o.value), labels: options.map(o => o.label) }
}

/** Whether `value` is one the preference takes (a switch takes a boolean, a choice one of its options). */
export function isNotePrefValue(id: NotePrefId, value: unknown): boolean {
  const def = notePrefDef(id)
  return def.kind === 'switch' ? typeof value === 'boolean' : def.options.some(o => o.value === value)
}

/** Whether the preference does anything for this file kind and mode (the box shows the ones that do). */
export function notePrefActs(id: NotePrefId, file: { markdown: boolean; mode: NoteMode }): boolean {
  const def = notePrefDef(id)
  if (def.languages === 'markdown' && !file.markdown) return false
  if (def.languages === 'code' && file.markdown) return false
  return def.modes.includes(file.mode)
}

/** The preferences the "Nesta guia" box lists for a file: a code or text file has no markdown ones; a markdown note has them all. */
export function notePrefsFor(file: { markdown: boolean }): readonly NotePrefDef[] {
  return NOTE_PREFS.filter(d => file.markdown || d.languages !== 'markdown')
}

/** Where the preference acts, said for a person ("Age só no modo Rico"): the hint the box gives on one that does nothing now. */
export function notePrefWhere(id: NotePrefId): string {
  const def = notePrefDef(id)
  const all = def.modes.length === NOTE_MODES.length
  if (def.languages === 'code') return 'Age só em arquivo de código'
  if (all) return 'Age só em nota markdown'
  const names = def.modes.map(m => NOTE_MODE_LABELS[m].name)
  return names.length === 1 ? `Age só no modo ${names[0]}` : `Age só nos modos ${names.slice(0, -1).join(', ')} e ${names.at(-1)}`
}

/** The value in force for each preference: the tab's own, else the general one. */
export function effectivePrefs(tab: NotePrefOverrides, general: NotePrefs): NotePrefs {
  const out: Record<string, unknown> = {}
  for (const d of NOTE_PREFS) out[d.id] = tab[d.id] ?? general[d.id]
  return out as unknown as NotePrefs
}

/** The preferences the tab sets to something other than the general value (one equal to it is not a difference). */
export function differingPrefs(tab: NotePrefOverrides, general: NotePrefs): NotePrefId[] {
  return NOTE_PREFS.filter(d => tab[d.id] !== undefined && tab[d.id] !== general[d.id]).map(d => d.id)
}

/** Whether the tab differs from the general settings in any preference. The tab's mode and language do not count. */
export function tabDiffers(tab: NotePrefOverrides, general: NotePrefs): boolean {
  return differingPrefs(tab, general).length > 0
}

/** `tab` without its own value of `id` (it follows the general one again); everything else of `tab` stays. */
export function resetPref<T extends NotePrefOverrides>(tab: T, id: NotePrefId): T {
  const { [id]: _dropped, ...rest } = tab
  return rest as unknown as T
}

/** `tab` without any of its own preferences; the rest of it (path, view, mode, language...) stays. */
export function resetAllPrefs<T extends NotePrefOverrides>(tab: T): T {
  return NOTE_PREFS.reduce<T>((acc, d) => resetPref(acc, d.id), tab)
}
