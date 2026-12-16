// The news of an issue: what was seen (kept, capped), when a change is news, the tab's mark and the flip's marks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNewsMemory, MOST_ISSUES, NEWS_KEY, type NewsStorage } from '../../extensions/issues/renderer/news-memory.ts'
import { flipMarks, flipMarksSig, hasNews } from '../../extensions/issues/renderer/news-rules.ts'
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

test('flip marks', () => {
  assert.deepEqual(flipMarks(true, 'channel', { unread: 3, toMe: 1 }), { issueDot: true, unread: 3, channelDot: true })
  assert.deepEqual(flipMarks(true, 'issue', { unread: 0, toMe: 0 }), { issueDot: false, unread: 0, channelDot: false })
  assert.deepEqual(flipMarks(false, 'channel', undefined), { issueDot: false, unread: 0, channelDot: false })
  assert.notEqual(flipMarksSig(flipMarks(true, 'channel', undefined)), flipMarksSig(flipMarks(false, 'channel', undefined)))
})
