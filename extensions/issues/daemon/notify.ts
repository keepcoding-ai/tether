// Telling the agents: what an act recorded that its owner, or the agent it is for, must know (`noticesOf` says who and in what
// words) goes straight to their panes, from the tether. An agent has at most one notice of ours waiting: while the last one is
// still in the queue, it is taken back and goes again with the new lines under the old ones. Telling never holds nor fails the
// act that caused it. The lines that wait are kept in memory: after a restart the delivery still has its notice, and the next
// one goes apart.
import { createKeyedQueue } from '../../../app/shared/records/keyed-queue.ts'
import type { DeliveryMessage, DoorDelivery } from '../../../src/daemon/door/types.ts'
import { noticesOf } from '../rules.ts'
import type { ActivityEntry, Issue } from '../schema.ts'

export type DeliveryPort = Pick<DoorDelivery, 'deliver' | 'pending' | 'cancel'>

const FROM_TETHER: DeliveryMessage['from'] = { name: 'tether', id: 'tether', role: 'system' }

export interface Notifier {
  /** Sends what `entries` mean to others; `issue` is as the act left it. Returns at once. */
  tell(issue: Issue, entries: readonly ActivityEntry[]): void
  /** Resolves when everything told so far was handed to the delivery, or failed. */
  settled(): Promise<void>
}

/** Lines an agent has not got yet: in the delivery's queue under `receipt`, or (no receipt) left by a delivery that failed. */
interface Waiting { receipt?: string; lines: string[] }

export function createNotifier(delivery: DeliveryPort, log: (msg: string) => void): Notifier {
  const waiting = new Map<string, Waiting>()
  const queue = createKeyedQueue()
  const running = new Set<Promise<void>>()

  /** The lines to send again with the new ones; none when the agent already got them. */
  function takeBack(slot: string): string[] {
    const w = waiting.get(slot)
    if (!w) return []
    const still = w.receipt === undefined || (delivery.pending(slot).some((r) => r.id === w.receipt) && delivery.cancel(w.receipt))
    waiting.delete(slot)
    return still ? w.lines : []
  }

  async function send(slot: string, fresh: string[], issue: Issue): Promise<void> {
    let lines = fresh
    try {
      lines = [...takeBack(slot), ...fresh]
      const receipt = await delivery.deliver(slot, { kind: 'notice', from: FROM_TETHER, body: lines.join('\n') })
      if (receipt.state === 'queued') waiting.set(slot, { receipt: receipt.id, lines })
      else if (receipt.state === 'dropped') log(`issues: o aviso da issue#${issue.number} (${issue.id}) não chegou ao painel ${slot}: ele não existe mais`)
    } catch (e) {
      waiting.set(slot, { lines })
      log(`issues: o aviso da issue#${issue.number} (${issue.id}) ao painel ${slot} falhou: ${(e as Error | null)?.message ?? String(e)}; as linhas vão com o próximo aviso dele`)
    }
  }

  return {
    tell(issue, entries) {
      const perSlot = new Map<string, string[]>()
      for (const { slot, line } of noticesOf(issue, entries)) perSlot.set(slot, [...perSlot.get(slot) ?? [], line])
      for (const [slot, lines] of perSlot) {
        const run = queue(slot, () => send(slot, lines, issue))
        running.add(run)
        void run.finally(() => running.delete(run))
      }
    },
    async settled() { while (running.size > 0) await Promise.all(running) },
  }
}
