// "O que impede" as data (hold-rows.ts) and its place on the screen (view-rules.ts), over documents made by the daemon's own rules.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import type { HoldArgs, IssueDocument, ItemsDoc, Summary } from '../../extensions/issues/schema.ts'
import { awaitedWords, dueChoices, holdViewOf, localField, readField, STOPPED, type HoldLine, type HoldView } from '../../extensions/issues/renderer/hold-rows.ts'
import { firstWaiting, headerOf, layoutOf, propsOf, turnOf, withHolds } from '../../extensions/issues/renderer/view-rules.ts'
import { planRows } from '../../extensions/issues/renderer/plan-rows.ts'
import { PERSON, Scene } from './issues-screen-fixture.ts'

/** A moment of this machine's day: the words are in its clock. */
const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime()
const iso = (ms: number): string => new Date(ms).toISOString()
const NOW = at(23, 14, 30)

/** Blocks a step at `began` for a wait, with the deadline `review`. */
function hold(s: Scene, id: string, h: Partial<HoldArgs>, o: { began?: number; review?: number } = {}): void {
  s.item({ ids: [id], state: 'blocked', hold: { reason: 'Falta o ícone novo da bandeja', plan: 'Quando ficar pronto, ponho no pacote.', wait: { resource: 'internet' }, ...h } } as never)
  s.items = { ...s.items, plan: s.items.plan.map((p) => (p.id === id ? { ...p, hold: { ...p.hold!, at: iso(o.began ?? at(23, 13, 2)), review: iso(o.review ?? at(23, 18)) } } : p)) }
}
/** Rewrites a step as an old file has it. */
const patch = (s: Scene, id: string, by: Partial<ItemsDoc['plan'][number]>): void => { s.items = { ...s.items, plan: s.items.plan.map((p) => { if (p.id !== id) return p; const n = { ...p, ...by }; if ('hold' in by && by.hold === undefined) delete n.hold; return n }) } }

const viewOf = (s: Scene | IssueDocument, now = NOW, awaited?: (id: string) => Summary | undefined): HoldView | undefined => { const d = s instanceof Scene ? s.document() : s; return holdViewOf(d, derivePlan(d.plan), now, awaited) }
const line = <K extends HoldLine['key']>(v: HoldView, key: K, n = 0): Extract<HoldLine, { key: K }> | undefined => v.blocks[n]!.lines.find((l) => l.key === key) as Extract<HoldLine, { key: K }> | undefined

const asked = (): Scene => {
  const s = new Scene('x Um\nAviso que não rouba o foco\nUsar por um dia')
  s.ask('O aviso some sozinho?')
  hold(s, 'p2', { reason: 'O aviso some sozinho?', wait: { question: 'q4' } })
  return s
}

test('a question that holds a step: the block is hers, its text is the question, and the plan leads to it', () => {
  const v = viewOf(asked())!
  assert.deepEqual([v.questions, v.mine, v.since], [['q4'], 1, 'desde hoje, 13:02'])
  const [b] = v.blocks
  assert.deepEqual([b!.key, b!.question, b!.title, b!.text, b!.mine, b!.late], ['p2', 'q4', 'O aviso some sozinho?', undefined, true, undefined])
  assert.deepEqual([line(v, 'step')!.label, line(v, 'step')!.text, line(v, 'step')!.id], ['Segura o passo', 'Aviso que não rouba o foco', 'p2'])
  assert.equal(line(v, 'who')!.you, 'com a resposta acima')
  assert.equal(line(v, 'until')!.before, 'você responder')
  assert.deepEqual([line(v, 'due')!.text, line(v, 'due')!.late, line(v, 'due')!.note], ['hoje, 18:00', false, 'Se nada mudar até lá, o tether acorda ana para rever.'])
  assert.deepEqual(v.marks.get('p2'), { text: 'espera a sua resposta' })
  assert.equal(v.next, at(23, 18))
})

test('answered, the block stays: the turn is the owner\'s, with nothing to wait for but his reading', () => {
  const s = asked()
  s.resolve('q4', 'some sozinho')
  const v = viewOf(s)!
  assert.deepEqual([v.questions, v.mine, v.blocks[0]!.mine], [['q4'], 0, false])
  assert.deepEqual([line(v, 'who')!.agent!.name, line(v, 'who')!.note], ['ana', 'Lê a sua resposta e põe a issue para andar.'])
  assert.equal(line(v, 'until'), undefined)
  assert.equal(line(v, 'due')!.note, undefined)
  assert.equal(v.marks.get('p2')!.text, 'você respondeu')
  const turn = turnOf(s.document(), NOW)!
  assert.deepEqual([turn.icon, turn.words], ['check', 'espera ana'])
})

test('another issue: its number is a way to it, and its line says how it goes', () => {
  const s = new Scene('x Um\nLevar os arquivos')
  hold(s, 'p2', {}, { review: at(24, 10) })
  // The daemon's door writes the other issue as it finds it: its id and its number.
  patch(s, 'p2', { hold: { ...s.items.plan[1]!.hold!, wait: { issue: 'i_xyz9876', number: 64 } } })
  const other = { stage: 'doing', counts: { planned: 0, doing: 1, blocked: 0, done: 2 } } as unknown as Summary
  const v = viewOf(s, NOW, (id) => (id === 'i_xyz9876' ? other : undefined))!
  const until = line(v, 'until')!
  assert.deepEqual([until.label, `${until.before}#${until.issue!.number}${until.after}`, until.note], ['Destrava quando', 'a #64 fechar', 'Agora ela está andando, com 2 de 3 passos feitos.'])
  assert.deepEqual([line(v, 'who')!.agent!.name, line(v, 'who')!.note], ['ana', 'Quando ficar pronto, ponho no pacote.'])
  assert.equal(line(v, 'due')!.text, 'amanhã, 10:00')
  assert.equal(v.marks.get('p2')!.text, 'espera a #64')
  assert.equal(line(viewOf(s)!, 'until')!.note, undefined)
  assert.deepEqual(turnOf(s.document(), NOW)!.issue, { id: 'i_xyz9876', number: 64 })
  assert.equal(awaitedWords({ ...other, stage: 'closed' } as Summary), 'Ela já fechou.')
})

const EVERY = 'O tether confere a cada 2 minutos.'
/** The step p2 as called `n` times. */
const called = (s: Scene, n: number, why: 'issue' | 'resource' | 'due' = 'due', more: object = {}): void => patch(s, 'p2', { hold: { ...s.items.plan[1]!.hold!, woke: { why, at: iso(at(23, 12)), n, ...more } } })

test('the machine: what must be free, how often it is looked at and what the last check found', () => {
  const s = new Scene('x Um\nMedir com cem guias')
  hold(s, 'p2', { wait: { resource: 'memory', free: 6 } })
  const v = viewOf(s)!
  assert.deepEqual([line(v, 'until')!.before, line(v, 'until')!.note, v.look], ['houver 6 GB livres', EVERY, at(23, 13, 4) + 6000])
  assert.equal(v.marks.get('p2')!.text, 'espera a máquina')
  assert.equal(turnOf(s.document(), NOW)!.icon, 'memory')
  const seen = viewOf({ ...s.document(), checks: [{ resource: 'disk', at: iso(NOW), free: 90 }, { resource: 'memory', at: iso(at(23, 14, 28)), free: 3 }] })!
  assert.deepEqual([line(seen, 'until')!.note, seen.look], [`${EVERY} A última vez foi às 14:28, com 3 GB livres.`, at(23, 14, 30) + 6000])
  const old = viewOf({ ...s.document(), checks: [{ resource: 'memory', at: iso(at(22, 9)), free: 3 }] })!
  assert.equal(line(old, 'until')!.note, `${EVERY} A última vez foi ontem às 09:00, com 3 GB livres.`)
  called(s, 1, 'resource', { free: 7.04 })
  const came = viewOf(s)!
  assert.deepEqual([line(came, 'until')!.note, came.look], ['Coube: 7 GB livres.', undefined], 'found, it is not looked at any more')
})

test('the internet: the last check says whether there was any; paused, nothing is looked at', () => {
  const s = new Scene('x Um\nBaixar')
  hold(s, 'p2', { wait: { resource: 'internet' } })
  const note = (up: boolean) => line(viewOf({ ...s.document(), checks: [{ resource: 'internet', at: iso(at(23, 14, 28)), up }] })!, 'until')!.note
  assert.deepEqual([note(false), note(true)], [`${EVERY} A última vez foi às 14:28, sem internet.`, `${EVERY} A última vez foi às 14:28, com internet.`])
  s.issue = { ...s.issue, pause: { kind: 'suspended', by: 'user', byName: 'Guga', at: iso(NOW) } } as never
  const v = viewOf(s)
  assert.deepEqual([v?.look, v && line(v, 'until')!.note], [undefined, undefined])
})

test('nothing on the record: when the tether asks the owner, that it did, and how many times; an answer of other items says nothing', () => {
  const s = new Scene('x Um\nMontar as páginas')
  s.block('p2')
  patch(s, 'p2', { hold: undefined, updated: iso(at(23, 13, 2)) })
  const doc = s.document()
  const says = (day: number, calls: number, rev = doc.rev): [string | undefined, number | undefined, true | undefined] => {
    const v = viewOf({ ...doc, ask: { rev, at: iso(at(day, 13, 2)), calls } })!
    return [line(v, 'until')!.note, v.next, v.unasked]
  }
  assert.deepEqual(says(24, 0), [undefined, at(24, 13, 2), undefined])
  const due = (day: number) => line(viewOf({ ...doc, ask: { rev: doc.rev, at: iso(at(day, 13, 2)), calls: 0 } })!, 'due')
  assert.deepEqual(due(24), { key: 'due', label: 'Rever até', text: 'amanhã, 13:02', late: false, note: 'Nessa hora o tether pergunta a ana o que houve.' })
  assert.equal(due(23), undefined, 'the hour passed: the line gives way to the note')
  assert.deepEqual(says(23, 0), ['O tether vai perguntar a ana.', undefined, undefined])
  assert.deepEqual(says(23, 1), ['O tether perguntou a ana hoje às 13:02, e ainda não houve resposta.', undefined, undefined])
  assert.deepEqual(says(23, 2)[0], 'O tether já perguntou a ana 2 vezes, a última hoje às 13:02, e ainda não houve resposta.')
  assert.deepEqual(says(24, 0, doc.rev + 1), [undefined, undefined, true])
})

test('the owner was called for the deadline: what the tether did, and that nobody answered', () => {
  const s = new Scene('x Um\nLevar os arquivos')
  hold(s, 'p2', {}, { review: at(23, 12) })
  const late = (now = NOW) => viewOf(s, now)!.blocks[0]!.late?.text
  called(s, 1)
  assert.equal(late(), 'O prazo venceu hoje às 12:00. O tether acordou ana para rever, e ainda não houve resposta.')
  called(s, 2)
  assert.equal(late(), 'O prazo venceu hoje às 12:00. O tether já chamou ana 2 vezes, e ainda não houve resposta.')
  assert.equal(late(at(23, 11)), 'O tether já chamou ana 2 vezes, e ainda não houve resposta.', 'called for the event, before the deadline')
  called(s, 1, 'due', { nobody: true })
  assert.equal(late(), 'O prazo venceu hoje às 12:00, e o impedimento ainda não foi revisto.')
})

test('with no reason: an old blocked step says so, with no deadline', () => {
  const s = new Scene('x Um\nMontar as páginas\nConferir')
  s.block('p2')
  patch(s, 'p2', { hold: undefined, updated: iso(at(23, 13, 10)) })
  const v = viewOf(s)!
  assert.deepEqual([v.blocks[0]!.title, v.blocks[0]!.text], ['Sem motivo', 'O trabalho parou hoje às 13:10, e ninguém escreveu o que houve.'])
  assert.deepEqual([line(v, 'until')!.label, line(v, 'until')!.before, line(v, 'due')], ['Resolve-se quando', 'ana responder ao tether', undefined])
  assert.equal(v.marks.get('p2')!.text, 'sem motivo escrito')
  patch(s, 'p2', { why: 'falta a fonte' })
  const old = viewOf(s)!
  assert.deepEqual([old.blocks[0]!.title, old.blocks[0]!.text, old.marks.get('p2')!.text], ['falta a fonte', undefined, 'ver o que impede'])
})

test('an issue that stopped with nothing on the record: one block, at the step it would go back to', () => {
  const s = new Scene('x Um\nMontar as páginas\nConferir')
  s.issue = { ...s.issue, started: iso(at(23, 9)) }
  s.items = { ...s.items, plan: s.items.plan.map((p) => ({ ...p, updated: iso(at(23, 13, 10)) })) }
  const v = viewOf(s)!
  assert.deepEqual([v.blocks.map((b) => b.key), v.blocks[0]!.step, v.since], [[STOPPED], 'p2', 'desde hoje, 13:10'])
  assert.equal(line(v, 'step')!.label, 'Parou no passo')
  assert.deepEqual(v.marks.get('p2'), { text: 'sem motivo escrito', word: 'parou aqui' })
  // The plan's row: planned by its state, and said to be where it stopped.
  const row = planRows(derivePlan(s.items.plan), {}, false, new Set(), v.marks).rows.find((r) => r.key === 'p2')!
  assert.ok(row.kind === 'task')
  assert.deepEqual([row.state, row.word, row.mark], ['planned', 'parou aqui', 'sem motivo escrito'])
})

test('what is said elsewhere has no block: a question that holds nothing, a delivery to check, the pause, planning and closed', () => {
  const started = (s: Scene): Scene => { s.issue = { ...s.issue, started: iso(at(23, 9)) }; return s }
  const q = started(new Scene('Um\nDois')); q.ask('E agora?')
  const d = started(new Scene('Um\nDois')); d.deliverables({ text: 'planta' }); d.deliver('d3')
  const p = started(new Scene('Um\nDois')); p.issue = { ...p.issue, pause: { kind: 'suspended', by: 'a1', byName: 'ana', at: iso(NOW) } } as never
  for (const [name, s] of Object.entries({ q, d, p, plan: new Scene('Um') })) assert.equal(viewOf(s), undefined, name)
  assert.equal(turnOf(d.document(), NOW)!.icon, 'you')
  const closed = asked()
  assert.equal(viewOf({ ...closed.document(), summary: { ...closed.document().summary, closedAt: iso(NOW) } }), undefined)
})

test('several: the person\'s first, then the nearest deadline; and what still waits for her never reads as late', () => {
  const s = new Scene('A\nB\nC')
  s.ask('Qual?')
  hold(s, 'p1', { reason: 'um' }, { review: at(24, 10) })
  hold(s, 'p2', { reason: 'dois' }, { review: at(23, 12) })
  hold(s, 'p3', { reason: 'Qual?', wait: { question: 'q4' } }, { review: at(23, 11), began: at(22, 9) })
  const v = viewOf(s)!
  assert.deepEqual(v.blocks.map((b) => b.key), ['p3', 'p2', 'p1'])
  assert.deepEqual(v.blocks.map((b) => b.late !== undefined), [false, true, false])
  assert.deepEqual([v.since, v.next], ['desde ontem, 09:00', at(24, 10)])
})

test('the deadline passed: the notice names who to talk to, and the line says when', () => {
  const s = new Scene('x Um\nLevar os arquivos')
  hold(s, 'p2', {}, { review: at(23, 12) })
  const v = viewOf(s)!
  assert.deepEqual(v.blocks[0]!.late, { text: 'O prazo venceu hoje às 12:00, e o impedimento ainda não foi revisto.', owner: { id: 'a1', name: 'ana' } })
  assert.deepEqual([line(v, 'due')!.text, line(v, 'due')!.late, line(v, 'due')!.note], ['venceu hoje, 12:00', true, undefined])
  assert.deepEqual([turnOf(s.document(), NOW)!.icon, v.next], ['alarm', undefined])
  assert.equal(viewOf(s, at(23, 11))!.blocks[0]!.late, undefined)
  assert.equal(line(viewOf(s, at(30, 9))!, 'due')!.text, 'venceu em 23 dez, 12:00')
})

test('the section comes first and takes its question from "Precisa de você"', () => {
  const s = asked()
  const doc = s.document()
  const only = withHolds(layoutOf(doc), doc, viewOf(doc))
  assert.deepEqual(only.sections.map((x) => x.key), ['hold', 'plan'])
  assert.deepEqual([only.sections[0]!.title, only.sections[0]!.count, only.sections[0]!.summary], ['O que impede', 1, 'desde hoje, 13:02'])
  s.ask('E a cor?')
  const two = s.document()
  const layout = withHolds(layoutOf(two, undefined, false), two, viewOf(two))
  const needs = layout.sections.find((x) => x.key === 'needs')!
  assert.deepEqual([layout.sections[0]!.key, needs.count, needs.groups.flatMap((g) => g.ids)], ['hold', 1, ['q5']])
  const none = new Scene('Um').document()
  const plain = layoutOf(none)
  assert.equal(withHolds(plain, none, undefined), plain)
})

test('the top: the state and the turn in both forms, and beside them only what the turn does not say', () => {
  const s = asked()
  const doc = s.document()
  for (const light of [true, false]) {
    const h = headerOf(doc, NOW, light)
    assert.deepEqual([h.turn!.icon, h.turn!.words, h.parts], ['you', 'espera você', []])
  }
  assert.equal(propsOf(doc.summary).find((p) => p.key === 'state')!.main, false)
  assert.equal(propsOf(new Scene('Um').document().summary).find((p) => p.key === 'state')!.main, true)
  // Another question came first, and it is the one that impedes that she is taken to.
  const t = new Scene('x Um\nDois')
  t.ask('Primeira?'); t.ask('Segunda?')
  hold(t, 'p2', { reason: 'Segunda?', wait: { question: 'q4' } })
  assert.equal(firstWaiting(t.document()), 'q4')
  // The machine holds it and a question of hers is open: the turn is not hers, and "com você" stays.
  const m = new Scene('x Um\nDois'); m.ask('E a cor?'); hold(m, 'p2', {})
  assert.deepEqual(headerOf(m.document(), NOW, false).parts.map((p) => p.kind), ['with-you'])
})

test('for an agent: the question waits for him, by name, and nothing here is hers', () => {
  const s = new Scene('x Um\nDois', { to: { id: 'k2', name: 'kai' } })
  s.ask('Qual?')
  hold(s, 'p2', { reason: 'Qual?', wait: { question: 'q3' } })
  const v = viewOf(s)!
  assert.deepEqual([v.mine, line(v, 'who')!.agent!.name, line(v, 'until')!.before, v.marks.get('p2')!.text], [0, 'kai', 'kai responder', 'espera a resposta de kai'])
  assert.equal(PERSON.id, 'user')
})

test('the deadlines of the menu: an hour from now, tonight, tomorrow and Monday, none past and none twice', () => {
  const labels = (now: number, review = at(23, 18)): string[] => dueChoices(now, iso(review)).map((c) => `${c.id}:${c.label}${c.current ? '*' : ''}`)
  assert.deepEqual(labels(NOW), ['hour:Hoje, 15:30', 'evening:Hoje, 18:00*', 'tomorrow:Amanhã, 10:00', 'monday:Segunda, 28 dez, 10:00'])
  // After 18:00 there is no tonight; on a Sunday tomorrow is that Monday.
  assert.deepEqual(labels(at(27, 19)), ['hour:Hoje, 20:00', 'tomorrow:Amanhã, 10:00'])
  // On a Monday it is the next one.
  assert.deepEqual(labels(at(28, 9)).at(-1), 'monday:Segunda, 4 jan 2027, 10:00')
  assert.deepEqual(labels(at(23, 17)).map((l) => l.split(':')[0]), ['hour', 'tomorrow', 'monday'])
})

test('the field of another moment: one that passed, or beyond the 30 days, is refused in words', () => {
  assert.deepEqual(readField(localField(at(24, 9)), NOW), { at: iso(at(24, 9)) })
  assert.deepEqual(readField('', NOW), { refusal: 'Escolha um dia e uma hora que ainda não passaram' })
  assert.deepEqual(readField(localField(at(23, 14)), NOW), { refusal: 'Escolha um dia e uma hora que ainda não passaram' })
  assert.deepEqual(readField(localField(NOW + 40 * 86_400_000), NOW), { refusal: 'Escolha um prazo de até 30 dias' })
})
