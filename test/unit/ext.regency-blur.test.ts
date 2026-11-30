// Clicking the × takes the focus from the name being typed in a row of the Regency, which begins to save it: what the real
// `PaneLeave` then does with the real pane (support/blur-rig.ts). The stand-in page fires no blur of its own: `blur()` is
// the click on the ×.
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PaneWork } from '../../app/renderer/pane-work.ts'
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
    test(`${n.what}: asks although the save is about to work`, async () => {
      const { pane, rig } = await open()
      leaveName(pane, n)
      await rig.close()
      assert.deepEqual([rig.asked, house.asked.length], [[[SAVING]], 1])
      house.last('rename').resolve(true)
      await rig.answer(false)
      assert.equal(rig.result?.stop?.reason, 'cancelled')
    })
  }
})
