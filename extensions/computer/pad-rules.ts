// The pad "Computador" (pad.ts draws it): what it says of the control (with the agents, paused, the person is using it), the
// header's actions, the shortcut's line, and each agent's recent actions from its log (journal.ts). Pure; times are epoch ms
// and the daemon's are corrected by the snapshot's `now` (frame-rules.ts).
import type { ComputerState } from './control.ts'
import { frameView } from './frame-rules.ts'
import type { JournalEntry } from './journal.ts'

/** Entries asked per page of an agent's log. */
export const PAD_PAGE = 20

export const PAD_PAUSE = 'Pausar'
export const PAD_RESUME = 'Retomar'
export const PAD_PAUSE_TIP = 'Pausar os agentes no computador: nenhum usa o mouse nem o teclado'
export const PAD_RESUME_TIP = 'Devolver o computador aos agentes'

/** The header's one row: "Pausar" ↔ "Retomar" as one slot in one place; "Pausar" disabled in place with nothing to pause. */
export interface PadMenuRow { id: 'computer.pause' | 'computer.resume'; slot: 'computer.pause-resume'; icon: string; label: string; tip: string; pin: 'primary' | 'highlight'; disabled?: boolean }
export function padMenuRows(s: Pick<PadStatus, 'canPause' | 'canResume'>): PadMenuRow[] {
  if (s.canResume) return [{ id: 'computer.resume', slot: 'computer.pause-resume', icon: 'play', label: PAD_RESUME, tip: PAD_RESUME_TIP, pin: 'highlight' }]
  return [{ id: 'computer.pause', slot: 'computer.pause-resume', icon: 'pause', label: PAD_PAUSE, tip: PAD_PAUSE_TIP, pin: 'primary', ...(s.canPause ? {} : { disabled: true }) }]
}
export const PAD_MORE = 'Mostrar mais antigas'
export const PAD_EMPTY = 'Nenhum agente usou o computador ainda. Quando um agente com a opção "Uso do computador" agir, as ações dele aparecem aqui.'
export const PAD_LOADING = 'Carregando…'
export const PAD_EXPORT = 'Exportar sessão'
export const PAD_EXPORTING = 'Exportando…'

/** The line under an agent after "Exportar sessão": where the page went (`opened`: the system opened it). */
export const exportedText = (path: string, opened: boolean): string => (opened ? `Sessão exportada e aberta: ${path}` : `Sessão exportada em ${path}`)
export const exportFailedText = (message: string): string => `Não foi possível exportar a sessão: ${message}`

export type PadMode = 'agent' | 'paused' | 'person' | 'offline'

export interface PadStatus {
  mode: PadMode
  label: string
  detail: string
  /** Which of the header's actions applies now. */
  canPause: boolean
  canResume: boolean
  /** When the "using now" line lapses (app clock), for the pad's one timer; null: never by itself. */
  refreshAt: number | null
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 'HH:MM:SS' on the same day as `now`, else 'DD/MM HH:MM'. Local time. */
export function whenText(at: number, now: number): string {
  const d = new Date(at)
  const n = new Date(now)
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  return sameDay ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** The top of the pad for a snapshot received at `receivedAt`, seen at `now`. */
export function padStatus(state: ComputerState | null, receivedAt: number, now: number): PadStatus {
  if (!state) return { mode: 'offline', label: 'Sem conexão com o tether', detail: 'O estado do computer use volta quando o app reconectar.', canPause: false, canResume: false, refreshAt: null }
  if (state.control === 'paused') {
    const at = state.pausedAt !== null ? whenText(state.pausedAt + (receivedAt - state.now), now) : null
    const byAgent = state.pausedBy?.kind === 'agent' ? state.pausedBy.name : null
    const since = at !== null ? (byAgent ? ` Pausado por ${byAgent} às ${at}.` : ` Pausado às ${at}.`) : (byAgent ? ` Pausado por ${byAgent}.` : '')
    return { mode: 'paused', label: 'Pausado', detail: `Nenhum agente usa o mouse nem o teclado até ${byAgent ? 'alguém' : 'você'} retomar.${since}`, canPause: false, canResume: true, refreshAt: null }
  }
  const v = frameView(state, receivedAt, now)
  if (state.person.active) return { mode: 'person', label: 'Você está usando', detail: 'Os agentes esperam você parar de mexer no mouse e no teclado.', canPause: true, canResume: false, refreshAt: v.show ? v.hideAt : null }
  if (v.show) return { mode: 'agent', label: 'Com os agentes', detail: `${v.name} está usando o computador agora.`, canPause: true, canResume: false, refreshAt: v.hideAt }
  return { mode: 'agent', label: 'Com os agentes', detail: 'Os agentes usam o mouse e o teclado quando precisam.', canPause: true, canResume: false, refreshAt: null }
}

/** The shortcut's line (label from frame-rules.ts `shortcutLabel`; null: the system refused it; undefined: not known yet). */
export function shortcutHint(label: string | null | undefined): string {
  if (label === undefined) return ''
  return label ? `${label} pausa todos os agentes, de qualquer lugar.` : 'O atalho global não foi registrado (outro programa usa a combinação): pause por aqui ou pela moldura.'
}

const TOOL_LABELS: Record<string, string> = {
  ComputerScreenshot: 'Captura da tela', ComputerZoom: 'Zoom na tela', ComputerDisplays: 'Telas', ComputerCursor: 'Posição do cursor',
  ComputerClick: 'Clique', ComputerMove: 'Mover o mouse', ComputerDrag: 'Arrastar', ComputerMouseDown: 'Apertar o botão',
  ComputerMouseUp: 'Soltar o botão', ComputerScroll: 'Rolar', ComputerType: 'Digitar', ComputerKey: 'Tecla', ComputerWait: 'Esperar',
  ComputerElements: 'Elementos da janela', ComputerAct: 'Agir num elemento', ComputerWindows: 'Janelas', ComputerFocus: 'Trazer janela',
  ComputerOpen: 'Abrir', ComputerClipboard: 'Área de transferência', ComputerBatch: 'Lote de ações',
}

export const toolLabel = (tool: string): string => TOOL_LABELS[tool] ?? tool.replace(/^Computer/, '')

const ARGS_MAX = 120

/** The arguments in one short line: `x 120 · y 40 · text "olá"`. */
export function argsText(args: Record<string, unknown>): string {
  const parts: string[] = []
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined || v === null) continue
    const shown = typeof v === 'string' ? JSON.stringify(v) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) ? `[${v.length}]` : '{…}'
    parts.push(`${k} ${shown}`)
  }
  const s = parts.join(' · ')
  return s.length > ARGS_MAX ? `${s.slice(0, ARGS_MAX)}…` : s
}

const REFUSED: Record<string, string> = {
  paused: 'Recusada: estava pausado',
  person: 'Recusada: você estava usando',
  turn: 'Recusada: outro agente estava usando',
}

export interface EntryView {
  when: string
  tool: string
  args: string
  /** 'ok', 'failed' or 'refused'. */
  outcome: 'ok' | 'failed' | 'refused'
  /** The refusal, or 'Falhou: …', or the result. */
  text: string
  ms: string
  shots: string[]
}

export function entryView(e: JournalEntry, now: number): EntryView {
  const outcome = e.refused ? 'refused' : e.ok ? 'ok' : 'failed'
  const text = e.refused ? (REFUSED[e.refused] ?? 'Recusada') : e.ok ? e.result : `Falhou: ${e.result}`
  return {
    when: whenText(e.at, now), tool: toolLabel(e.tool), args: argsText(e.args ?? {}), outcome, text,
    ms: e.ms >= 1000 ? `${(e.ms / 1000).toFixed(1).replace('.', ',')} s` : `${Math.max(0, Math.round(e.ms))} ms`,
    shots: Array.isArray(e.shots) ? e.shots.filter(s => typeof s === 'string') : [],
  }
}

/** One agent of the pad: its log as far as it was read. */
export interface AgentLog {
  slotId: string
  name: string
  entries: JournalEntry[]
  total: number
  next?: number
  /** Epoch ms of its newest entry (the order of the agents). */
  lastAt: number
}

/** The agents with a log, most recently active first. */
export function agentOrder(logs: Iterable<AgentLog>): AgentLog[] {
  return [...logs].filter(l => l.total > 0).sort((a, b) => b.lastAt - a.lastAt || a.name.localeCompare(b.name))
}

/** An agent's count line: '12 ações' / '1 ação'. */
export const countText = (total: number): string => (total === 1 ? '1 ação' : `${total} ações`)

/** The pad icon's badge: attention while paused (the agents wait for the person). */
export function padBadge(status: PadStatus): { attention: true; tooltip: string } | undefined {
  return status.mode === 'paused' ? { attention: true, tooltip: 'Uso do computador pausado' } : undefined
}
