// The pad "Processos" on the model of the management pads (modelo das pranchetas de gestão): what a row's second line says
// (its ports and its lease with the reason), a group's summary ("2 rodando · 410 MB"), the bar's context ("4 rodando · 2,2 GB"),
// the ficha of the detail (owner, purpose, lease and renewals, ports, memory, who needs it), and the problems tetherd found
// (src/daemon/proc-problems.ts) as the requests strip and queue see them. No DOM: the unit tests run these as they are.
import type { PadRequest, RequestKind } from '../../app/renderer/resource-pad-rules.ts'
import type { ProcProblem } from '../../src/daemon/proc-problems.ts'
import { mbText } from '../../src/daemon/proc-problems.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import { isLive } from './proc-rules.ts'

export { mbText }

export const PROBLEM_REQUEST_KINDS: readonly RequestKind[] = [
  { id: 'port', label: ['porta em conflito', 'portas em conflito'], title: 'Porta em conflito', act: 'Resolver' },
  { id: 'memory', label: ['memória baixa', 'memória baixa'], title: 'Memória baixa', act: 'Resolver' },
]

/** The problems that ask the person now: the strip, the queue and the pad's badge. */
export const asksYou = (p: ProcProblem): boolean => p.state === 'waiting-you'
/** Still open (not resolved): its process' row wears the badge. */
export const isOpenProblem = (p: ProcProblem): boolean => p.state !== 'resolved'

/** The row's badge for an open problem on it. */
export const problemBadge = (p: ProcProblem): string => (p.kind === 'port' ? 'porta' : 'memória')
/** The trail's extra for a problem ("porta em conflito"). */
export const problemCrumb = (p: ProcProblem): string => (p.kind === 'port' ? 'porta em conflito' : 'memória baixa')

/** The queue's rows: one per problem asking her; `owner`: the group of the process that carries it. */
export function problemRequests(list: readonly ProcProblem[], ownerOf: (proc: string) => string): PadRequest[] {
  const out: PadRequest[] = []
  for (const p of list) {
    if (!asksYou(p)) continue
    const port = p.kind === 'port' ? p.id.slice('port:'.length) : ''
    out.push({
      id: p.id, kind: p.kind, owner: ownerOf(p.procs[0] ?? ''),
      title: p.kind === 'port' ? `:${port} · ${p.procs.join(' e ')}` : `${p.procs[0]} · ${p.sides[0]?.needs.split(' · ')[0] ?? ''}`,
      sub: p.kind === 'port' ? 'dois processos querem a mesma porta; nenhum dos dois decide' : p.text,
    })
  }
  return out
}

const hhmm = (iso: string): string => {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
export const stepTime = hhmm

/** The lease on a row: 'até 18:00 · "fim do M5"', 'sem prazo'; nothing for one that is down. */
export function leaseLine(p: Pick<ProcState, 'status' | 'lease'>): string {
  if (!isLive(p)) return ''
  const l = p.lease
  if (!l?.until) return 'sem prazo'
  return l.reason ? `até ${hhmm(l.until)} · "${l.reason}"` : `até ${hhmm(l.until)}`
}

/** The lease in the ficha: 'até 18:00 · prorrogado 2× (último: "fim do M5")'. */
export function leaseFicha(p: Pick<ProcState, 'status' | 'lease'>): string {
  if (!isLive(p)) return 'parado'
  const l = p.lease
  if (!l?.until) return 'sem prazo'
  const renewed = l.renewals > 0 ? ` · prorrogado ${l.renewals}×${l.reason ? ` (último: "${l.reason}")` : ''}` : l.reason ? ` · "${l.reason}"` : ''
  return `até ${hhmm(l.until)}${renewed}`
}

/** The ports on a row: ':9810 :9811' (the declared ones). */
export const portsLine = (p: Pick<ProcState, 'card'>): string => p.card.ports.map(n => `:${n}`).join(' ')

/** A group's summary after its number: '2 rodando · 410 MB · 52%' (its share of what all use); nothing when nothing of it runs. */
export function groupLine(live: number, mb: number, share = 0): string {
  if (live <= 0) return ''
  if (mb <= 0) return `${live} rodando`
  const pct = share > 0 ? ` · ${Math.max(1, Math.round(share * 100))}%` : ''
  return `${live} rodando · ${mbText(mb)}${pct}`
}

/** The bar's context: '4 rodando · 2,2 GB'; nothing at zero. */
export function contextLine(live: number, mb: number): string | undefined {
  if (live <= 0) return undefined
  return mb > 0 ? `${live} rodando · ${mbText(mb)}` : `${live} rodando`
}

/** The ficha of the detail, label and value, in the model's order. `problemPort`: a port in conflict is marked. */
export function fichaRows(p: ProcState, owner: string, problemPort?: number): [string, string][] {
  const rows: [string, string][] = [['Dono', owner]]
  if (p.card.purpose) rows.push(['Para quê', `"${p.card.purpose}"`])
  rows.push(['Prazo', leaseFicha(p)])
  if (p.card.ports.length) rows.push(['Portas', p.card.ports.map(n => `:${n}${n === problemPort ? ' (em conflito)' : ''}`).join(' · ')])
  const mb = isLive(p) ? p.memoryMB : p.lastMemoryMB
  if (mb !== undefined) rows.push(['Memória', isLive(p) ? mbText(mb) : `${mbText(mb)} (última leitura)`])
  const needs = [...(p.card.needs ?? []).map(n => n.who), ...(p.uses ?? []).map(u => u.by.label ?? u.by.name ?? (u.by.kind === 'app' ? 'você' : u.by.slotId ?? '?'))]
  rows.push(['Quem precisa', needs.length ? [...new Set(needs)].join(', ') : 'ninguém declarou'])
  return rows
}
