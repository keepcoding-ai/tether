// The engine's interrupt on one pane, one act for an owner (`agents interrupt`, through its gated context) and for the person
// (the chat's "Interromper" in a channel or in the Direto, through her context). The conductor sends its key (Esc) and rereads
// the screen; when it sees the stop, the turn is closed here (`attention.signal(paneId, 'done')`), because no engine reports
// an interrupted turn and it would stay busy for ever.
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { conductorRegistry, type Conductor, type ConductorContext, type ConductorTarget } from '../conductor-api.ts'
import type { ScreenReaders } from '../screen/index.ts'
import { personContext, type PersonContextApi } from './person-context.ts'
import { conductorFor } from './verbs/common.ts'
import { targetFor } from './watch.ts'

/**
 * `not-busy`: the screen reads idle and the daemon holds no turn: nothing was sent. `stopped`: the turn was closed; `proven: false`
 * when no stop was seen (the screen read idle before the key too). `sent`: the key went and the turn may still be running.
 */
export type Interrupted = { state: 'not-busy' } | { state: 'stopped' | 'sent'; proven: boolean }

/** The person's interrupt: as `Interrupted`, or nothing sent and why (`with-user`, `no-conductor`, `unsupported`, `conductor-failed`...). */
export type PersonInterrupted = Interrupted | { state: 'refused'; reason: string }

/** The act itself, once the caller chose the conductor and built the context (and checked what its gate asks). */
export async function interruptWith(api: Pick<TetherDaemon, 'attention' | 'log'>, conductor: Conductor, target: ConductorTarget, ctx: ConductorContext): Promise<Interrupted> {
  // Read after each wait: `target.slot` is the slot as it was when the act began.
  const inTurn = (): boolean => (ctx.slot() ?? target.slot)?.turn === 'busy'
  const detect = conductorRegistry.pick(target, 'detect')
  // A screen can read as idle in the middle of a turn (a footer without its hint, or cut; background agents at work), so idle
  // alone does not spare the key.
  const readIdle = detect !== undefined && (await detect.detect!(ctx)).state === 'idle'
  if (readIdle && !inTurn()) return { state: 'not-busy' }
  const r = await conductor.interrupt!(ctx)
  if (r.value.stopped) {
    try { api.attention.signal(target.paneId, 'done') } catch (e) { api.log(`attention.signal de ${target.paneId} falhou: ${(e as Error).message}`) }
  }
  // Idle before the key and idle after it: the screen proves nothing. The turn still busy after the signal has background agents.
  if (readIdle && r.value.stopped) return { state: inTurn() ? 'sent' : 'stopped', proven: false }
  return { state: r.value.stopped ? 'stopped' : 'sent', proven: r.proven }
}

export type PersonInterruptApi = PersonContextApi & Pick<TetherDaemon, 'desks' | 'attention'>

/**
 * The person interrupts the agent of a slot: no owner is asked (the act is hers), and never over her own typing in that pane
 * (`with-user`, checked before and again before every key). A conductor's coded refusal comes back as the reason; anything
 * else is logged and answers `conductor-failed`.
 */
export async function interruptAsPerson(api: PersonInterruptApi, readers: ScreenReaders, slotId: string, logAs = 'interromper'): Promise<PersonInterrupted> {
  if (!api.slots.userFree(slotId)) return { state: 'refused', reason: 'with-user' }
  try {
    const target = targetFor(api, slotId)
    const conductor = conductorFor(target, 'interrupt')
    return await interruptWith(api, conductor, target, personContext(api, readers, target, { logAs }))
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code
    if (typeof code === 'string' && code) return { state: 'refused', reason: code }
    api.log(`${logAs} ${slotId}: falhou: ${(e as Error | null)?.message ?? String(e)}`)
    return { state: 'refused', reason: 'conductor-failed' }
  }
}
