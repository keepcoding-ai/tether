// The context a conductor gets when the act is the person's own (her Direto, her "Interromper" in a conversation): no owner
// and no gate of command, only her presence. Every chunk is checked right before it goes (her draft in the box or her typing
// just now stops the rest, the Enter included: `with-user`) and written as the tether's, so it neither takes the pane nor
// counts as her typing. The owner's context is context.ts; this one serves the acts the person asks from a chat.
import type { KeyName, TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { ConductError, type ConductorContext, type ConductorTarget } from '../conductor-api.ts'
import type { ScreenReaders } from '../screen/index.ts'
import { chunksOf } from './context.ts'
import type { WriteChunk } from './guard.ts'

export type PersonContextApi = Pick<TetherDaemon, 'slots' | 'agents' | 'io' | 'home' | 'log'>

export interface PersonContextOptions {
  /** Everything typed is the answer to a permission card (the Direto's `answer`). */
  answer?: boolean
  /** The prefix of the conductor's log lines (`direto`, `interromper`...). */
  logAs?: string
  /** Asked before each write (its text; '' for keys), after its wait: a rejection stops it and everything after, the Enter included. */
  before?: (data: string) => Promise<void>
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function personContext(api: PersonContextApi, readers: ScreenReaders, target: ConductorTarget, opts: PersonContextOptions = {}): ConductorContext {
  const paneId = target.paneId
  const mark = opts.answer ? { answer: true } : undefined
  const free = (): void => {
    if (!api.slots.userFree(paneId)) throw new ConductError('with-user', 'a pessoa está digitando nesta guia; nada mais foi digitado')
  }
  const through = async (chunks: readonly WriteChunk[]): Promise<void> => {
    for (const chunk of chunks) {
      if ('waitMs' in chunk) { await sleep(chunk.waitMs); continue }
      if ('text' in chunk) { await opts.before?.(chunk.text); free(); await (mark ? api.slots.write(paneId, chunk.text, mark) : api.slots.write(paneId, chunk.text)); continue }
      const step = chunk.gapMs !== undefined && chunk.gapMs > 0 ? 1 : Math.max(1, chunk.keys.length)
      for (let i = 0; i < chunk.keys.length; i += step) {
        if (i > 0) await sleep(chunk.gapMs ?? 0)
        await opts.before?.('')
        free()
        const keys = chunk.keys.slice(i, i + step) as KeyName[]
        await (mark ? api.slots.keys(paneId, keys, mark) : api.slots.keys(paneId, keys))
      }
    }
  }
  const kind = target.slot?.kind
  const prefix = opts.logAs ?? 'pessoa'
  return {
    target,
    slot: () => api.slots.get(paneId),
    agent: kind && kind !== 'shell' ? api.agents.get(kind) : undefined,
    screen: () => readers.read(paneId, (since) => api.slots.readScreen(paneId, since === undefined ? undefined : { since })),
    write: (list) => through(chunksOf(list)),
    keys: (keys, o) => through([{ keys, ...(o?.gapMs !== undefined ? { gapMs: o.gapMs } : {}) }]),
    io: api.io,
    home: api.home,
    log: (m) => api.log(`${prefix} ${paneId}: ${m}`),
  }
}
