// The context extension in tetherd: the header and the measured composition of the "Contexto" pad come from tetherd's context
// service (src/daemon/context-service.ts, proposta.md P10), the same gauge the tool `agents_context` answers, so the pad and the
// tool show the same `usedPercent`. The loop only awaits: the gauge is memory (a stale one is refreshed on the `context` lane,
// waiting up to 1,5 s as the tool does), the composition is kept for the last few slots asked and read on the lane only when the
// slot's last `context` line moved. Electron main keeps the curve, the inventory and "Medir" (P10). Nothing runs at import time.
import { manifest } from './manifest.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { withAge } from '../../src/context/view.ts'
import { DoorError } from '../../src/daemon/door/port.ts'
import { HEAD_REQUEST, type HeadReply } from './wire.ts'

export { manifest }

/** The pad's header of one slot. `rev` = the gauge revision the pad already holds: unchanged data is answered `same`. */
export async function headOf(api: Pick<TetherDaemon, 'context'>, args: unknown, now: () => number = Date.now): Promise<HeadReply> {
  const a = typeof args === 'object' && args !== null && !Array.isArray(args) ? args as Record<string, unknown> : {}
  const slotId = typeof a.slotId === 'string' ? a.slotId : ''
  if (!slotId) throw new DoorError('bad-request', 'slotId é obrigatório')
  const g = await api.context.fresh(slotId)
  if (!g) return { supported: false }
  if (typeof a.rev === 'number' && a.rev === g.rev && g.rev > 0) return { supported: true, same: true }
  const extras = api.context.extras(slotId)
  const composition = await api.context.composition(slotId)
  return { supported: true, context: withAge(g, now()), ...(extras ? { extras } : {}), ...(composition ? { composition } : {}) }
}

export function activate(api: TetherDaemon): IDisposable[] {
  return [api.requests.handle(HEAD_REQUEST, args => headOf(api, args))]
}
