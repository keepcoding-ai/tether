// Validates the input of a function against its JSON Schema, before the input leaves tetherd, with errors that teach: which
// field, what is wrong, what is expected there. It knows the shapes the schemas of this repository use and no other;
// `unknownShape` says when a schema goes beyond them, so an offer is refused instead of being half checked.
//
// With `secret`, nothing of what was received is repeated: neither a value nor the name of a property the schema does not
// declare (a secret written in the wrong place would be one).
import type { FunctionFieldError, JsonSchema } from '../../../app/shared/functions.ts'

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

const TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const
/** What constrains a value, and what only describes it. */
const KEYWORDS = new Set(['type', 'enum', 'anyOf', 'properties', 'required', 'additionalProperties', 'items', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'])
const NOTES = new Set(['description', 'title', 'default', 'examples', '$schema'])
/** Fields listed in one refusal. */
const FIELDS_MAX = 20
const PREVIEW_MAX = 60
const CHOICES_MAX = 30

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)
const typesOf = (s: Json): string[] => (Array.isArray(s.type) ? s.type as string[] : typeof s.type === 'string' ? [s.type] : [])
const at = (path: string, key: string): string => (path ? `${path}.${key}` : key)

/** What of `schema` the validator does not know, as `path: keyword`; undefined when it knows all of it. */
export function unknownShape(schema: unknown, path = ''): string | undefined {
  if (!isObject(schema)) return `${path || 'schema'}: not an object`
  const here = path || 'schema'
  for (const key of Object.keys(schema)) if (!KEYWORDS.has(key) && !NOTES.has(key)) return `${here}: ${key}`
  for (const t of schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]) {
    if (!(TYPES as readonly unknown[]).includes(t)) return `${here}: type ${String(t)}`
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) return `${here}: enum`
  if (schema.required !== undefined && !(Array.isArray(schema.required) && schema.required.every((k) => typeof k === 'string'))) return `${here}: required`
  for (const k of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']) if (schema[k] !== undefined && typeof schema[k] !== 'number') return `${here}: ${k}`
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties)) return `${here}: properties`
    for (const [key, sub] of Object.entries(schema.properties)) { const bad = unknownShape(sub, at(path, key)); if (bad) return bad }
  }
  if (schema.items !== undefined) { const bad = unknownShape(schema.items, `${path}[]`); if (bad) return bad }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') { const bad = unknownShape(schema.additionalProperties, at(path, '*')); if (bad) return bad }
  if (schema.anyOf !== undefined) {
    if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) return `${here}: anyOf`
    for (const sub of schema.anyOf) { const bad = unknownShape(sub, path); if (bad) return bad }
  }
  return undefined
}

function kindOf(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

function isOf(v: unknown, type: string): boolean {
  if (type === 'integer') return Number.isInteger(v)
  if (type === 'number') return typeof v === 'number' && Number.isFinite(v)
  return kindOf(v) === type
}

/** What a schema asks for, in a few words. */
function expectedOf(schema: Json): string {
  if (Array.isArray(schema.enum)) {
    const all = schema.enum.slice(0, CHOICES_MAX).map((v) => JSON.stringify(v)).join(', ')
    return `one of ${all}${schema.enum.length > CHOICES_MAX ? ', …' : ''}`
  }
  if (Array.isArray(schema.anyOf)) return schema.anyOf.map((s) => expectedOf(s as Json)).join(' or ')
  const types = typesOf(schema)
  if (types.length === 0) return 'any value'
  const range = (lo: unknown, hi: unknown, what = ''): string =>
    lo !== undefined && hi !== undefined ? ` from ${lo} to ${hi}${what}` : lo !== undefined ? ` of at least ${lo}${what}` : hi !== undefined ? ` of at most ${hi}${what}` : ''
  return types.map((t) => {
    if (t === 'integer' || t === 'number') return t + range(schema.minimum, schema.maximum)
    if (t === 'string') return t + range(schema.minLength, schema.maxLength, ' characters')
    if (t === 'array') return `array${isObject(schema.items) ? ` of ${expectedOf(schema.items)}` : ''}${range(schema.minItems, schema.maxItems, ' items')}`
    if (t === 'object' && isObject(schema.properties)) return `object with ${Object.keys(schema.properties).join(', ') || 'no properties'}`
    return t
  }).join(' or ')
}

/** Every problem of `input` (at most FIELDS_MAX), empty when it is good. */
export function validateInput(schema: JsonSchema, input: unknown, o: { secret?: boolean } = {}): FunctionFieldError[] {
  const secret = o.secret === true
  const out: FunctionFieldError[] = []
  const got = (v: unknown): string => (secret || typeof v === 'object' ? kindOf(v) : `${kindOf(v)} ${clip(JSON.stringify(v) ?? '', PREVIEW_MAX)}`)
  const add = (path: string, problem: string, expected: string): void => { if (out.length < FIELDS_MAX) out.push({ path, problem, expected }) }

  const check = (s: Json, v: unknown, path: string): void => {
    if (out.length >= FIELDS_MAX) return
    if (Array.isArray(s.anyOf)) {
      const tries = s.anyOf.map((sub) => validateInput(sub as Json, v, o))
      if (tries.some((t) => t.length === 0)) return
      // The branch of the right kind says more than "none of them": its own problems are the ones to fix.
      const near = s.anyOf.findIndex((sub) => { const t = typesOf(sub as Json); return t.length > 0 && t.some((x) => isOf(v, x)) })
      if (near < 0) add(path, `got ${got(v)}`, expectedOf(s))
      else for (const e of tries[near]!) add(e.path ? (e.path.startsWith('[') ? path + e.path : at(path, e.path)) : path, e.problem, e.expected)
      return
    }
    const types = typesOf(s)
    if (types.length > 0 && !types.some((t) => isOf(v, t))) { add(path, `got ${got(v)}`, expectedOf(s)); return }
    if (Array.isArray(s.enum) && !s.enum.includes(v)) { add(path, secret ? 'not one of the accepted values' : `got ${got(v)}`, expectedOf(s)); return }
    if (typeof v === 'number') {
      if (v < (s.minimum as number ?? -Infinity) || v > (s.maximum as number ?? Infinity)) add(path, secret ? 'out of range' : `got ${got(v)}`, expectedOf(s))
    } else if (typeof v === 'string') {
      if (v.length < (s.minLength as number ?? 0) || v.length > (s.maxLength as number ?? Infinity)) add(path, secret ? 'wrong length' : `has ${v.length} characters`, expectedOf(s))
    } else if (Array.isArray(v)) {
      if (v.length < (s.minItems as number ?? 0) || v.length > (s.maxItems as number ?? Infinity)) add(path, `has ${v.length} items`, expectedOf(s))
      if (isObject(s.items)) for (const [i, item] of v.entries()) check(s.items, item, `${path}[${i}]`)
    } else if (isObject(v)) checkObject(s, v, path)
  }

  const checkObject = (s: Json, v: Json, path: string): void => {
    const props = isObject(s.properties) ? s.properties : undefined
    for (const key of (s.required as string[] | undefined) ?? []) {
      if (!Object.hasOwn(v, key) || v[key] === undefined) add(at(path, key), 'missing', expectedOf(isObject(props?.[key]) ? props[key] : {}))
    }
    // With no property declared the schema says only "an object"; `additionalProperties` opens a schema or types the rest.
    const rest = s.additionalProperties
    let hidden = 0
    for (const [key, value] of Object.entries(v)) {
      if (value === undefined) continue
      if (props && Object.hasOwn(props, key)) check(props[key] as Json, value, at(path, key))
      else if (isObject(rest)) check(rest, value, at(path, secret ? '*' : key))
      else if (rest === false || (props && rest !== true)) {
        const known = Object.keys(props ?? {})
        const expected = known.length > 0 ? `only ${known.join(', ')}` : 'no properties'
        if (!secret) add(at(path, clip(key, PREVIEW_MAX)), 'unknown property', expected)
        else if (hidden++ === 0) add(path, 'has a property the schema does not declare (its name is not repeated here)', expected)
      }
    }
  }

  check(schema, input, '')
  return out
}

/** The refusal as one text; `id` is the function whose schema `describe` shows. */
export function invalidInputText(id: string, fields: readonly FunctionFieldError[]): string {
  const lines = fields.map((f) => `- ${f.path || '(input)'}: ${f.problem}; expected ${f.expected}`)
  return `Nothing was run: the input of ${id} is not valid.\n${lines.join('\n')}\nCall describe with { "id": "${id}" } to see the whole schema.`
}
