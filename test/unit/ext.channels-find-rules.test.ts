// The search of one channel (extensions/channels/renderer/find-rules.ts): query parse, normalisation, matches and the walk.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { counterLabel, findMatches, indexOfSeq, isEmptyQuery, normalize, parseQuery, startIndex, stepIndex, type FindLine } from '../../extensions/channels/renderer/find-rules.ts'

const S = (seq: number, name: string, body: string, kind: FindLine['kind'] = 'message', id = name.toLowerCase(), role = 'member'): FindLine =>
  ({ seq, kind, body, from: { id, name, role } }) as FindLine

test('normalize ignores case, accents and runs of spaces', () => {
  assert.equal(normalize('  Ação   RÁPIDA '), 'acao rapida')
  assert.equal(normalize('ÇÃO'), 'cao')
})

test('parseQuery splits the author (de:Nome, de:"Nome Composto", @Nome) from the words', () => {
  assert.deepEqual(parseQuery('deploy'), { text: 'deploy', author: '' })
  assert.deepEqual(parseQuery('de:Kai deploy hoje'), { text: 'deploy hoje', author: 'kai' })
  assert.deepEqual(parseQuery('deploy @Kai'), { text: 'deploy', author: 'kai' })
  assert.deepEqual(parseQuery('de:"Ana Maria" ação'), { text: 'acao', author: 'ana maria' })
  assert.deepEqual(parseQuery('de:Kai @Ana x'), { text: 'x', author: 'kai' })
  assert.deepEqual(parseQuery('de:Kai'), { text: '', author: 'kai' })
  assert.ok(isEmptyQuery(parseQuery('   ')))
  assert.ok(isEmptyQuery(parseQuery('de:')))
})

test('findMatches: speeches only, text and author together, accent-insensitive, oldest first', () => {
  const lines = [
    S(1, 'Kai', 'Subi o deploy de hoje'),
    S(2, 'Ana', 'Ação no DEPLOY falhou'),
    S(3, 'tether', 'deploy entrou', 'notice', 'tether', 'system'),
    S(4, 'Kai', 'deploy ok', 'reaction'),
    S(5, 'Kai', 'nada a ver'),
    S(6, 'Guga', 'o deploy voltou', 'message', 'user', 'moderator'),
  ]
  assert.deepEqual(findMatches(lines, parseQuery('DEPLOY')), [1, 2, 6])
  assert.deepEqual(findMatches(lines, parseQuery('acao')), [2])
  assert.deepEqual(findMatches(lines, parseQuery('de:kai deploy')), [1])
  assert.deepEqual(findMatches(lines, parseQuery('@ana')), [2])
  assert.deepEqual(findMatches(lines, parseQuery('de:voce')), [6])
  assert.deepEqual(findMatches(lines, parseQuery('de:kai')), [1, 5])
  assert.deepEqual(findMatches(lines, parseQuery('')), [])
  assert.deepEqual(findMatches(lines, parseQuery('zzz')), [])
})

test('stepIndex wraps both ways and starts at an end from nowhere', () => {
  assert.equal(stepIndex(0, 3, 1), 1)
  assert.equal(stepIndex(2, 3, 1), 0)
  assert.equal(stepIndex(0, 3, -1), 2)
  assert.equal(stepIndex(-1, 3, 1), 0)
  assert.equal(stepIndex(-1, 3, -1), 2)
  assert.equal(stepIndex(0, 0, 1), -1)
  assert.equal(startIndex(12), 11)
  assert.equal(startIndex(0), -1)
})

test('indexOfSeq keeps the same speech when the list is made again, else the nearest before it', () => {
  assert.equal(indexOfSeq([2, 5, 9], 5), 1)
  assert.equal(indexOfSeq([1, 2, 5, 9], 6), 2)
  assert.equal(indexOfSeq([5, 9], 2), 0)
  assert.equal(indexOfSeq([5, 9], undefined), 1)
  assert.equal(indexOfSeq([], 3), -1)
})

test('counterLabel says "3 de 12", nothing found, or nothing yet', () => {
  assert.equal(counterLabel(2, 12, false), '3 de 12')
  assert.equal(counterLabel(-1, 4, false), '1 de 4')
  assert.equal(counterLabel(0, 0, false), 'Nenhum resultado')
  assert.equal(counterLabel(0, 0, true), '')
})
