// The lean MCP entry: three tools (`find`, `describe`, `run`) in front of every function of the registry, so an agent carries
// three schemas in its context instead of hundreds. Served over Streamable HTTP by an McpHttpHost of its own, apart from the
// `tether` server of the panes; raw JSON-RPC in the mold of the door's (door/mcp.ts), and `server/discover` is answered
// "method not found" for the same reason.
//
// It exists only with a CallerSource: the route names the caller, the key proves it, and the source says at every call who that is.
import { McpHttpHost, type McpBackend, type McpTransport } from '../mcp-http.ts'
import { LEGACY_REVISIONS } from '../ronda-channel.ts'
import type { FunctionOutcome, JsonSchema } from '../../../app/shared/functions.ts'
import type { CallerSource } from './caller.ts'
import type { FunctionRegistry } from './registry.ts'
import { invalidInputText, validateInput } from './validate.ts'

export const FUNCTIONS_MCP_SERVER = 'tether-functions'
const FIND_DEFAULT = 20
const FIND_MAX = 50

const INSTRUCTIONS = 'Everything the tether can do, behind three tools. `find` what you want to do in a few words, `describe` a function to read its schema, `run` it. A refused input says which field is wrong and what is expected.'

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

interface Tool { name: string; description: string; inputSchema: JsonSchema }
export const TOOLS: readonly Tool[] = [
  {
    name: 'find',
    description: 'Search what the tether can do: agents and panes, processes, issues, commands of the app, settings. Returns id, title and one line of each function, best first; read one with describe before running it. Every word must match, so use few words; an empty query lists everything.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A few words in English or Portuguese, accents optional. A leading `>` also means functions. `#`, `@` and `!` are reserved for other kinds of search, not connected yet.' },
        limit: { type: 'integer', minimum: 1, maximum: FIND_MAX, description: `How many to return (default ${FIND_DEFAULT}).` },
        after: { type: 'string', description: 'The `next` of the previous answer, with the same query: the page after it.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'describe',
    description: 'Read one function whole: when to use it, the JSON Schema of its input and of its output, and where it runs.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The id, as find returned it.' } }, required: ['id'] },
  },
  {
    name: 'run',
    description: 'Run one function. The input is checked first: when it is refused nothing was run, and the answer says each field to fix.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The id, as find returned it.' },
        input: { type: 'object', description: "The function's own input, as its schema in describe asks. Leave it out when it takes none." },
      },
      required: ['id'],
    },
  },
]

const OTHER_SEARCHES: Readonly<Record<string, string>> = { '#': 'by #', '@': 'by @', '!': 'by !' }

export class FunctionEntry {
  private readonly registry: FunctionRegistry
  private readonly source: CallerSource
  private readonly host: McpHttpHost

  constructor(o: { registry: FunctionRegistry; source: CallerSource; log(msg: string): void }) {
    this.registry = o.registry
    this.source = o.source
    this.host = new McpHttpHost({ name: FUNCTIONS_MCP_SERVER, log: o.log })
  }

  /** Listens, then hands the source its callers. */
  async open(): Promise<void> {
    const port = await this.host.listen()
    await this.source.open({
      grant: (id, key) => {
        this.host.grant(id, key, { create: () => new FunctionBackend((name, args) => this.call(id, name, args)) })
        return `http://localhost:${port}/mcp/${encodeURIComponent(id)}`
      },
      revoke: (id) => this.host.revoke(id),
    })
  }

  close(): Promise<void> { return this.host.close() }

  /** `tools/call`: undefined for a tool that does not exist. Never rejects. */
  private async call(callerId: string, name: string, args: unknown): Promise<FunctionOutcome | undefined> {
    const tool = TOOLS.find((t) => t.name === name)
    if (!tool) return undefined
    const caller = this.source.callerOf(callerId)
    if (!caller) return { ok: false, code: 'unknown-caller', message: 'Nothing was run: this caller is not known to the tether any more.' }
    // The arguments of `run` may carry a secret in the wrong place, before it is known which function they are for.
    const fields = validateInput(tool.inputSchema, args ?? {}, { secret: name === 'run' })
    if (fields.length > 0) return { ok: false, code: 'invalid-input', message: `${invalidInputText(`the tool ${name}`, fields).split('\n').slice(0, -1).join('\n')}`, fields }
    const a = (args ?? {}) as Json
    if (name === 'find') return this.find(a.query as string, a.limit as number | undefined, a.after as string | undefined)
    if (name === 'run') return this.registry.run(caller, a.id as string, a.input)
    const info = this.registry.get(a.id as string)
    return info ? { ok: true, output: info } : { ok: false, code: 'unknown-function', message: `There is no function ${JSON.stringify((a.id as string).slice(0, 100))}. Use find to search by what you want to do.` }
  }

  private find(query: string, limit = FIND_DEFAULT, after?: string): FunctionOutcome {
    const text = query.trim()
    const other = OTHER_SEARCHES[text[0] ?? '']
    if (other) return { ok: false, code: 'not-connected', message: `Nothing was searched: the search ${other} is not connected yet. Only functions can be found here for now: write the words with no prefix, or after ">".` }
    const page = this.registry.search(text.startsWith('>') ? text.slice(1) : text, limit, after)
    if (!page) return { ok: false, code: 'unknown-page', message: 'The list changed and `after` is not in it any more: repeat the search without it.' }
    return { ok: true, output: { functions: page.found, total: page.total, ...(page.next !== undefined ? { next: page.next } : {}) } }
  }
}

/** The result of a tool: structured for whoever reads it so, and the same as text for the other clients. */
function resultOf(name: string, r: FunctionOutcome): Json {
  if (!r.ok) return { content: [{ type: 'text', text: r.message }], structuredContent: r, isError: true }
  const structured = name === 'run' ? r : r.output as Json
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
}

/** One caller's server. */
class FunctionBackend implements McpBackend {
  private readonly call: (name: string, args: unknown) => Promise<FunctionOutcome | undefined>
  private transport: McpTransport | undefined
  constructor(call: (name: string, args: unknown) => Promise<FunctionOutcome | undefined>) { this.call = call }

  async connect(t: McpTransport): Promise<void> {
    const previous = this.transport
    this.transport = undefined
    await previous?.close()
    this.transport = t
    t.onmessage = (raw) => {
      if (!isObject(raw) || typeof raw.method !== 'string' || raw.id === undefined) return // notifications and answers: nothing to do
      const id = raw.id
      const reply = (body: Json): void => { void t.send({ jsonrpc: '2.0', id, ...body }) }
      const params = isObject(raw.params) ? raw.params : {}
      if (raw.method === 'initialize') {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
        reply({ result: {
          protocolVersion: LEGACY_REVISIONS.includes(asked) ? asked : LEGACY_REVISIONS.at(-1)!,
          serverInfo: { name: FUNCTIONS_MCP_SERVER, version: '1.0.0' }, capabilities: { tools: {} }, instructions: INSTRUCTIONS,
        } })
      } else if (raw.method === 'ping') reply({ result: {} })
      else if (raw.method === 'tools/list') reply({ result: { tools: TOOLS } })
      else if (raw.method === 'tools/call') {
        const name = String(params.name ?? '')
        this.call(name, params.arguments)
          .then((r) => reply(r ? { result: resultOf(name, r) } : { error: { code: -32602, message: `Unknown tool: ${name.slice(0, 100)}` } }))
          .catch((e: unknown) => reply({ error: { code: -32603, message: e instanceof Error ? e.message : String(e) } }))
      } else reply({ error: { code: -32601, message: 'Method not found' } })
    }
    await t.start()
  }

  async close(): Promise<void> {
    const t = this.transport
    this.transport = undefined
    await t?.close()
  }
}
