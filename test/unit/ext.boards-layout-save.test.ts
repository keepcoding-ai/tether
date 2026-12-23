// The queue of how to look: one save out at a time, each carrying only what was not sent yet, and the overlay that the screen reads
// over the record until the daemon has it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { LayoutSave, type Layout } from '../../extensions/boards/renderer/layout-save.ts'

const tick = (): Promise<void> => new Promise((r) => { setImmediate(r) })

/** A daemon that answers when the test says so; what each save carried and what the queue told are kept. */
function rig() {
  const sent: Layout[] = []
  const out: { ok(record: string): void; no(e: unknown): void }[] = []
  const saved: { record: string; overlay: Layout | undefined }[] = []
  const failed: unknown[] = []
  const save: LayoutSave<string> = new LayoutSave<string>(
    (patch) => { sent.push({ ...patch }); return new Promise((ok, no) => { out.push({ ok, no }) }) },
    { saved: (record) => { saved.push({ record, overlay: save.overlay }) }, failed: (e) => { failed.push(e) } },
  )
  const change = (patch: Layout): void => { save.add(patch); save.flush() }
  const reply = async (record = 'r'): Promise<void> => { out.shift()!.ok(record); await tick() }
  const refuse = async (e: unknown): Promise<void> => { out.shift()!.no(e); await tick() }
  return { save, sent, saved, failed, change, reply, refuse }
}

describe('the save of how to look', () => {
  test('a field already sent is not sent again: the second save carries only what waited', async () => {
    const r = rig()
    r.change({ view: 'kanban' })
    r.change({ look: 'compact' })
    assert.deepEqual(r.sent, [{ view: 'kanban' }], 'one save out at a time')
    assert.deepEqual(r.save.overlay, { view: 'kanban', look: 'compact' })
    await r.reply('one')
    assert.deepEqual(r.sent, [{ view: 'kanban' }, { look: 'compact' }])
    assert.deepEqual(r.save.overlay, { look: 'compact' }, 'the view is the record\'s again')
    assert.deepEqual(r.saved, [{ record: 'one', overlay: { look: 'compact' } }], 'the record is heard with something still waiting')
    await r.reply('two')
    assert.equal(r.save.overlay, undefined)
    assert.equal(r.sent.length, 2)
    assert.equal(r.saved.length, 2)
  })

  test('two waiting changes of one field send the last alone', async () => {
    const r = rig()
    r.change({ view: 'list' })
    r.change({ grp: 'agent' })
    r.change({ grp: 'tag' })
    await r.reply()
    assert.deepEqual(r.sent, [{ view: 'list' }, { grp: 'tag' }])
  })

  test('a waiting change of a field that is out wins on the screen, and stays after the reply', async () => {
    const r = rig()
    r.change({ view: 'list' })
    r.change({ view: 'panel' })
    assert.deepEqual(r.save.overlay, { view: 'panel' })
    await r.reply()
    assert.deepEqual(r.save.overlay, { view: 'panel' })
    assert.deepEqual(r.sent, [{ view: 'list' }, { view: 'panel' }])
  })

  test('a refusal drops what was out and what waited; the next change saves again', async () => {
    const r = rig()
    const why = new Error('no')
    r.change({ view: 'list' })
    r.change({ look: 'compact' })
    await r.refuse(why)
    assert.equal(r.save.overlay, undefined)
    assert.deepEqual(r.failed.map((e) => e === why), [true])
    assert.equal(r.saved.length, 0)
    assert.equal(r.sent.length, 1)
    r.change({ grp: 'desk' })
    assert.deepEqual(r.sent, [{ view: 'list' }, { grp: 'desk' }])
  })
})
