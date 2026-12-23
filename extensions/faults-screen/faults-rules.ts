// What the faults screen shows and how a fault is handed over. Pure (no DOM): the panel draws what comes out of here.
import { faultSeen, SHOWN_MASK, shownLines } from '../../app/shared/fault-report.ts'
import type { FaultHandResult, FaultSeen, FaultTarget } from '../../app/shared/fault-hand.ts'
import type { Fault } from '../../src/core/faults.ts'

export interface FaultRow {
  sig: string
  title: string
  /** The first stack frame; empty when there is no stack. */
  detail: string
  source: string
  count: number
  last: string
}

const two = (n: number): string => String(n).padStart(2, '0')

/** "há 3 min", "hoje, 09:12", "ontem, 18:40", "18/12, 11:05". */
export function whenLabel(iso: string, now: number): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '?'
  const minutes = Math.floor((now - d.getTime()) / 60_000)
  if (minutes < 1) return 'agora'
  if (minutes < 60) return `há ${minutes} min`
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`
  const today = new Date(now)
  if (d.toDateString() === today.toDateString()) return `hoje, ${clock}`
  today.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return `ontem, ${clock}`
  return `${two(d.getDate())}/${two(d.getMonth() + 1)}, ${clock}`
}

/** `names`: extension id to its display name. */
export function sourceLabel(source: string, names: ReadonlyMap<string, string>): string {
  if (source.startsWith('ext:')) return `Extensão ${names.get(source.slice(4)) ?? source.slice(4)}`
  const known: Record<string, string> = { main: 'Tether · processo principal', daemon: 'Tether · tetherd', renderer: 'Tether · janela', overflow: 'Vários (excesso de erros)' }
  return known[source] ?? source
}

export function faultRow(fault: Fault, names: ReadonlyMap<string, string>, now: number): FaultRow {
  const frame = shownLines(fault.stack).map(l => l.trim()).find(l => l.startsWith('at '))
  return {
    sig: fault.sig,
    title: shownLines(fault.message).map(l => l.trim()).find(l => l !== '') ?? '(sem mensagem)',
    detail: frame ?? '',
    source: sourceLabel(String(fault.source), names),
    count: fault.count,
    last: whenLabel(fault.last, now),
  }
}

/** The report cut at each removed secret, so the screen can mark them; joined back it is the report. */
export function maskedParts(text: string): { text: string; masked: boolean }[] {
  return text.split(SHOWN_MASK).flatMap((part, i) => [...(i ? [{ text: SHOWN_MASK, masked: true }] : []), ...(part ? [{ text: part, masked: false }] : [])])
}

export interface HandDeps {
  confirm(name: string): Promise<boolean>
  hand(sig: string, target: FaultTarget, seen: FaultSeen): Promise<FaultHandResult>
}

export type HandOutcome =
  | { kind: 'ignored' }
  | { kind: 'delivered'; slotId: string; notice: string }
  | { kind: 'failed'; message: string }

/** `fault` is the one the screen is showing: what goes is its report. Hands faults over, one at a time: a second request while one is being confirmed or sent is ignored. */
export function createHander(deps: HandDeps, onBusy: (busy: boolean) => void = () => {}): (fault: Fault, target: FaultTarget, name: string) => Promise<HandOutcome> {
  let busy = false
  return async (fault, target, name) => {
    if (busy) return { kind: 'ignored' }
    busy = true
    onBusy(true)
    try {
      if (!await deps.confirm(name)) return { kind: 'ignored' }
      const r = await deps.hand(fault.sig, target, await faultSeen(fault))
      if (!r.ok) return { kind: 'failed', message: r.message }
      const notice = r.state === 'sent' ? `Relato enviado para ${name}` : `Relato na fila de ${name}: chega quando o agente puder ler`
      return { kind: 'delivered', slotId: r.slotId, notice }
    } catch (e) {
      return { kind: 'failed', message: (e as Error).message }
    } finally {
      busy = false
      onBusy(false)
    }
  }
}
