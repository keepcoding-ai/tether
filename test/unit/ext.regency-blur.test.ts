// Clicking the × takes the focus from the name being typed in a row of the Regency, which begins to save it: what the real
// `PaneLeave` then does with the real pane (support/blur-rig.ts). The stand-in page fires no blur of its own: `blur()` is
// the click on the ×.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { sumWork, type PaneWork } from '../../app/renderer/pane-work.ts'
import { BLUR_SETTLE_LIMIT } from '../../extensions/efforts/renderer/effort-work.ts'
import { CenterSeats } from '../../extensions/regency/renderer/regency-work.ts'
import { LeaveRig } from './support/blur-rig.ts'
import { at, type } from './support/effort-dom.ts'
import { House, loadRegency, page, settle, type Regency } from './support/regency-dom.ts'

type Pane = Regency & PaneWork

const SECRET = 'segredo-do-texto'

let house: House
before(loadRegency)
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  page.body.replaceChildren()
  page.activeElement = null
  house = new House()
})
afterEach(() => {
  house.end()
  mock.timers.reset()
})

const open = async (): Promise<{ pane: Pane; rig: LeaveRig<Pane> }> => {
  const pane: Pane = await house.open()
  return { pane, rig: new LeaveRig(pane, p => { house.gone(p) }) }
}
const labels = (pane: PaneWork): string[] => {
  const p = pane.pending()
  return p === 'unknown' ? ['unknown'] : p.map(i => i.label)
}

const SAVING = 'nome sendo salvo'
const NAMES = [
  { what: 'desk', key: 'desk:m1', unsaved: 'nome da mesa não salvo' },
  { what: 'pane', key: 'pane:pane:m1-p', unsaved: 'nome da guia não salvo' },
] as const

/** She writes the name and presses the ×, which takes the focus first. */
const leaveName = (pane: Pane, n: (typeof NAMES)[number] = NAMES[0], text = SECRET): void => {
  assert.equal(pane.startRename(n.key, name => house.ask<boolean>('rename', name), n.what), true)
  type(pane, '.rg-rename', text).blur()
}

describe('regency: closing right after leaving a name', () => {
  for (const n of NAMES) {
    test(`${n.what}: saved in time, it closes with no question and one save`, async () => {
      const { pane, rig } = await open()
      leaveName(pane, n)
      await rig.close()
      assert.deepEqual([rig.asked, rig.pane === pane], [[], true])
      house.last('rename').resolve(true)
      await settle()
      assert.deepEqual([rig.asked, rig.result?.done, house.asked.length], [[], ['one'], 1])
    })

    for (const how of ['refused', 'failed'] as const) {
      test(`${n.what}: ${how}, it asks about the name, never with nothing pending, and "Cancelar" keeps it`, async () => {
        const { pane, rig } = await open()
        leaveName(pane, n)
        await rig.close()
        if (how === 'refused') house.last('rename').resolve(false)
        else house.last('rename').reject(new Error('não'))
        for (let i = 0; i < 30; i++) {
          assert.notDeepEqual(labels(pane), [], `microtask ${i}`)
          await undefined
        }
        await settle()
        assert.deepEqual(rig.asked, [[n.unsaved]])
        assert.doesNotMatch(JSON.stringify([rig.questions, pane.pending()]), new RegExp(SECRET))
        await rig.answer(false)
        assert.deepEqual([rig.result?.stop?.reason, labels(pane), house.refusedNames, house.asked.length], ['cancelled', [n.unsaved], [n.what], 1])
        assert.ok(pane.element.querySelectorAll('textarea').some(t => t.value.includes(SECRET)), 'in the box of what is not saved')
      })
    }

    test(`${n.what}: moving carries a name that was refused, and asks nothing when it was saved`, async () => {
      for (const works of [true, false]) {
        const { pane, rig } = await open()
        leaveName(pane, n)
        // Built before: the house opens its panes asynchronously.
        const next: Pane = await house.open()
        await rig.move(() => next)
        assert.equal(rig.pane, pane)
        house.last('rename').resolve(works)
        await settle()
        assert.deepEqual([rig.pane === next, rig.asked, rig.result?.ok, labels(next)], [true, [], true, works ? [] : [n.unsaved]])
        house.gone(next)
      }
    })
  }

  test('with no answer it asks at the limit; one after "Cancelar" is followed, one after closing touches nothing', async () => {
    for (const closes of [false, true]) {
      const { pane, rig } = await open()
      leaveName(pane)
      await rig.close()
      mock.timers.tick(BLUR_SETTLE_LIMIT - 1)
      await settle()
      assert.deepEqual(rig.asked, [])
      mock.timers.tick(1)
      await settle()
      assert.deepEqual(rig.asked, [[SAVING]])
      await rig.answer(closes)
      house.last('rename').resolve(false)
      await settle()
      assert.deepEqual([rig.pane === pane, labels(pane)], closes ? [false, []] : [true, [NAMES[0].unsaved]])
      if (!closes) house.gone(pane)
    }
  })

  test('moving with no answer asks at the limit', async () => {
    const { pane, rig } = await open()
    leaveName(pane)
    await rig.move(() => pane)
    mock.timers.tick(BLUR_SETTLE_LIMIT)
    await settle()
    assert.deepEqual([rig.asked, rig.pane === pane], [[[SAVING]], true])
    await rig.answer(false)
  })

  test('an explicit act asks at once; with a name also being saved, only the name is waited for', async () => {
    for (const both of [false, true]) {
      const { pane, rig } = await open()
      at(pane, '[data-action="ef-accept"]').click()
      if (both) leaveName(pane)
      await rig.close()
      if (both) {
        assert.deepEqual(rig.asked, [])
        house.last('rename').resolve(true)
        await settle()
      }
      assert.deepEqual(rig.asked, [['frente sendo aceita']])
      await rig.answer(false)
      house.gone(pane)
    }
  })

  test('another name typed while it waits is neither saved nor hidden', async () => {
    const { pane, rig } = await open()
    leaveName(pane)
    await rig.close()
    assert.equal(pane.startRename('desk:m2', name => house.ask<boolean>('rename', name), 'desk'), true)
    type(pane, '[data-key="desk:m2"] .rg-rename', 'mais novo')
    house.last('rename').resolve(true)
    await settle()
    assert.deepEqual([rig.asked, at(pane, '[data-key="desk:m2"] .rg-rename').value, house.asked.length], [[['nome da mesa não salvo']], 'mais novo', 1])
    await rig.answer(false)
  })

  for (const actor of ['agent', 'remote'] as const) {
    test(`${actor}: closes once saved; refused, with no question, when something is left`, async () => {
      for (const answer of [true, false, undefined]) {
        const { pane, rig } = await open()
        leaveName(pane)
        await rig.close(actor)
        if (answer === undefined) mock.timers.tick(BLUR_SETTLE_LIMIT)
        else house.last('rename').resolve(answer)
        await settle()
        assert.deepEqual([rig.result?.ok, rig.result?.stop?.reason, rig.asked], [answer === true, answer === true ? undefined : 'unsaved', []])
        if (rig.pane) house.gone(pane)
      }
    })
  }

  test('two calls at once, and a dispose while they wait', async () => {
    const { pane } = await open()
    leaveName(pane)
    const answers: boolean[] = []
    for (let i = 0; i < 2; i++) void pane.settle!().then(v => { answers.push(v) })
    await settle()
    assert.deepEqual(answers, [])
    house.gone(pane)
    await settle()
    assert.deepEqual(answers, [true, true])
  })

  test('a channel of the centre that could not save is still a false', async () => {
    for (const [answer, whole] of [[async () => false, false], [async () => true, true], [undefined, true]] as const) {
      const seats = new CenterSeats(() => {})
      seats.attach({ channelId: 'c_1', work: { pending: () => [], ...(answer ? { settle: answer } : {}) }, dispose() {} })
      assert.equal(await sumWork(() => seats.parts()).settle!(), whole)
    }
  })
})
