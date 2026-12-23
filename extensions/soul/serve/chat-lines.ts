// The lines of a Soul conversation: the Direto's events (src/agents/direct-log-parse.ts) with one more field, `tool`, for what
// that model has no place for: the state of a tool call, what it answered and the diff of a Write or an Edit. A reader that does
// not know the field still says it all in words: the line of a call that failed says so, with the answer in its `detail`.
// The stored messages (`session/messages`) become lines here; the live events, in transcript.ts, through the same functions.
import { lineHunks } from '../../../app/shared/line-diff.ts'
import { toolUse, userText } from '../../../src/agents/direct-log-claude.ts'
import { DETAIL_MAX, isRecord, oneLine, str, withIds, type DirectEvent, type EventDraft } from '../../../src/agents/direct-log-parse.ts'

export interface DiffRow { op: ' ' | '-' | '+'; text: string }

/** Built from the tool's INPUT, the only place that has it: it knows no line numbers, nor the rest of the file. */
export interface SoulDiff {
  path: string
  /** `write`: the whole file as it became, every row a `+` (what was there before is not known); `edit`: the passage changed. */
  kind: 'write' | 'edit'
  rows: DiffRow[]
  added: number
  removed: number
  /** The edit was made in every place where the passage is. */
  everywhere?: true
  /** Rows past DIFF_ROWS_MAX were left out (`added` and `removed` count them all). */
  cut?: true
}

/** `stopped`: the turn ended before the call answered. `refused`: the person said no. */
export type SoulToolState = 'running' | 'done' | 'failed' | 'refused' | 'stopped'
export interface SoulTool { name: string; state: SoulToolState; result?: string; diff?: SoulDiff }

export interface SoulLine extends DirectEvent { tool?: SoulTool }
/** A line before its place. */
export type LooseLine = Omit<SoulLine, 'pos'>

export const DIFF_ROWS_MAX = 400
const PLAN_FILE = /(?:^|[\\/])\.soul[\\/]plans[\\/]/
const COMPACTED = 'This session is being continued from a previous conversation that ran out of context.'
const UNSAID: Record<Exclude<SoulToolState, 'running' | 'done'>, string> = { failed: 'falhou', refused: 'recusado por você', stopped: 'não terminou' }

const cap = (s: string): string => (s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX - 1)}…` : s)
const rowsOf = (s: string): string[] => {
  const rows = s.replace(/\r\n/g, '\n').split('\n')
  if (rows.at(-1) === '') rows.pop()
  return rows
}

// ---- tools -------------------------------------------------------------------------------------------------------------------

/** The diff of a Write or an Edit; undefined for any other tool. */
export function diffOf(name: string, input: Record<string, unknown>): SoulDiff | undefined {
  const path = str(input.path) ?? str(input.file_path)
  if (path === undefined) return undefined
  const all: DiffRow[] = []
  const content = str(input.content)
  const before = str(input.old_string)
  const after = str(input.new_string)
  if (name === 'Write' && content !== undefined) for (const text of rowsOf(content)) all.push({ op: '+', text })
  else if (name === 'Edit' && before !== undefined && after !== undefined) {
    const a = rowsOf(before)
    const b = rowsOf(after)
    let at = 0
    for (const h of lineHunks(a, b)) {
      for (const text of a.slice(at, h.aFrom)) all.push({ op: ' ', text })
      for (const text of a.slice(h.aFrom, h.aTo)) all.push({ op: '-', text })
      for (const text of b.slice(h.bFrom, h.bTo)) all.push({ op: '+', text })
      at = h.aTo
    }
    for (const text of a.slice(at)) all.push({ op: ' ', text })
  } else return undefined
  return {
    path, kind: name === 'Write' ? 'write' : 'edit', rows: all.slice(0, DIFF_ROWS_MAX),
    added: all.filter((r) => r.op === '+').length, removed: all.filter((r) => r.op === '-').length,
    ...(input.replace_all === true ? { everywhere: true as const } : {}),
    ...(all.length > DIFF_ROWS_MAX ? { cut: true as const } : {}),
  }
}

/** A tool call in one short line: the Direto's words, and those of the tools only the Soul has. */
export function callWords(name: string, input: Record<string, unknown>): EventDraft {
  const path = str(input.path)
  if (name === 'Shell' && typeof input.command === 'string') return toolUse('Bash', input)
  if (name === 'ListDir') return { kind: 'activity', text: `Listou ${oneLine(path ?? 'a pasta', 120)}` }
  if (name === 'Mkdir') return { kind: 'activity', text: `Criou a pasta ${oneLine(path ?? '?', 120)}` }
  if (name === 'Delete') return { kind: 'activity', text: `Apagou ${oneLine(path ?? '?', 120)}` }
  if (name === 'Write' && path !== undefined && PLAN_FILE.test(path)) return { kind: 'activity', text: 'Escreveu o plano', ...(str(input.content) ? { detail: str(input.content)! } : {}) }
  return toolUse(name, input)
}

export function callLine(id: string, name: string, input: Record<string, unknown>, at: string | undefined): LooseLine {
  const [line] = withIds(id, at, [callWords(name, input)])
  const path = str(input.path)
  const diff = path !== undefined && PLAN_FILE.test(path) ? undefined : diffOf(name, input)
  return { ...line!, tool: { name, state: 'running', ...(diff ? { diff } : {}) } }
}

/** What a tool answered, from a `tool_result` block and the structured result that came beside it. */
export interface Answered { text: string; failed: boolean }

export function answeredOf(content: unknown, failed: boolean, rich: unknown): Answered {
  // The person's answers to a question, without the words written around them for the model.
  if (!failed && isRecord(rich) && isRecord(rich.answers)) {
    return { failed, text: Object.entries(rich.answers).map(([q, a]) => `${q}: ${Array.isArray(a) ? a.join(', ') : String(a)}`).join('\n') }
  }
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.flatMap((b) => (isRecord(b) && typeof b.text === 'string' ? [b.text] : [])).join('\n') : ''
  return { failed, text: text.replace(/\r\n/g, '\n').trim() }
}

/** What the engine answers for the person when she refuses without words (soul-cli port/supervisor/fold.ts `REFUSAL_TEXT`): always the same, for a stored conversation to tell. A refusal with her own words is stored as any failure. */
const REFUSAL_TEXT = 'denied by the user'
export const endOf = ({ failed, text }: Answered): 'done' | 'failed' | 'refused' => (!failed ? 'done' : text === REFUSAL_TEXT ? 'refused' : 'failed')

/** The line of a call once it is over. */
export function settled<T extends LooseLine>(line: T, state: Exclude<SoulToolState, 'running'>, text = ''): T {
  const out: T = { ...line, tool: { ...line.tool!, state, ...(text ? { result: cap(text) } : {}) } }
  if (state === 'done' || line.kind === 'ask') return out // an `ask` keeps its words: the card finds its line by them
  out.text = `${line.text} (${UNSAID[state]})`
  const detail = [line.detail, text].filter(Boolean).join('\n\n')
  if (detail) out.detail = cap(detail)
  return out
}

// ---- what was said ----------------------------------------------------------------------------------------------------------

/** The text of a `user` message that is not a tool's answer. `origin`: what the engine says it is, absent when a person wrote it. */
export function saidLines(id: string, at: string | undefined, text: string, origin?: string, files = 0): LooseLine[] {
  if (origin === 'compact_summary' || text.startsWith(COMPACTED)) return withIds(id, at, [{ kind: 'activity', text: 'Conversa compactada' }])
  if (origin !== undefined && origin !== 'interruption' && origin !== 'command_output') return []
  const said = userText(text)
  if (files > 0) {
    const mark = files === 1 ? '[anexo]' : `[${files} anexos]`
    const mine = said.find((e) => e.kind === 'me')
    if (mine) mine.text += ` ${mark}`
    else if (said.length === 0) said.push({ kind: 'me', text: mark, turn: 'start' })
  }
  return withIds(id, at, said)
}

/** What the engine wrote in the agent's place when the turn could not go on. */
export const failureLine = (id: string, at: string | undefined, text: string): LooseLine =>
  withIds(id, at, [{ kind: 'activity', text: `Falhou: ${oneLine(text, 120)}`, detail: text, turn: 'end' }])[0]!

// ---- the stored conversation --------------------------------------------------------------------------------------------------

export interface Stored {
  lines: LooseLine[]
  /** The messages read, by the id their live event carries (`uuid`). */
  ids: string[]
  /** The answers of calls that are in an older page, by call. */
  orphans: Map<string, Answered>
}

/**
 * A page of `session/messages`, oldest first. `newer`: the orphans of the newer pages, taken as their calls are found.
 * `end`: where the page ends: in a turn that still runs (its last calls may answer yet), in the `middle` (an older page), or at
 * the end of a conversation at rest.
 */
export function storedLines(items: readonly unknown[], newer: Map<string, Answered>, end: 'running' | 'middle' | 'over'): Stored {
  const lines: LooseLine[] = []
  const ids: string[] = []
  const orphans = new Map<string, Answered>()
  const open = new Map<string, number>()
  const stopOpen = (): void => { for (const i of open.values()) lines[i] = settled(lines[i]!, 'stopped'); open.clear() }
  /** The store does not say where a turn ended: it did at the speech before what the person says next. */
  const endTurn = (): void => { const last = lines.at(-1); if (last?.kind === 'agent') last.turn = 'end' }
  for (const m of items) {
    if (!isRecord(m) || typeof m.id !== 'string' || !Array.isArray(m.content)) continue
    const { id } = m
    const at = str(m.timestamp) || undefined
    const blocks = m.content.filter(isRecord)
    ids.push(id)
    if (m.role === 'assistant') {
      if (isRecord(m.apiError)) {
        stopOpen()
        lines.push(failureLine(id, at, str(m.apiError.message) ?? textOf(blocks)))
        continue
      }
      blocks.forEach((b, i) => {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) lines.push(...withIds(blocks.length > 1 ? `${id}#${i}` : id, at, [{ kind: 'agent', text: b.text.trim() }]))
        if (b.type !== 'tool_use' || typeof b.id !== 'string') return
        const line = callLine(b.id, str(b.name) ?? '?', isRecord(b.input) ? b.input : {}, at)
        const late = newer.get(b.id)
        newer.delete(b.id)
        if (!late) open.set(b.id, lines.length)
        lines.push(late ? settled(line, endOf(late), late.text) : line)
      })
    } else if (m.role === 'user') {
      for (const b of blocks) {
        if (b.type !== 'tool_result' || typeof b.toolUseId !== 'string') continue
        const answer = answeredOf(b.content, b.isError === true, m.toolUseResult)
        const i = open.get(b.toolUseId)
        open.delete(b.toolUseId)
        if (i === undefined) orphans.set(b.toolUseId, answer)
        else lines[i] = settled(lines[i]!, endOf(answer), answer.text)
      }
      const said = saidLines(id, at, textOf(blocks), str(m.engineOrigin), Array.isArray(m.attachments) ? m.attachments.length : 0)
      if (said.some((l) => l.turn === 'end')) stopOpen()
      else if (said.some((l) => l.turn === 'start')) endTurn()
      lines.push(...said)
    }
  }
  if (end !== 'running') stopOpen()
  if (end === 'over') endTurn()
  return { lines, ids, orphans }
}

const textOf = (blocks: readonly Record<string, unknown>[]): string => blocks.flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('\n\n')
