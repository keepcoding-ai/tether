// The agent's background commands on its tab (app/renderer/tab-work.ts): the mark, the tooltip's lines, the extensions that
// count the steps (a fake one here) and what is drawn again, over the real TabLife and terminalTab with a fake surface.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { PaneWorkProgress, PaneWorkSource } from '../../app/renderer/ext-api.ts'
import { MARK_ORDER, planMarks, TabLife, type PaneTabMark, type TabPlan } from '../../app/renderer/pane-tab-rules.ts'
import { checkReadings, TabWork } from '../../app/renderer/tab-work.ts'
import { terminalTab } from '../../app/renderer/terminal-tab.ts'
import type { SlotState, SlotWorkEnd, SlotWorkItem } from '../../src/daemon/protocol.ts'

/** A local time of the test's day, so the texts do not depend on the machine's zone. */
const at = (h: number, m: number, s = 0, day = 26): Date => new Date(2026, 11, day, h, m, s)
const NOW = at(17, 0).getTime()
const cmd = (id: string, since: Date, end?: Omit<SlotWorkEnd, 'at'> & { at: Date }): SlotWorkItem =>
  ({ id, kind: 'command', title: `bateria ${id}`, since: since.toISOString(), ...(end ? { end: { ...end, at: end.at.toISOString() } } : {}) })
const ID = 'a1b2c3d4'

/** Tabs over a fake surface and clock, counting reads, draws and timers. */
function harness(work: SlotWorkItem[] = [], ids = [ID]) {
  const h = {
    now: NOW,
    timers: 0,
    slots: new Map<string, SlotState>(ids.map(id => [id, { slotId: id, kind: 'shell', cwd: '/w', status: 'running', work }])),
    painted: new Map<string, TabPlan[]>(ids.map(id => [id, []])),
    reads: [] as string[],
    lives: new Map<string, TabLife>(),
  }
  const tabWork = new TabWork({
    slotOf: id => h.slots.get(id),
    refresh: id => { for (const [key, life] of h.lives) if (id === undefined || id === key) life.refresh() },
    now: () => h.now,
  })
  const tab = terminalTab({
    stateOf: id => { h.reads.push(id); return { slot: h.slots.get(id), daemonReady: true, asleep: false, suspended: false, noSuspend: false, work: tabWork.viewOf(id) } },
    look: (id, on) => tabWork.look(id, on), close() {}, rename() {},
  })
  for (const id of ids) {
    const life = new TabLife({ mount: () => () => {}, paint: p => { h.painted.get(id)!.push(p) } }, () => ({ attention: { lines: [] } }), {
      now: () => h.now, after: () => { h.timers++; return () => { h.timers-- } },
    })
    h.lives.set(id, life)
    life.init({ id: 'terminal', icon: 'terminal', tab }, { id, title: 'Guia', params: {} }, () => ({ dispose() {} }))
  }
  return Object.assign(h, {
    tabWork,
    life: h.lives.get(ids[0]!)!,
    set: (next: SlotWorkItem[], id = ID) => { h.slots.set(id, { ...h.slots.get(id)!, work: next }); h.lives.get(id)!.refresh() },
    mark: (id = ID) => h.lives.get(id)!.plan?.marks.find(m => m.kind === 'work'),
    /** The tooltip's lines about the commands (after the slot's own). */
    lines: (id = ID) => h.lives.get(id)!.plan!.tooltip.split('\n').filter(l => / · (?:passo|rodando desde|acabou) |^e mais /.test(l)),
    draws: (id = ID) => h.painted.get(id)!.length,
  })
}

/** An extension that counts: `say` changes what it knows of a slot and tells it. */
function fakeSource(first: Record<string, unknown> = {}) {
  const known = new Map<string, unknown>(Object.entries(first))
  const listeners = new Set<(id: string) => void>()
  const looks: string[] = []
  const source: PaneWorkSource = {
    read: id => (known.get(id) ?? []) as PaneWorkProgress[],
    look: id => { looks.push(id) },
    onDidChange: l => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
  }
  return { source, looks, listeners, say: (id: string, answer: unknown) => { known.set(id, answer); for (const l of listeners) l(id) } }
}

describe('the mark', () => {
  test('its place: after what asks for the person and what is unsaved, before a process', () => {
    const marks: PaneTabMark[] = [
      { kind: 'process', state: 'live', tip: '' }, { kind: 'work', state: 'running', tip: '' }, { kind: 'saving' },
      { kind: 'count', count: 1, tip: '' }, { kind: 'unread', tip: '' },
    ]
    assert.deepEqual(planMarks(marks, {}, 0).map(m => m.kind), ['unread', 'count', 'saving', 'work', 'process'])
    assert.equal(MARK_ORDER.filter(k => k === 'work').length, 1)
  })

  test('no command, no mark and no line', () => {
    const h = harness([])
    assert.equal(h.mark(), undefined)
    assert.deepEqual(h.lines(), [])
  })

  test('without a source: a dot while it runs; with one: the steps, as they came', () => {
    const h = harness([cmd('a', at(16, 40))])
    assert.deepEqual(h.mark(), { kind: 'work', state: 'running', tip: 'bateria a · rodando desde 16h40' })
    const s = fakeSource({ [ID]: [{ id: 'a', done: 17, total: 21 }] })
    h.tabWork.register(s.source)
    assert.deepEqual(h.mark(), { kind: 'work', state: 'steps', done: 17, total: 21, tip: 'bateria a · passo 17 de 21' })
    s.say(ID, [{ id: 'a', done: 25, total: 21 }])
    assert.deepEqual(h.lines(), ['bateria a · passo 25 de 21'])
    const m = h.mark()
    assert.ok(m?.kind === 'work' && m.state === 'steps' && m.done === 25 && m.total === 21)
  })

  test('each end is its own', () => {
    for (const how of ['completed', 'failed', 'killed', 'unknown'] as const) {
      const m = harness([cmd('a', at(16, 40), { at: at(16, 52), how })]).mark()
      assert.equal(m?.kind === 'work' && m.state, how)
    }
  })

  test('many: the newest declared that runs; none declared, the dot; none running, the last that ended', () => {
    const a = cmd('a', at(16, 0)), b = cmd('b', at(16, 10)), c = cmd('c', at(16, 20))
    const h = harness([a, b, c])
    const s = fakeSource({ [ID]: [{ id: 'a', done: 1, total: 5 }, { id: 'b', done: 2, total: 6 }] })
    h.tabWork.register(s.source)
    const state = (): unknown => { const m = h.mark(); return m?.kind === 'work' ? (m.state === 'steps' ? `${m.done}/${m.total}` : m.state) : undefined }
    assert.equal(state(), '2/6', 'c is newer but nobody declared its steps')
    const ended = (w: SlotWorkItem, when: Date, how: SlotWorkEnd['how']): SlotWorkItem => ({ ...w, end: { at: when.toISOString(), how } })
    h.set([a, ended(b, at(16, 30), 'failed'), c])
    assert.equal(state(), '1/5', 'an ended one does not count')
    h.set([ended(a, at(16, 50), 'completed'), ended(b, at(16, 30), 'failed'), c])
    assert.equal(state(), 'running')
    h.set([ended(a, at(16, 50), 'completed'), ended(b, at(16, 30), 'failed'), ended(c, at(16, 40), 'killed')])
    assert.equal(state(), 'completed', 'the last to end, not the last to start')
  })

  test('an end leaves the tab once the person sees the pane, stays in the tooltip, and a new end shows again', () => {
    const h = harness([cmd('a', at(16, 0), { at: at(16, 5), how: 'failed' })])
    assert.equal(h.tabWork.seen(ID), true)
    h.life.refresh()
    assert.equal(h.mark(), undefined)
    assert.equal(h.lines().length, 1)
    assert.equal(h.tabWork.seen(ID), false, 'nothing new')
    h.set([...h.slots.get(ID)!.work!, cmd('b', at(16, 6), { at: at(16, 9), how: 'completed' })])
    assert.equal(h.mark()?.kind, 'work')
    h.tabWork.forget(ID)
  })

  test('what runs is not "seen" away', () => {
    const h = harness([cmd('a', at(16, 0))])
    assert.equal(h.tabWork.seen(ID), false)
    h.life.refresh()
    assert.equal(h.mark()?.kind, 'work')
  })
})

describe('the tooltip', () => {
  test('a line per command, in each case; the sign only while the tab is looked at', () => {
    const h = harness([
      cmd('a', at(16, 40)), cmd('b', at(16, 41)),
      cmd('c', at(16, 30), { at: at(16, 52), how: 'failed', code: 1 }), cmd('d', at(16, 30), { at: at(16, 51), how: 'completed', code: 0 }),
      cmd('e', at(9, 0, 0, 25), { at: at(9, 5, 0, 25), how: 'unknown' }),
    ])
    const signAt = new Date(NOW - 5000).toISOString()
    h.tabWork.register(fakeSource({ [ID]: [{ id: 'a', signAt }, { id: 'b', done: 17, total: 21, signAt }, { id: 'c', done: 3, total: 9, signAt }] }).source)
    const ends = ['bateria c · acabou com falha (código 1) às 16h52', 'bateria d · acabou bem às 16h51', 'bateria e · acabou sem saber como em 25/12 às 09h05']
    assert.deepEqual(h.lines(), ['bateria b · passo 17 de 21', 'bateria a · rodando desde 16h40', ...ends])
    h.life.look(true)
    assert.deepEqual(h.lines(), ['bateria b · passo 17 de 21 · sinal há 5 s', 'bateria a · rodando desde 16h40 · sinal há 5 s', ...ends])
    h.life.look(false)
    assert.deepEqual(h.lines(), ['bateria b · passo 17 de 21', 'bateria a · rodando desde 16h40', ...ends])
  })

  test('no sign, or a time that can not be right: the part is left out', () => {
    const h = harness([cmd('a', at(16, 40))])
    const s = fakeSource()
    h.tabWork.register(s.source)
    h.life.look(true)
    for (const signAt of [undefined, 'ontem', 12, new Date(NOW + 3_600_000).toISOString()]) {
      s.say(ID, [{ id: 'a', done: 1, total: 2, signAt }])
      assert.deepEqual(h.lines(), ['bateria a · passo 1 de 2'])
    }
    const ages: Array<[number, string]> = [[-2000, '0 s'], [59_000, '59 s'], [180_000, '3 min'], [7_200_000, '2 h'], [172_800_000, '2 d']]
    for (const [ms, text] of ages) {
      s.say(ID, [{ id: 'a', signAt: new Date(NOW - ms).toISOString() }])
      assert.deepEqual(h.lines(), [`bateria a · rodando desde 16h40 · sinal há ${text}`])
    }
  })

  test('at most five, then how many more', () => {
    const many = (n: number): SlotWorkItem[] => Array.from({ length: n }, (_, i) => cmd(String(i), at(16, i)))
    assert.equal(harness(many(5)).lines().length, 5)
    const lines = harness(many(8)).lines()
    assert.equal(lines.length, 6)
    assert.deepEqual([lines[0], lines[5]], ['bateria 7 · rodando desde 16h07', 'e mais 3'])
  })

  test('nothing of the output\'s path reaches the tab', () => {
    const secret = 'C:/pasta/saida.log'
    const h = harness([{ ...cmd('a', at(16, 40)), output: secret }])
    h.tabWork.register(fakeSource({ [ID]: [{ id: 'a', done: 1, total: 2, output: secret, command: secret, line: secret }] }).source)
    h.life.look(true)
    assert.equal(h.mark()?.kind, 'work')
    assert.doesNotMatch(JSON.stringify(h.painted.get(ID)), /saida\.log/)
  })
})

describe('the source', () => {
  test('wrong numbers are dropped, field by field', () => {
    const bad = [[-1, 5], [1, 0], [1.5, 5], ['1', 5], [NaN, 5], [1, Infinity], [1, undefined], [undefined, 5]]
    for (const [done, total] of bad) assert.equal(checkReadings([{ id: 'a', done, total }]).size, 0, `${String(done)}/${String(total)}`)
    const signAt = new Date(NOW).toISOString()
    assert.deepEqual([...checkReadings([{ id: 'a', done: -1, total: 5, signAt }])], [['a', { signAt: NOW }]])
    assert.deepEqual([...checkReadings([null, 7, { id: 3, done: 1, total: 2 }, { id: 'a', done: 0, total: 1 }, { id: 'a', done: 1, total: 1 }])], [['a', { steps: { done: 0, total: 1 } }]])
    for (const answer of [undefined, null, 'x', { id: 'a' }]) assert.equal(checkReadings(answer).size, 0)
  })

  test('one that throws, now or later, leaves the dot, and another still counts', async t => {
    const error = t.mock.method(console, 'error', () => {})
    const h = harness([cmd('a', at(16, 40))])
    const boom = (): never => { throw new Error('x') }
    h.tabWork.register({ read: boom, look: boom, onDidChange: boom })
    h.tabWork.register({ read: () => [], look: (async () => { throw new Error('later') }) as () => void, onDidChange: () => ({ dispose: boom }) }).dispose()
    h.life.look(true)
    const m = h.mark()
    assert.equal(m?.kind === 'work' && m.state, 'running')
    h.tabWork.register({ read: () => [], look: (async () => { throw new Error('later') }) as () => void, onDidChange: () => ({ dispose() {} }) })
    h.life.look(false); h.life.look(true)
    await new Promise(r => setImmediate(r))
    h.tabWork.register(fakeSource({ [ID]: [{ id: 'a', done: 1, total: 2 }] }).source)
    assert.deepEqual(h.lines(), ['bateria a · passo 1 de 2'])
    assert.ok(error.mock.callCount() > 0, 'the mistake is told')
  })

  test('disposed: its steps go, it is no longer heard, and twice is once', () => {
    const h = harness([cmd('a', at(16, 40))])
    const s = fakeSource({ [ID]: [{ id: 'a', done: 1, total: 2 }] })
    const reg = h.tabWork.register(s.source)
    reg.dispose(); reg.dispose()
    assert.equal(s.listeners.size, 0)
    assert.deepEqual(h.lines(), ['bateria a · rodando desde 16h40'])
  })

  test('it is asked for the sign when the look comes, once, and only where something runs', () => {
    const h = harness([cmd('a', at(16, 40))], [ID, 'other'])
    h.set([cmd('b', at(16, 0), { at: at(16, 1), how: 'completed' })], 'other')
    const s = fakeSource()
    h.tabWork.register(s.source)
    h.life.look(true); h.life.look(true); h.life.refresh(); h.lives.get('other')!.look(true)
    assert.deepEqual(s.looks, [ID])
    h.life.look(false); h.life.look(true)
    assert.deepEqual(s.looks, [ID, ID])
  })
})

describe('the cost', () => {
  test('only the tab named is read, and drawn only when it looks different', () => {
    const h = harness([cmd('a', at(16, 40))], [ID, 'other'])
    const s = fakeSource({ [ID]: [{ id: 'a', done: 1, total: 9 }], other: [{ id: 'a', done: 1, total: 9 }] })
    h.tabWork.register(s.source)
    h.reads.length = 0
    const before = [h.draws(), h.draws('other')]
    s.say(ID, [{ id: 'a', done: 1, total: 9 }])
    s.say(ID, [{ id: 'a', done: 1, total: 9, signAt: new Date(NOW).toISOString() }]) // nobody looks: the sign is not on screen
    h.now += 60_000
    h.life.refresh()
    assert.deepEqual([h.draws(), h.draws('other')], before)
    assert.deepEqual([...new Set(h.reads)], [ID])
    s.say(ID, [{ id: 'a', done: 2, total: 9 }])
    assert.deepEqual([h.draws(), h.draws('other')], [before[0]! + 1, before[1]])
  })

  test('no timer, looked at or not; the age is the one of the last read', () => {
    const h = harness([cmd('a', at(16, 40))])
    const s = fakeSource({ [ID]: [{ id: 'a', signAt: new Date(NOW - 5000).toISOString() }] })
    h.tabWork.register(s.source)
    assert.equal(h.timers, 0)
    h.life.look(true)
    assert.equal(h.timers, 0)
    h.now += 10_000
    assert.match(h.lines()[0]!, /há 5 s$/)
    h.life.look(false); h.life.look(true)
    assert.match(h.lines()[0]!, /há 15 s$/)
  })

  test('a tab that goes away while looked at stops being looked at', () => {
    const h = harness([cmd('a', at(16, 40))])
    h.tabWork.register(fakeSource({ [ID]: [{ id: 'a', signAt: new Date(NOW).toISOString() }] }).source)
    h.life.look(true)
    h.life.dispose()
    assert.doesNotMatch(h.tabWork.viewOf(ID)!.lines[0]!, /sinal/)
  })
})
