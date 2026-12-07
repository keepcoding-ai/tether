// What the ports of the context service add when they answer (proposta.md §2): the age of the data, computed at the answer and
// never stored, and the one line of text the tool and the CLI show. Pure: no clock of its own, no I/O.
import type { ContextGauge } from './gauge.ts'

/** A gauge as a port answers it: `ageSeconds` = now - measuredAt, whole seconds; absent while nothing was measured. */
export type ContextAnswer = ContextGauge & { ageSeconds?: number }

export function withAge(g: ContextGauge, now: number): ContextAnswer {
  const at = g.measuredAt ? Date.parse(g.measuredAt) : NaN
  return Number.isFinite(at) ? { ...g, ageSeconds: Math.max(0, Math.round((now - at) / 1000)) } : { ...g }
}

const num = (n: number): string => n.toLocaleString('pt-BR', { maximumFractionDigits: 0 })
const pct = (n: number): string => `${n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`

const FRESHNESS: Record<string, string> = {
  live: 'dado ao vivo',
  'last-response': 'dado da última resposta',
  'last-turn': 'dado do fim do turno anterior',
}

/** e.g. `contexto: 23,4% usado (46.800 de 200.000 tokens), autocompacta em 83,5%; dado da última resposta, há 12 s; 1 compactação nesta sessão`. */
export function contextLine(g: ContextAnswer): string {
  if (g.freshness === 'unknown' || g.usedPercent === undefined) {
    const why = g.freshness === 'unknown' ? 'ainda sem leitura do motor' : 'o motor não informou tokens e janela'
    return `contexto: desconhecido (${why})`
  }
  const parts: string[] = []
  let head = `contexto: ${pct(g.usedPercent)} usado`
  if (g.usedTokens !== undefined && g.windowTokens !== undefined) head += ` (${num(g.usedTokens)} de ${num(g.windowTokens)} tokens)`
  if (g.autoCompact?.enabled && g.autoCompact.thresholdPercent !== undefined) head += `, autocompacta em ${pct(g.autoCompact.thresholdPercent)}`
  parts.push(head)
  const used = g.engineReported?.usedPercent ?? (g.engineReported?.leftPercent !== undefined ? 100 - g.engineReported.leftPercent : undefined)
  if (used !== undefined) {
    parts.push(g.discrepancy
      ? `o motor mostra ${pct(used)}, divergente da régua: guie-se pelo maior (${pct(Math.max(used, g.usedPercent))})`
      : `o motor mostra ${pct(used)}`)
  }
  const fresh = FRESHNESS[g.freshness] ?? g.freshness
  parts.push(g.ageSeconds !== undefined ? `${fresh}, há ${g.ageSeconds} s` : fresh)
  const n = g.compactions?.count
  if (n !== undefined) parts.push(`${n} ${n === 1 ? 'compactação' : 'compactações'} ${g.compactions?.sinceStart ? 'desta execução' : 'nesta sessão'}`)
  if (g.compacting) parts.push('compactando agora')
  if (g.pendingCompact) parts.push('/compact pendente para o fim do turno')
  return parts.join('; ')
}
