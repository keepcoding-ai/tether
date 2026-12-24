// Documents and events for the issue screen's tests, made by the daemon's own rules (no copy of them): an act runs through
// item-rules / plan-rules, and the event is built the way the daemon builds it (summary after the act, the changed items, the
// removed ids), so what the screen applies is what the daemon really sends.
import { applyItem, askQuestion, addDeliverables, approve, deliver, passCheck, resolveQuestion, returnDeliverable } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import type { ActResult } from '../../extensions/issues/plan-rules.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import { closeIssue, openIssue, setIssue, summaryOf, type IssuePatch, type Stamp } from '../../extensions/issues/rules.ts'
import { emptyItems, type Issue, type IssueDocument, type IssueEvent, type ItemArgs, type ItemsDoc } from '../../extensions/issues/schema.ts'
import { blocking, planOf } from './issues-hold-fixture.ts'

export const ISSUE_ID = 'i_abc1234'
export const PERSON = { id: 'user', name: 'Guga' }
export const ANA = { id: 'a1', name: 'ana' }
const BASE = Date.parse('2026-12-12T10:00:00.000Z')

/** A stamp `n` minutes after the scene's start. */
export const stampOf = (n: number, by: { id: string; name: string } = ANA): Stamp => ({ by: by.id, byName: by.name, at: new Date(BASE + n * 60_000).toISOString() })

/**
 * The document with every check of `item` passed, as a delivery takes it. Written straight into it: a deliverable born with no
 * passlist gets one check numbered apart from the document's counter, so the ids a test names stay the ones of its items.
 */
function passed(doc: ItemsDoc, item: string, s: Stamp): ItemsDoc {
  const mark = { at: s.at, by: s.by, byName: s.byName }
  return {
    ...doc,
    deliverables: doc.deliverables.map((d) => (d.id !== item ? d : {
      ...d, passlist: (d.passlist.length > 0 ? d.passlist : [{ id: `c900${d.id.slice(1)}`, text: 'confira' }]).map((c) => ({ ...c, passed: mark })),
    })),
  }
}

/** The issue and its items as the daemon holds them, and the acts that move them. */
export class Scene {
  issue: Issue
  items: ItemsDoc
  description = ''
  /** The files in the issue's folder, which the reading lists. */
  attachments: IssueDocument['attachments']
  private clock = 1

  constructor(outline = '', o: { to?: { id: string; name: string }; owner?: { id: string; name: string } | null } = {}) {
    const first = stampOf(0)
    this.issue = openIssue({ id: ISSUE_ID, number: 1, title: 'Levantar a planta', person: PERSON, ...(o.owner === null ? {} : { owner: o.owner ?? ANA }), ...(o.to ? { to: o.to } : {}) }, first).issue
    if (o.owner === null) { delete this.issue.owner; delete this.issue.ownerName }
    this.items = emptyItems(first)
    if (outline) this.items = planOf(this.items, outline, first)
  }

  stamp(by = ANA): Stamp { return stampOf(this.clock++, by) }

  /** The document as `read` answers it. */
  document(): IssueDocument {
    const { rev, questions, plan, yours, deliverables, workflow, dev, used } = this.items
    return {
      summary: summaryOf(this.issue, this.items, derivePlan(plan)), description: this.description, rev, questions, plan, yours, deliverables,
      ...(workflow?.length ? { workflow } : {}), ...(dev?.length ? { dev } : {}), ...(used?.length ? { used } : {}), ...(this.attachments ? { attachments: this.attachments } : {}),
    }
  }

  /** An act on the items; the event is what the daemon would emit. */
  act(run: (doc: ItemsDoc, stamp: Stamp) => ActResult, by = ANA): IssueEvent {
    const r = run(this.items, this.stamp(by))
    this.items = r.doc
    return {
      id: ISSUE_ID, rev: this.items.rev, summary: summaryOf(this.issue, this.items, derivePlan(this.items.plan)),
      ...(r.changed.length > 0 ? { items: r.changed } : {}), ...(r.removed.length > 0 ? { removed: r.removed } : {}),
    }
  }

  item(args: ItemArgs, by = ANA): IssueEvent { return this.act((d, s) => applyItem(d, args, s), by) }
  /** Blocks one step, with an impediment. */
  block(id: string, reason?: string): IssueEvent { return this.item(blocking(id, reason)) }
  outline(text: string, under?: string): IssueEvent { return this.act((d, s) => applyOutline(d, { outline: text, ...(under ? { under } : {}) }, s)) }
  ask(question: string): IssueEvent { return this.act((d, s) => askQuestion(d, { question }, s)) }
  resolve(item: string, answer?: string): IssueEvent { return this.act((d, s) => resolveQuestion(d, { item, ...(answer ? { answer } : {}) }, s), PERSON) }
  deliverables(...texts: { text: string; description?: string; passlist?: string[]; milestone?: string }[]): IssueEvent { return this.act((d, s) => addDeliverables(d, texts, s)) }
  /** The agent ran one check of a passlist and the piece held (or, `passed: false`, takes the mark off). */
  pass(check: string, passed = true): IssueEvent { return this.act((d, s) => passCheck(d, { check, passed }, s)) }
  /** The deliverable as the reading of an old file leaves it: delivered or approved, its checks without a mark. */
  unmark(item: string): void { this.items = { ...this.items, deliverables: this.items.deliverables.map((d) => (d.id !== item ? d : { ...d, passlist: d.passlist.map(({ id, text }) => ({ id, text })) })) } }
  /** `file`: the attachment to look at, as `deliver` takes it. */
  deliver(item: string, file?: string): IssueEvent { return this.act((d, s) => deliver(passed(d, item, s), { item, ...(file ? { file } : {}) }, s)) }
  approve(...items: string[]): IssueEvent { return this.act((d, s) => approve(d, { items }, s, this.issue.to), PERSON) }
  returnIt(item: string, note: string): IssueEvent { return this.act((d, s) => returnDeliverable(d, { item, note }, s, this.issue.to), PERSON) }

  /** An act on ISSUE.md only: `rev` does not move. */
  set(patch: IssuePatch, by = PERSON): IssueEvent {
    const r = setIssue(this.issue, patch, this.stamp(by))
    this.issue = r.issue
    if (patch.description) this.description = 'novo corpo'
    return this.issueEvent(patch.description ? { description: true } : {})
  }

  close(): IssueEvent {
    this.issue = closeIssue(this.issue, undefined, this.stamp(PERSON)).issue
    return this.issueEvent({})
  }

  private issueEvent(more: { description?: true }): IssueEvent {
    return { id: ISSUE_ID, rev: this.items.rev, summary: summaryOf(this.issue, this.items, derivePlan(this.items.plan)), ...more }
  }

  /** The event of an issue that no longer exists. */
  gone(): IssueEvent { return { id: ISSUE_ID, rev: this.items.rev } }
}

/** A plan of `milestones` groups with `leaves` leaves each, as an outline. */
export function bigOutline(milestones: number, leaves: number): string {
  const lines: string[] = []
  for (let m = 1; m <= milestones; m++) {
    lines.push(`Marco ${m}`)
    for (let l = 1; l <= leaves; l++) lines.push(`  Tarefa ${m}.${l}`)
  }
  return lines.join('\n')
}
