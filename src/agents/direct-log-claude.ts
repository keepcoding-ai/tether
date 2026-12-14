// Claude Code's transcript (<config>/projects/<cwd>/<session>.jsonl, also its forks') as Direto events. Only `user`,
// `assistant` and the compaction boundary matter; the rest (api-request*, data-flow*, mode, titles, hooks summaries, meta and
// sidechain lines, the compaction summary) is noise. A tool result is told only when it failed: the use already said it.
import { isRecord, oneLine, str, withIds, type DirectEvent, type LineRef } from './direct-log-parse.ts'

type Ev = Omit<DirectEvent, 'id' | 'at'>

/** Cheap gate before JSON.parse: a quote inside a JSON string is escaped, so these markers are structure, never text. */
const MARKERS = ['"type":"user"', '"type":"assistant"', '"subtype":"compact_boundary"']

export function claudeLine(line: string, ref: LineRef): DirectEvent[] {
  if (!MARKERS.some((m) => line.includes(m))) return []
  let o: unknown
  try { o = JSON.parse(line) } catch { return [] }
  if (!isRecord(o)) return []
  const base = str(o.uuid) ?? `@${ref.offset}`
  const at = str(o.timestamp)
  if (o.type === 'system') return o.subtype === 'compact_boundary' ? withIds(base, at, [{ kind: 'activity', text: 'Conversa compactada' }]) : []
  if (o.isMeta === true || o.isSidechain === true || o.isCompactSummary === true || o.isVisibleInTranscriptOnly === true) return []
  const msg = isRecord(o.message) ? o.message : undefined
  if (!msg) return []
  if (o.type === 'user') return withIds(base, at, userEvents(msg.content))
  if (o.type === 'assistant') return withIds(base, at, assistantEvents(msg.content))
  return []
}

function userEvents(content: unknown): Ev[] {
  if (typeof content === 'string') return userText(content)
  if (!Array.isArray(content)) return []
  const out: Ev[] = []
  const texts: string[] = []
  let images = 0
  for (const b of content) {
    if (!isRecord(b)) continue
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
    else if (b.type === 'image') images++
    else if (b.type === 'tool_result' && b.is_error === true) {
      const t = resultText(b.content)
      out.push({ kind: 'activity', text: `Falhou: ${oneLine(t || 'erro da ferramenta', 120)}`, ...(t ? { detail: t } : {}) })
    }
  }
  if (texts.length || images) {
    const said = userText(texts.join('\n\n'))
    if (images && said.length === 0) said.push({ kind: 'me', text: images === 1 ? '[imagem]' : `[${images} imagens]` })
    else if (images) for (const e of said) if (e.kind === 'me') e.text += images === 1 ? ' [imagem]' : ` [${images} imagens]`
    out.unshift(...said)
  }
  return out
}

const tag = (s: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)
  return m ? m[1]!.trim() : undefined
}

/** What the person typed, or what the CLI/tether put in the user turn (told apart from her words). */
function userText(raw: string): Ev[] {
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
    return [{ kind: 'activity', text: summary ? `Aviso de tarefa: ${oneLine(summary, 100)}` : 'Aviso de tarefa', detail: s }]
  }
  if (s.startsWith('<channel ')) {
    const from = /\sfrom="([^"]*)"/.exec(s)?.[1] ?? /\ssource="([^"]*)"/.exec(s)?.[1] ?? 'canal'
    return [{ kind: 'activity', text: `Mensagem de ${from}`, detail: s }]
  }
  if (s.startsWith('[tether ')) return [{ kind: 'activity', text: oneLine(s, 120), detail: s }]
  if (/^\[Request interrupted by user/.test(s)) return [{ kind: 'activity', text: 'Interrompido pela pessoa' }]
  const clean = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  return clean ? [{ kind: 'me', text: clean }] : []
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

/** One tool use told in one short line. */
export function toolUse(name: string, input: Record<string, unknown>): Ev {
  const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path)
  switch (name) {
    case 'Read': return { kind: 'activity', text: `Leu ${oneLine(path ?? '?', 120)}` }
    case 'Write': return { kind: 'activity', text: `Escreveu ${oneLine(path ?? '?', 120)}` }
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { kind: 'activity', text: `Editou ${oneLine(path ?? '?', 120)}` }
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
      const plan = str(input.plan)
      return { kind: 'ask', text: 'O plano está pronto: aprova?', ...(plan ? { detail: plan } : {}) }
    }
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
  if (mcp) return { kind: 'activity', text: `Usou ${mcp[1]}: ${mcp[2]}` }
  return { kind: 'activity', text: `Usou ${oneLine(name, 80)}` }
}
