// The settings in the command palette, pure (app/renderer/palette.ts draws the rows): one path for every setting the
// configuration registry declares (core and extensions), with nothing per setting. Which settings a query finds, how a value
// reads, and the list picker's box that changes one (choices for a boolean or an enum, typed text for the rest).
import type { SettingEntry, SettingWriteResult } from '../shared/api.ts'
import { fontOf, presetOf, type TerminalAppearance } from '../shared/terminal-theme.ts'
import { isValidSetting, type SettingSchema, type SettingValue } from '../shared/vscode-configuration-registry.ts'
import { fold, type Range } from '../shared/word-filter.ts'
import type { TypedPickSpec } from './door/picker-rules.ts'
import type { PickItem } from './ext-api.ts'
import type { PaletteMode } from './palette-rules.ts'

/** In the default mode the settings share the box with the files: few, and only for a query that says something. */
export const PLAIN_SETTINGS_MAX = 5
export const PLAIN_SETTINGS_MIN_QUERY = 2

export interface RankedSetting {
  entry: SettingEntry
  group: string
  value: string
  /** Highlighted ranges in the title and in the group. */
  titleRanges: Range[]
  groupRanges: Range[]
}

/** The terminal's look lives outside the registry (settings.json `terminal`): its rows open its own dialog, not a value box. */
export const TERMINAL_THEME_KEY = 'terminal.preset'
export const TERMINAL_FONT_KEY = 'terminal.font'

export function terminalEntries(a: TerminalAppearance): SettingEntry[] {
  const row = (key: string, title: string, value: string, description: string): SettingEntry =>
    ({ key, node: 'core', nodeTitle: 'Terminal', schema: { type: 'string', default: value, title, description, section: 'Terminal' }, value, configured: false })
  return [
    row(TERMINAL_THEME_KEY, 'Tema do terminal', presetOf(a.preset).label, 'As cores dos terminais.'),
    row(TERMINAL_FONT_KEY, 'Fonte do terminal', `${fontOf(a.font).label}, ${a.fontSize} px`, 'Família, tamanho, peso, altura da linha e ligaduras.'),
  ]
}

/** The row's group: the page's section for the core (its node is the whole app), the extension's name for the others. */
export function settingGroup(entry: SettingEntry): string {
  return entry.node === 'core' ? entry.schema.section ?? entry.nodeTitle : entry.nodeTitle
}

/** A value in the person's words. */
export function valueLabel(schema: SettingSchema, value: SettingValue): string {
  if (typeof value === 'boolean') return value ? 'Ligado' : 'Desligado'
  if (schema.type === 'string' && schema.enum) return schema.enumLabels?.[schema.enum.indexOf(String(value))] ?? String(value)
  return value === '' ? 'Vazio' : String(value)
}

function rangesOf(words: readonly string[], text: string): Range[] {
  const folded = fold(text)
  return words.flatMap(w => { const start = folded.indexOf(w); return start < 0 ? [] : [{ start, end: start + w.length }] })
}

/**
 * The settings for a query: every word is somewhere in "group: title", the key or the description, whatever the case and the
 * accents. In the default mode only "group: title" counts, so a query for a file name is not taken by a key or a description. Words are matched whole (not by the initials, as commands are): a description is long enough to have any initials.
 * Those found by the title come first, then by the group or the key, then by the description; ties keep the page's order.
 */
export function rankSettings(entries: readonly SettingEntry[], query: string, mode: PaletteMode): RankedSetting[] {
  const q = query.trim()
  if (q.length < (mode === 'default' ? PLAIN_SETTINGS_MIN_QUERY : 1)) return []
  const words = fold(q).split(/\s+/)
  const found: { row: RankedSetting; place: number }[] = []
  for (const entry of entries) {
    const group = settingGroup(entry)
    const title = fold(entry.schema.title)
    const named = `${fold(group)}: ${title}\n${fold(entry.key)}`
    const all = `${named}\n${fold(entry.schema.description ?? '')}`
    const grouped = `${fold(group)}: ${title}`
    const texts = mode === 'default' ? [title, grouped] : [title, named, all]
    const place = texts.findIndex(text => words.every(w => text.includes(w)))
    if (place < 0) continue
    // A group that only repeats the title ("Tema Tema") is not shown.
    const shown = fold(group) === title ? '' : group
    found.push({
      place,
      row: { entry, group: shown, value: valueLabel(entry.schema, entry.value), titleRanges: rangesOf(words, entry.schema.title), groupRanges: rangesOf(words, shown) },
    })
  }
  const rows = found.sort((a, b) => a.place - b.place).map(f => f.row)
  return mode === 'default' ? rows.slice(0, PLAIN_SETTINGS_MAX) : rows
}

/** What a row of the box does. `keep`: the value as it is; `invalid`: a typed text the setting does not take. */
export type SettingAction = { do: 'keep' } | { do: 'invalid' } | { do: 'reset' } | { do: 'set'; value: SettingValue }

/** What the setting takes when it is typed, in words. */
export function typedHint(schema: SettingSchema): string {
  if (schema.type !== 'number' && schema.type !== 'integer') return 'texto'
  const kind = schema.type === 'integer' ? 'número inteiro' : 'número'
  const { min, max } = schema
  if (min !== undefined && max !== undefined) return `${kind} de ${min} a ${max}`
  if (min !== undefined) return `${kind} a partir de ${min}`
  return max !== undefined ? `${kind} até ${max}` : kind
}

/** The typed text as a value of the setting (a decimal comma is fine); undefined when the setting does not take it. */
export function parseSettingText(schema: SettingSchema, text: string): SettingValue | undefined {
  const t = text.trim()
  if (schema.type === 'number' || schema.type === 'integer') {
    // An integer takes no separator at all: "20.000" must not read as 20.
    if (!(schema.type === 'integer' ? /^[+-]?\d+$/ : /^[+-]?\d+([.,]\d+)?$/).test(t)) return undefined
    const n = Number(t.replace(',', '.'))
    return isValidSetting(schema, n) ? n : undefined
  }
  return isValidSetting(schema, t) ? t : undefined
}

/** The box for one setting. The value in force leads and is the one selected, so an Enter too many changes nothing. */
export function settingPick(entry: SettingEntry): TypedPickSpec<SettingAction> {
  const { schema, value } = entry
  const label = (v: SettingValue): string => valueLabel(schema, v)
  const choices: readonly SettingValue[] | undefined = schema.type === 'boolean' ? [true, false] : schema.type === 'string' ? schema.enum : undefined
  const items: PickItem<SettingAction>[] = (choices ?? []).filter(v => v !== value).map(v => ({ value: { do: 'set', value: v }, label: label(v) }))
  if (!choices && schema.type === 'string' && value !== '' && schema.default !== '') items.push({ value: { do: 'set', value: '' }, label: 'Deixar vazio' })
  if (value !== schema.default) items.push({ value: { do: 'reset' }, label: 'Restaurar o padrão', detail: label(schema.default) })
  const spec: TypedPickSpec<SettingAction> = {
    title: schema.title,
    featured: { value: { do: 'keep' }, label: label(value), detail: 'atual' },
    items,
  }
  if (choices) return { ...spec, placeholder: 'Escolha o valor' }
  return {
    ...spec,
    typed: true,
    placeholder: `Digite o novo valor: ${typedHint(schema)}`,
    create: text => {
      const v = parseSettingText(schema, text)
      return v === undefined
        ? { value: { do: 'invalid' }, label: `Valor inválido: use ${typedHint(schema)}` }
        : { value: { do: 'set', value: v }, label: `Usar ${label(v)}` }
    },
  }
}

export interface SettingEditHost {
  pick(spec: TypedPickSpec<SettingAction>): Promise<SettingAction | undefined>
  set(key: string, value: SettingValue): Promise<SettingWriteResult>
  reset(key: string): Promise<SettingWriteResult>
  /** The write was refused: the message to show. */
  fail(message: string): void
}

/** Asks for the new value and writes it; choosing an invalid text asks again. */
export async function editSetting(entry: SettingEntry, host: SettingEditHost): Promise<void> {
  let action: SettingAction | undefined
  do action = await host.pick(settingPick(entry)); while (action?.do === 'invalid')
  if (!action || action.do === 'keep') return
  const r = await (action.do === 'reset' ? host.reset(entry.key) : host.set(entry.key, action.value))
  if (!r.ok) host.fail(r.message)
}
