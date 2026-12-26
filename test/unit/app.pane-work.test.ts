// What a pane would lose (app/renderer/pane-work.ts): reading it never turns a doubt into "nothing", and a content that
// embeds others answers for each one, with its own id, draft and suspension.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { captureWork, holdsWork, moveKeepingWork, pendingOf, readPending, restoreWork, settleForOwner, settleTold, sumWork, suspendWork, UNKNOWN_LABEL, workOf, type PaneWork, type PaneWorkDeclaration, type PendingItem } from '../../app/renderer/pane-work.ts'

const item = (id: string, movable = true): PendingItem => ({ id, label: `rótulo ${id}`, movable })
const carrying = { capture: () => 'x', restore: () => true }

/** A content with one field; a part of a sum. */
function field(text: string): PaneWork & { text: string; suspended: number } {
  return {
    text,
    suspended: 0,
    pending() { return this.text ? [item('field')] : [] },
    capture() { return this.text },
    restore(draft) { this.text = draft as string; return true },
    leaving() { this.suspended++; return () => { this.suspended-- } },
  }
}

describe('pane work: reading what is pending', () => {
  test('a type with nothing to lose has nothing, whatever its content', () => {
    assert.deepEqual(readPending({ none: 'só mostra' }, { pending: () => [item('a')] }), [])
  })

  test('no declaration, an invalid one, or a content that does not answer: unknown', () => {
    const content = { pending: () => [] }
    for (const declared of [undefined, 'other', {}, { none: ' ' }, null] as unknown as PaneWorkDeclaration[]) {
      assert.equal(readPending(declared, content), 'unknown')
      assert.equal(workOf(declared, content), undefined)
    }
    for (const none of [{}, undefined, null, 'x']) assert.equal(readPending('content', none), 'unknown')
  })

  test('an error in `pending`, also in reaching it, is unknown', () => {
    assert.equal(readPending('content', { pending: () => { throw new Error('segredo') } }), 'unknown')
    assert.equal(readPending('content', { get pending() { throw new Error('segredo') } }), 'unknown')
  })

  test('a malformed answer is unknown, never nothing', () => {
    for (const answer of [undefined, null, {}, Promise.resolve([]), [null], [{ id: '', label: 'a', movable: true }], [{ id: 'a' }]]) {
      assert.equal(readPending('content', { pending: () => answer }), 'unknown')
    }
    assert.equal(readPending('content', { pending: () => 'unknown' }), 'unknown')
  })

  test('the answer is a copy: the content may change its own array later', () => {
    const own = [item('a')]
    const read = pendingOf({ pending: () => own, ...carrying })
    own[0]!.id = 'b'
    own.push(item('c'))
    assert.deepEqual(read, [item('a')])
  })

  test('`mustSave` is kept only when it is true, through sums too', () => {
    const items = [true, false, 1, undefined].map((mustSave, i) => ({ ...item(`${i}`), mustSave })) as unknown as PendingItem[]
    const work: PaneWork = { pending: () => items, ...carrying }
    const inner = sumWork(() => [{ key: 'own', work }])
    for (const w of [work, inner, sumWork(() => [{ key: 'embedded', work: inner }])]) {
      assert.deepEqual((pendingOf(w) as readonly PendingItem[]).map(i => 'mustSave' in i && i.mustSave), [true, false, false, false])
    }
  })

  test('nothing is movable without both `capture` and `restore`', () => {
    const pending = () => [item('a'), item('b', false)]
    assert.deepEqual(pendingOf({ pending }), [item('a', false), item('b', false)])
    assert.deepEqual(pendingOf({ pending, capture: () => 'x' }), [item('a', false), item('b', false)])
    assert.deepEqual(pendingOf({ pending, ...carrying }), [item('a'), item('b', false)])
  })
})

describe('pane work: capturing, giving back, suspending', () => {
  test('captures only when something can be given back, or when there is no way to know', () => {
    const work: PaneWork = { pending: () => [], ...carrying }
    assert.equal(captureWork(work, []), undefined)
    assert.equal(captureWork(work, [item('a', false)]), undefined)
    assert.deepEqual(captureWork(work, [item('a', false), item('b')]), { value: 'x' })
    assert.deepEqual(captureWork(work, 'unknown'), { value: 'x' })
    assert.equal(captureWork({ pending: () => 'unknown' }, 'unknown'), undefined)
    assert.equal(captureWork(undefined, 'unknown'), undefined)
  })

  test('throws when what can be given back is not taken, synchronously', async () => {
    const base = { pending: () => [item('a')], restore: () => true }
    assert.throws(() => captureWork({ ...base, capture: () => undefined }, [item('a')]))
    assert.throws(() => captureWork({ ...base, capture: () => { throw new Error('x') } }, [item('a')]))
    assert.throws(() => captureWork({ ...base, capture: () => Promise.reject(new Error('segredo')) }, [item('a')]), /synchronous/)
    await new Promise(resolve => setImmediate(resolve)) // the rejection above is never an unhandled one
  })

  test('only a plain true counts as given back', () => {
    const restore = (answer: unknown) => restoreWork({ pending: () => [], restore: () => answer as boolean }, 'x')
    assert.equal(restore(true), true)
    for (const answer of [false, undefined, 1, Promise.resolve(true)]) assert.equal(restore(answer), false)
    assert.equal(restoreWork({ pending: () => [], restore: () => { throw new Error('x') } }, 'x'), false)
    assert.equal(restoreWork(undefined, 'x'), false)
  })

  test('a `leaving` with no undo is an error', () => {
    assert.throws(() => suspendWork({ pending: () => [], leaving: (() => {}) as unknown as PaneWork['leaving'] & (() => () => void) }), /no undo/)
    suspendWork({ pending: () => [] })()
  })
})

describe('pane work: a content that embeds others', () => {
  test('the same id in two parts, or one built from the key, never clashes', () => {
    const part = (...ids: string[]): PaneWork => ({ pending: () => ids.map(id => item(id)), ...carrying })
    const sum = sumWork(() => [{ key: 'a', work: part('b/c', '"],["') }, { key: 'a/b', work: part('c', 'b/c') }])
    const ids = (sum.pending() as readonly PendingItem[]).map(i => i.id)
    assert.equal(ids.length, 4)
    assert.equal(new Set(ids).size, 4)
  })

  test('a part that cannot give back, with something pending, is not movable; the others stay movable', () => {
    const sum = sumWork(() => [{ key: 'own', work: { pending: () => [item('a')] } }, { key: 'channel', work: field('oi') }])
    assert.deepEqual((sum.pending() as readonly PendingItem[]).map(i => i.movable), [false, true])
  })

  test('a part that cannot tell is an item that cannot move, and does not hide the others', () => {
    const sum = sumWork(() => [{ key: 'own', work: { pending: () => { throw new Error('x') } } }, { key: 'channel', work: field('oi') }])
    const items = pendingOf(sum) as readonly PendingItem[]
    assert.deepEqual(items.map(i => [i.label, i.movable]), [[UNKNOWN_LABEL, false], ['rótulo field', true]])
  })

  test('two parts with one key: unknown, and nothing is captured', () => {
    const sum = sumWork(() => [{ key: 'a', work: field('1') }, { key: 'a', work: field('2') }])
    assert.equal(pendingOf(sum), 'unknown')
    assert.throws(() => sum.capture!())
  })

  test('each part gets its own draft back, sums within sums too', () => {
    const build = (a: string, b: string, c: string) => {
      const parts = [field(a), field(b), field(c)] as const
      const inner = sumWork(() => [{ key: 'own', work: parts[1] }, { key: 'channel', work: parts[2] }])
      return { parts, sum: sumWork(() => [{ key: 'own', work: parts[0] }, { key: 'effort', work: inner }]) }
    }
    const from = build('um', '', 'três')
    const to = build('', '', '')
    const captured = captureWork(from.sum, pendingOf(from.sum))
    assert.equal(restoreWork(to.sum, captured!.value), true)
    assert.deepEqual(to.parts.map(p => p.text), ['um', '', 'três'])
  })

  test('a part that is not there yet is given back later, and what was given back is not given again', () => {
    const own = field('um')
    const draft = sumWork(() => [{ key: 'own', work: own }, { key: 'channel', work: field('dois') }]).capture!()
    const newOwn = field('')
    const parts: Array<{ key: string; work: PaneWork }> = [{ key: 'own', work: newOwn }]
    const sum = sumWork(() => parts)
    assert.equal(sum.restore!(draft), false)
    assert.equal(newOwn.text, 'um')
    newOwn.text = 'um, mudado depois'
    const channel = field('')
    parts.push({ key: 'channel', work: channel })
    assert.equal(sum.restore!(draft), true)
    assert.equal(newOwn.text, 'um, mudado depois')
    assert.equal(channel.text, 'dois')
    assert.equal(sum.restore!('something else'), false)
  })

  test('an error in one part does not stop the others from getting theirs', () => {
    const draft = sumWork(() => [{ key: 'own', work: field('um') }, { key: 'channel', work: field('dois') }]).capture!()
    const channel = field('')
    const broken: PaneWork = { pending: () => [], restore: () => { throw new Error('x') } }
    assert.equal(sumWork(() => [{ key: 'own', work: broken }, { key: 'channel', work: channel }]).restore!(draft), false)
    assert.equal(channel.text, 'dois')
  })

  test('saving: every part that saves has to', async () => {
    const part = (settle?: () => Promise<boolean>): PaneWork => ({ pending: () => [], ...(settle ? { settle } : {}) })
    const settle = (...works: PaneWork[]) => sumWork(() => works.map((work, i) => ({ key: `${i}`, work }))).settle!()
    assert.equal(await settle(part(), part(async () => true)), true)
    assert.equal(await settle(part(async () => true), part(async () => false)), false)
    assert.equal(await settle(part(async () => { throw new Error('x') })), false)
  })

  test('suspending: each part, undone together; a failure undoes the ones already suspended', () => {
    const a = field('1')
    const b = field('2')
    const undo = sumWork(() => [{ key: 'a', work: a }, { key: 'b', work: b }]).leaving!()
    assert.deepEqual([a.suspended, b.suspended], [1, 1])
    undo()
    undo()
    assert.deepEqual([a.suspended, b.suspended], [0, 0])
    const broken: PaneWork = { pending: () => [], leaving: () => { throw new Error('x') } }
    assert.throws(() => sumWork(() => [{ key: 'a', work: a }, { key: 'c', work: broken }]).leaving!())
    assert.equal(a.suspended, 0)
  })
})

describe('pane work: an owner closing or moving with no question (the type settles from its declaration)', () => {
  test('nothing to lose, no declaration, or an instance that does not answer: safe, as before the contract', async () => {
    assert.equal(await settleForOwner({ none: 'só mostra' }, { pending: () => [item('a')] }), true)
    assert.equal(await settleForOwner(undefined, { pending: () => [item('a')] }), true)
    assert.equal(await settleForOwner('content', {}), true)
  })

  test('what saves by itself is saved, then nothing may be left', async () => {
    let dirty = true
    const note: PaneWork = { pending: () => dirty ? [{ ...item('t', false), mustSave: true }] : [], settle: async () => { dirty = false; return true } }
    assert.equal(await settleForOwner('content', note), true)
    assert.equal(dirty, false)
  })

  test('a draft that does not save itself, a failed save, an error or a doubt: not safe', async () => {
    assert.equal(await settleForOwner('content', { pending: () => [item('draft', false)] }), false)
    assert.equal(await settleForOwner('content', { pending: () => [], settle: async () => false }), false)
    assert.equal(await settleForOwner('content', { pending: () => [], settle: async () => { throw new Error('x') } }), false)
    assert.equal(await settleForOwner('content', { pending: () => { throw new Error('x') } }), false)
    assert.equal(await settleForOwner('content', { pending: () => [], settle: async () => true }), true)
  })
})

describe('pane work: an owner waits for the save to end', () => {
  /** A save that ends by hand, and a clock moved by hand. */
  function slow() {
    let now = 0
    let timers: { at: number; fn: () => void }[] = []
    const clock = {
      now: () => now,
      after: (ms: number, fn: () => void) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter(x => x !== t) } },
    }
    const pass = async (ms: number): Promise<void> => {
      const until = now + ms
      for (let next; (next = timers.filter(t => t.at <= until).sort((a, b) => a.at - b.at)[0]);) { timers = timers.filter(t => t !== next); now = next.at; next.fn() }
      now = until
      await new Promise(r => setImmediate(r))
    }
    const save = Promise.withResolvers<boolean>()
    const said: string[] = []
    let answer: boolean | undefined
    const done = settleTold('content', { pending: () => [], settle: () => save.promise }, t => said.push(t), clock).then(a => { answer = a })
    return { pass, save, said, done, answer: () => answer, timers: () => timers.length }
  }

  test('a save of ten minutes is waited for, told sparsely, and its answer is the one given', async () => {
    for (const saved of [true, false]) {
      const s = slow()
      await s.pass(13_000)
      assert.deepEqual([s.answer(), s.said], [undefined, []])
      await s.pass(587_000)
      assert.equal(s.answer(), undefined)
      assert.deepEqual(s.said, ['is still waited for after 30 s', 'is still waited for after 330 s'])
      s.save.resolve(saved)
      await s.done
      assert.equal(s.answer(), saved)
      assert.equal(s.said.at(-1), 'is no longer waited for, after 600 s')
      assert.equal(s.timers(), 0)
    }
  })

  test('a save that breaks ends the wait: not safe, and nothing keeps counting', async () => {
    const s = slow()
    s.save.reject(new Error('x'))
    await s.done
    assert.deepEqual([s.answer(), s.said, s.timers()], [false, [], 0])
  })
})

describe('pane work: a move with no question (moveToDesk)', () => {
  /** A content that holds `items`, gives back what it took, and is rebuilt by the move. */
  function moving(items: PendingItem[] | 'throws') {
    const log: string[] = []
    let instance: PaneWork & { draft?: unknown } = {
      pending: () => { if (items === 'throws') throw new Error('x'); return items },
      capture: () => 'rascunho',
      restore(d) { log.push('restore'); this.draft = d; return true },
    }
    const move = (ok = true) => () => { log.push('move'); if (ok) instance = { ...instance, draft: undefined }; return ok }
    return { log, now: () => instance, move }
  }

  test('nothing pending: it moves', () => {
    const m = moving([])
    assert.equal(moveKeepingWork('content', m.now, m.move()), true)
    assert.deepEqual(m.log, ['move'])
  })

  test('everything pending travels: it moves and the rebuilt instance gets the draft', () => {
    const m = moving([item('a')])
    assert.equal(moveKeepingWork('content', m.now, m.move()), true)
    assert.deepEqual(m.log, ['move', 'restore'])
    assert.equal(m.now().draft, 'rascunho')
  })

  test('something that cannot travel, still saving, or a doubt: it does not move', () => {
    for (const items of [[item('a', false)], [{ ...item('a'), mustSave: true as const }], 'throws' as const]) {
      const m = moving(items)
      assert.equal(moveKeepingWork('content', m.now, m.move()), false)
      assert.deepEqual(m.log, [], JSON.stringify(items))
    }
  })

  test('a type with nothing to lose, or an instance that does not answer: it moves; a refused move is false', () => {
    const m = moving([item('a', false)])
    assert.equal(moveKeepingWork({ none: 'só mostra' }, m.now, m.move()), true)
    assert.equal(moveKeepingWork('content', () => ({}), m.move()), true)
    assert.equal(moveKeepingWork('content', () => undefined, m.move(false)), false)
  })

  test('holdsWork: pending or a doubt holds; nothing, no declaration of content, or no answer does not', () => {
    assert.equal(holdsWork('content', { pending: () => [item('a')] }), true)
    assert.equal(holdsWork('content', { pending: () => 'x' }), true)
    assert.equal(holdsWork('content', { pending: () => [] }), false)
    assert.equal(holdsWork({ none: 'só mostra' }, { pending: () => [item('a')] }), false)
    assert.equal(holdsWork('content', {}), false)
  })
})
