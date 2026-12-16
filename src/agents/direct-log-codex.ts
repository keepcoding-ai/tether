// Codex's rollout (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl) as Direto events. The `response_item` lines are the
// conversation (messages and tool calls); `event_msg` repeats them (item_completed, user_message, agent_message) and is
// read only for approval requests and the turn aborted. Harness injections (environment context, AGENTS.md, developer
// messages) are not the person's words and are skipped. Tool outputs carry no error flag, so they are not told.
//
// The turn: what the person sent opens it; the agent's message of `phase: "final_answer"` closes it (the ones before it in
// the turn are `commentary`), and so does `turn_aborted`. A rollout older than `phase` marks no end. A message is always one
// whole line, so nothing is joined. An image she sent is `input_image` between two wrapper texts (`<image ...>`, `</image>`).
import { isRecord, oneLine, str, withIds, type EventDraft, type LineRef, type ParsedLineEvent } from './direct-log-parse.ts'

type Ev = EventDraft

const MARKERS = ['"type":"response_item"', '"type":"compacted"', '_approval_request"', '"type":"turn_aborted"']

export function codexLine(line: string, ref: LineRef): ParsedLineEvent[] {
  if (!MARKERS.some((m) => line.includes(m))) return []
  let o: unknown
  try { o = JSON.parse(line) } catch { return [] }
  if (!isRecord(o)) return []
  const at = str(o.timestamp)
  const p = isRecord(o.payload) ? o.payload : {}
  const base = str(p.id) ?? str(p.call_id) ?? `@${ref.offset}`
  if (o.type === 'compacted') return withIds(`@${ref.offset}`, at, [{ kind: 'activity', text: 'Conversa compactada' }])
  if (o.type === 'event_msg') return withIds(`@${ref.offset}`, at, eventMsg(p))
  if (o.type === 'response_item') return withIds(base, at, responseItem(p))
  return []
}

function eventMsg(p: Record<string, unknown>): Ev[] {
  const type = str(p.type) ?? ''
  if (type === 'turn_aborted') return [{ kind: 'activity', text: 'Interrompido', turn: 'end' }]
  if (type.endsWith('_approval_request')) {
    const cmd = commandText(p.command)
    const reason = str(p.reason)
    const what = cmd ? `rodar ${oneLine(cmd, 100)}` : type === 'apply_patch_approval_request' ? 'editar arquivos' : 'seguir'
    return [{ kind: 'ask', text: `Pede permissão para ${what}`, ...(reason || cmd ? { detail: [reason, cmd].filter(Boolean).join('\n') } : {}) }]
  }
  return []
}

const IMAGE_WRAPPER = /^\s*(<image\b[^>]*>|<\/image>)\s*$/

/** The text of a message and how many images came with it (their wrapper texts are not her words). */
function parts(content: unknown): { text: string; images: number } {
  if (!Array.isArray(content)) return { text: '', images: 0 }
  const texts: string[] = []
  let images = 0
  for (const c of content) {
    if (!isRecord(c)) continue
    if (c.type === 'input_image') images++
    else if (typeof c.text === 'string' && !IMAGE_WRAPPER.test(c.text)) texts.push(c.text)
  }
  return { text: texts.join('\n').trim(), images }
}

const HARNESS_TEXT = /^(<environment_context>|<user_instructions>|<permissions|<turn_aborted>|# AGENTS\.md|<INSTRUCTIONS>)/

function isHarness(p: Record<string, unknown>, text: string): boolean {
  if (HARNESS_TEXT.test(text)) return true
  const meta = p.internal_chat_message_metadata_passthrough
  if (!isRecord(meta)) return false
  const kinds = Array.isArray(meta.content_item_kinds) ? meta.content_item_kinds : []
  if (kinds.some((k) => typeof k === 'string' && k.startsWith('environments.'))) return true
  const items = Array.isArray(meta.content_item_metadata) ? meta.content_item_metadata : []
  return items.some((m) => isRecord(m) && isRecord(m.provenance) && m.provenance.type === 'harness')
}

function responseItem(p: Record<string, unknown>): Ev[] {
  switch (p.type) {
    case 'message': {
      const { text, images } = parts(p.content)
      if (p.role === 'assistant') return text ? [{ kind: 'agent', text, ...(p.phase === 'final_answer' ? { turn: 'end' as const } : {}) }] : []
      if (p.role !== 'user' || (!text && !images) || isHarness(p, text)) return []
      if (text.startsWith('[tether ')) return [{ kind: 'activity', text: oneLine(text, 120), detail: text, turn: 'start' }]
      const mark = images === 0 ? '' : images === 1 ? '[imagem]' : `[${images} imagens]`
      return [{ kind: 'me', text: [text, mark].filter(Boolean).join(' '), turn: 'start' }]
    }
    case 'custom_tool_call': return [customCall(str(p.name) ?? '?', str(p.input) ?? '')]
    case 'function_call': {
      let args: unknown = {}
      try { args = JSON.parse(str(p.arguments) ?? '{}') } catch { /* not JSON: told by name */ }
      return functionCall(str(p.name) ?? '?', isRecord(args) ? args : {})
    }
    case 'local_shell_call': {
      const action = isRecord(p.action) ? p.action : {}
      const cmd = commandText(action.command)
      return [{ kind: 'activity', text: `Rodou: ${oneLine(cmd || '?', 110)}`, ...(cmd ? { detail: cmd } : {}) }]
    }
    case 'web_search_call': {
      const action = isRecord(p.action) ? p.action : {}
      const q = str(action.query)
      return [{ kind: 'activity', text: q ? `Pesquisou: ${oneLine(q, 110)}` : 'Pesquisou na web' }]
    }
  }
  return []
}

function commandText(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    const parts = c.filter((x): x is string => typeof x === 'string')
    // ["powershell", "-Command", "<script>"] / ["bash", "-lc", "<script>"]: the script is what was run.
    const flag = parts.findIndex((x) => /^-(c|lc|Command)$/i.test(x))
    return flag >= 0 && parts[flag + 1] !== undefined ? parts.slice(flag + 1).join(' ') : parts.join(' ')
  }
  return ''
}

/** Codex's `exec` tool takes JavaScript that calls tools; the shell command inside it is what tells the act. */
function customCall(name: string, input: string): Ev {
  if (name === 'apply_patch') return patch(input)
  const cmd = /\bcmd\s*:\s*(['"`])((?:\\.|(?!\1).)*)\1/s.exec(input)?.[2]
  if (cmd) return { kind: 'activity', text: `Rodou: ${oneLine(cmd.replace(/\\(.)/g, '$1'), 110)}`, detail: input }
  if (name === 'exec') return { kind: 'activity', text: 'Rodou um script', ...(input ? { detail: input } : {}) }
  return { kind: 'activity', text: `Usou ${oneLine(name, 80)}` }
}

function patch(input: string): Ev {
  const files = [...input.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((m) => m[1]!.trim())
  return { kind: 'activity', text: files.length ? `Editou ${oneLine(files.join(', '), 120)}` : 'Editou arquivos', ...(input ? { detail: input } : {}) }
}

function functionCall(name: string, args: Record<string, unknown>): Ev[] {
  if (name === 'shell' || name === 'shell_command' || name === 'exec_command' || name === 'container.exec') {
    const cmd = commandText(args.command) || commandText(args.cmd)
    return [{ kind: 'activity', text: `Rodou: ${oneLine(cmd || '?', 110)}`, ...(cmd ? { detail: cmd } : {}) }]
  }
  if (name === 'apply_patch') return [patch(str(args.input) ?? str(args.patch) ?? '')]
  if (name === 'update_plan') return [{ kind: 'activity', text: 'Atualizou o plano' }]
  if (name === 'request_user_input') {
    const qs = Array.isArray(args.questions) ? args.questions.filter(isRecord) : []
    const text = qs.map((q) => str(q.question) ?? '').filter(Boolean).join('\n') || str(args.question) || 'Pergunta para a pessoa'
    return [{ kind: 'ask', text }]
  }
  if (name === 'wait' || name === 'write_stdin') return [] // polling a running command: no new act
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
  if (mcp) return [{ kind: 'activity', text: `Usou ${mcp[1]}: ${mcp[2]}` }]
  return [{ kind: 'activity', text: `Usou ${oneLine(name, 80)}` }]
}
