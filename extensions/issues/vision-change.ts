// The mark of a vision changed by an agent that is not whom the issue is for: who, when, why and how it was, kept in the front
// matter until the vision's owner (the person always, or the agent in `to`) has seen it, changes the vision or puts it back. Pure:
// a refusal throws and nothing is written.
import { oneLine } from '../../app/shared/records/ids.ts'
import { cut, entryOf, IssueError, longText, personsPower, touched, USER, type IssueResult, type Stamp } from './rules.ts'
import type { Issue, VisionChange } from './schema.ts'
import { isBlankVision, same } from './vision-acts.ts'
import { readVision, swapVisionText, visionText, type Vision } from './vision-rules.ts'
import { issueNo } from './words.ts'

/** The same phrase, topics and other paragraphs, however they are written (a label by position, line ends, blank lines). */
function sameVision(a: Vision | undefined, b: Vision | undefined): boolean {
  if (a === undefined || b === undefined || isBlankVision(a) || isBlankVision(b)) return isBlankVision(a) && isBlankVision(b)
  return a.phrase === b.phrase && same(a.rest, b.rest) && a.topics.length === b.topics.length && a.topics.every((t, i) => t.id === b.topics[i]!.id && same(t.text, b.topics[i]!.text))
}

const ownsVision = (issue: Pick<Issue, 'to'>, stamp: Stamp): boolean => personsPower(stamp) || stamp.by === issue.to

/** The issue with that mark, or without one. */
export function withVisionChange(issue: Issue, change: VisionChange | undefined): Issue {
  if (change === issue.visionChange) return issue
  const { visionChange: _was, ...rest } = issue
  return change ? { ...rest, visionChange: change } : rest
}

/**
 * The mark after the description goes from `before` to `after`. `issue` is as it was before the act: the vision belongs to whom it
 * was for. Changes in a row keep the first "before", the last one its owner saw; back to that text, there is nothing to see.
 */
export function visionChangeAfter(issue: Issue, before: string, after: string, why: string | undefined, stamp: Stamp): VisionChange | undefined {
  const [was, now, old] = [readVision(before), readVision(after), issue.visionChange]
  if (sameVision(was, now)) return old
  if (ownsVision(issue, stamp)) return undefined
  // Writing the first vision changes nobody's; one written over a removal still to be seen does.
  if (old === undefined && isBlankVision(was)) return undefined
  const reason = longText(why, 'why')
  if (reason === undefined) throw new IssueError('no-reason', `set: falta why: a visão da ${issueNo(issue.number)} é de ${issue.toName}, e quem muda a visão de outro diz por quê; repita com why (uma frase: o que mudou o rumo). Nada foi gravado.`)
  const first = old?.before ?? visionText(before)!
  return sameVision(readVision(first), now) ? undefined : { by: stamp.by, byName: stamp.byName, at: stamp.at, why: reason, before: first }
}

function wantOwner(issue: Issue, stamp: Stamp): void {
  if (!ownsVision(issue, stamp)) throw new IssueError('not-to', `a visão da ${issueNo(issue.number)} é de ${issue.toName}: só ${issue.to === USER ? 'a pessoa' : 'a pessoa ou esse agente'} diz que viu a mudança ou a volta como estava. Nada foi gravado.`)
}

/** The act is about the change its author was looking at (`at`): one made since then is not settled unseen. */
function wantSame(issue: Issue, change: VisionChange, at: string): void {
  if (Date.parse(change.at) !== Date.parse(at)) throw new IssueError('vision-changed-again', `a visão da ${issueNo(issue.number)} mudou de novo, por ${change.byName}, depois da mudança que estava na tela; veja a nova e repita. Nada foi gravado.`)
}

/** The owner of the vision has seen the change made `at`: the mark goes. With no mark nothing happens. */
export function seeVisionChange(issue: Issue, at: string, stamp: Stamp): IssueResult {
  wantOwner(issue, stamp)
  if (issue.visionChange === undefined) return { issue, entries: [] }
  wantSame(issue, issue.visionChange, at)
  return { issue: { ...withVisionChange(issue, undefined), ...touched(stamp) }, entries: [entryOf(stamp, 'seen', 'viu a mudança da visão')] }
}

/** Puts the vision back as it was before the change made `at`, in the description as it is now; the rest of it stays. */
export function restoreVision(issue: Issue, description: string, at: string, stamp: Stamp): IssueResult & { description: string } {
  wantOwner(issue, stamp)
  const change = issue.visionChange
  if (change === undefined) throw new IssueError('bad-state', `a visão da ${issueNo(issue.number)} não tem mudança por ver, então não há texto de antes para voltar. Nada foi gravado.`)
  wantSame(issue, change, at)
  return {
    issue: { ...withVisionChange(issue, undefined), ...touched(stamp) }, description: swapVisionText(description, change.before),
    entries: [entryOf(stamp, 'describe', 'voltou a visão como estava')],
  }
}

const WHY_MAX = 300

/** What a read says of the mark, after the vision. `full`: the whole reason, the text of before and the exact moment, which names the change to who puts it back. */
export function visionChangeLines(change: VisionChange | undefined, toName: string, full = false): string[] {
  if (change === undefined) return []
  return [
    `Visão mudada por ${change.byName} em ${change.at.slice(0, 16).replace('T', ' ')}: ${full ? change.why : cut(oneLine(change.why), WHY_MAX)} (${toName} ainda não viu a mudança)`,
    ...full ? [`Momento exato da mudança (at): ${change.at}`, 'Como a visão era antes:', ...change.before.split(/\r?\n/).map((l) => (l.trim() === '' ? '' : `  ${l}`))] : [],
  ]
}
