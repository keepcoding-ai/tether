// The settings as functions: the generic four (`settings.list`, `.get`, `.set`, `.reset`) and one per key (`setting.<key>`), all
// read from what the settings page lists and written by what it writes with, so a setting is offered by being declared. The value
// of one marked `secret` never leaves: only whether it is filled. No text here repeats a value that was given.
import type { SettingEntry, SettingsList, SettingWriteResult } from '../../shared/api.ts'
import type { JsonSchema } from '../../shared/functions.ts'
import { isValidSetting, type SettingSchema } from '../../shared/vscode-configuration-registry.ts'
import { FunctionError, type MainFunction } from './host.ts'
import { didYouMean } from './nearest.ts'

export interface SettingsFunctionsDeps {
  /** `settings:list`. */
  list(): SettingsList
  /** `settings:set` and `settings:reset`. */
  write(key: string, value: unknown, reset: boolean): SettingWriteResult
  /** Resolves when nothing waits to be written: whether settings.json holds what is in force. */
  saved(): Promise<boolean>
}

export const SETTING_FUNCTION = 'setting.'
const LIST_DEFAULT = 30
const LIST_MAX = 100

const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) })

/** The values a setting takes. */
function valueSchema(s: SettingSchema): JsonSchema {
  const labels = s.type === 'string' && s.enum && s.enumLabels ? ` ${s.enum.map((v, i) => `${JSON.stringify(v)}: ${s.enumLabels![i] ?? v}`).join('; ')}.` : ''
  return {
    type: s.type, description: `The new value.${labels}`,
    ...(s.type === 'string' && s.enum ? { enum: [...s.enum] } : {}),
    ...((s.type === 'number' || s.type === 'integer') && s.min !== undefined ? { minimum: s.min } : {}),
    ...((s.type === 'number' || s.type === 'integer') && s.max !== undefined ? { maximum: s.max } : {}),
  }
}

function allowed(s: SettingSchema): string {
  if (s.type === 'boolean') return 'true or false'
  if (s.type === 'string') return s.enum ? `one of ${s.enum.map(v => JSON.stringify(v)).join(', ')}` : 'a text'
  const kind = s.type === 'integer' ? 'a whole number' : 'a number'
  if (s.min !== undefined && s.max !== undefined) return `${kind} from ${s.min} to ${s.max}`
  return s.min !== undefined ? `${kind}, ${s.min} or more` : s.max !== undefined ? `${kind}, ${s.max} or less` : kind
}

/** What an agent reads of a setting. */
function told({ key, schema: s, value, configured, nodeTitle }: SettingEntry): Record<string, unknown> {
  return {
    key, title: s.title, ...(s.description ? { description: s.description } : {}), node: nodeTitle, set: configured,
    ...(s.houseEffect ? { houseEffect: s.houseEffect } : {}),
    ...(s.secret ? { secret: true, filled: value !== '' } : { value }),
    default: s.default, allowed: allowed(s),
  }
}

const folded = (t: string): string => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function settingsFunctions(deps: SettingsFunctionsDeps): MainFunction[] {
  const entryOf = (key: string): SettingEntry => {
    const { entries } = deps.list()
    const entry = entries.find(e => e.key === key)
    if (!entry) throw new FunctionError('unknown-setting', `there is no setting with that key.${didYouMean(key, entries.map(e => e.key))} The settings of an extension exist while it is on.`)
    return entry
  }
  const write = async (key: string, value: unknown, reset: boolean): Promise<Record<string, unknown>> => {
    const { schema } = entryOf(key)
    if (!reset && !isValidSetting(schema, value)) throw new FunctionError('invalid-value', `${key} does not take that value: it takes ${allowed(schema)}.`)
    const r = deps.write(key, value, reset)
    if (!r.ok) throw new FunctionError('not-written', `${key} was not changed: ${r.message}`)
    if (!await deps.saved()) throw new FunctionError('not-saved', `${key} changed in the open app, but settings.json could not be confirmed on disk: it may be lost at the next start.`)
    return { key, done: reset ? 'reset' : 'set', set: entryOf(key).configured }
  }
  /** The generic pair leaves alone what has a warning or a secret: tetherd marks, logs and hides by function, so those go by their own. */
  const generalWrite = (key: string, value: unknown, reset: boolean): Promise<Record<string, unknown>> => {
    const { schema } = entryOf(key)
    if (schema.houseEffect || schema.secret) throw new FunctionError('own-function', `${key} was not changed: ${schema.houseEffect ? 'it affects the whole house' : 'it is a secret'}, so it is changed only by its own function, ${SETTING_FUNCTION}${key}.`)
    return write(key, value, reset)
  }
  const keyInput: JsonSchema = { type: 'string', minLength: 1, description: 'The full key, as settings.list gives it (ui.deskLine).' }
  const written = object({ key: { type: 'string' }, done: { type: 'string', enum: ['set', 'reset'] }, set: { type: 'boolean', description: 'Whether settings.json has a value for it now.' } })
  const base = { scope: 'house' as const }

  const generic: MainFunction[] = [
    {
      ...base, id: 'settings.list', title: 'Listar configurações',
      description: 'Find a setting of the tether by words of its key, title or description, before reading or changing it. Answers keys and titles, never values; `next` is the `from` of the following page.',
      input: object({ text: { type: 'string', description: 'Every word must be there; absent: all.' }, limit: { type: 'integer', minimum: 1, maximum: LIST_MAX, description: `Default ${LIST_DEFAULT}.` }, from: { type: 'integer', minimum: 0 } }),
      output: { type: 'object' },
      run: ({ text, limit, from }) => {
        const words = folded(typeof text === 'string' ? text : '').split(/\s+/).filter(Boolean)
        const found = deps.list().entries.filter(e => { const t = folded(`${e.key} ${e.schema.title} ${e.schema.description ?? ''} ${e.nodeTitle}`); return words.every(w => t.includes(w)) })
        const start = typeof from === 'number' ? Math.max(0, Math.floor(from)) : 0
        const end = start + (typeof limit === 'number' ? Math.min(LIST_MAX, Math.max(1, Math.floor(limit))) : LIST_DEFAULT)
        return {
          settings: found.slice(start, end).map(e => ({ key: e.key, title: e.schema.title, node: e.nodeTitle, set: e.configured, ...(e.schema.secret ? { secret: true } : {}) })),
          total: found.length, ...(end < found.length ? { next: end } : {}),
        }
      },
    },
    {
      ...base, id: 'settings.get', title: 'Ler uma configuração',
      description: 'Read one setting of the tether: the value in force, the default and what it takes. A secret one only says whether it is filled.',
      input: object({ key: keyInput }, ['key']), output: { type: 'object' },
      run: ({ key }) => told(entryOf(String(key))),
    },
    {
      ...base, id: 'settings.set', title: 'Mudar uma configuração', secret: true,
      description: 'Change one setting of the tether, as the person would in its settings screen. It is on disk when this answers. One that is secret or affects the whole house is refused here: use setting.<key>.',
      input: object({ key: keyInput, value: { description: 'What settings.get says it takes.' } }, ['key', 'value']), output: written,
      run: ({ key, value }) => generalWrite(String(key), value, false),
    },
    {
      ...base, id: 'settings.reset', title: 'Voltar uma configuração ao padrão',
      description: 'Put one setting of the tether back to its default, taking its value out of settings.json. One that is secret or affects the whole house is refused here: use setting.<key>.',
      input: object({ key: keyInput }, ['key']), output: written,
      run: ({ key }) => generalWrite(String(key), undefined, true),
    },
  ]

  const perKey = deps.list().entries.map(({ key, schema: s, nodeTitle }): MainFunction => ({
    ...base, id: `${SETTING_FUNCTION}${key}`, title: `${nodeTitle}: ${s.title}`,
    description: `Setting of the tether: "${s.title}" (${nodeTitle}).${s.description ? ` ${s.description}` : ''} With no input it is read; \`value\` changes it; \`reset\` puts the default back.`,
    input: object({ value: valueSchema(s), reset: { type: 'boolean', description: 'true: back to the default. Not together with `value`.' } }),
    output: { type: 'object' }, ...(s.secret ? { secret: true } : {}), ...(s.houseEffect ? { houseEffect: s.houseEffect } : {}),
    run: ({ value, reset }) => {
      if (value !== undefined && reset === true) throw new FunctionError('invalid-input', 'give `value` or `reset`, not both')
      return value === undefined && reset !== true ? told(entryOf(key)) : write(key, value, reset === true)
    },
  }))
  return [...generic, ...perKey]
}
