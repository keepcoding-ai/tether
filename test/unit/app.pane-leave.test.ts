// How panes close and move (app/renderer/pane-leave.ts): nothing is removed before all of them are prepared, nothing new
// goes away without a question, requests that meet never ask or close twice, and a draft is always in an instance or in
// memory. The window here is a map of panes; the clock and the answers are the test's. The app is not wired to it yet, so
// these prove the rules, not the app.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { PaneLeave, SETTLE_MS, type CloseHook, type LeaveAnswer, type LeaveNotice, type LeaveQuestion, type LeaveResult, type LeaveView, type MoveUnit } from '../../app/renderer/pane-leave.ts'
import { sumWork, type PaneWork, type PaneWorkDeclaration, type PendingItem } from '../../app/renderer/pane-work.ts'

/** What is "typed" in every test: it must never show in a question, a notice or a result. */
const SECRET = 'texto-digitado-secreto'

/** A content with one field and a local revision, as the types will have. */
class Content implements PaneWork {
  text: string
  rev = 0
  movable = true
  suspended = 0
  log: string[]
  constructor(text = '', log: string[] = []) { this.text = text; this.log = log }
  type(text: string): void { this.text = text; this.rev++ }
  pending(): readonly PendingItem[] | 'unknown' { return this.text ? [{ id: `field@${this.rev}`, label: 'mensagem não enviada', movable: this.movable }] : [] }
  settle?: () => Promise<boolean>
  capture(): unknown { this.log.push('capture'); return { text: this.text } }
  restore(draft: unknown): boolean { this.log.push('restore'); this.type((draft as { text: string }).text); return true }
  leaving(): () => void { this.log.push('leaving'); this.suspended++; return () => { this.log.push('undo'); this.suspended-- } }
}

const CONTENT: PaneWorkDeclaration = 'content'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** Lets every pending microtask run. */
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

class World {
  panes = new Map<string, { -readonly [K in keyof LeaveView]: LeaveView[K] }>()
  pinned = new Set<string>()
  questions: LeaveQuestion[] = []
  notices: LeaveNotice[] = []
  log: string[] = []
  registered: string[] = []
  hooks: CloseHook[] = []
  timers: Array<{ ms: number; fn: () => void; on: boolean }> = []
  /** The person's answers, in order; with none left the question stays open. */
  answer: (q: LeaveQuestion) => Promise<LeaveAnswer> | LeaveAnswer = () => { throw new Error('asked') }
  removing: (view: LeaveView) => void = v => { this.panes.delete(v.id) }
  readonly leave = new PaneLeave({
    view: id => this.panes.get(id),
    isPinned: id => this.pinned.has(id),
    ask: async q => { this.questions.push(q); return this.answer(q) },
    notify: n => { this.notices.push(n) },
    remove: v => { this.log.push(`remove ${v.id}`); this.removing(v) },
    closing: v => () => { this.registered.push(v.id) },
    hooks: this.hooks,
    timer: (ms, fn) => {
      const t = { ms, fn, on: true }
      this.timers.push(t)
      return () => { t.on = false }
    },
  })

  open(id: string, content: object = new Content(), more: Partial<LeaveView> = {}): void {
    this.panes.set(id, { id, title: `Guia ${id}`, instance: content, work: CONTENT, ...more })
  }

  content(id: string): Content { return this.panes.get(id)!.instance as Content }

  close(ids: string[], more: { actor?: 'person' | 'agent' | 'remote'; how?: string } = {}): Promise<LeaveResult> {
    return this.leave.close({ actor: 'person', panes: () => ids, ...more })
  }

  /** A unit that rebuilds its panes with `make` in the destination, and with `makeBack` in the origin. */
  unit(ids: string[], make: (id: string) => Content = () => new Content('', this.log), makeBack = make): MoveUnit {
    return {
      ids,
      remove: () => { this.log.push(`remove ${ids.join('+')}`); for (const id of ids) this.panes.delete(id) },
      add: () => { this.log.push(`add ${ids.join('+')}`); for (const id of ids) this.open(id, make(id)) },
      back: missing => { this.log.push(`back ${missing.join('+')}`); for (const id of missing) this.open(id, makeBack(id)) },
    }
  }

  move(units: MoveUnit[], more: { actor?: 'person' | 'agent' | 'remote'; how?: string; refusal?: () => string | undefined } = {}): Promise<LeaveResult> {
    return this.leave.move({ actor: 'person', units: () => units, ...more })
  }

  expire(): void { for (const t of this.timers) if (t.on) { t.on = false; t.fn() } }

  noSecret(...results: LeaveResult[]): void {
    const told = JSON.stringify([this.questions, this.notices, results, this.leave.waiting()])
    assert.ok(!told.includes(SECRET), told)
  }
}

describe('closing: what it asks', () => {
  test('nothing pending: no question, each one closes and registers', async () => {
    const w = new World()
    w.open('a')
    w.open('b', {}, { work: { none: 'só mostra' } })
    const r = await w.close(['a', 'b', 'a'])
    assert.deepEqual(r, { ok: true, done: ['a', 'b'], kept: [], gone: [], missing: [], held: [] })
    assert.deepEqual(w.questions, [])
    assert.deepEqual(w.registered, ['a', 'b'])
    assert.deepEqual(w.notices, [])
  })

  test('one question for all, with the list of each; Cancel keeps them all, with their text', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    w.open('c', new Content(SECRET))
    w.answer = () => false
    const r = await w.close(['a', 'b', 'c'])
    assert.equal(w.questions.length, 1)
    assert.deepEqual(w.questions[0]!.guides, [
      { id: 'a', title: 'Guia a', labels: ['mensagem não enviada'] },
      { id: 'c', title: 'Guia c', labels: ['mensagem não enviada'] },
    ])
    assert.equal(w.questions[0]!.cancel, 'Cancelar')
    assert.equal(w.questions[0]!.confirm, 'Descartar e fechar')
    assert.equal(r.stop?.reason, 'cancelled')
    assert.deepEqual(r.kept, ['a', 'b', 'c'])
    assert.equal(w.content('a').text, SECRET)
    assert.equal(w.content('a').suspended, 0)
    assert.deepEqual(w.log, [])
    assert.deepEqual(w.registered, [])
    w.noSecret(r)
  })

  test('discarding closes them all', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    w.answer = () => true
    assert.deepEqual((await w.close(['a', 'b'])).done, ['a', 'b'])
    assert.equal(w.questions.length, 1)
  })

  test('something new after the answer asks again, and the second Cancel keeps it', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    const answers = [() => { w.content('b').type(SECRET); return true }, () => false]
    w.answer = () => answers.shift()!()
    const r = await w.close(['a', 'b'])
    assert.equal(w.questions.length, 2)
    assert.deepEqual(w.questions[1]!.guides.map(g => g.id), ['a', 'b'])
    assert.deepEqual(r.kept, ['a', 'b'])
    assert.deepEqual(w.log, [])
  })

  test('the same field typed again after the answer is something new; less than accepted is not', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b', new Content(SECRET))
    const answers = [() => { w.content('a').type(`${SECRET}2`); return true }, () => { w.content('b').type(''); return true }]
    w.answer = () => answers.shift()!()
    assert.equal((await w.close(['a', 'b'])).ok, true)
    assert.equal(w.questions.length, 2)
  })

  test('a second item with an id already accepted is something new', async () => {
    const w = new World()
    const items = [{ id: 'x', label: 'x', movable: false }]
    w.open('a', { pending: () => items })
    const answers = [() => { items.push({ ...items[0]! }); return true }, () => false]
    w.answer = () => answers.shift()!()
    assert.deepEqual((await w.close(['a'])).kept, ['a'])
    assert.equal(w.questions.length, 2)
  })

  test('an instance replaced while it asks: the accepted loss was the other one\'s', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    const other = new Content(SECRET)
    const answers = [() => { w.open('a', other); return true }, () => false]
    w.answer = () => answers.shift()!()
    const r = await w.close(['a'])
    assert.equal(w.questions.length, 2)
    assert.deepEqual(r.kept, ['a'])
    assert.equal(w.content('a'), other)
  })

  test('an instance replaced while it saves: the new one saves too before anything closes', async () => {
    const w = new World()
    const saved: string[] = []
    const second = new Content()
    second.settle = async () => { saved.push('second'); assert.deepEqual(w.log, []); return true }
    const first = new Content()
    first.settle = async () => { saved.push('first'); w.open('a', second); return true }
    w.open('a', first)
    assert.equal((await w.close(['a'])).ok, true)
    assert.deepEqual(saved, ['first', 'second'])
  })

  test('a pane that comes in while it asks (a desk gets a new tab) is prepared too', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    const answers = [() => { w.open('new', new Content(SECRET)); return true }, () => false]
    w.answer = () => answers.shift()!()
    const r = await w.leave.close({ actor: 'person', panes: () => [...w.panes.keys()] })
    assert.equal(w.questions.length, 2)
    assert.deepEqual(r.kept, ['a', 'new'])
  })

  test('no way to know (no `work`, an error in `pending`, no implementation) always asks', async () => {
    for (const [content, work] of [[{}, undefined], [{ pending: () => { throw new Error(SECRET) } }, CONTENT], [{}, CONTENT]] as const) {
      const w = new World()
      w.open('a', content, { work })
      w.answer = () => false
      const r = await w.close(['a'])
      assert.deepEqual(w.questions[0]!.guides[0]!.labels, ['não dá para saber se há algo não salvo'])
      assert.deepEqual(r.kept, ['a'])
      w.noSecret(r)
      w.answer = () => true
      assert.deepEqual((await w.close(['a'])).done, ['a'])
    }
  })

  test('an agent and a remote are never asked: refused with the reason, nothing closes', async () => {
    for (const actor of ['agent', 'remote'] as const) {
      for (const content of [new Content(SECRET), {}]) {
        const w = new World()
        w.open('a', content)
        w.open('b')
        const r = await w.close(['b', 'a'], { actor })
        assert.equal(r.stop?.reason, 'unsaved')
        assert.deepEqual(r.stop?.at, ['a'])
        assert.match(r.stop!.message, /Isto pode se perder: (mensagem não enviada|não dá para saber)/)
        assert.deepEqual(r.kept, ['b', 'a'])
        assert.deepEqual([w.questions, w.notices, w.log], [[], [], []])
        w.noSecret(r)
      }
    }
  })

  test('a pinned pane in the middle refuses the whole group, before saving or asking', async () => {
    const w = new World()
    let saved = 0
    w.open('a', new Content(SECRET))
    w.content('a').settle = async () => { saved++; return true }
    w.open('b')
    w.open('c')
    w.pinned.add('b')
    const r = await w.close(['a', 'b', 'c'])
    assert.equal(r.stop?.reason, 'pinned')
    assert.deepEqual(r.stop?.at, ['b'])
    assert.deepEqual(r.kept, ['a', 'b', 'c'])
    assert.equal(saved, 0)
    assert.deepEqual([w.questions, w.log], [[], []])
    assert.equal(w.notices.length, 1)
  })

  test('pinned while it asks: nothing closes', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    w.answer = () => { w.pinned.add('b'); return true }
    assert.equal((await w.close(['a', 'b'])).stop?.reason, 'pinned')
    assert.deepEqual(w.log, [])
  })

  test('an error in the question keeps everything', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.answer = () => Promise.reject(new Error(SECRET))
    const r = await w.close(['a'])
    assert.deepEqual([r.stop?.reason, r.stop?.step, r.kept], ['failed', 'ask', ['a']])
    w.noSecret(r)
  })

  test('a content that never stops changing is given up on, not asked forever', async () => {
    const w = new World()
    let n = 0
    w.open('a', { pending: () => [] })
    w.answer = () => true
    const r = await w.leave.close({ actor: 'person', panes: () => { w.open(`new${n}`); return ['a', `new${n++}`] } })
    assert.equal(r.stop?.reason, 'changed')
    assert.deepEqual(w.log, [])
  })

  test('a pane that is not there, or that goes by another path', async () => {
    const w = new World()
    assert.deepEqual(await w.close(['x']).then(r => [r.ok, r.stop?.reason, r.gone]), [false, 'no-pane', ['x']])
    w.open('a', new Content(SECRET))
    w.open('b')
    w.answer = () => { w.panes.delete('b'); return true }
    assert.deepEqual(await w.close(['a', 'b']).then(r => [r.ok, r.done, r.gone]), [true, ['a'], ['b']])
  })
})

describe('closing: what saves by itself', () => {
  for (const [name, settle] of [
    ['false', async () => false],
    ['an error', async () => { throw new Error(SECRET) }],
    ['an error at once', () => { throw new Error(SECRET) }],
    ['something else than true', async () => 1 as unknown as boolean],
  ] as Array<[string, () => Promise<boolean>]>) {
    test(`${name}: nothing closes, and it is told`, async () => {
      const w = new World()
      w.open('a')
      w.open('b')
      w.content('b').settle = settle
      const r = await w.close(['a', 'b'])
      assert.deepEqual([r.stop?.reason, r.stop?.at, r.kept], ['unsaved', ['b'], ['a', 'b']])
      assert.deepEqual([w.log, w.questions], [[], []])
      assert.equal(w.notices.length, 1)
      w.noSecret(r)
    })
  }

  test('past the deadline: nothing closes; an answer after it changes nothing', async () => {
    const w = new World()
    const saving = deferred<boolean>()
    w.open('a')
    w.open('b')
    w.content('b').settle = () => saving.promise
    const closing = w.close(['a', 'b'])
    await tick()
    assert.deepEqual(w.timers.map(t => t.ms), [SETTLE_MS])
    assert.deepEqual(w.log, [])
    w.expire()
    const r = await closing
    assert.deepEqual([r.stop?.reason, r.stop?.at], ['unsaved', ['b']])
    saving.reject(new Error(SECRET))
    await tick()
    assert.deepEqual([...w.panes.keys()], ['a', 'b'])
    assert.equal((await w.close(['a'])).ok, true) // nothing stays claimed
  })

  test('saved in time: nothing is removed before all are saved, and the timer is cancelled', async () => {
    const w = new World()
    const [a, b] = [deferred<boolean>(), deferred<boolean>()]
    w.open('a')
    w.open('b')
    w.content('a').settle = () => a.promise
    w.content('b').settle = () => b.promise
    const closing = w.close(['a', 'b'])
    a.resolve(true)
    await tick()
    assert.deepEqual(w.log, [])
    b.resolve(true)
    assert.equal((await closing).ok, true)
    assert.deepEqual(w.timers.map(t => t.on), [false])
  })

  test('an agent has one deadline for the whole request, the person one for each time it saves', async () => {
    for (const [actor, timers] of [['agent', 1], ['person', 2]] as const) {
      const w = new World()
      const second = new Content()
      second.settle = async () => true
      w.open('a')
      w.content('a').settle = async () => { w.open('a', second); return true }
      assert.equal((await w.close(['a'], { actor })).ok, true)
      assert.equal(w.timers.length, timers)
      assert.ok(w.timers.every(t => !t.on))
    }
  })
})

describe('saving at the person\'s choice', () => {
  /** A content whose field the person may save from the question. */
  const saving = (save: () => Promise<boolean>): Content => {
    const c = new Content(SECRET)
    c.movable = false
    c.pending = () => (c.text ? [{ id: `field@${c.rev}`, label: 'campo não salvo', movable: false, saves: true }] : [])
    Object.assign(c, { savePending: save })
    return c
  }

  for (const [name, save] of [
    ['false', async () => false],
    ['an error', async () => { throw new Error(SECRET) }],
    ['an error at once', () => { throw new Error(SECRET) }],
    ['something else than true', async () => 1 as unknown as boolean],
  ] as Array<[string, () => Promise<boolean>]>) {
    test(`${name}: nothing is removed, and it is told without what was typed`, async () => {
      const w = new World()
      w.open('a', saving(save))
      w.answer = () => 'save'
      const r = await w.close(['a'])
      assert.deepEqual([r.stop?.reason, r.stop?.step, r.kept, w.log], ['unsaved', 'save', ['a'], []])
      assert.equal(w.notices.length, 1)
      w.noSecret(r)
    })
  }

  test('past the deadline: nothing is removed; an answer after it changes nothing', async () => {
    const w = new World()
    const answer = deferred<boolean>()
    w.open('a', saving(() => answer.promise))
    w.answer = () => 'save'
    const closing = w.close(['a'])
    await tick()
    assert.deepEqual(w.timers.filter(t => t.on).map(t => t.ms), [SETTLE_MS])
    w.expire()
    const r = await closing
    assert.deepEqual([r.stop?.reason, r.stop?.step, r.kept], ['unsaved', 'save', ['a']])
    answer.resolve(true)
    await tick()
    assert.deepEqual([w.log, w.registered], [[], []])
    w.noSecret(r)
  })
})

describe('closing: requests that meet', () => {
  test('the same request again joins the first: one question, each closes once', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    const asked = deferred<boolean>()
    w.answer = () => asked.promise
    const first = w.close(['a', 'b'])
    const atOnce = w.close(['b', 'a'])
    await tick()
    const later = w.close(['a', 'b'])
    asked.resolve(true)
    const results = await Promise.all([first, atOnce, later])
    assert.equal(w.questions.length, 1)
    assert.deepEqual(w.log, ['remove a', 'remove b'])
    assert.deepEqual(w.registered, ['a', 'b'])
    assert.equal(results[0], results[1])
    assert.equal(results[0], results[2])
  })

  test('A+B and then B+C: the second changes nothing and asks nothing, whatever the answer to the first', async () => {
    for (const answer of [true, false]) {
      const w = new World()
      for (const id of ['a', 'b', 'c']) w.open(id, new Content(SECRET))
      const asked = deferred<boolean>()
      w.answer = () => asked.promise
      const first = w.close(['a', 'b'])
      await tick()
      const second = await w.close(['b', 'c'])
      assert.deepEqual([second.stop?.reason, second.stop?.at, second.kept], ['busy', ['b'], ['b', 'c']])
      asked.resolve(answer)
      assert.equal((await first).ok, answer)
      assert.deepEqual([...w.panes.keys()], answer ? ['c'] : ['a', 'b', 'c'])
      assert.equal(w.questions.length, 1)
      // Free again: what is left can be closed.
      w.answer = () => true
      assert.equal((await w.close(['b', 'c'])).ok, true)
      assert.equal(w.panes.has('c'), false)
    }
  })

  test('the same panes by another actor, another way, or to move are not the same request', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    const asked = deferred<boolean>()
    w.answer = () => asked.promise
    const first = w.close(['a'])
    const others = await Promise.all([w.close(['a'], { actor: 'agent' }), w.close(['a'], { how: 'stop' }), w.move([w.unit(['a'])])])
    assert.deepEqual(others.map(r => r.stop?.reason), ['busy', 'busy', 'busy'])
    asked.resolve(false)
    await first
    assert.equal(w.content('a').text, SECRET)
  })

  test('a request that grows into a pane of another one stops there', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b', new Content(SECRET))
    const asked = [deferred<boolean>(), deferred<boolean>()]
    w.answer = q => asked[q.guides[0]!.id === 'a' ? 0 : 1]!.promise
    let ids = ['a']
    const first = w.leave.close({ actor: 'person', panes: () => ids })
    const second = w.close(['b'])
    await tick()
    ids = ['a', 'b']
    asked[0]!.resolve(true)
    assert.equal((await first).stop?.reason, 'busy')
    assert.deepEqual(w.log, [])
    asked[1]!.resolve(true)
    assert.deepEqual((await second).done, ['b'])
  })

  test('panes with nothing in common close at the same time', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    w.answer = () => new Promise(() => {})
    void w.close(['a'])
    assert.equal((await w.close(['b'])).ok, true)
  })
})

describe('closing: hooks and removals', () => {
  const hook = (w: World, id: string, prefix: string, run: (view: LeaveView) => boolean | Promise<boolean> = () => true): CloseHook => ({
    id,
    applies: v => v.id.startsWith(prefix),
    run: async v => { w.log.push(`${id} ${v.id}`); return run(v) },
  })

  test('the hooks run in their order, a pane goes after its own, and the ones with none go last', async () => {
    const w = new World()
    w.hooks.push(hook(w, 'page', 'p'), hook(w, 'stop', 't'))
    for (const id of ['n', 't1', 'p', 't2']) w.open(id)
    assert.equal((await w.close(['n', 't1', 'p', 't2'])).ok, true)
    assert.deepEqual(w.log, ['page p', 'remove p', 'stop t1', 'remove t1', 'stop t2', 'remove t2', 'remove n'])
  })

  test('not even a microtask runs between the check and the hook or the removal it allows', async () => {
    const w = new World()
    let stale = true
    const fresh = (what: string) => { assert.equal(stale, false, what); w.log.push(what) }
    const watched = () => ({ pending: () => { stale = false; queueMicrotask(() => { stale = true }); return [] } })
    for (const id of ['t1', 't2', 'n']) w.open(id, watched())
    w.hooks.push({ id: 'stop', applies: v => v.id.startsWith('t'), run: async v => { fresh(`stop ${v.id}`); await tick(); return true } })
    w.removing = v => { fresh(`gone ${v.id}`); w.panes.delete(v.id) }
    assert.equal((await w.close(['t1', 't2', 'n'])).ok, true)
    assert.deepEqual(w.log.filter(l => !l.startsWith('remove')), ['stop t1', 'gone t1', 'stop t2', 'gone t2', 'gone n'])
  })

  test('no hook starts before every pane has saved and the question is answered', async () => {
    const w = new World()
    w.hooks.push(hook(w, 'stop', 't'))
    w.open('t')
    w.open('n', new Content(SECRET))
    w.content('n').settle = async () => { assert.deepEqual(w.log, []); return true }
    w.answer = () => { assert.deepEqual(w.log, []); return false }
    await w.close(['t', 'n'])
    assert.deepEqual([w.log, w.registered], [[], []])
  })

  for (const [name, run, reason] of [
    ['fails', () => { throw new Error(SECRET) }, 'failed'],
    ['is cancelled', () => false, 'cancelled'],
    ['answers something else than true', () => 1 as unknown as boolean, 'cancelled'],
  ] as Array<[string, () => boolean, string]>) {
    test(`a hook that ${name} on the second pane: the others stay, and the result says what closed`, async () => {
      const w = new World()
      w.hooks.push(hook(w, 'stop', 't', v => v.id === 't2' ? run() : true))
      for (const id of ['n', 't1', 't2', 't3']) w.open(id)
      const r = await w.close(['n', 't1', 't2', 't3'])
      assert.equal(r.ok, false)
      assert.deepEqual([r.stop?.reason, r.stop?.at, r.done, r.kept], [reason, ['t2'], ['t1'], ['n', 't2', 't3']])
      assert.deepEqual(w.registered, ['t1'])
      assert.deepEqual(w.log, ['stop t1', 'remove t1', 'stop t2'])
      assert.equal(w.content('n').suspended, 0)
      w.noSecret(r)
    })
  }

  test('something typed while a hook waits asks again, and the hook does not run twice', async () => {
    for (const answer of [true, false]) {
      const w = new World()
      w.hooks.push(hook(w, 'stop', 't', v => { if (v.id === 't2') w.content('n').type(SECRET); return true }))
      for (const id of ['n', 't1', 't2']) w.open(id)
      w.answer = () => answer
      const r = await w.close(['n', 't1', 't2'])
      assert.equal(w.questions.length, 1)
      assert.deepEqual(w.questions[0]!.guides.map(g => g.id), ['n'])
      assert.deepEqual(w.log.filter(l => l.startsWith('stop')), ['stop t1', 'stop t2'])
      assert.deepEqual([r.ok, r.done, r.kept], answer ? [true, ['t1', 't2', 'n'], []] : [false, ['t1'], ['n', 't2']])
    }
  })

  test('something typed while a hook waits, for an agent: what is left stays', async () => {
    const w = new World()
    w.hooks.push(hook(w, 'stop', 't', () => { w.content('n').type(SECRET); return true }))
    w.open('t')
    w.open('n')
    const r = await w.close(['t', 'n'], { actor: 'agent' })
    assert.deepEqual([r.stop?.reason, r.kept, w.content('n').text], ['unsaved', ['t', 'n'], SECRET])
  })

  test('an instance replaced while its hook waits runs the hook again for the new one', async () => {
    const w = new World()
    let times = 0
    w.hooks.push(hook(w, 'stop', 't', () => { if (times++ === 0) w.open('t'); return true }))
    w.open('t')
    assert.equal((await w.close(['t'])).ok, true)
    assert.equal(times, 2)
  })

  test('a hook that takes the pane away counts as closed, even when it fails after that', async () => {
    for (const fails of [false, true]) {
      const w = new World()
      w.hooks.push(hook(w, 'forget', 't', v => { w.panes.delete(v.id); if (fails) throw new Error(SECRET); return true }))
      w.open('t')
      w.open('n')
      const r = await w.close(['t', 'n'])
      assert.deepEqual([r.ok, r.done, r.kept], fails ? [false, ['t'], ['n']] : [true, ['t', 'n'], []])
      assert.ok(w.registered.includes('t'))
    }
  })

  test('a pane closed and opened again meanwhile is another one: it stays', async () => {
    const w = new World()
    w.hooks.push(hook(w, 'stop', 't', v => { if (v.id === 't2') w.open('t1', new Content(SECRET)); return true }))
    w.open('t1')
    w.open('t2')
    const r = await w.close(['t1', 't2'])
    assert.deepEqual([r.ok, r.done], [true, ['t1', 't2']])
    assert.equal(w.content('t1').text, SECRET)
  })

  test('the panes of a pad close before their owner, which waits for them after its hook', async () => {
    const w = new World()
    w.hooks.push(hook(w, 'stop', 't'))
    w.open('t')
    w.open('n', new Content(), { owner: 't' })
    assert.deepEqual((await w.close(['t', 'n'])).done, ['n', 't'])
    assert.deepEqual(w.log, ['stop t', 'remove n', 'remove t'])
  })

  test('saving on blur is suspended before the removal, and resumed when the pane stays', async () => {
    for (const fails of [() => { throw new Error(SECRET) }, () => {}]) {
      const w = new World()
      w.open('a', new Content('', w.log))
      w.open('b')
      w.removing = fails
      const r = await w.close(['a', 'b'])
      assert.deepEqual(w.log, ['leaving', 'remove a', 'undo'])
      assert.deepEqual([r.ok, r.stop?.step, r.kept, w.registered], [false, 'remove', ['a', 'b'], []])
      w.noSecret(r)
    }
  })

  test('a removal that fails after the pane has gone is told, and it has closed', async () => {
    const w = new World()
    w.open('a')
    w.open('b')
    w.removing = v => { w.panes.delete(v.id); throw new Error(SECRET) }
    const r = await w.close(['a', 'b'])
    assert.deepEqual([r.ok, r.stop?.step, r.done, r.kept, w.registered], [false, 'remove', ['a'], ['b'], ['a']])
  })

  test('an error in `leaving` stops the removal', async () => {
    const w = new World()
    w.open('a')
    w.content('a').leaving = () => { throw new Error(SECRET) }
    const r = await w.close(['a'])
    assert.deepEqual([r.ok, r.stop?.step, r.kept, w.log], [false, 'leaving', ['a'], []])
    w.noSecret(r)
  })
})

describe('moving', () => {
  test('capture, leaving and the removal in one stretch; then the draft is given back, with no question', async () => {
    const w = new World()
    w.open('a', new Content(SECRET, w.log))
    const unit = w.unit(['a'])
    const { remove } = unit
    const old = w.content('a')
    old.leaving = () => { w.log.push('leaving'); queueMicrotask(() => w.log.push('microtask')); return () => {} }
    const r = await w.move([{ ...unit, remove: () => { assert.equal(old.text, SECRET); remove() } }])
    assert.deepEqual(w.log, ['capture', 'leaving', 'remove a', 'add a', 'restore', 'microtask'])
    assert.deepEqual(r, { ok: true, done: ['a'], kept: [], gone: [], missing: [], held: [] })
    assert.notEqual(w.content('a'), old)
    assert.equal(w.content('a').text, SECRET)
    assert.deepEqual([w.questions, w.notices, w.leave.waiting()], [[], [], []])
  })

  test('what is typed while another pane saves goes in the draft', async () => {
    const w = new World()
    const saving = deferred<boolean>()
    w.open('a', new Content('antes'))
    w.open('n')
    w.content('n').settle = () => saving.promise
    const moving = w.move([w.unit(['a']), w.unit(['n'])])
    await tick()
    w.content('a').type(SECRET)
    saving.resolve(true)
    assert.equal((await moving).ok, true)
    assert.equal(w.content('a').text, SECRET)
    assert.equal(w.questions.length, 0)
  })

  test('each part of a content goes back to its own, embedded ones included', async () => {
    const w = new World()
    const build = (own: string, channel: string) => {
      const parts = [new Content(own), new Content(channel)] as const
      return { parts, ...sumWork(() => [{ key: 'own', work: parts[0] }, { key: 'channel', work: parts[1] }]) }
    }
    w.open('a', build('corpo', SECRET))
    const to = build('', '')
    const r = await w.move([w.unit(['a'], () => to as unknown as Content)])
    assert.equal(r.ok, true)
    assert.deepEqual(to.parts.map(p => p.text), ['corpo', SECRET])
  })

  test('a part that cannot give back asks before moving', async () => {
    const w = new World()
    const own: PaneWork = { pending: () => [{ id: 'x', label: 'título não salvo', movable: true }] }
    w.open('a', sumWork(() => [{ key: 'own', work: own }, { key: 'channel', work: new Content(SECRET) }]))
    w.answer = () => false
    const r = await w.move([w.unit(['a'])])
    assert.deepEqual(w.questions[0]!.guides[0]!.labels, ['título não salvo'])
    assert.deepEqual([r.kept, w.log], [['a'], []])
  })

  test('an item that cannot move asks; "Mover mesmo assim" moves, Cancel keeps; an agent is refused', async () => {
    const start = () => {
      const w = new World()
      w.open('a', new Content(SECRET, w.log))
      w.content('a').movable = false
      return w
    }
    const yes = start()
    yes.answer = () => true
    const moved = await yes.move([yes.unit(['a'])])
    assert.equal(yes.questions[0]!.confirm, 'Mover mesmo assim')
    assert.equal(yes.questions[0]!.cancel, 'Cancelar')
    assert.deepEqual(moved.done, ['a'])
    assert.deepEqual(yes.log, ['leaving', 'remove a', 'add a'])

    const no = start()
    no.answer = () => false
    assert.deepEqual((await no.move([no.unit(['a'])])).kept, ['a'])
    assert.equal(no.content('a').text, SECRET)

    for (const actor of ['agent', 'remote'] as const) {
      const w = start()
      const r = await w.move([w.unit(['a'])], { actor })
      assert.deepEqual([r.stop?.reason, r.kept, w.questions, w.log], ['unsaved', ['a'], [], []])
      w.noSecret(r)
    }
  })

  test('an item that stops being movable after the answer asks again', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b', new Content(SECRET))
    w.content('a').movable = false
    const answers = [() => { w.content('b').movable = false; return true }, () => false]
    w.answer = () => answers.shift()!()
    assert.deepEqual((await w.move([w.unit(['a']), w.unit(['b'])])).kept, ['a', 'b'])
    assert.equal(w.questions.length, 2)
  })

  test('no way to know asks before moving', async () => {
    const w = new World()
    w.open('a', {}, { work: undefined })
    w.answer = () => false
    assert.deepEqual((await w.move([w.unit(['a'])])).kept, ['a'])
    assert.equal(w.questions.length, 1)
  })

  test('a pinned pane, a pane that did not save, a refusal that appears while it saves: nothing moves', async () => {
    const w = new World()
    for (const id of ['a', 'b']) w.open(id)
    const units = [w.unit(['a', 'b'])]
    w.pinned.add('b')
    assert.equal((await w.move(units)).stop?.reason, 'pinned')
    w.pinned.clear()
    w.content('b').settle = async () => false
    assert.equal((await w.move(units)).stop?.reason, 'unsaved')
    let gone = false
    w.content('b').settle = async () => { gone = true; return true }
    const r = await w.move(units, { refusal: () => gone ? 'desk-asleep' : undefined })
    assert.deepEqual([r.stop?.reason, r.stop?.refusal], ['refused', 'desk-asleep'])
    assert.deepEqual(w.log, [])
  })

  test('an error in `capture`, or nothing captured, stops the removal of the whole unit', async () => {
    for (const capture of [() => { throw new Error(SECRET) }, () => undefined, async () => SECRET]) {
      const w = new World()
      w.open('a', new Content(SECRET))
      w.open('b', new Content(SECRET))
      w.content('b').capture = capture
      const r = await w.move([w.unit(['a', 'b'])])
      assert.deepEqual([r.ok, r.stop?.step, r.kept, r.held, w.log], [false, 'capture', ['a', 'b'], [], []])
      assert.deepEqual([w.content('a').suspended, w.content('a').text, w.content('b').text], [0, SECRET, SECRET])
      w.noSecret(r)
    }
  })

  test('an error in `leaving` of the second pane resumes the first, and nothing is removed', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    w.content('b').leaving = () => { throw new Error(SECRET) }
    const r = await w.move([w.unit(['a', 'b'])])
    assert.deepEqual([r.stop?.step, r.stop?.at, r.kept, w.log, w.content('a').suspended], ['leaving', ['b'], ['a', 'b'], [], 0])
    assert.deepEqual(w.leave.waiting(), [])
  })

  test('a removal that fails with the pane still there resumes it and keeps no draft', async () => {
    for (const remove of [() => { throw new Error(SECRET) }, () => {}]) {
      const w = new World()
      w.open('a', new Content(SECRET))
      const r = await w.move([{ ...w.unit(['a']), remove }])
      assert.deepEqual([r.stop?.step, r.kept, r.held, w.log], ['remove', ['a'], [], []])
      assert.deepEqual([w.content('a').text, w.content('a').suspended, w.leave.waiting()], [SECRET, 0, []])
    }
  })

  test('a removal that fails half-way: what left goes back to the origin, what stayed is resumed', async () => {
    const w = new World()
    w.open('a', new Content(`${SECRET} a`))
    w.open('b', new Content(`${SECRET} b`))
    const r = await w.move([{ ...w.unit(['a', 'b']), remove: () => { w.panes.delete('a'); throw new Error(SECRET) } }])
    assert.deepEqual([r.stop?.step, r.done, r.kept, w.log], ['remove', [], ['a', 'b'], ['back a', 'restore']])
    assert.deepEqual([w.content('a').text, w.content('b').text, w.content('b').suspended], [`${SECRET} a`, `${SECRET} b`, 0])
  })

  test('the destination fails: built again in the origin, with its draft', async () => {
    for (const add of [() => { throw new Error(SECRET) }, () => {}]) {
      const w = new World()
      w.open('a', new Content(SECRET))
      const r = await w.move([{ ...w.unit(['a']), add }])
      assert.deepEqual([r.ok, r.stop?.step, r.done, r.kept, r.held], [false, 'add', [], ['a'], []])
      assert.equal(w.content('a').text, SECRET)
      assert.deepEqual(w.log, ['remove a', 'back a', 'restore'])
      assert.equal(w.notices.length, 1)
      w.noSecret(r)
    }
  })

  test('a frame that fails half-way: each pane is counted, every draft is back', async () => {
    const w = new World()
    for (const id of ['a', 'b', 'c', 'd']) w.open(id, new Content(`${SECRET} ${id}`))
    const unit = w.unit(['a', 'b', 'c'])
    const r = await w.move([{ ...unit, add: () => { w.open('a'); throw new Error(SECRET) } }, w.unit(['d'])])
    assert.deepEqual([r.ok, r.stop?.step, r.done, r.kept, r.missing, r.held], [false, 'add', ['a'], ['b', 'c', 'd'], [], []])
    for (const id of ['a', 'b', 'c', 'd']) assert.equal(w.content(id).text, `${SECRET} ${id}`)
    w.noSecret(r)
  })

  test('a frame moved pane by pane that fails half-way stops there', async () => {
    const w = new World()
    for (const id of ['a', 'b', 'c']) w.open(id, new Content(`${SECRET} ${id}`))
    const r = await w.move([w.unit(['a']), { ...w.unit(['b']), add: () => { throw new Error(SECRET) } }, w.unit(['c'])])
    assert.deepEqual([r.done, r.kept], [['a'], ['b', 'c']])
    for (const id of ['a', 'b', 'c']) assert.equal(w.content(id).text, `${SECRET} ${id}`)
  })

  test('neither the destination nor the origin: told to anyone, and `retry` builds the pane and gives its draft back', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.open('b')
    let broken = true
    const unit = w.unit(['a', 'b'])
    const fail = () => { throw new Error(SECRET) }
    const r = await w.move([{ ...unit, add: fail, back: ids => broken ? fail() : unit.back(ids) }], { actor: 'agent' })
    assert.deepEqual([r.ok, r.missing, r.held, r.kept, r.gone], [false, ['a', 'b'], ['a'], [], []])
    assert.deepEqual(w.notices.map(n => [n.ids, n.retry]), [[['a', 'b'], true]])
    assert.deepEqual(w.leave.waiting().map(x => x.id), ['a', 'b'])
    assert.equal(w.leave.retry('a'), 'failed')
    broken = false
    assert.deepEqual([w.leave.retry('a'), w.leave.retry('b'), w.leave.retry('a')], ['restored', 'restored', 'none'])
    assert.equal(w.content('a').text, SECRET)
    assert.ok(w.panes.has('b'))
    assert.deepEqual(w.leave.waiting(), [])
    w.noSecret(r)
  })

  for (const [name, refuse] of [['false', () => false], ['an error', () => { throw new Error(SECRET) }]] as const) {
    test(`\`restore\` gives ${name}: the pane moved, the draft stays in memory, and it is told and tried again`, async () => {
      const w = new World()
      w.open('a', new Content(SECRET))
      w.open('b')
      const to = new Content()
      const { restore } = to
      to.restore = refuse
      const r = await w.move([w.unit(['a'], () => to), w.unit(['b'])], { actor: 'agent' })
      assert.deepEqual([r.ok, r.stop?.step, r.done, r.kept, r.held], [false, 'restore', ['a'], ['b'], ['a']])
      assert.deepEqual(w.notices.map(n => [n.ids, n.retry]), [[['a'], true]])
      assert.equal(w.leave.retry('a'), 'failed')
      to.restore = restore
      assert.equal(w.leave.retry('a'), 'restored')
      assert.equal(to.text, SECRET)
      assert.equal(w.leave.retry('a'), 'none')
      w.noSecret(r)
    })
  }

  /** A pane that moved and whose draft is still held. */
  async function withHeld(): Promise<{ w: World; to: Content; restore: Content['restore'] }> {
    const w = new World()
    w.open('a', new Content(SECRET))
    const to = new Content()
    const { restore } = to
    to.restore = () => false
    await w.move([w.unit(['a'], () => to)])
    return { w, to, restore }
  }

  test('a held draft never overwrites what was typed since', async () => {
    const { w, to, restore } = await withHeld()
    to.restore = restore
    to.type('novo')
    assert.equal(w.leave.retry('a'), 'occupied')
    assert.equal(to.text, 'novo')
    to.type('')
    assert.equal(w.leave.retry('a'), 'restored')
    assert.equal(to.text, SECRET)
  })

  test('a sum given back in part can be tried again, for the rest only', async () => {
    const w = new World()
    const sumOf = (parts: Content[]) => sumWork(() => parts.map((work, i) => ({ key: `${i}`, work })))
    w.open('a', sumOf([new Content('um'), new Content('dois')]))
    const parts = [new Content()]
    const r = await w.move([w.unit(['a'], () => sumOf(parts) as Content)])
    assert.deepEqual([r.held, parts[0]!.text], [['a'], 'um'])
    parts.push(new Content())
    assert.equal(w.leave.retry('a'), 'restored')
    assert.deepEqual(parts.map(p => [p.text, p.rev]), [['um', 1], ['dois', 1]])
  })

  test('moving again keeps both drafts; closing asks about the one held, and only then drops it', async () => {
    const { w, to } = await withHeld()
    to.type('outro')
    assert.equal((await w.move([w.unit(['a'])])).ok, true)
    assert.equal(w.content('a').text, 'outro')
    assert.deepEqual(w.leave.waiting().map(x => x.id), ['a'])
    w.content('a').type('')
    w.answer = () => false
    assert.deepEqual((await w.close(['a'])).kept, ['a'])
    assert.deepEqual(w.questions[0]!.guides[0]!.labels, ['rascunho guardado que ainda não voltou'])
    assert.equal(w.leave.waiting().length, 1)
    assert.equal((await w.close(['a'], { actor: 'agent' })).stop?.reason, 'unsaved')
    w.answer = () => true
    assert.equal((await w.close(['a'])).ok, true)
    assert.deepEqual(w.leave.waiting(), [])
  })

  test('a pane in two units moves nothing; a unit that takes a pane it does not name is told', async () => {
    const w = new World()
    for (const id of ['a', 'b']) w.open(id)
    const twice = await w.move([w.unit(['a']), w.unit(['a', 'b'])])
    assert.deepEqual([twice.ok, w.log], [false, []])
    const unit = w.unit(['a'])
    const r = await w.move([{ ...unit, remove: () => { unit.remove(); w.panes.delete('b') } }, w.unit(['b'])])
    assert.deepEqual([r.ok, r.done, r.missing], [false, ['a'], ['b']])
    assert.deepEqual(w.notices.find(n => n.ids.includes('b'))?.retry, false)
  })

  test('the same move joins; another destination does not', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.content('a').movable = false
    const asked = deferred<boolean>()
    w.answer = () => asked.promise
    const first = w.move([w.unit(['a'])], { how: 'desk-1' })
    const same = w.move([w.unit(['a'])], { how: 'desk-1' })
    assert.equal((await w.move([w.unit(['a'])], { how: 'desk-2' })).stop?.reason, 'busy')
    asked.resolve(true)
    assert.equal(await first, await same)
    assert.equal(w.questions.length, 1)
    assert.deepEqual(w.log, ['remove a', 'add a'])
  })

  test('a notice that fails changes nothing: the draft is still held', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    w.notices.push = () => { throw new Error(SECRET) }
    const to = new Content()
    to.restore = () => false
    assert.deepEqual((await w.move([w.unit(['a'], () => to)])).held, ['a'])
    assert.equal(w.leave.waiting().length, 1)
  })
})

describe("the app's own requests follow the agent's rules", () => {
  const app = { actor: 'app' } as const

  test('something would be lost: refused, with no question and no notice, closing and moving', async () => {
    for (const kind of ['close', 'move'] as const) {
      for (const content of [new Content(SECRET), {}]) {
        const w = new World()
        w.open('a', content)
        if (content instanceof Content) content.movable = false
        const r = await (kind === 'close' ? w.leave.close({ ...app, panes: () => ['a'] }) : w.leave.move({ ...app, units: () => [w.unit(['a'])] }))
        assert.deepEqual([r.stop?.reason, r.kept, w.questions, w.notices, w.log, w.registered], ['unsaved', ['a'], [], [], [], []])
        w.noSecret(r)
      }
    }
  })

  test('nothing would be lost: it closes, and a draft moves along; the hook hears who asked', async () => {
    const w = new World()
    const heard: string[] = []
    w.hooks.push({ id: 'h', applies: () => true, run: (_view, actor) => { heard.push(actor); return true } })
    w.open('a')
    w.open('b', new Content(SECRET))
    assert.equal((await w.leave.close({ ...app, panes: () => ['a'] })).ok, true)
    assert.equal((await w.leave.move({ ...app, units: () => [w.unit(['b'])] })).ok, true)
    assert.deepEqual([heard, w.content('b').text, w.questions, w.notices], [['app'], SECRET, [], []])
  })

  test('a pinned pane, the caller\'s refusal, a cancelled or failed hook: refused in silence', async () => {
    const pinned = new World()
    pinned.open('a')
    pinned.pinned.add('a')
    assert.equal((await pinned.leave.move({ ...app, units: () => [pinned.unit(['a'])] })).stop?.reason, 'pinned')

    const refused = new World()
    refused.open('a')
    const r = await refused.leave.move({ ...app, units: () => [refused.unit(['a'])], refusal: () => 'no-desk' })
    assert.deepEqual([r.stop?.reason, r.stop?.refusal], ['refused', 'no-desk'])

    for (const [run, reason] of [[() => false, 'cancelled'], [() => { throw new Error(SECRET) }, 'failed']] as const) {
      const w = new World()
      w.hooks.push({ id: 'h', applies: () => true, run })
      w.open('a')
      const closed = await w.leave.close({ ...app, panes: () => ['a'] })
      assert.deepEqual([closed.stop?.reason, closed.kept, w.notices], [reason, ['a'], []])
      w.noSecret(closed)
    }
    assert.deepEqual([pinned.notices, refused.notices], [[], []])
  })

  test('it meets the others: the same request joins; with any other actor\'s, or another destination, it is busy', async () => {
    const w = new World()
    w.open('a')
    const saved = deferred<boolean>()
    w.content('a').settle = () => saved.promise
    const move = (how: string, actor: 'app' | 'agent' | 'person' = 'app') => w.leave.move({ actor, how, units: () => [w.unit(['a'])] })
    const first = move('home')
    const same = move('home')
    const others = await Promise.all([move('queue'), move('home', 'agent'), move('home', 'person')])
    assert.deepEqual(others.map(r => r.stop?.reason), ['busy', 'busy', 'busy'])
    assert.equal(w.notices.length, 1, 'only the person is told')
    saved.resolve(true)
    assert.equal(await first, await same)
    assert.deepEqual([(await first).ok, w.log.filter(l => l.startsWith('add'))], [true, ['add a']])
  })

  test('one deadline for the whole request, cancelled at its end', async () => {
    const w = new World()
    const second = new Content()
    second.settle = async () => true
    w.open('a')
    w.content('a').settle = async () => { w.open('a', second); return true }
    assert.equal((await w.leave.close({ ...app, panes: () => ['a'] })).ok, true)
    assert.deepEqual(w.timers.map(t => [t.ms, t.on]), [[SETTLE_MS, false]])

    const late = new World()
    late.open('a')
    late.content('a').settle = () => new Promise(() => {})
    const closing = late.leave.close({ ...app, panes: () => ['a'] })
    await tick()
    late.expire()
    const r = await closing
    assert.deepEqual([r.stop?.reason, r.kept, late.notices], ['unsaved', ['a'], []])
  })

  test('a draft that could not be given back is still told, as for the others', async () => {
    const w = new World()
    w.open('a', new Content(SECRET))
    const to = new Content()
    to.restore = () => false
    const r = await w.leave.move({ ...app, units: () => [w.unit(['a'], () => to)] })
    assert.deepEqual([r.held, w.notices.map(n => n.retry), w.leave.waiting().length], [['a'], [true], 1])
    w.noSecret(r)
  })
})
