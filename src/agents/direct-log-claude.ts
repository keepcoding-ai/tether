// Claude Code's transcript (<config>/projects/<cwd>/<session>.jsonl, also its forks' and the in-process soul's session.jsonl)
// as Direto events. Only `user`, `assistant`, the compaction boundary and the prompts delivered in the middle of a turn (the
// `queued_command` attachment) matter; the rest (api-request*, data-flow*, mode, titles, hooks summaries, sidechain lines, the
// compaction summary, the other attachments) is noise. A tool result is told only when it failed: the use already said it.
//
// What the format says about a turn (read in real transcripts, 12/2026): each content block of a message of the agent is
// its own line, all with the same `message.id` (so a reply written in pieces is joined by it); the text line that closes a
// turn carries `stop_reason: "end_turn"`; a message that reaches an idle agent is a `user` line, one that arrives while it
// works is a `queued_command` attachment. A message from a channel is a `user` line marked `isMeta` with `origin.kind`
// "channel": it is told, the other meta lines (caveats, reminders, skill bodies) are not.
import { isRecord, oneLine, str, withIds, type EventDraft, type LineRef, type ParsedLineEvent } from './direct-log-parse.ts'

type Ev = EventDraft

/** Cheap gate before JSON.parse: a quote inside a JSON string is escaped, so these markers are structure, never text. */
const MARKERS = ['"type":"user"', '"type":"assistant"', '"subtype":"compact_boundary"', '"type":"queued_command"']

/** Who a line that is not the person's came from (`origin.kind` and the name it carries). */
interface Origin { kind: string; name?: string }

function originOf(v: unknown): Origin | undefined {
  if (!isRecord(v)) return undefined
  const kind = str(v.kind)
  if (!kind) return undefined
  const name = str(v.name) ?? str(v.from) ?? str(v.server)
  return name ? { kind, name } : { kind }
}

/** A stop reason that leaves the turn open: the agent goes on after the tool, or the API paused a long turn. */
const OPEN_STOPS = new Set(['tool_use', 'pause_turn'])

export function claudeLine(line: string, ref: LineRef): ParsedLineEvent[] {
  if (!MARKERS.some((m) => line.includes(m))) return []
  let o: unknown
  try { o = JSON.parse(line) } catch { return [] }
  if (!isRecord(o)) return []
  const base = str(o.uuid) ?? `@${ref.offset}`
  const at = str(o.timestamp)
  if (o.type === 'system') return o.subtype === 'compact_boundary' ? withIds(base, at, [{ kind: 'activity', text: 'Conversa compactada' }]) : []
  if (o.isSidechain === true || o.isCompactSummary === true || o.isVisibleInTranscriptOnly === true) return []
  if (o.type === 'attachment') {
    // A prompt that arrived while the agent worked: it joins the turn in course, so it opens none.
    const a = isRecord(o.attachment) && o.attachment.type === 'queued_command' ? o.attachment : undefined
    if (!a) return []
    return withIds(base, at, userEvents(a.prompt, originOf(a.origin)).map(({ turn: _turn, ...e }) => e))
  }
  const origin = originOf(o.origin)
  if (o.isMeta === true && !(o.type === 'user' && (origin?.kind === 'channel' || origin?.kind === 'peer'))) return []
  const msg = isRecord(o.message) ? o.message : undefined
  if (!msg) return []
  if (o.type === 'user') return withIds(base, at, userEvents(msg.content, origin))
  if (o.type === 'assistant') {
    const evs = assistantEvents(msg.content)
    const id = str(msg.id)
    const stop = str(msg.stop_reason)
    let last: Ev | undefined
    for (const e of evs) if (e.kind === 'agent') { if (id) e.join = id; last = e }
    if (last && stop !== undefined && !OPEN_STOPS.has(stop)) last.turn = 'end'
    return withIds(base, at, evs)
  }
  return []
}

/** How the refusal of ExitPlanMode that asks for changes starts (src/report/claude-hook.mjs). */
const PLAN_CHANGES = 'The user wants changes to the plan before approving it: '

const plural = (n: number, one: string, many: string): string => (n === 1 ? `[${one}]` : `[${n} ${many}]`)

function userEvents(content: unknown, origin?: Origin): Ev[] {
  if (typeof content === 'string') return fromOrigin(userText(content), origin)
  if (!Array.isArray(content)) return []
  const out: Ev[] = []
  const texts: string[] = []
  let images = 0
  let files = 0
  for (const b of content) {
    if (!isRecord(b)) continue
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
    else if (b.type === 'image') images++
    else if (b.type === 'document') files++
    else if (b.type === 'tool_result' && b.is_error === true) {
      const t = resultText(b.content)
      // The chat's own request for changes to a plan reaches Claude as a refusal of the tool: it is not a failure.
      if (t.startsWith(PLAN_CHANGES)) {
        const asked = t.slice(PLAN_CHANGES.length).trim()
        out.push({ kind: 'activity', text: `Mudança pedida no plano: ${oneLine(asked, 120)}`, detail: asked })
        continue
      }
      out.push({ kind: 'activity', text: `Falhou: ${oneLine(t || 'erro da ferramenta', 120)}`, ...(t ? { detail: t } : {}) })
    }
  }
  if (texts.length || images || files) {
    const said = userText(texts.join('\n\n'))
    // What she attached is one short mark beside her words: the bytes stay in the transcript.
    const marks = [images ? plural(images, 'imagem', 'imagens') : '', files ? plural(files, 'anexo', 'anexos') : ''].filter(Boolean).join(' ')
    if (marks && said.length === 0) said.push({ kind: 'me', text: marks, turn: 'start' })
    else if (marks) for (const e of said) if (e.kind === 'me') e.text += ` ${marks}`
    out.unshift(...fromOrigin(said, origin))
  }
  return out
}

/** A line that did not come from the person (a channel, another session, a task) is never her words. */
function fromOrigin(evs: Ev[], origin: Origin | undefined): Ev[] {
  if (!origin || origin.kind === 'human') return evs
  return evs.map((e) => (e.kind === 'me' ? { kind: 'activity', text: `Mensagem de ${origin.name ?? 'outra sessão'}: ${oneLine(e.text, 90)}`, detail: e.text, ...(e.turn ? { turn: e.turn } : {}) } : e))
}

const tag = (s: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)
  return m ? m[1]!.trim() : undefined
}

/**
 * What the person typed, or what the CLI/tether put in the user turn (told apart from her words). `turn: 'start'` goes on
 * what puts the agent to work; a slash command and its output do not carry it (most run in the CLI and start no turn).
 */
export function userText(raw: string): Ev[] {
  const s = raw.trim()
  if (!s) return []
  if (s.startsWith('<local-command-caveat>')) return []
  const command = tag(s, 'command-name')
  if (command !== undefined) {
    const args = tag(s, 'command-args')
    return [{ kind: 'me', text: args ? `${command} ${args}` : command }]
  }
  if (s.startsWith('<local-command-stdout>') || s.startsWith('<local-command-stderr>')) {
    const out = (tag(s, 'local-command-stdout') ?? tag(s, 'local-command-stderr') ?? '').replace(/\x1b\[[0-9;]*m/g, '').trim()
    return out ? [{ kind: 'activity', text: `Saída do comando: ${oneLine(out, 100)}`, detail: out }] : []
  }
  if (s.startsWith('<task-notification>')) {
    const summary = tag(s, 'summary') ?? tag(s, 'status') ?? ''
    return [{ kind: 'activity', text: summary ? `Aviso de tarefa: ${oneLine(summary, 100)}` : 'Aviso de tarefa', detail: s, turn: 'start' }]
  }
  if (s.startsWith('<channel ')) {
    const from = /\sfrom="([^"]*)"/.exec(s)?.[1] ?? /\ssource="([^"]*)"/.exec(s)?.[1] ?? 'canal'
    const body = oneLine(s.replace(/^<channel [^>]*>/, '').replace(/<\/channel>\s*$/, ''), 90)
    return [{ kind: 'activity', text: body ? `Mensagem de ${from}: ${body}` : `Mensagem de ${from}`, detail: s, turn: 'start' }]
  }
  if (s.startsWith('[tether ')) return [{ kind: 'activity', text: oneLine(s, 120), detail: s, turn: 'start' }]
  if (/^\[Request interrupted by user/.test(s)) return [{ kind: 'activity', text: 'Interrompido pela pessoa', turn: 'end' }]
  const clean = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  return clean ? [{ kind: 'me', text: clean, turn: 'start' }] : []
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content.map((b) => (isRecord(b) && typeof b.text === 'string' ? b.text : '')).join('\n').trim()
}

function assistantEvents(content: unknown): Ev[] {
  if (typeof content === 'string') return content.trim() ? [{ kind: 'agent', text: content.trim() }] : []
  if (!Array.isArray(content)) return []
  const out: Ev[] = []
  for (const b of content) {
    if (!isRecord(b)) continue
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      const last = out[out.length - 1]
      if (last?.kind === 'agent') last.text += `\n\n${b.text.trim()}`
      else out.push({ kind: 'agent', text: b.text.trim() })
    } else if (b.type === 'tool_use') out.push(toolUse(str(b.name) ?? '?', isRecord(b.input) ? b.input : {}))
  }
  return out
}

const first = (s: string | undefined): string => (s ?? '').split(/\r?\n/).find((l) => l.trim())?.trim() ?? ''

/** A file of Claude's plan mode, whichever the slash. */
const PLAN_FILE = /(?:^|[\\/])\.claude[\\/]plans[\\/]/

/** One tool use told in one short line. */
export function toolUse(name: string, input: Record<string, unknown>): Ev {
  const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path)
  switch (name) {
    case 'Read': return { kind: 'activity', text: `Leu ${oneLine(path ?? '?', 120)}` }
    case 'Write': {
      // The plan's file: what matters is the plan, not where it is kept.
      if (path && PLAN_FILE.test(path)) { const content = str(input.content); return { kind: 'activity', text: 'Escreveu o plano', ...(content ? { detail: content } : {}) } }
      return { kind: 'activity', text: `Escreveu ${oneLine(path ?? '?', 120)}` }
    }
    case 'Edit': case 'MultiEdit':
      return { kind: 'activity', text: path && PLAN_FILE.test(path) ? 'Editou o plano' : `Editou ${oneLine(path ?? '?', 120)}` }
    case 'NotebookEdit': return { kind: 'activity', text: `Editou ${oneLine(path ?? '?', 120)}` }
    case 'Bash': case 'PowerShell': {
      const cmd = str(input.command) ?? ''
      const desc = str(input.description)
      return { kind: 'activity', text: `Rodou: ${oneLine(first(cmd), 110)}`, ...(cmd || desc ? { detail: desc ? `${desc}\n${cmd}` : cmd } : {}) }
    }
    case 'Grep': return { kind: 'activity', text: `Buscou "${oneLine(str(input.pattern) ?? '', 80)}"${path ? ` em ${oneLine(path, 60)}` : ''}` }
    case 'Glob': return { kind: 'activity', text: `Procurou arquivos ${oneLine(str(input.pattern) ?? '', 100)}` }
    case 'Agent': case 'Task': return { kind: 'activity', text: `Chamou um agente: ${oneLine(str(input.description) ?? str(input.subagent_type) ?? '', 100)}` }
    case 'WebFetch': return { kind: 'activity', text: `Abriu ${oneLine(str(input.url) ?? '?', 120)}` }
    case 'WebSearch': return { kind: 'activity', text: `Pesquisou: ${oneLine(str(input.query) ?? '', 110)}` }
    case 'Skill': return { kind: 'activity', text: `Usou a skill ${oneLine(str(input.skill) ?? '?', 100)}` }
    case 'TodoWrite': return { kind: 'activity', text: 'Atualizou a lista de tarefas' }
    case 'AskUserQuestion': {
      const qs = Array.isArray(input.questions) ? input.questions.filter(isRecord) : []
      const text = qs.map((q) => str(q.question) ?? '').filter(Boolean).join('\n') || 'Pergunta para a pessoa'
      const detail = qs.flatMap((q) => (Array.isArray(q.options) ? q.options.filter(isRecord).map((op) => `- ${str(op.label) ?? ''}`) : [])).join('\n')
      return { kind: 'ask', text, ...(detail ? { detail } : {}) }
    }
    case 'ExitPlanMode': {
      // With `planFilePath` the input's plan may be the version before the one asked about (Claude writes the file and asks in
      // the same message); only an older Claude, with no such file, says the plan here.
      const plan = input.planFilePath === undefined ? str(input.plan) : undefined
      return { kind: 'ask', text: 'O plano está pronto: aprova?', ...(plan ? { detail: plan } : {}) }
    }
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
  if (mcp) return { kind: 'activity', text: `Usou ${mcp[1]}: ${mcp[2]}` }
  return { kind: 'activity', text: `Usou ${oneLine(name, 80)}` }
}
