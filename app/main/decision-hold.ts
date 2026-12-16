// The app's side of a decision only the person can take (src/daemon/door/decision.ts): a hold taken on the connection to tetherd
// before the question shows, under which no agent acts on this machine, and dropped when she answered. It lives as long as that
// connection: once it closed, the hold is dead for good (a reconnection does not bring it back), and the question must not count.
import { randomUUID } from 'node:crypto'
import type { DaemonClient } from '../../src/daemon/client.ts'

export interface DecisionHold {
  /** It stood from the moment it was taken until now. */
  live(): boolean
  /** Idempotent, never throws. */
  release(): void
}

export interface DecisionGuard {
  /** Rejects when tetherd is away, does not know the request, refuses it, or does not answer in time: no question then. */
  hold(): Promise<DecisionHold>
}

/** What it uses of the connection. */
export type HoldClient = Pick<DaemonClient, 'request'> & { once(event: 'close', listener: () => void): unknown; off(event: 'close', listener: () => void): unknown }

/** Over tetherd's own deadline (DECISION_SETTLE_MS): only one that hangs gets here. */
export const HOLD_ANSWER_MS = 15_000

export function decisionGuard(daemon: () => HoldClient | undefined, answerMs = HOLD_ANSWER_MS): DecisionGuard {
  return {
    async hold() {
      const client = daemon()
      if (!client) throw new Error('sem conexão com o tetherd')
      const hold = randomUUID()
      let live = true
      const lost = (): void => { live = false }
      const release = (): void => {
        client.off('close', lost)
        if (!live) return
        live = false
        client.request({ t: 'decision-release', hold }).catch(() => {}) // closed meanwhile: it went with the connection
      }
      client.once('close', lost)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          client.request({ t: 'decision-hold', hold }),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('o tetherd não respondeu a tempo')), answerMs) }),
        ])
      } catch (e) {
        release() // it may still be opening there
        throw e
      } finally { clearTimeout(timer) }
      return { live: () => live, release }
    },
  }
}
