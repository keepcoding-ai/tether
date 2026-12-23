// What a conversation of two may add to the channel's view, on the stand-in page: a tool's call as a block that opens
// (extensions/channels/renderer/pair-tools.ts), the change a permission asks to make and the refusal in the person's words
// (pair-card.ts), the talk about a question (pair-ask.ts), and the places left for the owner of the conversation (PairPlaces).
import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, test } from 'node:test'
import type { MountedPair, PairMount } from '../../extensions/channels/renderer/pair-mount.ts'
import type { PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import type { PairAnswer, PairCard, PairDiff, PairLine, PairPlaces, PairSource } from '../../extensions/channels/renderer/pair.ts'
import { filterCommands } from '../../extensions/channels/renderer/composer-rules.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

const place: PairPlace = {
  files: { inspect: async () => [], pick: async () => [], stageImage: async () => undefined, discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}) as never },
  follow() {}, linkMenu() {}, menu() {}, writeClipboard() {}, keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
  ask: async () => ({}) as never, run: async () => undefined, peek() {},
}
let createPairMount: (p: PairPlace) => PairMount
let mounts: Array<{ dispose(): void }> = []
before(async () => { ({ createPairMount } = await loadView<{ createPairMount: typeof createPairMount }>('extensions/channels/renderer/pair-mount.ts')) })
beforeEach(() => { page.body.replaceChildren(); page.activeElement = null })
afterEach(() => { for (const m of mounts.splice(0)) m.dispose(); mounts = [] })

const AT = '2026-12-22T14:02:00.000Z'
const tick = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise<void>(r => { setImmediate(r) }) }
const DIFF: PairDiff = { path: 'src/frete.ts', rows: [{ op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: '+', text: 'c' }], added: 1, removed: 1 }
const ME: PairLine = { pos: 1, id: 'm', who: 'me', text: 'oi', at: AT }

async function open(lines: PairLine[], o: { places?: PairPlaces; commands?: Array<{ name: string; hint: string }>; apart?: true } = {}) {
  const on = { lines: new Set<(l: PairLine[]) => void>(), card: new Set<() => void>(), busy: new Set<() => void>() }
  const listen = <T>(s: Set<T>, l: T) => { s.add(l); return { dispose: () => { s.delete(l) } } }
  const state = { card: undefined as PairCard | undefined, busy: false, words: undefined as string | undefined, said: [] as string[], did: [] as unknown[] }
  const source: PairSource = {
    id: 'soul:1', other: { id: 'soul:1', name: () => 'loja', ...(o.apart ? { apart: true as const } : {}) },
    open: async () => ({}), newest: async () => ({ lines, more: false, epoch: 'e' }), before: async () => ({ lines: [], more: false }),
    say: async text => { state.said.push(text) }, onLines: l => listen(on.lines, l), onReset: () => ({ dispose() {} }), close() {},
    interrupt: async () => ({ state: 'sent' }),
    card: {
      now: () => state.card, onDidChange: l => listen(on.card, l),
      answer: async (choice, id) => { state.did.push([choice, id]); return undefined },
      reply: async (answers: PairAnswer[], id) => { state.did.push([answers, id]); return undefined },
      talk: async id => { state.did.push(['talk', id]); return undefined },
    },
    thinking: { is: () => state.busy, words: () => state.words, onDidChange: l => listen(on.busy, l) },
    ...(o.commands ? { commands: () => o.commands! } : {}),
    ...(o.places ? { places: o.places } : {}),
  }
  const where = new FakeElement('div')
  page.body.append(where)
  const pairs = createPairMount(place)
  const view: MountedPair = pairs.mount(where as unknown as HTMLElement, source)
  mounts.push(view, pairs)
  await tick()
  const pane = view.element as unknown as FakeElement
  return {
    pane, state,
    one: (s: string) => pane.querySelector(s),
    lines: (...ls: PairLine[]) => { for (const l of on.lines) l(ls) },
    card: (c: PairCard | undefined) => { state.card = c; for (const l of on.card) l() },
    busy: (b: boolean, words?: string) => { state.busy = b; state.words = words; for (const l of on.busy) l() },
  }
}
const isOpen = (e: FakeElement | null): boolean => (e as unknown as { open: boolean }).open

test('a call is a block: open while it runs and while its turn goes on, closed after, unless the person chose', async () => {
  const run = (state: 'running' | 'done' | 'failed', result?: string): PairLine => ({ pos: 3, id: 'r', who: 'activity', text: 'Rodou: npm test', at: AT, tool: { icon: 'terminal-window', state, ...(result ? { result } : {}) } })
  const k = await open([ME, { pos: 2, id: 'e', who: 'activity', text: 'Editou src/frete.ts', at: AT, tool: { icon: 'pencil-simple', state: 'done', diff: DIFF, result: 'ok' } }])
  const block = (seq: number) => k.one(`.ch-tool[data-seq="${seq}"]`)
  assert.equal(isOpen(block(2)), false, 'nothing runs: closed')
  assert.equal(block(2)!.querySelector('.r')!.textContent, '+1−1')
  assert.deepEqual(block(2)!.querySelectorAll('.ch-diff > div').map(e => e.textContent), [' a', '−b', '+c'])
  assert.equal(block(2)!.querySelector('.ch-tool-out'), null, 'the answer of a change that went through says nothing new')
  k.busy(true)
  assert.equal(isOpen(block(2)), true, 'of the turn in course')
  k.lines(run('running'))
  assert.equal(isOpen(block(3)), true)
  assert.match(block(3)!.querySelector('.r')!.textContent, /^há \d+ (s|min)$/)
  k.lines(run('done', 'tudo certo\n'))
  assert.equal(block(3)!.querySelector('.ch-tool-out')!.textContent, 'tudo certo')
  block(3)!.querySelector('summary')!.click() // she closes it (the stand-in page does not toggle by itself)
  k.busy(false)
  assert.deepEqual([isOpen(block(2)), isOpen(block(3))], [false, false])
  k.busy(true)
  assert.deepEqual([isOpen(block(2)), isOpen(block(3))], [true, false], 'her choice holds')
  k.lines(run('failed', 'erro'))
  assert.equal(block(3)!.querySelector('.r')!.textContent, 'falhou')
  k.lines({ pos: 4, id: 'n', who: 'them', text: 'pronto', at: AT })
  assert.equal(k.pane.querySelectorAll('.ch-tool').length, 2, 'the next line goes after the block')
})

test('a permission shows the change it asks for, and a field for a refusal in words after its options', async () => {
  const k = await open([ME])
  k.card({ id: 'c1', kind: 'O agente pede permissão', title: 'Editar src/frete.ts?', options: [{ id: 'yes', label: 'Sim' }, { id: 'no', label: 'Não' }], ask: { id: 'c1', questions: [], refuse: true }, diff: DIFF })
  const card = k.one('.ch-pcard')!
  assert.equal(card.querySelectorAll('.ch-diff > .a').length, 1)
  assert.deepEqual(card.querySelectorAll('.ch-pcard-opt').map(e => e.textContent), ['Sim', 'Não'])
  const field = card.querySelector('.ch-pcard-changes-field')! as unknown as FakeElement & { placeholder: string }
  assert.equal(field.placeholder, 'Não, e dizer o que mudar')
  field.value = 'use 150'
  card.querySelector('.ch-pcard-changes-send')!.click()
  await tick()
  assert.deepEqual(k.state.did, [[[{ choices: [], text: 'use 150' }], 'c1']])
  k.card({ id: 'c2', kind: 'O agente pede permissão', title: 'Rodar este comando?', text: 'npm test', options: [{ id: 'yes', label: 'Sim' }] })
  assert.equal(card.querySelector('.ch-pcard-diff')!.hidden, true)
  assert.equal(card.querySelector('.ch-pcard-changes-field'), null)
})

test('questions may be talked about instead of answered', async () => {
  const k = await open([ME])
  k.card({ id: 'q', kind: 'O agente pergunta', title: 'Onde?', options: [], ask: { id: 'q', questions: [{ question: 'Onde?', header: 'Onde', options: [{ label: 'Aqui' }], multiSelect: true }] } })
  await new Promise(r => setTimeout(r, 450)) // a card that just came takes no click
  k.one('.ch-pask-talk')!.click()
  await tick()
  assert.deepEqual(k.state.did, [['talk', 'q']])
})

test('the strip says what it does now, and only its words change', async () => {
  const k = await open([ME])
  k.busy(true)
  const stop = k.one('.ch-stop')
  assert.match(k.one('.ch-work')!.textContent, /^loja está pensando…/)
  k.busy(true, 'rodando um comando')
  assert.match(k.one('.ch-work')!.textContent, /^loja rodando um comando…/)
  assert.equal(k.one('.ch-stop'), stop)
})

test('the owner draws in its places: after the name, by the search, the empty conversation, over the strip and under the box', async () => {
  const el = (text: string): HTMLElement => { const e = new FakeElement('span'); e.textContent = text; return e as unknown as HTMLElement }
  let blank = 'Abrindo…', sub = 'D:\\loja'
  let told = (): void => {}
  const k = await open([], { places: { sub: () => sub, actions: el('ações'), blank: () => el(blank), above: el('tarefas'), facts: el('62% livre'), onDidChange: l => { told = l; return { dispose() {} } } } })
  assert.equal(k.one('.ch-title .ch-sub')!.textContent, 'D:\\loja')
  assert.equal(k.one('.ch-bar')!.firstElementChild!.textContent, 'ações')
  assert.equal(k.one('.ch-foot')!.firstElementChild!.textContent, 'tarefas')
  assert.equal(k.one('.ch-say-foot')!.lastElementChild!.textContent, '62% livre')
  assert.equal(k.one('.ch-say-foot')!.hidden, false)
  assert.equal(k.one('.ch-blank')!.textContent, 'Abrindo…')
  blank = 'Nada ainda'; sub = 'D:\\outra'; told()
  assert.deepEqual([k.one('.ch-blank')!.textContent, k.one('.ch-title .ch-sub')!.textContent], ['Nada ainda', 'D:\\outra'])
  k.lines(ME)
  assert.equal(k.one('.ch-blank'), null)
})

test('"/" lists the commands of the other one; picking writes the name, and Enter then sends it as a speech', async () => {
  const commands = [{ name: 'clear', hint: 'Limpar a conversa' }, { name: 'context', hint: 'Ver o contexto' }, { name: 'subagents', hint: '' }]
  assert.deepEqual(filterCommands('ag', commands).map(c => c.name), ['subagents'])
  assert.deepEqual(filterCommands('c', commands).map(c => c.name), ['clear', 'context'])
  const k = await open([ME], { commands })
  const field = k.one('.ch-field')!
  field.value = '/co'
  field.fire('input')
  assert.deepEqual(k.pane.querySelectorAll('.ch-mention-list [role="option"]').map(e => e.textContent), ['/contextVer o contexto'])
  field.fire('keydown', { key: 'Enter' })
  assert.equal(field.value, '/context ')
  field.fire('keydown', { key: 'Enter' })
  await tick()
  assert.deepEqual(k.state.said, ['/context'])
})

test('the name of one with no pane leads nowhere, and its engine is its whole mark', async () => {
  const k = await open([ME, { pos: 2, id: 't', who: 'them', text: 'oi', at: AT }], { apart: true })
  const who = k.pane.querySelectorAll('.ch-msg')[1]!.querySelector('.ch-who')!
  assert.equal(who.querySelector('button'), null)
  assert.deepEqual([who.querySelectorAll('.ch-em').length, who.querySelector('.aid-letter'), who.querySelector('.ch-author')!.textContent], [1, null, 'loja'])
})
