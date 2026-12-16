// The dialog "Nova issue" (renderer/new-issue.ts) and its rules, over the fake DOM and the real writing of the vision: what goes in the
// request for each choice, what is said and kept when it does not go, what the keyboard does, and that nothing stays after it closes.
// The look, the real focus ring and the native modal are proven only in the app.
import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { doc, FNode } from './issues-pane-rig.ts'
import { setupActs } from './issues-acts-rig.ts'
import { Scene } from './issues-screen-fixture.ts'
import type { ArgsOf } from '../../extensions/issues/schema.ts'
import { agentRows, askable, channelRows, createArgs, type NewIssueChoice, type NewIssueGiven } from '../../extensions/issues/renderer/new-issue-rules.ts'
import { newIssueRows } from '../../extensions/issues/renderer/new-issue-menu.ts'
import { closeNewIssue, openNewIssue, type NewIssue, type NewIssueHost } from '../../extensions/issues/renderer/new-issue.ts'

interface FDialog { open: boolean; showModal(): void; close(): void; isConnected: boolean }
const body = new FNode('body')
Object.assign(doc, { body })
Object.assign(FNode.prototype, { showModal(this: FDialog) { this.open = true }, close(this: FDialog) { this.open = false } })
Object.defineProperty(FNode.prototype, 'isConnected', { get(this: FNode) { return body.contains(this) } })

const AGENTS = [
  { id: 'a1', name: 'ana', kind: 'claude', alive: true }, { id: 'k2', name: 'kai', kind: 'codex' },
  { id: 'd3', name: 'morta', kind: 'claude', alive: false }, { id: 's4', name: 'terminal', kind: 'shell' },
]
const CHANNELS = [{ id: 'c_1', name: 'obra' }, { id: 'c_2', name: 'velho', closed: true }]
const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

interface Rig {
  created: ArgsOf<'create'>[]; asked: { issue: string; at: FNode }[]; picks: { title: string; values: unknown[] }[]; frozen: { now: number }
  /** What the next picker answers. */
  picked: (string | undefined)[]
  /** Undefined while the dialog is open. */
  out: { made?: NewIssue | undefined; ended: boolean }
  opener: FNode; el: FNode; title: FNode
  act(name: string): FNode
  press(at: FNode, key: string, more?: object): void
  shown(text: string): boolean
}
type Create = (a: ArgsOf<'create'>) => Promise<unknown>
const answer: Create = (a) => Promise.resolve({ summary: { id: 'i_1', number: 7, title: a.title } })

async function open(given: NewIssueGiven = {}, o: { create?: Create; workflows?: { id: string; name: string; line: string; rules: number }[] } = {}): Promise<Rig> {
  const opener = new FNode('button')
  opener.className = 'opener'
  body.append(opener)
  opener.focus()
  const r = { created: [], asked: [], picks: [], picked: [], frozen: { now: 0 }, out: { ended: false }, opener } as unknown as Rig
  const host: NewIssueHost = {
    create: (a) => { r.created.push(a); return (o.create ?? answer)(a) as never },
    agents: () => AGENTS, channels: () => CHANNELS, workflows: () => Promise.resolve(o.workflows ?? []),
    pick: (spec) => { r.picks.push({ title: spec.title, values: (spec.items as unknown as { value: unknown }[]).map((i) => i.value) }); return Promise.resolve(r.picked.shift() as never) },
    chip: (_id, name) => { const e = new FNode('span'); e.textContent = name; return e as never },
    freeze: () => { r.frozen.now++; return { dispose: () => { r.frozen.now-- } } },
    askDraft: (issue, at) => { r.asked.push({ issue, at: at as never }) },
  }
  void openNewIssue(host, given).then((made) => { r.out = { made, ended: true } })
  await tick()
  r.el = body.querySelector('dialog')!
  r.title = r.el.querySelector('.is-nw-t')!
  r.act = (name) => r.el.querySelectorAll('[data-nw]').find((b) => b.dataset.nw === name)!
  r.press = (at, key, more = {}) => { at.fire('keydown', { key, stopPropagation: () => {}, ...more }) }
  r.shown = (text) => r.el.all().some((e) => e.tag === 'p' && !e.hidden && e.textContent.includes(text))
  return r
}
const type = (f: FNode, text: string): void => { f.value = text; f.fire('input') }
const phrase = (r: Rig): FNode => r.el.querySelector('.is-ve-f')!
const topic = (r: Rig, n: number): FNode => r.el.querySelectorAll('.is-ve-t')[n]!.querySelector('.is-in')!
const choose = async (r: Rig, line: string, value: string): Promise<void> => { r.picked.push(value); r.act(line).fire('click'); await tick() }
const chips = (r: Rig, line: string): FNode[] => r.el.querySelectorAll('.is-nw-ch').filter((c) => c.dataset.line === line)
/** [value, pressed] of each chip of a line; the "Outro…" button has no value. */
const marks = (r: Rig, line: string): [string, boolean][] => chips(r, line).map((c) => [c.dataset.v ?? '', c.getAttribute('aria-pressed') === 'true'])
const chip = (r: Rig, line: string, value: string): void => { chips(r, line).find((c) => c.dataset.v === value)!.fire('click') }
const focused = (): string => `${doc.activeElement.tag}.${doc.activeElement.className}`

afterEach(() => { closeNewIssue(); body.replaceChildren() })

describe('the rules', () => {
  const base: NewIssueChoice = { title: ' a  lista\nsome ', vision: '', owner: '', to: 'user', channel: '', workflow: '' }
  test('the request has only what was chosen', () => {
    assert.deepEqual(createArgs(base), { title: 'a lista some' })
    assert.deepEqual(createArgs({ ...base, vision: 'Ver.', owner: 'a1', to: 'k2', channel: 'c_1', workflow: 'obra' }), { title: 'a lista some', vision: 'Ver.', owner: 'a1', to: 'k2', channel: 'c_1', workflow: 'obra' })
  })
  test('the rows: nobody or the person first, then who is alive; the channels that are open', () => {
    assert.deepEqual(agentRows('owner', AGENTS, 'a1').map((x) => [x.label, x.detail]), [['Ninguém', undefined], ['ana', 'atual'], ['kai', undefined]])
    assert.deepEqual(agentRows('to', AGENTS, 'user').map((x) => [x.label, x.detail]), [['Você', 'atual'], ['ana', undefined], ['kai', undefined]])
    assert.deepEqual(channelRows(CHANNELS, '').map((x) => x.label), ['Nenhum', '#obra'])
    assert.deepEqual(['a1', 'd3', 's4', ''].map((id) => askable(AGENTS, id)), ['ana', undefined, undefined, undefined])
  })
})

describe('the dialog', () => {
  test('opens on the title; Enter creates with the title alone; the keyboard goes back and nothing stays', async () => {
    const r = await open()
    assert.equal(r.el.getAttribute('aria-label'), 'Nova issue')
    assert.equal(focused(), 'input.is-in is-nw-t')
    assert.equal(r.frozen.now, 1)
    type(r.title, 'A lista some')
    r.press(r.title, 'Enter')
    await tick()
    assert.deepEqual(r.created, [{ title: 'A lista some' }])
    assert.deepEqual(r.out, { made: { id: 'i_1', number: 7, title: 'A lista some' }, ended: true })
    assert.equal(body.querySelectorAll('dialog').length, 0)
    assert.equal(focused(), 'button.opener')
    assert.equal(r.frozen.now, 0)
    assert.deepEqual(r.asked, [])
  })

  test('with no title it says so, beside the field, and gives the keyboard back; typing takes the words away', async () => {
    const r = await open()
    r.act('create').focus()
    r.act('create').fire('click')
    assert.equal(r.shown('Diga sobre o que é'), true)
    assert.equal(r.title.getAttribute('aria-invalid'), 'true')
    assert.equal(focused(), 'input.is-in is-nw-t')
    type(r.title, 'x')
    assert.equal(r.shown('Diga sobre o que é'), false)
    assert.deepEqual(r.created, [])
  })

  test('the vision goes with it; in its fields Enter is theirs and Ctrl+Enter creates', async () => {
    const r = await open({ title: 'T' })
    type(phrase(r), 'Ver a lista.')
    r.press(phrase(r), 'Enter')
    type(topic(r, 0), 'No claro')
    r.press(topic(r, 0), 'Enter')
    assert.equal(r.el.querySelectorAll('.is-ve-t').length, 2, 'Enter in a topic makes the next one')
    assert.deepEqual(r.created, [])
    type(topic(r, 1), 'No escuro')
    r.press(topic(r, 1), 'Enter', { ctrlKey: true })
    await tick()
    assert.deepEqual(r.created, [{ title: 'T', vision: 'Ver a lista.\n\n- No claro\n- No escuro' }])
  })

  test('a mark the vision would read as something else is refused, with the keyboard on it', async () => {
    const r = await open({ title: 'T' })
    type(phrase(r), '# Título')
    r.press(r.title, 'Enter')
    await tick()
    assert.deepEqual(r.created, [])
    assert.match(r.el.querySelector('.is-ve-go')!.textContent, /^A frase tem uma marca/)
    assert.equal(doc.activeElement.getAttribute('aria-label'), 'A frase da visão')
    assert.equal(r.out.ended, false)
  })

  test('a refusal is said in the dialog, and everything written stays; a second try goes', async () => {
    let fail = true
    const r = await open({ owner: 'a1' }, { create: (a) => (fail ? Promise.reject(new Error('O tetherd não respondeu')) : answer(a)) })
    type(r.title, 'T')
    type(phrase(r), 'Ver.')
    phrase(r).focus()
    r.press(phrase(r), 'Enter', { ctrlKey: true })
    await tick()
    assert.equal(r.shown('O tetherd não respondeu. Nada foi criado'), true)
    assert.deepEqual([r.title.value, phrase(r).value, r.title.readOnly, phrase(r).readOnly, r.act('create').disabled], ['T', 'Ver.', false, false, false])
    assert.equal(doc.activeElement.getAttribute('aria-label'), 'A frase da visão')
    fail = false
    r.press(r.title, 'Enter')
    await tick()
    assert.deepEqual(r.created[1], { title: 'T', vision: 'Ver.', owner: 'a1' })
    assert.equal(r.out.ended, true)
  })

  test('while it is being made a second Enter, a press and Esc do nothing', async () => {
    let go = (): void => {}
    const r = await open({ title: 'T' }, { create: (a) => new Promise((res) => { go = () => { void answer(a).then(res) } }) })
    r.press(r.title, 'Enter')
    r.press(r.title, 'Enter')
    r.act('create').fire('click')
    r.act('cancel').fire('click')
    r.press(r.title, 'Escape')
    assert.deepEqual([r.act('create').disabled, r.act('cancel').disabled, r.title.readOnly, r.out.ended], [true, true, true, false])
    go()
    await tick()
    assert.equal(r.created.length, 1)
    assert.equal(r.out.made?.id, 'i_1')
  })

  test('the Enter that opened it, still held, creates nothing', async () => {
    const r = await open({ title: 'T' })
    r.press(r.title, 'Enter', { repeat: true })
    assert.deepEqual(r.created, [])
  })

  test('Esc leaves only when nothing was written; with something, "Cancelar" does', async () => {
    const empty = await open({ title: 'veio pronto' })
    empty.press(empty.title, 'Escape')
    await tick()
    assert.deepEqual(empty.out, { made: undefined, ended: true })
    assert.equal(focused(), 'button.opener')
    const r = await open()
    type(topic(r, 0), 'algo')
    r.press(topic(r, 0), 'Escape')
    type(topic(r, 0), '')
    type(r.title, 'algo')
    r.press(r.title, 'Escape')
    await tick()
    assert.equal(r.out.ended, false)
    r.act('cancel').fire('click')
    await tick()
    assert.deepEqual(r.out, { made: undefined, ended: true })
    assert.deepEqual(r.created, [])
  })

  test('asking for a draft hides the fields without losing them, and after creating takes the issue to its conversation', async () => {
    const r = await open({ title: 'T', owner: 'a1' })
    const note = 'Ao criar, abro a conversa com o pedido escrito.'
    assert.equal(r.act('ask').textContent, 'Pedir um rascunho a ana')
    type(phrase(r), 'Ver.')
    r.act('ask').fire('click')
    assert.deepEqual([r.el.querySelector('.is-ve')!.hidden, r.shown(note), r.act('ask').getAttribute('aria-pressed')], [true, true, 'true'])
    r.act('ask').fire('click')
    assert.deepEqual([r.el.querySelector('.is-ve')!.hidden, r.shown(note), phrase(r).value], [false, false, 'Ver.'])
    r.act('ask').fire('click')
    r.press(r.title, 'Enter')
    await tick()
    assert.deepEqual(r.created, [{ title: 'T', vision: 'Ver.', owner: 'a1' }], 'what was written goes with it')
    assert.deepEqual(r.asked.map((a) => [a.issue, a.at.className]), [['i_1', 'opener']])
  })

  test('the line says that the writing goes along only when there is some; empty fields send no vision', async () => {
    const r = await open({ title: 'T', owner: 'a1' })
    const along = 'O que você escreveu da visão vai junto.'
    r.act('ask').fire('click')
    assert.equal(r.shown(along), false)
    r.act('ask').fire('click')
    type(phrase(r), 'Ver.')
    r.act('ask').fire('click')
    assert.equal(r.shown('Ao criar, abro a conversa com o pedido escrito. Você lê e envia. ' + along), true)
    r.act('ask').fire('click')
    type(phrase(r), '')
    r.act('ask').fire('click')
    r.press(r.title, 'Enter')
    await tick()
    assert.deepEqual([r.created, r.asked.length], [[{ title: 'T', owner: 'a1' }], 1])
  })

  test('a refused mark under the request brings the fields back with the error; mended, both go', async () => {
    const r = await open({ title: 'T', owner: 'a1' })
    type(phrase(r), '# Título')
    r.act('ask').fire('click')
    r.press(r.title, 'Enter')
    await tick()
    assert.deepEqual([r.created.length, r.el.querySelector('.is-ve')!.hidden, r.act('ask').getAttribute('aria-pressed')], [0, false, 'true'])
    assert.match(r.el.querySelector('.is-ve-go')!.textContent, /^A frase tem uma marca/)
    assert.equal(doc.activeElement.getAttribute('aria-label'), 'A frase da visão')
    type(phrase(r), 'Ver.')
    r.press(phrase(r), 'Enter', { ctrlKey: true })
    await tick()
    assert.deepEqual([r.created, r.asked.length], [[{ title: 'T', vision: 'Ver.', owner: 'a1' }], 1])
  })

  test('with no owner, or one that is not alive, there is nobody to ask: the fields are back', async () => {
    const r = await open({ owner: 'a1' })
    r.act('ask').fire('click')
    chip(r, 'owner', 'a1')
    assert.deepEqual([r.act('ask').hidden, r.el.querySelector('.is-ve')!.hidden], [true, false])
    closeNewIssue()
    assert.equal((await open({ owner: 'd3' })).act('ask').hidden, true)
  })

  test('the lines are chosen in the app\'s picker; leaving it changes nothing, and the keyboard is back on the line', async () => {
    const r = await open({ title: 'T' }, { workflows: [{ id: 'w_1', name: 'obra', line: '', rules: 2 }] })
    assert.deepEqual(marks(r, 'to'), [['user', true], ['a1', false], ['k2', false]])
    assert.equal(phrase(r).placeholder, 'O que você quer ver quando isto estiver pronto?')
    chip(r, 'owner', 'a1')
    chip(r, 'to', 'k2')
    await choose(r, 'channel', 'c_1')
    await choose(r, 'workflow', 'obra')
    r.act('channel').fire('click')
    await tick()
    assert.equal(doc.activeElement.dataset.nw, 'channel')
    assert.deepEqual(r.picks.map((p) => p.values), [['', 'c_1'], ['', 'obra'], ['', 'c_1']])
    assert.deepEqual(marks(r, 'owner'), [['a1', true], ['k2', false]])
    assert.deepEqual(marks(r, 'to'), [['user', false], ['a1', false], ['k2', true]])
    assert.deepEqual(['channel', 'workflow'].map((l) => r.act(l).textContent), ['#obra', 'obra'])
    assert.equal(phrase(r).placeholder, 'O que kai quer ver quando isto estiver pronto?')
    r.press(r.act('owner'), 'Enter', { ctrlKey: true })
    await tick()
    assert.deepEqual(r.created, [{ title: 'T', owner: 'a1', to: 'k2', channel: 'c_1', workflow: 'obra' }])
  })

  test('with a channel the dim line says where the issue is born; without one, or after taking it away, it is absent', async () => {
    const dim = (r: Rig): string => { const e = r.el.querySelector('.is-nw-dim')!; return e.hidden ? '' : e.textContent }
    assert.equal(dim(await open({ title: 'T' })), '')
    closeNewIssue()
    const r = await open({ title: 'T', channel: 'c_1' })
    assert.equal(dim(r), 'Nasce ligada a #obra.')
    await choose(r, 'channel', '')
    assert.equal(dim(r), '')
    await choose(r, 'channel', 'c_1')
    assert.equal(dim(r), 'Nasce ligada a #obra.')
  })

  test('Dono and Para quem are chips in sight: you by default, a click selects, the owner\'s can be taken back, no "Outro…" within the cap', async () => {
    const r = await open()
    assert.deepEqual(marks(r, 'owner'), [['a1', false], ['k2', false]])
    assert.deepEqual(marks(r, 'to'), [['user', true], ['a1', false], ['k2', false]])
    assert.equal(r.act('to').hidden, true)
    assert.equal(r.shown('Se você não escolher, é você.'), false)
    assert.equal(r.el.all().some((e) => e.textContent.includes('Se você não escolher, é você.')), true)
    chip(r, 'to', 'a1')
    chip(r, 'owner', 'k2')
    assert.deepEqual([marks(r, 'to').filter((m) => m[1]), marks(r, 'owner').filter((m) => m[1])], [[['a1', true]], [['k2', true]]])
    chip(r, 'owner', 'k2')
    assert.deepEqual(marks(r, 'owner').filter((m) => m[1]), [])
    chip(r, 'to', 'a1')
    r.act('create').fire('click')
    type(r.title, 'T')
    r.press(r.title, 'Enter')
    await tick()
    assert.deepEqual(r.created, [{ title: 'T', to: 'a1' }])
  })

  test('past the cap the chips are the first ones and "Outro…" opens the picker, whose answer stays in sight', async () => {
    const many = Array.from({ length: 8 }, (_, n) => ({ id: `g${n}`, name: `ag${n}`, kind: 'claude' }))
    AGENTS.push(...many)
    try {
      const r = await open()
      assert.deepEqual(marks(r, 'owner').map((m) => m[0]), ['a1', 'k2', 'g0', 'g1', 'g2'])
      assert.equal(r.act('owner').hidden, false)
      assert.equal(r.act('owner').textContent, 'Outro…')
      await choose(r, 'owner', 'g6')
      assert.deepEqual(marks(r, 'owner').filter((m) => m[1]), [['g6', true]])
      assert.equal(marks(r, 'owner').length, 6)
      assert.deepEqual(r.picks.map((p) => p.title), ['Dono: quem dirige e cuida dela'])
    } finally { AGENTS.length = 4 }
  })

  test('with no workflow saved there is no line for it; a second dialog does not open over the first', async () => {
    const r = await open()
    assert.equal(r.act('workflow').parent!.hidden, true)
    assert.equal(await openNewIssue({} as never), undefined)
    assert.equal(body.querySelectorAll('dialog').length, 1)
  })

  test('Tab stays in the dialog', async () => {
    const r = await open()
    r.press(r.title, 'Tab', { shiftKey: true })
    assert.equal(doc.activeElement.dataset.nw, 'create')
    r.press(r.act('create'), 'Tab')
    assert.equal(focused(), 'input.is-in is-nw-t')
  })
})

describe('the rows in the ⋯ of a channel and of an agent', () => {
  const agent = (id: string) => ({ kind: 'agent' as const, id })
  const channels = [
    { id: 'c_1', name: 'obra', owner: agent('a1') }, { id: 'c_2', name: 'velho', owner: agent('a1'), closed: {} }, { id: 'c_3', name: 'meu', owner: { kind: 'user' as const } },
    { id: 'c_4', name: 'parada', owner: agent('d3') }, { id: 'c_5', name: 'largada', owner: agent('a1'), ownerEnded: {} },
  ]
  const press = (pane: string) => {
    const made: unknown[][] = []
    const rows = newIssueRows({ id: pane }, { channels: () => channels, agents: () => AGENTS, agentOf: (id) => (id === 'a1' ? 'a1' : undefined), make: (...a) => { made.push(a) } })
    return rows.map((r) => { if (r === 'sep' || 'heading' in r) return []; r.run(); return [r.label, r.group, ...made.pop()!] })
  }
  test('an open channel: the issue is in it, its owner the channel\'s when that is a running agent, and it opens at the right', () => {
    const row = (channel: string, owner: string | undefined) => [['Nova issue neste canal…', undefined, { channel, owner }, `channel:${channel}`, 'right']]
    assert.deepEqual(press('channel:c_1'), row('c_1', 'a1'))
    for (const id of ['c_3', 'c_4', 'c_5']) assert.deepEqual(press(`channel:${id}`), row(id, undefined))
  })
  test('an agent\'s tab: in "Novo", that agent the owner', () => {
    assert.deepEqual(press('a1'), [['Nova issue…', 'new', { owner: 'a1' }, 'a1', 'within']])
  })
  test('none in a closed or unknown channel, nor in an issue\'s own tab', () => {
    for (const id of ['channel:c_2', 'channel:c_9', 'issue:i_1']) assert.deepEqual(press(id), [])
  })
  test('a tab that is no agent, no issue and no channel (shell, browser, note): the same row, the dialog with no owner and no channel', () => {
    for (const id of ['s4', 'note:1', 'browser:2']) assert.deepEqual(press(id), [['Nova issue…', 'new', {}, id, 'within']])
  })
})

describe('the draft asked of an issue just made', () => {
  const draftOf = (q: unknown): string | undefined => (q as { draft?: string } | undefined)?.draft
  test('with a channel, the request goes written to its conversation and nothing is sent', async () => {
    const s = new Scene()
    s.issue.channel = 'c_1'
    const r = await setupActs(s, { visible: false })
    await r.pane.askDraft(new FNode('button') as never)
    assert.deepEqual(r.chan.quotes.map((q) => [q.how, q.channel]), [['peek', 'c_1']])
    assert.match(draftOf(r.chan.quotes[0]!.quote)!, /^Escreva um rascunho da visão desta issue/)
    assert.deepEqual(r.daemon.calls.filter((c) => c.name === 'discuss'), [])
  })

  test('with none, the menu asks where to talk first', async () => {
    const r = await setupActs(new Scene())
    await r.pane.askDraft()
    assert.ok(r.menuIds().includes('issues.talk-create'))
    assert.deepEqual(r.chan.quotes, [])
  })
})
