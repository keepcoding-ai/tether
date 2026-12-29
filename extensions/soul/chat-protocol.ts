// What the two halves of the Soul chat tab say to each other: the requests the app makes of the soul extension in tetherd
// (`ui.daemon.request(name, args)`), the events it hears (`ui.daemon.onEvent(name, …)`) and their shapes. No runtime import, so
// both sides read this one file. The service is serve/chat-service.ts.
//
// A tab is named by `chat`, an id the app chooses and keeps (its pane's id). Requests, all with `chat`:
//   chat.open      ChatOpenArgs          -> SoulChatView    starts the tab, or joins it when it is already there (a window that
//                                           reloaded: the other arguments are ignored). Answers at once, `starting`: the serve
//                                           takes seconds, and how it went comes in `chat.view`. The page is read with `chat.read`.
//   chat.resume    { sessionId?, model?, effort?, mode? }  -> SoulChatView    another conversation in the same tab; with no
//                                           `sessionId`, the same one again (after `failed`)
//   chat.close     {}                    -> { closed }      the tab is gone: its hands stops, and the serve with its last tab
//   chat.read      { cursor?, limit? }   -> SoulPage        no cursor: the newest page, which REPLACES what is shown (another
//                                           `epoch`); with the `cursor` of the last page: the one before
//   chat.conversations { cursor?, limit? } -> ConversationsPage      the agent's stored conversations, newest first
//   chat.send      { text }              -> ChatSent        nothing is ever sent twice by the tether: on a refusal keep the text
//   chat.interrupt {}                    -> { state: 'sent' | 'not-busy' | 'refused', reason?, message? }
//   chat.answer    { id, choice } | { id, answers }  -> ChatResult   `id`: the card's. `choice`: an option's id (a permission,
//                                           a plan, a single question), or 'talk' for any question (nothing is answered: the
//                                           agent asks what to clear up); `answers`: one per question of `card.ask`, or, for a
//                                           plan or a permission, one with the text of what to do instead (a refusal)
//   chat.control   { id, value }         -> ChatResult      'model' | 'effort' | 'mode'
// A `chat` tetherd does not have (it restarted) is `bad-request`: open it again, with the `sessionId` kept.
// Events, each with `chat`:
//   chat.lines     { epoch, events }     new lines, or lines that grew or were answered (the same `pos` replaces). Lines of an
//                                        `epoch` other than the page's are of a conversation no longer shown
//   chat.view      { view }              anything else of the tab changed (whole view)
//   chat.reset     { epoch, degraded }   what is shown no longer holds: read the newest page
import type { ControlOption } from '../for-agents/conductor-api.ts'
import type { SoulCard } from './serve/chat-card.ts'
import type { SoulChatErrorCode } from './serve/errors.ts'

export type { SoulAnswer, SoulAsk, SoulCard, SoulQuestion } from './serve/chat-card.ts'
export type { DiffRow, SoulDiff, SoulLine, SoulTool } from './serve/chat-lines.ts'
export type { SoulPage } from './serve/transcript.ts'

export const CHAT_REQUEST = {
  open: 'chat.open', resume: 'chat.resume', close: 'chat.close', read: 'chat.read', conversations: 'chat.conversations',
  send: 'chat.send', interrupt: 'chat.interrupt', answer: 'chat.answer', control: 'chat.control',
} as const
export const CHAT_EVENT = { lines: 'chat.lines', view: 'chat.view', reset: 'chat.reset' } as const

export interface ChatSettings { model?: string; effort?: string; mode?: string }

export interface ChatOpenArgs extends ChatSettings {
  chat: string
  /** The project's folder: what the hands lends. */
  folder: string
  /** The conversation to reopen (`SoulChatView.sessionId`, or one of `chat.conversations`). */
  sessionId?: string
  /** The soul launch profile whose options apply; absent = the default one, as in a terminal pane. */
  profileId?: string
}

/** `failed`: nothing runs any more; `code` and `reason` say why, and `chat.resume` tries again. */
export type ChatState = 'starting' | 'ready' | 'recovering' | 'failed'

/**
 * Why a tab failed. Besides the client's own (serve/errors.ts; the ones to tell apart: `serve-options`, the agent is already open
 * with another profile or options; `in-use`, the conversation is open in another tab):
 *   no-folder       the folder does not exist
 *   no-agent        no Soul agent in the folder nor above it
 *   remote-profile  the launch profile points at a Soul on another host
 *   lost            it was up, went down and did not come back in three tries
 */
export type ChatFailure = SoulChatErrorCode | 'no-folder' | 'no-agent' | 'remote-profile' | 'lost'

export interface ChatHands {
  /**
   * `away`: no hands process now (starting, recovering, failed). `open`: it opened the conversation; whether the agent got the
   * folder is only known when a turn begins. `lent`: the last turn began with the folder's tools. `missing`: it began without
   * them (the agent cannot touch the folder: `chat.resume` lends it again, when no other tab holds the agent's serve).
   */
  state: 'away' | 'open' | 'lent' | 'missing'
  /** The lent folder's name for the agent, and its path. */
  name: string
  path: string
  writes: boolean
}

/** As the Direto's controls (`PairControl`), with what each option means. `value` absent: not known yet. */
export interface ChatControl { id: 'model' | 'effort' | 'mode'; label: string; kind: 'choice'; options: readonly ChatOption[]; value?: string; display?: string }
export interface ChatOption extends ControlOption { description: string }

export interface SoulChatView {
  chat: string
  state: ChatState
  code?: ChatFailure
  /** In Portuguese, for the person: why it failed or is being reopened. */
  reason?: string
  folder: string
  /** The agent's folder (known once found). */
  agentDir?: string
  /** What to keep to reopen this conversation. Absent while nothing was said: such a one is not stored and cannot be reopened. */
  sessionId?: string
  card: SoulCard
  hands: ChatHands
  controls: ChatControl[]
  /** The turn in course. `tool`: the tool running now, by the engine's name. */
  turn?: { startedAt?: string; tool?: string }
  context?: { percentLeft: number; usedTokens?: number; windowTokens?: number }
  /** The agent's own task list, as it last wrote it since the tab opened. */
  tasks?: { text: string; state: 'pending' | 'in_progress' | 'completed' }[]
  /** The names the server takes as `/name` in a prompt; known after the first turn began. */
  commands?: string[]
}

/** `reason`: a code, `message`: the words for the person. `channel` and `timeout` mean the outcome is NOT known. */
/** `at-pc`, `command-at-pc`: asked from afar, and done at the computer only. */
export interface ChatRefusal { ok: false; reason: SoulChatErrorCode | 'no-request' | 'bad-value' | 'at-pc' | 'command-at-pc'; message: string }
export type ChatSent = { ok: true; accepted: string } | ChatRefusal
/** `warning`: the answer was given, but the mode that came with it could not be set. */
export type ChatResult = { ok: true; warning?: string } | ChatRefusal

export interface Conversation extends ChatSettings { id: string; title: string; at?: string; running: boolean }
export interface ConversationsPage { items: Conversation[]; cursor: string | null; reason?: string }

// ---- the settings, in soul's own names (its catalog, @atrium/agentic-chat-core) ------------------------------------------------

export const MODEL_OPTIONS: readonly ChatOption[] = [
  { value: 'cheap', label: 'Rápido', description: 'Respostas rápidas e baratas, para tarefas simples' },
  { value: 'general', label: 'Geral', description: 'O equilíbrio do dia a dia, serve para quase tudo' },
  { value: 'coding', label: 'Código', description: 'Afinado para programar' },
  { value: 'reasoning', label: 'Raciocínio', description: 'Para problemas difíceis e muito contexto' },
]
/** Models soul knows and offers on no screen: only read. */
export const MODEL_HIDDEN: Readonly<Record<string, string>> = { ultrathink: 'Máximo' }

export const EFFORT_OPTIONS: readonly ChatOption[] = [
  { value: 'low', label: 'Baixo', description: 'Responde direto, com pouca deliberação' },
  { value: 'medium', label: 'Médio', description: 'Pensa o suficiente para a maioria das tarefas' },
  { value: 'high', label: 'Alto', description: 'Delibera bastante antes de responder' },
]

export const MODE_OPTIONS: readonly ChatOption[] = [
  { value: 'dontAsk', label: 'Conversa', description: 'Responde e explica; só age no que você já liberou' },
  { value: 'default', label: 'Supervisão', description: 'Pede sua permissão antes de cada ação' },
  { value: 'acceptEdits', label: 'Edição', description: 'Altera arquivos sem perguntar; pede permissão para o resto' },
  { value: 'plan', label: 'Planejamento', description: 'Investiga e propõe um plano, sem mudar nada' },
  { value: 'bypassPermissions', label: 'Irrestrito', description: 'Faz tudo sem perguntar', tone: 'max' },
]
