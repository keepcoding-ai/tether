// The news of an issue: what was seen (kept, capped), when a change is news, the tab's mark and the flip's marks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createNewsMemory, MOST_ISSUES, NEWS_KEY, type NewsStorage } from '../../extensions/issues/renderer/news-memory.ts'
import { FLIP_MARK, flipMarks, flipMarksSig, hasNews } from '../../extensions/issues/renderer/news-rules.ts'
import { issueTabView } from '../../extensions/issues/renderer/tabs.ts'

const store = (): NewsStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) } }
}

test('news memory: see keeps the latest and persists', () => {
  const st = store()
  const m = createNewsMemory(() => st)
  assert.equal(m.of('i1'), undefined)
  assert.equal(m.see('i1', '2026-12-01'), true)
  assert.equal(m.see('i1', '2026-11-01'), false)
  assert.equal(m.seeItem('i1', 'q1', '2026-12-02', '2026-12-01'), true)
  assert.deepEqual(createNewsMemory(() => st).of('i1'), { at: '2026-12-01', items: { q1: '2026-12-02' } })
})

test('news memory: cap keeps the most recent issues', () => {
  const st = store()
  const m = createNewsMemory(() => st)
  for (let i = 0; i < MOST_ISSUES + 5; i++) m.see(`i${i}`, '2026-12-01')
  const again = createNewsMemory(() => st)
  assert.equal(again.of('i0'), undefined)
  assert.ok(again.of(`i${MOST_ISSUES + 4}`))
  assert.equal(Object.keys(JSON.parse(st.data.get(NEWS_KEY)!)).length, MOST_ISSUES)
})

test('news memory: no storage or broken storage never throws; listeners hear', () => {
  const heard: string[] = []
  const m = createNewsMemory(() => ({ getItem: () => '{bad', setItem: () => { throw new Error('full') } }))
  m.onDidChange((i) => heard.push(i))
  assert.equal(m.see('i1', 'a'), true)
  assert.deepEqual(heard, ['i1'])
  assert.equal(createNewsMemory(() => undefined).see('x', 'a'), true)
})

test('news rules', () => {
  const s = { updated: '2026-12-02', updatedBy: 's_a' }
  assert.equal(hasNews(s, undefined, 'user'), false)
  assert.equal(hasNews(s, { at: '2026-12-01' }, 'user'), true)
  assert.equal(hasNews(s, { at: '2026-12-02' }, 'user'), false)
  assert.equal(hasNews({ ...s, updatedBy: 'user' }, { at: '2026-12-01' }, 'user'), false)
  assert.equal(hasNews({ updated: '2026-12-02' }, { at: '2026-12-01' }, 'user'), true)
  assert.equal(hasNews(undefined, { at: 'a' }, 'user'), false)
})

test('tab: unread sent with news; count rides along', () => {
  const base = { withYou: 0 }
  assert.equal(issueTabView('t', base, 'issue', false).marks, undefined)
  assert.deepEqual(issueTabView('t', base, 'issue', true).marks?.map((m) => m.kind), ['unread'])
  assert.deepEqual(issueTabView('t', { withYou: 2 }, 'issue', true).marks?.map((m) => m.kind), ['unread', 'count'])
  assert.deepEqual(issueTabView('t', { withYou: 2 }, 'issue').marks?.map((m) => m.kind), ['count'])
})

test('flip marks: only on the end she is not on; what waits or speaks to her is a dot, news a ring', () => {
  assert.deepEqual(flipMarks(true, 2, 'channel', { unread: 3, toMe: 1 }), { issue: 'waits' })
  assert.deepEqual(flipMarks(true, 0, 'channel', undefined), { issue: 'news' })
  assert.deepEqual(flipMarks(false, 0, 'channel', { unread: 3, toMe: 0 }), {})
  assert.deepEqual(flipMarks(true, 2, 'issue', { unread: 3, toMe: 1 }), { channel: 'toMe' })
  assert.deepEqual(flipMarks(true, 2, 'issue', { unread: 3, toMe: 0 }), { channel: 'unread' })
  assert.deepEqual(flipMarks(true, 2, 'issue', { unread: 0, toMe: 0 }), {})
  assert.deepEqual(Object.values(FLIP_MARK).map((m) => [m.dot, m.said]), [[true, 'com você'], [false, 'novidade'], [true, 'fala para você'], [false, 'falas novas']])
  assert.notEqual(flipMarksSig(flipMarks(true, 0, 'channel', undefined)), flipMarksSig(flipMarks(true, 1, 'channel', undefined)))
})

// ---- per item ----------------------------------------------------------------------------------

import { countNews, itemHasNews, itemsToSee, itemsWithNews, newsWord, type NewsItem } from '../../extensions/issues/renderer/news-rules.ts'
import { planRows } from '../../extensions/issues/renderer/plan-rows.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import type { PlanItem, PlanState } from '../../extensions/issues/schema.ts'

const it = (id: string, updated: string, by = 'a1'): NewsItem => ({ id, updated, by })

test('itemHasNews: other vs own, seen item, unseen item, never-seen issue', () => {
  const seen = { at: '2026-12-10', items: { q1: '2026-12-11' } }
  assert.equal(itemHasNews(it('q1', '2026-12-12'), seen, 'user'), true)
  assert.equal(itemHasNews(it('q1', '2026-12-12', 'user'), seen, 'user'), false)
  assert.equal(itemHasNews(it('q1', '2026-12-11'), seen, 'user'), false)
  assert.equal(itemHasNews(it('p2', '2026-12-10T01'), seen, 'user'), true, 'unseen item: compared to the issue')
  assert.equal(itemHasNews(it('p2', '2026-12-09'), seen, 'user'), false)
  assert.equal(itemHasNews(it('p2', '2026-12-12'), undefined, 'user'), false)
  assert.deepEqual([...itemsWithNews([it('q1', '2026-12-12'), it('p2', '2026-12-01')], seen, 'user')], ['q1'])
  assert.equal(itemsWithNews([it('q1', '2026-12-12')], undefined, 'user').size, 0)
})

test('news count and word', () => {
  assert.equal(countNews(['a', 'b', 'c'], new Set(['a', 'c', 'z'])), 2)
  assert.equal(newsWord(1), '1 novidade')
  assert.equal(newsWord(3), '3 novidades')
})

test('itemsToSee: shown are seen, hidden news is pinned, never-seen writes nothing', () => {
  const seen = { at: '2026-12-10', items: {} }
  const items = [it('a', '2026-12-12'), it('b', '2026-12-12'), it('c', '2026-12-01')]
  assert.deepEqual(itemsToSee(items, new Set(['a']), seen), { a: '2026-12-12', b: '2026-12-10' })
  assert.deepEqual(itemsToSee(items, new Set(['a']), undefined), {})
  const st = store()
  const m = createNewsMemory(() => st)
  m.see('i1', '2026-12-10')
  m.seeItems('i1', itemsToSee(items, new Set(['a']), m.of('i1')), '2026-12-12')
  m.see('i1', '2026-12-12')
  assert.deepEqual([...itemsWithNews(items, m.of('i1'), 'user')], ['b'], 'the summary advance does not swallow the hidden news')
})

const planWith = (...lines: string[]): PlanItem[] => lines.map((l) => {
  const [id, state, parent] = l.split(' ')
  return { id: id!, text: id!, state: state as PlanState, ...(parent ? { parent } : {}), at: 'x', by: 'a1', byName: 'ana', updated: 'x' }
})

test('plan rows: ring on the item; a folded milestone and group carry the dot', () => {
  const plan = planWith('p1 planned', 'p2 planned p1', 'p3 planned p1', 'p4 planned', 'p5 planned p4')
  const view = derivePlan(plan)
  const rows = planRows(view, {}, false, new Set(['p2'])).rows
  assert.equal(rows.find((r) => r.key === 'p1')!.kind, 'milestone')
  assert.equal(rows.find((r) => r.key === 'p1')!.news, true, 'folded milestone')
  assert.equal(rows.find((r) => r.key === 'p4')!.news, undefined)
  const open = planRows(view, { p1: true }, false, new Set(['p2'])).rows
  assert.equal(open.find((r) => r.key === 'p1')!.news, undefined, 'open milestone: only its own rows')
  assert.equal(open.find((r) => r.key === 'p2')!.news, true)
  assert.equal(open.find((r) => r.key === 'p3')!.news, undefined)
})

test('itemHasNews: the last author is updatedBy, falling back to by', () => {
  const seen = { at: '2026-12-10', items: {} }
  assert.equal(itemHasNews({ id: 'q1', updated: '2026-12-12', by: 'a1', updatedBy: 'user' }, seen, 'user'), false, 'the person edited an agent item')
  assert.equal(itemHasNews({ id: 'q1', updated: '2026-12-12', by: 'user', updatedBy: 'a1' }, seen, 'user'), true, 'an agent edited her item')
  assert.equal(itemHasNews({ id: 'q1', updated: '2026-12-12', by: 'user' }, seen, 'user'), false, 'old file: by')
})

test('hasNews: an issue-only change by the person is no news; by an agent it is', () => {
  const seen = { at: '2026-12-10' }
  assert.equal(hasNews({ updated: '2026-12-11', updatedBy: 'user' }, seen, 'user'), false)
  assert.equal(hasNews({ updated: '2026-12-11', updatedBy: 'a1' }, seen, 'user'), true)
  assert.equal(hasNews({ updated: '2026-12-11' }, seen, 'user'), true)
})

test('news rules: attachments are items keyed apart; flashArrivals takes the new ones of this list only', async () => {
  const { itemsWithNews, newsItemsOf, flashArrivals, newsMoves } = await import('../../extensions/issues/renderer/news-rules.ts')
  const doc = { questions: [], plan: [], yours: [], deliverables: [], attachments: [{ name: 'a.md', size: 1, at: '2026-12-02', by: 'a1' }, { name: 'b.md', size: 1, at: '2026-12-02', by: 'user' }, { name: 'c.md', size: 1, at: '2026-12-02' }] }
  assert.deepEqual(newsItemsOf(doc).map((i) => i.id), ['file:a.md', 'file:b.md', 'file:c.md'])
  assert.deepEqual([...itemsWithNews(newsItemsOf(doc), { at: '2026-12-01', items: {} }, 'user')], ['file:a.md', 'file:c.md'])
  const flash = new Set(['x'])
  flashArrivals(flash, new Set(['q1']), new Set(['q1', 'q2', 'p1']), (id) => id[0] === 'q')
  assert.deepEqual([...flash], ['q2'])
  assert.deepEqual(newsMoves(new Set(['a', 'b']), new Set(['b', 'c'])).sort(), ['a', 'c'])
})

test('css: `is-nw` is the modal base, so only new-issue.css selects it (and the folder window, by `dialog.is-nw.is-fo`)', () => {
  const dir = new URL('../../extensions/issues/renderer/', import.meta.url)
  const stray = readdirSync(dir).filter((f) => f.endsWith('.css') && f !== 'new-issue.css').flatMap((f) =>
    [...readFileSync(new URL(f, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/[^{};]+(?=\{)/g)]
      .flatMap((m) => m[0].split(',')).map((s) => s.trim()).filter((s) => /\.is-nw(?![\w-])/.test(s) && s !== 'dialog.is-nw.is-fo'))
  assert.deepEqual(stray, [])
})
