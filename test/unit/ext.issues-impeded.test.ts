// "O que impede" on the issue's tab (hold-blocks.ts, sections.ts, issue-pane.ts) over the fake DOM and the real client: what is built,
// what stays the same element, what each press asks of the daemon and where the keyboard goes. Colors, widths and the timer's real
// firing are proven in the app.
import { describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { doc, FNode, setupActs, tick, type ActsRig } from './issues-acts-rig.ts'
import { PlanAccordion } from '../../extensions/issues/renderer/plan-view.ts'
import type { PlanLike } from '../../extensions/issues/renderer/sections.ts'
import type { IssueHost } from '../../extensions/issues/renderer/issue-pane.ts'
import type { HoldArgs, IssueDocument } from '../../extensions/issues/schema.ts'
import { PERSON, Scene } from './issues-screen-fixture.ts'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const HOUR = 3_600_000
const iso = (ms: number): string => new Date(ms).toISOString()
const one = (root: FNode, selector: string): FNode => { const e = root.querySelector(selector); assert.ok(e, selector); return e }
const texts = (root: FNode, selector: string): string[] => root.querySelectorAll(selector).map((e) => e.textContent)
const block = (r: ActsRig, key = 'p2'): FNode => { const b = r.el.querySelectorAll('.is-hb').find((e) => e.dataset.hold === key); assert.ok(b, `block ${key}`); return b }
const doing = (root: FNode, hb: string): FNode => { const e = root.querySelectorAll('[data-hb]').find((x) => x.dataset.hb === hb); assert.ok(e, hb); return e }
/** The lines of a block, name and words. */
const lines = (b: FNode): Record<string, string> => { const dt = texts(b, 'dt'), dd = texts(b, 'dd'); return Object.fromEntries(dt.map((t, i) => [t, dd[i]!])) }
/** The keyboard is on this element: ids and not nodes, which are too large to compare. */
const holds = (e: FNode | undefined): boolean => (doc.activeElement as unknown) === e

const blocked = (s: Scene, id: string, h: Partial<HoldArgs>, review = NOW + 4 * HOUR): void => {
  s.item({ ids: [id], state: 'blocked', hold: { reason: 'Falta memória', plan: 'Fecho o que é meu e repito.', wait: { resource: 'memory', free: 6 }, ...h } } as never)
  s.items = { ...s.items, plan: s.items.plan.map((p) => (p.id === id ? { ...p, hold: { ...p.hold!, review: iso(review) } } : p)) }
}
const machine = (review?: number): Scene => { const s = new Scene('x Um\nMedir com cem guias\nEscrever'); blocked(s, 'p2', {}, review); return s }
const asked = (): Scene => {
  const s = new Scene('x Um\nAviso que não rouba o foco\nUsar por um dia')
  s.ask('O aviso some sozinho?')
  blocked(s, 'p2', { reason: 'O aviso some sozinho?', wait: { question: 'q4' } })
  return s
}
const real: Partial<IssueHost> = { mountPlan: (o) => new PlanAccordion(o) as PlanLike }
const setup = (s: Scene, host: Partial<IssueHost> = {}): Promise<ActsRig> => setupActs(s, { host: { ...real, ...host } })

describe('the top of the issue', () => {
  test('the state and the turn; hers is a way to what waits', async () => {
    const r = await setup(asked())
    const line = one(r.el, '.is-line')
    assert.equal(line.hidden, false)
    assert.deepEqual(texts(line, '.is-imp'), ['impedida'])
    const mine = one(line, '[data-mine]')
    assert.equal(mine.textContent, 'espera você')
    mine.fire('click')
    assert.equal(r.row('q4').scrolled.length, 1)
  })

  test('an owner who does not answer: hers, and the way is to what impedes the issue', async () => {
    const s = machine()
    s.items = { ...s.items, plan: s.items.plan.map((p) => (p.id === 'p2' ? { ...p, hold: { ...p.hold!, woke: { why: 'due', at: iso(NOW), n: 2 } } } : p)) }
    const r = await setup(s)
    const mine = one(r.el, '[data-mine]')
    assert.deepEqual([mine.textContent, mine.title.split('\n')[0]], ['espera você', 'ana não respondeu a 2 chamadas'])
    mine.fire('click')
    assert.equal(r.el.querySelectorAll('.is-sec')[0]!.scrolled.length, 1)
  })

  test('another issue: its number opens that issue', async () => {
    const opened: string[] = []
    const s = machine()
    s.items = { ...s.items, plan: s.items.plan.map((p) => (p.id === 'p2' ? { ...p, hold: { ...p.hold!, wait: { issue: 'i_xyz9876', number: 64 } } } : p)) }
    const r = await setup(s, { openIssue: (id) => { opened.push(id) } })
    assert.equal(one(r.el, '.is-turn').textContent, 'espera a #64')
    one(r.el, '[data-turn-issue]').fire('click')
    doing(block(r), 'issue').fire('click')
    assert.deepEqual(opened, ['i_xyz9876', 'i_xyz9876'])
    assert.equal(lines(block(r))['Destrava quando']!.startsWith('a #64 fechar'), true)
  })
})

describe('the section', () => {
  test('comes first, with its head in the light form too, and says since when', async () => {
    const r = await setup(machine())
    assert.equal(r.pane.snapshot().light, true)
    const first = r.el.querySelectorAll('.is-sec')[0]!
    assert.equal(first.dataset.sec, 'hold')
    assert.equal(one(first, '.is-sh-t').textContent, 'O que impede')
    assert.match(one(first, '.is-sum').textContent, /^desde hoje, \d\d:\d\d$/)
    const l = lines(block(r))
    assert.deepEqual(Object.keys(l), ['Segura o passo', 'Quem resolve', 'Destrava quando', 'Rever até'])
    assert.equal(l['Segura o passo'], 'Medir com cem guias')
    assert.equal(l['Quem resolve']!.endsWith('anaFecho o que é meu e repito.'), true, l['Quem resolve'])
    assert.equal(l['Destrava quando'], 'houver 6 GB livresO tether confere a cada 2 minutos.')
    assert.equal(block(r).querySelector('.is-late'), null)
  })

  test('the question is answered there, and is nowhere else on the tab', async () => {
    const s = asked()
    const r = await setup(s)
    assert.deepEqual(r.el.querySelectorAll('.is-sec').map((e) => e.dataset.sec), ['hold', 'vision', 'plan'])
    assert.equal(r.rows().filter((e) => e.dataset.id === 'q4').length, 1)
    assert.equal(block(r).contains(r.row('q4')), true)
    r.row('q4').querySelectorAll('[data-act]').find((e) => e.dataset.act === 'resolve')!.fire('click')
    r.push('q4', 'some sozinho')
    r.daemon.handler = () => { r.daemon.emit(s.resolve('q4', 'some sozinho')); return { acted: true } }
    r.press(r.input('q4'), 'Enter')
    await tick()
    assert.deepEqual(r.daemon.named('resolve').map((c) => [c.args.item, c.args.answer]), [['q4', 'some sozinho']])
    assert.deepEqual(r.said, ['O tether acorda ana com a sua resposta'])
    // Still impeded, with the turn on the owner, and the answer in sight with the way back.
    assert.equal(one(r.el, '.is-imp').textContent, 'impedida')
    assert.equal(one(r.el, '.is-turn').textContent, 'espera ana')
    assert.equal(one(r.row('q4'), '.is-yr').textContent, 'Você respondeu:some sozinho')
    assert.equal(lines(block(r))['Destrava quando'], undefined)
    assert.equal(holds(one(block(r), '.is-ih')), true)
    r.daemon.handler = () => ({ acted: true })
    r.row('q4').querySelectorAll('[data-act]').find((e) => e.dataset.act === 'undo')!.fire('click')
    await tick()
    assert.deepEqual(r.daemon.named('resolve').at(-1)!.args, { issue: 'i_abc1234', item: 'q4', reopen: true })
  })

  test('an event while she types changes nothing of the field, even when its question starts to hold a step', async () => {
    const s = new Scene('x Um\nDois\nTrês')
    s.ask('Qual?')
    const r = await setup(s)
    r.row('q4').querySelectorAll('[data-act]').find((e) => e.dataset.act === 'resolve')!.fire('click')
    r.push('q4', 'metade da')
    const field = r.input('q4')
    field.focus()
    const e = s.item({ ids: ['p2'], state: 'blocked', hold: { reason: 'Qual?', plan: 'sigo', wait: { question: 'q4' } } } as never)
    r.daemon.emit(e)
    await tick()
    assert.equal(block(r).contains(field), true)
    assert.deepEqual([r.input('q4') === field, field.value, holds(field)], [true, 'metade da', true])
    const row = r.row('q4')
    r.daemon.emit(s.item({ ids: ['p3'], state: 'done' } as never))
    await tick()
    assert.deepEqual([r.row('q4') === row, r.input('q4') === field, holds(field)], [true, true, true])
  })

  test('the step leads to the block and the block to the step, and the keyboard goes along', async () => {
    const r = await setup(machine())
    const see = one(r.el, '.pa-see')
    assert.equal(see.textContent, 'espera a máquina')
    see.fire('click')
    const line = (): FNode => one(block(r), '.is-ih')
    assert.equal(holds(line()), true)
    assert.equal(block(r).scrolled.length, 1)
    one(block(r), '[data-go]').fire('click')
    const row = r.el.querySelectorAll('[data-key]').find((e) => e.dataset.key === 'p2')!
    assert.equal(holds(row), true)
    // Folded, the way opens it.
    const head = r.el.querySelectorAll('.is-sh').find((e) => e.dataset.sec === 'hold')!
    head.fire('click')
    assert.equal(block(r).parent!.hidden, true)
    one(r.el, '.pa-see').fire('click')
    assert.equal(block(r).parent!.hidden, false)
    assert.equal(holds(line()), true)
    // The block alone, folded by its own line, too.
    one(block(r), '.is-ih').fire('click')
    assert.equal(block(r).classList.contains('shut'), true)
    one(r.el, '.pa-see').fire('click')
    assert.equal(block(r).classList.contains('shut'), false)
  })

  test('freed, the section goes, and a keyboard that was in it goes to the tab', async () => {
    const s = machine()
    const r = await setup(s)
    doing(block(r), 'due').focus()
    r.daemon.emit(s.item({ ids: ['p2'], state: 'doing' } as never))
    await tick()
    assert.equal(r.el.querySelector('.is-hb'), null)
    assert.equal(r.el.querySelector('.is-imp'), null)
    assert.equal(r.el.querySelector('.pa-see'), null)
  })
})

describe('the deadline', () => {
  test('the menu says the current one, and another is asked with only the deadline', async () => {
    const s = machine()
    const r = await setup(s)
    doing(block(r), 'due').fire('click')
    const rows = r.menus.at(-1)!.rows
    assert.deepEqual(rows[0], { heading: 'Rever até quando?' })
    assert.equal(r.menuIds().at(-1), 'issues.due-pick')
    r.menuRow('issues.due-tomorrow').run()
    await tick()
    const call = r.daemon.named('item').at(-1)!.args as { ids: string[]; hold: { review: string } }
    assert.deepEqual([call.ids, Object.keys(call.hold)], [['p2'], ['review']])
    assert.ok(Date.parse(call.hold.review) > NOW)
    assert.match(r.said.at(-1)!, /^Prazo novo: amanhã, 10:00$/)
    // The daemon takes it by her: the only thing of the plan that is hers to change.
    const e = s.item({ ids: call.ids, hold: call.hold } as never, PERSON)
    assert.equal(e.items!.length > 0, true)
  })

  test('the current one asks for nothing', async () => {
    const d = new Date(NOW)
    const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 10).getTime()
    const r = await setup(machine(tomorrow))
    doing(block(r), 'due').fire('click')
    assert.equal(r.menuRow('issues.due-tomorrow').hint, 'é o de agora')
    r.menuRow('issues.due-tomorrow').run()
    await tick()
    assert.equal(r.daemon.named('item').length, 0)
  })

  test('another moment: the field stays through an event, a past one is refused in words, Esc gives it up', async () => {
    const s = machine()
    const r = await setup(s)
    const open = (): FNode => { doing(block(r), 'due').fire('click'); r.menuRow('issues.due-pick').run(); return one(block(r), 'input') }
    const field = open()
    assert.deepEqual([field.type, field.attrs.get('aria-label'), holds(field)], ['datetime-local', 'Novo prazo', true])
    field.value = '2020-01-01T10:00'
    r.press(field, 'Enter')
    assert.equal(one(block(r), '.is-ne').textContent, 'Escolha um dia e uma hora que ainda não passaram')
    assert.equal(r.daemon.named('item').length, 0)
    r.daemon.emit(s.item({ ids: ['p3'], text: 'Escrever o que mudou' } as never))
    await tick()
    assert.deepEqual([one(block(r), 'input') === field, field.value, holds(field)], [true, '2020-01-01T10:00', true])
    r.press(field, 'Escape')
    assert.equal(block(r).querySelector('input'), null)
    assert.equal(holds(doing(block(r), 'due')), true)
    // And refused by the daemon, the field stays with the reason.
    const again = open()
    r.daemon.handler = () => { throw Object.assign(new Error('O prazo não foi aceito.'), { code: 'bad-hold' }) }
    doing(block(r), 'save').fire('click')
    await tick()
    assert.equal(one(block(r), 'input') === again, true)
    assert.equal(one(block(r), '.is-ne').textContent.length > 0, true)
  })

  test('passed: the notice, and the way to talk to the owner', async () => {
    const told: { id: string; item: string | undefined }[] = []
    const r = await setup(machine(NOW - 30 * 60_000), { askAgent: (_i, agent, item) => { told.push({ id: agent.id, item }); return true } })
    assert.match(one(block(r), '.is-late').textContent, /^O prazo venceu hoje às \d\d:30, e o impedimento ainda não foi revisto\.Falar com ana$/)
    assert.match(lines(block(r))['Rever até']!, /^venceu hoje, \d\d:30Mudar o prazo$/)
    assert.equal(one(r.el, '.is-turn').dataset.turn, 'alarm')
    doing(block(r), 'talk').fire('click')
    assert.deepEqual(told, [{ id: 'a1', item: 'p2' }])
  })

  test('it passes with the tab out of sight: shown again, it says so', async () => {
    let now = NOW
    const r = await setup(machine(NOW + HOUR), { now: () => now })
    assert.equal(block(r).querySelector('.is-late'), null)
    const kept = block(r)
    r.show(false)
    now = NOW + 2 * HOUR
    r.show(true)
    assert.ok(block(r).querySelector('.is-late'))
    assert.equal(block(r) === kept, true)
    assert.equal(one(r.el, '.is-turn').dataset.turn, 'alarm')
    r.pane.dispose()
  })
})

describe('what no event tells is read again', () => {
  const MIN = 60_000
  /** The tab over `s` with the time in the test's hands; `extra` is what the clock of the daemon says at each reading. */
  async function timed(t: TestContext, s: Scene, extra: () => Partial<IssueDocument>) {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let now = NOW
    const plain = s.document.bind(s)
    s.document = () => ({ ...plain(), ...extra() })
    const r = await setup(s, { now: () => now })
    t.after(() => { r.pane.dispose() })
    let reads = 0
    const readOnce = r.client.readOnce.bind(r.client)
    r.client.readOnce = (ref) => { reads++; return readOnce(ref) }
    const pass = async (ms: number): Promise<void> => { now += ms; t.mock.timers.tick(ms); await tick(); await tick() }
    return { r, pass, reads: () => reads, now: () => now }
  }
  const until = (r: ActsRig): string => lines(block(r))['Destrava quando']!

  test('a check: shortly after each is due, only in sight; the block and its other lines stay the same elements', async (t) => {
    let check = { resource: 'memory' as const, at: iso(NOW), free: 3 }
    const { r, pass, reads, now } = await timed(t, machine(), () => ({ checks: [check] }))
    const words = until(r), kept = block(r), title = one(r.el, '.is-line'), go = one(kept, '[data-go]')
    assert.match(words, /com 3 GB livres\.$/)
    go.focus()
    await pass(2 * MIN)
    assert.equal(reads(), 0, 'not before the check had time to end')
    check = { ...check, at: iso(now()), free: 4 }
    await pass(6000)
    assert.equal(reads(), 1)
    assert.match(until(r), /com 4 GB livres\.$/)
    assert.deepEqual([block(r) === kept, one(r.el, '.is-line') === title, one(block(r), '[data-go]') === go, holds(go)], [true, true, true, true])
    r.show(false)
    await pass(10 * MIN)
    assert.equal(reads(), 1, 'out of sight it reads nothing')
    check = { ...check, at: iso(now()), free: 5 }
    r.show(true)
    await pass(0)
    assert.equal(reads(), 2)
    assert.match(until(r), /com 5 GB livres\.$/)
  })

  test('a check that did not come is asked for once an interval, and a reading that fails changes nothing', async (t) => {
    const { r, pass, reads } = await timed(t, machine(), () => ({ checks: [{ resource: 'memory', at: iso(NOW), free: 3 }] }))
    const words = until(r)
    await pass(2 * MIN + 6000)
    assert.equal(reads(), 1)
    await pass(MIN)
    assert.equal(reads(), 1)
    let failed = 0
    r.client.readOnce = () => { failed++; return Promise.reject(new Error('offline')) }
    await pass(MIN)
    assert.deepEqual([failed, until(r)], [1, words])
    await pass(2 * MIN)
    assert.equal(failed, 2)
  })

  test('the items moved: when the owner is asked is read once for them', async (t) => {
    const s = new Scene('x Um\nMontar\nConferir')
    s.block('p2')
    s.items = { ...s.items, plan: s.items.plan.map((p) => { if (p.id !== 'p2') return p; const { hold: _hold, ...old } = p; return old }) }
    const { r, pass, reads } = await timed(t, s, () => ({ ask: { rev: s.items.rev, at: iso(NOW + 24 * HOUR), calls: 0 } }))
    const solved = (): string => lines(block(r))['Rever até']!
    const hour = /^amanhã, \d\d:\d\dNessa hora o tether pergunta a ana o que houve\.$/
    assert.match(solved(), hour)
    assert.equal(block(r).querySelector('[data-hb="due"]'), null, 'there is no deadline on the record to change')
    await pass(0)
    assert.equal(reads(), 0)
    r.daemon.emit(s.item({ ids: ['p3'], text: 'Conferir tudo' } as never))
    await pass(0)
    await pass(0)
    assert.equal(reads(), 1)
    assert.match(solved(), hour)
  })

  test('the hour to ask passes with the tab open: its line gives way to the note', async (t) => {
    const s = new Scene('x Um\nMontar\nConferir')
    s.block('p2')
    s.items = { ...s.items, plan: s.items.plan.map((p) => { if (p.id !== 'p2') return p; const { hold: _hold, ...old } = p; return old }) }
    const { r, pass } = await timed(t, s, () => ({ ask: { rev: s.items.rev, at: iso(NOW + HOUR), calls: 0 } }))
    assert.equal('Rever até' in lines(block(r)), true)
    await pass(HOUR + 1000)
    assert.equal('Rever até' in lines(block(r)), false)
    assert.match(lines(block(r))['Resolve-se quando']!, /O tether vai perguntar a ana\.$/)
  })
})

describe('"Voltar a planejar"', () => {
  const menuOf = async (s: Scene): Promise<ActsRig> => { const r = await setup(s); one(r.el, '.is-more').fire('click'); return r }

  test('is there for an issue that started with nothing being done, and asks for that alone', async () => {
    const r = await menuOf(machine())
    r.menuRow('issues.replan').run()
    await tick()
    assert.deepEqual(r.daemon.named('set').map((c) => c.args), [{ issue: 'i_abc1234', started: false }])
    assert.deepEqual(r.said, ['A issue voltou a planejar.'])
  })

  test('is not there while a step is being done, nor before it started', async () => {
    assert.equal((await menuOf(new Scene('> Um\nDois'))).menuIds().includes('issues.replan'), false)
    assert.equal((await menuOf(new Scene('Um\nDois'))).menuIds().includes('issues.replan'), false)
  })
})
