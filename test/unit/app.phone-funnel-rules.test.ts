// The rows of a cut in the phone's funnel (app/renderer/phone-funnel-rules.ts): without a cut by state, who waits is listed,
// up to FEW_MAX, so that a label and a row reach it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  type AgentFacts, chatFacets, chatItems, cutTitle, FEW_MAX, type FunnelFacet, type FunnelItem, funnelView, sortItems, STATE, STEP,
} from '../../app/renderer/phone-funnel-rules.ts'

const FACETS: readonly FunnelFacet[] = [
  { id: STATE, title: 'Estado', options: [{ id: 'ask', label: 'Esperam você' }, { id: 'on', label: 'Ativas' }] },
  { id: 'label', title: 'Assunto', options: [{ id: 'x', label: 'X' }] },
]

/** 104 items of one label; the `waiting` that wait are the oldest and come last as given. */
const labelled = (waiting: number): FunnelItem[] => sortItems(Array.from({ length: 104 }, (_, i): FunnelItem => {
  const waits = i >= 104 - waiting
  return {
    id: `${i}`, name: `item ${i}`, sub: '', count: waits ? 1 : 0, at: 1000 - i, ...(waits ? { waiting: true } : {}),
    tags: { [STATE]: [waits ? 'ask' : 'on'], label: ['x'] },
  }
}))

const cut = (items: readonly FunnelItem[], cuts: Record<string, string>, limit: number = STEP) => {
  const view = funnelView(items, FACETS, { cuts, query: '', pins: [], limit })
  assert.ok(view.kind === 'cut')
  return view
}

test('a cut by label lists all who wait, first, though they are the oldest', () => {
  const view = cut(labelled(7), { label: 'x' })
  assert.equal(view.total, 104)
  assert.deepEqual(view.rows.map(x => x.id), ['97', '98', '99', '100', '101', '102', '103'])
  assert.ok(view.rows.every(x => x.waiting))
})

test('past FEW_MAX who wait, FEW_MAX rows; the groups and "more" do not change', () => {
  const view = cut(labelled(14), { label: 'x' })
  assert.equal(view.rows.length, FEW_MAX)
  assert.ok(view.rows.every(x => x.waiting))
  assert.deepEqual(view.groups.map(g => g.title), ['Estado'])
  assert.equal(view.more, false)
})

test('a larger limit still counts, and with few who wait the cut shows STEP', () => {
  assert.equal(cut(labelled(7), { label: 'x' }, 15).rows.length, 15)
  assert.equal(cut(labelled(2), { label: 'x' }).rows.length, STEP)
})

test('a cut by state shows STEP rows, or what was asked', () => {
  assert.equal(cut(labelled(14), { [STATE]: 'ask' }).rows.length, STEP)
  assert.equal(cut(labelled(14), { label: 'x', [STATE]: 'ask' }).rows.length, STEP)
  assert.equal(cut(labelled(14), { [STATE]: 'ask' }, 10).rows.length, 10)
})

test('the title says who waits comes first, only without a cut by state', () => {
  assert.equal(cutTitle(cut(labelled(7), { label: 'x' })), 'Primeiro quem espera você · 7 de 104')
  assert.equal(cutTitle(cut(labelled(0), { label: 'x' })), 'Os 5 mais recentes de 104')
  assert.equal(cutTitle(cut(labelled(14), { [STATE]: 'ask' })), 'Os 5 mais recentes de 14')
})

test('chats: an agent that waits is among the rows of its label', () => {
  const labels = [{ id: 'x', name: 'X', color: '#000' }]
  const now = Date.UTC(2026, 0, 15)
  const agent = (id: string, more: Partial<AgentFacts>): AgentFacts => ({ id, name: id, labels: ['x'], at: now - 1000, ...more })
  const agents = [
    ...Array.from({ length: 20 }, (_, i) => agent(`idle ${i}`, {})),
    ...Array.from({ length: 7 }, (_, i) => agent(`waits ${i}`, { attention: 'waiting', at: now - 30 * 86_400_000 })),
  ]
  const view = funnelView(chatItems(agents, [], labels, [], now), chatFacets(labels), { cuts: { label: 'x' }, query: '', pins: [], limit: STEP })
  assert.ok(view.kind === 'cut')
  assert.equal(view.rows.length, 7)
  assert.deepEqual(view.rows.map(x => x.ref).sort(), agents.slice(20).map(a => a.id))
})
