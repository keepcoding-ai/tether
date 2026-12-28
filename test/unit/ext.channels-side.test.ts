// One chat (issue #44): the person speaks from the right, every agent from the left, in every place that draws the channel's view
// (its own tab and the embedded one: issue, effort, Regency, the pocket). The real view runs on a stand-in page (support/channel-dom.ts);
// the side is one class on the row (`ch-me`), placed by channels.css. In a broadcast room the person takes no side: the row is a
// full-width panel (`bc-own`).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeElement, loadChannelViews, page } from './support/channel-dom.ts'

interface View { readonly element: FakeElement; attach(frame: unknown, channelId: string): void; dispose(): void }
interface Embedded { readonly element: FakeElement; dispose(): void }
interface Views { View: new () => View; mountEmbed(place: FakeElement, channelId: string): Embedded }

const CHANNEL = 'c_1'
const AT = '2026-01-01T00:00:00.000Z'
const ANA = { seat: 'a1', id: 'a1', name: 'ana', role: 'member' }
const CHEF = { seat: 'a2', id: 'a2', name: 'chefe', role: 'owner' }
const PERSON = { seat: 'user', id: 'user', name: 'usuário', role: 'moderator' }
const poll = { type: 'ok', question: 'Pode?', options: ['ok', 'não ok'], to: [{ id: 'a1', name: 'ana' }], closesAt: '2099-01-01T00:00:00.000Z' }

const channel = { id: CHANNEL, name: 'obra', title: 'Obra', owner: { kind: 'user' }, members: 2, seenByUser: 9, createdAt: AT }
const lines = [
  { seq: 1, at: AT, kind: 'message', from: ANA, body: 'Posso subir?' },
  { seq: 2, at: AT, kind: 'message', from: PERSON, body: 'Pode.' },
  { seq: 3, at: AT, kind: 'message', from: PERSON, body: 'Depois me conta.' },
  { seq: 4, at: AT, kind: 'message', from: CHEF, body: 'Eu acompanho.' },
  { seq: 5, at: AT, kind: 'poll', from: PERSON, body: '', poll },
  { seq: 6, at: AT, kind: 'poll', from: ANA, body: '', poll },
]
const answers: Record<string, () => unknown> = {
  members: () => ({ channel, members: [], removed: [] }),
  history: () => ({ channel, more: false, last: lines.length, lines, polls: [] }),
}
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
  follow() {}, linkMenu() {}, menu() {}, ask: async () => ({}), run: async () => undefined, peek() {}, copyLink() {}, emblemMenu() {},
  movePane() {}, closePane() {}, tabMenu() {}, writeClipboard() {}, keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
}

let createChannelViews: (host: unknown) => unknown
let views: Views
const alive = new Set<{ dispose(): void }>()
const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })

before(async () => { ({ createChannelViews } = await loadChannelViews()) })
beforeEach(() => { page.body.replaceChildren(); views = createChannelViews(host) as Views })
afterEach(() => { for (const v of alive) v.dispose(); alive.clear() })

/** Which rows stand on the person's side, by seq, read from the drawn conversation. */
const sides = (root: FakeElement): Record<string, 'me' | 'them'> => {
  const out: Record<string, 'me' | 'them'> = {}
  for (const r of root.querySelectorAll('.ch-msg, .ch-prow')) out[r.dataset.seq!] = r.classList.contains('ch-me') ? 'me' : 'them'
  return out
}
const EXPECTED = { 1: 'them', 2: 'me', 3: 'me', 4: 'them', 5: 'me', 6: 'them' }

describe('one chat: the person on the right, the agents on the left', () => {
  test('in its own tab: the person’s speeches and polls wear the side, every agent’s (also the owner’s) does not', async () => {
    const view = new views.View()
    alive.add(view)
    page.body.append(view.element)
    view.attach({ kind: 'pane', id: `channel:${CHANNEL}`, title: () => 'obra', setTitle() {}, showMenu() {} }, CHANNEL)
    await tick()
    assert.deepEqual(sides(view.element), EXPECTED)
  })

  test('embedded (issue, effort, Regency, pocket): the same rule, no copy per place', async () => {
    const view = views.mountEmbed(page.body, CHANNEL)
    alive.add(view)
    await tick()
    assert.deepEqual(sides(view.element), EXPECTED)
  })

  test('in a broadcast no row takes the person’s side: the person’s speeches and polls wear the panel class', async () => {
    Object.assign(channel, { kind: 'broadcast' })
    try {
      const view = views.mountEmbed(page.body, CHANNEL)
      alive.add(view)
      await tick()
      assert.deepEqual(sides(view.element), { 1: 'them', 2: 'them', 3: 'them', 4: 'them', 5: 'them', 6: 'them' })
      const panels = view.element.querySelectorAll('.ch-msg, .ch-prow').filter(r => r.classList.contains('bc-own')).map(r => r.dataset.seq)
      assert.deepEqual(panels, ['2', '3', '5'])
    } finally { delete (channel as { kind?: string }).kind }
  })
})
