// Telling the agents: what an act recorded that its owner, or the agent it is for, must know (`noticesOf` says who and in what
// words) goes straight to their panes, from the tether. An agent has at most one notice of ours waiting: while the last one is
// still in the queue, it is taken back and goes again with the new lines under the old ones; a notice never goes past
// NOTICE_LINES_MAX lines: the older ones become one line that only counts them. Telling never holds nor fails the
// act that caused it. The lines that wait are kept in memory: after a restart the delivery still has its notice, and the next
// one goes apart.
import { createKeyedQueue } from '../../../app/shared/records/keyed-queue.ts'
import type { DeliveryAbout, DeliveryMessage, DoorDelivery } from '../../../src/daemon/door/types.ts'
import { noticesOf, type NoticeFacts } from '../rules.ts'
import type { ActivityEntry, Issue } from '../schema.ts'
import { issueNo, issueThe } from '../words.ts'

export type DeliveryPort = Pick<DoorDelivery, 'deliver' | 'pending' | 'cancel'>

const FROM_TETHER: DeliveryMessage['from'] = { name: 'tether', id: 'tether', role: 'system' }

type About = Pick<Issue, 'id' | 'number'>

export interface Notifier {
  /** Sends what `entries` mean to others; `issue` is as the act left it. Returns at once. */
  tell(issue: Issue, entries: readonly ActivityEntry[], facts?: NoticeFacts): void
  /** Sends these lines, about one issue or several, to one agent, under the same rule of one waiting notice; resolves once they were handed to the delivery, or failed. */
  say(slot: string, lines: readonly string[], about: About | readonly About[]): Promise<void>
  /** The delivery refused the last lines of this agent: they are only in memory, and go with the next ones. */
  owes(slot: string): boolean
  /** Resolves when everything told so far was handed to the delivery, or failed. */
  settled(): Promise<void>
}

/** The most lines one notice carries, the line that counts the older ones included. */
export const NOTICE_LINES_MAX = 20

/** Lines an agent has not got yet: in the delivery's queue under `receipt`, or (no receipt) left by a delivery that failed. `dropped`: changes that came before `lines` and were folded into one line. */
/** `issues` are the ids its lines are of: a notice that waited may join several. */
interface Waiting { receipt?: string; lines: string[]; dropped: number; issues: ReadonlySet<string> }

/** What a message of an issue (or of an item of it) is about, and the verb that reads it. */
export const aboutIssue = (id: string, item?: string): DeliveryAbout =>
  ({ kind: 'issue', id, open: { ns: 'issues', verb: 'read', args: { issue: id, ...(item === undefined ? {} : { item }) } } })

const droppedLine = (n: number): string => `+${n} mudanças antes; leia a issue`

/** The lines to send once the new ones join the old, folding the oldest into the count when there are too many. */
function joined(old: Waiting | undefined, fresh: readonly string[], issues: readonly string[]): Waiting {
  let lines = [...old?.lines ?? [], ...fresh]
  let dropped = old?.dropped ?? 0
  if (lines.length + (dropped > 0 ? 1 : 0) > NOTICE_LINES_MAX) {
    const keep = NOTICE_LINES_MAX - 1
    dropped += lines.length - keep
    lines = lines.slice(-keep)
  }
  return { lines, dropped, issues: new Set([...old?.issues ?? [], ...issues]) }
}

export function createNotifier(delivery: DeliveryPort, log: (msg: string) => void): Notifier {
  const waiting = new Map<string, Waiting>()
  const queue = createKeyedQueue()
  const running = new Set<Promise<void>>()

  /** What to send again with the new lines; nothing when the agent already got it. */
  function takeBack(slot: string): Waiting | undefined {
    const w = waiting.get(slot)
    if (!w) return undefined
    const still = w.receipt === undefined || (delivery.pending(slot).some((r) => r.id === w.receipt) && delivery.cancel(w.receipt))
    waiting.delete(slot)
    return still ? w : undefined
  }

  function say(slot: string, lines: readonly string[], about: About | readonly About[]): Promise<void> {
    const run = queue(slot, () => send(slot, lines, Array.isArray(about) ? about as readonly About[] : [about as About]))
    running.add(run)
    void run.finally(() => running.delete(run))
    return run
  }

  async function send(slot: string, fresh: readonly string[], issues: readonly About[]): Promise<void> {
    const ids = issues.map((i) => i.id)
    const ofIt = (): string => (issues.length === 1 ? `da ${issues[0]!.number > 0 ? `${issueNo(issues[0]!.number)} (${ids[0]})` : issueThe(issues[0]!)}` : `de ${issues.length} issues`)
    let all = joined(undefined, fresh, ids)
    try {
      all = joined(takeBack(slot), fresh, ids)
      const body = [...all.dropped > 0 ? [droppedLine(all.dropped)] : [], ...all.lines].join('\n')
      const receipt = await delivery.deliver(slot, { kind: 'notice', from: FROM_TETHER, body, ...(all.issues.size === 1 ? { about: aboutIssue([...all.issues][0]!) } : {}) })
      if (receipt.state === 'queued') waiting.set(slot, { ...all, receipt: receipt.id })
      else if (receipt.state === 'dropped') log(`issues: o aviso ${ofIt()} não chegou ao painel ${slot}: ele não existe mais`)
    } catch (e) {
      waiting.set(slot, all)
      log(`issues: o aviso ${ofIt()} ao painel ${slot} falhou: ${(e as Error | null)?.message ?? String(e)}; as linhas vão com o próximo aviso dele`)
    }
  }

  return {
    tell(issue, entries, facts) {
      const perSlot = new Map<string, string[]>()
      for (const { slot, line } of noticesOf(issue, entries, facts)) perSlot.set(slot, [...perSlot.get(slot) ?? [], line])
      for (const [slot, lines] of perSlot) void say(slot, lines, issue)
    },
    say,
    owes: (slot) => { const w = waiting.get(slot); return w !== undefined && w.receipt === undefined },
    async settled() { while (running.size > 0) await Promise.all(running) },
  }
}
