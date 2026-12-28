// One chat, one piece (issue #44): the box and the list of speeches are put together by the same code in every conversation (the
// channel in its own tab, the broadcast, the channel embedded in an issue, the Direto). What differs is only what a conversation does not
// have: it is hidden or left out, never drawn another way. The real view runs on the stand-in page (support/channel-dom.ts); the shape of
// a piece is its tag, its classes and the order of its children.
import { before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PairLine, PairPage, PairSource } from '../../extensions/channels/renderer/pair.ts'
import type { PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import { FakeElement, loadChannelViews, loadView, page } from './support/channel-dom.ts'

interface View { readonly element: FakeElement; attach(frame: unknown, channelId: string): void; dispose(): void }
interface Embedded { readonly element: FakeElement; dispose(): void }
interface Views { View: new () => View; mountEmbed(place: FakeElement, channelId: string): Embedded }

const AT = '2026-01-01T00:00:00.000Z'
const ANA = { seat: 'a1', id: 'a1', name: 'ana', role: 'member' }
const PERSON = { seat: 'user', id: 'user', name: 'usuário', role: 'moderator' }
const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })

let pickCalls = 0
const files = { inspect: async () => [], pick: async () => { pickCalls++; return [] }, stageImage: async () => undefined, discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}) }
/** The app's action bar, as the pieces of the box see it: the host draws it, so every conversation gets the same one. */
const actionBar = (): { element: FakeElement; refresh(): void; dispose(): void } => ({ element: new FakeElement('div'), refresh() {}, dispose() {} })
const services = {
  files, follow() {}, linkMenu() {}, menu() {}, ask: async () => ({}), run: async () => undefined, peek() {}, writeClipboard() {}, actionBar,
  keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
}

const channelOf = (id: string, name: string, kind?: 'broadcast') => ({ id, name, title: name, owner: { kind: 'user' }, members: 1, seenByUser: 9, createdAt: AT, ...(kind ? { kind } : {}) })
const lines = [
  { seq: 1, at: AT, kind: 'message', from: ANA, body: 'Posso subir?' },
  { seq: 2, at: AT, kind: 'message', from: PERSON, body: 'Pode.' },
]

/** A host of a channel the way the app has it: everything on, the audience one member, and the broadcast's own screen when asked. */
function channelHost(c: ReturnType<typeof channelOf>, said: readonly unknown[] = lines): Record<string, unknown> {
  const answers: Record<string, () => unknown> = {
    members: () => ({ channel: c, members: [{ id: 'a1', name: 'ana', muted: false, since: '', by: '', alive: true, path: 'inside' }], removed: [] }),
    history: () => ({ channel: c, more: false, last: said.length, lines: said, polls: [] }),
  }
  return {
    request: (name: string) => Promise.resolve(answers[name]?.() ?? {}),
    onEvent: () => ({ dispose() {} }),
    marks: { of: () => ({ unread: 0, toMe: 0, seen: 9 }), asksOf: () => [], owedOf: () => [], viewed() {}, attended() {}, paneChanged() {}, onDidChange: () => ({ dispose() {} }) },
    channels: () => [c],
    agent: () => undefined, personEmblem: () => undefined, onDidChangeEmblems: () => ({ dispose() {} }), moderatorName: () => undefined,
    copyLink() {}, emblemMenu() {}, movePane() {}, closePane() {}, tabMenu() {},
    ...(c.kind === 'broadcast' ? { broadcast: { agents: () => [], onDidChange: () => ({ dispose() {} }) } } : {}),
    ...services,
  }
}

let createChannelViews: (host: unknown) => unknown
let createPairMount: (p: PairPlace, o?: { attach?: boolean }) => { mount(where: FakeElement, s: PairSource): { element: FakeElement; dispose(): void }; dispose(): void }
before(async () => {
  ({ createChannelViews } = await loadChannelViews())
  ;({ createPairMount } = await loadView<{ createPairMount: typeof createPairMount }>('extensions/channels/renderer/pair-mount.ts'))
})
beforeEach(() => { page.body.replaceChildren() })

const PAGE: PairPage = {
  epoch: 'e1', more: false,
  lines: [
    { pos: 1, id: 'a1', who: 'them', text: 'Posso subir?', at: AT },
    { pos: 2, id: 'u1', who: 'me', text: 'Pode.', at: AT },
  ] satisfies PairLine[],
}
function pairSource(): PairSource {
  const none = { dispose() {} }
  return {
    id: 'direct:a1', other: { id: 'a1', name: () => 'ana' },
    open: async () => ({ degraded: false }), newest: async () => PAGE, before: async () => ({ lines: [], more: false }), say: async () => {},
    onLines: () => none, onReset: () => none, close() {},
  }
}

/** The names of an element's classes in a fixed order, with its tag: what its looks are made of. */
const face = (e: FakeElement): string => `${e.tagName.toLowerCase()}.${e.className.split(' ').filter(c => c !== 'bcast').sort().join('.')}`

/** The shape of a piece: face and children in order. `drop` leaves out what the conversation does not have (hidden, or not offered). */
function shape(e: FakeElement, drop: (e: FakeElement) => boolean): string {
  const kids = e.children.filter(k => !drop(k)).map(k => shape(k, drop))
  return kids.length === 0 ? face(e) : `${face(e)}(${kids.join(',')})`
}
const hiddenOf = (root: FakeElement): string[] => [root, ...root.querySelectorAll('*')].filter(e => e.hidden).map(face)
/**
 * What a conversation may not have, left out of the comparison: the recipients ("para" and its list: the Direto hides them, the channel
 * shows them), the polls (the form and the "Enquete" bar) and the broadcast's own target row (with its `bcast` mark on the box).
 */
const NOT_OFFERED = (e: FakeElement): boolean => ['ch-say-para', 'ch-dsel', 'ch-pf', 'ch-say-bar', 'bc-target'].some(c => e.classList.contains(c))

interface Drawn { box: FakeElement; list: FakeElement; pane: FakeElement; dispose(): void }

async function drawChannel(c: ReturnType<typeof channelOf>, how: 'tab' | 'embed', said?: readonly unknown[]): Promise<Drawn> {
  const views = createChannelViews(channelHost(c, said)) as Views
  if (how === 'embed') {
    const v = views.mountEmbed(page.body, c.id)
    await tick()
    return { box: v.element.querySelector('.ch-say')!, list: v.element.querySelector('.ch-msgs')!, pane: v.element, dispose: () => v.dispose() }
  }
  const v = new views.View()
  page.body.append(v.element)
  v.attach({ kind: 'pane', id: `channel:${c.id}`, title: () => c.name, setTitle() {}, showMenu() {} }, c.id)
  await tick()
  return { box: v.element.querySelector('.ch-say')!, list: v.element.querySelector('.ch-msgs')!, pane: v.element, dispose: () => v.dispose() }
}

async function drawDirect(): Promise<Drawn> {
  const mount = createPairMount(services as unknown as PairPlace, { attach: true })
  const v = mount.mount(page.body, pairSource())
  await tick(); await tick()
  return { box: v.element.querySelector('.ch-say')!, list: v.element.querySelector('.ch-msgs')!, pane: v.element, dispose: () => { v.dispose(); mount.dispose() } }
}

describe('one chat: the same box and the same list in every conversation', () => {
  test('the channel, the broadcast, the channel embedded and the Direto put the box together the same way', async () => {
    const drawn = {
      channel: await drawChannel(channelOf('c_1', 'obra'), 'tab'),
      embedded: await drawChannel(channelOf('c_2', 'obra'), 'embed'),
      broadcast: await drawChannel(channelOf('b_1', 'todos', 'broadcast'), 'tab'),
      direct: await drawDirect(),
    }
    const base = shape(drawn.channel.box, NOT_OFFERED)
    assert.match(base, /ch-say-in\(.*textarea\.ch-field/, 'it is the channel\'s box: one line, the field inside')
    for (const [name, d] of Object.entries(drawn)) assert.equal(shape(d.box, NOT_OFFERED), base, `${name}: the same box`)
    // The box is the one the channel has: no row of buttons, no text on the send button.
    for (const [name, d] of Object.entries(drawn)) {
      assert.equal(d.box.querySelectorAll('.ch-say-row').length, 0, `${name}: no second form of the box`)
      assert.ok(d.box.classList.contains('mn'), `${name}: the box is the channel's`)
      assert.ok(d.box.querySelector('.ch-send')!.classList.contains('round'), `${name}: the round send button`)
    }
    // What the Direto does not have is hidden, never drawn another way: the recipients.
    assert.deepEqual(hiddenOf(drawn.channel.box).filter(h => h.includes('ch-say-para') || h.includes('ch-dsel')), [])
    assert.ok(hiddenOf(drawn.direct.box).some(h => h.includes('ch-say-para')), 'the Direto hides "para"')
    assert.ok(hiddenOf(drawn.direct.box).some(h => h.includes('ch-dsel')), 'the Direto hides the recipients\' list')
    assert.equal(drawn.direct.box.querySelectorAll('.ch-pf, .ch-pollbtn').length, 0, 'the Direto has no polls')
    assert.ok(drawn.channel.box.querySelectorAll('.ch-pf').length > 0, 'the channel has them')
    for (const d of Object.values(drawn)) d.dispose()
  })

  test('no keys hint under the box in any conversation; the line under it holds only the agent\'s settings, hidden without them', async () => {
    const drawn = {
      channel: await drawChannel(channelOf('c_1', 'obra'), 'tab'),
      embedded: await drawChannel(channelOf('c_2', 'obra'), 'embed'),
      broadcast: await drawChannel(channelOf('b_1', 'todos', 'broadcast'), 'tab'),
      direct: await drawDirect(),
    }
    for (const [name, d] of Object.entries(drawn)) {
      assert.equal(d.box.querySelectorAll('.ch-say-keys').length, 0, `${name}: no keys line`)
      assert.doesNotMatch(d.box.textContent, /Enter envia|nova linha/, `${name}: no keys words`)
      const kids = d.box.children
      const foot = kids[kids.indexOf(d.box.querySelector(':scope > .ch-say-in')!) + 1]!
      assert.ok(foot.classList.contains('ch-say-foot'), `${name}: the line right under the box`)
      assert.equal(foot.hidden, true, `${name}: empty and hidden without settings`)
    }
    for (const d of Object.values(drawn)) d.dispose()
  })

  test('the clip is in the box of every conversation, and it asks the same picker', async () => {
    const drawn = {
      channel: await drawChannel(channelOf('c_1', 'obra'), 'tab'),
      embedded: await drawChannel(channelOf('c_2', 'obra'), 'embed'),
      broadcast: await drawChannel(channelOf('b_1', 'todos', 'broadcast'), 'tab'),
      direct: await drawDirect(),
    }
    for (const [name, d] of Object.entries(drawn)) {
      const clip = d.box.querySelector('.ch-say-in')!.children.find(k => k.classList.contains('ch-clip'))
      assert.ok(clip, `${name}: the clip is inside the box's line`)
      assert.equal(clip.getAttribute('aria-label'), 'Anexar arquivo', `${name}: the clip says what it is`)
      assert.ok(clip.children.length > 0, `${name}: the clip has its icon`)
      const before = pickCalls
      clip.click()
      assert.equal(pickCalls, before + 1, `${name}: the clip opens the picker the paste's road uses`)
      assert.equal(d.box.querySelector('.ch-say-in')!.children[0], clip, `${name}: it is the first thing in the line`)
    }
    for (const d of Object.values(drawn)) d.dispose()
  })

  test('the list of speeches is the same piece: a speech of the agent and one of the person have the same shape', async () => {
    const channel = await drawChannel(channelOf('c_1', 'obra'), 'tab')
    const embedded = await drawChannel(channelOf('c_2', 'obra'), 'embed')
    const direct = await drawDirect()
    const row = (d: Drawn, mine: boolean): FakeElement => d.list.querySelectorAll('.ch-msg').find(r => r.classList.contains('ch-me') === mine)!
    // The only piece the Direto leaves out of a speech is "para …" (there is no addressee).
    const noDest = (e: FakeElement): boolean => e.classList.contains('ch-dest')
    for (const mine of [false, true]) {
      assert.equal(shape(row(embedded, mine), () => false), shape(row(channel, mine), () => false), `an embedded speech ${mine ? 'of the person' : 'of the agent'}`)
      assert.equal(shape(row(direct, mine), () => false), shape(row(channel, mine), noDest), `a speech ${mine ? 'of the person' : 'of the agent'}`)
      assert.equal(row(direct, mine).querySelectorAll('.ch-dest').length, 0)
    }
    assert.equal(shape(direct.list, () => false).split('ch-msg').length, shape(channel.list, noDest).split('ch-msg').length)
    channel.dispose(); embedded.dispose(); direct.dispose()
  })

  test('the channel keeps what it has: "#", "para todos" and "o canal" in the box', async () => {
    const channel = await drawChannel(channelOf('c_1', 'obra'), 'tab')
    assert.equal(channel.pane.querySelector('.ch-name-title')?.textContent, '#obra')
    assert.ok(channel.list.querySelectorAll('.ch-dest').some(d => d.textContent.includes('para todos')))
    assert.equal((channel.box.querySelector('.ch-field') as unknown as { placeholder: string }).placeholder, 'Escreva para o canal…')
    channel.dispose()
  })
})

describe('a broadcast counts the agents it reached', () => {
  const owner = { seat: 'a9', id: 'a9', name: 'dono', role: 'owner' }
  const wave = (seq: number, ids: string[]) => ({ seq, at: AT, kind: 'message', from: owner, body: `onda ${seq}`, target: { ids } })
  const header = (d: Drawn): string => d.pane.querySelector('.ch-sub')!.textContent

  test('the distinct agents of every wave added up, not the room\'s members (it has none)', async () => {
    const said = [wave(1, ['a1', 'a2']), { seq: 2, at: AT, kind: 'message', from: ANA, body: 'sim' }, wave(3, ['a2', 'a3'])]
    const d = await drawChannel(channelOf('b_1', 'todos', 'broadcast'), 'tab', said)
    assert.match(header(d), /^3 agentes/)
    assert.doesNotMatch(header(d), /membros/)
    d.dispose()
  })

  test('one agent is "1 agente"; a room that has asked nobody yet is "0 agentes"', async () => {
    const one = await drawChannel(channelOf('b_1', 'todos', 'broadcast'), 'tab', [wave(1, ['a1'])])
    assert.match(header(one), /^1 agente( |$)/)
    one.dispose()
    page.body.replaceChildren()
    const none = await drawChannel(channelOf('b_2', 'todos', 'broadcast'), 'tab', [])
    assert.match(header(none), /^0 agentes/)
    assert.match(none.list.textContent, /Nenhuma mensagem ainda\..*Escolha quem recebe/)
    assert.equal(none.pane.querySelector('.ch-join-empty'), null, 'nobody joins a broadcast')
    assert.equal(none.pane.querySelector('.ch-join')?.hidden ?? true, true)
    assert.equal(none.pane.querySelector('.ch-madd'), null, 'no "Adicionar" in the members column')
    const field = none.box.querySelector('.ch-field') as unknown as FakeElement & { value: string; selectionStart: number; selectionEnd: number }
    field.value = '/'
    field.selectionStart = field.selectionEnd = 1
    field.fire('input')
    assert.match(none.pane.textContent, /silenciar/, 'the "/" list is open')
    assert.doesNotMatch(none.pane.textContent, /\/entrar/)
    none.dispose()
  })

  test('a common channel still counts its members', async () => {
    const d = await drawChannel(channelOf('c_1', 'obra'), 'tab')
    assert.match(header(d), /^2 membros/)
    d.dispose()
  })
})
