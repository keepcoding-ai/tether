// The speech's foot (issue #74): every speech ends in a foot line that is always drawn (its room is reserved, so hovering changes no size),
// and the hover bar lives in the foot's slot, never beside or between speeches.
// Under the conversation, the strip of who is at work: always there, one chip per agent, each with its own stop. The real view runs on a stand-in page (support/channel-dom.ts).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FakeElement, loadChannelViews, page } from './support/channel-dom.ts'

interface View { readonly element: FakeElement; attach(frame: unknown, channelId: string): void; dispose(): void }
interface Views { View: new () => View }

const CHANNEL = 'c_1'
const AT = '2026-01-01T00:00:00.000Z'
const ANA = { seat: 'a1', id: 'a1', name: 'ana', role: 'member' }
const PERSON = { seat: 'user', id: 'user', name: 'usuário', role: 'moderator' }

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

describe('the strip of who is at work, between the conversation and the box', () => {
  const member = (id: string, name: string) => ({ id, name, muted: false, since: AT, by: 'user', alive: true, path: 'inside' })
  const members = [member('a1', 'ana'), member('b2', 'beto'), member('c3', '<b>caio</b>')]
  const rig = (opts: { interrupts?: boolean } = {}) => {
    const busy = new Set<string>()
    const asked: Array<{ agent?: string; done: () => void }> = []
    let tell = (): void => {}
    const v = createChannelViews({
      ...host,
      request: (name: string, args: Record<string, unknown>) => name === 'members' ? Promise.resolve({ channel, members, removed: [] })
        : name === 'interrupt' ? new Promise(resolve => { asked.push({ ...(args.agent !== undefined ? { agent: String(args.agent) } : {}), done: () => resolve({ interrupted: [], skipped: [], seq: 1 }) }) })
          : host.request(name),
      busy: { is: (id: string) => busy.has(id), onDidChange: (l: () => void) => { tell = l; return { dispose() {} } } },
      interrupts: () => opts.interrupts !== false,
    }) as Views
    return { v, asked, work: (...ids: string[]) => { busy.clear(); for (const id of ids) busy.add(id); tell() } }
  }
  const openIn = async (v: Views): Promise<FakeElement> => {
    views = v
    const view = await open()
    const strip = view.element.querySelector('.ch-thinking')
    assert.ok(strip, 'the strip is there before anybody works')
    return strip
  }
  const names = (strip: FakeElement): string[] => strip.querySelectorAll('.ch-oname').map(e => e.textContent)
  const stopOf = (strip: FakeElement, id: string): FakeElement => {
    const b = strip.querySelector(`.ch-work[data-agent="${id}"]`)?.querySelector('.ch-stop')
    assert.ok(b, `the stop of ${id}`)
    return b
  }

  test('its height is fixed in the css, it is in the flow of the page and nothing fades it', () => {
    const css = readFileSync(new URL('../../extensions/channels/renderer/channels.css', import.meta.url), 'utf8')
    const rule = css.split('\n').find(l => l.startsWith('.ch-thinking {'))
    assert.ok(rule)
    assert.match(rule, /[^-]height: 30px/)
    assert.doesNotMatch(rule, /position|opacity|pointer-events/)
    assert.doesNotMatch(css, /\.near\b/)
  })

  test('it stays, empty, when nobody works; one chip per agent, the name as text; the general stop only from two on', async () => {
    const r = rig()
    const strip = await openIn(r.v)
    assert.equal(strip.parentElement?.classList.contains('ch-foot'), true)
    assert.equal(strip.childElementCount, 0)
    assert.equal(strip.classList.contains('on'), false)
    r.work('c3')
    assert.equal(strip.classList.contains('on'), true)
    assert.deepEqual(names(strip), ['<b>caio</b>'])
    assert.equal(strip.querySelector('.ch-work')!.textContent.startsWith('<b>caio</b> está pensando…'), true)
    assert.equal(strip.querySelector('.ch-stop.all'), null)
    const kept = strip.querySelector('.ch-work[data-agent="c3"]')
    r.work('a1', 'c3')
    assert.deepEqual(names(strip), ['ana', '<b>caio</b>'])
    assert.equal(strip.querySelector('.ch-work[data-agent="c3"]'), kept, 'the chip of who goes on working is the same element')
    assert.equal((strip.querySelector('.ch-stop.all') as unknown as { title: string }).title, 'Interromper todos')
    assert.equal((stopOf(strip, 'a1') as unknown as { title: string }).title, 'Interromper ana')
    r.work()
    assert.equal(strip.childElementCount, 0)
    assert.equal(strip.classList.contains('on'), false)
  })

  test('the stop of an agent asks for it alone and holds only its own button (and the general one) until answered', async () => {
    const r = rig()
    const strip = await openIn(r.v)
    r.work('a1', 'b2')
    const all = strip.querySelector('.ch-stop.all')!
    stopOf(strip, 'a1').click()
    stopOf(strip, 'a1').click()
    assert.deepEqual(r.asked.map(a => a.agent), ['a1'], 'asked once')
    assert.equal(stopOf(strip, 'a1').disabled, true)
    assert.equal(stopOf(strip, 'b2').disabled, false, 'the other goes on answering')
    assert.equal(all.disabled, true)
    stopOf(strip, 'b2').click()
    assert.deepEqual(r.asked.map(a => a.agent), ['a1', 'b2'])
    r.asked[0]!.done(); await tick()
    assert.equal(stopOf(strip, 'a1').disabled, false)
    assert.equal(stopOf(strip, 'b2').disabled, true, 'the answer of one does not free the other')
    r.asked[1]!.done(); await tick()
    assert.equal(all.disabled, false)
    all.click()
    assert.equal(r.asked[2]!.agent, undefined, 'the general one names nobody')
    assert.deepEqual([stopOf(strip, 'a1').disabled, stopOf(strip, 'b2').disabled, all.disabled], [true, true, true])
    r.asked[2]!.done(); await tick()
    assert.deepEqual([stopOf(strip, 'a1').disabled, stopOf(strip, 'b2').disabled, all.disabled], [false, false, false])
  })

  test('a view that may not interrupt has the chips and no stop', async () => {
    const r = rig({ interrupts: false })
    const strip = await openIn(r.v)
    r.work('a1', 'b2')
    assert.deepEqual(names(strip), ['ana', 'beto'])
    assert.equal(strip.querySelectorAll('.ch-stop').length, 0)
  })
})
