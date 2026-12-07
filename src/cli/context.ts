// `tether context <guia>` and `tether context --all` (proposta.md §2, porta b): the context service of tetherd, through the pipe.
// One slot waits for a stale refresh up to 1,5 s on the daemon side (P9); the batch never waits and pages until the end.
import type { ContextAnswer } from '../context/view.ts'
import { contextLine } from '../context/view.ts'
import type { DaemonClient } from '../daemon/client.ts'
import { parseArgs, UsageError } from './args.ts'
import { table } from './format.ts'
import { resolveSlot } from './slots.ts'

export interface ContextIo {
  out: (text: string) => void
  connect: () => Promise<Pick<DaemonClient, 'request' | 'close'> | undefined>
}

const pct = (n: number | undefined): string => (n === undefined ? '-' : `${n.toFixed(1)}%`)
const age = (s: number | undefined): string => (s === undefined ? '-' : s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`)

export async function cmdContext(args: string[], io: ContextIo): Promise<number> {
  const p = parseArgs(args, { flags: ['json', 'all'] })
  const all = p.flags.has('all')
  const ref = p.positional[0]
  if (!all && !ref) throw new UsageError('informe a guia ou --all')
  const client = await io.connect()
  if (!client) throw new Error('tetherd parado: o contexto das guias só existe com o tetherd rodando')
  try {
    const { slots = [] } = await client.request({ t: 'list' })
    const nameOf = new Map(slots.map((s) => [s.slotId, s.name ?? s.slotId]))
    if (!all) {
      const slot = resolveSlot(slots, ref!)
      const { context } = await client.request({ t: 'context', slot: slot.slotId })
      if (p.flags.has('json')) io.out(JSON.stringify(context ?? null, null, 2) + '\n')
      else io.out(context ? `${contextLine(context)}\n` : `${nameOf.get(slot.slotId)}: sem contexto (não é um agente que o tether lê)\n`)
      return 0
    }
    const items: ContextAnswer[] = []
    let rev = 0
    let cursor: string | undefined
    for (;;) {
      const { contexts } = await client.request({ t: 'context', all: true, ...(cursor ? { cursor } : {}) })
      if (!contexts) throw new Error('o tetherd não respondeu o contexto das guias')
      items.push(...contexts.items)
      rev = contexts.rev
      if (!contexts.next) break
      cursor = contexts.next
    }
    if (p.flags.has('json')) { io.out(JSON.stringify({ rev, items }, null, 2) + '\n'); return 0 }
    const rows = items.map((g) => [
      nameOf.get(g.slotId) ?? g.slotId, g.engine, g.model ?? '-',
      pct(g.usedPercent) + (g.discrepancy ? ' !' : ''),
      g.autoCompact?.untilPercent !== undefined ? pct(g.autoCompact.untilPercent) : '-',
      g.freshness === 'unknown' ? 'sem dado' : age(g.ageSeconds),
    ])
    io.out(table(['GUIA', 'MOTOR', 'MODELO', 'USADO', 'ATÉ AUTOCOMPACTAR', 'IDADE'], rows))
    return 0
  } finally {
    client.close()
  }
}
