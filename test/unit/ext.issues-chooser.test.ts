// The `+` of the issues extension (renderer/chooser.ts): the rows and their order, creating with and without an agent beside, an
// answer that arrives late for an old text, leaving the dialog, and the daemon's absence. The chooser's own feed and
// row filter are the app's real ones, so what is proven is what the person would see.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { chooserRows } from '../../app/renderer/chooser-rules.ts'
import { SourceFeed } from '../../app/renderer/chooser-feed.ts'
import { scopeItems, sourceItemOf, type ChooserScope } from '../../app/renderer/chooser-types.ts'
import type { ChooserSourceItem } from '../../app/renderer/chooser-types.ts'
import { IssueRequestError, type IssueListPage, type ListArgs } from '../../extensions/issues/renderer/client.ts'
import { createRow, issueChooser, issueRow, neighbourAgent, numberOf, orderIssues, refusalWords, ROWS_MAX, type ChooserHost } from '../../extensions/issues/renderer/chooser.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { Scene } from './issues-screen-fixture.ts'

const base = new Scene('a').document().summary
const sum = (id: string, over: Partial<Summary> = {}): Summary => ({ ...base, id, number: Number(id.replace(/\D/g, '')) || 1, title: `Issue ${id}`, ...over })

function gate<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

class Host implements ChooserHost {
  lists: ListArgs[] = []
  created: unknown[] = []
  revealed: string[] = []
  open = new Set<string>()
  issues: Summary[] = []
  failList: Error | undefined
  leaves = false
  typed = ''
  agents = new Map<string, string>()
  group: string[] = []
  gates: Promise<unknown> | undefined
  async list(args: ListArgs): Promise<IssueListPage> {
    this.lists.push(args)
    if (this.gates) await this.gates
    if (this.failList) throw this.failList
    const rows = this.issues.filter((s) => (!args.with_you || s.withYou > 0) && (!args.text || s.title.toLowerCase().includes(args.text.toLowerCase())))
    return { issues: rows.slice(0, args.limit ?? 50), total: rows.length, counts: { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }, broken: 0 }
  }
  /** The dialog: what it was opened with; the person writes `typed` when it came with no title, or leaves. */
  async create(title: string | undefined, owner: string | undefined): Promise<{ id: string; number: number; title: string } | undefined> {
    this.created.push({ ...(title === undefined ? {} : { title }), ...(owner === undefined ? {} : { owner }) })
    return this.leaves ? undefined : { id: 'i_new1', number: 1, title: title ?? this.typed }
  }
  agentOf(id: string): string | undefined { return this.agents.get(id) }
  groupOf(): readonly string[] { return this.group }
  reveal(id: string): boolean { if (!this.open.has(id)) return false; this.revealed.push(id); return true }
  picked: string | undefined
  async pickIssue(): Promise<string | undefined> { return this.picked }
  now(): number { return Date.parse('2026-12-12T12:00:00Z') }
}

const place = (reference?: string) => ({ cwd: '', ...(reference ? { reference } : {}) })
const source = (h: Host) => issueChooser(h, () => undefined)
const rowsOf = async (h: Host, q: string): Promise<ChooserSourceItem[]> => [...(await source(h).items(q))]

describe('rows and order', () => {
  test('with text: "Criar issue: <typed>" is primary and first; without: "Nova issue…", not primary', async () => {
    const h = new Host()
    const withText = await rowsOf(h, '  trocar   ícone ')
    assert.equal(withText[0]!.name, 'Criar issue: trocar ícone')
    assert.equal(withText[0]!.primary, true)
    const none = await rowsOf(h, '')
    assert.equal(none[0]!.name, 'Nova issue…')
    assert.equal(none[0]!.primary, undefined)
    assert.deepEqual(createRow('x').keywords?.includes('x'), true)
  })

  test('the issues waiting for the person come first, then the others; each with owner and state in English; at most 50; searched in the daemon', async () => {
    const h = new Host()
    h.issues = [
      sum('i_1', { withYou: 0, stage: 'doing', ownerName: 'knot' }),
      sum('i_2', { withYou: 2, stage: 'presenting', ownerName: 'ana' }),
      { ...sum('i_3', { withYou: 0, stage: 'planning' }), ownerName: undefined } as unknown as Summary,
    ]
    const rows = await rowsOf(h, '')
    assert.deepEqual(rows.slice(1).map((r) => r.id), ['i_2', 'i_1', 'i_3'])
    assert.equal(rows[1]!.hint, 'ana · apresentando')
    assert.equal(rows[1]!.badge, '2')
    assert.equal(rows[2]!.hint, 'knot · andando')
    assert.equal(rows[3]!.hint, 'sem dono · planejando')
    await rowsOf(h, 'issue')
    assert.ok(h.lists.some((a) => a.text === 'issue' && a.with_you === true), 'the waiting ones are searched in the daemon with the text')
    assert.ok(h.lists.some((a) => a.text === 'issue' && a.with_you === undefined), 'and the others')
  })

  test('fifty rows at most, the waiting ones kept', () => {
    const waiting = Array.from({ length: 3 }, (_, n) => sum(`i_w${n}`, { withYou: 1 }))
    const rest = Array.from({ length: 80 }, (_, n) => sum(`i_r${n}`))
    const out = orderIssues(waiting, [...waiting, ...rest])
    assert.equal(out.length, ROWS_MAX)
    assert.deepEqual(out.slice(0, 3).map((s) => s.id), ['i_w0', 'i_w1', 'i_w2'])
    assert.equal(new Set(out.map((s) => s.id)).size, ROWS_MAX, 'no issue twice')
  })

  test('through the chooser\'s own filter: an issue the daemon found by body, not by title, stays; the create row stays; a title that starts with the text goes first', async () => {
    const h = new Host()
    h.list = async () => ({ issues: [sum('i_1', { title: 'Seletor de guia' }), sum('i_2', { title: 'Paleta com prefixos' })], total: 2, counts: { planning: 0, impeded: 0, doing: 2, presenting: 0, closed: 0 }, broken: 0 })
    const items = [...await source(h).items('paleta')].map((r) => sourceItemOf('issue', r))
    const shown = chooserRows(items, 'paleta', []).flatMap((r) => (r.kind === 'item' ? [r.item.name] : []))
    assert.deepEqual(shown, ['#2 Paleta com prefixos', 'Criar issue: paleta', '#1 Seletor de guia'])
  })
})

describe('by number', () => {
  class Numbered extends Host {
    asked16: number[] = []
    async byNumber(n: number): Promise<readonly Summary[]> { this.asked16.push(n); return n === 16 ? [sum('i_16', { title: 'Ligar a faixa', stage: 'closed' })] : [] }
  }
  const channels = ['regencia', 'sala-16', '2026'].map((name) => sourceItemOf('channel', { id: name, name: `#${name}`, hint: '', icon: 'x', section: { label: 'Canais', icon: 'x' } }))
  const shown = async (scope: ChooserScope, q: string, h: Host = new Numbered()): Promise<string[]> => {
    h.issues = [sum('i_7', { title: 'Meta 16' }), sum('i_160', { title: 'Meta 16 de novo' })]
    const items = [...channels, ...(await source(h).items(q)).map((r) => sourceItemOf('issue', r))]
    return chooserRows(scopeItems(items, scope, q), q, []).flatMap((r) => (r.kind === 'item' ? [r.item.name] : []))
  }

  test('numberOf: digits alone, with or without the #', () => {
    assert.deepEqual(['16', '#16', '16 x', '#reg', '', '0', '##16'].map(numberOf), [16, 16, undefined, undefined, undefined, undefined, undefined])
  })

  test('"#16" and "16" bring the issue 16 first, a closed one too, and once', async () => {
    for (const q of ['16', '#16']) {
      const rows = await shown('all', q)
      assert.equal(rows[0], '#16 Ligar a faixa', q)
      assert.equal(rows.filter((n) => n === '#16 Ligar a faixa').length, 1)
    }
    assert.equal((await shown('issue', '16'))[0], '#16 Ligar a faixa')
  })

  test('in Canais (#): a number shows the issue first, then the channels; a name shows only channels; no such issue, only channels', async () => {
    assert.deepEqual(await shown('channel', '16'), ['#16 Ligar a faixa', '#sala-16'])
    assert.deepEqual(await shown('channel', 'reg'), ['#regencia'])
    assert.deepEqual(await shown('channel', '2026'), ['#2026'])
  })

  test('a number of two issues: both come first, with the state and when each was created, and each opens its own', async () => {
    const h = new Numbered()
    h.byNumber = async () => [sum('i_16a', { number: 16, title: 'De cá', created: '2026-12-11T10:15:00.000Z' }), sum('i_16b', { number: 16, title: 'De lá', stage: 'closed', created: '2026-12-12T09:00:00.000Z' })]
    h.issues = [sum('i_16a', { number: 16, title: 'De cá' })]
    const rows = (await rowsOf(h, '#16')).slice(0, 2)
    assert.deepEqual(rows.map((r) => r.name), ['#16 De cá', '#16 De lá'])
    assert.match(rows[0]!.hint!, / · criada ontem, \d\d:15$/)
    assert.match(rows[1]!.hint!, /encerrada · criada hoje, \d\d:00$/)
    assert.equal((await source(h).open!('i_16b', place()) as { options: { id: string } }).options.id, 'issue:i_16b')
    assert.equal((await rowsOf(h, '#16')).filter((r) => r.id === 'i_16a').length, 1)
  })

  test('a text that is no number asks nothing by number', async () => {
    const h = new Numbered()
    await shown('all', 'meta 16', h)
    assert.deepEqual(h.asked16, [])
  })
})

describe('creating', () => {
  test('typing makes the title; no agent beside: no owner; the tab opens at the place given', async () => {
    const h = new Host()
    const r = await source(h).open!('new:Trocar o ícone', place('p1')) as { options: { id: string; title: string; params: unknown } }
    assert.deepEqual(h.created, [{ title: 'Trocar o ícone' }])
    assert.equal(r.options.id, 'issue:i_new1')
    assert.equal(r.options.title, '#1 Trocar o ícone')
    assert.deepEqual(r.options.params, { issueId: 'i_new1' })
  })

  test('the agent of the pane beside owns it; an empty "+" tab looks at the tab before it, then after it', async () => {
    const h = new Host()
    h.agents.set('a1', 'slot-a1')
    await source(h).open!('new:um', place('a1'))
    h.group = ['n1', 'a1', 'empty']
    await source(h).open!('new:dois', place('empty'))
    h.group = ['empty', 'a1']
    await source(h).open!('new:tres', place('empty'))
    h.group = ['n1', 'empty', 'n2']
    await source(h).open!('new:quatro', place('empty'))
    assert.deepEqual(h.created, [{ title: 'um', owner: 'slot-a1' }, { title: 'dois', owner: 'slot-a1' }, { title: 'tres', owner: 'slot-a1' }, { title: 'quatro' }])
    assert.equal(neighbourAgent(undefined, [], () => 'x'), undefined)
    assert.equal(neighbourAgent('gone', ['a'], () => undefined), undefined)
  })

  test('"Nova issue…" opens the dialog empty, the typed row with the title in, both with the agent beside; leaving opens nothing', async () => {
    const h = new Host()
    h.agents.set('a1', 'slot-a1')
    h.typed = 'Um nome'
    const r = await source(h).open!('new', place('a1')) as { options: { title: string } }
    assert.deepEqual(h.created, [{ owner: 'slot-a1' }])
    assert.equal(r.options.title, '#1 Um nome')
    const g = new Host()
    g.leaves = true
    assert.equal(await source(g).open!('new', place()), undefined, 'the chooser stays as it was')
    assert.equal(await source(g).open!('new:um', place()), undefined)
    assert.deepEqual(g.created, [{}, { title: 'um' }])
  })
})

describe('opening an existing issue', () => {
  test('an issue with a tab open is brought forward; another opens a tab at the place', async () => {
    const h = new Host()
    h.open.add('i_1')
    assert.deepEqual(await source(h).open!('i_1', place()), { done: true })
    assert.deepEqual(h.revealed, ['i_1'])
    const r = await issueChooser(h, () => '#2 Seletor').open!('i_2', place()) as { options: { id: string; title: string } }
    assert.equal(r.options.id, 'issue:i_2')
    assert.equal(r.options.title, '#2 Seletor')
  })
})

describe('the feed: stale answers, the daemon away', () => {
  const entry = (h: Host) => [{ scope: 'issue' as const, source: source(h) }]
  const harness = () => {
    const timers: (() => void)[] = []
    const settled: number[] = []
    const feed = new SourceFeed({ settle: () => { settled.push(1) }, schedule: (fn) => timers.push(fn) as unknown as number, cancel: () => {} })
    return { feed, timers, settled, fire: () => { const t = timers.splice(0); for (const f of t) f() } }
  }
  const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

  test('an old text\'s late answer never replaces the new one', async () => {
    const h = new Host()
    const entries = entry(h)
    const { feed, fire } = harness()
    const slow = gate<void>()
    h.gates = slow.promise
    feed.read(entries, 'ab')
    fire()
    h.gates = undefined
    feed.read(entries, 'abc')
    fire()
    await tick()
    slow.resolve()
    await tick()
    const names = feed.read(entries, 'abc').map((i) => i.name)
    assert.equal(names[0], 'Criar issue: abc')
    assert.equal(names.includes('Criar issue: ab'), false)
  })

  test('the daemon away: the create row stays, plus a row that says why; opening it names the cause and the next step', async () => {
    const h = new Host()
    h.failList = new IssueRequestError('list', undefined, 'offline', 'Não consegui ler a lista de issues: sem conexão com o tetherd.', true)
    const src = source(h)
    const rows = [...(await src.items('x'))]
    assert.equal(rows[0]!.name, 'Criar issue: x')
    assert.equal(rows[1]!.id, 'unavailable')
    assert.match(rows[1]!.hint, /sem conexão com o tetherd/)
    const out = await src.open!('unavailable', place()) as { error: string }
    assert.match(out.error, /sem conexão com o tetherd/)
    assert.match(out.error, /Confira o tetherd/)
  })
})

describe('the words of a refusal', () => {
  test('the cause ends with a full stop before the rest, without doubling one it already has', () => {
    assert.equal(refusalWords(new Error('refused: no access to the request create')), 'refused: no access to the request create. Nada foi criado; o que você digitou continua no campo.')
    for (const end of ['.', '!', '?', '…']) assert.ok(refusalWords(new Error(`falhou${end}`)).startsWith(`falhou${end} Nada`))
    assert.ok(refusalWords('sem rede').startsWith('sem rede. Nada'))
  })
})
