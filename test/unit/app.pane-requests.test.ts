// Closing and moving panes when two open ones have the same id, with the real PaneLeave over the real pane-views.ts
// (support/pane-views-rig.ts). The app is not wired to it yet, so these prove the rules, not the app.
import { afterEach, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { loadShells, Rig, SECRET } from './support/pane-views-rig.ts'

let rigs: Rig[] = []
function rigOf(): Rig { const r = new Rig(); rigs.push(r); return r }

before(loadShells)
afterEach(() => { for (const r of rigs.splice(0)) r.end() })

describe('two panes with one id: the other one is never touched', () => {
  test('closing an owner whose pad repeats the id of a pane elsewhere closes nothing', async () => {
    const r = rigOf()
    const contents = [r.open('a'), r.open('x'), r.open('x', { place: { pad: 'a' } })]
    const result = await r.close(['a'])
    assert.deepEqual([result.ok, result.done, contents.map(c => c.disposals), r.questions], [false, [], [0, 0, 0], []])
  })

  test('a hook that takes the pane away closes that one alone', async () => {
    const r = rigOf()
    const [first, second] = [r.open('x'), r.open('x', { place: { pad: 'p' } })]
    let runs = 0
    r.hooks.push({ id: 'forget', applies: () => true, run: () => { runs++; r.remove('x'); return true } })
    const result = await r.close(['x'])
    assert.deepEqual([result.ok, result.done, first.disposals, second.disposals, runs], [true, ['x'], 1, 0, 1])
    assert.deepEqual(r.registered, ['x'])
  })

  test('a move whose destination fails never gives the draft to the other one', async () => {
    const r = rigOf()
    const [first, second] = [r.open('x'), r.open('x', { place: { pad: 'p' } })]
    first.type(SECRET)
    const result = await r.move('x', { add: () => { throw new Error('add') } })
    assert.deepEqual([result.ok, result.done, first.text, second.text, second.did], [false, [], SECRET, '', []])
  })
})
