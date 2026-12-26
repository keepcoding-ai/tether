// `issue#N` and the issue or item links in a channel's speech, as a quote with live state (renderer/quote-rules.ts, speech-quote.ts).
// Fakes only: the fake DOM of the issue tab's tests, a client that counts its readings, an environment where the test says what is in
// view and what left the page. What is proven: what is read and when (per issue, only in view, again on the issue's event), what is
// drawn, the not-found case and the click's act. The real IntersectionObserver is proven only in the app.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { doc as fakeDoc, FNode } from './issues-pane-rig.ts'
import { issueUrl } from '../../app/shared/tether-url.ts'
import { cardView, findIssueTokens, quoteRef, quoteView } from '../../extensions/issues/renderer/quote-rules.ts'
import { MOST_QUOTED, SpeechQuotes, type QuoteClient, type SpeechEnv } from '../../extensions/issues/renderer/speech-quote.ts'
import type { IssueDocument, PlanItem, Question, Summary } from '../../extensions/issues/schema.ts'

const at = '2026-12-12T10:00:00.000Z'
const common = { why: undefined, at, by: 'a1', byName: 'ana', updated: at }
const summary = (o: Partial<Summary> = {}): Summary => ({
  id: 'i_abc1234', number: 12, title: 'Ligar a faixa ao canal', stage: 'doing', to: 'user', toName: 'Você', openedBy: 'user', openedByName: 'Você', tags: [],
  created: at, updated: at, withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
})
const leaf = (id: string, text: string, state: PlanItem['state'], parent?: string): PlanItem => ({ id, text, state, ...(parent ? { parent } : {}), ...common } as PlanItem)
const docOf = (o: Partial<IssueDocument> = {}): IssueDocument => ({
  summary: summary(), description: '', rev: 1, questions: [], yours: [], deliverables: [],
  plan: [leaf('p1', 'Marco um', 'planned'), leaf('p2', 'Escrever o teste', 'doing', 'p1')], ...o,
})

class Rig {
  reads: Array<string | number> = []
  docs = new Map<string | number, IssueDocument>()
  failWith: { code: string } | undefined
  seenListeners = new Set<(id: string, s: Summary | undefined) => void>()
  opened: Array<[string, string | undefined]> = []
  view = new Map<FNode, (v: boolean) => void>()
  gone = new Set<FNode>()
  watching = 0
  client: QuoteClient = {
    read: async (ref) => {
      this.reads.push(ref)
      if (this.failWith) throw Object.assign(new Error('falhou'), this.failWith)
      if (this.twins.length > 0 && ref === this.twins[0]!.number) throw Object.assign(new Error('duas'), { code: 'ambiguous' })
      const d = this.docs.get(ref)
      if (!d) throw Object.assign(new Error(`issue ${ref} não existe`), { code: 'no-issue' })
      return d
    },
    sameNumber: async () => this.twins,
    activity: async (issue) => { this.activityReads.push(issue); return this.lines },
    resolve: async (issue, item, answer) => { this.resolved.push([issue, item, answer]); if (this.failWith) throw Object.assign(new Error('falhou'), this.failWith); return { acted: true } },
    onSeen: (l) => { this.seenListeners.add(l); return { dispose: () => { this.seenListeners.delete(l) } } },
  }
  resolved: Array<[string, string, string | undefined]> = []
  activityReads: string[] = []
  twins: Summary[] = []
  asked: Array<[number, string[]]> = []
  lines: Array<{ act: string; item?: string; text: string }> = []
  draft: string | undefined
  said: string[] = []
  /** The slots that share their line with words. */
  inLine = new Set<FNode>()
  env: SpeechEnv = {
    alone: (el) => !this.inLine.has(el as unknown as FNode),
    check: () => fakeDoc.createElement('i') as unknown as Node,
    icon: (name) => { const i = fakeDoc.createElement('i'); i.dataset.icon = name; return i as unknown as Node },
    make: (tag) => fakeDoc.createElement(tag) as unknown as HTMLElement,
    watch: (el, cb) => { this.view.set(el as unknown as FNode, cb); this.watching++; return { dispose: () => { this.view.delete(el as unknown as FNode); this.watching-- } } },
    live: (el) => !this.gone.has(el as unknown as FNode),
  }
  quotes = new SpeechQuotes(this.client, this.env, { open: (i, item) => { this.opened.push([i, item]) }, draft: () => this.draft, which: (n, list) => { this.asked.push([n, list.map((s) => s.id)]) }, say: (t) => { this.said.push(t) } })
  slot(token: string): FNode {
    const s = fakeDoc.createElement('span')
    assert.equal(this.quotes.draw(token, s as unknown as HTMLElement), true, `${token} é de issue`)
    return s
  }
  see(s: FNode, visible = true): void { this.view.get(s)!(visible) }
  event(id: string, s?: Summary): void { for (const l of [...this.seenListeners]) l(id, s) }
}
const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const text = (n: FNode): string => n.textContent

describe('a number that two issues have', () => {
  const two = (): Summary[] => [summary({ id: 'i_aaaaaaa', number: 16, title: 'De cá' }), summary({ id: 'i_bbbbbbb', number: 16, title: 'De lá', stage: 'closed' })]

  test('"#16" and "issue#16" are a button that says so and asks which; an event of either reads again', async () => {
    const r = new Rig()
    r.twins = two()
    const [bare, named] = [r.slot('#16'), r.slot('issue#16')]
    r.see(bare); r.see(named)
    await tick()
    for (const s of [bare, named]) {
      assert.equal(text(s), '#162 issues com este número')
      assert.equal(s.children[0]!.title, '#16 De cá\n#16 De lá\nEscolher qual abrir')
    }
    assert.deepEqual(r.reads, [16], 'one reading for both')
    bare.children[0]!.fire('click')
    assert.deepEqual([r.asked, r.opened], [[[16, ['i_aaaaaaa', 'i_bbbbbbb']]], []])
    r.twins = [r.twins[0]!, { ...r.twins[1]!, title: 'Outro nome' }]
    r.event('i_bbbbbbb', r.twins[1])
    await tick()
    assert.match(bare.children[0]!.title, /Outro nome/)
  })

  test('the second one arriving later turns the card into the question', async () => {
    const r = new Rig()
    r.docs.set(16, docOf({ summary: two()[0]! }))
    const s = r.slot('#16')
    r.see(s)
    await tick()
    assert.match(text(s), /De cá/)
    r.twins = two()
    r.event('i_bbbbbbb', r.twins[1])
    await tick()
    assert.match(text(s), /2 issues com este número/)
  })
})

describe('the token and the link', () => {
  test('finds issue#N as a whole word only', () => {
    const t = 'veja issue#12, xissue#3 e issue#7x, issue#0 e (issue#45).'
    assert.deepEqual(findIssueTokens(t).map((r) => t.slice(r.start, r.end)), ['issue#12', 'issue#0', 'issue#45'])
    assert.deepEqual(findIssueTokens('sem nada'), [])
  })

  test('#N: what is an issue and what is not', () => {
    const found = (t: string): string[] => findIssueTokens(t).map((r) => t.slice(r.start, r.end))
    const yes: Array<[string, string[]]> = [
      ['#16', ['#16']], ['veja a #16', ['#16']], ['(#16)', ['#16']], ['#16, e depois', ['#16']], ['foi a #16.', ['#16']], ['#16: pronto', ['#16']], ['#16?', ['#16']],
      ['#4 e #24', ['#4', '#24']], ['#4,#24', ['#4', '#24']], ['issue:#16', ['#16']], ['“#16”', ['#16']], ['#16 - #17', ['#16', '#17']], ['issue#3 e #4', ['issue#3', '#4']], ['a issue #16\n#17', ['#16', '#17']],
    ]
    for (const [t, want] of yes) assert.deepEqual(found(t), want, t)
    const no = [
      'sem nada', '#regencia', '#', '# 16', 'relay#170', 'tether-dev#285', 'a_#16', '##16', '#16a', '#16-b', '#16_b', '#16#2', '#16.5', '#0', '#016', '#1234567890',
      'https://x/y#16', 'https://x/#16', 'tether://channel/x#16', 'C:/x/y.ts#16', '?a=#16', '&#16;', 'x.#16', '@#16', '-#16', 'C:\\x\\#16',
    ]
    for (const t of no) assert.deepEqual(found(t), [], t)
  })

  test('reads a number, a link with an item and a link without; refuses what is not an issue', () => {
    assert.deepEqual(quoteRef('issue#12'), { key: '#12', ref: 12, fromLink: false })
    assert.deepEqual(quoteRef('#12'), { key: '#12', ref: 12, fromLink: false, bare: true }, 'the same key: one reading for the two ways to write it')
    assert.equal(quoteRef('issue#0'), undefined)
    assert.equal(quoteRef('#regencia'), undefined)
    assert.deepEqual(quoteRef('tether://issue/i_abc1234?item=p3'), { key: 'i_abc1234', ref: 'i_abc1234', item: 'p3', fromLink: true })
    assert.deepEqual(quoteRef('tether://issue/i_abc1234'), { key: 'i_abc1234', ref: 'i_abc1234', fromLink: true })
    assert.equal(quoteRef('tether://issue/xyz'), undefined, 'not an issue id')
    assert.equal(quoteRef('tether://issue/i_abc1234?item=zz'), undefined, 'not an item id')
    assert.equal(quoteRef('https://example.com/issue#12'), undefined)
    assert.equal(quoteRef('tether://tab/x'), undefined)
  })

  test('the words: the issue says title and stage; an item says its text and state (a group by its leaves)', () => {
    const d = docOf({ questions: [{ id: 'q1', text: 'Qual canal?', state: 'open', ...common } as never], yours: [{ id: 'y1', text: 'Conferir', done: true, ...common } as never] })
    assert.deepEqual(quoteView(d), { head: '#12', text: 'Ligar a faixa ao canal', state: 'andando', tip: 'Ligar a faixa ao canal' })
    assert.deepEqual(quoteView(d, 'p2'), { head: '#12 · p2', text: 'Escrever o teste', state: 'fazendo', tip: 'Escrever o teste' })
    assert.equal(quoteView(d, 'p1')?.state, 'fazendo', 'the milestone shows what its leaf does')
    assert.equal(quoteView(d, 'q1')?.state, 'aberta')
    assert.equal(quoteView(d, 'y1')?.state, 'feita')
    assert.equal(quoteView(d, 'p9'), undefined)
  })
})

const fullDoc = (): IssueDocument => docOf({
  description: '## Visão\n\nAnotar sem perder.\n\n- v1: Abro de qualquer guia\n',
  questions: [{ id: 'q1', text: 'Qual canal?', state: 'open', ...common } as never, { id: 'q2', text: 'Qual cor?', state: 'answered', answer: 'azul', ...common } as never],
  plan: [leaf('p1', 'Marco um', 'planned'), leaf('p2', 'Escrever o teste', 'doing', 'p1'), leaf('p3', 'Subir', 'blocked')],
  deliverables: [{ id: 'd1', text: 'O cartão', state: 'delivered', ...common } as never, { id: 'd2', text: 'A lista', state: 'approved', ...common } as never, { id: 'd3', text: 'O menu', state: 'returned', ...common } as never, { id: 'd4', text: 'A barra', state: 'planned', ...common } as never],
  yours: [{ id: 'y1', text: 'Conferir', done: true, ...common } as never, { id: 'y2', text: 'Testar', done: false, ...common } as never],
  workflow: [{ id: 'r1', text: 'Teste antes de entregar', ...common } as never],
  dev: [{ id: 'dev1', text: 'Pulei o teste', ...common } as never],
  attachments: [{ name: 'tela.png', size: 1, at }, { name: 'notas.xyz', size: 1, at }],
})

describe('the card', () => {
  const card = (item?: string, old?: string) => { const v = cardView(fullDoc(), item, old)!; return [v.part, v.text, v.state, v.tone ?? '', v.icon ?? '', v.gone ? 'gone' : ''] }
  test('the issue itself: its title and its moment, no part', () => {
    assert.deepEqual(card(), ['', 'Ligar a faixa ao canal', 'andando', 'good', '', ''])
    assert.equal(cardView(fullDoc())!.title, 'Ligar a faixa ao canal')
  })
  test('each kind: the part, the words and the state of now in the drawing\'s words', () => {
    assert.deepEqual(card('q1'), ['Precisa de você', 'Qual canal?', 'em aberto', '', '', ''])
    assert.deepEqual(card('q2'), ['Precisa de você', 'Qual cor?', 'respondida', '', '', ''])
    assert.deepEqual(card('p2'), ['Plano', 'Escrever o teste', 'fazendo', 'good', 'doing', ''])
    assert.deepEqual(card('p1'), ['Plano', 'Marco um', 'fazendo', 'good', 'doing', ''], 'a milestone by its leaves')
    assert.deepEqual(card('p3'), ['Plano', 'Subir', 'impedido', 'warn', 'blocked', ''])
    assert.deepEqual(['d1', 'd2', 'd3', 'd4'].map((d) => card(d)[2]), ['espera aval', 'aprovada', 'devolvida', 'por entregar'])
    assert.equal(card('d1')[0], 'Entregáveis')
    assert.deepEqual([card('y1').slice(0, 3), card('y2')[2]], [['Suas tarefas', 'Conferir', 'feita'], 'por fazer'])
    assert.deepEqual(card('r1').slice(0, 3), ['Workflow', 'Teste antes de entregar', 'regra'])
    assert.deepEqual(card('dev1').slice(0, 3), ['Workflow', 'Pulei o teste', 'desvio'])
    assert.deepEqual(card('file:tela.png').slice(0, 3), ['Anexos', 'tela.png', 'imagem'])
    assert.ok(card('file:tela.png')[4] !== '', 'the file has its icon')
    assert.equal(card('file:notas.xyz')[2], 'arquivo')
    assert.deepEqual(card('v1').slice(0, 3), ['Visão', 'Abro de qualquer guia', 'sem entrega'])
  })
  test('the words are cut, the tip has them all', () => {
    const long = 'palavra '.repeat(30).trim()
    const v = cardView(docOf({ yours: [{ id: 'y1', text: long, done: false, ...common } as never] }), 'y1')!
    assert.ok(v.text.endsWith('…') && v.text.length <= 90)
    assert.equal(v.tip, long)
  })
  test('an item no longer in the issue: its part, the old words or "Item retirado", and "não está mais na issue"', () => {
    assert.deepEqual(card('p9', 'Escrever a doc'), ['Plano', 'Escrever a doc', 'não está mais na issue', '', '', 'gone'])
    assert.deepEqual(card('q9'), ['Precisa de você', 'Item retirado', 'não está mais na issue', '', '', 'gone'])
    assert.deepEqual(card('file:sumiu.pdf').slice(0, 2), ['Anexos', 'Item retirado'])
  })
})

describe('the live quote', () => {
  test('nothing is read until the quote is in view; two quotes of one issue share one reading', async () => {
    const r = new Rig()
    r.docs.set(12, docOf())
    const a = r.slot('issue#12'), b = r.slot('issue#12')
    assert.equal(text(a), 'issue#12', 'a plain token first')
    await tick()
    assert.deepEqual(r.reads, [], 'out of view: no reading')
    r.see(a); r.see(b)
    await tick()
    assert.deepEqual(r.reads, [12], 'one reading for both')
    assert.equal(text(a), '#12Ligar a faixa ao canalandando', 'the issue: its title and its moment')
    assert.equal(text(a), text(b))
  })

  test('an event drops the reading: the quote in view reads again and shows the new state; the one out of view pays when it returns', async () => {
    const r = new Rig()
    r.docs.set(12, docOf())
    const shown = r.slot('issue#12'), away = r.slot('issue#12')
    r.see(shown); r.see(away); await tick()
    r.see(away, false)
    r.docs.set(12, docOf({ summary: summary({ stage: 'presenting', title: 'Faixa ligada' }) }))
    r.event('i_abc1234', summary({ stage: 'presenting' }))
    await tick()
    assert.deepEqual(r.reads, [12, 12], 'one new reading, for the one in view')
    assert.match(text(shown), /Faixa ligada.*apresentando/)
    assert.match(text(away), /Ligar a faixa ao canal.*andando/, 'out of view it keeps what it had')
    r.see(away)
    await tick()
    assert.deepEqual(r.reads, [12, 12], 'back in view: the cache answers, no third reading')
    assert.match(text(away), /Faixa ligada.*apresentando/)
  })

  test('an event of another issue costs nothing, and none is heard while no quote is alive', async () => {
    const r = new Rig()
    assert.equal(r.quotes.listening, false)
    r.docs.set(12, docOf())
    const a = r.slot('issue#12')
    assert.equal(r.quotes.listening, true)
    r.see(a); await tick()
    r.event('i_other99', summary({ id: 'i_other99', number: 3 }))
    await tick()
    assert.deepEqual(r.reads, [12])
    r.gone.add(a); r.see(a, false)
    assert.equal(r.quotes.alive, 0, 'a slot that left the page is let go')
    assert.equal(r.quotes.listening, false, 'and the last one gives the events back')
    assert.equal(r.watching, 0)
  })

  test('an item link shows the item text and state, and follows the item when it changes', async () => {
    const r = new Rig()
    r.docs.set('i_abc1234', docOf())
    const a = r.slot('tether://issue/i_abc1234?item=p2')
    r.see(a); await tick()
    assert.equal(text(a), '#12Ligar a faixa ao canalPlanoEscrever o testefazendo')
    r.docs.set('i_abc1234', docOf({ plan: [leaf('p1', 'Marco um', 'planned'), leaf('p2', 'Escrever o teste', 'done', 'p1')] }))
    r.event('i_abc1234', summary())
    await tick()
    assert.match(text(a), /Escrever o teste.*feito/)
  })

  test('an event during a reading asks for another, so the answer is not older than the event', async () => {
    const r = new Rig()
    r.docs.set(12, docOf())
    const a = r.slot('issue#12')
    r.see(a)
    r.event('i_abc1234', summary()) // the reading is out and the id is not known yet: any event of the issue may be the one
    r.event('i_abc1234', summary({ number: 12 }))
    await tick(); await tick()
    assert.equal(r.reads.length, 2)
    assert.match(text(a), /Ligar a faixa/)
  })

  test('the cache is bounded', async () => {
    const r = new Rig()
    for (let n = 1; n <= MOST_QUOTED + 5; n++) { r.docs.set(n, docOf({ summary: summary({ id: `i_x${n}`, number: n }) })); const s = r.slot(`issue#${n}`); r.see(s); await tick() }
    assert.ok(r.quotes.cached <= MOST_QUOTED, `${r.quotes.cached} kept`)
  })
})

describe('a question cited in a speech', () => {
  const q = (o: Partial<Question> = {}): Question => ({ id: 'q1', text: 'Qual canal?', state: 'open', ...common, ...o }) as Question
  const LINK = 'tether://issue/i_abc1234?item=q1'
  const shown = async (r: Rig, d: IssueDocument, token = LINK, inLine = false): Promise<FNode> => {
    r.docs.set('i_abc1234', d); r.docs.set(12, d)
    const s = r.slot(token)
    if (inLine) r.inLine.add(s)
    r.see(s); await tick()
    return s
  }
  const act = (s: FNode): FNode | null => s.querySelector('.is-quote-do')

  test('while it is open it resolves right there; the event shows with what, whoever resolved it', async () => {
    const r = new Rig()
    const s = await shown(r, docOf({ questions: [q()] }))
    assert.equal(text(act(s)!), 'Marcar como resolvida')
    act(s)!.fire('click', { stopPropagation: () => {} })
    act(s)!.fire('click', { stopPropagation: () => {} })
    await tick()
    assert.deepEqual(r.resolved, [['i_abc1234', 'q1', undefined]], 'once, with no answer when none was written in the issue')
    assert.deepEqual(r.opened, [], 'and the issue does not open')
    r.docs.set('i_abc1234', docOf({ questions: [q({ state: 'resolved', answer: 'o da obra' })] }))
    r.event('i_abc1234', summary()); await tick()
    assert.ok(act(s) === null, 'it is not there')
    assert.equal(text(s.querySelector('.is-quote-done')!), 'resolvida: o da obra')
    r.docs.set('i_abc1234', docOf({ questions: [q({ state: 'resolved' })] }))
    r.event('i_abc1234', summary()); await tick()
    assert.equal(text(s.querySelector('.is-quote-done')!), 'resolvida')
  })

  test('what she left written in the issue\'s field is the answer; a refusal is said and the act comes back', async () => {
    const r = new Rig()
    const s = await shown(r, docOf({ questions: [q()] }))
    r.draft = 'o da obra'
    r.failWith = { code: 'offline' }
    act(s)!.fire('click', { stopPropagation: () => {} }); await tick()
    assert.deepEqual(r.resolved, [['i_abc1234', 'q1', 'o da obra']])
    assert.deepEqual([r.said, (act(s) as unknown as HTMLButtonElement).disabled], [['falhou'], false])
  })

  test('only its citation has the act: not a link among words, not another kind of item, not the issue', async () => {
    const r = new Rig()
    const d = docOf({ questions: [q()] })
    for (const [token, inLine] of [[LINK, true], ['tether://issue/i_abc1234?item=p2', false], ['tether://issue/i_abc1234', false], ['issue#12', false]] as const) {
      const s = await shown(r, d, token, inLine)
      assert.equal(s.dataset.state, 'found', token)
      assert.ok(s.querySelector('.is-quote-acts') === null, token)
    }
  })
})

describe('not found and failures', () => {
  test('an issue that does not exist (by number or link) is a quiet card that opens nothing', async () => {
    const r = new Rig()
    const n = r.slot('issue#99'), l = r.slot('tether://issue/i_zzzzzzz')
    r.see(n); r.see(l); await tick()
    for (const s of [n, l]) {
      assert.equal(text(s), 'Essa issue não existe mais')
      assert.equal(s.dataset.state, 'missing')
      assert.equal(s.querySelectorAll('button').length, 0, 'a quiet card: nothing to open')
    }
  })

  test('a #N with no such issue is plain text, before and after the reading: no mark, one question for all of them; born later, it is a quote', async () => {
    const r = new Rig()
    const slots = Array.from({ length: 30 }, () => r.slot('#99'))
    const before = slots.map((s) => s.children.length)
    for (const s of slots) r.see(s)
    await tick()
    assert.deepEqual(r.reads, [99])
    assert.ok(slots.every((s) => text(s) === '#99' && s.dataset.state === 'plain' && s.querySelectorAll('button, span').length === 0))
    assert.deepEqual(slots.map((s) => s.children.length), before)
    r.docs.set(99, docOf({ summary: summary({ id: 'i_new9999', number: 99 }) }))
    r.event('i_new9999', summary({ id: 'i_new9999', number: 99 }))
    await tick()
    assert.deepEqual(r.reads, [99, 99])
    assert.match(text(slots[0]!), /Ligar a faixa.*andando/)
  })

  test('#12 and issue#12 are one quote: one reading, the same words, live with the issue', async () => {
    const r = new Rig()
    r.docs.set(12, docOf())
    const a = r.slot('#12'), b = r.slot('issue#12')
    assert.equal(text(a), '#12')
    r.see(a); r.see(b); await tick()
    assert.deepEqual(r.reads, [12])
    assert.equal(text(a), text(b))
    r.docs.set(12, docOf({ summary: summary({ stage: 'presenting' }) }))
    r.event('i_abc1234', summary()); await tick()
    assert.match(text(a), /apresentando/)
  })

  test('an item the issue does not hold: the card says "Item retirado" and "não está mais na issue", and still opens the issue', async () => {
    const r = new Rig()
    r.docs.set('i_abc1234', docOf())
    const a = r.slot('tether://issue/i_abc1234?item=p9')
    r.see(a); await tick()
    assert.equal(text(a), '#12Ligar a faixa ao canalPlanoItem retiradonão está mais na issue')
    assert.equal(a.dataset.state, 'gone')
    a.querySelector('button')!.fire('click', { stopPropagation: () => {} })
    assert.deepEqual(r.opened, [['i_abc1234', 'p9']])
  })

  test('a card drawn fresh for an item taken out reads the activity once for the issue and takes the newest removal\'s words', async () => {
    const r = new Rig()
    r.docs.set('i_abc1234', docOf())
    r.lines = [
      { act: 'edit', item: 'p8', text: 'mudou "a" para "b"' },
      { act: 'remove', item: 'p8', text: 'removeu "Escrever a doc" do plano' },
      { act: 'remove', item: 'p8', text: 'removeu "Mais antiga" do plano' },
      { act: 'remove', item: 'q7', text: 'removeu "Qual "canal"?" de perguntas' },
    ]
    const a = r.slot('tether://issue/i_abc1234?item=p8'), b = r.slot('tether://issue/i_abc1234?item=q7'), c = r.slot('tether://issue/i_abc1234?item=y9')
    r.see(a); r.see(b); r.see(c); await tick(); await tick()
    assert.deepEqual(r.activityReads, ['i_abc1234'], 'once for the issue')
    assert.deepEqual([a, b, c].map((s) => text(s.querySelector('.is-cit-q')!)), ['Escrever a doc', 'Qual "canal"?', 'Item retirado'])
    assert.equal(text(a.querySelector('.is-cit-st')!), 'não está mais na issue')
    const d = r.slot('tether://issue/i_abc1234?item=p8')
    r.see(d); await tick()
    assert.equal(text(d.querySelector('.is-cit-q')!), 'Escrever a doc')
    assert.deepEqual(r.activityReads, ['i_abc1234'], 'kept with the document')
    r.event('i_abc1234', summary()); await tick(); await tick()
    assert.deepEqual(r.activityReads, ['i_abc1234', 'i_abc1234'], 'dropped with it on the issue\'s event')
  })

  test('a found item never reads the activity', async () => {
    const r = new Rig()
    r.docs.set('i_abc1234', docOf())
    const a = r.slot('tether://issue/i_abc1234?item=p2')
    r.see(a); await tick()
    assert.deepEqual(r.activityReads, [])
  })

  test('an item taken out while the card is seen keeps the words it showed', async () => {
    const r = new Rig()
    r.docs.set('i_abc1234', docOf())
    const a = r.slot('tether://issue/i_abc1234?item=p2')
    r.see(a); await tick()
    r.docs.set('i_abc1234', docOf({ plan: [leaf('p1', 'Marco um', 'planned')] }))
    r.event('i_abc1234', summary()); await tick()
    assert.equal(text(a.querySelector('.is-cit-q')!), 'Escrever o teste')
    assert.equal(text(a.querySelector('.is-cit-st')!), 'não está mais na issue')
  })

  test('the issue born later: its event turns the mark into a quote', async () => {
    const r = new Rig()
    const a = r.slot('issue#12')
    r.see(a); await tick()
    assert.equal(text(a), 'Essa issue não existe mais')
    r.docs.set(12, docOf())
    r.event('i_abc1234', summary())
    await tick()
    assert.match(text(a), /Ligar a faixa.*andando/)
  })

  test('a failure that is not "does not exist" (offline) shows the plain token with no mark, keeps nothing and asks again when seen again', async () => {
    const r = new Rig()
    r.docs.set(12, docOf())
    r.failWith = { code: 'offline' }
    const a = r.slot('issue#12')
    r.see(a); await tick()
    assert.equal(text(a), 'issue#12')
    assert.equal(r.quotes.cached, 0)
    r.failWith = undefined
    r.see(a, false); r.see(a); await tick()
    assert.deepEqual(r.reads, [12, 12])
    assert.match(text(a), /Ligar a faixa/)
  })

  test('draw leaves what is not an issue to the channel', () => {
    const r = new Rig()
    assert.equal(r.quotes.draw('https://example.com', fakeDoc.createElement('span') as unknown as HTMLElement), false)
    assert.equal(r.quotes.alive, 0)
  })
})

describe('the click', () => {
  const click = (n: FNode): void => { n.querySelector('button')!.fire('click', { stopPropagation: () => {} }) }

  test('an item quote opens the issue at the item; an issue quote opens it without one', async () => {
    const r = new Rig()
    r.docs.set(12, docOf()); r.docs.set('i_abc1234', docOf())
    const issue = r.slot('issue#12'), item = r.slot('tether://issue/i_abc1234?item=p2')
    r.see(issue); r.see(item); await tick()
    click(issue); click(item)
    assert.deepEqual(r.opened, [['i_abc1234', undefined], ['i_abc1234', 'p2']])
  })

  test('before the reading a link already opens (the tab knows the way to the item)', () => {
    const r = new Rig()
    click(r.slot('tether://issue/i_abc1234?item=p2'))
    assert.deepEqual(r.opened, [['i_abc1234', 'p2']])
  })
})

describe('the card in the speech, per kind', () => {
  const shown = async (item?: string): Promise<{ r: Rig; s: FNode }> => {
    const r = new Rig()
    r.docs.set('i_abc1234', fullDoc())
    const s = r.slot(issueUrl('i_abc1234', item))
    r.see(s); await tick()
    return { r, s }
  }
  const part = (s: FNode, cls: string): string => text(s.querySelector(cls)!)
  const ico = (s: FNode, cls: string): string | undefined => s.querySelector(cls)?.querySelector('[data-icon]')?.dataset.icon
  const cases: Array<[string, string, string, string, string]> = [
    // item, part, words, state word, tone
    ['q1', 'Precisa de você', 'Qual canal?', 'em aberto', ''],
    ['q2', 'Precisa de você', 'Qual cor?', 'respondida', ''],
    ['p2', 'Plano', 'Escrever o teste', 'fazendo', 'good'],
    ['p3', 'Plano', 'Subir', 'impedido', 'warn'],
    ['d1', 'Entregáveis', 'O cartão', 'espera aval', ''],
    ['d2', 'Entregáveis', 'A lista', 'aprovada', ''],
    ['d3', 'Entregáveis', 'O menu', 'devolvida', ''],
    ['y1', 'Suas tarefas', 'Conferir', 'feita', ''],
    ['y2', 'Suas tarefas', 'Testar', 'por fazer', ''],
    ['r1', 'Workflow', 'Teste antes de entregar', 'regra', ''],
    ['dev1', 'Workflow', 'Pulei o teste', 'desvio', ''],
    ['file:tela.png', 'Anexos', 'tela.png', 'imagem', ''],
    ['v1', 'Visão', 'Abro de qualquer guia', 'sem entrega', ''],
  ]
  for (const [item, want, words, state, tone] of cases) {
    test(`${item}: title / part, the words, the state of now; the click opens the issue there`, async () => {
      const { r, s } = await shown(item)
      assert.deepEqual([part(s, '.is-cit-ti'), part(s, '.is-cit-pt'), part(s, '.is-cit-q'), part(s, '.is-cit-st'), s.querySelector('.is-cit-st')!.dataset.tone ?? ''],
        ['Ligar a faixa ao canal', want, words, state, tone])
      assert.equal(ico(s, '.is-cit-src'), 'flag')
      assert.equal(part(s, '.is-cit-no'), '#12', 'the number comes before the title')
      assert.equal(s.querySelectorAll('button').length, item === 'q1' ? 2 : 1, 'one button; an open question has its act besides')
      s.querySelector('.is-cit')!.fire('click', { stopPropagation: () => {} })
      assert.deepEqual(r.opened, [['i_abc1234', item]])
    })
  }

  test('the state has its icon: a plan state, a file kind', async () => {
    assert.equal(ico((await shown('p3')).s, '.is-cit-st'), 'blocked')
    assert.ok(ico((await shown('file:tela.png')).s, '.is-cit-st'))
    assert.ok(ico((await shown('q1')).s, '.is-cit-st') === undefined)
  })

  test('the issue itself: flag, title and moment; the click opens the issue', async () => {
    const { r, s } = await shown()
    assert.deepEqual([part(s, '.is-cite-ti'), part(s, '.is-cit-st'), s.querySelector('.is-cit-st')!.dataset.tone], ['Ligar a faixa ao canal', 'andando', 'good'])
    assert.equal(ico(s, '.is-cite'), 'flag')
    assert.equal(part(s, '.is-cit-no'), '#12', 'the number comes before the title')
    s.querySelector('.is-cite')!.fire('click', { stopPropagation: () => {} })
    assert.deepEqual(r.opened, [['i_abc1234', undefined]])
  })

  test('the open question keeps its act under the card; the answered one says with what', async () => {
    assert.equal(text((await shown('q1')).s.querySelector('.is-quote-do')!), 'Marcar como resolvida')
    assert.equal(text((await shown('q2')).s.querySelector('.is-quote-done')!), 'resolvida: azul')
  })
})
