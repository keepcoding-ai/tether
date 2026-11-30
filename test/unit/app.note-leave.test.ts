// A note with something unsaved neither closes nor moves: the real NotePanel (support/note-panel-rig.ts) under the real
// PaneLeave. The window around them is simulated: which panes are open, their removal, the move's units, the question and
// the clock. The app's own ways to close and move do not go through PaneLeave yet, so nothing here says what they do; the
// last block removes the panel directly, to show that the text these tests keep really is at risk.
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { PaneLeave, type LeaveActor, type LeaveQuestion, type LeaveResult, type LeaveView, type MoveUnit } from '../../app/renderer/pane-leave.ts'
import { drain, FAILED_READ, gate, pass, Rig, shownButton, shownTexts, type Note, type Read, type Written } from './support/note-panel-rig.ts'

const ACTORS: readonly LeaveActor[] = ['person', 'agent', 'remote']
const KINDS = ['close', 'move'] as const
type Kind = typeof KINDS[number]

let rig: Rig
let w: World
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); mock.method(console, 'error', () => {}); rig = new Rig(); w = new World() })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

/** The simulated window. A pane keeps its id when it moves; its content is built again. */
class World {
  readonly panes = new Map<string, LeaveView>()
  readonly questions: LeaveQuestion[] = []
  private readonly clock = new Set<() => void>()
  private readonly leave = new PaneLeave({
    view: id => this.panes.get(id),
    isPinned: () => false,
    // Confirms: a note offered to be discarded would go.
    ask: async q => { this.questions.push(q); return true },
    notify: () => {},
    remove: v => this.take(v.id),
    hooks: [],
    timer: (_ms, fn) => { this.clock.add(fn); return () => { this.clock.delete(fn) } },
  })

  show(id: string, instance: object): void { this.panes.set(id, { id, title: id, instance, work: 'content' }) }

  at(id: string): Note { return this.panes.get(id)!.instance as Note }

  private take(id: string): void {
    this.at(id).dispose()
    this.panes.delete(id)
  }

  private unit(id: string): MoveUnit {
    const build = (): void => this.show(id, rig.build())
    return { ids: [id], remove: () => this.take(id), add: build, back: build }
  }

  go(kind: Kind, ids: readonly string[], actor: LeaveActor = 'person'): Promise<LeaveResult> {
    return kind === 'close' ? this.leave.close({ actor, panes: () => ids }) : this.leave.move({ actor, units: () => ids.map(id => this.unit(id)) })
  }

  /** The time to save runs out. */
  expire(): void {
    assert.equal(this.clock.size, 1, 'the request is waiting for something to be saved')
    for (const fn of [...this.clock]) fn()
  }
}

/** `going` stopped as unsaved, and the tabs are the same, with the same text, and nobody was asked. */
async function assertKept(going: Promise<LeaveResult>, notes: ReadonlyMap<string, Note>, text: string, owing = [...notes.keys()]): Promise<void> {
  const r = await going
  assert.equal(r.ok, false)
  assert.equal(r.stop?.reason, 'unsaved')
  assert.deepEqual(r.stop?.at, owing)
  assert.deepEqual([r.done, r.gone, r.missing, r.held], [[], [], [], []])
  for (const [id, note] of notes) {
    assert.equal(w.at(id), note)
    assert.ok(note.isReady, 'not disposed')
    assert.equal(note.text, text)
  }
  assert.deepEqual(w.questions, [])
}

/** `going` ended well: closed, or built again with the text. */
async function assertLeft(going: Promise<LeaveResult>, kind: Kind, notes: ReadonlyMap<string, Note>, text: string): Promise<void> {
  const r = await going
  assert.equal(r.ok, true)
  assert.deepEqual([...r.done].sort(), [...notes.keys()].sort())
  assert.deepEqual(w.questions, [])
  await drain()
  for (const [id, note] of notes) {
    assert.equal(note.isReady, false, 'disposed')
    if (kind === 'close') assert.equal(w.panes.has(id), false)
    else {
      assert.notEqual(w.at(id), note)
      assert.equal(w.at(id).text, text)
    }
  }
}

/** What the conflict of a note went through before the request. */
interface Stage {
  name: string
  /** From the question on screen; gives, for what is still on its way, how it ends badly. */
  reach(): Promise<(() => void) | undefined>
  /** The text the disk holds. */
  disk: string
  /** How many writes the person's answer had already asked for (none reached the disk). */
  writes?: number
}

const REFUSED: Written = { ok: false, message: 'EBUSY' }

const OPEN: readonly Stage[] = [
  { name: 'the question on screen', disk: 'theirs', reach: async () => undefined },
  {
    name: 'the question failed and is to be put again', disk: 'theirs',
    reach: async () => { rig.questions.at(-1)!.fail(new Error('no dialog')); await drain(); return undefined },
  },
  {
    name: 'postponed', disk: 'theirs',
    reach: async () => { await rig.answer(undefined); return undefined },
  },
  {
    name: 'postponed, and then a change that could not be read', disk: 'theirs, again',
    reach: async () => {
      await rig.answer(undefined)
      rig.onRead = () => FAILED_READ
      await rig.outside(w.at('a'), 'theirs, again')
      return undefined
    },
  },
  {
    name: 'postponed, and then a change still being read', disk: 'theirs, again',
    reach: async () => {
      await rig.answer(undefined)
      const read = gate<Read>()
      rig.onRead = () => read.promise
      await rig.outside(w.at('a'), 'theirs, again')
      return () => read.open(FAILED_READ)
    },
  },
  {
    name: 'postponed, "Resolver", the disk unreadable, to be put again', disk: 'theirs',
    reach: async () => {
      await rig.answer(undefined)
      rig.onRead = () => FAILED_READ
      shownButton(w.at('a'), 'Resolver')!.click()
      await drain()
      return undefined
    },
  },
  {
    name: 'postponed, "Resolver", the disk still being read to put the question again', disk: 'theirs',
    reach: async () => {
      await rig.answer(undefined)
      const read = gate<Read>()
      rig.onRead = () => read.promise
      shownButton(w.at('a'), 'Resolver')!.click()
      await drain()
      return () => read.open(FAILED_READ)
    },
  },
]

const ON_THE_WAY: readonly Stage[] = [
  {
    name: 'kept, the read before the write in flight', disk: 'theirs',
    reach: async () => {
      const read = gate<Read>()
      rig.onRead = () => read.promise
      await rig.answer('keep')
      return () => read.open(FAILED_READ)
    },
  },
  {
    name: 'kept, the write in flight', disk: 'theirs', writes: 1,
    reach: async () => {
      const write = gate<Written>()
      rig.onWrite = () => write.promise
      await rig.answer('keep')
      return () => write.open(REFUSED)
    },
  },
]

const FAILED: readonly Stage[] = [
  { name: 'kept, the write refused', disk: 'theirs', writes: 1, reach: async () => { rig.onWrite = () => REFUSED; await rig.answer('keep'); return undefined } },
  { name: 'kept, the write thrown', disk: 'theirs', writes: 1, reach: async () => { rig.onWrite = () => { throw new Error('EBUSY') }; await rig.answer('keep'); return undefined } },
  { name: 'kept, the read refused', disk: 'theirs', reach: async () => { rig.onRead = () => FAILED_READ; await rig.answer('keep'); return undefined } },
  { name: 'kept, the read thrown', disk: 'theirs', reach: async () => { rig.onRead = () => { throw new Error('EACCES') }; await rig.answer('keep'); return undefined } },
  {
    name: 'kept, and the disk has another version', disk: 'theirs, again',
    reach: async () => { rig.disk.set(rig.path, 'theirs, again'); await rig.answer('keep'); return undefined },
  },
]

/** An empty text is one the person may want too. */
const TEXTS = ['mine', '']

/** The notes on one file, with `typed` pending and the question about it open. */
async function conflicted(ids: readonly string[], typed: string): Promise<Map<string, Note>> {
  const notes = new Map<string, Note>()
  rig.disk.set(rig.path, 'first')
  for (const id of ids) {
    const n = await rig.note()
    notes.set(id, n)
    w.show(id, n)
  }
  const [first] = notes.values()
  first!.editor!.type(typed)
  await rig.outside(first!, 'theirs')
  assert.equal(rig.questions.length, 1)
  return notes
}

for (const kind of KINDS) {
  describe(`${kind}: a note in conflict stays, with its text`, () => {
    for (const typed of TEXTS) for (const actor of ACTORS) {
      const who = `${typed === '' ? 'empty text' : 'text'}, ${actor}`

      for (const stage of [...OPEN, ...FAILED]) {
        test(`${stage.name} (${who})`, async () => {
          const notes = await conflicted(['a'], typed)
          await stage.reach()
          assert.equal(rig.writes.length, stage.writes ?? 0)
          await assertKept(w.go(kind, ['a'], actor), notes, typed)
          assert.equal(rig.onDisk, stage.disk)
          if (!stage.writes) assert.deepEqual(rig.writes, [], 'nothing was even tried')
        })
      }

      for (const stage of ON_THE_WAY) {
        test(`${stage.name}, until the time runs out (${who})`, async () => {
          const notes = await conflicted(['a'], typed)
          await stage.reach()
          const going = w.go(kind, ['a'], actor)
          await drain()
          w.expire()
          await assertKept(going, notes, typed)
          assert.deepEqual([rig.onDisk, rig.writes.length], ['theirs', stage.writes ?? 0])
        })

        test(`${stage.name}, and it fails in time (${who})`, async () => {
          const notes = await conflicted(['a'], typed)
          const fail = await stage.reach()
          const going = w.go(kind, ['a'], actor)
          await drain()
          fail!()
          // A refused write is tried again by the request: refused every time.
          await assertKept(going, notes, typed)
          assert.equal(rig.onDisk, 'theirs')
        })
      }
    }
  })

  describe(`${kind}: a kept text that gets to the disk in time lets the note go`, () => {
    for (const typed of TEXTS) for (const actor of ACTORS) {
      const who = `${typed === '' ? 'empty text' : 'text'}, ${actor}`

      test(`the read and then the write in flight (${who})`, async () => {
        const notes = await conflicted(['a'], typed)
        const read = gate<Read>()
        const write = gate<Written>()
        rig.onRead = () => read.promise
        rig.onWrite = () => write.promise
        await rig.answer('keep')
        const going = w.go(kind, ['a'], actor)
        await drain()
        assert.equal(w.at('a'), notes.get('a'))
        rig.onRead = undefined
        read.open(rig.readDisk(rig.path))
        await drain()
        assert.deepEqual([w.at('a'), rig.onDisk], [notes.get('a'), 'theirs'], 'the write has not ended')
        write.open({ ok: true, mtimeMs: 0 })
        await assertLeft(going, kind, notes, typed)
        assert.equal(rig.onDisk, typed)
      })
    }

    test('a request that did not wait for it goes the next time', async () => {
      const notes = await conflicted(['a'], 'mine')
      const write = gate<Written>()
      rig.onWrite = () => write.promise
      await rig.answer('keep')
      const going = w.go(kind, ['a'])
      await drain()
      w.expire()
      await assertKept(going, notes, 'mine')
      write.open({ ok: true, mtimeMs: 0 })
      await drain()
      await assertLeft(w.go(kind, ['a']), kind, notes, 'mine')
      assert.equal(rig.onDisk, 'mine')
    })
  })

  describe(`${kind}: without a conflict`, () => {
    for (const actor of ACTORS) {
      test(`a note with nothing pending goes, and writes nothing (${actor})`, async () => {
        rig.disk.set(rig.path, 'first')
        const n = await rig.note()
        w.show('a', n)
        await assertLeft(w.go(kind, ['a'], actor), kind, new Map([['a', n]]), 'first')
        assert.deepEqual([rig.writes, rig.onDisk], [[], 'first'])
      })

      test(`a note with a text to save saves it and goes (${actor})`, async () => {
        rig.disk.set(rig.path, 'first')
        const n = await rig.note()
        w.show('a', n)
        n.editor!.type('mine')
        await assertLeft(w.go(kind, ['a'], actor), kind, new Map([['a', n]]), 'mine')
        assert.deepEqual(rig.writes, [{ path: rig.path, text: 'mine', flush: false }])
      })
    }
  })

  describe(`${kind}: two tabs on one file`, () => {
    for (const which of [['a'], ['b'], ['a', 'b']]) {
      for (const stage of [...OPEN, ...FAILED]) {
        test(`${stage.name}: ${which.join(' and ')} asked to go, both stay`, async () => {
          const notes = await conflicted(['a', 'b'], 'mine')
          await stage.reach()
          await assertKept(w.go(kind, which), notes, 'mine', which)
          assert.equal(rig.onDisk, stage.disk)
        })
      }

      for (const stage of ON_THE_WAY) {
        test(`${stage.name}: ${which.join(' and ')} asked to go, both stay`, async () => {
          const notes = await conflicted(['a', 'b'], 'mine')
          await stage.reach()
          const going = w.go(kind, which)
          await drain()
          w.expire()
          await assertKept(going, notes, 'mine', which)
          assert.equal(rig.onDisk, 'theirs')
        })
      }

      for (const typed of ['mine', undefined]) {
        test(`${typed === undefined ? 'nothing pending' : 'a text to save'}: ${which.join(' and ')} asked to go, only that goes`, async () => {
          rig.disk.set(rig.path, 'first')
          const notes = new Map([['a', await rig.note()], ['b', await rig.note()]])
          for (const [id, n] of notes) w.show(id, n)
          if (typed !== undefined) notes.get('a')!.editor!.type(typed)
          const text = typed ?? 'first'
          await assertLeft(w.go(kind, which), kind, new Map([...notes].filter(([id]) => which.includes(id))), text)
          for (const [id, n] of notes) if (!which.includes(id)) assert.deepEqual([w.at(id), n.isReady, n.text], [n, true, text])
          assert.deepEqual([rig.onDisk, rig.writes.length], [text, typed === undefined ? 0 : 1])
        })
      }
    }
  })

  describe(`${kind}: while a change told by the watcher is being read`, () => {
    /** A note with `typed` pending (or nothing), and the read of 'theirs' in flight. */
    async function checking(typed: string | undefined): Promise<{ notes: Map<string, Note>; end: () => void }> {
      rig.disk.set(rig.path, 'first')
      const n = await rig.note()
      w.show('a', n)
      if (typed !== undefined) n.editor!.type(typed)
      const read = gate<Read>()
      rig.onRead = () => read.promise
      await rig.outside(n, 'theirs')
      return { notes: new Map([['a', n]]), end: () => { rig.onRead = undefined; read.open(rig.readDisk(rig.path)) } }
    }

    for (const actor of ACTORS) {
      test(`a text to save waits for the read, and stays when the time runs out (${actor})`, async () => {
        const { notes } = await checking('mine')
        const going = w.go(kind, ['a'], actor)
        await drain()
        w.expire()
        await assertKept(going, notes, 'mine')
        assert.deepEqual([rig.onDisk, rig.writes], ['theirs', []])
      })

      test(`a text to save stays when the read opens a conflict (${actor})`, async () => {
        const { notes, end } = await checking('mine')
        const going = w.go(kind, ['a'], actor)
        await drain()
        end()
        await assertKept(going, notes, 'mine')
        assert.deepEqual([rig.onDisk, rig.writes, rig.questions.length], ['theirs', [], 1])
      })
    }

    test('with nothing pending it goes at once: the read can only have brought the disk\'s text', async () => {
      const { notes, end } = await checking(undefined)
      const r = w.go(kind, ['a'])
      assert.equal((await r).ok, true)
      end()
      await drain()
      await assertLeft(r, kind, notes, 'theirs')
      await pass(5000)
      assert.deepEqual([rig.onDisk, rig.writes, rig.questions.length], ['theirs', [], 0])
    })

    test('what is typed after the note had nothing to save, with the read still going, keeps it', async () => {
      const { notes, end } = await checking(undefined)
      const slow = gate<boolean>()
      w.show('slow', { pending: () => [], settle: () => slow.promise })
      const going = w.go(kind, ['a', 'slow'])
      await drain()
      notes.get('a')!.editor!.type('mine')
      slow.open(true)
      await drain()
      end()
      await assertKept(going, notes, 'mine')
      assert.ok(w.panes.has('slow'), 'nothing else goes either')
      assert.deepEqual([rig.onDisk, rig.writes, rig.questions.length], ['theirs', [], 1])
    })
  })
}

for (const kind of KINDS) {
  /** A note over 'first', with `typed` pending (or nothing). */
  async function open(typed?: string): Promise<Map<string, Note>> {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    w.show('a', n)
    if (typed !== undefined) n.editor!.type(typed)
    return new Map([['a', n]])
  }

  describe(`${kind}: when the file cannot be read`, () => {
    for (const actor of ACTORS) {
      for (const typed of TEXTS) {
        const who = `${typed === '' ? 'empty text' : 'text'}, ${actor}`

        test(`a text to save stays after a read that failed, and goes once a read works (${who})`, async () => {
          const notes = await open(typed)
          rig.onRead = () => FAILED_READ
          await pass(1000)
          assert.ok(notes.get('a')!.snapshot().error, 'the read failed before the request')
          await assertKept(w.go(kind, ['a'], actor), notes, typed)
          assert.deepEqual([rig.onDisk, rig.writes], ['first', []])
          rig.onRead = undefined
          await assertLeft(w.go(kind, ['a'], actor), kind, notes, typed)
          assert.equal(rig.onDisk, typed)
        })

        test(`a save waiting for a read that does not answer stays when the time runs out (${who})`, async () => {
          const notes = await open(typed)
          rig.onRead = () => gate<Read>().promise
          await pass(1000)
          const going = w.go(kind, ['a'], actor)
          await drain()
          w.expire()
          await assertKept(going, notes, typed)
          assert.deepEqual([rig.onDisk, rig.writes], ['first', []])
        })

        test(`a save waiting for a read that then fails stays (${who})`, async () => {
          const notes = await open(typed)
          const read = gate<Read>()
          rig.onRead = () => read.promise
          const going = w.go(kind, ['a'], actor)
          await drain()
          read.open(FAILED_READ)
          await assertKept(going, notes, typed)
          assert.deepEqual([rig.onDisk, rig.writes], ['first', []])
        })
      }

      test(`with nothing pending it goes, and nothing is written (${actor})`, async () => {
        const notes = await open()
        rig.onRead = () => FAILED_READ
        await rig.outside(notes.get('a')!, 'theirs')
        assert.ok(notes.get('a')!.snapshot().error)
        const r = await w.go(kind, ['a'], actor)
        assert.deepEqual([r.ok, r.done, w.questions], [true, ['a'], []])
        await drain()
        assert.equal(notes.get('a')!.isReady, false, 'disposed')
        rig.onRead = undefined
        if (kind === 'move') { // built again without its text, which "Tentar de novo" brings
          assert.equal(w.at('a').isReady, false)
          shownButton(w.at('a'), 'Tentar de novo')!.click()
          await drain()
          assert.equal(w.at('a').text, 'theirs')
        } else assert.equal(w.panes.has('a'), false)
        await pass(5000)
        assert.deepEqual([rig.onDisk, rig.writes], ['theirs', []])
      })
    }
  })

  describe(`${kind}: between having nothing to save and the removal`, () => {
    for (const [name, read] of [['was read', undefined], ['could not be read', () => FAILED_READ]] as const) {
      for (const typed of [undefined, 'mine']) {
        test(`a change ${name}, ${typed === undefined ? 'nothing typed: it goes' : 'and a text typed: it stays'}`, async () => {
          const notes = await open()
          const slow = gate<boolean>()
          w.show('slow', { pending: () => [], settle: () => slow.promise, dispose() {} })
          const going = w.go(kind, ['a', 'slow'])
          await drain()
          if (typed !== undefined) notes.get('a')!.editor!.type(typed)
          rig.onRead = read
          await rig.outside(notes.get('a')!, 'theirs')
          slow.open(true)
          if (typed !== undefined) {
            await assertKept(going, notes, typed)
            assert.equal(rig.questions.length, read ? 0 : 1)
          } else {
            const r = await going
            assert.deepEqual([r.ok, [...r.done].sort(), w.questions, rig.questions], [true, ['a', 'slow'], [], []])
          }
          assert.deepEqual([rig.onDisk, rig.writes], ['theirs', []])
        })
      }
    }
  })
}

for (const kind of KINDS) {
  describe(`${kind}: a write that failed but reached the disk, then undone in the editor`, () => {
    /** The editor is back to 'first', the text believed to be on disk, which holds 'mine'. */
    async function undone(): Promise<Note> {
      rig.disk.set(rig.path, 'first')
      const n = await rig.note()
      w.show('a', n)
      rig.onWrite = (path, text) => { rig.disk.set(path, text); return REFUSED }
      n.editor!.type('mine')
      await n.save()
      rig.onWrite = undefined
      n.editor!.type('first')
      await n.save()
      assert.deepEqual([rig.onDisk, n.text, n.dirty], ['mine', 'first', false])
      return n
    }

    /** Either it stays with the text, or the text is on disk. */
    async function assertNotLost(n: Note): Promise<void> {
      await drain()
      await pass(5000)
      const kept = w.panes.get('a')?.instance === n && n.text === 'first'
      assert.ok(kept || rig.onDisk === 'first', `the text is in no tab and the disk holds ${JSON.stringify(rig.onDisk)}`)
      assert.deepEqual(w.questions, [])
    }

    test('staying open, the note puts its text back on disk', async () => {
      const n = await undone()
      await n.onExternalChange()
      await pass(1000)
      assert.deepEqual([rig.onDisk, n.text, n.dirty], ['first', 'first', false])
    })

    for (const actor of ACTORS) {
      test(`the text is not lost while the change is being read (${actor})`, async () => {
        const n = await undone()
        const read = gate<Read>()
        rig.onRead = () => read.promise
        void n.onExternalChange()
        await drain()
        const going = w.go(kind, ['a'], actor)
        await drain()
        rig.onRead = undefined
        read.open(rig.readDisk(rig.path))
        await going
        await assertNotLost(n)
      })

      test(`the text is not lost before the change is told (${actor})`, async () => {
        const n = await undone()
        await w.go(kind, ['a'], actor)
        await assertNotLost(n)
      })

      test(`the text is not lost after the change could not be read (${actor})`, async () => {
        const n = await undone()
        rig.onRead = () => FAILED_READ
        void n.onExternalChange()
        await drain()
        rig.onRead = undefined
        await w.go(kind, ['a'], actor)
        await assertNotLost(n)
      })
    }
  })
}

describe('an uncertain disk', () => {
  const labels = (n: Note): string[] => (n as unknown as { pending(): { label: string }[] }).pending().map(i => i.label)
  const CHECKING = ['conferindo o arquivo no disco']

  /** 'first' in the editor and believed to be on disk, after a write of 'mine' that failed (and may have landed). */
  async function undone(landed: boolean, ids = ['a']): Promise<Map<string, Note>> {
    rig.disk.set(rig.path, 'first')
    const notes = new Map<string, Note>()
    for (const id of ids) { const n = await rig.note(); notes.set(id, n); w.show(id, n) }
    const [n] = notes.values()
    rig.onWrite = (path, text) => { if (landed) rig.disk.set(path, text); return REFUSED }
    n!.editor!.type('mine')
    await n!.save()
    rig.onWrite = undefined
    n!.editor!.type('first')
    for (const each of notes.values()) assert.deepEqual([each.dirty, labels(each)], [false, CHECKING])
    return notes
  }

  /** A flush that main has not written yet: `land` does it. */
  function slowFlush(): { land(): void } {
    const sent: (() => void)[] = []
    rig.host.io.flush = (path, text) => { sent.push(() => { rig.disk.set(path, text) }) }
    return { land: () => { for (const go of sent.splice(0)) go() } }
  }

  for (const kind of KINDS) {
    for (const actor of ACTORS) {
      for (const landed of [true, false]) {
        const what = `the write ${landed ? 'landed' : 'did not land'}, ${actor}`

        test(`${kind}: stays while the read fails, goes once it works (${what})`, async () => {
          const notes = await undone(landed)
          rig.onRead = () => FAILED_READ
          await assertKept(w.go(kind, ['a'], actor), notes, 'first')
          assert.equal(rig.writes.length, 1)
          rig.onRead = undefined
          await assertLeft(w.go(kind, ['a'], actor), kind, notes, 'first')
          assert.deepEqual([rig.onDisk, rig.writes.length], ['first', landed ? 2 : 1])
        })

        test(`${kind}: stays when the read never answers (${what})`, async () => {
          const notes = await undone(landed)
          rig.onRead = () => gate<Read>().promise
          const going = w.go(kind, ['a'], actor)
          await drain()
          w.expire()
          await assertKept(going, notes, 'first')
          assert.equal(rig.writes.length, 1)
        })
      }

      test(`${kind}: stays while the text cannot be written back (${actor})`, async () => {
        const notes = await undone(true)
        rig.onWrite = () => REFUSED
        await assertKept(w.go(kind, ['a'], actor), notes, 'first')
        assert.equal(rig.onDisk, 'mine')
      })

      test(`${kind}: the file is gone: it is created again with the text (${actor})`, async () => {
        const notes = await undone(false)
        rig.disk.delete(rig.path)
        await assertLeft(w.go(kind, ['a'], actor), kind, notes, 'first')
        assert.equal(rig.onDisk, 'first')
      })
    }

    for (const which of [['a'], ['b'], ['a', 'b']]) {
      test(`${kind}: two tabs, ${which.join(' and ')} asked to go: kept, then the text is put back`, async () => {
        const notes = await undone(true, ['a', 'b'])
        rig.onRead = () => FAILED_READ
        await assertKept(w.go(kind, which), notes, 'first', which)
        rig.onRead = undefined
        await assertLeft(w.go(kind, which), kind, new Map([...notes].filter(([id]) => which.includes(id))), 'first')
        for (const [id, n] of notes) if (!which.includes(id)) assert.deepEqual([w.at(id), n.text, labels(n)], [n, 'first', []])
        assert.equal(rig.onDisk, 'first')
      })
    }

    test(`${kind}: renamed, it is still checked at the new name`, async () => {
      const notes = await undone(true)
      const to = `${rig.path}.renamed.md`
      rig.disk.set(to, 'mine')
      rig.disk.delete(rig.path)
      notes.get('a')!.setPath(to)
      assert.deepEqual(labels(notes.get('a')!), CHECKING)
      const going = w.go(kind, ['a'])
      const r = await going
      assert.deepEqual([r.ok, r.done], [true, ['a']])
      assert.deepEqual([rig.disk.get(to), rig.disk.has(rig.path)], ['first', false])
    })

    for (const outcome of ['landed', 'was lost', 'was lost, and the file with it'] as const) {
      test(`${kind}: the page stayed after a flush that ${outcome}: it goes with the text on disk`, async () => {
        rig.disk.set(rig.path, 'first')
        const n = await rig.note()
        w.show('a', n)
        const flush = slowFlush()
        n.editor!.type('mine')
        n.flush()
        assert.deepEqual(labels(n), CHECKING)
        if (outcome === 'landed') flush.land()
        else if (outcome !== 'was lost') rig.disk.delete(rig.path)
        await assertLeft(w.go(kind, ['a']), kind, new Map([['a', n]]), 'mine')
        assert.equal(rig.onDisk, 'mine')
      })
    }

    test(`${kind}: undone after a flush still on its way: a read is not enough, a write goes after it`, async () => {
      rig.disk.set(rig.path, 'first')
      const n = await rig.note()
      w.show('a', n)
      const flush = slowFlush()
      n.editor!.type('mine')
      n.flush()
      n.editor!.type('first')
      rig.onWrite = () => { flush.land(); return { ok: true, mtimeMs: 0 } } // main writes in the order asked
      await assertLeft(w.go(kind, ['a']), kind, new Map([['a', n]]), 'first')
      flush.land()
      assert.deepEqual([rig.onDisk, rig.writes.map(x => x.text)], ['first', ['first']])
    })

    test(`${kind}: undone after a flush, in a file that cannot be written: the refusal settles the flush`, async () => {
      rig.disk.set(rig.path, 'first')
      const n = await rig.note()
      w.show('a', n)
      slowFlush() // never lands
      n.editor!.type('mine')
      n.flush()
      n.editor!.type('first')
      rig.onWrite = () => REFUSED
      await assertLeft(w.go(kind, ['a']), kind, new Map([['a', n]]), 'first')
      assert.deepEqual([rig.onDisk, rig.writes.length], ['first', 1])
    })
  }

  test('a write that did not land: one read settles it, by itself, with no write and no retry left', async () => {
    const n = (await undone(false)).get('a')!
    await pass(400)
    assert.deepEqual([labels(n), n.snapshot().error, rig.writes.length], [[], undefined, 1])
    await pass(5000)
    const reads = rig.reads
    await pass(10_000)
    assert.deepEqual([rig.reads, rig.writes.length], [reads, 1])
  })

  test('by itself: the failed read shows, is tried again at its pace, and the text is put back when it works', async () => {
    const n = (await undone(true)).get('a')!
    rig.onRead = () => FAILED_READ
    await pass(400)
    assert.ok(shownTexts(n).includes('Não foi possível ler o arquivo'))
    const reads = rig.reads
    for (let i = 0; i < 10; i++) await pass(1000)
    assert.ok(rig.reads > reads && rig.reads - reads <= 10, `${rig.reads - reads} reads in 10 s`)
    assert.equal(rig.writes.length, 1)
    rig.onRead = undefined
    for (let i = 0; i < 5; i++) await pass(1000)
    assert.deepEqual([rig.onDisk, labels(n), shownTexts(n)], ['first', [], []])
    const after = rig.reads
    await pass(10_000)
    assert.equal(rig.reads, after, 'no retry is left')
  })

  test('the page stayed after a flush that was lost: the text is put back by itself', async () => {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    slowFlush()
    n.editor!.type('mine')
    n.flush()
    for (let i = 0; i < 3; i++) await pass(400)
    assert.deepEqual([rig.onDisk, labels(n)], ['mine', []])
  })

  test('a version from outside is shown, as in any note with nothing pending', async () => {
    const n = (await undone(false)).get('a')!
    rig.disk.set(rig.path, 'theirs')
    assert.equal(await n.settle(), true)
    assert.deepEqual([n.text, rig.onDisk, rig.writes.length, rig.questions.length, labels(n)], ['theirs', 'theirs', 1, 0, []])
  })

  test('an empty note with no file is not created, and goes even if nothing can be written there', async () => {
    const n = await rig.note()
    w.show('a', n)
    rig.onWrite = () => REFUSED
    n.editor!.type('mine')
    await n.save()
    n.editor!.type('')
    assert.deepEqual(labels(n), CHECKING)
    await assertLeft(w.go('close', ['a']), 'close', new Map([['a', n]]), '')
    assert.deepEqual([rig.onDisk, rig.writes.length], [undefined, 1])
  })

  test('"Salvar como…" over its own file that failed but landed is checked too', async () => {
    rig.disk.set(rig.path, 'first')
    const n = await rig.note()
    n.editor!.type('mine')
    rig.onWrite = (path, text) => { rig.disk.set(path, text); return REFUSED }
    assert.equal(await n.saveAs(rig.path), false)
    rig.onWrite = undefined
    n.editor!.type('first')
    assert.deepEqual(labels(n), CHECKING)
    assert.equal(await n.settle(), true)
    assert.equal(rig.onDisk, 'first')
  })

  test('removed directly, with no PaneLeave: the disk keeps the other text', async () => {
    const n = (await undone(true)).get('a')!
    n.dispose()
    await pass(5000)
    assert.equal(rig.onDisk, 'mine')
  })
})

describe('what is pending is new only with another edit or another version of the disk', () => {
  const ids = (n: Note): string[] => (n as unknown as { pending(): { id: string }[] }).pending().map(i => i.id)

  test('in every tab: a conflict and its postponed version count; postponing, asking again and a notice do not', async () => {
    const notes = [...(await conflicted(['a', 'b'], 'mine')).values()]
    const all = (): string[][] => notes.map(ids)
    const first = all()
    await rig.answer(undefined)
    assert.deepEqual(all(), first, 'postponed')
    await rig.outside(notes[0]!, 'theirs')
    assert.deepEqual(all(), first, 'the same version again')
    rig.onRead = () => FAILED_READ
    await rig.outside(notes[0]!, 'theirs')
    assert.deepEqual(all(), first, 'a notice of a failed read')
    rig.onRead = undefined
    shownButton(notes[1]!, 'Resolver')!.click()
    await drain()
    assert.equal(rig.questions.length, 2)
    assert.deepEqual(all(), first, 'asked again')
    await rig.answer(undefined)
    await rig.outside(notes[0]!, 'theirs, again')
    const second = all()
    second.forEach((now, i) => assert.notDeepEqual(now, first[i], 'another version while postponed'))
    shownButton(notes[0]!, 'Resolver')!.click()
    await drain()
    assert.deepEqual(all(), second)
    rig.disk.set(rig.path, 'theirs, a third time')
    await rig.answer('reload')
    assert.equal(rig.questions.length, 4)
    all().forEach((now, i) => assert.notDeepEqual(now, second[i], 'another version found by the answer'))
  })
})

describe('the panel removed directly, with no PaneLeave: the text is lost', () => {
  for (const typed of TEXTS) for (const stage of [...OPEN, ...ON_THE_WAY, ...FAILED]) {
    test(`${stage.name} (${typed === '' ? 'empty text' : 'text'})`, async () => {
      const notes = await conflicted(['a'], typed)
      const fail = await stage.reach()
      notes.get('a')!.dispose()
      fail?.() // what was on its way has nobody left to try it again
      await drain()
      await pass(5000)
      rig.onRead = undefined
      rig.onWrite = undefined
      const again = await rig.note()
      assert.deepEqual([rig.onDisk, again.text], [stage.disk, stage.disk])
      assert.equal(rig.writes.length, stage.writes ?? 0, 'and no write after the removal')
    })
  }
})
