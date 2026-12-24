// The ronda as MCP tools of the `tether-ronda` server (ronda-channel.ts): switch on, see, switch off. They exist because an
// agent's shell may not carry the TETHER_* variables the CLI needs (soul filters them out of its Bash, on purpose). Same rules
// and same words as `tether patrol` (src/cli/ronda.ts): the daemon's own operations (RondaOps, server.ts) and the texts of
// ronda.ts. The pane is always the one of the connection; no tool takes a slot.
import { describeRonda, describeRondaOff, describeRondaSet, describeRondaUnavailable, RONDA_DEFAULT_INTERVAL, type RondaChange, type RondaOutcome, type RondaView } from './ronda.ts'

export interface RondaSetReply { ronda: RondaView | null; rondaOutcome: RondaOutcome }
export interface RondaOffReply { ronda: null; rondaOutcome: 'off' | 'was-off' }

/** What the tools do to one slot's ronda. A refusal rejects with an error whose `code` is the protocol's (ErrorCode). */
export interface RondaOps {
  set(slotId: string, change: RondaChange): Promise<RondaSetReply>
  get(slotId: string): Promise<RondaView | null>
  off(slotId: string, force: boolean): Promise<RondaOffReply>
}

/** How the stimulus of a criterion tells a tool's caller to force the switch-off. */
export const RONDA_TOOL_FORCE = 'patrol_off com force: true'

type Json = Record<string, unknown>
const text = (description: string): Json => ({ type: 'string', description })
const schema = (properties: Json): Json => ({ type: 'object', properties, additionalProperties: false })

export const RONDA_TOOLS = [
  {
    name: 'patrol_on',
    description: `Turns on this pane's patrol, or changes it when already on: from time to time, when you are idle, tether nudges you through this channel. What you leave out stays as it is. Answers with the patrol as it became.`,
    inputSchema: schema({
      interval: text(`Time between nudges, in minutes or hours: 15m, 1h, 1h30m (from 1m to 24h). A new patrol without it uses ${RONDA_DEFAULT_INTERVAL}.`),
      nudge: text('Extra text added to the default nudge. An empty string clears it.'),
      criterion: text('Stop criterion: when the patrol may be turned off. An empty string clears it.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'patrol_status',
    description: `Shows this pane's patrol: interval, next nudge, extra nudge, stop criterion and channel.`,
    inputSchema: schema({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'patrol_off',
    description: `Turns off this pane's patrol. If it has a stop criterion, it stays on and the answer asks whether the criterion was met; force turns it off anyway.`,
    inputSchema: schema({ force: { type: 'boolean', description: 'Turn off even with a stop criterion. Only with a reason, which you tell the user.' } }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
]

const result = (said: string, isError = false): Json => ({ result: { content: [{ type: 'text', text: said.trimEnd() }], ...(isError ? { isError: true } : {}) } })

/** The body of the answer to a `tools/call` made by `slotId`. Never rejects: a refusal is a tool result with `isError`. */
export async function callRondaTool(ops: RondaOps, slotId: string, params: unknown): Promise<Json> {
  const { name, arguments: given = {} } = (params ?? {}) as { name?: unknown; arguments?: unknown }
  const tool = RONDA_TOOLS.find(t => t.name === name)
  if (!tool) return { error: { code: -32602, message: `Unknown tool: ${typeof name === 'string' ? name : ''}` } }
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return { error: { code: -32602, message: 'arguments must be an object' } }
  const args = given as Json
  const known = tool.inputSchema.properties as Json
  const extra = Object.keys(args).filter(k => !Object.hasOwn(known, k))
  if (extra.length) return result(`${tool.name} não recebe ${extra.join(', ')}; a ronda é sempre a deste painel.`, true)
  if (args.force !== undefined && typeof args.force !== 'boolean') return result('force deve ser true ou false', true)
  try {
    if (tool.name === 'patrol_status') return result(describeRonda(await ops.get(slotId)))
    if (tool.name === 'patrol_off') return result(describeRondaOff((await ops.off(slotId, args.force === true)).rondaOutcome))
    const r = await ops.set(slotId, args as RondaChange) // the types are checked there, as for the CLI's request
    return result(describeRondaSet(r.rondaOutcome, r.ronda, args.interval === undefined))
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const code = (e as { code?: unknown } | null)?.code
    // The stimulus is meant for the agent to read and answer: not an error, and it says first that nothing was switched off.
    if (code === 'ronda-criterion') return result(`A ronda segue ligada. ${message}`)
    return result(code === 'ronda-unavailable' ? describeRondaUnavailable(message) : message, true)
  }
}
