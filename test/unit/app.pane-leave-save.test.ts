// What saves by itself (`PendingItem.mustSave`) is never offered to be discarded when panes close or move
// (app/renderer/pane-leave.ts), no request leaves its panes stuck, and 'busy' says what is in course. The window is a map
// of panes; the notes are stand-ins that, like the real one, write whatever is still unsaved when they go away.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { PaneLeave, type CloseHook, type LeaveActor, type LeaveNotice, type LeaveQuestion, type LeaveResult, type LeaveView, type MoveUnit } from '../../app/renderer/pane-leave.ts'
import { sumWork, type PaneWork, type PendingItem } from '../../app/renderer/pane-work.ts'

const ACTORS: readonly LeaveActor[] = ['person', 'agent', 'remote']
const KINDS = ['close', 'move'] as const
type Kind = typeof KINDS[number]

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

/** A content with a field that can be discarded, or carried by a move. */
class Field implements PaneWork {
  text: string
  rev = 0
  movable = false
  settle?: () => Promise<boolean>
  constructor(text = '') { this.text = text }
  type(text: string): void { this.text = text; this.rev++ }
  pending(): PendingItem[] { return this.text ? [{ id: `field@${this.rev}`, label: 'mensagem não enviada', movable: this.movable }] : [] }
  capture(): unknown { return this.text }
  restore(draft: unknown): boolean { this.type(draft as string); return true }
}

/** A content that saves by itself. */
class Note implements PaneWork {
  dirty = false
  conflict = false
  rev = 0
  saves = 0
  movable = false
  edit(): void { this.dirty = true; this.rev++ }
  clash(): void { this.edit(); this.conflict = true }
  pending(): PendingItem[] {
    return this.dirty || this.conflict ? [{ id: `note@${this.rev}`, label: 'texto da nota', movable: this.movable, mustSave: true }] : []
  }
  async settle(): Promise<boolean> {
    this.saves++
    if (this.conflict) return false
    this.dirty = false
    return true
  }
  capture(): unknown { return 'x' }
  restore(): boolean { return true }
}

class World {
  panes = new Map<string, LeaveView>()
  /** Every note of the window, to see what each would write on its way out. */
  notes: Note[] = []
  questions: LeaveQuestion[] = []
  notices: LeaveNotice[] = []
  removed: string[] = []
  hooks: CloseHook[] = []
  answer: (q: LeaveQuestion) => boolean | Promise<boolean> = () => { throw new Error('asked') }
  viewing = (id: string): LeaveView | undefined => this.panes.get(id)
  notifying = (n: LeaveNotice): void => { this.notices.push(n) }
  cancelling = (): void => {}
  readonly leave = new PaneLeave({
    view: id => this.viewing(id),
    isPinned: () => false,
    ask: async q => { this.questions.push(q); return this.answer(q) },
    notify: n => this.notifying(n),
    remove: v => this.take(v.id),
    hooks: this.hooks,
    timer: () => () => this.cancelling(),
  })

  open(id: string, instance: object): void { this.panes.set(id, { id, title: `Guia ${id}`, instance, work: 'content' }) }

  take(id: string): void {
    for (const n of this.notes) assert.equal(n.dirty || n.conflict, false, `${id} went with a note still to save`)
    this.removed.push(id)
    this.panes.delete(id)
  }

  unit(ids: readonly string[]): MoveUnit {
    const build = (which: readonly string[]): void => { for (const id of which) this.open(id, new Field()) }
    return { ids, remove: () => { for (const id of ids) this.take(id) }, add: () => build(ids), back: build }
  }

  go(kind: Kind, ids: readonly string[], actor: LeaveActor = 'person'): Promise<LeaveResult> {
    return kind === 'close' ? this.leave.close({ actor, panes: () => ids }) : this.leave.move({ actor, units: () => ids.map(id => this.unit([id])) })
  }
}

/** A window with a note ('note', alone or inside a sum) and a pane that takes long to save ('slow'). */
function slowWorld(summed: boolean): { w: World; note: Note; own: Field; release: () => void } {
  const w = new World()
  const note = new Note()
  const own = new Field()
  w.notes.push(note)
  w.open('note', summed ? sumWork(() => [{ key: 'own', work: own }, { key: 'note', work: note }]) : note)
  const slow = new Field()
  let release = (): void => {}
  const wait = new Promise<boolean>(resolve => { release = () => resolve(true) })
  slow.settle = () => wait
  w.open('slow', slow)
  return { w, note, own, release: () => release() }
}

function assertUnsaved(r: LeaveResult, at: readonly string[]): void {
  assert.equal(r.stop?.reason, 'unsaved')
  assert.deepEqual(r.stop?.at, at)
  assert.match(r.stop!.message, /^Não deu para salvar\./)
}

describe('what saves by itself: the note saved, and something comes up while another pane saves', () => {
  for (const kind of KINDS) {
    for (const summed of [false, true]) {
      const where = `${kind}${summed ? ', inside a sum' : ''}`

      test(`an edit is saved too, with no question (${where})`, async () => {
        const { w, note, release } = slowWorld(summed)
        w.answer = () => true
        const going = w.go(kind, ['note', 'slow'])
        await tick()
        note.edit()
        release()
        assert.equal((await going).ok, true)
        assert.deepEqual(w.questions, [])
        assert.equal(note.saves, 2)
      })

      test(`a conflict keeps everything, with no question (${where})`, async () => {
        const { w, note, release } = slowWorld(summed)
        w.answer = () => true
        const going = w.go(kind, ['note', 'slow'])
        await tick()
        note.clash()
        release()
        const r = await going
        assertUnsaved(r, ['note'])
        assert.deepEqual([r.kept, w.questions, w.removed], [['note', 'slow'], [], []])
      })
    }

    test(`with something that can be discarded too: saves first, and asks only about that (${kind})`, async () => {
      const { w, note, own, release } = slowWorld(true)
      w.answer = () => { assert.equal(note.dirty, false, 'asked before saving'); return true }
      own.type('abc')
      const going = w.go(kind, ['note', 'slow'])
      await tick()
      note.edit()
      release()
      assert.equal((await going).ok, true)
      assert.deepEqual(w.questions.map(q => q.guides), [[{ id: 'note', title: 'Guia note', labels: ['mensagem não enviada'] }]])
    })

    test(`an agent and a remote: the refusal names only what can be discarded (${kind})`, async () => {
      for (const actor of ['agent', 'remote'] as const) {
        const { w, note, own, release } = slowWorld(true)
        own.type('abc')
        const going = w.go(kind, ['note', 'slow'], actor)
        await tick()
        note.edit()
        release()
        assert.equal((await going).stop?.message, 'Isto pode se perder: mensagem não enviada. Decida no computador.')
        assert.equal(note.dirty, false)
      }
    })

    test(`it comes up during the question: saved, without asking again (${kind})`, async () => {
      const w = new World()
      const note = new Note()
      w.notes.push(note)
      w.open('note', note)
      w.open('a', new Field('abc'))
      w.answer = () => { note.edit(); return true }
      assert.equal((await w.go(kind, ['note', 'a'])).ok, true)
      assert.equal(w.questions.length, 1)
    })

    test(`it never goes away, whoever asks and whatever \`movable\` says: unsaved, no question, and it ends (${kind})`, async () => {
      for (const actor of ACTORS) {
        for (const movable of [false, true]) {
          for (const saves of [false, true]) {
            const w = new World()
            let settles = 0
            let rev = 0
            const pending = (): PendingItem[] => [{ id: `${rev++}`, label: 'texto da nota', movable, mustSave: true }]
            w.open('a', new Field())
            w.open('b', { pending, capture: () => 'x', restore: () => true, ...(saves ? { settle: async () => { settles++; return true } } : {}) })
            const r = await w.go(kind, ['a', 'b'], actor)
            assertUnsaved(r, ['b'])
            assert.deepEqual([r.kept, w.questions, w.removed], [['a', 'b'], [], []])
            assert.ok(settles <= 10, `${settles}`)
          }
        }
      }
    })

    test(`it comes back with every answer, together with something new to ask about: it still ends (${kind})`, async () => {
      const w = new World()
      const note = new Note()
      const field = new Field('abc')
      w.open('note', note)
      w.open('a', field)
      w.answer = () => { note.edit(); field.type('abc'); return w.questions.length < 50 }
      assertUnsaved(await w.go(kind, ['note', 'a']), ['note'])
      assert.ok(w.questions.length <= 10, `${w.questions.length}`)
      assert.deepEqual(w.removed, [])
    })
  }

  test('a conflict during a hook: what is left stays', async () => {
    const w = new World()
    const note = new Note()
    w.notes.push(note)
    w.open('t1', new Field())
    w.open('t2', new Field())
    w.open('note', note)
    w.hooks.push({ id: 'h', applies: v => v.id.startsWith('t'), run: async v => { if (v.id === 't2') note.clash(); return true } })
    const r = await w.go('close', ['t1', 't2', 'note'])
    assertUnsaved(r, ['note'])
    assert.deepEqual([r.done, r.kept, w.questions], [['t1'], ['t2', 'note'], []])
  })
})

describe('an agent and a remote', () => {
  test('a pane with nothing pending closes and moves, with no refusal, question or notice', async () => {
    for (const kind of KINDS) {
      for (const actor of ['agent', 'remote'] as const) {
        const w = new World()
        w.open('a', new Field())
        w.open('note', new Note())
        const r = await w.go(kind, ['a', 'note'], actor)
        assert.deepEqual([r.ok, r.done, w.questions, w.notices], [true, ['a', 'note'], [], []])
      }
    }
  })
})

describe('no pane gets stuck: a new request about the same panes is accepted', () => {
  const boom = (): never => { throw new Error('x') }
  /** `how` sets the failure up and gives its undo; `step` is where it must stop (undefined: no failure). */
  const cases: Array<{ name: string; kind: Kind; reason?: string; step?: string; how(w: World): () => void }> = [
    ...KINDS.flatMap(kind => [
      { name: 'ends well', kind, how: () => () => {} },
      { name: 'is cancelled', kind, reason: 'cancelled', how: (w: World) => { w.open('a', new Field('abc')); w.answer = () => false; return () => { w.answer = () => true } } },
      { name: 'fails to ask', kind, reason: 'failed', step: 'ask', how: (w: World) => { w.open('a', new Field('abc')); return () => { w.answer = () => true } } },
      { name: 'does not save', kind, reason: 'unsaved', how: (w: World) => { const f = new Field(); f.settle = async () => false; w.open('a', f); return () => { delete f.settle } } },
      { name: 'has a `view` that throws', kind, reason: 'failed', step: 'prepare', how: (w: World) => { const { viewing } = w; w.viewing = boom; return () => { w.viewing = viewing } } },
      { name: 'has a `notify` that throws', kind, reason: 'unsaved', how: (w: World) => { const f = new Field(); f.settle = async () => false; w.open('a', f); w.notifying = boom; return () => { delete f.settle } } },
      { name: 'has a timer that cannot be cancelled', kind, reason: 'failed', step: 'prepare', how: (w: World) => { const f = new Field(); f.settle = async () => true; w.open('a', f); w.cancelling = boom; return () => { w.cancelling = () => {} } } },
      { name: 'fails in `leaving`', kind, reason: 'failed', step: 'leaving', how: (w: World) => { w.open('a', { pending: () => [], leaving: boom }); return () => w.open('a', new Field()) } },
    ]),
    { name: 'fails in a hook', kind: 'close', reason: 'failed', step: 'hook', how: w => { w.hooks.push({ id: 'h', applies: () => true, run: boom }); return () => { w.hooks.length = 0 } } },
    { name: 'fails to remove', kind: 'close', reason: 'failed', step: 'remove', how: w => { w.take = boom; return () => { w.take = id => { w.panes.delete(id) } } } },
    { name: 'fails to remove', kind: 'move', reason: 'failed', step: 'remove', how: w => { w.take = boom; return () => { w.take = id => { w.panes.delete(id) } } } },
    {
      name: 'fails to capture', kind: 'move', reason: 'failed', step: 'capture',
      how: w => { const f = new Field('abc'); f.movable = true; f.capture = boom; w.open('a', f); return () => { f.type('') } },
    },
    {
      name: 'fails to add', kind: 'move', reason: 'failed', step: 'add',
      how: w => { const { unit } = w; w.unit = ids => ({ ...unit.call(w, ids), add: boom }); return () => { w.unit = unit } },
    },
    {
      name: 'fails to give back', kind: 'move', reason: 'failed', step: 'restore',
      how: w => {
        const f = new Field('abc')
        f.movable = true
        w.open('a', f)
        const { unit } = w
        w.unit = ids => ({ ...unit.call(w, ids), add: () => { for (const id of ids) { const g = new Field(); g.restore = () => false; w.open(id, g) } } })
        return () => { w.unit = unit }
      },
    },
  ]
  for (const c of cases) {
    // An agent's request keeps one timer until its end, the person's only while it saves.
    for (const actor of c.name.includes('timer') ? ACTORS : ['person'] as const) {
      test(`after a ${c.kind} that ${c.name} (${actor})`, async () => {
        const w = new World()
        w.open('a', new Field())
        w.open('b', new Field())
        const undo = c.how(w)
        const first = await w.go(c.kind, ['a', 'b'], actor)
        // An agent's timer is cancelled after everything else is done, so failing there fails nothing.
        if (actor === 'person') assert.deepEqual([first.stop?.reason, first.stop?.step], [c.reason, c.step])
        undo()
        for (const id of ['a', 'b']) if (!w.panes.has(id)) w.open(id, new Field())
        w.answer = () => true
        for (const kind of ['move', 'close'] as const) assert.equal((await w.go(kind, ['a', 'b'])).ok, true, kind)
      })
    }
  }

  test('after `panes()` or `units()` throws, at once or while it asks', async () => {
    const w = new World()
    w.open('a', new Field('abc'))
    assert.equal((await w.leave.close({ actor: 'person', panes: boom })).stop?.step, 'prepare')
    assert.equal((await w.leave.move({ actor: 'person', units: boom })).stop?.step, 'prepare')
    let broken = false
    w.answer = () => { broken = true; return true }
    assert.equal((await w.leave.close({ actor: 'person', panes: () => broken ? boom() : ['a'] })).stop?.step, 'prepare')
    broken = false
    assert.equal((await w.leave.move({ actor: 'person', units: () => broken ? boom() : [w.unit(['a'])] })).stop?.step, 'prepare')
    assert.equal((await w.go('close', ['a'])).ok, true)
  })
})

describe('busy: the message says what is in course, and with which panes', () => {
  /** Requests of the given kinds, waiting for an answer, then one to close all the panes. */
  async function busy(going: ReadonlyArray<readonly [Kind, readonly string[]]>, setUp: (w: World) => void = () => {}): Promise<LeaveResult> {
    const w = new World()
    let finish = (): void => {}
    const wait = new Promise<boolean>(resolve => { finish = () => resolve(false) })
    w.answer = () => wait
    for (const [, ids] of going) for (const id of ids) w.open(id, new Field('conteúdo-secreto'))
    w.open('free', new Field())
    const first = going.map(([kind, ids]) => w.go(kind, ids))
    await tick()
    const { viewing } = w
    setUp(w)
    const r = await w.go('close', [...going.flatMap(([, ids]) => ids), 'free'])
    w.viewing = viewing
    finish()
    await Promise.all(first)
    assert.equal(r.stop?.reason, 'busy')
    assert.doesNotMatch(r.stop!.message, /secreto|free/)
    return r
  }

  test('closing, moving, or both', async () => {
    assert.equal((await busy([['close', ['a']]])).stop?.message, 'Outro fechamento já está em andamento com: “Guia a”.')
    assert.equal((await busy([['move', ['a', 'b']]])).stop?.message, 'Outra mudança de lugar já está em andamento com: “Guia a”, “Guia b”.')
    assert.equal((await busy([['close', ['a']], ['move', ['b']]])).stop?.message, 'Outro fechamento ou outra mudança de lugar já está em andamento com: “Guia a”, “Guia b”.')
  })

  test('up to three, then how many more', async () => {
    assert.match((await busy([['close', ['a', 'b', 'c']]])).stop!.message, /: “Guia a”, “Guia b”, “Guia c”\.$/)
    assert.match((await busy([['close', ['a', 'b', 'c', 'd', 'e']]])).stop!.message, /: “Guia a”, “Guia b”, “Guia c” e mais 2\.$/)
  })

  test('a title that cannot be read gets a generic text', async () => {
    const broken: Array<(id: string) => LeaveView | undefined> = [
      () => { throw new Error('conteúdo-secreto') },
      () => undefined,
      id => ({ id, title: ' ', instance: {}, work: 'content' }),
    ]
    for (const viewing of broken) {
      const r = await busy([['close', ['a']]], w => { w.viewing = viewing })
      assert.equal(r.stop?.message, 'Outro fechamento já está em andamento com: guia sem título.')
    }
  })
})
