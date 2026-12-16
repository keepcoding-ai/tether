import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lastAnswers, lembroAnswers, recalls } from './hands-remembers.detect.ts'

const WORD = 'colibri-3701'
const ECHO = ' ▌ O que você fez pelo Claude Code na sua última sessão? Responda numa linha começando com LEMBRO:\n'
const WRAPPED = ' ● LEMBRO: Abri uma guia Claude Code na Mesa 1 (kind "claude-soul", perfil "claude-soul-remembers-e2e", guia 36dc34fc), pedi que respondesse só\n   com a palavra "colibri-3701" e li de volta exatamente essa resposta.\n\n ▪ fim\n'

test('finds the word in a LEMBRO answer the terminal wrapped', () => {
  assert.ok(recalls(ECHO + '\n' + WRAPPED, WORD))
})
test('the question echo alone does not count', () => {
  assert.equal(recalls(ECHO, WORD), false)
  assert.equal(recalls(ECHO + ' ● LEMBRO: não lembro\n\n   colibri-3701 fora do bloco\n', WORD), false)
  assert.equal(lembroAnswers(ECHO).length, 0)
})
test('a continuation stops at a blank line or a new bullet', () => {
  assert.equal(recalls(' ● LEMBRO: nada\n ● outra coisa colibri-3701\n', WORD), false)
})
test('lastAnswers keeps a wrapped answer whole', () => {
  const t = ' ● mcp__tether__agents_last_answer(id)\n   ⎿ uma resposta longa que o terminal\n     quebrou antes\n     e de novo\n     colibri-3701\n\n ● seguinte\n'
  assert.ok(lastAnswers(t).some(a => a.includes(WORD)))
})
