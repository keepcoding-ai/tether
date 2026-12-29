// The look of the pause (src/daemon/pause.ts PAUSE_LOOK_REQUEST): after tetherd orders an agent to stop, what the agent's own
// conductor reads on its screen. Answered to tetherd itself alone: no client, the person's included, may ask it.
// An agent with a request on the screen runs nothing, it waits: stopped; unless the conductor says a turn goes on under it.
// The terminal's conductor only repeats the slot's turn, which the order has just closed: that is no evidence.
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { PauseSeen } from '../../../src/daemon/pause.ts'
import { conductorRegistry, type ConductorContext, type Detected } from '../conductor-api.ts'
import type { ScreenReaders } from '../screen/index.ts'
import { buildContext } from './context.ts'
import type { WriteGate } from './guard.ts'
import { targetFor } from './watch.ts'

export interface PauseLookDeps {
  api: Pick<TetherDaemon, 'slots' | 'desks' | 'agents' | 'io' | 'home' | 'log'>
  gate: WriteGate
  /** Readers of its own: a look at many panes must not throw out the terminals the verbs keep. */
  readers: ScreenReaders
}

/** The conductor that serves every slot (conductor-terminal). */
const TERMINAL_CONDUCTOR_ID = 'terminal'

const HOME = '\x1b[H'

export function seenOf(d: Detected): PauseSeen {
  if ('card' in d) return d.card.busy ? 'working' : 'stopped'
  return d.state === 'idle' ? 'stopped' : d.state === 'busy' ? 'working' : 'unread'
}

export async function lookForPause(deps: PauseLookDeps, args: unknown, ctx: ExtRequestContext): Promise<{ seen: PauseSeen }> {
  // The label of a client is what its hello says; only a call from inside tetherd has no connection.
  if (ctx.client !== 'tetherd' || ctx.conn !== undefined) throw new DoorError('door-denied', 'só o tetherd olha a tela de quem recebeu a ordem de parar')
  const { slotId, from } = (args ?? {}) as { slotId?: unknown; from?: unknown }
  if (typeof slotId !== 'string' || !deps.api.slots.get(slotId)) return { seen: 'unread' }
  const target = targetFor(deps.api, slotId)
  const conductor = conductorRegistry.pick(target, 'detect')
  if (!conductor || conductor.id === TERMINAL_CONDUCTOR_ID) return { seen: 'unread' }
  // Nothing is typed through this context: the owner only names who reads (the gate is for writes).
  const ctxOf = (start?: number): ConductorContext => {
    const base = buildContext(deps, 'tetherd', target)
    if (start === undefined) return base
    return { ...base, screen: () => deps.readers.read(slotId, (since) => {
      const read = deps.api.slots.readScreen(slotId, { since: since ?? start })
      // The paint starts by sending the cursor home. Without it what came since is not the screen.
      return since !== undefined || read.data.includes(HOME) ? read : deps.api.slots.readScreen(slotId)
    }) }
  }
  try {
    if (typeof from === 'number') {
      const seen = seenOf(await conductor.detect!(ctxOf(from)))
      if (seen !== 'unread') return { seen }
      deps.readers.drop(slotId)
    }
    return { seen: seenOf(await conductor.detect!(ctxOf())) }
  } catch (e) {
    deps.api.log(`pausa: detect de ${slotId} falhou: ${(e as Error).message}`)
    return { seen: 'unread' }
  } finally {
    // Each pane is looked at once or twice in its life: its terminal does not stay.
    deps.readers.drop(slotId)
  }
}
