// What the other one of a conversation of two asks, drawn (extensions/channels/renderer/pair-card.ts) on the stand-in page: a closed
// list as buttons, a screen as its rows with keys, every act with the id of what was drawn, the words of a refusal, and the focus
// and the field left alone. Then its place in the view: its own room between the conversation and the strip of who is at work.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, beforeEach, describe, test } from 'node:test'
import type * as Card from '../../extensions/channels/renderer/pair-card.ts'
import type { PairCard, PairKeys, PairLine, PairSource } from '../../extensions/channels/renderer/pair.ts'
import type { PairPlace } from '../../extensions/channels/renderer/pair-host.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

let M: typeof Card
before(async () => { M = await loadView<typeof Card>('extensions/channels/renderer/pair-card.ts') })
beforeEach(() => { page.body.replaceChildren(); page.activeElement = null })

const tick = (): Promise<void> => new Promise(r => { setImmediate(r) })
const list = (id: string, title = 'Trocar o modelo?'): PairCard => ({ id, kind: 'O agente espera uma escolha', title, options: [{ id: '1', label: 'Sim, trocar' }, { id: '2', label: 'Não' }] })
const screen = (id: string, rows = ['❯ 1. Opus', '  2. Haiku'], keys: Array<{ key: string; does: string }> = []): PairCard =>
  ({ id, kind: 'O agente espera uma escolha', title: 'Select model', options: [], view: { rows, keys } })

function rig(first?: PairCard, o: { keys?: boolean } = {}) {
  const state = { card: first, refuse: undefined as string | undefined, hold: undefined as Promise<void> | undefined, now: 1000 }
  const sent: Array<[unknown, string]> = []
  const alerts: string[] = []
  const act = async (what: unknown, id: string): Promise<string | undefined> => { sent.push([what, id]); await state.hold; return state.refuse }
  const card = M.createPairCard({
    card: () => state.card,
    answer: (choice, id) => act(choice, id),
    keys: () => (o.keys === false ? undefined : (input: PairKeys, id: string) => act(input, id)),
    alert: t => { alerts.push(t) },
    now: () => state.now,
  })
  const root = card.element as unknown as FakeElement
  page.body.append(root)
  card.paint()
  const all = (s: string): FakeElement[] => root.querySelectorAll(s)
  return {
    card, root, state, sent, alerts, all,
    show(next: PairCard | undefined) { state.card = next; card.paint() },
    option: (label: string) => all('.ch-pcard-opt').find(b => b.textContent === label)!,
    key: (label: string) => all('.ch-pcard-key').find(b => b.textContent === label)!,
    field: () => root.querySelector('.ch-pcard-field')!,
    note: () => { const n = root.querySelector('.ch-pcard-note')!; return n.hidden ? '' : n.textContent },
  }
}

describe('where the rows of a screen are scrolled to', () => {
  const tall = (marked?: number): string[] => Array.from({ length: 40 }, (_, i) => (i === marked ? `❯ linha ${i}` : `  linha ${i}`))
  const body = (r: ReturnType<typeof rig>): FakeElement => r.root.querySelector('.ch-pcard-body')!

  test('the net goes to its end; a known panel to the row marked with ❯; equal rows leave a hand-scrolled body alone', () => {
    const r = rig()
    const b = body(r)
    b.scrollHeight = 4000
    b.clientHeight = 400
    r.show({ ...screen('q-1', tall()), net: true })
    assert.equal(b.scrollTop, 4000)
    r.show(screen('q-2', tall(20)))
    assert.equal(b.scrollTop, (20 / 40) * 4000 - 200)
    b.scrollTop = 123
    r.show({ ...screen('q-2', tall(20)), kind: 'outra' })
    assert.equal(b.scrollTop, 123, 'the same rows: not moved')
    r.show(screen('q-2', tall(21)))
    assert.notEqual(b.scrollTop, 123, 'the rows changed')
    r.show(screen('q-3', tall()))
    assert.equal(b.scrollTop, 4000, 'a known panel with no mark: the end')
  })

  test('it scrolls after the buttons are drawn: their room changes the height of the body', () => {
    const r = rig()
    const b = body(r)
    const opts = r.root.querySelector('.ch-pcard-opts')!
    let scrollAt = 0
    Object.defineProperty(b, 'clientHeight', { get: () => (opts.children.length > 0 ? 300 : 400) })
    Object.defineProperty(b, 'scrollTop', { get: () => scrollAt, set: (v: number) => { scrollAt = Math.min(v, 4000 - (opts.children.length > 0 ? 300 : 400)) } })
    b.scrollHeight = 4000
    r.show({ ...screen('q-1', tall(), [{ key: 'enter', does: 'abrir' }]), net: true })
    assert.ok(opts.children.length > 0)
    assert.equal(scrollAt, 4000 - 300, 'at the real end, with the buttons there')
  })
})

describe('a question with its closed list', () => {
  test('drawn with a button per option; the answer goes with its id; gone when there is none', async () => {
    const r = rig()
    assert.equal(r.root.hidden, true)
    r.show(list('q-1'))
    assert.equal(r.root.hidden, false)
    assert.equal(r.root.querySelector('.ch-pcard-title')!.textContent, 'Trocar o modelo?')
    assert.deepEqual(r.all('.ch-pcard-opt').map(b => b.textContent), ['Sim, trocar', 'Não'])
    assert.equal(r.all('.ch-pcard-key').length, 0)
    assert.equal(r.root.querySelector('.ch-pcard-type')!.hidden, true)
    r.option('Não').click()
    await tick()
    assert.deepEqual(r.sent, [['2', 'q-1']])
    r.show(undefined)
    assert.equal(r.root.hidden, true)
  })

  test('the rows the title and the buttons already say are not repeated', () => {
    const card = { ...list('q'), text: 'Trocar o modelo?\n╌╌╌╌╌╌\n ✔ Não\nA conversa está em cache.\n\n❯ 1. Sim, trocar ✔\n  2. Não\n' }
    assert.equal(M.bodyOf(card), 'A conversa está em cache.')
    assert.equal(M.bodyOf({ ...list('q'), text: 'Trocar o modelo?' }), '')
  })

  test('one answer at a time: while it goes, another click sends nothing', async () => {
    const r = rig(list('q-1'))
    let go = (): void => {}
    r.state.hold = new Promise(res => { go = res })
    r.option('Não').click(); r.option('Sim, trocar').click()
    assert.equal(r.root.getAttribute('aria-busy'), 'true')
    go(); await tick()
    assert.deepEqual(r.sent, [['2', 'q-1']])
    assert.equal(r.root.getAttribute('aria-busy'), 'false')
  })

  test('a question that takes the place of another takes no click for a moment', async () => {
    const r = rig(list('q-1'))
    r.show(list('q-2', 'Sair mesmo?'))
    r.option('Sim, trocar').click()
    await tick()
    assert.deepEqual(r.sent, [], 'that click was for the one before')
    r.state.now += M.SWAPPED_MS
    r.option('Sim, trocar').click()
    await tick()
    assert.deepEqual(r.sent, [['1', 'q-2']])
  })

  test('a refusal says why under the question, and goes with the next one; with no question left it goes to the box', async () => {
    const r = rig(list('q-1'))
    r.state.refuse = 'A tela mudou. Veja a pergunta de novo.'
    r.option('Não').click()
    r.show(list('q-2', 'Outra?'))
    await tick()
    assert.equal(r.note(), 'A tela mudou. Veja a pergunta de novo.')
    r.show(list('q-3', 'E mais uma?'))
    assert.equal(r.note(), '')
    r.state.now += M.SWAPPED_MS
    r.option('Não').click()
    r.show(undefined)
    await tick()
    assert.deepEqual(r.alerts, ['A tela mudou. Veja a pergunta de novo.'])
  })

  test('the focus: never taken from where she writes; inside, it leaves the buttons when the question changes', () => {
    const box = new FakeElement('textarea')
    page.body.append(box)
    box.focus()
    const r = rig()
    r.show(list('q-1')); r.show(screen('q-2')); r.show(list('q-3'))
    assert.equal(page.activeElement, box)
    r.option('Não').focus()
    r.show(list('q-4', 'Outra?'))
    assert.equal(page.activeElement, r.root, 'an Enter held for the one before answers nothing')
  })
})

describe('a question answered with keys', () => {
  test('the rows as they are, the keys always there, the digits of its rows and the characters it names', async () => {
    const r = rig(screen('q-1', ['❯ 1. Opus', '  2. Haiku · 3 tokens', '  /model 4'], [{ key: 'enter', does: 'set as default' }, { key: 's', does: 'use this session only' }, { key: 'space', does: 'x' }]))
    assert.equal(r.root.querySelector('.ch-pcard-rows')!.textContent, '❯ 1. Opus\n  2. Haiku · 3 tokens\n  /model 4')
    assert.deepEqual(r.all('.ch-pcard-key').map(b => b.textContent), ['1', '2', '↑', '↓', '←', '→', 'Enter', 'Esc', 'Tab', 'Espaço', '⌫', 's'])
    assert.equal((r.key('Enter') as unknown as { title: string }).title, 'Enter: set as default')
    r.key('↓').click(); await tick()
    r.key('2').click(); await tick()
    r.key('s').click(); await tick()
    assert.deepEqual(r.sent, [[{ key: 'down' }, 'q-1'], [{ key: '2' }, 'q-1'], [{ text: 's' }, 'q-1']])
  })

  test('a key goes with the name of the rows drawn now; the focus stays on it from one view to the next', async () => {
    const r = rig(screen('q-1'))
    const down = r.key('↓')
    down.focus()
    down.click()
    r.show(screen('q-2', ['  1. Opus', '❯ 2. Haiku']))
    await tick()
    assert.equal(r.key('↓'), down, 'the same keys are not drawn again')
    assert.equal(page.activeElement, down)
    down.click(); await tick()
    assert.deepEqual(r.sent.map(([, id]) => id), ['q-1', 'q-2'])
    r.show(screen('q-3', ['  1. Opus', '❯ 2. Haiku', '  3. Sonnet']))
    assert.equal(page.activeElement, r.key('↓'), 'drawn again: the same key')
  })

  test('the field: written with Enter or its button, kept when refused, empty when it went, untouched by a new view', async () => {
    const r = rig(screen('q-1'))
    r.field().value = 'olá'
    r.show(screen('q-2', ['outra']))
    assert.equal(r.field().value, 'olá')
    r.field().fire('keydown', { key: 'Enter', isComposing: true })
    assert.deepEqual(r.sent, [])
    r.state.refuse = 'não'
    r.field().fire('keydown', { key: 'Enter' }); await tick()
    assert.equal(r.field().value, 'olá')
    r.state.refuse = undefined
    r.root.querySelector('.ch-pcard-write')!.click(); await tick()
    assert.deepEqual(r.sent, [[{ text: 'olá' }, 'q-2'], [{ text: 'olá' }, 'q-2']])
    assert.equal(r.field().value, '')
    r.root.querySelector('.ch-pcard-write')!.click(); await tick()
    assert.equal(r.sent.length, 2, 'nothing to write')
  })

  test('where keys do not go (from afar) it says where to answer', () => {
    const { view: _, ...told } = screen('q-1')
    const r = rig(told, { keys: false })
    assert.match(r.root.querySelector('.ch-pcard-text')!.textContent, /Responda no terminal do agente/)
    assert.equal(r.root.querySelector('.ch-pcard-type')!.hidden, true)
    assert.equal(r.all('.ch-pcard-key').length, 0)
  })
})

describe('the agent\'s questions as a form', () => {
  const color = { question: 'Qual cor?', header: 'Cor', multiSelect: false, options: [{ label: 'Verde', description: 'como a folha' }, { label: 'Azul' }] }
  const sizes = { question: 'Quais tamanhos?', header: 'Tamanho', multiSelect: true, options: [{ label: 'P' }, { label: 'M' }] }
  const asked = (id: string, ask = 'a1', questions = [color, sizes]): PairCard => ({ ...screen(id), ask: { id: ask, questions } })

  function form(first: PairCard, o: { reply?: boolean } = {}) {
    const state = { card: first as PairCard | undefined, refuse: undefined as string | undefined, hold: undefined as Promise<void> | undefined, now: 1000 }
    const sent: Array<[unknown, string]> = []
    const card = M.createPairCard({
      card: () => state.card,
      answer: async () => undefined,
      keys: () => async () => undefined,
      reply: () => (o.reply === false ? undefined : async (answers, id) => { sent.push([answers, id]); await state.hold; return state.refuse }),
      alert: () => {},
      now: () => state.now,
    })
    const root = card.element as unknown as FakeElement
    page.body.append(root)
    card.paint()
    const all = (s: string): FakeElement[] => root.querySelectorAll(s)
    const option = (label: string): FakeElement => all('.ch-pask-opt').find(b => b.querySelector('.ch-pask-label')!.textContent === label)!
    const write = (i: number, value: string): void => { const f = all('.ch-pask-other')[i]!; f.value = value; f.fire('input') }
    return {
      card, root, state, sent, all, option, write,
      send: () => root.querySelector('.ch-pask-send') as unknown as FakeElement,
      checked: () => all('.ch-pask-opt').filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.querySelector('.ch-pask-label')!.textContent),
      show(next: PairCard | undefined) { state.card = next; card.paint() },
    }
  }

  test('every question stacked in order, in place of the screen; without reply the card is the screen\'s', () => {
    const r = form(asked('q-1'))
    assert.deepEqual(r.all('.ch-pask-question').map(e => e.textContent), ['Qual cor?', 'Quais tamanhos?'])
    assert.deepEqual(r.all('.ch-pask-chip').map(e => e.textContent), ['Cor', 'Tamanho'])
    assert.deepEqual(r.all('.ch-pask-opt').map(e => e.getAttribute('role')), ['radio', 'radio', 'checkbox', 'checkbox'])
    assert.equal(r.all('.ch-pask-desc')[0]!.textContent, 'como a folha')
    assert.equal(r.all('.ch-pask-hint').length, 1)
    assert.equal(r.root.querySelector('.ch-pcard-body')!.hidden, true)
    assert.equal(r.root.querySelector('.ch-pcard-type')!.hidden, true)
    assert.equal(r.all('.ch-pcard-key').length, 0)
    const plain = form(asked('q-1'), { reply: false })
    assert.equal(plain.all('.ch-pask').length, 0)
    assert.equal(plain.root.querySelector('.ch-pcard-title')!.textContent, 'Select model')
    assert.ok(plain.all('.ch-pcard-key').length > 0)
  })

  test('"Responder" waits for every answer; a single choice holds one thing, several add up', async () => {
    const r = form(asked('q-1'))
    r.option('Verde').click()
    assert.equal(r.send().disabled, true)
    r.write(0, 'roxo')
    assert.deepEqual(r.checked(), [])
    r.option('Azul').click()
    assert.equal(r.all('.ch-pask-other')[0]!.value, '')
    r.option('M').click(); r.option('P').click()
    r.write(1, '  GG\t ')
    assert.equal(r.send().disabled, false)
    r.send().click()
    await tick()
    assert.deepEqual(r.sent, [[[{ choices: [1] }, { choices: [0, 1], text: 'GG' }], 'a1']])
  })

  test('one question of one choice is answered by the click; its own text by Enter, not while composing', async () => {
    const r = form(asked('q-1', 'a1', [color]))
    r.option('Azul').click()
    await tick()
    assert.deepEqual(r.sent, [[[{ choices: [1] }], 'a1']])
    r.write(0, 'roxo')
    const f = r.all('.ch-pask-other')[0]!
    f.fire('keydown', { key: 'Enter', isComposing: true })
    assert.equal(r.sent.length, 1)
    f.fire('keydown', { key: 'Enter' })
    await tick()
    assert.deepEqual(r.sent[1], [[{ choices: [], text: 'roxo' }], 'a1'])
  })

  test('the same questions under another screen id: nothing drawn again, drafts and focus kept, no wait; others start empty and wait', async () => {
    const r = form(asked('q-1'))
    r.option('Verde').click(); r.write(1, 'GG')
    const field = r.all('.ch-pask-other')[1]!
    field.focus()
    r.show(asked('q-2'))
    assert.equal(r.all('.ch-pask-other')[1], field)
    assert.equal(page.activeElement, field)
    r.send().click()
    await tick()
    assert.equal(r.sent.length, 1, 'no wait')
    r.show(asked('q-3', 'a2', [color]))
    assert.deepEqual(r.checked(), [])
    assert.equal(page.activeElement, r.root)
    r.option('Verde').click()
    assert.equal(r.sent.length, 1, 'that click was for the one before')
    r.state.now += M.SWAPPED_MS
    r.option('Verde').click()
    assert.equal(r.sent.length, 2)
  })

  test('one send at a time; a refusal shows under the form; the form goes with the card and comes back with its drafts', async () => {
    const r = form(asked('q-1'))
    r.option('Verde').click(); r.option('P').click()
    let go = (): void => {}
    r.state.hold = new Promise(res => { go = res })
    r.state.refuse = 'Responda no terminal.'
    r.send().click(); r.send().click()
    assert.equal(r.root.getAttribute('aria-busy'), 'true')
    go(); await tick()
    assert.equal(r.sent.length, 1)
    assert.equal(r.root.querySelector('.ch-pcard-note')!.textContent, 'Responda no terminal.')
    r.show(undefined)
    assert.equal(r.all('.ch-pask').length, 0)
    r.show(asked('q-4'))
    assert.deepEqual(r.checked(), ['Verde', 'P'])
  })
})

describe('the plan to approve', () => {
  const options = [{ id: '1', label: 'Sim, e seguir no automático' }, { id: '2', label: 'Sim, e aprovar cada edição' }, { id: '3', label: 'Dizer o que mudar' }]
  const asked = (id: string, ask = 'h1', text = '# Plano'): PairCard => ({ id, kind: 'O agente espera uma escolha', title: 'O plano está pronto: aprova?', text, options, markdown: true, ask: { id: ask, questions: [], changes: '3' } })

  function plan(o: { reply?: boolean } = {}) {
    const state = { card: asked('q-1') as PairCard | undefined, refuse: undefined as string | undefined, now: 1000 }
    const sent: Array<[unknown, string]> = []
    const chosen: string[] = []
    const drawn: string[] = []
    const card = M.createPairCard({
      card: () => state.card,
      answer: async choice => { chosen.push(choice); return undefined },
      keys: () => async () => undefined,
      reply: () => (o.reply === false ? undefined : async (answers, id) => { sent.push([answers, id]); return state.refuse }),
      markdown: text => { drawn.push(text); const d = new FakeElement('div'); d.className = 'ch-speech'; d.textContent = text; return d as unknown as HTMLElement },
      alert: () => {},
      now: () => state.now,
    })
    const root = card.element as unknown as FakeElement
    page.body.append(root)
    card.paint()
    return {
      root, state, sent, chosen, drawn,
      labels: () => root.querySelectorAll('.ch-pcard-opt').map(b => b.textContent),
      field: () => root.querySelector('.ch-pcard-changes-field') as unknown as FakeElement,
      send: () => (root.querySelector('.ch-pcard-changes-send') as unknown as FakeElement).click(),
      show(next: PairCard | undefined) { state.card = next; card.paint() },
    }
  }

  test('the plan drawn as markdown, the options answered as ever, and a field in the place of the one that asks for changes', async () => {
    const r = plan()
    assert.deepEqual(r.drawn, ['# Plano'])
    assert.equal(r.root.querySelector('.ch-speech')!.textContent, '# Plano')
    assert.deepEqual(r.labels(), [options[0]!.label, options[1]!.label])
    assert.equal(r.root.querySelector('.ch-pcard-opts')!.children[2]!.className, 'ch-pcard-changes')
    assert.equal(r.root.querySelectorAll('.ch-pask').length, 0)
    r.root.querySelectorAll('.ch-pcard-opt')[1]!.click()
    await tick()
    assert.deepEqual(r.chosen, ['2'])
  })

  test('Enter or "Enviar" sends the text, not while composing; the draft stays on a refusal and across screens of the same plan', async () => {
    const r = plan()
    r.field().value = '  use ola '
    r.field().focus()
    r.field().fire('keydown', { key: 'Enter', isComposing: true })
    assert.deepEqual(r.sent, [])
    r.state.refuse = 'não'
    r.field().fire('keydown', { key: 'Enter' }); await tick()
    assert.equal(r.field().value, '  use ola ')
    const field = r.field()
    r.show(asked('q-2'))
    assert.equal(r.field(), field)
    assert.equal(page.activeElement, field)
    assert.equal(r.drawn.length, 1, 'the same plan is not drawn again')
    r.show(undefined)
    r.show(asked('q-3'))
    assert.equal(r.field().value, '  use ola ')
    r.state.refuse = undefined
    r.send(); await tick()
    assert.deepEqual(r.sent, [[[{ choices: [], text: 'use ola' }], 'h1'], [[{ choices: [], text: 'use ola' }], 'h1']])
    assert.equal(r.field().value, '')
    r.send(); await tick()
    assert.equal(r.sent.length, 2, 'nothing to send')
    r.field().value = 'x'
    r.show(asked('q-4', 'h2'))
    assert.equal(r.field().value, '', 'another plan starts empty')
  })

  test('without reply the buttons are as they come, over the same markdown', () => {
    const r = plan({ reply: false })
    assert.deepEqual(r.labels(), options.map(o => o.label))
    assert.equal(r.root.querySelectorAll('.ch-pcard-changes').length, 0)
    assert.deepEqual(r.drawn, ['# Plano'])
  })
})

describe('its place in the view', () => {
  interface Mounted { element: FakeElement; dispose(): void }
  let createPairMount: (p: PairPlace) => { mount(where: FakeElement, s: PairSource): Mounted; dispose(): void }
  before(async () => { ({ createPairMount } = await loadView<{ createPairMount: typeof createPairMount }>('extensions/channels/renderer/pair-mount.ts')) })
  const nothing = { dispose() {} }
  const place = {
    files: { inspect: async () => [], pick: async () => [], stageImage: async () => undefined, discard() {}, pathOf: () => '', look: async () => [], view: async () => ({}) },
    follow() {}, linkMenu() {}, menu() {}, ask: async () => ({}), run: async () => undefined, peek() {}, writeClipboard() {}, keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
  } as unknown as PairPlace
  const source = (degraded: boolean): PairSource & { show(c: PairCard | undefined): void } => {
    let card: PairCard | undefined
    const ls = new Set<() => void>()
    return {
      id: 'direct:a1', other: { id: 'a1', name: () => 'ana' }, open: async () => ({ degraded }),
      newest: async () => ({ lines: [], more: false }), before: async () => ({ lines: [], more: false }), say: async () => {},
      onLines: () => nothing, onReset: () => nothing, close() {},
      card: { now: () => card, onDidChange: l => { ls.add(l); return nothing }, answer: async () => undefined, keys: async () => undefined },
      show: c => { card = c; for (const l of ls) l() },
    }
  }

  for (const degraded of [false, true]) {
    test(`in the column, over the strip, outside the foot${degraded ? '; also where the conversation cannot be read' : ''}`, async () => {
      const where = new FakeElement('div')
      page.body.append(where)
      const src = source(degraded)
      const view = createPairMount(place).mount(where, src)
      await tick(); await tick()
      const card = view.element.querySelector('.ch-pcard')!
      assert.equal(card.hidden, true)
      src.show(list('q-1'))
      assert.equal(card.hidden, false)
      const order = card.parentElement!.children.map(c => c.className)
      assert.ok(card.parentElement!.classList.contains('ch-conv'))
      assert.ok(order.findIndex(c => c.startsWith('ch-msgs-wrap')) < order.findIndex(c => c.startsWith('ch-pcard')), 'after the conversation')
      assert.match(order[order.findIndex(c => c.startsWith('ch-pcard')) + 1]!, /^ch-foot/, 'right over the strip and the box')
      assert.equal(view.element.querySelectorAll('.ch-foot .ch-pcard').length, 0)
      src.show(undefined)
      assert.equal(card.hidden, true)
      view.dispose()
    })
  }

  test('a covered line has no row; told again without the cover it takes its place among the later ones', async () => {
    const where = new FakeElement('div')
    page.body.append(where)
    let tell: (l: PairLine[]) => void = () => {}
    const covered: PairLine = { pos: 2, id: 'q', who: 'them', text: 'Qual cor?', ask: true, covered: true }
    const src: PairSource = {
      ...source(false),
      newest: async () => ({ lines: [{ pos: 1, id: 'a', who: 'them', text: 'antes' }, covered, { pos: 3, id: 'b', who: 'them', text: 'depois' }], more: false }),
      onLines: l => { tell = l; return nothing },
    }
    const view = createPairMount(place).mount(where, src)
    await tick(); await tick()
    const seqs = (): string[] => view.element.querySelectorAll('.ch-msg[data-seq]').map(e => e.dataset.seq!)
    assert.deepEqual(seqs(), ['1', '3'])
    const { covered: _, ...shown } = covered
    tell([shown])
    assert.deepEqual(seqs(), ['1', '2', '3'])
    tell([covered])
    assert.deepEqual(seqs(), ['1', '3'])
    view.dispose()
  })

  test('the sheet: in the flow, it shrinks and scrolls in itself, the conversation keeps some room; the app and the phone carry it', () => {
    const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
    const css = read('extensions/channels/renderer/pair-card.css')
    const rule = css.split('\n').find(l => l.startsWith('.ch-pcard {'))!
    for (const want of [/flex: 0 1 auto/, /min-height: 0/, /max-height: \d+%/, /overflow-y: auto/]) assert.match(rule, want)
    assert.doesNotMatch(css, /position: (absolute|fixed|sticky)/)
    assert.match(css, /\.ch-msgs-wrap:has\(~ \.ch-pcard:not\(\[hidden\]\)\) \{ min-height/)
    assert.match(css, /\.ch-pcard-opts \{[^}]*flex-wrap: wrap/)
    assert.match(read('app/renderer/index.html'), /channels\/renderer\/pair-card\.css/)
    assert.match(read('remote/web/build.mjs'), /'pair-card\.css'/)
  })
})
