// The app's habit client (app/renderer/door/habits.ts): what it asks tetherd, and that a daemon that errs is "no answer", not a throw.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { HabitClient } from '../../app/renderer/door/habits.ts'

describe('HabitClient', () => {
  test('note sends the desk, folder and profile; migrate sends only the old list', async () => {
    const sent: unknown[] = []
    const c = new HabitClient(async (b) => { sent.push(b); return { t: 'ok', id: 1 } })
    assert.equal(await c.note({ deskId: 'd1', folder: '/p', profileId: 'x' }), true)
    assert.equal(await c.migrate(['a', 'b']), true)
    assert.deepEqual(sent, [{ t: 'habit', deskId: 'd1', folder: '/p', profileId: 'x' }, { t: 'habit', profiles: ['a', 'b'] }])
  })

  test('habits returns the answer; an error or a throw is undefined / false, never thrown', async () => {
    const habits = { desk: { folders: [], profiles: [] }, global: { folders: ['/p'], profiles: ['x'] } }
    assert.deepEqual(await new HabitClient(async () => ({ t: 'ok', id: 1, habits })).habits(), habits)
    const refusing = new HabitClient(async () => ({ t: 'error', id: 1, code: 'bad-request', message: 'no' }))
    assert.equal(await refusing.habits(), undefined)
    assert.equal(await refusing.note({ folder: '/p' }), false)
    const broken = new HabitClient(async () => { throw new Error('pipe gone') })
    assert.equal(await broken.habits('d'), undefined)
    assert.equal(await broken.note({ folder: '/p' }), false)
    assert.equal(await broken.migrate(['a']), false)
  })
})
