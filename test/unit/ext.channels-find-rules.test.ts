// The search of one channel (extensions/channels/renderer/find-rules.ts): the smart field, the text matcher with its toggles, the
// filtered rows, the selection and where the conversation lands when the search ends.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  compileText, counterLabel, enterTarget, exitPlan, findMatches, isEmptyQuery, keepRows, keepSelection, moveSelection, normalize, NO_FLAGS, parseQuery, periodStart,
  type FindFlags, type FindRow, type TextMatcher,
} from '../../extensions/channels/renderer/find-rules.ts'
import type { Row } from '../../extensions/channels/renderer/view-model.ts'

const NOW = Date.parse('2026-12-06T15:00:00')
const DAY = 86_400_000
const at = (daysAgo: number, hour = 10): string => new Date(new Date(NOW).setHours(hour, 0, 0, 0) - daysAgo * DAY).toISOString()
const R = (seq: number, name: string, body: string, daysAgo = 0, mine = false): FindRow => ({ seq, at: at(daysAgo), body, name, authorId: mine ? 'user' : name.toLowerCase(), mine })
const flags = (f: Partial<FindFlags>): FindFlags => ({ ...NO_FLAGS, ...f })
const ctx = (pinned: number[] = []) => ({ now: NOW, pinned: new Set(pinned) })
const run = (rows: FindRow[], raw: string, f: Partial<FindFlags> = {}, pinned: number[] = []): number[] => {
  const q = parseQuery(raw)
  const c = compileText(q.text, flags(f))
  assert.ok(c.ok)
  return findMatches(rows, q, c.matcher, ctx(pinned))
}

test('normalize ignores case, accents and runs of spaces', () => {
  assert.equal(normalize('  Ação   RÁPIDA '), 'acao rapida')
  assert.equal(normalize('ÇÃO'), 'cao')
})

test('parseQuery: the author (de:Nome, de:"Nome Composto", @Nome) leaves the text, the first one counts', () => {
  assert.deepEqual(parseQuery('deploy'), { text: 'deploy', author: '', pinned: false })
  assert.deepEqual(parseQuery('de:Kai deploy Hoje'), { text: 'deploy', author: 'kai', pinned: false, period: { kind: 'today' } })
  assert.deepEqual(parseQuery('deploy @Kai'), { text: 'deploy', author: 'kai', pinned: false })
  assert.deepEqual(parseQuery('de:"Ana Maria" ação'), { text: 'ação', author: 'ana maria', pinned: false })
  assert.deepEqual(parseQuery('de:Kai @Ana x'), { text: 'x', author: 'kai', pinned: false })
  assert.equal(parseQuery('a  b').text, 'a  b')
  assert.ok(isEmptyQuery(parseQuery('   ')))
  assert.ok(isEmptyQuery(parseQuery('de:')))
})

test('parseQuery: hoje, Nd and 📌 are filters only as whole words', () => {
  assert.deepEqual(parseQuery('traefik 7d'), { text: 'traefik', author: '', pinned: false, period: { kind: 'days', n: 7 } })
  assert.deepEqual(parseQuery('30D'), { text: '', author: '', pinned: false, period: { kind: 'days', n: 30 } })
  assert.deepEqual(parseQuery('📌 deploy'), { text: 'deploy', author: '', pinned: true })
  assert.deepEqual(parseQuery('fixadas deploy'), { text: 'deploy', author: '', pinned: true })
  assert.equal(parseQuery('hoje 7d').period?.kind, 'today')
  // inside a word, or out of range, they are words to look for
  assert.equal(parseQuery('hojes').text, 'hojes')
  assert.equal(parseQuery('abc7d').text, 'abc7d')
  assert.equal(parseQuery('0d').text, '0d')
  assert.equal(parseQuery('99999d').text, '99999d')
  assert.ok(!isEmptyQuery(parseQuery('📌')))
  assert.ok(!isEmptyQuery(parseQuery('hoje')))
})

test('periodStart: midnight for hoje, N times 24 hours back for Nd', () => {
  const d = new Date(periodStart({ kind: 'today' }, NOW))
  assert.deepEqual([d.getHours(), d.getMinutes(), d.getDate()], [0, 0, new Date(NOW).getDate()])
  assert.equal(periodStart({ kind: 'days', n: 7 }, NOW), NOW - 7 * DAY)
})

test('compileText: plain text ignores case and accents, and the toggles change it', () => {
  const plain = compileText('acao', NO_FLAGS)
  assert.ok(plain.ok && plain.matcher)
  const m = plain.matcher as TextMatcher
  assert.ok(m.test('A AÇÃO falhou'))
  assert.ok(!m.test('nada'))

  const cs = compileText('Deploy', flags({ caseSensitive: true }))
  assert.ok(cs.ok && cs.matcher?.test('o Deploy subiu') && !cs.matcher.test('o deploy subiu'))

  const word = compileText('log', flags({ word: true }))
  assert.ok(word.ok && word.matcher?.test('o log subiu') && word.matcher.test('(log)') && !word.matcher.test('catalogo') && !word.matcher.test('logs'))
  // a later whole occurrence is found past an earlier part of a word
  assert.ok(word.ok && word.matcher?.test('catalogo e log'))

  assert.deepEqual(compileText('', NO_FLAGS), { ok: true, matcher: undefined })
  assert.deepEqual(compileText('   ', NO_FLAGS), { ok: true, matcher: undefined })
})

test('compileText: regular expressions, whole word, and a quiet failure for an invalid one', () => {
  const re = compileText('dep(loy|endency)', flags({ regex: true }))
  assert.ok(re.ok && re.matcher?.test('o DEPLOY') && re.matcher.test('dependency') && !re.matcher.test('depot'))
  const cs = compileText('Dep', flags({ regex: true, caseSensitive: true }))
  assert.ok(cs.ok && cs.matcher?.test('Dep') && !cs.matcher.test('dep'))
  const w = compileText('a.c', flags({ regex: true, word: true }))
  assert.ok(w.ok && w.matcher?.test('abc') && !w.matcher.test('xabcx'))
  assert.deepEqual(compileText('(', flags({ regex: true })), { ok: false })
  assert.deepEqual(compileText('[a-', flags({ regex: true })), { ok: false })
  // the same text is no error as plain text
  assert.ok(compileText('(', NO_FLAGS).ok)
})

test('ranges: where the words are inside a text, in the original offsets', () => {
  const plain = compileText('acao', NO_FLAGS)
  assert.ok(plain.ok && plain.matcher)
  // "Ação" has accents and a capital: the span is still of the original text
  assert.deepEqual(plain.matcher.ranges('Uma  Ação e outra ação'), [[5, 9], [18, 22]])
  const word = compileText('de', flags({ word: true }))
  assert.ok(word.ok && word.matcher)
  assert.deepEqual(word.matcher.ranges('de dedo de'), [[0, 2], [8, 10]])
  const re = compileText('o+', flags({ regex: true }))
  assert.ok(re.ok && re.matcher)
  assert.deepEqual(re.matcher.ranges('foo bo'), [[1, 3], [5, 6]])
  const empty = compileText('x*', flags({ regex: true }))
  assert.ok(empty.ok && empty.matcher)
  assert.deepEqual(empty.matcher.ranges('abc'), [])
})

test('findMatches: text, author, period and pinned together, oldest first', () => {
  const rows = [
    R(1, 'Kai', 'Subi o deploy de hoje', 10),
    R(2, 'Ana', 'Ação no DEPLOY falhou', 3),
    R(4, 'Kai', 'nada a ver', 0),
    R(5, 'Kai', 'deploy ok', 0),
    R(6, 'Guga', 'o deploy voltou', 0, true),
  ]
  assert.deepEqual(run(rows, 'DEPLOY'), [1, 2, 5, 6])
  assert.deepEqual(run(rows, 'acao'), [2])
  assert.deepEqual(run(rows, 'de:kai deploy'), [1, 5])
  assert.deepEqual(run(rows, '@ana'), [2])
  assert.deepEqual(run(rows, 'de:voce'), [6])
  assert.deepEqual(run(rows, 'de:kai'), [1, 4, 5])
  assert.deepEqual(run(rows, 'deploy hoje'), [5, 6])
  assert.deepEqual(run(rows, 'deploy 7d'), [2, 5, 6])
  assert.deepEqual(run(rows, '30d'), [1, 2, 4, 5, 6])
  assert.deepEqual(run(rows, '📌', {}, [2, 6]), [2, 6])
  assert.deepEqual(run(rows, '📌 de:ana', {}, [2, 6]), [2])
  assert.deepEqual(run(rows, 'deploy', { word: true, caseSensitive: true }), [1, 5, 6])
  assert.deepEqual(run(rows, 'DEPLOY', { word: true, caseSensitive: true }), [2])
  assert.deepEqual(run(rows, ''), [])
  assert.deepEqual(run(rows, 'zzz'), [])
})

const say = (seq: number, continued = false, deleted = false): Row => ({ kind: 'say', seq, continued, ...(deleted ? { deleted: true } : {}) }) as Row
const day = (key: string): Row => ({ kind: 'day', key, label: key })
const notice = (seq: number): Row => ({ kind: 'notice', seq }) as Row

test('keepRows: only the hits, each with its author, under the days that still have one', () => {
  const rows: Row[] = [day('a'), say(1), say(2, true), notice(3), day('b'), say(4), say(5), day('c'), say(6, false, true), notice(7), day('d'), say(8, true)]
  const out = keepRows(rows, new Set([2, 8, 5]))
  assert.deepEqual(out.map(r => (r.kind === 'day' ? `day:${r.key}` : `${r.kind}:${r.seq}`)), ['day:a', 'say:2', 'day:b', 'say:5', 'day:d', 'say:8'])
  // the speech that continued its author's one is drawn with the header now
  assert.ok(out.every(r => r.kind !== 'say' || r.continued === false))
  // a deleted speech never stays, even when its number is a hit
  assert.deepEqual(keepRows([day('c'), say(6, false, true)], new Set([6])), [])
  assert.deepEqual(keepRows(rows, new Set()), [])
})

test('moveSelection: from nowhere the newest, then older with up and newer with down, no wrap', () => {
  const hits = [3, 7, 9]
  assert.equal(moveSelection(hits, undefined, -1), 9)
  assert.equal(moveSelection(hits, undefined, 1), 9)
  assert.equal(moveSelection(hits, 9, -1), 7)
  assert.equal(moveSelection(hits, 7, -1), 3)
  assert.equal(moveSelection(hits, 3, -1), 3)
  assert.equal(moveSelection(hits, 3, 1), 7)
  assert.equal(moveSelection(hits, 9, 1), 9)
  assert.equal(moveSelection(hits, 5, 1), 9)
  assert.equal(moveSelection([], 5, 1), undefined)
})

test('keepSelection holds while the speech is still a hit', () => {
  assert.equal(keepSelection([1, 2, 3], 2), 2)
  assert.equal(keepSelection([1, 3], 2), undefined)
  assert.equal(keepSelection([1, 3], undefined), undefined)
})

test('exitPlan: the selection is revealed, none restores the place, an unfiltered search moves nothing', () => {
  const saved = { scrollTop: 480, stick: false }
  assert.deepEqual(exitPlan(7, saved, true), { kind: 'reveal', seq: 7 })
  assert.deepEqual(exitPlan(undefined, saved, true), { kind: 'restore', scrollTop: 480, stick: false })
  assert.deepEqual(exitPlan(undefined, { scrollTop: 900, stick: true }, true), { kind: 'restore', scrollTop: 900, stick: true })
  assert.deepEqual(exitPlan(undefined, saved, false), { kind: 'stay' })
  assert.deepEqual(exitPlan(7, saved, false), { kind: 'stay' })
  assert.deepEqual(exitPlan(undefined, undefined, true), { kind: 'stay' })
})

test('enterTarget: the selection, else the newest hit', () => {
  assert.equal(enterTarget([2, 5, 8], 5), 5)
  assert.equal(enterTarget([2, 5, 8], undefined), 8)
  assert.equal(enterTarget([2, 5, 8], 4), 8)
  assert.equal(enterTarget([], undefined), undefined)
})

test('counterLabel says "N mensagens", one, none, or nothing yet', () => {
  assert.equal(counterLabel(12, false), '12 mensagens')
  assert.equal(counterLabel(1, false), '1 mensagem')
  assert.equal(counterLabel(0, false), 'Nenhuma mensagem')
  assert.equal(counterLabel(0, true), '')
  assert.equal(counterLabel(13, false, 3), '3 de 13')
  assert.equal(counterLabel(13, false, undefined), '13 mensagens')
})
