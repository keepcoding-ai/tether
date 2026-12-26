// The Portuguese texts of background processes (tether proc): status, author, event and use phrases, the history line
// and a port's owner. Pure and free of node imports: the CLI, tetherd and the app's renderer (the Processes pad) all show
// these same phrases.
import { spanText } from '../../app/shared/resource-lease.ts'
import { localTime } from '../cli/format.ts'
import type { PortRow } from './ports.ts'
import type { GuardedAction, ProcAuthor, ProcEvent, ProcState, ProcWait, UseView } from './procs.ts'


export function statusText(s: Pick<ProcState, 'status' | 'exit'> & { external?: boolean }): string {
  switch (s.status) {
    case 'running': return s.external ? 'externo (adotado)' : 'rodando'
    case 'stopping': return 'parando'
    case 'stopped': return 'parado'
    case 'exited': return typeof s.exit?.code === 'number' ? `encerrou sozinho (${s.exit.code})` : 'encerrou sozinho'
    case 'host-lost': return 'caiu com o anfitrião'
    case 'failed': return 'não subiu'
  }
}

/** How long a run lasted, in seconds under a minute. */
function ranText(started: ProcEvent, ended: ProcEvent): string {
  const ms = Math.max(0, Date.parse(ended.at ?? ended.ts) - Date.parse(started.ts))
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : spanText(ms)
}

/** Who asked, as told to an agent: the person is never "você" there, and the tether is itself (its author carries no user). */
function askedByText(by: ProcAuthor | undefined): string {
  if (by?.kind === 'app') return 'pela pessoa'
  return by?.label === 'tether' && !by.user ? 'pelo tether' : `por ${authorText(by)}`
}

/**
 * What the panel that started a run is told when it ends (or was restarted) without having asked for it. `reason` comes quoted.
 * Never a line of the log nor the command.
 */
export function starterText(name: string, x: { started: ProcEvent; ended: ProcEvent; request?: ProcEvent; reason?: string; restarted?: boolean }): string {
  const { started, ended, request } = x
  let how: string
  if (request) {
    const asked = askedByText(request.by)
    how = x.restarted ? `foi reiniciado ${asked}` : request.kind === 'restart-requested' ? `foi parado ${asked} para reiniciar e não subiu de novo` : `foi parado ${asked}`
    if (x.reason) how += `, motivo: ${x.reason}`
  } else if (ended.cause === 'host') how = 'caiu com o anfitrião de processos'
  else how = ended.code === 0 ? 'terminou bem (código 0)' : typeof ended.code === 'number' ? `terminou com erro (código ${ended.code})` : 'terminou, código desconhecido'
  return `[tether] processes: ${name}, que você iniciou, ${how}. Rodou ${ranText(started, ended)}. Para ler: tether proc logs ${name}`
}

export function authorText(by: ProcAuthor | undefined): string {
  if (!by) return '?'
  let who: string
  switch (by.kind) {
    case 'app': who = 'você (pelo app)'; break
    case 'agent': who = `${by.name ?? by.slotId ?? 'painel'} (${by.agent ?? 'agente'})`; break
    case 'shell': who = `${by.name ?? by.slotId ?? 'painel'} (shell)`; break
    default: who = by.user ?? 'externo'
  }
  if (by.label) who = by.kind === 'external' ? `${by.label} (${who})` : `${who}, como ${by.label}`
  return who
}

const ACTION_TEXT: Record<GuardedAction, string> = { stop: 'parar', restart: 'reiniciar', forget: 'esquecer' }
export function actionText(a: GuardedAction): string {
  return ACTION_TEXT[a] ?? a
}

/** The wait request in force: set, and not past its `until`. */
export function activeWait(card: { wait?: ProcWait }, now = Date.now()): ProcWait | undefined {
  const w = card.wait
  if (!w) return undefined
  if (w.until !== undefined && Date.parse(w.until) <= now) return undefined
  return w
}

/** "espere: kai — e2e do checkout" (what the board shows of a wait request). */
export function waitText(w: { who: string; reason: string }): string {
  return `espere: ${w.who} — ${w.reason}`
}

/** "kai: e2e do checkout" (who still needs the process, and for what). */
export function needText(n: { who: string; what: string }): string {
  return `${n.who}: ${n.what}`
}

/** "kai (claude) até 14:20:00: e2e do checkout". */
export function useText(u: UseView): string {
  return `${authorText(u.by)} até ${clockTime(u.until)}: ${u.purpose}`
}

export function eventText(e: ProcEvent): string {
  switch (e.kind) {
    case 'use-declared': return `declarou uso até ${clockTime(e.until ?? e.ts)}: ${e.purpose ?? ''}`
    case 'use-released': return e.cause === 'panel-gone' ? 'uso encerrado: o painel saiu' : 'liberou o uso'
    case 'use-expired': return `uso venceu às ${clockTime(e.until ?? e.ts)}`
    case 'refused-in-use': return `quis ${actionText(e.action ?? 'restart')}, recusado: em uso por ${(e.uses ?? []).map((u) => authorText(u.by)).join(', ')}`
    case 'forced': return `forçou ${actionText(e.action ?? 'restart')} sobre o uso de ${(e.over ?? []).map((u) => authorText(u.by)).join(', ')}`
    case 'wait-set': return `pediu para esperar${e.until ? ` até ${clockTime(e.until)}` : ''}: ${e.reason ?? ''}`
    case 'wait-cleared': return 'tirou o pedido de espera'
    case 'lease-set': return `pediu prazo até ${clockTime(e.until ?? e.ts)}: ${e.reason ?? ''}`
    case 'refused-wait': return `quis ${actionText(e.action ?? 'restart')}, recusado: ${e.message ?? 'há um pedido de espera'}`
    case 'forced-wait': return `passou por cima do pedido de espera para ${actionText(e.action ?? 'restart')}: ${e.message ?? ''}`
    case 'note-changed': return `atualizou a ficha${e.message ? `: ${e.message}` : ''}`
    case 'registered': return 'registrou o processo'
    case 'recipe-changed': return `alterou a receita: ${Object.keys(e.after ?? {}).join(', ')}`
    case 'adopted': return `adotou o processo externo (pid ${e.pid})`
    case 'started': return `iniciou (execução ${e.run}, pid ${e.pid})`
    case 'start-failed': return `não subiu: ${e.message ?? '?'}`
    case 'stop-requested': return `pediu a parada (execução ${e.run})`
    case 'restart-requested': return `pediu o reinício (execução ${e.run})`
    case 'forgotten': return 'apagou o processo (foi para a reserva da pessoa)'
    case 'restored': return 'trouxe o processo de volta da reserva'
    case 'ended': {
      const at = e.at ? ` às ${clockTime(e.at)}` : ''
      const code = typeof e.code === 'number' ? `, código ${e.code}` : ''
      if (e.cause === 'requested') return `execução ${e.run} parou a pedido${at}${code}`
      if (e.cause === 'external') return `o processo externo adotado (pid ${e.pid}) não existe mais${at}; código de saída desconhecido`
      if (e.cause === 'host') return `execução ${e.run} caiu com o anfitrião${at}`
      return `execução ${e.run} encerrou sozinha${at}${code}`
    }
  }
}

/** One history line: local time with seconds (to cross with the log), who, what, why. `ended` is the system's: no author. */
export function historyLine(e: ProcEvent): string {
  const who = e.by ? authorText(e.by) : 'tether'
  return `${localTime(e.ts, true)}  ${who}  ${eventText(e)}${e.reason ? `  motivo: ${e.reason}` : ''}`
}

/** Local HH:MM:SS. */
export function clockTime(iso: string): string {
  return localTime(iso, true).slice(-8)
}

/** Who listens on a port: the managed process by name, or "fora do tether: ‹exe›, pid N". */
export function ownerText(row: PortRow): string {
  const o = row.owner
  if (!o) return '?'
  return o.proc ? `${o.proc} (pid ${o.pid})` : `fora do tether: ${o.exe ?? 'executável desconhecido'}, pid ${o.pid}`
}
