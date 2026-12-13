// What a note would lose and when it is safe (app/renderer/note-work.ts), over a stand-in for the panel: Monaco and the
// DOM are not loaded, so NotePanel's own wiring (who bumps the revision, what `save` writes) is not exercised here.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { notePending, settleNote, type NoteWorkState } from '../../app/renderer/note-work.ts'
import { pendingOf } from '../../app/renderer/pane-work.ts'

const clean: NoteWorkState = { loaded: true, disposed: false, dirty: false, saving: false, uncertain: false, conflict: false, saveFailed: false, revision: 1 }
const state = (over: Partial<NoteWorkState>): NoteWorkState => ({ ...clean, ...over })

/** Saves like NotePanel: one write at a time, of the text as it was when the write started. */
class Note {
  text = ''
  saved = ''
  conflict = false
  failed = false
  revision = 0
  saving: Promise<void> | undefined
  /** Runs while a write is in flight; false = the write fails. */
  write: () => boolean | Promise<boolean> = () => true

  edit(text: string): void { this.text = text; this.revision++ }
  state(): NoteWorkState {
    return state({ dirty: this.text !== this.saved, saving: !!this.saving, conflict: this.conflict, saveFailed: this.failed, revision: this.revision })
  }
  save(): Promise<void> {
    if (this.saving) return this.saving.then(() => this.save())
    if (this.text === this.saved) return Promise.resolve()
    const text = this.text
    this.saving = Promise.resolve().then(() => this.write()).then(ok => {
      this.saving = undefined
      this.failed = !ok
      if (ok) this.saved = text
    })
    return this.saving
  }
  pending() { return notePending(this.state()) }
  settle(): Promise<boolean> { return settleNote(() => this.state(), () => this.save()) }
}

describe('note work', () => {
  test('saved text: nothing pending', async () => {
    const n = new Note()
    n.edit('abc')
    assert.deepEqual(n.pending().map(i => i.label), ['texto não salvo'])
    assert.equal(await n.settle(), true)
    assert.equal(n.saved, 'abc')
    assert.deepEqual(n.pending(), [])
  })

  test('a write that fails: not settled, and still pending', async () => {
    const n = new Note()
    n.edit('abc')
    n.write = () => false
    assert.equal(await n.settle(), false)
    assert.deepEqual(n.pending().map(i => i.label), ['texto não salvo: erro ao ler ou gravar o arquivo'])
    n.write = () => true
    assert.equal(await n.settle(), true)
    assert.deepEqual(n.pending(), [])
  })

  test('an open conflict: not settled, nothing written, and pending even with clean text', async () => {
    const n = new Note()
    n.edit('abc')
    n.conflict = true
    n.write = () => { assert.fail('wrote over the conflict') }
    assert.equal(await n.settle(), false)
    n.saved = n.text
    assert.equal(await n.settle(), false)
    assert.deepEqual(n.pending().map(i => i.label), ['conflito com o arquivo no disco'])
  })

  test('a conflict that opens while it saves: not settled', async () => {
    const n = new Note()
    n.edit('abc')
    n.write = () => { n.conflict = true; return true }
    assert.equal(await n.settle(), false)
  })

  test('an edit while it saves changes the id, and settling writes it too', async () => {
    const n = new Note()
    n.edit('abc')
    const ids: string[] = []
    n.write = () => {
      if (ids.length > 0) return true
      ids.push(n.pending()[0]!.id)
      n.edit('abcd')
      ids.push(n.pending()[0]!.id)
      return true
    }
    assert.equal(await n.settle(), true)
    assert.equal(ids.length, 2)
    assert.notEqual(ids[0], ids[1])
    assert.equal(n.saved, 'abcd')
  })

  test('typing that never stops: gives up, not settled', async () => {
    const n = new Note()
    n.edit('a')
    n.write = () => { n.edit(`${n.text}a`); return true }
    assert.equal(await n.settle(), false)
    assert.equal(n.pending().length, 1)
  })

  test('a write in flight is pending, and settling waits for it', async () => {
    const n = new Note()
    let release = (_ok: boolean): void => {}
    n.write = () => new Promise<boolean>(resolve => { release = resolve })
    n.edit('abc')
    void n.save()
    await Promise.resolve()
    assert.deepEqual(n.pending().map(i => i.label), ['gravação em andamento'])
    let settled: boolean | undefined
    const done = n.settle().then(r => { settled = r })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(settled, undefined)
    release(true)
    await done
    assert.equal(settled, true)
  })

  test('not loaded, failed to load with no text, or gone: nothing is made up', () => {
    assert.deepEqual(notePending(state({ loaded: false, dirty: true, revision: 3 })), [])
    assert.deepEqual(notePending(state({ loaded: true, dirty: false, saveFailed: false })), [])
    assert.deepEqual(notePending(state({ disposed: true, dirty: true })), [])
  })

  test('the id is stable while nothing changes, changes with each edit and each new kind of pending', () => {
    const one = (over: Partial<NoteWorkState>): string => notePending(state(over))[0]!.id
    assert.equal(one({ dirty: true }), one({ dirty: true }))
    assert.notEqual(one({ dirty: true, revision: 1 }), one({ dirty: true, revision: 2 }))
    assert.notEqual(one({ dirty: true }), one({ dirty: true, conflict: true }))
  })

  test('an old error counts only while there is text to write', () => {
    assert.deepEqual(notePending(state({ saveFailed: true })), [])
    assert.deepEqual(notePending(state({ saveFailed: true, dirty: true })).map(i => i.label), ['texto não salvo: erro ao ler ou gravar o arquivo'])
  })

  test('an uncertain disk must be checked: settled only when it is known', async () => {
    const uncertain = state({ uncertain: true })
    assert.deepEqual(notePending(uncertain), [{ id: 'note:uncertain:1', label: 'conferindo o arquivo no disco', movable: false, mustSave: true }])
    assert.notEqual(notePending({ ...uncertain, revision: 2 })[0]!.id, 'note:uncertain:1')
    let checks = 0
    assert.equal(await settleNote(() => uncertain, async () => { checks++ }), false)
    assert.equal(checks, 3)
    let now = uncertain
    assert.equal(await settleNote(() => now, async () => { now = clean }), true)
  })

  test('never movable or discardable, and no piece of the text in the id or the label', async () => {
    const n = new Note()
    n.edit('SEGREDO-XYZ')
    const seen = [...n.pending()]
    n.write = () => { seen.push(...n.pending()); return false }
    await n.settle()
    seen.push(...n.pending())
    n.conflict = true
    seen.push(...n.pending())
    assert.equal(new Set(seen.map(i => i.label)).size, 4)
    for (const i of seen) {
      assert.equal(i.movable, false)
      assert.equal(i.mustSave, true)
      assert.doesNotMatch(JSON.stringify(i), /SEGREDO|XYZ/)
    }
    assert.deepEqual(pendingOf(n), n.pending(), 'the core reads it as given')
  })
})
