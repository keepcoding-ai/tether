// The two ways into a command that declares its input (extensions/types.ts, CommandContribution.input): an agent gives the
// input and the act is done with no box; whoever gives none, or runs it from a menu, a key or a link, goes through the box.
import type { RunContext, RunSource } from '../app/renderer/commands.ts'
import type { JsonSchema } from '../app/shared/functions.ts'

export type AgentInput = Readonly<Record<string, unknown>>
export type CommandRun = (source?: RunSource, arg?: unknown, ctx?: RunContext) => unknown

/** The schema of an input: an object with these fields and no other, `required` being the ones it cannot do without. */
export const inputOf = (required: readonly string[], properties: Readonly<Record<string, JsonSchema>>): JsonSchema =>
  ({ type: 'object', additionalProperties: false, ...(required.length > 0 ? { required: [...required] } : {}), properties: { ...properties } })

/** `act` answers what was done, and throws what the agent must read; it hands `ctx.call` on with what it asks (RunContext). `box` is the person's way, with the argument as it came. */
export function withInput(act: (input: AgentInput, ctx?: RunContext) => unknown, box: CommandRun): CommandRun {
  return (source, arg, ctx) => (source === 'agent' && isInput(arg) ? act(arg, ctx) : box(source, arg, ctx))
}

const isInput = (arg: unknown): arg is AgentInput =>
  typeof arg === 'object' && arg !== null && !Array.isArray(arg) && Object.keys(arg).length > 0

/** A text the input must have (the schema was checked for an agent; this holds for whoever else calls). */
export function textOf(input: AgentInput, field: string): string {
  const v = input[field]
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`"${field}" is a text and is needed`)
  return v
}

export const optionalText = (input: AgentInput, field: string): string | undefined => (input[field] === undefined ? undefined : textOf(input, field))

export function textsOf(input: AgentInput, field: string): string[] {
  const v = input[field]
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []
}

export const PATH_INPUT = 'An absolute path on this computer.'

/** An absolute path of the input, in the way the app compares paths: `\` on a drive or a share, and nothing that climbs (`..`). */
export function pathOf(input: AgentInput, field: string): string {
  const raw = textOf(input, field)
  const windows = /^[a-z]:[\\/]/i.test(raw) || raw.startsWith('\\\\')
  if (!windows && !raw.startsWith('/')) throw new Error(`"${field}" is not an absolute path`)
  const sep = windows ? '\\' : '/'
  const parts = (windows ? raw.replaceAll('/', '\\') : raw).split(sep)
  if (parts.some(p => p === '..' || p === '.')) throw new Error(`"${field}" has "." or ".." in it: give the path itself`)
  const path = parts.join(sep)
  const root = windows ? /^[a-z]:\\$/i.test(path) : path === '/'
  return root ? path : path.replace(windows ? /\\+$/ : /\/+$/, '')
}

/** Said in the description of a command that acts on something shared as the person could, whoever runs it: its scope is `house`. */
export const PERSONS_POWER = 'It acts with the person\'s power over'
