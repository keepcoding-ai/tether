// The card "+ Novo" as the box of a command an agent ran: what the plan makes carries the call the card was opened with, and the
// opening settles when the plan ran or the card closed. The page is a stand-in, and nothing of the card is drawn.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CreateCard, type CreateViewHost } from '../../extensions/regency/renderer/create-view.ts'

const element = () => ({ setAttribute() {}, addEventListener() {}, append() {}, showModal() {}, close() {}, remove() {}, querySelector: () => null, dataset: {}, open: true })
Object.assign(globalThis, { document: { createElement: element, body: element() } })

function setup() {
  const runs: { call: string | undefined; end(): void }[] = []
  const host = { run: (_state: unknown, call?: string) => new Promise(resolve => { runs.push({ call, end: () => resolve({ ok: true, after() {} }) }) }) } as unknown as CreateViewHost
  const card = new CreateCard(host)
  const inside = Object.assign(card as unknown as { runIt(): Promise<void> }, { render() {}, focusFirst() {} })
  return { card, runs, confirm: () => inside.runIt() }
}
const over = async (p: Promise<void>): Promise<boolean> => { let ended = false; void p.then(() => { ended = true }); await new Promise(r => setImmediate(r)); return ended }

test('the plan of a card an agent opened runs with its call, and the opening settles once it ran', async () => {
  const { card, runs, confirm } = setup()
  const opening = card.open({}, () => {}, undefined, 'c')
  assert.equal(await over(opening), false)
  const ran = confirm()
  card.close(false)
  assert.equal(await over(opening), false, 'closed with the plan still running')
  runs[0]!.end()
  await ran
  assert.equal(await over(opening), true)

  const hers = card.open({}, () => {})
  void confirm()
  assert.deepEqual(runs.map(r => r.call), ['c', undefined])
  runs[1]!.end()
  assert.equal(await over(hers), true)
})

test('the card closed, or replaced, with nothing made settles too', async () => {
  const { card } = setup()
  const first = card.open({}, () => {}, undefined, 'c')
  const second = card.open({}, () => {}, undefined, 'd')
  assert.deepEqual([await over(first), await over(second)], [true, false])
  card.close()
  assert.equal(await over(second), true)
})
