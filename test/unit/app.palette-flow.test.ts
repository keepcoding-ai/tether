// Quick Open's async order in the palette (app/renderer/palette-rules.ts): first part, then `more`; stale steps
// dropped; the selection kept by file when the same text is redrawn.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { FilesFlow, selectionAfterRedraw, type FilesFlowHost } from '../../app/renderer/palette-rules.ts'

interface Ans { id: string; pending: boolean; more?(): Promise<Ans | null> }

function harness(search: (text: string) => Promise<Ans | null>) {
  const timers: { fn: () => void; ms: number; live: boolean }[] = []
  const log: string[] = []
  const st = { open: true, value: '' }
  const host: FilesFlowHost<Ans> = {
    search: async text => { log.push(`search:${text}`); return search(text) },
    alive: () => st.open,
    current: text => st.open && st.value === text,
    draw: (a, same, part) => { log.push(`draw:${a.id}:${same}:${part}`) },
    setMore: e => { log.push(`more:${e}`) },
    schedule: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t },
    cancel: h => { (h as { live: boolean }).live = false },
    pollMs: 250,
    morePollMs: 400,
  }
  const fire = async () => { const t = timers.find(x => x.live)!; t.live = false; t.fn(); await tick() }
  return { flow: new FilesFlow<Ans>(host), timers, log, st, fire }
}
const tick = () => new Promise<void>(r => setImmediate(r))

describe('FilesFlow', () => {
  test('more is asked after the first draw, and its list is drawn as the same text', async () => {
    const h = harness(async () => ({ id: 'a', pending: false, more: async () => ({ id: 'b', pending: false }) }))
    h.st.value = 'x'
    await h.flow.run('x'); await tick()
    assert.deepEqual(h.log, ['more:true', 'search:x', 'draw:a:false:first', 'draw:b:true:more', 'more:false'])
  })

  test('a first answer without more never asks for it; more:false', async () => {
    const h = harness(async () => ({ id: 'a', pending: false }))
    await h.flow.run('x'); await tick()
    assert.deepEqual(h.log, ['more:true', 'search:x', 'draw:a:false:first', 'more:false'])
  })

  test('a pending first answer polls at 250 ms and more waits for it to settle', async () => {
    let n = 0
    const h = harness(async () => ++n === 1 ? { id: 'p', pending: true, more: async () => null } : { id: 'a', pending: false, more: async () => ({ id: 'b', pending: false }) })
    h.st.value = 'x'
    await h.flow.run('x')
    assert.equal(h.timers.length, 1); assert.equal(h.timers[0]!.ms, 250)
    assert.deepEqual(h.log, ['more:true', 'search:x', 'draw:p:false:first'])
    await h.fire(); await tick()
    assert.deepEqual(h.log.slice(3), ['more:true', 'search:x', 'draw:a:true:first', 'draw:b:true:more', 'more:false'])
  })

  test('a pending more is asked again after 400 ms with the same function', async () => {
    let calls = 0
    const more = async (): Promise<Ans | null> => ++calls === 1 ? { id: 'm1', pending: true } : { id: 'm2', pending: false }
    const h = harness(async () => ({ id: 'a', pending: false, more }))
    h.st.value = 'x'
    await h.flow.run('x'); await tick()
    assert.equal(h.timers[0]!.ms, 400)
    assert.deepEqual(h.log, ['more:true', 'search:x', 'draw:a:false:first', 'draw:m1:true:more'])
    await h.fire()
    assert.equal(calls, 2)
    assert.deepEqual(h.log.slice(4), ['draw:m2:true:more', 'more:false'])
  })

  test('a new keystroke drops the more in flight', async () => {
    let release!: (a: Ans | null) => void
    const h = harness(async text => text === 'x' ? { id: 'a', pending: false, more: () => new Promise<Ans | null>(r => { release = r }) } : { id: 'z', pending: false })
    h.st.value = 'x'
    await h.flow.run('x'); await tick()
    h.st.value = 'xy'
    await h.flow.run('xy')
    release({ id: 'late', pending: false })
    await tick()
    assert.ok(!h.log.includes('draw:late:true:more'))
    assert.deepEqual(h.log.slice(-2), ['draw:z:false:first', 'more:false'])
  })

  test('a new keystroke clears the more poll; a timer that fires after the text changed does nothing', async () => {
    const h = harness(async () => ({ id: 'a', pending: false, more: async () => ({ id: 'm', pending: true }) }))
    h.st.value = 'x'
    await h.flow.run('x'); await tick()
    const t = h.timers[0]!
    h.st.value = 'xy'
    t.fn() // fired anyway: the text is not the one it was set for
    await tick()
    assert.equal(h.log.filter(l => l.startsWith('search')).length, 1)
    const h2 = harness(async () => ({ id: 'a', pending: false, more: async () => ({ id: 'm', pending: true }) }))
    h2.st.value = 'x'
    await h2.flow.run('x'); await tick()
    h2.st.value = 'xy'
    await h2.flow.run('xy')
    assert.equal(h2.timers[0]!.live, false)
  })

  test('a closed box drops every step; cancel too', async () => {
    const h = harness(async () => ({ id: 'a', pending: false, more: async () => ({ id: 'b', pending: false }) }))
    const p = h.flow.run('x')
    h.st.open = false
    await p; await tick()
    assert.deepEqual(h.log, ['more:true', 'search:x'])
    h.st.open = true
    const q = h.flow.run('x'); h.flow.cancel(); await q; await tick()
    assert.ok(!h.log.some(l => l.startsWith('draw')))
    assert.equal(h.log.at(-1), 'more:false')
  })

  test('forget makes the next run a new text', async () => {
    const h = harness(async () => ({ id: 'a', pending: false }))
    await h.flow.run('x'); h.flow.forget(); await h.flow.run('x')
    assert.deepEqual(h.log.filter(l => l.startsWith('draw')), ['draw:a:false:first', 'draw:a:false:first'])
  })
})

describe('dataset.more', () => {
  test('true at the start of a run (a stale false is gone), false when the answer has no more', async () => {
    const h = harness(async () => ({ id: 'a', pending: false }))
    await h.flow.run('x')
    assert.deepEqual(h.log.filter(l => l.startsWith('more')), ['more:true', 'more:false'])
  })
  test('a new run starts at true again while the later part of the old text was still expected', async () => {
    const h = harness(async () => ({ id: 'a', pending: false, more: () => new Promise<Ans | null>(() => {}) }))
    await h.flow.run('x'); await tick()
    await h.flow.run('xy')
    assert.deepEqual(h.log.filter(l => l.startsWith('more')), ['more:true', 'more:true'])
  })
})

describe('selectionAfterRedraw', () => {
  const files = ['a', 'b', 'c', 'd']
  test('a new text starts at the first row', () => {
    assert.equal(selectionAfterRedraw({ files, sameText: false, moved: true, prevFile: 'c', prevIndex: 2 }), 0)
  })
  test('the same file stays selected even when it changed place', () => {
    assert.equal(selectionAfterRedraw({ files: ['x', 'a', 'c', 'd'], sameText: true, moved: true, prevFile: 'c', prevIndex: 1 }), 2)
  })
  test('a vanished file keeps the place, clamped', () => {
    assert.equal(selectionAfterRedraw({ files, sameText: true, moved: true, prevFile: 'gone', prevIndex: 2 }), 2)
    assert.equal(selectionAfterRedraw({ files: ['a', 'b'], sameText: true, moved: true, prevFile: 'gone', prevIndex: 3 }), 1)
  })
  test('a redraw from more keeps the highlighted row by file even if never moved', () => {
    const o = { sameText: true, moved: false, part: 'more' as const }
    assert.equal(selectionAfterRedraw({ ...o, files: ['best', 'a', 'b'], prevFile: 'b', prevIndex: 0 }), 2)
    assert.equal(selectionAfterRedraw({ ...o, files: ['x', 'y'], prevFile: 'gone', prevIndex: 5 }), 1)
    assert.equal(selectionAfterRedraw({ ...o, files: ['x', 'y'], prevFile: undefined, prevIndex: 0 }), 0)
  })
  test('the first part poll keeps its rule: never moved is the first row', () => {
    assert.equal(selectionAfterRedraw({ files: ['x', 'a'], sameText: true, moved: false, part: 'first', prevFile: 'a', prevIndex: 1 }), 0)
  })
  test('a selection never moved stays on the first row; an empty list gives 0', () => {
    assert.equal(selectionAfterRedraw({ files: ['x', 'a'], sameText: true, moved: false, prevFile: 'a', prevIndex: 0 }), 0)
    assert.equal(selectionAfterRedraw({ files: [], sameText: true, moved: true, prevFile: 'a', prevIndex: 3 }), 0)
  })
})
