// The Processes pad's rules, pure (no DOM): what asks for attention, the texts of a row (when, memory, the ficha, the
// expiry of one stopped long ago), the actions and the "⋯" items each state offers, the badge (only what asks for action
// counts), the board of the in-use dialog, the ports view and the timeline. The pad's records and groups are in
// pad-records.ts. The phrases tether already says in the CLI come from
// src/daemon/proc-texts.ts (status, author, events, uses, a port's owner): one source for the CLI and the app.
import { railBadge, type RailBadge } from '../../app/shared/rail-badge.ts'
import type { DialogSpec } from '../../app/shared/dialog.ts'
import type { PortRow } from '../../src/daemon/ports.ts'
import type { ProcAuthor, ProcCard, ProcEvent, ProcState, UseView } from '../../src/daemon/procs.ts'
import { activeWait, authorText, clockTime, eventText, needText, ownerText, statusText, useText, waitText } from '../../src/daemon/proc-texts.ts'
import { relativeTime } from '../../src/cli/format.ts'

const DAY = 86_400_000
/** A process down for longer than this is old: its row says when it expires (app/shared/resource-life.ts). */
export const OLD_AFTER_MS = 7 * DAY

export const EMPTY_TEXT = 'Nenhum processo. Quando um agente iniciar um pelo Tether, ele aparece aqui.'
/** The list when nothing runs but stopped ones wait in Fechados (the footer). */
export const EMPTY_OPEN_TEXT = 'Nenhum processo aberto agora. Os parados estão em Fechados, no rodapé.'
export const NO_OUTPUT = (name: string): string => `sem saída em memória; use \`tether proc logs ${name}\``
export const FORGOTTEN = 'processo esquecido'
export const HOLD_DURATION = '15m'
export const HOLD_PURPOSE = 'segurado pela pessoa'
/** The longest a "wait for the use to end" holds (tetherd's ceiling). */
export const WAIT_MS = 5 * 60_000
export const FORCE_REASON = 'decisão da pessoa, pelo app'

export const isLive = (p: Pick<ProcState, 'status'>): boolean => p.status === 'running' || p.status === 'stopping'

/**
 * "Pedem atenção" is an UNSEEN notice (tetherd's `attention`: ended by itself or with the host, nobody looked yet), not a
 * state: once the person looks (opens the output), the row is only a stopped process.
 */
export const asksAttention = (p: Pick<ProcState, 'status' | 'attention'>): boolean => !isLive(p) && !!p.attention

/**
 * An ended process (by itself, with an error, or with the host) that another agent declared it needs (the card's `needs`): the
 * one case where an end is a request to the person instead of a plain closed process. A stop on purpose never is.
 */
export const endedNeeded = (p: Pick<ProcState, 'status' | 'card'>): boolean => (p.status === 'exited' || p.status === 'failed' || p.status === 'host-lost') && !!p.card.needs?.length

/** What the process uses in memory: the live sample while it runs, the last sample of its run once it ended. */
export function memoryOf(p: Pick<ProcState, 'status' | 'memoryMB' | 'lastMemoryMB'>): number | undefined {
  return isLive(p) ? p.memoryMB : p.lastMemoryMB
}

/** "310 MB" while it runs, "usou 310 MB" once it is down; nothing when it was never measured. */
export function memoryLabel(p: Pick<ProcState, 'status' | 'memoryMB' | 'lastMemoryMB'>): string | undefined {
  const mb = memoryOf(p)
  if (mb === undefined) return undefined
  return isLive(p) ? memoryText(mb) : `usou ${memoryText(mb)}`
}

/** The board's header on memory: "livre 3,2 GB de 16 GB" (the machine tetherd runs on). */
export function systemMemoryText(m: { freeMB: number; totalMB: number }): string {
  return `memória livre ${memoryText(m.freeMB)} de ${memoryText(m.totalMB)}`
}

/** Text of the row's suggestion (the person decides; looking never stops anything). */
export const FREE_MEMORY_TEXT = 'Pode liberar memória'
export const FREE_MEMORY_TIP = 'Está rodando, pode ser iniciado de novo e ninguém pediu para esperar: parar libera a memória e o tether sobe de volta quando quiser.'

/**
 * Can a process be started again after a stop? The card has no "kind", so a service is told by what it declares: a port
 * (it serves something that returns at the same address). Without one it may be a one-shot task, whose stop cannot be
 * undone by a start, and the answer is no (a miss here only hides a suggestion).
 */
export function isReversible(p: Pick<ProcState, 'card'>): boolean {
  return p.card.ports.length > 0
}

/**
 * "Pode liberar memória": only when it runs now, a stop can be undone and nobody asked to wait (P5's request, `proc wait`).
 * An expired wait asks nothing (activeWait ignores it).
 */
export function canFreeMemory(p: Pick<ProcState, 'status' | 'card'>, now = Date.now()): boolean {
  return p.status === 'running' && isReversible(p) && !activeWait(p.card, now)
}

/** "310 MB", "1,2 GB". */
export function memoryText(mb: number): string {
  if (mb < 1024) return `${Math.round(mb)} MB`
  return `${(mb / 1024).toFixed(1).replace('.', ',')} GB`
}

/** The icon's badge: the requests (open problems asking her, ended processes someone needed) in the attention tone, else the processes running, neutral. Ended ones never count. */
export function procBadge(attention: number, running = 0): RailBadge | undefined {
  return railBadge(attention, running, {
    asking: n => (n === 1 ? '1 processo pede atenção' : `${n} processos pedem atenção`),
    active: n => (n === 1 ? '1 processo rodando' : `${n} processos rodando`),
  })
}

const hhmm = (iso: string): string => clockTime(iso).slice(0, 5)

const dayStart = (ms: number): number => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime() }

/** When an end happened: the clock time if it was today, "ontem 13:41" yesterday, "há 18 dias" (the calendar days) before that. */
export function endedAtText(iso: string, now = Date.now()): string {
  const days = Math.round((dayStart(now) - dayStart(Date.parse(iso))) / 86_400_000)
  if (days <= 0) return hhmm(iso)
  if (days === 1) return `ontem ${hhmm(iso)}`
  return `há ${days} dias`
}

/** The right side of the row's first line: "rodando há 2 h", "encerrou sozinho 13:41 (1)", "parado ontem 13:41", "parado há 18 dias". */
export function whenText(p: ProcState, now = Date.now()): string {
  if (p.status === 'running') {
    if (p.external) return 'externo (adotado)'
    const rel = p.startedAt ? relativeTime(p.startedAt, now) : ''
    return rel && rel !== '-' ? `rodando ${rel}` : 'rodando'
  }
  if (p.status === 'stopping') return 'parando…'
  if (p.status === 'failed') return statusText(p)
  const base = statusText({ status: p.status })
  const at = p.exit?.at ? ` ${endedAtText(p.exit.at, now)}` : ''
  const code = p.status === 'exited' && typeof p.exit?.code === 'number' ? ` (${p.exit.code})` : ''
  return `${base}${at}${code}`
}

/** The row's status mark: the dot of a live one, the warning of one that asks for attention, the hollow dot of a stopped one. */
export function markOf(p: ProcState): 'live' | 'warn' | 'idle' {
  return isLive(p) ? 'live' : p.attention ? 'warn' : 'idle'
}

/**
 * The pad row's dot: 'warn' (the ⚠) only for an open problem, which is a request; an end by itself is a grey dot when it finished
 * (code 0) and a red one when it fell (a failure code, the host went down, it never started); a stopped one keeps the hollow dot.
 */
export type RowMark = 'live' | 'warn' | 'idle' | 'ended' | 'crash'
export function rowMarkOf(p: ProcState, problem: boolean): RowMark {
  if (problem) return 'warn'
  if (isLive(p)) return 'live'
  if (p.status === 'exited') return p.exit?.code === 0 ? 'ended' : 'crash'
  return p.status === 'host-lost' || p.status === 'failed' ? 'crash' : 'idle'
}

/** "terminou (0) às 13:41" or "caiu (1) às 13:41" ("ontem 13:41", "há 3 dias" when older): the line of a process that ended by itself. */
export function endedLine(p: ProcState, now = Date.now()): string {
  const ok = p.status === 'exited' && p.exit?.code === 0
  const code = p.status === 'host-lost' ? 'host' : typeof p.exit?.code === 'number' ? String(p.exit.code) : '?'
  const at = p.exit?.at ? endedAtText(p.exit.at, now) : ''
  return `${ok ? 'terminou' : 'caiu'} (${code})${at ? ` ${/^[0-9]/.test(at) ? 'às ' : ''}${at}` : ''}`
}

/** When a stopped process went down (ms), if it says. */
const downAt = (p: Pick<ProcState, 'exit'>): number => (p.exit?.at ? Date.parse(p.exit.at) : NaN)

/**
 * The expiry of one stopped long ago (down for more than OLD_AFTER_MS): "expira em 12 dias", "expira hoje"; nothing for a live
 * one, a recent one, or one someone still uses or asks to wait for (tetherd keeps those). Counted from the end of its run, the
 * last thing a stopped process usually lives; anything later (a note, a use) only moves the real expiry further.
 */
export function expiryText(p: Pick<ProcState, 'status' | 'exit' | 'uses' | 'card'>, now: number, retentionDays: number): string {
  const at = downAt(p)
  if (isLive(p) || !Number.isFinite(at) || now - at <= OLD_AFTER_MS || p.uses?.length || activeWait(p.card, now)) return ''
  const left = Math.ceil((at + retentionDays * DAY - now) / DAY)
  return left <= 0 ? 'expira hoje' : left === 1 ? 'expira amanhã' : `expira em ${left} dias`
}

/** The right side of the row's first line, with the expiry of one stopped long ago: "parado há 18 dias · expira em 12 dias". */
export function whenLine(p: ProcState, now: number, retentionDays: number): string {
  const expiry = expiryText(p, now, retentionDays)
  return expiry ? `${whenText(p, now)} · ${expiry}` : whenText(p, now)
}

/** A declared port as the row shows it: a link `localhost:3000 ✓` while it listens, `:3000` otherwise. */
export interface PortView { port: number; listening: boolean; text: string; url?: string }

export function portViews(p: ProcState): PortView[] {
  const probed = p.ports ?? p.card.ports.map(port => ({ port, listening: false }))
  return probed.map(({ port, listening }) => listening
    ? { port, listening, text: `localhost:${port} ✓`, url: `http://localhost:${port}` }
    : { port, listening, text: `:${port}` })
}

/** An author as a chip: the panel's current name when the pane still exists (clicking focuses it), else the portrait's. */
/** `kind`: the engine of an agent author ('claude', 'soul'… from `ProcAuthor.agent`, else its pane's), what its identity mark draws. */
export interface ChipView { text: string; slotId?: string; kind?: string; focusable: boolean; icon: 'agent' | 'shell' | 'person' | 'outside' }

export function chipOf(by: ProcAuthor | undefined, pane: { name: string; kind?: string } | undefined): ChipView {
  if (!by) return { text: '?', focusable: false, icon: 'outside' }
  if (by.kind === 'app') return { text: 'você', focusable: false, icon: 'person' }
  if (by.kind === 'external') return { text: by.label ?? by.user ?? 'externo', focusable: false, icon: 'outside' }
  const text = pane?.name ?? by.name ?? by.slotId ?? 'painel'
  return { text, ...(by.slotId ? { slotId: by.slotId } : {}), focusable: !!pane && !!by.slotId, ...(by.kind !== 'shell' ? { kind: by.agent ?? pane?.kind ?? '' } : {}), icon: by.kind === 'shell' ? 'shell' : 'agent' }
}

/** How many pending needs the row names before "+N" (the full list is the tooltip). */
export const NEEDS_SHOWN = 2

/** The card's ficha as the row shows it: what it is for, "cuida: kai", "precisam: ana (e2e do checkout), bia (build) +1". */
export interface FichaView { purpose?: string; owner?: string; needs?: string; needsTip?: string; wait?: string; waitTip?: string }

export function fichaView(p: Pick<ProcState, 'card'>, now = Date.now()): FichaView {
  const { purpose, owner, needs } = p.card
  const wait = activeWait(p.card, now)
  const shown = (needs ?? []).slice(0, NEEDS_SHOWN).map(n => `${n.who} (${n.what})`).join(', ')
  const more = (needs?.length ?? 0) - NEEDS_SHOWN
  return {
    ...(purpose ? { purpose } : {}),
    ...(owner ? { owner: `cuida: ${owner}` } : {}),
    ...(wait ? { wait: waitText(wait), waitTip: wait.until ? `até ${hhmm(wait.until)}` : 'até quem pediu tirar' } : {}),
    ...(needs?.length ? { needs: `precisam: ${shown}${more > 0 ? ` +${more}` : ''}`, needsTip: needs.map(needText).join('\n') } : {}),
  }
}

/** "até 14:20" of a use. */
export const untilText = (u: UseView): string => `até ${hhmm(u.until)}`

export type RowAction = 'output' | 'start' | 'stop' | 'restart'
export const ACTION_LABELS: Record<RowAction, string> = { output: 'Ver saída', start: 'Iniciar', stop: 'Parar', restart: 'Reiniciar' }

/** The labelled buttons of a row: a live one can be watched, restarted, stopped; any other watched or started. */
export function rowActions(p: Pick<ProcState, 'status'>): RowAction[] {
  if (p.status === 'stopping') return ['output']
  return isLive(p) ? ['output', 'restart', 'stop'] : ['output', 'start']
}

export type MenuAction = 'copy-command' | 'history' | 'pane' | 'hold' | 'release'
export const MENU_LABELS: Record<MenuAction, string> = {
  'copy-command': 'Copiar comando', history: 'Histórico', pane: 'Abrir em guia', hold: 'Segurar por 15 min', release: 'Soltar',
}

/** The person holds it (a use declared from the app). */
export const heldByPerson = (p: Pick<ProcState, 'uses'>): boolean => (p.uses ?? []).some(u => u.by.kind === 'app')

/** The "⋯" items: copy the command, the history, the output as a tab, hold (or let go of) the person's use. */
export function menuActions(p: ProcState): MenuAction[] {
  return [
    'copy-command', 'history', 'pane',
    ...(isLive(p) ? [heldByPerson(p) ? 'release' as const : 'hold' as const] : heldByPerson(p) ? ['release' as const] : []),
  ]
}

/** Another agent uses it now (a use) or declared it needs it (the card's `needs`): closing it asks, cleaning never touches it. */
export const isNeeded = (p: Pick<ProcState, 'status' | 'card' | 'uses'>): boolean =>
  isLive(p) && ((p.card.needs?.length ?? 0) > 0 || othersUses(p).length > 0)

/** The run's lease ran out (tetherd stops it on its own soon): the pad counts it among the abandoned. */
export const leaseExpired = (p: Pick<ProcState, 'status' | 'lease'>, now: number): boolean => {
  const until = p.lease?.until ? Date.parse(p.lease.until) : NaN
  return isLive(p) && Number.isFinite(until) && until < now
}

/** The command line, each argument with a space or a quote quoted. */
export function commandLine(card: Pick<ProcCard, 'command' | 'args'>): string {
  return [card.command, ...card.args].map(a => /[\s"]/.test(a) || a === '' ? `"${a.replace(/"/g, '\\"')}"` : a).join(' ')
}

/** The uses of others (not the person's): they are what makes a stop or restart ask first. */
export const othersUses = (p: Pick<ProcState, 'uses'>): UseView[] => (p.uses ?? []).filter(u => u.by.kind !== 'app')

/**
 * The dialog of a stop or restart that others' uses refused: who uses it, until when, for what; waiting is the default,
 * going ahead now is destructive and never the default; Esc cancels.
 */
export function inUseDialog(name: string, action: 'stop' | 'restart', uses: readonly UseView[]): DialogSpec {
  const verb = action === 'stop' ? 'parar' : 'reiniciar'
  const now = action === 'stop' ? 'Parar agora' : 'Reiniciar agora'
  return {
    situation: 'processes-in-use',
    tone: 'warn',
    icon: 'warning',
    title: `${name} está em uso`,
    message: `Quem usa declarou que depende dele. Você pode esperar o uso acabar ou ${verb} agora mesmo assim.`,
    context: { icon: 'pulse', name, lines: uses.map(useText), status: { label: uses.length === 1 ? 'em uso' : `${uses.length} usos`, tone: 'warn' } },
    choices: [
      { id: 'wait', icon: 'hourglass', label: 'Esperar o uso acabar', consequence: `O Tether espera até 5 min os usos acabarem e então vai ${verb}. Se não acabarem, nada é feito.`, tone: 'safe' },
      { id: 'force', icon: action === 'stop' ? 'stop-circle' : 'arrow-clockwise', label: now, consequence: `Vai ${verb} já, por cima do uso. Quem usa recebe um recado dizendo que foi uma decisão sua.`, tone: 'destructive' },
    ],
    defaultChoice: 'wait',
    cancelLabel: 'Cancelar',
  }
}

/** The row's line while tetherd holds a stop or restart until the uses end. */
export function waitingText(until: number): string {
  return `esperando o uso acabar (até ${hhmm(new Date(until).toISOString())}); se não acabar, nada é feito`
}

/** One row of the ports view. */
export interface PortRowView { port: number; listening: boolean; proc?: string; who: string; declared: string }

export function portRowView(r: PortRow): PortRowView {
  const declared = (r.declaredBy ?? []).map(d => `${d.name} (${statusText({ status: d.status })})`).join(', ')
  return {
    port: r.port,
    listening: r.listening,
    ...(r.listening && r.owner?.proc ? { proc: r.owner.proc } : {}),
    who: r.listening ? (r.owner?.proc ?? ownerText(r)) : 'livre',
    declared: declared ? `declarada por ${declared}` : '',
  }
}

/** One line of the timeline: time with seconds (to cross with the log), who, what, why. */
export interface TimelineItem { time: string; who: string; what: string; reason?: string }

export function timelineItem(e: ProcEvent): TimelineItem {
  return { time: clockTime(e.ts), who: e.by ? authorText(e.by) : 'Tether', what: eventText(e), ...(e.reason ? { reason: e.reason } : {}) }
}

/** The separator written in the output when a new run starts. */
export const runSeparator = (run: number): string => `── execução ${run} ──`
