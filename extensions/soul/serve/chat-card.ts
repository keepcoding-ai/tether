// What a Soul conversation asks the person now, from the `status` of the session, and what an answer to it means for the server.
// The card has the form the Direto gives the chat for Claude (branch agent/controls-hooks: DirectCard with `id`, and `card.ask`
// with the questions, or with `changes` for a plan), so one drawing serves both. The options go by name or by number, as there.
import { isRecord, oneLine, str } from '../../../src/agents/direct-log-parse.ts'
import type { PermissionDecision } from './chat.ts'

export interface SoulQuestion { question: string; header: string; options: { label: string; description?: string }[]; multiSelect: boolean }
/** `changes`: a plan and no questions; the option that asks for changes, answered with one text. */
export interface SoulAsk { id: string; questions: SoulQuestion[]; changes?: string }
export interface SoulAnswer { choices: number[]; text?: string }

export type SoulCard =
  | { state: 'idle' | 'busy' }
  /** `id`: the call that waits, for the answer to name. */
  | { state: 'permission' | 'question'; id: string; card: { title: string; text: string; options: { id: string; label: string }[]; ask?: SoulAsk } }

/** `mode`: the permission mode to set once the decision was taken (the server changes none by itself). */
export interface SoulChoice { decision: PermissionDecision; mode?: string }

/** The words of the plan's line (direct-log-claude.ts): the chat finds the line its card repeats by them. */
export const PLAN_TITLE = 'O plano está pronto: aprova?'
const PLAN_TOOL = 'ExitPlanMode'

/** The card of a `status` (of `status_changed`, or of the snapshot an attach brings). */
export function soulCardOf(status: unknown): SoulCard {
  if (!isRecord(status)) return { state: 'idle' }
  const p = status.pendingPermission
  if (isRecord(p) && typeof p.callId === 'string') return permissionCard(p.callId, str(p.toolName) ?? '?', isRecord(p.input) ? p.input : {}, p.suggestions)
  const q = status.pendingQuestion
  if (isRecord(q) && typeof q.callId === 'string') return questionCard(q.callId, Array.isArray(q.questions) ? q.questions : [])
  return { state: status.runState === undefined || status.runState === 'idle' ? 'idle' : 'busy' }
}

function permissionCard(id: string, tool: string, input: Record<string, unknown>, suggestions: unknown): SoulCard {
  if (tool === PLAN_TOOL) {
    const options = [{ id: 'session', label: 'Sim, e aceitar as edições' }, { id: 'yes', label: 'Sim, e aprovar cada edição' }, { id: 'no', label: 'Dizer o que mudar' }]
    return { state: 'permission', id, card: { title: PLAN_TITLE, text: str(input.plan) ?? '', options, ask: { id, questions: [], changes: 'no' } } }
  }
  const edits = Array.isArray(suggestions) && suggestions.some((s) => isRecord(s) && s.type === 'setMode' && s.mode === 'acceptEdits')
  const options = [{ id: 'yes', label: 'Sim' }, ...(edits ? [{ id: 'session', label: 'Sim, e aceitar as edições desta conversa' }] : []), { id: 'no', label: 'Não' }]
  return { state: 'permission', id, card: { ...permissionWords(tool, input), options } }
}

function permissionWords(tool: string, input: Record<string, unknown>): { title: string; text: string } {
  const path = str(input.path) ?? str(input.file_path)
  const command = str(input.command)
  if (command !== undefined) return { title: 'Rodar este comando?', text: [str(input.description), command].filter(Boolean).join('\n') }
  if (path !== undefined) {
    const verb = ({ Write: 'Escrever', Edit: 'Editar', NotebookEdit: 'Editar', Delete: 'Apagar', Mkdir: 'Criar a pasta', Read: 'Ler' } as Record<string, string>)[tool]
    if (verb) return { title: `${verb} ${oneLine(path, 120)}?`, text: '' }
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  const rest = Object.keys(input).length > 0 ? JSON.stringify(input, null, 2) : ''
  return { title: mcp ? `Usar ${mcp[1]}: ${mcp[2]}?` : `Usar ${oneLine(tool, 80)}?`, text: rest.length > 2000 ? `${rest.slice(0, 1999)}…` : rest }
}

function questionCard(id: string, raw: readonly unknown[]): SoulCard {
  const questions = raw.filter(isRecord).map((q): SoulQuestion => ({
    question: str(q.question) ?? '', header: str(q.header) ?? '', multiSelect: q.multiSelect === true,
    options: (Array.isArray(q.options) ? q.options.filter(isRecord) : []).map((o) => ({ label: str(o.label) ?? '', ...(str(o.description) ? { description: str(o.description)! } : {}) })),
  }))
  // One question of one choice also fits the plain list of options; the others only `ask`.
  const only = questions.length === 1 && !questions[0]!.multiSelect ? questions[0]! : undefined
  return {
    state: 'question', id,
    card: {
      title: only?.question ?? 'O agente tem perguntas para você', text: only ? '' : questions.map((q) => q.question).join('\n'),
      options: only ? only.options.map((o, i) => ({ id: String(i + 1), label: o.label })) : [], ask: { id, questions },
    },
  }
}

/** The choice every question takes besides its options: the person would rather talk about it before answering. */
export const TALK = 'talk'
/** What the agent reads then (soul-cli's own terminal sends it these words, "Chat about this"). */
const talkWords = (questions: readonly SoulQuestion[]): string => [
  'The user wants to clarify these questions. They may have additional information, context or questions for you: take their response into account and reformulate the questions if appropriate. Start by asking what they would like to clarify.',
  '', 'Questions asked:', ...questions.map((q) => `- ${q.question}`),
].join('\n')

/** What an option of a permission (or of a plan) means, or `TALK` of a question; undefined for an option the card does not have. */
export function soulChoice(card: SoulCard, option: string): SoulChoice | undefined {
  if (card.state === 'question' && option === TALK) return { decision: { behavior: 'deny', message: talkWords(card.card.ask?.questions ?? []) } }
  if (card.state !== 'permission' || !('card' in card) || !card.card.options.some((o) => o.id === option)) return undefined
  if (option === 'no') return { decision: { behavior: 'deny' } }
  if (option === 'session') return { decision: { behavior: 'allow' }, mode: 'acceptEdits' }
  return { decision: { behavior: 'allow' }, ...(card.card.ask?.changes !== undefined ? { mode: 'default' } : {}) }
}

/**
 * The answers to `card.ask`: what `answerQuestion` takes (each question's words to the labels and text joined by ', '), or, for
 * a plan and for any other permission, the refusal that carries what to do instead. Undefined when they do not fit the card.
 */
export function soulReply(card: SoulCard, answers: readonly SoulAnswer[]): { answers: Record<string, string> } | SoulChoice | undefined {
  const ask = 'card' in card ? card.card.ask : undefined
  if (card.state === 'permission') {
    const message = answers[0]?.text?.trim()
    return answers.length === 1 && answers[0]!.choices.length === 0 && message ? { decision: { behavior: 'deny', message } } : undefined
  }
  if (!ask) return undefined
  if (answers.length !== ask.questions.length) return undefined
  const out: [string, string][] = []
  for (const [i, q] of ask.questions.entries()) {
    const { choices, text } = answers[i]!
    const own = text?.trim()
    const parts = [...new Set(choices)].map((n) => q.options[n]?.label)
    if (own) parts.push(own)
    if (parts.length === 0 || parts.includes(undefined) || (!q.multiSelect && parts.length > 1)) return undefined
    out.push([q.question, parts.join(', ')])
  }
  return { answers: Object.fromEntries(out) }
}
