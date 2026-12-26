// The lean MCP entry: three tools (`find`, `describe`, `run`) in front of every function of the registry, so an agent carries
// three schemas in its context instead of hundreds. Only the tools: who serves them says who the caller is (beings/server.ts).
import type { FunctionOutcome, JsonSchema } from '../../../app/shared/functions.ts'
import { unknownFunction, type FunctionCaller, type FunctionRegistry } from './registry.ts'
import { invalidInputText, validateInput } from './validate.ts'

const FIND_DEFAULT = 20
const FIND_MAX = 50

type Json = Record<string, unknown>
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
    description: 'Run one function. The input is checked first: when it is refused nothing was run, and the answer says each field to fix. A command of the window given its input answers when it ends, however long it takes; with no input, or when it opened a box for the person, it answers the outcome `waiting` after some 3 s. `waiting` is no failure: it may yet finish, so do not repeat it at once, for a repeat may do it twice.',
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

/** `tools/call`: its result, or undefined for a tool that does not exist. Never rejects. */
export async function callFunctionTool(registry: FunctionRegistry, caller: FunctionCaller, name: string, args: unknown): Promise<Json | undefined> {
  const tool = TOOLS.find((t) => t.name === name)
  return tool && resultOf(name, await outcomeOf(registry, caller, tool, args ?? {}))
}

async function outcomeOf(registry: FunctionRegistry, caller: FunctionCaller, { name, inputSchema }: Tool, args: unknown): Promise<FunctionOutcome> {
  // The arguments of `run` may carry a secret in the wrong place, before it is known which function they are for.
  const fields = validateInput(inputSchema, args, { secret: name === 'run' })
  if (fields.length > 0) return { ok: false, code: 'invalid-input', message: invalidInputText(`the tool ${name}`, fields).split('\n').slice(0, -1).join('\n'), fields }
  const a = args as Json
  if (name === 'find') return find(registry, caller, a.query as string, a.limit as number | undefined, a.after as string | undefined)
  if (name === 'run') return registry.run(caller, a.id as string, a.input)
  const info = registry.describe(caller, a.id as string)
  return info ? { ok: true, output: info } : unknownFunction(a.id as string)
}

function find(registry: FunctionRegistry, caller: FunctionCaller, query: string, limit = FIND_DEFAULT, after?: string): FunctionOutcome {
  const text = query.trim()
  const other = OTHER_SEARCHES[text[0] ?? '']
  if (other) return { ok: false, code: 'not-connected', message: `Nothing was searched: the search ${other} is not connected yet. Only functions can be found here for now: write the words with no prefix, or after ">".` }
  const page = registry.search(caller, text.startsWith('>') ? text.slice(1) : text, limit, after)
  if (!page) return { ok: false, code: 'unknown-page', message: 'The list changed and `after` is not in it any more: repeat the search without it.' }
  return { ok: true, output: { functions: page.found, total: page.total, ...(page.next !== undefined ? { next: page.next } : {}) } }
}

/** The result of a tool: structured for whoever reads it so, and the same as text for the other clients. An image is a block of its own, in neither. */
function resultOf(name: string, r: FunctionOutcome): Json {
  if (!r.ok) return { content: [{ type: 'text', text: r.message }], structuredContent: r, isError: true }
  const { image, ...rest } = r
  const structured = name === 'run' ? rest : r.output as Json
  return { content: [{ type: 'text', text: JSON.stringify(structured) }, ...(image ? [{ type: 'image', ...image }] : [])], structuredContent: structured }
}
