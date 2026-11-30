// What a Workbench would lose if it went away (extensions/efforts/renderer/workbench-work.ts), each instance by itself: its
// two forms, what is in progress, and what nothing of it may touch afterwards. The real extension runs on a stand-in page
// (support/workbench-dom.ts). Read as the core reads it (app/renderer/pane-work.ts).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { captureWork, readPending, restoreWork, workOf, type PendingItem } from '../../app/renderer/pane-work.ts'
import { at, BENCH, BenchHouse, FakeElement, label, loadWorkbench, page, pick, settle, summary, type Bench } from './support/workbench-dom.ts'
import { type } from './support/effort-dom.ts'

const SECRET = 'segredo-do-texto'

let house: BenchHouse
before(loadWorkbench)
beforeEach(() => {
  page.body.replaceChildren()
  page.activeElement = null
  house = new BenchHouse()
  house.start()
})
afterEach(() => { house.end() })

const pending = (bench: Bench): readonly PendingItem[] => {
  const p = readPending('content', bench)
  if (p === 'unknown') throw new Error('the pane did not answer')
  return p
}
const labels = (bench: Bench): string[] => pending(bench).map(i => i.label)
const ids = (bench: Bench): string[] => pending(bench).map(i => i.id)
const capture = (bench: Bench): unknown => captureWork(workOf('content', bench), pending(bench))?.value
const restore = (bench: Bench, draft: unknown): boolean => restoreWork(workOf('content', bench), draft)

/** The pane goes and another takes its place, as a move does. */
const moved = async (bench: Bench): Promise<Bench> => {
  const draft = captureWork(workOf('content', bench), readPending('content', bench))
  house.gone(bench)
  const next = await house.open()
  if (draft) restoreWork(workOf('content', next), draft.value)
  await settle()
  return next
}

// ---- the forms
const CREATE = '.ef-dialog'
const TITLE = '.ef-dialog input[aria-required]'
const OWNER = '.ef-dialog [data-label="Dono"]'
const DESK = '.ef-dialog [data-label="Mesa"]'
const LABEL = '.ef-led'
const TEXT = '.ef-led input[aria-required]'
const has = (bench: { element: FakeElement }, selector: string): boolean => bench.element.querySelector(selector) !== null
const value = (bench: { element: FakeElement }, selector: string): string | undefined => bench.element.querySelector(selector)?.value
const words = (bench: { element: FakeElement }, selector: string): string => at(bench, `${selector} .tsel-t`).textContent
const openCreate = (bench: Bench): void => { at(bench, '.ef-head .ef-btn.pri').click() }
const openPop = (bench: Bench): void => { at(bench, '.ef-fbtn').click() }
const openNewLabel = (bench: Bench): void => { openPop(bench); at(bench, '.ef-pop-new').click() }
const openLabel = (bench: Bench, id = 'l1'): void => { openPop(bench); at(bench, `.ef-pop-row[data-label="${id}"] .edit`).click() }
const submit = (bench: { element: FakeElement }, form: string): void => { at(bench, form).fire('submit') }
const button = (root: FakeElement, text: string): FakeElement => {
  const b = root.querySelectorAll('button').find(x => x.textContent === text)
  if (!b) throw new Error(`no button ${text}`)
  return b
}
const error = (bench: { element: FakeElement }): string => at(bench, '.ef-dialog .ef-err').textContent
const fillCreate = (bench: Bench, title = SECRET): void => { openCreate(bench); type(bench, TITLE, title); pick(at(bench, OWNER), 'ana') }

describe('workbench work: what was lost', () => {
  test('the pane is rebuilt: the new effort comes back', async () => {
    const bench = await house.open()
    fillCreate(bench)
    const next = await moved(bench)
    assert.deepEqual([value(next, TITLE), value(next, OWNER)], [SECRET, 'a1'])
  })

  test('the pane is rebuilt: the label comes back', async () => {
    const bench = await house.open()
    openLabel(bench)
    type(bench, TEXT, 'outro texto')
    assert.equal(value(await moved(bench), TEXT), 'outro texto')
  })

  test('Esc while the effort is being created, then a refusal: the title is still there', async () => {
    const bench = await house.open()
    fillCreate(bench)
    submit(bench, CREATE)
    at(bench, TITLE).fire('keydown', { key: 'Escape' })
    house.last('create').reject(new Error('não'))
    await settle()
    assert.deepEqual([value(bench, TITLE), error(bench)], [SECRET, 'não'])
  })

  test('Esc while the label is being saved, then a refusal: the text is still there', async () => {
    const bench = await house.open()
    openNewLabel(bench)
    type(bench, TEXT, SECRET)
    submit(bench, LABEL)
    at(bench, TEXT).fire('keydown', { key: 'Escape' })
    house.last('label').reject(new Error('não'))
    await settle()
    assert.equal(value(bench, TEXT), SECRET)
  })

  test('the owner chosen is gone and another comes: she chooses that one with the title still there', async () => {
    house.agents = [{ id: 'a1', name: 'ana' }]
    const bench = await house.open()
    fillCreate(bench)
    await house.setWorld({ agents: [{ id: 'a3', name: 'caio' }] })
    pick(at(bench, OWNER), 'caio')
    submit(bench, CREATE)
    assert.deepEqual(house.last('create').args, { title: SECRET, owner: 'a3', desk: 'm1' })
  })

  test('a label removed by a pane that is gone already changes no params', async () => {
    const bench = await house.open({ wb: { filter: { labels: ['l1'] } } })
    openLabel(bench)
    button(at(bench, LABEL), 'Remover etiqueta').click()
    button(at(bench, LABEL), 'Remover').click()
    house.gone(bench)
    const before = house.params.length
    house.last('unlabel').resolve()
    await settle()
    assert.equal(house.params.length, before)
  })
})

describe('workbench: the instance the type answers by', () => {
  test('one that leaves after another came does not take its place', async () => {
    const [one, two] = [await house.open(), await house.open()]
    house.gone(one)
    assert.equal(house.type.has(BENCH), true)
    house.type.focus(BENCH)
    assert.equal(page.activeElement, two.element)
  })

  // `live` (renderer.ts) holds one instance: the newer one takes the place of the older, which does not get it back.
  test('the newer one leaves and the older stays: the type still answers by it', { todo: 'needs more than one instance in `live`' }, async () => {
    const [one, two] = [await house.open(), await house.open()]
    house.gone(two)
    assert.equal(house.type.has(BENCH), true)
    house.type.focus(BENCH)
    assert.equal(page.activeElement, one.element)
  })
})
