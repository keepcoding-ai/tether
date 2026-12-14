// The pure rules of the pad's workflows side: search hits (a hit inside a rule names it), the words of a row and of a use, who changed
// a copy, and when "Trazer para o modelo" may act.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canBring, changeSay, closedLink, foundWords, followed, quoteRule, useHead, useLine, useOrder, wfHits, whoWords, type WfCard } from '../../extensions/issues/renderer/pad-wf-rules.ts'

const cards: WfCard[] = [
  { id: 'w1', name: 'Deploy seguro', line: 'Para publicar sem susto', rules: 2 },
  { id: 'w2', name: 'Revisão', line: '', rules: 1 },
  { id: 'w3', name: 'Pesquisa', line: 'Achar fontes', rules: 3 },
]
const rules: Record<string, string[]> = { w1: ['Rodar os testes antes', 'Avisar no canal'], w2: ['Pedir revisão de um par'], w3: ['Anotar as fontes', 'Deploy só depois de ler'] }
const rulesOf = (id: string): string[] | undefined => rules[id]

test('search: no words keeps everything in order; a word may be in the name, the line or a rule, and accents and case do not matter', () => {
  assert.deepEqual(wfHits(cards, '  ', rulesOf).map((h) => h.id), ['w1', 'w2', 'w3'])
  assert.deepEqual(wfHits(cards, 'REVISAO', rulesOf).map((h) => [h.id, h.rank, h.rule]), [['w2', 0, '']])
  assert.deepEqual(wfHits(cards, 'sem susto', rulesOf).map((h) => [h.id, h.rule]), [['w1', '']])
})

test('search: a word only a rule holds names that rule, and a name hit comes before a rule hit', () => {
  const found = wfHits(cards, 'deploy', rulesOf)
  assert.deepEqual(found.map((h) => [h.id, h.rank, h.rule]), [['w1', 0, ''], ['w3', 1, 'Deploy só depois de ler']])
  assert.deepEqual(wfHits(cards, 'canal', rulesOf).map((h) => [h.id, h.rule]), [['w1', 'Avisar no canal']])
  assert.deepEqual(wfHits(cards, 'fontes', rulesOf).map((h) => [h.id, h.rule]), [['w3', '']], 'the line has it: no rule is named')
})

test('search: every word must be somewhere; rules not read yet leave the card to name and line', () => {
  assert.deepEqual(wfHits(cards, 'deploy canal', rulesOf).map((h) => h.id), ['w1'])
  assert.deepEqual(wfHits(cards, 'deploy canal', () => undefined).map((h) => h.id), [])
  assert.deepEqual(wfHits(cards, 'deploy', () => undefined).map((h) => h.id), ['w1'])
  assert.equal(foundWords(2, 5), '2 à vista, 3 de fora')
  assert.equal(foundWords(5, 5), '5 à vista, 0 de fora')
})

test('the row line counts rules and open uses', () => {
  assert.equal(useLine(3, 2), '3 regras, em 2 issues abertas')
  assert.equal(useLine(1, 1), '1 regra, em 1 issue aberta')
  assert.equal(useLine(2, 0), '2 regras, sem uso agora')
  assert.equal(useLine(2, undefined), '2 regras, sem uso agora')
  assert.equal(useLine(0, 0), 'sem regras ainda, sem uso agora')
})

test('who changed the copy, and the sentence', () => {
  const u = { id: 'i1', owner: 'a1', ownerName: 'Ana', add: ['Pedir revisão'], cut: ['Conferir o log depois'], froms: 1, by: 'a1' }
  assert.equal(whoWords(u), 'Ana')
  assert.equal(whoWords({ ...u, by: 'user' }), 'Você')
  assert.equal(whoWords({ ...u, by: undefined, ownerName: undefined }), 'o dono')
  assert.equal(changeSay(u), 'Ana mudou a cópia: pôs “Pedir revisão”; tirou “Conferir o log depois”')
  assert.equal(changeSay({ ...u, cut: [] }), 'Ana mudou a cópia: pôs “Pedir revisão”')
  assert.equal(changeSay({ ...u, add: [], cut: [] }), '')
  assert.equal(quoteRule('x'.repeat(80)), `“${'x'.repeat(62)}…”`)
})

test('bring: only a copy that changed and follows exactly one model', () => {
  const base = { add: ['a'], cut: [] as string[], froms: 1 }
  assert.equal(canBring(base), true)
  assert.equal(canBring({ ...base, add: [], cut: ['b'] }), true)
  assert.equal(canBring({ ...base, add: [] }), false)
  assert.equal(canBring({ ...base, froms: 2 }), false)
  assert.equal(canBring({ ...base, froms: 0 }), false)
})

test('the uses open with the changed ones first, and the closed ones are a link', () => {
  const us = [{ id: 'a', add: [], cut: [] }, { id: 'b', add: ['x'], cut: [] }, { id: 'c', add: [], cut: ['y'] }, { id: 'd', add: [], cut: [] }]
  assert.deepEqual(useOrder(us).map((u) => u.id), ['b', 'c', 'a', 'd'])
  assert.equal(useHead(0), 'Nenhuma issue aberta usa este.')
  assert.equal(useHead(2), '2 issues abertas')
  assert.equal(closedLink(2, 3), 'e 3 encerradas')
  assert.equal(closedLink(2, 1), 'e 1 encerrada')
  assert.equal(closedLink(0, 1), '1 encerrada usou')
  assert.equal(closedLink(0, 4), '4 encerradas usaram')
  assert.equal(closedLink(3, 0), '')
  assert.equal(followed({ wfFrom: ['w1', 'w2'] }, 'w2'), true)
  assert.equal(followed({}, 'w2'), false)
})
