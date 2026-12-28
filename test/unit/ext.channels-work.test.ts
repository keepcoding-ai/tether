// What a channel's view would lose if it went away (extensions/channels/renderer/channel-work.ts), each instance by itself:
// the box, the poll form, the reason of a vote and what is in progress. The real view runs on a stand-in page
// (support/channel-dom.ts) and a host that answers when the test says so. Read as the core reads it (app/renderer/pane-work.ts).
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { captureWork, readPending, restoreWork, sumWork, workOf, type PaneWork, type PendingItem } from '../../app/renderer/pane-work.ts'
import { ChannelDraft, pollChanged, textLeft, WorkLog, type ComposerDraft } from '../../extensions/channels/renderer/channel-work.ts'
import { emptyDraft, type PollDraft } from '../../extensions/channels/renderer/poll-form-rules.ts'
import type { OutsideQuote } from '../../extensions/channels/renderer/embed.ts'
import { FakeElement, loadChannelViews, page } from './support/channel-dom.ts'
import { neverLost, noGap } from './support/gap-rig.ts'

interface View {
  readonly element: FakeElement
  attach(frame: unknown, channelId: string): void
  dispose(): void
  replyTo(seq: number): void
  openPollForm(call?: string): Promise<void>
  reactFocused(emoji: string | undefined, last?: boolean, call?: string): Promise<void>
}
interface Embedded { readonly element: FakeElement; readonly work: PaneWork; quote(q: OutsideQuote): boolean; dispose(): void }
interface Views { View: new () => View; mountEmbed(place: FakeElement, channelId: string): Embedded }
interface File { path: string; name: string; size: number; isDirectory: boolean; missing: boolean; staged?: true }
interface Asked { name: string; args: Record<string, unknown>; call?: string | undefined; resolve(v: unknown): void; reject(e: Error): void }

const SECRET = 'segredo-do-texto'
const CHANNEL = 'c_1'
const ANA = { id: 'a1', name: 'ana', muted: false, since: '', by: 'user', alive: true, path: 'inside' }
const BIA = { ...ANA, id: 'b1', name: 'bia' }

let createChannelViews: (host: unknown) => unknown
let views: Views
/** The requests the host has not answered; `history` and `members` are answered by themselves unless `loading` holds them. */
let asked: Asked[] = []
let loading = false
let members: Array<typeof ANA> = []
let roomOwner: { kind: 'user' } | { kind: 'agent'; id: string; name: string } = { kind: 'user' }
let closed = false
let pollOpen = true
let discarded: string[] = []
let events = new Map<string, (ev: unknown) => void>()
/** What the picker of files gives, when the test says so. */
let picks: Array<(files: File[]) => void> = []

const channel = (): object => ({
  id: CHANNEL, name: 'obra', title: 'Obra', owner: roomOwner, members: members.length, seenByUser: 9, createdAt: '2026-01-01T00:00:00.000Z',
  ...(closed ? { closed: { at: '2026-01-01T00:00:00.000Z' } } : {}),
})
const who = { seat: 'a1', id: 'a1', name: 'ana', role: 'member' }
const poll = {
  type: 'ok', question: 'Pode?', options: ['ok', 'não ok'], to: [{ id: 'user', name: 'usuário' }], closesAt: '2099-01-01T00:00:00.000Z',
}
const openPoll = { seq: 2, votes: {} }
const answers: Record<string, () => unknown> = {
  members: () => ({ channel: channel(), members, removed: [] }),
  history: () => ({
    channel: channel(), more: false, last: 2,
    lines: [
      { seq: 1, at: '2026-01-01T00:00:00.000Z', kind: 'message', from: who, body: 'Posso subir?' },
      { seq: 2, at: '2026-01-01T00:01:00.000Z', kind: 'poll', from: who, body: '', poll },
    ],
    polls: [pollOpen ? { seq: 2, open: openPoll } : { seq: 2, result: { poll: 2, by: 'timeout', tally: [], missing: [] } }],
  }),
}

const host = {
  request: (name: string, args: Record<string, unknown>, opts?: { call?: string }) => {
    const answer = answers[name]
    if (answer && !loading) return Promise.resolve(answer())
    return new Promise((resolve, reject) => { asked.push({ name, args, call: opts?.call, resolve: v => resolve(v ?? answer?.()), reject }) })
  },
  onEvent: (name: string, listener: (ev: unknown) => void) => { events.set(name, listener); return { dispose() {} } },
  marks: {
    of: () => ({ unread: 0, toMe: 0, seen: 9 }), asksOf: () => [], owedOf: () => [],
    viewed() {}, attended() {}, paneChanged() {}, onDidChange: () => ({ dispose() {} }),
  },
  channels: () => [channel()],
  agent: () => undefined, personEmblem: () => undefined, onDidChangeEmblems: () => ({ dispose() {} }), moderatorName: () => undefined,
  files: {
    inspect: async () => [], pick: () => new Promise<File[]>(resolve => { picks.push(resolve) }), 
    stageImage: () => new Promise<File | undefined>(resolve => { picks.push(files => resolve(files[0])) }),
    discard: (paths: string[]) => { discarded.push(...paths) }, pathOf: () => '', look: async () => [], view: async () => ({}),
  },
  follow() {}, linkMenu() {}, menu() {}, ask: async () => ({}), run: async () => undefined, peek() {}, copyLink() {}, emblemMenu() {},
  movePane() {}, closePane() {}, tabMenu() {}, writeClipboard() {}, keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
}

before(async () => { ({ createChannelViews } = await loadChannelViews()) })

beforeEach(() => {
  asked = []; loading = false; members = [ANA, BIA]; closed = false; pollOpen = true; discarded = []; picks = []; events = new Map()
  page.body.replaceChildren()
  views = createChannelViews(host) as Views
})

/** The views still there: an open poll's clock would hold the process. */
const alive = new Set<{ dispose(): void }>()
afterEach(() => { for (const v of alive) v.dispose(); alive.clear() })

/** Lets every promise already answered run. */
const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve) })

const embed = async (): Promise<Embedded> => {
  const view = views.mountEmbed(page.body, CHANNEL)
  alive.add(view)
  await tick()
  return view
}
const bare = (): View => {
  const view = new views.View()
  alive.add(view)
  page.body.append(view.element)
  view.attach({ kind: 'pane', id: `channel:${CHANNEL}`, title: () => 'obra', setTitle() {}, showMenu() {} }, CHANNEL)
  return view
}
const open = async (): Promise<View> => { const view = bare(); await tick(); return view }
const gone = (view: View): void => { alive.delete(view); view.dispose(); view.element.remove() }

const pending = (view: View): readonly PendingItem[] => {
  const p = readPending('content', view)
  if (p === 'unknown') throw new Error('the view did not answer')
  return p
}
const labels = (view: View): string[] => pending(view).map(i => i.label)
const idOf = (view: View, label: string): string | undefined => pending(view).find(i => i.label === label)?.id
/** What the core carries of a view (it asks for nothing when nothing is movable). */
const capture = (view: View): unknown => captureWork(workOf('content', view), pending(view))?.value
const restore = (view: View, draft: unknown): boolean => restoreWork(workOf('content', view), draft)

const at = (view: { element: FakeElement }, selector: string): FakeElement => {
  const e = view.element.querySelector(selector)
  if (!e) throw new Error(`nothing at ${selector}`)
  return e
}
const typeAt = (view: { element: FakeElement }, selector: string, text: string): void => {
  const e = at(view, selector)
  e.value = text
  e.fire('input')
}
const type = (view: { element: FakeElement }, text: string): void => typeAt(view, '.ch-field', text)
const textOf = (view: { element: FakeElement }): string => at(view, '.ch-field').value
const picked = (view: View): string => at(view, '.ch-dsel').value
/** What "Falar com" in a member's menu does. */
const address = (view: View, name: string): void => { (view as unknown as { composer: { address(n: string): void } }).composer.address(name) }
const file = (name: string, staged = false): File => ({ path: `C:\\${SECRET}\\${name}`, name, size: 5, isDirectory: false, missing: false, ...(staged ? { staged: true as const } : {}) })
const attach = async (view: View, ...files: File[]): Promise<void> => {
  at(view, '.ch-clip').click()
  picks.shift()!(files)
  await tick()
}
const chips = (view: View): string[] => view.element.querySelectorAll('.ch-fchip').map(c => c.dataset.name!)
const send = (view: View): Asked => {
  at(view, '.ch-send').click()
  return asked.findLast(a => a.name === 'say')!
}
const option = (view: View, n: number): FakeElement => at(view, `.ch-poll .ch-opt[data-n="${n}"]`)
const formOpen = (view: View): boolean => !at(view, '.ch-pf').hidden
const chipOf = (view: View, id: string): FakeElement => at(view, `.ch-pf-chip[data-who="${id}"]`)
const reason = async (view: View, text: string): Promise<void> => {
  option(view, 2).click() // "não ok" votes and asks why
  asked.pop()!.resolve({ poll: { seq: 2, votes: { user: { option: 2, name: 'usuário' } } } })
  await tick()
  typeAt(view, '.ch-pr-in', text)
}

const TEXT = 'mensagem não enviada'
const FILES = 'anexos não enviados'
const POLL = 'enquete não aberta'
const WHY = 'motivo do voto não enviado'

describe('channel work: the rules', () => {
  test('the text left after a send', () => {
    assert.equal(textLeft('oi', 'oi', 0), '')
    assert.equal(textLeft('oi', 'oi\ntudo bem?', 0), '\ntudo bem?')
    assert.equal(textLeft('', 'novo', 1), 'novo', 'a speech of files only')
    assert.equal(textLeft('oi', '', 0), '')
    assert.equal(textLeft('oi gente', 'olá gente', 0), 'olá gente', 'changed in the middle: whole')
    assert.equal(textLeft('veja [imagem 1]', 'veja [imagem 1] e [anexo 3], [imagem 4]', 2), ' e [anexo 1], [imagem 2]')
  })

  test('what changes a poll', () => {
    const base = emptyDraft(['a1', 'b1'])
    for (const same of [{ question: ' ' }, { options: ['', '', ' '] }, { called: ['b1', 'a1'] }, {}]) assert.equal(pollChanged({ ...base, ...same }, base), false)
    const changes: Array<Partial<PollDraft>> = [
      { question: 'x' }, { kind: 'choice' }, { options: ['x', ''] }, { called: ['a1'] }, { includeYou: true }, { deadline: '30' }, { other: '2h' },
    ]
    for (const c of changes) assert.equal(pollChanged({ ...base, ...c }, base), true, JSON.stringify(c))
  })

  test('a field: a new revision whenever the value read is another, also after being empty', () => {
    const log = new WorkLog()
    const read = (value: string): string | undefined => log.field('text', value, value === '' ? undefined : 'x')[0]?.id
    assert.deepEqual(['a', 'a', 'b', 'a', '', 'a'].map(read), ['text:1', 'text:1', 'text:2', 'text:3', undefined, 'text:5'])
  })

  test("a broadcast's target goes along with the draft: alone, the draft is not empty", () => {
    const box: ComposerDraft = { text: '', picked: '', reply: undefined, quote: undefined, files: [], poll: undefined, edit: undefined }
    assert.equal(new ChannelDraft('c1', box, []).empty, true)
    const target = { packs: { states: ['live' as const], desks: [], rounds: [], minus: ['a'], plus: [] }, kind: 'quick' as const, mode: 'open' as const }
    const d = new ChannelDraft('c1', box, [], target)
    assert.equal(d.empty, false)
    assert.deepEqual(d.target, target)
  })
})

describe('channel work: the instance goes and another one takes its place', () => {
  test('what was typed comes back in the new instance', async () => {
    const before = await open()
    type(before, SECRET)
    const draft = capture(before)
    gone(before)
    const after = await open()
    assert.equal(textOf(after), '', 'nothing is kept by channel')
    assert.equal(restore(after, draft), true)
    assert.equal(textOf(after), SECRET)
    assert.deepEqual(labels(after), [TEXT])
  })

  test('every part comes back, staged files included, and nothing was deleted', async () => {
    const before = await open()
    before.replyTo(1)
    type(before, SECRET)
    address(before, 'bia')
    await attach(before, file('a.png', true), file('b.txt'))
    before.openPollForm()
    typeAt(before, '.ch-pf-q', 'Fecha hoje?')
    at(before, '.ch-pf-kind[data-kind="choice"]').click()
    const options = before.element.querySelectorAll('.ch-pf-opt')
    options[0]!.value = 'sim'
    options[0]!.fire('input')
    chipOf(before, 'a1').click()
    at(before, '.ch-pf-dl[data-dl="other"]').click()
    typeAt(before, '.ch-pf-other', '90m')
    await reason(before, 'falta teste')
    assert.deepEqual(labels(before), [TEXT, FILES, POLL, WHY])

    const draft = capture(before)
    gone(before)
    const after = await open()
    assert.equal(restore(after, draft), true)
    assert.deepEqual(labels(after), [TEXT, FILES, POLL, WHY])
    assert.equal(textOf(after), SECRET)
    assert.equal(picked(after), 'bia')
    assert.equal(at(after, '.ch-reply').hidden, false)
    assert.deepEqual(chips(after), ['a.png', 'b.txt'])
    assert.equal(formOpen(after), true)
    assert.equal(at(after, '.ch-pf-q').value, 'Fecha hoje?')
    assert.equal(after.element.querySelectorAll('.ch-pf-opt')[0]!.value, 'sim')
    assert.deepEqual([chipOf(after, 'a1'), chipOf(after, 'b1')].map(c => c.getAttribute('aria-pressed')), ['false', 'true'])
    assert.equal(at(after, '.ch-pf-other').value, '90m')
    assert.equal(at(after, '.ch-pr-in').value, 'falta teste')
    assert.deepEqual(discarded, [], 'neither capture nor dispose deletes a staged file')

    const said = send(after)
    assert.deepEqual([said.args.text, said.args.to, said.args.reply], [SECRET, ['bia'], 1])
    assert.equal((said.args.files as File[]).length, 2)
    said.resolve({})
    await tick()
    assert.deepEqual(discarded, [file('a.png').path], 'the staged one goes once it was sent')
  })

  test("two instances of one channel, and the embedded one: the text is the channel's, the rest each view's own", async () => {
    const tab = await open()
    const copy = await open()
    const embedded = await embed()
    type(tab, 'um')
    assert.deepEqual([textOf(copy), textOf(embedded)], ['um', 'um'], "the text is the channel's one draft")
    await attach(copy, file('a.png'))
    assert.deepEqual([labels(tab), labels(copy), readPending('content', embedded.work)], [[], ['anexo não enviado'], []],
      'the shared text survives in the other views: only what is a view\'s own counts')
    const draft = capture(copy)
    gone(copy)
    const again = await open()
    assert.equal(restore(again, draft), true, 'the text it only received from the channel is replaced')
    assert.deepEqual([textOf(again), chips(again), chips(tab), labels(again)], ['um', ['a.png'], [], ['anexo não enviado']])
  })

  test('closing a view with the shared text while another view of the channel is open asks nothing', async () => {
    const tab = await open()
    const embedded = await embed()
    type(tab, SECRET)
    const sum = sumWork(() => [{ key: 'channel', work: workOf('content', tab)! }])
    assert.deepEqual([sum.pending(), readPending('content', embedded.work)], [[], []])
    embedded.dispose()
    assert.deepEqual(labels(tab), [TEXT], 'alone, with a storage that does not keep it, the text is the view\'s to lose')
  })
})

describe('channel work: what the page itself keeps', () => {
  test('a text and a file added during a send survive its end', async () => {
    const view = await open()
    type(view, 'oi')
    const said = send(view)
    type(view, 'oi e mais')
    await attach(view, file('b.txt'))
    said.resolve({})
    await tick()
    assert.deepEqual([textOf(view), chips(view)], [' e mais', ['b.txt']])
  })

  test('the reason of a vote that failed is back in its field', async () => {
    const view = await open()
    await reason(view, 'falta teste')
    at(view, '.ch-reason .ch-btn').click()
    asked.pop()!.reject(new Error('x'))
    await tick()
    assert.equal(view.element.querySelector('.ch-pr-in')?.value, 'falta teste')
  })

  test('"Votar com motivo" again, with a reason typed, keeps it', async () => {
    const view = await open()
    await reason(view, 'falta teste')
    ;(view as unknown as { openReason(seq: number): void }).openReason(2)
    assert.equal(at(view, '.ch-pr-in').value, 'falta teste')
  })

  // A removed element loses the focus in a browser; here the page keeps pointing at it, so "has the keyboard" is asked of the
  // element on screen, not only of the active one.
  test('a repaint of the conversation while the reason is typed leaves the keyboard, the text and the caret in its field', async () => {
    const line = { seq: 3, at: '2026-01-01T00:02:00.000Z', kind: 'message', from: who, body: 'mais uma' }
    const repaints: Array<[string, () => void]> = [
      ['the thin notice of the remote (the vote itself sends one)', () => events.get('stale')!({ channelId: CHANNEL })],
      ['a new line, in the app', () => events.get('line')!({ channelId: CHANNEL, room: 'obra', line })],
    ]
    for (const [what, repaint] of repaints) {
      const view = await open()
      await reason(view, 'falta a revisão')
      const field = at(view, '.ch-pr-in')
      field.focus()
      field.setSelectionRange(5, 5)
      repaint()
      await tick()
      const now = at(view, '.ch-pr-in')
      assert.notEqual(now, field, `${what}: the conversation was drawn again`)
      assert.equal(page.activeElement === now, true, `${what}: the field on screen has the keyboard`)
      assert.deepEqual([now.value, now.selectionStart, now.selectionEnd], ['falta a revisão', 5, 5], what)
      // Enter goes to who has the keyboard: the reason goes with the vote.
      page.activeElement!.fire('keydown', { key: 'Enter' })
      assert.deepEqual(asked.pop()?.args, { channel: CHANNEL, poll: 2, vote: 2, reason: 'falta a revisão' }, what)
      gone(view)
    }
  })

  test('a repaint of the conversation leaves the keyboard on the option, or on the card, it was on', async () => {
    const view = await open()
    for (const selector of ['.ch-opt[data-n="1"]', '.ch-prow']) {
      at(view, selector).focus()
      events.get('stale')!({ channelId: CHANNEL })
      await tick()
      assert.equal(page.activeElement === at(view, selector), true, selector)
    }
  })

  test('the poll form and the quote survive a moment with nobody in the channel', async () => {
    const view = await open()
    view.replyTo(1)
    view.openPollForm()
    typeAt(view, '.ch-pf-q', 'Vai?')
    for (const now of [[], [ANA, BIA]]) {
      members = now
      events.get('channel')!({ channel: { id: CHANNEL } })
      await tick()
    }
    assert.deepEqual([formOpen(view), at(view, '.ch-pf-q').value, at(view, '.ch-reply').hidden], [true, 'Vai?', false])
  })
})

describe('channel work: a box an agent opened', () => {
  /** Whether a promise ended, asked after everything already answered ran. */
  const over = async (p: Promise<void>): Promise<boolean> => { let ended = false; void p.then(() => { ended = true }); await tick(); return ended }

  test('its poll carries the call, and the command settles when the form closes; the next one is the person\'s', async () => {
    const view = await open()
    const command = view.openPollForm('c')
    typeAt(view, '.ch-pf-q', 'Vai?')
    assert.equal(await over(command), false)
    at(view, '.ch-pf-go').click()
    const poll = asked.find(a => a.name === 'poll')!
    assert.equal(poll.call, 'c')
    assert.equal(await over(command), false, 'the act is under way')
    poll.resolve({})
    await tick()
    assert.equal(await over(command), true)

    void view.openPollForm()
    typeAt(view, '.ch-pf-q', 'E agora?')
    assert.equal(await over(view.openPollForm('d')), true, 'a form the person has open is her own')
    at(view, '.ch-pf-go').click()
    assert.equal(asked.findLast(a => a.name === 'poll')!.call, undefined)
  })

  test('the view that goes settles it', async () => {
    const view = await open()
    const command = view.openPollForm('c')
    gone(view)
    assert.equal(await over(command), true)
  })

  test('a reaction carries it too, and is never taken for the person\'s', async () => {
    const view = await open()
    const command = view.reactFocused('👍', true, 'c')
    const [react] = asked.filter(a => a.name === 'react')
    assert.deepEqual([react!.call, react!.args], ['c', { channel: CHANNEL, seq: 1, reaction: '👍' }])
    assert.equal(await over(command), false)
    react!.resolve({ changed: true })
    assert.equal(await over(command), true)
    void view.reactFocused('👍', true)
    assert.equal(asked.findLast(a => a.name === 'react')!.call, undefined)
  })
})

describe('channel work: what counts', () => {
  test('a recipient, a quote or an untouched form alone is nothing to lose, but goes along with a text', async () => {
    const view = await open()
    assert.deepEqual(pending(view), [])
    address(view, 'ana')
    view.replyTo(1)
    view.openPollForm()
    at(view, '.ch-pf-add').click() // an empty option says nothing
    type(view, '  \n')
    assert.deepEqual(pending(view), [])
    assert.equal(capture(view), undefined)
    // `capture` itself has them, for the one who asks.
    const draft = (workOf('content', view)!.capture!)()
    const other = await open()
    assert.equal(restore(other, draft), true)
    assert.equal(picked(other), 'ana')
    assert.equal(at(other, '.ch-reply').hidden, false)
  })

  test('each field by itself; what goes back to its original is not pending', async () => {
    const view = await open()
    type(view, 'oi')
    assert.deepEqual(labels(view), [TEXT])
    type(view, '')
    await attach(view, file('a.txt'))
    assert.deepEqual(labels(view), ['anexo não enviado'])
    at(view, '.ch-fchip-rm').click()
    assert.deepEqual(pending(view), [])
    view.openPollForm()
    chipOf(view, 'a1').click()
    assert.deepEqual(labels(view), [POLL], 'who votes is a choice of the person')
    chipOf(view, 'a1').click()
    assert.deepEqual(pending(view), [])
    typeAt(view, '.ch-pf-q', 'Vai?')
    assert.deepEqual(labels(view), [POLL])
    at(view, '.ch-pf-cancel').click()
    assert.deepEqual(pending(view), [])
    await reason(view, 'não dá')
    assert.deepEqual(labels(view), [WHY])
    at(view, '.ch-pr-in').fire('keydown', { key: 'Escape' })
    assert.deepEqual(pending(view), [])
  })

  test('the question typed after /enquete counts', async () => {
    const view = await open()
    type(view, '/enquete Vai hoje?')
    at(view, '.ch-send').click()
    assert.deepEqual(labels(view), [POLL])
  })

  test('a refused file is not part of the draft', async () => {
    const view = await open()
    await attach(view, file('.env'))
    assert.deepEqual(chips(view), ['.env'])
    assert.deepEqual(pending(view), [])
  })

  test('the id stays while nothing changes, is new on each change, and never says what was typed', async () => {
    const view = await open()
    const seen = new Set<string>()
    const fresh = (label: string): void => {
      const id = idOf(view, label)
      assert.ok(id !== undefined && !seen.has(id), `${label}: a new id`)
      assert.equal(idOf(view, label), id, `${label}: the same while nothing changes`)
      seen.add(id)
    }
    type(view, SECRET); fresh(TEXT)
    type(view, `${SECRET}!`); fresh(TEXT)
    type(view, SECRET); fresh(TEXT)
    address(view, 'ana'); fresh(TEXT)
    view.replyTo(1); fresh(TEXT)
    await attach(view, file(`${SECRET}.txt`)); fresh('anexo não enviado')
    await attach(view, file('b.txt')); fresh(FILES)
    await attach(view, file('c.txt')); fresh(FILES)
    view.openPollForm()
    typeAt(view, '.ch-pf-q', SECRET); fresh(POLL)
    typeAt(view, '.ch-pf-q', `${SECRET}?`); fresh(POLL)
    await reason(view, SECRET); fresh(WHY)
    typeAt(view, '.ch-pr-in', `${SECRET}.`); fresh(WHY)
    assert.ok(!JSON.stringify([...seen, pending(view)]).includes('segredo'))
    assert.ok(pending(view).every(i => i.movable))
  })

  test('a channel closed meanwhile, or that does not load: the text is still pending', async () => {
    const view = await open()
    type(view, 'oi')
    closed = true
    const draft = capture(view)
    gone(view)
    const after = await open()
    assert.ok(after.element.querySelector('.ch-field') === null, 'it is not there')
    assert.equal(restore(after, draft), true)
    assert.deepEqual(labels(after), [TEXT])
    gone(after) // alone again: a second live view would keep the channel's text
    loading = true
    const failing = bare()
    assert.equal(restore(failing, draft), true)
    asked[0]!.reject(Object.assign(new Error('x'), { code: 'unknown-channel' }))
    await tick()
    assert.deepEqual(labels(failing), [TEXT])
    assert.notEqual(capture(failing), undefined)
  })
})

describe('channel work: in progress', () => {
  const SENDING = 'envio em andamento'

  test('sending: one item that cannot be given back, and what is being sent is not a draft', async () => {
    const view = await open()
    type(view, 'oi')
    address(view, 'ana')
    view.replyTo(1)
    await attach(view, file('a.png', true))
    const said = send(view)
    const now = pending(view)
    assert.deepEqual(now.map(i => [i.label, i.movable]), [[SENDING, false]])
    assert.equal((workOf('content', view)!.capture!)(), undefined)
    assert.equal(at(view, '.ch-fchip-rm').disabled, true, 'a file on its way is not deleted under the send')
    said.resolve({})
    await tick()
    assert.deepEqual(pending(view), [])
    assert.deepEqual([textOf(view), chips(view).length], ['', 0])
    type(view, 'de novo')
    send(view)
    assert.notEqual(pending(view)[0]!.id, now[0]!.id, 'another send is another operation')
  })

  test('it fails: everything stays, pending as before', async () => {
    const view = await open()
    type(view, 'oi')
    await attach(view, file('a.png', true))
    send(view).reject(new Error('caiu'))
    await tick()
    assert.deepEqual(labels(view), [TEXT, 'anexo não enviado'])
    assert.ok(pending(view).every(i => i.movable))
    assert.deepEqual([textOf(view), chips(view)], ['oi', ['a.png']])
    assert.deepEqual(discarded, [])
    assert.equal(at(view, '.ch-fchip-rm').disabled, false)
  })

  test('what is written during a send is a draft of its own and stays when it ends', async () => {
    const view = await open()
    type(view, 'oi')
    await attach(view, file('a.png', true))
    const said = send(view)
    await attach(view, file('b.png', true))
    type(view, 'oi e mais [imagem 2]')
    assert.deepEqual(labels(view), [SENDING, TEXT, 'anexo não enviado'])
    const draft = capture(view)
    const other = await open()
    assert.equal(restore(other, draft), true)
    assert.deepEqual([textOf(other), chips(other)], [' e mais [imagem 1]', ['b.png']], 'numbered without the one sent')
    said.resolve({})
    await tick()
    assert.deepEqual([textOf(view), chips(view)], [' e mais [imagem 1]', ['b.png']])
    assert.deepEqual(discarded, [file('a.png').path])
  })

  test('it ends after the instance is gone: the new one is not touched', async () => {
    for (const end of ['resolve', 'reject'] as const) {
      const before = await open()
      type(before, 'oi')
      const said = send(before)
      type(before, 'oi mais')
      const draft = capture(before)
      gone(before)
      const after = await open()
      assert.equal(restore(after, draft), true)
      const ids = pending(after)
      page.activeElement = null
      if (end === 'resolve') said.resolve({})
      else said.reject(new Error('caiu'))
      await tick()
      assert.equal(textOf(after), ' mais')
      assert.deepEqual(pending(after), ids)
      assert.ok(page.activeElement === null, 'nor is the keyboard')
      gone(after)
    }
  })

  test('opening a poll: in progress, kept when refused, and gone with the form when it opens', async () => {
    const view = await open()
    view.openPollForm()
    typeAt(view, '.ch-pf-q', 'Vai?')
    const opening = (): Asked => { at(view, '.ch-pf-go').click(); return asked.findLast(a => a.name === 'poll')! }
    let request = opening()
    assert.deepEqual(pending(view).map(i => [i.label, i.movable]), [['abertura de enquete em andamento', false]])
    assert.equal((workOf('content', view)!.capture!)(), undefined)
    at(view, '.ch-pf').fire('keydown', { key: 'Escape' })
    at(view, '.ch-pf-cancel').click()
    assert.equal(formOpen(view), true, 'it waits for the answer')
    request.reject(Object.assign(new Error('x'), { code: 'limit' }))
    await tick()
    assert.deepEqual(labels(view), [POLL])
    assert.equal(at(view, '.ch-pf-q').value, 'Vai?')
    request = opening()
    request.resolve({})
    await tick()
    assert.deepEqual([pending(view).length, formOpen(view)], [0, false])
  })

  test('a poll changed while it opens stays as a draft', async () => {
    const view = await open()
    view.openPollForm()
    typeAt(view, '.ch-pf-q', 'Vai?')
    at(view, '.ch-pf-go').click()
    typeAt(view, '.ch-pf-q', 'Vai amanhã?')
    assert.deepEqual(labels(view), ['abertura de enquete em andamento', POLL])
    asked.findLast(a => a.name === 'poll')!.resolve({})
    await tick()
    assert.deepEqual([labels(view), formOpen(view), at(view, '.ch-pf-q').value], [[POLL], true, 'Vai amanhã?'])
  })

  test('a vote: in progress with its reason, which comes back when it fails', async () => {
    const view = await open()
    await reason(view, 'falta teste')
    at(view, '.ch-reason .ch-btn').click()
    assert.deepEqual(pending(view).map(i => [i.label, i.movable]), [['voto em andamento', false]])
    assert.equal((workOf('content', view)!.capture!)(), undefined)
    asked.pop()!.reject(Object.assign(new Error('x'), { code: 'slow-down' }))
    await tick()
    assert.deepEqual(labels(view), [WHY])
    assert.equal(at(view, '.ch-pr-in').value, 'falta teste')

    // Another reason typed while the vote is on its way: neither is lost.
    at(view, '.ch-reason .ch-btn').click()
    const vote = asked.pop()!
    option(view, 2).click()
    asked.pop()!.resolve({ poll: openPoll })
    await tick()
    typeAt(view, '.ch-pr-in', 'e doc')
    vote.reject(new Error('x'))
    await tick()
    assert.equal(at(view, '.ch-pr-in').value, 'falta teste e doc')
  })

  // ---- what comes back, with no moment in between (support/gap-rig.ts)
  const last = (name: string): Asked => asked.findLast(a => a.name === name)!
  const RETURNS: Array<{ name: string; request: string; label: string; start(): Promise<View>; write?(v: View): void }> = [
    { name: 'speech', request: 'say', label: TEXT, start: async () => { const v = await open(); type(v, 'oi'); send(v); return v }, write: v => { type(v, 'oi e mais') } },
    { name: 'files', request: 'say', label: 'anexo não enviado', start: async () => { const v = await open(); await attach(v, file('a.png', true)); send(v); return v }, write: v => { type(v, 'mais') } },
    {
      name: 'poll', request: 'poll', label: POLL,
      start: async () => { const v = await open(); v.openPollForm(); typeAt(v, '.ch-pf-q', 'Vai?'); at(v, '.ch-pf-go').click(); return v },
      write: v => { typeAt(v, '.ch-pf-q', 'Vai amanhã?') },
    },
    { name: 'vote', request: 'vote', label: WHY, start: async () => { const v = await open(); await reason(v, 'falta teste'); at(v, '.ch-reason .ch-btn').click(); return v } },
  ]
  for (const r of RETURNS) {
    for (const [how, error] of [['refused', Object.assign(new Error('x'), { code: 'limit' })], ['error', new Error('')]] as const) {
      test(`gap: ${r.name}, ${how}`, async () => {
        const view = await r.start()
        await noGap(view, () => { last(r.request).reject(error) })
        assert.deepEqual(labels(view), [r.label], 'once')
      })
    }
    if (r.write) {
      test(`gap: ${r.name}, what is written while it is sent, and it works`, async () => {
        const view = await r.start()
        r.write!(view)
        await noGap(view, () => { last(r.request).resolve({}) })
      })
    }
    test(`gap: ${r.name}, the real PaneLeave never closes over what came back`, async () => {
      await neverLost(async () => {
        const pane = await r.start()
        const sent = last(r.request)
        return { pane, answer: () => { sent.reject(new Error('x')) } }
      }, gone)
    })
  }

  test('gap: another reason written while a vote is sent, and it works', async () => {
    const view = await RETURNS.find(r => r.name === 'vote')!.start()
    const vote = asked.pop()!
    option(view, 2).click()
    asked.pop()!.resolve({ poll: openPoll })
    await tick()
    typeAt(view, '.ch-pr-in', 'e doc')
    await noGap(view, () => { vote.resolve({ poll: openPoll }) })
  })

  test('gap: files that were picked, and a print that was pasted', async () => {
    const view = await open()
    at(view, '.ch-clip').click()
    await noGap(view, () => { picks.shift()!([file('a.png')]) })
    const other = await open()
    at(other, '.ch-field').fire('paste', { clipboardData: { files: [{ type: 'image/png' }], getData: () => '' } })
    await noGap(other, () => { picks.shift()!([file('b.png', true)]) })
  })

  test('a vote that fails after the instance is gone touches nothing', async () => {
    const before = await open()
    await reason(before, 'falta teste')
    at(before, '.ch-reason .ch-btn').click()
    const vote = asked.pop()!
    gone(before)
    const after = await open()
    vote.reject(new Error('x'))
    await tick()
    assert.deepEqual(pending(after), [])
    assert.ok(after.element.querySelector('.ch-pr-in') === null, 'it is not there')
  })

  test('a file being prepared, also when the picker is cancelled', async () => {
    const view = await open()
    at(view, '.ch-clip').click()
    assert.deepEqual(pending(view).map(i => [i.label, i.movable]), [['anexo sendo preparado', false]])
    picks.shift()!([])
    await tick()
    assert.deepEqual(pending(view), [])

    // A pasted print: in progress until it is a file of the speech, cited in the text.
    at(view, '.ch-field').fire('paste', { clipboardData: { files: [{ type: 'image/png' }], getData: () => '' } })
    assert.deepEqual(labels(view), ['anexo sendo preparado'])
    picks.shift()!([file('a.png', true)])
    await tick()
    assert.deepEqual(labels(view), [TEXT, 'anexo não enviado'])

    at(view, '.ch-clip').click()
    gone(view)
    picks.shift()!([file('b.png', true)])
    await tick()
    assert.deepEqual(pending(await open()), [])
  })
})

describe('channel work: giving back', () => {
  /** A draft with every part. */
  const whole = async (): Promise<unknown> => {
    const view = await open()
    view.replyTo(1)
    type(view, SECRET)
    address(view, 'bia')
    await attach(view, file('a.png', true))
    view.openPollForm()
    typeAt(view, '.ch-pf-q', 'Vai?')
    chipOf(view, 'a1').click()
    await reason(view, 'falta teste')
    const draft = capture(view)
    gone(view)
    return draft
  }

  test('before the channel loads: pending and captured since then, and the first painting keeps it all', async () => {
    const draft = await whole()
    loading = true
    const second = bare()
    assert.equal(restore(second, draft), true)
    const ids = pending(second)
    assert.deepEqual(ids.map(i => i.label), [TEXT, 'anexo não enviado', POLL, WHY])
    const again = capture(second)
    gone(second)

    asked = []
    const third = bare()
    assert.equal(restore(third, again), true)
    for (const a of asked) a.resolve(undefined)
    loading = false
    await tick()
    assert.deepEqual(labels(third), ids.map(i => i.label))
    assert.deepEqual([textOf(third), picked(third), chips(third)], [SECRET, 'bia', ['a.png']])
    assert.equal(at(third, '.ch-reply').dataset.seq, '1')
    assert.equal(at(third, '.ch-pf-q').value, 'Vai?')
    assert.deepEqual([chipOf(third, 'a1'), chipOf(third, 'b1')].map(c => c.getAttribute('aria-pressed')), ['false', 'true'])
    assert.equal(at(third, '.ch-pr-in').value, 'falta teste')
    assert.deepEqual(capture(third), draft, 'nothing changed on the way')
  })

  test('what is typed afterwards stays through later paintings', async () => {
    const view = await open()
    assert.equal(restore(view, await whole()), true)
    type(view, 'outro')
    typeAt(view, '.ch-pf-q', 'E amanhã?')
    typeAt(view, '.ch-pr-in', 'outro motivo')
    const draft = capture(view)
    events.get('channel')!({ channel: { id: CHANNEL } })
    await tick()
    assert.deepEqual([textOf(view), at(view, '.ch-pf-q').value, at(view, '.ch-pr-in').value], ['outro', 'E amanhã?', 'outro motivo'])
    assert.deepEqual(capture(view), draft)
  })

  test('over something already written: refused whole, and taken once, later', async () => {
    const draft = await whole()
    const view = await open()
    type(view, 'meu')
    assert.equal(restore(view, draft), false)
    assert.deepEqual([textOf(view), chips(view), formOpen(view), labels(view)], ['meu', [], false, [TEXT]])
    type(view, '')
    assert.equal(restore(view, draft), true)
    assert.deepEqual([textOf(view), chips(view)], [SECRET, ['a.png']])
    type(view, 'mudei')
    assert.equal(restore(view, draft), true, 'already given back here')
    assert.deepEqual([textOf(view), chips(view)], ['mudei', ['a.png']])
  })

  test('refused while something is in progress, by a view that is gone, and for what is not a draft of this channel', async () => {
    const draft = await whole()
    const view = await open()
    at(view, '.ch-clip').click()
    assert.equal(restore(view, draft), false)
    picks.shift()!([])
    await tick()
    for (const other of [undefined, null, 'x', {}, { text: 'x' }]) assert.equal(restore(view, other), false)
    assert.equal(restore(new views.View(), draft), false, 'it does not know its channel yet')
    gone(view)
    assert.equal(restore(view, draft), false)
  })

  test('a recipient, voters, a quoted message and a poll that are no longer there: the texts stay', async () => {
    const draft = await whole()
    members = [{ ...ANA, id: 'z1', name: 'zeca' }]
    pollOpen = false
    const lines = answers.history!
    answers.history = () => { const h = lines() as { lines: unknown[] }; return { ...h, lines: h.lines.slice(1) } }
    try {
      const view = await open()
      assert.equal(restore(view, draft), true)
      assert.deepEqual([textOf(view), picked(view), at(view, '.ch-pf-q').value], [SECRET, '', 'Vai?'])
      assert.deepEqual(labels(view), [TEXT, 'anexo não enviado', POLL, WHY])
      assert.equal(send(view).args.to, undefined)
      const left = at(view, '.ch-reason .ch-pr-in')
      assert.deepEqual([left.value, (left as unknown as { readOnly: boolean }).readOnly], ['falta teste', true], 'the closed poll shows what was not sent')
      at(view, '.ch-reason .ch-btn').click()
      assert.ok(!labels(view).includes(WHY))
    } finally { answers.history = lines }
  })

  test('with nobody in the channel the box is off and keeps everything until someone comes', async () => {
    const draft = await whole()
    members = []
    const view = await open()
    assert.equal(restore(view, draft), true)
    assert.deepEqual([at(view, '.ch-field').disabled, formOpen(view)], [true, false])
    assert.deepEqual(labels(view), [TEXT, 'anexo não enviado', POLL, WHY])
    assert.deepEqual(capture(view), draft)
    members = [ANA, BIA]
    events.get('channel')!({ channel: { id: CHANNEL } })
    await tick()
    assert.deepEqual([textOf(view), picked(view), formOpen(view), at(view, '.ch-reply').hidden], [SECRET, 'bia', true, false])
    assert.deepEqual(capture(view), draft)
  })
})

describe('a citation of an issue in the box', () => {
  const card = (item: string, to = 'a1'): OutsideQuote => ({
    label: `#4 · ${item}`, link: `tether://issue/i_abc1234?item=${item}`, text: `texto de ${item}`,
    card: { title: 'Levantar a planta', part: 'plano', state: 'fazendo', tone: 'good', to },
  })
  type Where = { element: FakeElement }
  const who = (v: Where): string => at(v, '.ch-dsel').value
  // The bar of a citation is the one that is not the edit's: each has its own x.
  const barOf = (v: Where): FakeElement => v.element.querySelectorAll('.ch-reply').find(b => !b.classList.contains('ch-editbar'))!
  const dropButton = (v: Where): FakeElement => barOf(v).querySelector('.ch-reply-x')!
  const drop = (v: Where): void => { dropButton(v).click() }
  const cite = (v: View, q: OutsideQuote): boolean => (v as unknown as { quoteIn(q: OutsideQuote): boolean }).quoteIn(q)
  beforeEach(() => { page.activeElement = null })

  test('it is the card, the box asks and has the keyboard, and "para" goes to who runs the issue', async () => {
    const v = await embed()
    assert.equal(v.quote(card('p1')), true)
    assert.equal(at(v, '.ch-cite-ti').textContent, 'Levantar a planta')
    assert.equal(at(v, '.ch-cite-pt').textContent, 'plano')
    assert.equal(at(v, '.ch-cite-q').textContent, 'texto de p1')
    assert.equal(at(v, '.ch-cite-st').textContent, 'fazendo')
    assert.equal((dropButton(v) as unknown as HTMLElement).title, 'Tirar a citação')
    assert.equal((at(v, '.ch-field') as unknown as HTMLTextAreaElement).placeholder, 'O que você quer dizer sobre isso?')
    assert.ok(page.activeElement === at(v, '.ch-field'), 'the keyboard is there')
    assert.equal(who(v), 'ana')
    const box = at(v, '.ch-say-in'), bar = barOf(v)
    assert.deepEqual([bar.parentNode === box, box.classList.contains('cited')], [true, true], 'the card is in the same box as the words')
    drop(v)
    assert.deepEqual([bar.parentNode === box, box.classList.contains('cited'), bar.hidden], [false, false, true])
  })

  test('dropped, the recipient is what the person had; one she picks during the citation stays', async () => {
    const v = await open()
    address(v, 'bia')
    cite(v, card('p1'))
    assert.equal(who(v), 'ana')
    cite(v, card('p2'))
    assert.equal(who(v), 'ana', 'another item of the same issue')
    drop(v)
    assert.deepEqual([who(v), barOf(v).hidden, (at(v, '.ch-field') as unknown as HTMLTextAreaElement).placeholder], ['bia', true, 'Escreva para o canal…'])
    const w = await open()
    cite(w, card('p1'))
    address(w, 'bia')
    drop(w)
    assert.equal(who(w), 'bia', 'her later choice is hers')
  })

  test('an owner who is not in the channel: "para" goes to the channel\'s owner, else to everyone; no owner leaves it alone', async () => {
    const v = await open()
    address(v, 'bia')
    cite(v, card('p1', 'fora'))
    assert.equal(who(v), '', 'the channel is the person\'s: everyone')
    drop(v)
    assert.equal(who(v), 'bia', 'and it gives the place back')
    roomOwner = { kind: 'agent', id: BIA.id, name: 'bia' }
    try {
      const w = await open()
      cite(w, card('p1', 'fora'))
      assert.equal(who(w), 'bia')
    } finally { roomOwner = { kind: 'user' } }
    const none = card('p2')
    delete none.card!.to
    cite(v, none)
    assert.equal(who(v), 'bia')
  })

  test('asked before the members and the messages arrived, it waits for them', async () => {
    loading = true
    const view = views.mountEmbed(page.body, CHANNEL)
    alive.add(view)
    assert.equal(view.quote(card('p1')), true)
    loading = false
    for (const a of asked.splice(0)) a.resolve(undefined)
    await tick(); await tick()
    assert.equal(at(view, '.ch-cite-q').textContent, 'texto de p1')
    assert.equal(who(view), 'ana')
    assert.ok(page.activeElement === at(view, '.ch-field'), 'the keyboard is there')
  })

  test('a citation alone goes; once sent, the recipient is the person\'s again', async () => {
    const v = await embed()
    v.quote(card('p1'))
    assert.equal((at(v, '.ch-send') as unknown as { disabled: boolean }).disabled, false)
    at(v, '.ch-send').click()
    const said = asked.findLast(a => a.name === 'say')!
    assert.deepEqual([said.args.text, said.args.to], ['tether://issue/i_abc1234?item=p1', ['ana']])
    said.resolve({})
    await tick()
    assert.deepEqual([who(v), barOf(v).hidden], ['', true])
  })

  test('a closed channel takes no citation', async () => {
    closed = true
    const v = await embed()
    assert.equal(v.quote(card('p1')), false)
  })
})
