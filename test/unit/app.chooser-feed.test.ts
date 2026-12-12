// What the chooser's sources answer to the typed text (app/renderer/chooser-feed.ts): the query reaches `items`; a late
// answer of an old query is dropped and the rows stay until the new one comes; a burst of typing asks once; a failing
// source lists nothing with the cause; dispose leaves no timer.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { QUERY_WAIT_MS, SourceFeed, type FeedEntry, type FeedSource } from '../../app/renderer/chooser-feed.ts'
import type { ChooserSourceItem } from '../../app/renderer/chooser-types.ts'

const row = (id: string): ChooserSourceItem => ({ id, name: id, hint: '', icon: 'flag', section: { label: 'Issues', icon: 'flag' } })

function harness() {
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let next = 1
  const log = { settled: 0, errors: [] as string[] }
  const feed = new SourceFeed({
    settle: () => { log.settled++ },
    report: (scope, query, err) => { log.errors.push(`${scope}|${query}|${err instanceof Error ? err.message : String(err)}`) },
    schedule: (fn, ms) => { const h = next++; timers.set(h, { fn, ms }); return h },
    cancel: h => { timers.delete(h as number) },
  })
  const fire = () => { const all = [...timers.entries()]; timers.clear(); for (const [, t] of all) t.fn() }
  return { feed, timers, log, fire }
}
const ids = (rows: { id: string }[]) => rows.map(r => r.id)
const deferred = <T>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const tick = () => new Promise<void>(r => setImmediate(r))

describe('a source answering at once', () => {
  test('gets the typed text at every read; a source that ignores it is unchanged', () => {
    const h = harness()
    const seen: (string | undefined)[] = []
    const fixed: FeedSource = { items: () => [row('a')] }
    const asking: FeedSource = { items: q => { seen.push(q); return [row(`q:${q}`)] } }
    const entries: FeedEntry[] = [{ scope: 'file', source: fixed }, { scope: 'issue', source: asking }]
    assert.deepEqual(ids(h.feed.read(entries, 'oi')), ['src:file:a', 'src:issue:q:oi'])
    assert.deepEqual(ids(h.feed.read(entries, 'oi!')), ['src:file:a', 'src:issue:q:oi!'])
    assert.deepEqual(seen, ['oi', 'oi!'])
    assert.equal(h.timers.size, 0)
    assert.equal(h.log.settled, 0)
  })

  test('a source that throws lists nothing and the console names scope, text and cause', () => {
    const h = harness()
    const bad: FeedSource = { items: () => { throw new Error('daemon fora') } }
    assert.deepEqual(h.feed.read([{ scope: 'issue', source: bad }], 'x'), [])
    assert.deepEqual(h.log.errors, ['issue|x|daemon fora'])
  })
})

describe('a remote source', () => {
  test('a burst of typing asks once, after the quiet; nothing is asked before', async () => {
    const h = harness()
    const asked: string[] = []
    const src: FeedSource = { remote: true, items: q => { asked.push(q!); return Promise.resolve([row(`r:${q}`)]) } }
    const e: FeedEntry[] = [{ scope: 'issue', source: src }]
    for (const q of ['a', 'ab', 'abc']) assert.deepEqual(h.feed.read(e, q), [])
    assert.equal(h.timers.size, 1, 'one plan, moved to the newest text')
    assert.equal([...h.timers.values()][0]!.ms, QUERY_WAIT_MS)
    assert.deepEqual(asked, [])
    h.fire()
    assert.deepEqual(asked, ['abc'])
    await tick()
    assert.equal(h.log.settled, 1)
    assert.deepEqual(ids(h.feed.read(e, 'abc')), ['src:issue:r:abc'])
    assert.deepEqual(asked, ['abc'], 'drawing again does not ask again')
    assert.equal(h.timers.size, 0)
  })

  test('the answer of an old text never replaces the new one; the rows stay meanwhile', async () => {
    const h = harness()
    const calls = new Map<string, ReturnType<typeof deferred<readonly ChooserSourceItem[]>>>()
    const src: FeedSource = { remote: true, items: q => { const d = deferred<readonly ChooserSourceItem[]>(); calls.set(q!, d); return d.promise } }
    const e: FeedEntry[] = [{ scope: 'issue', source: src }]
    h.feed.read(e, 'a'); h.fire()
    calls.get('a')!.resolve([row('A')]); await tick()
    assert.deepEqual(ids(h.feed.read(e, 'a')), ['src:issue:A'])
    // the text changes to "ab": the rows of "a" stay on screen (no blink) until "ab" is answered
    assert.deepEqual(ids(h.feed.read(e, 'ab')), ['src:issue:A'])
    h.fire()
    // and changes again to "abc" while "ab" is in flight
    assert.deepEqual(ids(h.feed.read(e, 'abc')), ['src:issue:A'])
    h.fire()
    const settledBefore = h.log.settled
    calls.get('abc')!.resolve([row('ABC')]); await tick()
    calls.get('ab')!.resolve([row('AB')]); await tick() // late: dropped
    assert.equal(h.log.settled, settledBefore + 1)
    assert.deepEqual(ids(h.feed.read(e, 'abc')), ['src:issue:ABC'])
  })

  test('going back to the text on screen cancels the plan for the other', () => {
    const h = harness()
    const asked: string[] = []
    const src: FeedSource = { remote: true, items: q => { asked.push(q!); return [row(q!)] } }
    const e: FeedEntry[] = [{ scope: 'issue', source: src }]
    h.feed.read(e, 'a'); h.fire()
    h.feed.read(e, 'ab')
    assert.equal(h.timers.size, 1)
    h.feed.read(e, 'a')
    assert.equal(h.timers.size, 0)
    h.fire()
    assert.deepEqual(asked, ['a'])
  })

  test('a rejection lists nothing, names the cause, and only for the current text', async () => {
    const h = harness()
    const calls = new Map<string, ReturnType<typeof deferred<readonly ChooserSourceItem[]>>>()
    const src: FeedSource = { remote: true, items: q => { const d = deferred<readonly ChooserSourceItem[]>(); calls.set(q!, d); return d.promise } }
    const e: FeedEntry[] = [{ scope: 'issue', source: src }]
    h.feed.read(e, 'a'); h.fire()
    h.feed.read(e, 'b'); h.fire()
    calls.get('a')!.reject(new Error('velho')); await tick()
    assert.deepEqual(h.log.errors, [])
    calls.get('b')!.reject(new Error('sem rede')); await tick()
    assert.deepEqual(h.log.errors, ['issue|b|sem rede'])
    assert.deepEqual(h.feed.read(e, 'b'), [])
    assert.equal(h.log.settled, 1)
  })

  test('dispose clears the wait and ignores what arrives later', async () => {
    const h = harness()
    const d = deferred<readonly ChooserSourceItem[]>()
    const e: FeedEntry[] = [{ scope: 'issue', source: { remote: true, items: () => d.promise } }]
    h.feed.read(e, 'a')
    assert.equal(h.timers.size, 1)
    h.feed.dispose()
    assert.equal(h.timers.size, 0)
    h.fire(); d.resolve([row('x')]); await tick()
    assert.equal(h.log.settled, 0)
  })
})

describe('a source that answers a Promise without saying so', () => {
  test('is asked at once, once per text, and its answer draws again', async () => {
    const h = harness()
    let calls = 0
    const e: FeedEntry[] = [{ scope: 'issue', source: { items: q => { calls++; return Promise.resolve([row(`p:${q}`)]) } } }]
    assert.deepEqual(h.feed.read(e, 'a'), [])
    await tick()
    assert.equal(h.log.settled, 1)
    assert.deepEqual(ids(h.feed.read(e, 'a')), ['src:issue:p:a'])
    assert.equal(calls, 1)
  })
})
