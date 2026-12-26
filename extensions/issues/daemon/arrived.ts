// What another machine did, told to the agents of this one: the same notices an act made here gives (`noticesOf`), one message for each
// agent whatever the number of issues and facts of the arrival. What is new, and that it is told once, is synced/news.ts's.
import { ownerHere } from '../away-rules.ts'
import { derivePlan } from '../plan-walk.ts'
import { approvalFacts, noticesOf, quoted, USER } from '../rules.ts'
import type { Issue } from '../schema.ts'
import { closedInUseWords, endedByLines, endedWords } from '../used-rules.ts'
import { issueRef, issueThe } from '../words.ts'
import type { HoldClock } from './hold-clock.ts'
import type { Notifier } from './notify.ts'
import { heldAnswer } from './ops.ts'
import type { ArrivedFacts, TellNews } from './synced/news.ts'

/** The lines each agent of this machine gets of one issue. */
function linesOf({ issue, doc, entries: all }: ArrivedFacts): { slot: string; line: string }[] {
  // An agent is only named by the machine it is on: another machine handing the issue over spoke of a pane of its own.
  const entries = all.filter((e) => e.act !== 'owner')
  if (entries.length === 0) return []
  const words = endedWords(endedByLines(doc, entries))
  const out = noticesOf(issue, entries, { ...approvalFacts(issue, doc, derivePlan(doc.plan)), ...(words ? { ended: words } : {}) })
  const owner = ownerHere(issue)
  const left = issue.closedAt !== undefined && entries.some((e) => e.act === 'close') ? closedInUseWords(doc) : undefined
  if (left && owner !== undefined && owner !== USER) out.push({ slot: owner, line: `${issueThe(issue)} ${quoted(issue.title)}: ${left} → issues_read ${JSON.stringify({ issue: issueRef(issue), section: 'used' })}` })
  return out
}

/** What telling needs: `owes` says whether the lines were left behind. */
export interface ArrivedPorts { notifier: Pick<Notifier, 'say' | 'owes'>; clock?: Pick<HoldClock, 'wake'> }

/** One agent's message: its lines and the issues they speak of, by id. */
interface Message { lines: string[]; issues: Map<string, Pick<Issue, 'id' | 'number'>> }

export const tellArrived = (ctx: ArrivedPorts): TellNews => async (facts) => {
  const slots = new Map<string, Message>()
  for (const f of facts) for (const { slot, line } of linesOf(f)) {
    const to: Message = slots.get(slot) ?? { lines: [], issues: new Map() }
    to.lines.push(line)
    to.issues.set(f.issue.id, f.issue)
    slots.set(slot, to)
  }
  const late = new Map<string, () => boolean>()
  await Promise.all([...slots].map(async ([slot, { lines, issues }]) => {
    await ctx.notifier.say(slot, lines, [...issues.values()])
    if (!ctx.notifier.owes(slot)) return
    for (const id of issues.keys()) { const other = late.get(id); late.set(id, () => ctx.notifier.owes(slot) || other?.() === true) }
  }))
  for (const { issue, doc, entries } of facts) if (heldAnswer(issue, doc, entries)) ctx.clock?.wake(ownerHere(issue)!)
  return late
}
