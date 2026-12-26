// The background subagents of a pane as `agents work` shows them: the title, the last tool and its hour, read from the files
// Claude keeps by the conversation (`<session>/subagents/agent-<id>.jsonl` and `.meta.json`). A pure read, made only when asked.
//
// Nothing a subagent read, wrote or received leaves this file: only the name of a tool (checked by its shape), hours, the title
// and the type. The reason of a failed read carries no path and nothing of the raw error.
import { basename, dirname, join } from 'node:path'
import { redactText } from '../../../../src/core/faults-redact.ts'
import { looksSecretValue, MASK } from '../../../../src/core/redact-args.ts'
import type { TranscriptRef } from '../../../../src/agents/types.ts'
import type { VerbApi } from './common.ts'
import type { Lanes } from './work-output.ts'

/** Subagents read in one call; the newest stay. */
export const AGENTS_MAX = 20
/** The end of the conversation read first, and the only larger one tried when no tool call shows up in it. */
const TAILS = [64 * 1024, 512 * 1024]
const META_BYTES = 64 * 1024
const TITLE_MAX = 120
const TYPE_MAX = 64
const NO_TITLE = 'subagente'
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const TOOL_RE = /^[A-Za-z0-9_-]{1,128}$/
const STAMP_RE = /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/

const BAD_ID = 'o id do subagente não tem a forma esperada'
const BAD_PLACE = 'a conversa do subagente não está na pasta da sessão'
const GONE = 'não achei a conversa do subagente'
const UNREADABLE = 'não consegui ler a conversa do subagente'
const NO_TOOL = 'não sei qual é a última ferramenta: nenhuma aparece no trecho que o tether lê'
const BAD_TOOL = 'o nome da última ferramenta não tem a forma esperada'
const NO_META = 'não consegui ler o título do subagente'

export interface AgentEntry {
  id: string; title: string; type?: string; since: string; lastSign?: string
  /** The last tool called, and when. */
  tool?: string; toolAt?: string
  /** That call has no result yet. */
  running?: true
}
export interface AgentRead { entry: AgentEntry; unread: { fact: string; why: string }[] }
/** A call of a tool; `tool` is absent when its name is not one to show. */
export interface LastTool { tool?: string; at?: string; running: boolean }

type Io = Pick<VerbApi['io'], 'realpath' | 'stat' | 'readTail'>
type Fields = Record<string, unknown>

const codeOf = (e: unknown): string | undefined => (e as { code?: string } | null)?.code
const fieldsOf = (v: unknown): Fields => (v && typeof v === 'object' ? v as Fields : {})

/** One line with no control character and no secret, cut only after the mask. */
export function oneLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  const words = redactText(v).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().split(' ')
  return [...words.map((w) => (looksSecretValue(w) ? MASK : w)).join(' ')].slice(0, max).join('')
}

/** The last tool call in the end of a conversation; undefined when no whole line has one. A line cut or invalid is skipped. */
export function lastToolOf(piece: { text: string; truncated: boolean }): LastTool | undefined {
  const lines = piece.text.split('\n')
  if (piece.truncated) lines.shift()
  const answered = new Set<unknown>()
  for (let i = lines.length - 1; i >= 0; i--) {
    let line: Fields
    try { line = fieldsOf(JSON.parse(lines[i]!)) } catch { continue }
    const content = fieldsOf(line.message).content
    if (!Array.isArray(content)) continue
    const blocks = content.map(fieldsOf)
    if (line.type === 'user') for (const b of blocks) if (b.type === 'tool_result') answered.add(b.tool_use_id)
    if (line.type !== 'assistant') continue
    const call = blocks.findLast((b) => b.type === 'tool_use')
    if (!call) continue
    const at = typeof line.timestamp === 'string' && STAMP_RE.test(line.timestamp) ? Date.parse(line.timestamp) : NaN
    return {
      ...(typeof call.name === 'string' && TOOL_RE.test(call.name) ? { tool: call.name } : {}),
      ...(Number.isNaN(at) ? {} : { at: new Date(at).toISOString() }),
      running: typeof call.id === 'string' && !answered.has(call.id),
    }
  }
  return undefined
}

/** Whether `path` is on a local disk, by its text alone: touching a network path already sends the machine's credentials. */
function isLocalPath(path: string): boolean {
  const win = process.platform === 'win32'
  return (win ? /^[A-Za-z]:[\\/][^:]*$/ : /^\/(?![\\/])/).test(path) && !path.split(win ? /[\\/]+/ : /\/+/).includes('..')
}

const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** Where the subagents of a session are: the folder as named, and the one it has to resolve to. */
interface Place { dir: string; real: string }

async function placeOf(io: Io, ref: TranscriptRef): Promise<Place | undefined> {
  if (!isLocalPath(ref.file) || !ref.file.endsWith('.jsonl')) return undefined
  const project = dirname(ref.file)
  const real = await io.realpath(project)
  if (!isLocalPath(real)) return undefined
  // Only the project folder may be a link: from it down, what is read has to be where it says it is.
  const inside = join(basename(ref.file, '.jsonl'), 'subagents')
  return { dir: join(project, inside), real: join(real, inside) }
}

/** The checked path of a file of the folder with its last sign; undefined when it is not a common file in there. Rejects as the disk does. */
async function openIn(io: Io, place: Place, name: string): Promise<{ path: string; lastSign: string } | undefined> {
  const path = await io.realpath(join(place.dir, name))
  if (!isLocalPath(path) || !samePath(path, join(place.real, name))) return undefined
  const st = await io.stat(path)
  return st.isFile ? { path, lastSign: new Date(st.mtimeMs).toISOString() } : undefined
}

async function readMeta(io: Io, place: Place, entry: AgentEntry, miss: (why: string) => void): Promise<void> {
  try {
    const file = await openIn(io, place, `agent-${entry.id}.meta.json`)
    if (!file) return miss(NO_META)
    const meta = fieldsOf(JSON.parse((await io.readTail(file.path, META_BYTES)).text))
    entry.title = oneLine(meta.description, TITLE_MAX) || NO_TITLE
    const type = oneLine(meta.agentType, TYPE_MAX)
    if (type) entry.type = type
  } catch (e) { if (codeOf(e) !== 'ENOENT') miss(NO_META) }
}

async function readTool(io: Io, place: Place, entry: AgentEntry, miss: (why: string) => void): Promise<void> {
  try {
    const file = await openIn(io, place, `agent-${entry.id}.jsonl`)
    if (!file) return miss(BAD_PLACE)
    entry.lastSign = file.lastSign
    let last: LastTool | undefined
    for (const bytes of TAILS) {
      const piece = await io.readTail(file.path, bytes)
      last = lastToolOf(piece)
      if (last || !piece.truncated) break
    }
    if (!last) return miss(NO_TOOL)
    if (last.tool !== undefined) entry.tool = last.tool
    else miss(BAD_TOOL)
    if (last.at !== undefined) entry.toolAt = last.at
    if (last.running) entry.running = true
  } catch (e) { miss(codeOf(e) === 'ENOENT' ? GONE : UNREADABLE) }
}

/** `where`: the conversation of the pane, or why there is none to read. Never rejects. */
export async function readAgents(io: Io, lanes: Lanes, agents: readonly { id: string; seenAt: string }[], where: TranscriptRef | { why: string }): Promise<AgentRead[]> {
  let why = 'why' in where ? where.why : BAD_PLACE
  let place: Place | undefined
  if (!('why' in where)) {
    try { place = await placeOf(io, where) } catch { why = UNREADABLE }
  }
  return Promise.all(agents.map((a) => lanes.run(async (): Promise<AgentRead> => {
    const good = ID_RE.test(a.id)
    const entry: AgentEntry = { id: good ? a.id : oneLine(a.id, TYPE_MAX), title: NO_TITLE, since: a.seenAt }
    const unread: AgentRead['unread'] = []
    const miss = (text: string): void => { unread.push({ fact: `agent:${entry.id}`, why: text }) }
    if (!good) miss(BAD_ID)
    else if (!place) miss(why)
    else {
      await readMeta(io, place, entry, miss)
      await readTool(io, place, entry, miss)
    }
    return { entry, unread }
  })))
}
