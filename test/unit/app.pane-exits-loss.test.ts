// What is typed in a pane survives closing and moving it (#40), by the code main.ts runs when the person closes or moves a
// tab (app/renderer/guide-exits.ts over pane-leave.ts), with a real effort and a real channel (old e072c9e7, red there on
// purpose; here it is the target). Only the assembly follows main.ts (support/exits-house.ts, `assemble`).
//
// They say what a person finds afterwards, never how it is done: no question, removal or rebuild is expected. What happened
// is in the message of a failure (the story), to show that the text went with the instance that had it. The controls pass
// before and after: the same house does close, move and load, and its way of reading finds a text given back.
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { CHANNEL_GUIDE, createHouse, EFFORT_GUIDE, loadHouse, turns, type Guide, type House } from './support/exits-house.ts'

const TEXT = 'rascunho-que-ninguem-enviou'
const GUIDES: Array<{ name: string; guide: Guide; other: Guide }> = [
  { name: 'an effort, a note not sent', guide: EFFORT_GUIDE, other: CHANNEL_GUIDE },
  { name: 'a channel, a message not sent', guide: CHANNEL_GUIDE, other: EFFORT_GUIDE },
]

let house: House

before(loadHouse)
beforeEach(async () => {
  house = createHouse()
  await turns()
})
afterEach(() => { house.end() })

/** Nothing failed, and nothing was asked of the house that it does not have. */
function sound(): void {
  assert.deepEqual(house.errors(), [])
  assert.deepEqual(house.unexpected, [])
}

/** Both panes open and loaded, the fields empty. */
function ready(): void {
  for (const { guide } of GUIDES) {
    assert.deepEqual(house.places(guide), [guide.frame])
    assert.ok(house.loaded(guide), `${guide.id} has not loaded`)
    assert.equal(house.shows(guide), '')
    assert.deepEqual(house.pending(guide), [])
  }
  sound()
}

/** Types the draft: it is in its field and nowhere else, and it is all the pane would lose (something that can be carried). */
async function typed(guide: Guide): Promise<object> {
  ready()
  house.type(guide, TEXT)
  await turns()
  assert.equal(house.shows(guide), TEXT)
  assert.equal(house.fieldsWith(TEXT).length, 1)
  assert.deepEqual(house.leaks(TEXT), [])
  const pending = house.pending(guide)
  assert.ok(pending !== 'unknown')
  assert.deepEqual(pending.map(i => i.movable), [true])
  sound()
  return house.content(guide)
}

/** The action ended well and the text went nowhere else. Comes before what a case is about, so only that can be what fails. */
function afterwards(): void {
  assert.equal(house.ended, 'yes')
  sound()
  assert.deepEqual(house.leaks(TEXT), [])
}

const lost = (): string => `o texto se perdeu:\n  ${house.story.join('\n  ')}\n  perguntas: ${house.questions.length}`

describe('a draft', () => {
  for (const { name, guide, other } of GUIDES) {
    test(`closing ${name}, with every question cancelled: the same instance stays open and shows it`, async () => {
      const instance = await typed(guide)
      await house.close(guide)
      afterwards()
      assert.deepEqual(
        { sameInstance: house.panel(guide)?.shell.content === instance, places: house.places(guide), shows: house.shows(guide) },
        { sameInstance: true, places: [guide.frame], shows: TEXT },
        lost(),
      )
    })

    test(`moving ${name}, to another frame: one pane, there, and it shows it`, async () => {
      await typed(guide)
      await house.move(guide, other)
      afterwards()
      assert.ok(house.loaded(guide), 'the pane is not open and loaded after the move')
      assert.deepEqual({ places: house.places(guide), shows: house.shows(guide) }, { places: [other.frame], shows: TEXT }, lost())
    })
  }
})

describe('a message not sent is never saved', () => {
  for (const { name, guide } of GUIDES) {
    test(`closing ${name}: the question offers cancel and discard, never save`, async () => {
      await typed(guide)
      await house.close(guide)
      afterwards()
      const asked = house.questions as Array<{ choices?: Array<{ id: string }> }>
      assert.equal(asked.length, 1, lost())
      assert.deepEqual(asked[0]!.choices?.map(c => c.id), ['leave'])
    })
  }
})

describe('the controls', () => {
  for (const { name, guide, other } of GUIDES) {
    const pane = name.split(',')[0]
    test(`closing ${pane} with no draft closes it, and only it`, async () => {
      ready()
      await house.close(guide)
      afterwards()
      assert.deepEqual([house.places(guide), house.places(other)], [[], [other.frame]])
      assert.equal(house.shows(guide), undefined)
    })

    test(`moving ${pane} with no draft takes it there, loaded and empty`, async () => {
      ready()
      await house.move(guide, other)
      afterwards()
      assert.deepEqual([house.places(guide), house.places(other)], [[other.frame], [other.frame]])
      assert.ok(house.loaded(guide))
      assert.equal(house.shows(guide), '')
    })

    test(`a draft of ${pane} given to a new instance by the contract is found by the same reading`, async () => {
      const instance = await typed(guide)
      const draft = house.capture(guide)
      house.rebuild(guide)
      await turns()
      assert.notEqual(house.content(guide), instance)
      assert.ok(house.loaded(guide))
      assert.equal(house.shows(guide), '')
      assert.equal(house.restore(guide, draft), true)
      await turns()
      assert.equal(house.shows(guide), TEXT)
      assert.equal(house.fieldsWith(TEXT).length, 1)
      assert.deepEqual(house.leaks(TEXT), [])
      sound()
    })
  }
})
