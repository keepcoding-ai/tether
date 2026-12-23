// The expanded card of the kanban: how much of the plan has gone, with the numbers and words of the issue's screen.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildCard, cardPlan, cardSig, cardView, planWords } from '../../extensions/boards/renderer/card.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { FakeElement, page } from './support/channel-dom.ts'

Object.assign(globalThis, { document: page })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })

const NOW = new Date(2026, 11, 22, 15).getTime()
const sum = (o: Partial<Summary> = {}): Summary => ({
  id: 'i_aaaaaaa', number: 16, title: 'Telas de entrada', stage: 'doing', owner: 's_a', ownerName: 'Nilo', to: 'user', toName: 'Você',
  openedBy: 's_a', openedByName: 'Nilo', tags: ['visual', 'busca'], created: '2026-12-01T10:00:00.000Z', updated: new Date(2026, 11, 22, 9).toISOString(),
  withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
})
const el = (s: Summary): FakeElement => buildCard(cardView(s, NOW)) as unknown as FakeElement

describe('the compact card', () => {
  const compact = (s: Summary): FakeElement => buildCard(cardView(s, NOW, undefined, false, true)) as unknown as FakeElement
  const full = sum({ now: 'medir a troca', milestones: { done: 3, doing: 1, blocked: 0, all: 7 } })
  const parts = (c: FakeElement): string => c.children.map((x) => x.className.trim() || x.tagName).join()

  test('no tags; the number and the bar stay in the foot', () => {
    const c = compact(full)
    assert.equal(parts(c), 'H4,bd-cn,bd-cf')
    assert.equal(c.querySelector('.bd-ctg'), null)
    assert.equal(c.querySelector('.pa-n')!.textContent, '3/7')
    assert.equal(c.querySelector('.pa-bar') !== null, true)
    assert.equal(parts(el(full)), 'H4,bd-cn,bd-cf', 'the expanded card is as it was')
    assert.equal(el(full).querySelector('.bd-ctg') !== null, true)
  })
  test('what waits for the person takes the place of "now"', () => {
    const waiting = { ...full, questions: 2 }
    assert.equal(parts(compact(waiting)), 'H4,bd-cm,bd-cf')
    assert.equal(parts(el(waiting)), 'H4,bd-cm,bd-cn,bd-cf')
  })
  test('the signature changes on a flip', () => {
    assert.notEqual(cardSig(cardView(full, NOW)), cardSig(cardView(full, NOW, undefined, false, true)))
  })
})

describe('an impeded issue on the card', () => {
  const at = (h: number, m = 0, day = 22): string => new Date(2026, 11, day, h, m).toISOString()
  type Hold = NonNullable<Summary['hold']>
  const held = (hold: Partial<Hold>, o: Partial<Summary> = {}): Summary =>
    sum({ stage: 'impeded', tags: [], hold: { item: 'p2', text: 'O passo', reason: 'Falta o ícone novo da bandeja', turn: 'owner', review: at(18), ...hold }, ...o })
  const draw = (s: Summary, compact = false, now = NOW): FakeElement => buildCard(cardView(s, now, undefined, false, compact)) as unknown as FakeElement
  const parts = (c: FakeElement): string => c.children.map((x) => x.className.trim() || x.tagName).join()
  const turn = (c: FakeElement): string => { const t = c.querySelector('.bd-tu')!; return `${t.className}|${t.querySelector('.tu')!.textContent}` }
  const ISSUE = { turn: 'issue', issue: 'i_other64', number: 64 } as const

  test('whose turn it is, then why: the person, another issue, the machine, the owner with nothing on the record', () => {
    const you = held({ turn: 'you', question: 'q2', reason: 'Some sozinho?' }, { questions: 1, withYou: 1 })
    const cases: [Summary, string, string, string?][] = [
      [you, 'bd-tu you|espera você', 'Some sozinho?'],
      [held(ISSUE), 'bd-tu issue|espera a #64', 'Falta o ícone novo da bandeja'],
      [held({ turn: 'machine', resource: 'memory' }), 'bd-tu machine|espera a máquina', 'Sem memória: confere a cada 2 min', 'Sem memória'],
      [sum({ stage: 'impeded', tags: [] }), 'bd-tu owner|espera Nilo', 'Sem motivo: o tether vai perguntar', 'Sem motivo'],
    ]
    for (const [s, says, why, short = why] of cases) {
      const full = draw(s), small = draw(s, true)
      assert.equal(parts(full), `H4,${says.split('|')[0]},bd-why,bd-cf`, says)
      assert.equal(turn(full), says)
      assert.equal(full.querySelector('.bd-why')!.textContent, why)
      assert.equal(parts(small), `H4,${says.split('|')[0]},bd-cf`, `${says}, compact`)
      assert.equal(small.querySelector('.wy')!.textContent, short)
    }
    assert.equal(draw(you).querySelector('.bd-dotm') !== null, true, 'the orange dot')
    assert.equal(draw(held(ISSUE)).querySelector('.bd-dotm'), null)
  })

  test('the number of the awaited issue opens that issue, not the card\'s', () => {
    const link = draw(held(ISSUE)).querySelector('.bd-go')!
    assert.deepEqual([link.tagName, link.textContent, link.dataset.act, link.dataset.issue, link.getAttribute('aria-label')], ['BUTTON', '#64', 'issue', 'i_other64', 'abrir a issue 64'])
  })

  test('the deadline passed: the owner\'s turn, in full and in short, and the card is another one', () => {
    const s = held({ ...ISSUE, review: at(16) })
    const after = NOW + 3_600_000
    assert.equal(turn(draw(s, false, after)), 'bd-tu owner|espera Nilo')
    assert.equal(draw(s, false, after).querySelector('.bd-why')!.textContent, 'O prazo de revisão venceu às 16:00')
    assert.equal(draw(s, true, after).querySelector('.wy')!.textContent, 'Prazo vencido')
    assert.notEqual(cardSig(cardView(s, NOW)), cardSig(cardView(s, after)))
    assert.equal(cardSig(cardView(s, NOW)), cardSig(cardView(s, NOW + 60_000)))
  })

  test('called and silent: the person\'s turn in orange, in full and in short; a question of hers is still said', () => {
    const s = held({ ...ISSUE, review: at(12), calls: 2 }, { questions: 1, withYou: 1 })
    assert.equal(turn(draw(s)), 'bd-tu you|espera você')
    assert.equal(draw(s).querySelector('.bd-why')!.textContent, 'Nilo foi chamado 2 vezes e não respondeu')
    assert.equal(draw(s, true).querySelector('.wy')!.textContent, 'Nilo não respondeu')
    assert.equal(cardView(s, NOW).waits, '1 pergunta')
    assert.equal(turn(draw(held({ ...ISSUE, calls: 1, came: true }))), 'bd-tu owner|espera Nilo')
    assert.equal(draw(held({ ...ISSUE, calls: 1, came: true })).querySelector('.bd-why')!.textContent, 'A #64 fechou')
  })

  test('what waits for the person besides the turn keeps its orange line', () => {
    const waits = (s: Summary): string | undefined => cardView(s, NOW).waits
    assert.equal(waits(held({ turn: 'machine', resource: 'disk' }, { delivered: 1, withYou: 1 })), '1 entrega')
    assert.equal(waits(held({ turn: 'you', question: 'q2' }, { questions: 2, withYou: 2 })), '2 perguntas')
    assert.equal(waits(sum({ stage: 'impeded', delivered: 2, withYou: 2 })), undefined, 'the turn says the deliveries')
    assert.equal(cardView(sum({ stage: 'impeded', delivered: 2, withYou: 2 }), NOW).turn!.reason, '2 entregas para conferir')
  })

  test('a step impeded while another goes on: "1 impedido" at the end of what goes on, with its reason in the tip', () => {
    const s = held({}, { stage: 'doing', now: 'medir', counts: { planned: 0, doing: 1, blocked: 1, done: 0, parked: 0 } })
    for (const compact of [false, true]) {
      const c = draw(s, compact)
      assert.equal(parts(c), 'H4,bd-cn sd,bd-cf')
      const mark = c.querySelector('.bd-mk')!
      assert.deepEqual([mark.textContent, mark.title], ['1 impedido', 'O passo: Falta o ícone novo da bandeja'])
    }
    assert.equal(draw({ ...s, counts: { ...s.counts, blocked: 0 } }).querySelector('.bd-mk'), null)
  })
})

describe('the plan on the card', () => {
  test('with milestones: the bar and "3/7", between the owner and the tags, said in words', () => {
    const s = sum({ milestones: { done: 3, doing: 1, blocked: 1, all: 7 }, counts: { planned: 20, doing: 2, blocked: 4, done: 9, parked: 1 } })
    assert.deepEqual(cardView(s, NOW).plan, { done: 3, doing: 1, blocked: 1, all: 7, ms: true })
    const foot = el(s).querySelector('.bd-cf')!
    assert.deepEqual(foot.children.map((c) => c.className || c.tagName), ['bd-who', 'bd-pl', 'bd-ctg', 'TIME'])
    const plan = foot.querySelector('.bd-pl')!
    assert.equal(plan.textContent, '3/7')
    assert.equal(plan.title, '3 de 7 marcos feitos, 1 impedido')
    assert.equal(plan.getAttribute('aria-label'), '3 de 7 marcos feitos, 1 impedido')
    assert.equal(plan.getAttribute('role'), 'img')
    assert.deepEqual(plan.querySelectorAll('i').map((i) => `${i.className}:${Math.round(parseFloat(String(i.style.width)))}`), ['done:43', 'doing:14', 'blocked:14'])
  })
  test('without milestones: only the number, from the leaves, parked ones left out', () => {
    const s = sum({ counts: { planned: 2, doing: 1, blocked: 1, done: 3, parked: 5 } })
    const plan = el(s).querySelector('.bd-pl')!
    assert.equal(plan.textContent, '3/7')
    assert.equal(plan.querySelector('.pa-bar'), null)
    assert.equal(plan.title, '3 de 7 feitos')
  })
  test('the words for one', () => {
    assert.equal(planWords(cardPlan(sum({ milestones: { done: 0, doing: 0, blocked: 0, all: 1 } }))), '0 de 1 marco feito')
    assert.equal(planWords(cardPlan(sum({ counts: { planned: 1, doing: 0, blocked: 0, done: 0, parked: 0 } }))), '0 de 1 feito')
  })
  test('no plan: nothing', () => {
    assert.equal(el(sum()).querySelector('.bd-pl'), null)
  })
  test('the blocked line counts what the number counts', () => {
    const counts = { planned: 0, doing: 0, blocked: 4, done: 0, parked: 0 }
    assert.deepEqual(cardView(sum({ counts }), NOW).now, { kind: 'blocked', text: '4 impedidos' })
    assert.deepEqual(cardView(sum({ counts, milestones: { done: 0, doing: 0, blocked: 1, all: 2 } }), NOW).now, { kind: 'blocked', text: '1 impedido' })
    assert.equal(cardView(sum({ counts, milestones: { done: 0, doing: 2, blocked: 0, all: 2 } }), NOW).now, undefined)
  })
  test('the signature changes when the plan changes', () => {
    const a = sum({ milestones: { done: 3, doing: 1, blocked: 0, all: 7 } })
    const b = sum({ milestones: { done: 4, doing: 0, blocked: 0, all: 7 } })
    assert.notEqual(cardSig(cardView(a, NOW)), cardSig(cardView(b, NOW)))
  })
})
