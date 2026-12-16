// The pad "Computador" (pad.ts draws it): what it says of the control (with the agents, paused, the person is using it), the
// header's actions, the shortcut's line, and how one action of the log (journal.ts) reads in the replay and the export. The
// sessions on the mold have their own rules (session-rules.ts). Pure; times are epoch ms and the daemon's are corrected by
// the snapshot's `now` (frame-rules.ts).
import { railBadge, type RailBadge } from '../../app/shared/rail-badge.ts'
import type { ComputerState } from './control.ts'
import { frameView } from './frame-rules.ts'
import type { JournalEntry } from './journal.ts'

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
export const PAD_EMPTY = 'Nenhum agente usou o computador ainda. Quando um agente com a opção "Uso do computador" agir, as sessões dele aparecem aqui.'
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
  deciding: 'Recusada: você estava decidindo se instala uma extensão',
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

/**
 * The pad icon's badge: the requests (agents stopped by an error, and the pause: the agents wait for the person) in the
 * attention tone, else the sessions running now, neutral. Closed and deleted sessions never count.
 */
export function padBadge(status: PadStatus, requests = 0, running = 0): RailBadge | undefined {
  const paused = status.mode === 'paused' ? 1 : 0
  const b = railBadge(requests + paused, running, {
    asking: n => (paused && n === 1 ? 'Uso do computador pausado' : `${n} ${n === 1 ? 'pedido' : 'pedidos'} do uso do computador`),
    active: n => `${n} ${n === 1 ? 'sessão' : 'sessões'} em uso agora`,
  })
  return b
}

// ── "Agora": the bar's context, and the card only while an agent holds the mouse (modelo das pranchetas, item 8) ──────────

/** The bar's context after the pad's name: '· knot-m7 usando', '· ninguém usando', '· pausado', '· você usando'. */
export function barContext(state: ComputerState | null, receivedAt: number, now: number): string {
  if (!state) return 'sem conexão'
  if (state.control === 'paused') return 'pausado'
  if (state.person.active) return 'você usando'
  const v = frameView(state, receivedAt, now)
  return v.show ? `${v.name} usando` : 'ninguém usando'
}

/** The live card: who holds the mouse, since when, doing what; undefined while no agent does. */
export interface LiveCard { slotId: string; title: string; detail: string }

/** 'há 2 min', 'agora há pouco'. */
export function sinceText(since: number, now: number): string {
  const min = Math.floor(Math.max(0, now - since) / 60_000)
  if (min < 1) return 'há menos de 1 min'
  if (min < 60) return `há ${min} min`
  return `há ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`
}

/** What the agent is doing, in the gerund ('clicando', 'digitando'); '' when unknown. */
const DOING: Record<string, string> = {
  ComputerScreenshot: 'olhando a tela', ComputerZoom: 'olhando a tela de perto', ComputerClick: 'clicando', ComputerMove: 'movendo o mouse',
  ComputerDrag: 'arrastando', ComputerMouseDown: 'segurando o botão', ComputerMouseUp: 'soltando o botão', ComputerScroll: 'rolando',
  ComputerType: 'digitando', ComputerKey: 'apertando teclas', ComputerWait: 'esperando', ComputerElements: 'lendo a janela',
  ComputerAct: 'agindo num elemento', ComputerWindows: 'procurando janelas', ComputerFocus: 'trazendo uma janela', ComputerOpen: 'abrindo um programa',
  ComputerClipboard: 'usando a área de transferência', ComputerBatch: 'fazendo várias ações',
}
export const doingText = (tool: string | undefined): string => (tool ? DOING[tool] ?? '' : '')

/**
 * The card while an agent holds the turn: '<name> está usando o mouse e o teclado', and 'há 2 min · clicando · Ctrl+Alt+Esc
 * para tudo'. `since`: when it started (its open session, else its turn); `tool`: its last action; `shortcut`: the global
 * shortcut's label, if registered.
 */
export function liveCard(state: ComputerState | null, receivedAt: number, now: number, o: { since?: number; tool?: string; shortcut?: string | null }): LiveCard | undefined {
  if (!state || state.control !== 'agent' || state.person.active) return undefined
  const v = frameView(state, receivedAt, now)
  if (!v.show) return undefined
  const since = o.since ?? (state.turn ? state.turn.since + (receivedAt - state.now) : now)
  const parts = [sinceText(since, now), doingText(o.tool), o.shortcut ? `${o.shortcut} para tudo` : ''].filter(Boolean)
  return { slotId: v.slotId, title: `${v.name} está usando o mouse e o teclado`, detail: parts.join(' · ') }
}
