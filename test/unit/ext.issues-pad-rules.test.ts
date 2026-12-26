// The pure rules of the pad "Issues": the moment, the groups and their order, the search terms, the filters and their suggestions, the
// cut of a long group, the words of a row, the closed months and the strip.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Summary } from '../../extensions/issues/schema.ts'
import {
  byStep, heldRow, inList, waitsAgain, waitsForYou, waitAt, plainKey, searchKeyOf, daemonWords, namedNext, numberAsked, numberFirst, placeNamed, stateWord,
  ago, askWords, asksOf, BYS, chipName, contextOf, cutOldest, DAY, groupsOf, highlight, isBlocked, isFiltering, isOpen, momentOf, monthOpen, monthsOf, nowOf, outcomeOf,
  filterEntryOf, filterMenuOf, foldAllTo, parseTerms, passes, rowAt, sayOf, since, sortGroup, topsOf, stateOf, stripOf, stripShows, flipCount, suggest, valueOf, waitedFor, TOP, withoutChips, type Filter, type FilterRow, type Names,
} from '../../extensions/issues/renderer/pad-rules.ts'
import { everyDesk } from '../../extensions/issues/renderer/desk-names.ts'

const NOW = Date.parse('2026-12-12T14:00:00Z')
const iso = (msAgo: number): string => new Date(NOW - msAgo).toISOString()
const counts = { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }

let n = 0
function issue(o: Partial<Summary> = {}): Summary {
  n++
  return {
    id: `i_${n}`, number: n, title: `Issue ${n}`, stage: 'doing', owner: 'a1', ownerName: 'Ana', to: 'user', toName: 'você', openedBy: 'user', openedByName: 'você',
    tags: [], created: iso(9 * DAY), updated: iso(60_000 * 30), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { ...counts }, ...o,
  } as Summary
}
const names: Names & { owner(id: string): string } = { desk: (d) => ({ d1: 'Atrium', d2: 'Tether' })[d ?? ''] ?? '', owner: (id) => ({ a1: 'Ana', a2: 'Beto' })[id] ?? id }

test('the moment: what waits for the person first, then a pause, then days without change, then the stage', () => {
  assert.equal(momentOf(issue({ withYou: 1, questions: 1 }), NOW), 'you')
  assert.equal(momentOf(issue({ withYou: 1, pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY) } }), NOW), 'you')
  assert.equal(momentOf(issue({ pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY), seen: true } }), NOW), 'suspended')
  assert.equal(momentOf(issue({ pause: { kind: 'hibernated', by: 'a1', byName: 'Ana', at: iso(DAY), seen: true } }), NOW), 'hibernated')
  assert.equal(momentOf(issue({ updated: iso(5 * DAY) }), NOW), 'stale')
  assert.equal(momentOf(issue({ updated: iso(5 * DAY - 1000) }), NOW), 'doing')
  assert.equal(momentOf(issue({ stage: 'planning' }), NOW), 'planning')
  assert.equal(momentOf(issue({ stage: 'impeded' }), NOW), 'impeded')
  assert.equal(momentOf(issue({ stage: 'presenting' }), NOW), 'presenting')
})

test('blocked: only when something is blocked and nothing is being done; a pause says its kind first', () => {
  assert.equal(stateOf(issue({ counts: { ...counts, blocked: 1 } })), 'blocked')
  assert.equal(stateOf(issue({ counts: { ...counts, blocked: 1, doing: 1 } })), 'doing')
  assert.equal(isBlocked(issue({ stage: 'planning', counts: { ...counts, blocked: 2 } })), true)
  assert.equal(stateOf(issue({ counts: { ...counts, blocked: 1 }, pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY) } })), 'suspended')
  assert.equal(stateOf(issue({ stage: 'closed' })), 'closed')
  const impeded = issue({ stage: 'impeded', counts: { ...counts, blocked: 1 } })
  assert.deepEqual([stateOf(impeded), stateWord(stateOf(impeded)), isBlocked(impeded)], ['impeded', 'impedida', true])
  assert.equal(isBlocked(issue({ stage: 'impeded' })), true, 'impeded with no blocked step')
  assert.equal(isBlocked(issue({ stage: 'impeded', pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY) } })), false)
  assert.equal(stateWord('blocked'), 'com passo impedido', 'an issue under way with a blocked step does not take the word of the moment')
})

test('a number in the search: "#16" is the issue 16 and nothing else; "16" finds it too, and puts it first; a tag of digits is etiqueta:16', () => {
  assert.deepEqual(parseTerms('#16 #16a etiqueta:16'), [{ k: 'no', w: '16' }, { k: 'tag', w: '16a' }, { k: 'tag', w: '16' }])
  const it = issue({ number: 16, title: 'Faixa' }), other = issue({ number: 160, title: 'Meta 16' }), tagged = issue({ number: 3, title: 'Outra', tags: ['16'] })
  const t = (s: typeof it, q: string): boolean => passes(s, parseTerms(q), [], names)
  assert.deepEqual([it, other, tagged].map((s) => t(s, '#16')), [true, false, false])
  assert.deepEqual([it, other, tagged].map((s) => t(s, '16')), [true, true, true])
  assert.deepEqual([it, other, tagged].map((s) => t(s, 'etiqueta:16')), [false, false, true])
  assert.deepEqual(daemonWords(parseTerms('faixa #16 @ana')), ['faixa', '#16'])
  assert.deepEqual([numberAsked(parseTerms('#16')), numberAsked(parseTerms('16'))], [16, undefined])
  const groups = [{ key: 'a', title: 'a', items: [tagged] }, { key: 'b', title: 'b', items: [other, it] }]
  assert.deepEqual(numberFirst(groups, parseTerms('16')).map((g) => [g.key, g.items.map((s) => s.number)]), [['b', [16, 160]], ['a', [3]]])
  assert.ok(numberFirst(groups, parseTerms('meta')) === groups, 'any other search keeps the order')
})

test('search terms: plain words and the fields; accents and case do not count', () => {
  assert.deepEqual(parseTerms('Ação  #Menu dono:ana @beto mesa:Tether ※Atrium tag:x'), [
    { w: 'acao' }, { k: 'tag', w: 'menu' }, { k: 'owner', w: 'ana' }, { k: 'owner', w: 'beto' }, { k: 'desk', w: 'tether' }, { k: 'desk', w: 'atrium' }, { k: 'tag', w: 'x' },
  ])
  assert.deepEqual(parseTerms('etiqueta:x'), [{ k: 'tag', w: 'x' }], 'the Portuguese word names the field too')
  assert.deepEqual(parseTerms('   '), [])
  const s = issue({ title: 'Menu de ações', tags: ['ui-menu'], desk: 'd1' })
  const t = (q: string): boolean => passes(s, parseTerms(q), [], names)
  assert.equal(t('acoes'), true)
  assert.equal(t('ana'), true)
  assert.equal(t('atrium'), true)
  assert.equal(t('tag:ui'), true)
  assert.equal(t('#menu'), false, 'a tag is matched from its start')
  assert.equal(t('tag:acoes'), false, 'a field term looks only at its field')
  assert.equal(t('menu zzz'), false, 'every word must hold')
})

test('filters: an owner and a tag are both, two owners are either; "espera você" and "blocked" are filters too', () => {
  const a = issue({ owner: 'a1', tags: ['x'] }), b = issue({ owner: 'a2', ownerName: 'Beto', tags: ['x'] }), c = issue({ owner: 'a2', ownerName: 'Beto', tags: ['y'], withYou: 1, questions: 1 })
  const f = (...fs: Filter[]): string[] => [a, b, c].filter((s) => passes(s, [], fs, names)).map((s) => s.id)
  assert.deepEqual(f({ k: 'owner', v: 'a1' }, { k: 'owner', v: 'a2' }), [a.id, b.id, c.id])
  assert.deepEqual(f({ k: 'owner', v: 'a2' }, { k: 'tag', v: 'x' }), [b.id])
  assert.deepEqual(f({ k: 'ask', v: '' }), [c.id])
  assert.equal(isFiltering('  ', []), false)
  assert.equal(isFiltering('x', []), true)
  assert.equal(isFiltering('', [{ k: 'ask', v: '' }]), true)
  assert.equal(chipName({ k: 'owner', v: 'a2' }, names), 'Beto')
  assert.equal(chipName({ k: 'desk', v: 'd1' }, names), 'Atrium')
  assert.equal(chipName({ k: 'desk', v: '' }, names), 'fora de mesa')
  assert.equal(chipName({ k: 'ask', v: '' }, names), 'espera você')
})

test('suggestions: the last word starts an owner, a desk or a tag; each with its count; at most 3; the ones already a filter are left out', () => {
  const items = [issue({ owner: 'a1', tags: ['menu', 'mesa-nova'], desk: 'd1' }), issue({ owner: 'a1', tags: ['menu'], desk: 'd2' }), issue({ owner: 'a2', ownerName: 'Beto', tags: [] })]
  const pool = { owners: new Map([['a1', 'Ana'], ['a2', 'Beto']]), desks: new Map([['d1', 'Atrium'], ['d2', 'Tether']]), tags: ['menu', 'mesa-nova', 'zzz'] }
  assert.deepEqual(suggest('x', items, pool, []), [], 'one letter suggests nothing')
  assert.deepEqual(suggest('me', items, pool, []).map((s) => [s.k, s.v, s.c]), [['tag', 'menu', 2], ['tag', 'mesa-nova', 1]])
  assert.deepEqual(suggest('foo an', items, pool, []).map((s) => [s.k, s.v, s.c]), [['owner', 'a1', 2]], 'only the last word counts')
  assert.deepEqual(suggest('nova', items, pool, []).map((s) => s.v), ['mesa-nova'], 'a word inside a hyphenated name starts it')
  assert.deepEqual(suggest('me', items, pool, [{ k: 'tag', v: 'menu' }]).map((s) => s.v), ['mesa-nova'])
  assert.deepEqual(suggest('tag:me', items, pool, []).map((s) => s.k), ['tag', 'tag'], 'a field word looks only at its field')
  assert.deepEqual(suggest('te', items, pool, []).map((s) => [s.k, s.v]), [['desk', 'd2']])
  assert.equal(suggest('zzz', items, pool, []).length, 0, 'a tag no issue has is not offered')
})

test('highlight: the plain words of the search mark the title; a field term does not', () => {
  assert.deepEqual(highlight('Menu de ações', parseTerms('acoes me')), [{ text: 'Me', on: true }, { text: 'nu de ', on: false }, { text: 'ações', on: true }])
  assert.deepEqual(highlight('Menu', parseTerms('#menu')), [{ text: 'Menu', on: false }])
  assert.deepEqual(highlight('Menu', []), [{ text: 'Menu', on: false }])
})

test('groups by moment: the page order, empty groups kept for the pad to drop', () => {
  const items = [issue({ withYou: 1, questions: 1 }), issue(), issue({ stage: 'impeded' }), issue({ stage: 'planning' }), issue({ updated: iso(6 * DAY) })]
  const g = groupsOf('moment', items, NOW, names)
  assert.deepEqual(g.map((x) => x.key), ['you', 'doing', 'impeded', 'presenting', 'stale', 'planning', 'suspended', 'hibernated'])
  assert.deepEqual(g.map((x) => x.items.length), [1, 1, 1, 0, 1, 1, 0, 0])
  assert.equal(g[0]!.title, 'Esperam você')
})

test('groups by owner, desk and tag: the biggest first, the nameless last; an issue with two tags is in both', () => {
  const items = [issue({ owner: 'a1', tags: ['x', 'y'], desk: 'd1' }), issue({ owner: 'a2', ownerName: 'Beto', tags: ['x'] }), issue({ owner: 'a2', ownerName: 'Beto', tags: [], desk: 'd1' }), issue({ owner: undefined, ownerName: undefined })]
  const o = groupsOf('owner', items, NOW, names)
  assert.deepEqual(o.map((x) => [x.title, x.items.length]), [['Beto', 2], ['Ana', 1], ['sem dono', 1]])
  const d = groupsOf('desk', items, NOW, names)
  assert.deepEqual(d.map((x) => [x.title, x.items.length]), [['Atrium', 2], ['fora de mesa', 2]])
  const t = groupsOf('tag', items, NOW, names)
  assert.deepEqual(t.map((x) => [x.title, x.items.length]), [['x', 2], ['y', 1], ['sem etiqueta', 2]])
  assert.deepEqual(BYS.map((b) => b[0]), ['moment', 'desk', 'owner', 'tag'])
})

test('order inside a group: whoever waits longest first in "Esperam você"; the chosen order elsewhere', () => {
  const a = issue({ withYou: 1, questions: 1, askSince: iso(10 * 60_000), title: 'b' }), b = issue({ withYou: 1, delivered: 1, askSince: iso(3 * 3600_000), title: 'a' })
  assert.deepEqual(sortGroup('moment', 'you', [a, b], 'recent').map((s) => s.id), [b.id, a.id])
  const x = issue({ updated: iso(60_000), title: 'zeta' }), y = issue({ updated: iso(3600_000), title: 'alfa' })
  assert.deepEqual(sortGroup('owner', 'a1', [y, x], 'recent').map((s) => s.title), ['zeta', 'alfa'])
  assert.deepEqual(sortGroup('owner', 'a1', [x, y], 'old').map((s) => s.title), ['alfa', 'zeta'])
  assert.deepEqual(sortGroup('owner', 'a1', [x, y], 'name').map((s) => s.title), ['alfa', 'zeta'])
  const p = issue({ updated: iso(9 * DAY) }), q = issue({ updated: iso(7 * DAY), withYou: 1, questions: 1 }), r = issue({ updated: iso(6 * DAY) })
  assert.deepEqual(sortGroup('moment', 'stale', [p, r, q], 'ask').map((s) => s.id), [q.id, p.id, r.id], 'asks first, then the longest still')
})

test('a group is open unless it is shut and nothing is searched; the person\'s fold wins', () => {
  assert.equal(isOpen({}, 'moment.you', false, false), true)
  assert.equal(isOpen({}, 'moment.suspended', true, false), false)
  assert.equal(isOpen({}, 'moment.suspended', true, true), true)
  assert.equal(isOpen({ 'moment.you': false }, 'moment.you', false, false), false)
  assert.equal(isOpen({ 'moment.suspended': true }, 'moment.suspended', true, false), true)
})

test('the cut keeps the first N of an ordered list and says how many it leaves out; N is the caller\'s', () => {
  const xs = [1, 2, 3, 4, 5, 6, 7]
  assert.deepEqual(cutOldest(xs, TOP, false), { shown: [1, 2, 3, 4, 5], extra: 2, cut: true })
  assert.deepEqual(cutOldest(xs, TOP, true), { shown: xs, extra: 2, cut: true })
  assert.deepEqual(cutOldest(xs, 3, false), { shown: [1, 2, 3], extra: 4, cut: true })
  assert.deepEqual(cutOldest([1, 2, 3, 4, 5], TOP, false), { shown: [1, 2, 3, 4, 5], extra: 0, cut: false })
  assert.deepEqual(cutOldest([], 2, false), { shown: [], extra: 0, cut: false })
  // A row being answered past the cut keeps its place; the rest stay cut ("mais N" counts only those).
  assert.deepEqual(cutOldest(xs, TOP, false, (n) => n === 7), { shown: [1, 2, 3, 4, 5, 7], extra: 1, cut: true })
  assert.equal(TOP, 5)
})

test('the cut by age keeps the oldest N, shown in the order the group already has, and what stays keeps its row', () => {
  // Newest first: the ages (times) are the numbers themselves, so the 5 oldest are 1..5 wherever they sit.
  const xs = [9, 7, 5, 3, 1, 2, 4, 6, 8]
  assert.deepEqual(cutOldest(xs, TOP, false, undefined, (n) => n), { shown: [5, 3, 1, 2, 4], extra: 4, cut: true })
  assert.deepEqual(cutOldest(xs, TOP, true, undefined, (n) => n), { shown: xs, extra: 4, cut: true })
  assert.deepEqual(cutOldest(xs, TOP, false, (n) => n === 9, (n) => n), { shown: [9, 5, 3, 1, 2, 4], extra: 3, cut: true })
  assert.deepEqual(cutOldest([2, 1, 3], TOP, false, undefined, (n) => n), { shown: [2, 1, 3], extra: 0, cut: false })
})

test('the words of a row: the ask first, else what is stuck or goes on', () => {
  assert.equal(askWords(asksOf(issue({ questions: 2, delivered: 1 }))), '2 perguntas e 1 entrega')
  assert.equal(askWords(asksOf(issue({ questions: 1 }))), '1 pergunta')
  assert.equal(askWords(asksOf(issue({ choices: 2 }))), '2 versões para escolher')
  assert.equal(askWords(asksOf(issue({ questions: 1, delivered: 2, choices: 1 }))), '1 pergunta, 2 entregas e 1 versão para escolher')
  assert.deepEqual(sayOf(issue({ withYou: 2, choices: 2, delivered: 1, to: 'rita', toName: 'Rita' }), NOW), { lead: '', text: '2 versões para escolher' }, 'the delivery is for Rita to check')
  assert.deepEqual(sayOf(issue({ withYou: 3, choices: 2, questions: 1, question: 'Qual ícone?' }), NOW), { lead: 'Pergunta', text: 'Qual ícone?' })
  assert.deepEqual(sayOf(issue({ withYou: 1, questions: 1, question: 'Qual ícone?' }), NOW), { lead: 'Pergunta', text: 'Qual ícone?' })
  assert.deepEqual(sayOf(issue({ withYou: 1, delivered: 2 }), NOW), { lead: 'Entrega', text: '2 para conferir' })
  assert.deepEqual(sayOf(issue({ withYou: 1, delivered: 1 }), NOW), { lead: 'Entrega', text: 'uma para conferir' })
  // The delivery that waits the longest: its title, and its file when it points to one.
  const delivery = { id: 'd1', text: 'O menu medido', file: 'menu.png' }
  assert.deepEqual(sayOf(issue({ withYou: 1, delivered: 2, delivery }), NOW), { lead: 'Entrega', text: 'O menu medido', file: 'menu.png' })
  // With no attachment, the delivery itself is the button: its item.
  assert.deepEqual(sayOf(issue({ withYou: 1, delivered: 1, delivery: { id: 'd1', text: 'O menu medido' } }), NOW), { lead: 'Entrega', text: 'O menu medido', item: 'd1' })
  assert.deepEqual(sayOf(issue({ withYou: 1, questions: 1, question: 'Qual ícone?', delivered: 1, delivery }), NOW), { lead: 'Pergunta', text: 'Qual ícone?' }, 'the question goes first')
  assert.equal(sayOf(issue({ withYou: 0, delivered: 1, delivery, now: 'Medir o menu', pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY), seen: true } }), NOW).file, undefined, 'a paused issue that waits for nobody says no delivery')
  assert.equal(sayOf(issue({ withYou: 1, pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY), reason: 'sem dados' } }), NOW).text, 'Ana suspendeu: sem dados')
  assert.equal(sayOf(issue({ now: 'Medir o menu' }), NOW).text, 'Medir o menu')
  assert.equal(nowOf(issue({ pause: { kind: 'hibernated', by: 'a1', byName: 'Ana', at: iso(DAY), seen: true } })), 'dormindo até você chamar')
  assert.equal(nowOf(issue({ pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY), seen: true } })), 'parada até voltar')
  assert.equal(nowOf(issue({ delivered: 2, toName: 'Guga' })), 'Guga confere 2 entregas')
  assert.equal(nowOf(issue({ counts: { ...counts, planned: 1 } })), '1 tarefa planejada')
  assert.equal(nowOf(issue({ counts: { ...counts, done: 3 } })), 'tudo feito')
  assert.equal(nowOf(issue()), 'ainda se decide o que fazer')
})

test('the end of a row: ago, done/live tasks, "há N" for the stale, the close date for a closed one', () => {
  assert.equal(valueOf(issue({ updated: iso(20_000) }), NOW).text, 'agora')
  assert.equal(valueOf(issue({ updated: iso(12 * 60_000) }), NOW).text, '12 min')
  assert.equal(valueOf(issue({ counts: { ...counts, done: 2, planned: 3 }, updated: iso(3600_000) }), NOW).text, '2/5')
  assert.equal(valueOf(issue({ counts: { ...counts, done: 2, planned: 3 }, updated: iso(6 * DAY) }), NOW).text, 'há 6 d')
  assert.equal(valueOf(issue({ pause: { kind: 'suspended', by: 'a1', byName: 'Ana', at: iso(DAY), seen: true }, updated: iso(2 * 3600_000) }), NOW).text, 'há 2 h')
  const c = valueOf(issue({ stage: 'closed', closedAt: '2026-12-10T12:00:00Z' }), NOW)
  assert.equal(c.text, '10 dez')
  assert.equal(c.tip, 'Encerrada em 10 dez')
  assert.equal(waitedFor(issue({ withYou: 1, askSince: iso(3 * 3600_000) }), NOW), 'há 3 h')
  assert.equal(ago(NOW - 90 * DAY, NOW), '3 meses')
  assert.equal(since(NOW - 10, NOW), 'agora')
})

test('the closed ones: the outcome, else "aprovada por"; by month, newest first; the two newest months open', () => {
  assert.equal(outcomeOf(issue({ outcome: 'entregue em dobro', toName: 'Guga' })), 'entregue em dobro')
  assert.equal(outcomeOf(issue({ toName: 'Guga' })), 'aprovada por Guga')
  const at = (d: string): Partial<Summary> => ({ stage: 'closed', closedAt: `${d}T12:00:00Z`, updated: `${d}T12:00:00Z` })
  const items = [issue(at('2026-12-01')), issue(at('2026-10-20')), issue(at('2026-12-10')), issue(at('2026-11-02')), issue(at('2025-12-30'))]
  const m = monthsOf(items, NOW)
  assert.deepEqual(m.map((x) => [x.key, x.title, x.items.length]), [['2026-12', 'dezembro', 2], ['2026-11', 'novembro', 1], ['2026-10', 'outubro', 1], ['2025-12', 'dezembro de 2025', 1]])
  assert.equal(m[0]!.items[0]!.closedAt, '2026-12-10T12:00:00Z')
  assert.deepEqual(m.map((x, i) => monthOpen({}, x.key, i, false)), [true, true, false, false])
  assert.equal(monthOpen({ '2026-12': false }, '2026-12', 0, false), false)
  assert.equal(monthOpen({}, '2025-12', 3, true), true, 'a search opens them all')
})

test('the window: tops are the running sum of the heights; the row at a pixel is found by search and clamped', () => {
  const tops = topsOf([34, 64, 48, 30])
  assert.deepEqual(tops, [0, 34, 98, 146, 176])
  assert.deepEqual([0, 33, 34, 97, 98, 145, 146, 175, 176, 999, -5].map((px) => rowAt(tops, px)), [0, 0, 1, 1, 2, 2, 3, 3, 3, 3, 0])
  assert.deepEqual(topsOf([]), [0])
  assert.equal(rowAt([0], 10), 0)
})

test('the strip and the bar: how many wait, and when the strip shows', () => {
  const items = [issue({ withYou: 2, questions: 1, delivered: 1 }), issue({ withYou: 1, delivered: 2 }), issue()]
  const s = stripOf(items)
  assert.deepEqual([s.n, s.q, s.d], [2, 1, 3])
  assert.equal(s.text, '2 esperam você · 1 pergunta · 3 entregas')
  assert.equal(stripOf([issue({ withYou: 1, questions: 1 })]).text, '1 espera você · 1 pergunta')
  assert.equal(stripOf([issue()]).text, '')
  assert.equal(stripOf([issue({ withYou: 2, choices: 2 }), issue({ withYou: 1, questions: 1 })]).text, '2 esperam você · 1 pergunta · 2 versões para escolher')
  assert.equal(contextOf(0), '')
  assert.equal(contextOf(1), '1 espera você')
  assert.equal(contextOf(4), '4 esperam você')
  assert.equal(stripShows(2, 'moment', false, false), false, 'the default view says it in its first group')
  assert.equal(stripShows(2, 'moment', true, false), true)
  assert.equal(stripShows(2, 'owner', false, false), true)
  assert.equal(stripShows(2, 'owner', false, true), false, 'not inside an issue or the closed view')
  assert.equal(stripShows(0, 'owner', false, false), false)
})

const asleep = { kind: 'hibernated', by: 'a1', byName: 'Ana', at: iso(DAY), seen: true } as const
/** The groups that show the named issue, as the pad places it: "Encerradas" for the closed one. */
function shownIn(named: Summary | undefined, held: readonly Summary[], q = '#16', filters: readonly Filter[] = []): string[] {
  const terms = parseTerms(q)
  const at = placeNamed(named ? [named] : [], held.filter((s) => passes(s, terms, filters, names)), terms, filters, names)
  return [...groupsOf('moment', at.open, NOW, names).flatMap((g) => g.items.map((s) => `${g.title}: ${s.id} ${stateWord(stateOf(s))}`)), ...at.closed.map((s) => `Encerradas: ${s.id}`)]
}

test('"#16" shows the issue 16 in any moment, once, in the group of its moment', () => {
  const at = (o: Partial<Summary>): Summary => issue({ id: 'x', number: 16, ...o })
  const other = issue({ number: 7 })
  const open = at({}), suspended = at({ pause: { ...asleep, kind: 'suspended' } }), hibernated = at({ pause: asleep }), closed = at({ stage: 'closed' })
  assert.deepEqual(shownIn(open, [other, open]), [`${groupsOf('moment', [open], NOW, names).find((g) => g.items.length > 0)!.title}: x ${stateWord('doing')}`])
  assert.deepEqual(shownIn(suspended, [other, suspended]), ['Suspensas: x suspensa'])
  assert.deepEqual(shownIn(hibernated, [other]), ['Hibernadas: x hibernada'])
  assert.deepEqual(shownIn(hibernated, [hibernated]), ['Hibernadas: x hibernada'], 'already at sight: not twice')
  assert.deepEqual(shownIn(closed, [other]), ['Encerradas: x'])
  assert.equal(isOpen({}, 'moment.hibernated', true, true), true, 'the group comes open')
  assert.deepEqual([hibernated, open, closed].map((s) => placeNamed([s], [], parseTerms('#16'), [], names).uncounted), [1, 0, 0])
  // The chips still hold, and no other search brings it.
  assert.deepEqual(shownIn(hibernated, [], '#16', [{ k: 'owner', v: 'a2' }]), [])
  assert.deepEqual(shownIn(hibernated, [], '#16', [{ k: 'owner', v: 'a1' }]), ['Hibernadas: x hibernada'])
  for (const q of ['16', 'issue', '', '#17']) assert.deepEqual(shownIn(hibernated, [], q), [], q)
})

test('"#16" live: hibernated, resumed and closed, the issue stays in sight once; an older state and another issue change nothing', () => {
  const at = (min: number, o: Partial<Summary> = {}): Summary => issue({ id: 'x', number: 16, updated: iso(min * 60_000), ...o })
  let named = namedNext([], 16, at(40))
  const steps: [Summary, string][] = [[at(30, { pause: asleep }), 'Hibernadas: x hibernada'], [at(20, { pause: { ...asleep, kind: 'suspended' } }), 'Suspensas: x suspensa'], [at(10, { stage: 'closed' }), 'Encerradas: x']]
  for (const [s, want] of steps) {
    named = namedNext(named, 16, s)
    // The open ones hold it only while it is open and awake.
    assert.deepEqual(shownIn(named[0], s.stage === 'closed' || s.pause?.kind === 'hibernated' ? [] : [s]), [want])
  }
  assert.equal(namedNext(named, 16, at(35))[0]?.stage, 'closed', 'a late reading does not undo the event')
  assert.equal(namedNext(named, 16, issue({ number: 7 }))[0]?.id, 'x')
  assert.deepEqual(namedNext([], undefined, at(1)), [], 'no number in the search: nothing is held')
})

test('"#16" of two issues, numbered on two machines: both are placed, each in its moment, and each follows its own events', () => {
  const [a, b] = [issue({ id: 'a', number: 16, stage: 'closed' }), issue({ id: 'b', number: 16, pause: asleep })]
  const both = [a, b].reduce<readonly Summary[]>((all, s) => namedNext(all, 16, s), [])
  const at = placeNamed(both, [], parseTerms('#16'), [], names)
  assert.deepEqual([at.open.map((s) => s.id), at.closed.map((s) => s.id), at.uncounted], [['b'], ['a'], 1])
  const awake = issue({ id: 'b', number: 16, updated: iso(0) })
  const next = namedNext(both, 16, awake)
  assert.deepEqual(next.map((s) => [s.id, s.pause]), [['a', undefined], ['b', undefined]])
  assert.deepEqual(placeNamed(next, [awake], parseTerms('#16'), [], names).open.map((s) => s.id), ['b'], 'already at sight: once')
})

test('the two quick filters: "espera você" holds what waits for her, "impedidas" what is all blocked; both are removable chips', () => {
  const waits = issue({ withYou: 2, questions: 2 }), stuck = issue({ counts: { ...counts, blocked: 1 } }), busy = issue({ counts: { ...counts, blocked: 1, doing: 1 } })
  const f = (...fs: Filter[]): string[] => [waits, stuck, busy].filter((s) => passes(s, [], fs, names)).map((s) => s.id)
  assert.deepEqual(f({ k: 'blocked', v: '' }), [stuck.id])
  assert.deepEqual(f({ k: 'ask', v: '' }), [waits.id])
  assert.deepEqual(f({ k: 'ask', v: '' }, { k: 'blocked', v: '' }), [], 'two kinds are both')
  assert.equal(isFiltering('', [{ k: 'blocked', v: '' }]), true)
  assert.equal(chipName({ k: 'blocked', v: '' }, names), 'impedidas')
})

test('the ⋯ "Filtrar" rows: counts, what is on, nothing empty unless it is already a filter; the group toggle says the other way', () => {
  const a = issue({ owner: 'a1', ownerName: 'Ana', tags: ['x'], withYou: 1, questions: 1, desk: 'd1' }), b = issue({ owner: 'a2', ownerName: 'Beto', tags: ['x', 'y'], counts: { ...counts, blocked: 1 } })
  const pool = { owners: new Map([['a1', 'Ana'], ['a2', 'Beto'], ['a3', 'Caio']]), desks: new Map([['d1', 'Atrium'], ['d2', 'Tether']]), tags: ['x', 'y', 'z'] }
  const m = filterMenuOf([a, b], [{ k: 'tag', v: 'z' }], pool)
  assert.deepEqual(m.quick.map((r) => `${r.label}:${r.count}:${r.on}`), ['Só o que espera você:1:false', 'Só as impedidas:1:false'])
  assert.deepEqual(m.tags.map((r) => `${r.v}:${r.count}:${r.on}`), ['x:2:false', 'y:1:false', 'z:0:true'])
  assert.deepEqual(m.owners.map((r) => `${r.v}:${r.count}`), ['a1:1', 'a2:1'])
  assert.deepEqual(m.desks.map((r) => `${r.v}:${r.label}:${r.count}`), ['d1:Atrium:1', ':fora de mesa:1'])
  assert.deepEqual(foldAllTo([true, false]), { label: 'Recolher os grupos', open: false })
  assert.deepEqual(foldAllTo([false, false]), { label: 'Abrir os grupos', open: true })
})

test('a drawer counts under its name in the filter and heads its group; one with no issue is not offered', () => {
  const desks = everyDesk({ list: () => [{ id: 'd1', name: 'Atrium' }], drawers: () => [{ id: 'drawer', name: 'Gaveta' }, { id: 'drawer-2', name: 'Recados' }, { id: 'drawer-3', name: 'Gaveta 3' }] })
  const items = [issue({ desk: 'drawer' }), issue({ desk: 'drawer-2' }), issue({ desk: 'drawer-2' })]
  const pool = { owners: new Map<string, string>(), desks: new Map(desks.map((d) => [d.id, d.name])), tags: [] }
  assert.deepEqual(filterMenuOf(items, [], pool).desks.map((r) => `${r.label}:${r.count}`), ['Gaveta:1', 'Recados:2'])
  assert.deepEqual(suggest('reca', items, pool, []).map((s) => `${s.v}:${s.c}`), ['drawer-2:2'])
  const named: Names = { desk: (id) => pool.desks.get(id ?? '') ?? '' }
  assert.deepEqual(groupsOf('desk', items, NOW, named).map((g) => g.title), ['Recados', 'Gaveta'])
})

test('the ⋯ kinds of "Filtrar": one value is one row that says its kind, with the kind\'s icon; two or more stay a submenu', () => {
  const row = (v: string, count: number, on = false): FilterRow => ({ k: 'tag', v, label: v, count, on })
  const one = filterEntryOf('tag', 'tag', 'Por tag', [row('obra', 1)])
  assert.equal(one.shape, 'row')
  assert.equal(one.label, 'Por tag: obra (1)')
  assert.equal(one.icon, 'tag')
  if (one.shape === 'row') assert.equal(one.row.v, 'obra')
  const many = filterEntryOf('tag', 'tag', 'Por tag', [row('obra', 1), row('x', 2)])
  assert.equal(many.shape, 'submenu')
  assert.equal(many.label, 'Por tag')
  assert.equal(many.icon, 'tag')
  if (many.shape === 'submenu') assert.deepEqual(many.rows.map((r) => r.v), ['obra', 'x'])
  assert.equal(filterEntryOf('owner', 'robot', 'Por dono', []).shape, 'submenu', 'none stays the disabled submenu')
})

test('without the chips: how many pass the search alone, so the empty search can offer them', () => {
  const a = issue({ title: 'Zeta um', tags: ['x'] }), b = issue({ title: 'Zeta dois', tags: ['y'] }), c = issue({ title: 'Outra' })
  const terms = parseTerms('zeta')
  assert.equal([a, b, c].filter((s) => passes(s, terms, [{ k: 'tag', v: 'z' }], names)).length, 0)
  assert.equal(withoutChips([a, b, c], terms, names), 2)
  assert.equal(withoutChips([c], terms, names), 0)
})

test('the search field keys: down, Enter, and Backspace only on an empty field with chips', () => {
  assert.equal(searchKeyOf('ArrowDown', false, 0), 'first-focus')
  assert.equal(searchKeyOf('Enter', false, 0), 'first-open')
  assert.equal(searchKeyOf('Backspace', true, 2), 'chip-pop')
  assert.equal(searchKeyOf('Backspace', false, 2), undefined)
  assert.equal(searchKeyOf('Backspace', true, 0), undefined)
  assert.equal(searchKeyOf('a', true, 1), undefined)
})

test('the "Agrupar por" radios step round the ring with left and right only', () => {
  assert.equal(byStep('ArrowRight', 'moment'), 'desk')
  assert.equal(byStep('ArrowRight', 'tag'), 'moment')
  assert.equal(byStep('ArrowLeft', 'moment'), 'tag')
  assert.equal(byStep('ArrowLeft', 'owner'), 'desk')
  assert.equal(byStep('ArrowDown', 'moment'), undefined)
})

test('a chorded key is not the pad\'s: only Shift may ride along', () => {
  assert.equal(plainKey({ ctrlKey: false, altKey: false, metaKey: false }), true)
  assert.equal(plainKey({ ctrlKey: true, altKey: false, metaKey: false }), false)
  assert.equal(plainKey({ ctrlKey: false, altKey: true, metaKey: false }), false)
  assert.equal(plainKey({ ctrlKey: false, altKey: false, metaKey: true }), false)
})

test('flipCount: the issues button counts the waiting ones only on the workflows side', () => {
  assert.equal(flipCount('workflows', 3), 3)
  assert.equal(flipCount('workflows', 0), 0)
  assert.equal(flipCount('issues', 3), 0)
})

test('an issue answered in the list keeps its row in "Esperam você" and its "há X", whatever the answer changed (#25)', () => {
  const h = 3600_000
  const waiting = [5, 4, 3, 2, 1].map((n) => issue({ withYou: 1, questions: 1, askSince: iso(n * h) }))
  const mid = waiting[2]!, since = waitAt(mid)
  const list = (now: typeof mid): typeof waiting => sortGroup('moment', 'you', waiting.map((s) => (s.id === mid.id ? heldRow(now, since) : s)), 'ask')
  const ids = waiting.map((s) => s.id)
  // The last question answered: `askSince` leaves the summary and `updated` is now.
  const answered = { ...mid, withYou: 0, questions: 0, askSince: undefined, updated: iso(0) }
  // One of two answered: the date that is left is the other question's.
  const oneLeft = { ...mid, askSince: iso(0.5 * h), updated: iso(0) }
  // Undone: the daemon gives the question's own date back, so it lands where it was with the pin dropped.
  const undone = { ...mid, updated: iso(0) }
  for (const now of [mid, answered, oneLeft, undone]) {
    assert.deepEqual(list(now).map((s) => s.id), ids)
    assert.equal(waitedFor(heldRow(now, since), NOW), waitedFor(mid, NOW))
    // The cut ("mais N") goes by the same time.
    assert.deepEqual(cutOldest(list(now), 3, false, undefined, waitAt).shown.map((s) => s.id), ids.slice(0, 3))
  }
  // "Desfazer" replied before its event: the pin stays until the summary says the question is open again.
  assert.deepEqual([answered, oneLeft].map((s) => waitsAgain(s, since)), [false, false])
  assert.equal(waitsAgain(undone, since), true)
  assert.equal(groupsOf('moment', [heldRow(answered, since)], NOW, names)[0]!.key, 'you')
  assert.deepEqual(sortGroup('moment', 'you', waiting.map((s) => (s.id === mid.id ? undone : s)), 'ask').map((s) => s.id), ids)
})

test('an issue whose answer leaves it impeded keeps its place in "Esperam você" while held, and goes to "Impedidas" once let go (#138)', () => {
  const h = 3600_000
  const waiting = [3, 2, 1].map((n) => issue({ stage: 'impeded', withYou: 1, questions: 1, askSince: iso(n * h), counts: { ...counts, blocked: 1 } }))
  const mid = waiting[1]!, since = waitAt(mid)
  const answered = { ...mid, withYou: 0, questions: 0, askSince: undefined, updated: iso(0) }
  const idsIn = (key: string, now: typeof mid): string[] => {
    const g = groupsOf('moment', waiting.map((s) => (s.id === mid.id ? now : s)), NOW, names).find((x) => x.key === key)!
    return sortGroup('moment', key, g.items, 'ask').map((s) => s.id)
  }
  const held = heldRow(answered, since)
  assert.deepEqual(idsIn('you', held), waiting.map((s) => s.id))
  assert.deepEqual(idsIn('impeded', held), [])
  assert.equal(stateWord(stateOf(held)), 'impedida', 'the word beside the title is the real state')
  assert.deepEqual(idsIn('you', answered), [waiting[0]!.id, waiting[2]!.id])
  assert.deepEqual(idsIn('impeded', answered), [mid.id])
})

test('a closed issue with versions to choose from waits for her, and only for the choice; with none it does not', () => {
  const shut = issue({ stage: 'closed', closedAt: iso(DAY), withYou: 1, choices: 1, questions: 2 })
  assert.deepEqual([waitsForYou(shut), inList(shut), momentOf(shut, NOW)], [true, true, 'you'])
  assert.equal(stripOf([shut]).text, '1 espera você · 1 versão para escolher')
  assert.equal(sayOf(shut, NOW).text, '1 versão para escolher')
  const done = issue({ stage: 'closed', closedAt: iso(DAY) })
  assert.deepEqual([waitsForYou(done), inList(done)], [false, false])
  assert.deepEqual([issue({ withYou: 1 }), issue({ withYou: 1, pause: { kind: 'hibernated', by: 'a1', byName: 'Ana', at: iso(DAY) } })].map(waitsForYou), [true, false])
})
