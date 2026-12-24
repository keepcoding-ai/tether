// The plan view's own words (the rows of the accordion, mounted over the plan rig) are Portuguese in every state of an item; the same
// check as ext.issues-words.test.ts, in a file of its own because the two rigs each install their own `document`.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mount, type El } from './issues-plan-rig.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import type { PlanItem, PlanState } from '../../extensions/issues/schema.ts'

const ENGLISH = new Set(['needs-you', 'deliverables', 'plan', 'yours', 'planning', 'impeded', 'doing', 'presenting', 'closed', 'suspended', 'hibernated', 'planned', 'blocked', 'done', 'parked', 'state', 'owner', 'to', 'tags', 'tag', 'desk'])
const leaks = (texts: readonly string[]): string[] => texts.flatMap((t) => (t.toLowerCase().match(/[\p{L}][\p{L}-]*/gu) ?? []).filter((w) => ENGLISH.has(w)).map((w) => `${w} in “${t}”`))

describe('the plan view', () => {
  test('every state of an item, in a milestone, a group and a flat item, says Portuguese', () => {
    const AT = '2026-12-12T10:00:00.000Z'
    const item = (id: string, state: PlanState, parent?: string, more: Partial<PlanItem> = {}): PlanItem =>
      ({ id, text: `texto ${id}`, state, ...(parent ? { parent } : {}), at: AT, by: 'a1', byName: 'ana', updated: AT, ...more })
    const plan = [
      item('m1', 'planned'), item('m1a', 'done', 'm1'), item('m1b', 'doing', 'm1'), item('m1c', 'blocked', 'm1', { why: 'falta a chave' }), item('m1d', 'parked', 'm1'), item('m1e', 'planned', 'm1'),
      item('m2', 'planned'), item('m2a', 'done', 'm2'), item('m2b', 'done', 'm2'),
      item('m3', 'blocked'), item('m3a', 'blocked', 'm3'),
    ]
    const folds = Object.fromEntries(plan.map((p) => [p.id, true]))
    for (const light of [false, true]) {
      const r = mount({ folds })
      r.view.update(derivePlan(plan), [], light)
      const texts: string[] = []
      for (const e of r.root.all() as El[]) {
        if (e.title) texts.push(e.title)
        const aria = e.getAttribute('aria-label')
        if (aria) texts.push(aria)
        for (const n of e.nodes) if (typeof n === 'string') texts.push(n)
      }
      assert.ok(texts.join(' ').length > 50, 'the plan is drawn')
      assert.deepEqual(leaks(texts), [], light ? 'light' : 'wide')
    }
  })
})

