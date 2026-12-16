// The speech's foot (issue #74): every speech ends in a foot line that is always drawn (its room is reserved, so hovering changes no size),
// and the hover bar lives in the foot's slot, never beside or between speeches. The real view runs on a stand-in page (support/channel-dom.ts).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FakeElement, loadChannelViews, page } from './support/channel-dom.ts'

interface View { readonly element: FakeElement; attach(frame: unknown, channelId: string): void; dispose(): void }
interface Views { View: new () => View }

const CHANNEL = 'c_1'
const AT = '2026-01-01T00:00:00.000Z'
const ANA = { id: 'a1', name: 'ana', role: 'member' }
const PERSON = { id: 'user', name: 'usuário', role: 'moderator' }

const channel = { id: CHANNEL, name: 'obra', title: 'Obra', owner: { kind: 'user' }, members: 2, seenByUser: 9, createdAt: AT }
const lines = [
  { seq: 1, at: AT, kind: 'message', from: ANA, body: 'Posso subir?' },
  { seq: 2, at: AT, kind: 'message', from: PERSON, body: 'Pode.' },
  { seq: 3, at: AT, kind: 'message', from: ANA, body: 'Subi.' },
]
const answers: Record<string, () => unknown> = {
  members: () => ({ channel, members: [], removed: [] }),
  history: () => ({ channel, more: false, last: lines.length, lines, polls: [] }),
}
/** The app's action bar as the view sees it: the host draws it, here a bare element. */
const actionBar = (): { element: FakeElement; refresh(): void; dispose(): void } => ({ element: new FakeElement('div'), refresh() {}, dispose() {} })
const host = {
  request: (name: string) => Promise.resolve(answers[name]?.() ?? {}),
  onEvent: () => ({ dispose() {} }),
  marks: {
    of: () => ({ unread: 0, toMe: 0, seen: 9 }), asksOf: () => [], owedOf: () => [],
    viewed() {}, attended() {}, paneChanged() {}, onDidChange: () => ({ dispose() {} }),
  },
  channels: () => [channel],
  agent: () => undefined, personEmblem: () => undefined, onDidChangeEmblems: () => ({ dispose() {} }), moderatorName: () => undefined,
  files: {
    inspect: async () => [], pick: async () => [], stageImage: async () => undefined,
    discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}),
  },
  follow() {}, linkMenu() {}, menu() {}, ask: async () => ({}), run: async () => undefined, peek() {}, copyLink() {}, emblemMenu() {}, actionBar,
  movePane() {}, closePane() {}, tabMenu() {}, writeClipboard() {}, keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
}

let createChannelViews: (host: unknown) => unknown
let views: Views
const alive = new Set<{ dispose(): void }>()
const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })

before(async () => { ({ createChannelViews } = await loadChannelViews()) })
beforeEach(() => { page.body.replaceChildren(); views = createChannelViews(host) as Views })
afterEach(() => { for (const v of alive) v.dispose(); alive.clear() })

const open = async (): Promise<View> => {
  const view = new views.View()
  alive.add(view)
  page.body.append(view.element)
  view.attach({ kind: 'pane', id: `channel:${CHANNEL}`, title: () => 'obra', setTitle() {}, showMenu() {} }, CHANNEL)
  await tick()
  return view
}
const speech = (root: FakeElement, seq: number): FakeElement => {
  const row = root.querySelector(`.ch-msg[data-seq="${seq}"]`)
  assert.ok(row, `speech ${seq} is drawn`)
  return row
}
const slotOf = (row: FakeElement): FakeElement | null => row.querySelector(':scope > .ch-mfoot')?.querySelector(':scope > .ch-hbslot') ?? null

describe('the speech foot: always there, and the hover bar enters its slot', () => {
  test('every speech (the person’s too) ends in a foot with a slot, before any hover', async () => {
    const view = await open()
    for (const seq of [1, 2, 3]) {
      const row = speech(view.element, seq)
      assert.ok(slotOf(row), `speech ${seq} has its foot and slot`)
      assert.equal(row.querySelector('.ch-hb'), null, 'no bar yet: the foot holds the room, not the bar')
    }
    assert.ok(speech(view.element, 2).classList.contains('ch-me'))
  })

  test('the foot is the last child of the speech, so the bar is never between two speeches', async () => {
    const view = await open()
    for (const seq of [1, 2, 3]) {
      const kids = speech(view.element, seq).children
      assert.ok(kids[kids.length - 1]!.classList.contains('ch-mfoot'), `speech ${seq} ends in its foot`)
    }
  })

  test('the "go to the end" arrow stacks above the stuck foot, so the foot never covers it', () => {
    const css = readFileSync(new URL('../../extensions/channels/renderer/channels.css', import.meta.url), 'utf8')
    const z = (selector: string): number => {
      const rule = css.split('\n').find(l => l.startsWith(selector + ' {'))
      assert.ok(rule, `a rule for ${selector}`)
      return Number(/z-index:\s*(\d+)/.exec(rule)?.[1])
    }
    assert.ok(z('.ch-newbar') > z('.ch-mfoot'), 'the arrow is above the foot')
  })

  test('"X está pensando…" stacks above the stuck foot (it was hidden under it) and below the "go to the end" arrow', () => {
    const css = readFileSync(new URL('../../extensions/channels/renderer/channels.css', import.meta.url), 'utf8')
    const z = (selector: string): number => {
      const rule = css.split('\n').find(l => l.startsWith(selector + ' {'))
      assert.ok(rule, `a rule for ${selector}`)
      const m = /z-index:\s*(\d+)/.exec(rule)
      assert.ok(m, `${selector} has its own z-index`)
      return Number(m[1])
    }
    assert.ok(z('.ch-thinking') > z('.ch-mfoot'), 'the line is above the opaque stuck foot')
    assert.ok(z('.ch-thinking') < z('.ch-newbar'), 'the arrow stays above the line')
  })

  test('while the "go to the end" arrow shows, the foot keeps clear of it: its padding grows, its height does not', () => {
    const css = readFileSync(new URL('../../extensions/channels/renderer/channels.css', import.meta.url), 'utf8')
    const rule = css.split('\n').find(l => l.includes('.ch-newbar.jump:not([hidden])') && l.includes('.ch-mfoot'))
    assert.ok(rule, 'a rule that moves the foot aside only while the arrow shows')
    assert.match(rule, /padding-right:\s*\d+px/)
    assert.doesNotMatch(rule, /(?:^|[\s{;])(?:height|min-height|margin[a-z-]*):/)
  })

  test('the mouse over a speech puts the bar in that speech’s slot, and over another moves it there', async () => {
    const view = await open()
    const first = speech(view.element, 1)
    first.fire('mouseover')
    const bar = view.element.querySelector('.ch-hb')
    assert.ok(bar, 'the bar is drawn')
    assert.equal(bar.parentElement, slotOf(first))
    const mine = speech(view.element, 2)
    mine.fire('mouseover')
    assert.equal(bar.parentElement, slotOf(mine), 'it moved to the person’s speech, inside the foot')
    assert.equal(view.element.querySelectorAll('.ch-hb').length, 1, 'one bar for the whole conversation')
  })
})
