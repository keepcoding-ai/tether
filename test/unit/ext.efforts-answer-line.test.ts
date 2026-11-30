// The line the tether speaks when a decision is answered or opened again (extensions/efforts/rules.ts): pure text.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ANSWER_LINE_MAX, answeredLine, reopenedLine } from '../../extensions/efforts/rules.ts'

describe('efforts: the line of an answered decision', () => {
  test('says who answered, the question and the answer', () => {
    assert.equal(answeredLine('Guga', 'Telha ou laje?', 'laje'), 'Guga respondeu a decisão «Telha ou laje?»: laje')
  })
  test('a long free answer is cut with an ellipsis and says where the whole one is', () => {
    const line = answeredLine('Guga', 'P?', 'x'.repeat(ANSWER_LINE_MAX + 50))
    assert.ok(line.includes('x'.repeat(ANSWER_LINE_MAX) + '…'))
    assert.ok(!line.includes('x'.repeat(ANSWER_LINE_MAX + 1)))
    assert.ok(line.endsWith('a resposta inteira está na frente)'))
  })
  test('an answer of exactly the limit is kept whole', () => {
    const a = 'y'.repeat(ANSWER_LINE_MAX)
    assert.equal(answeredLine('G', 'P?', a), `G respondeu a decisão «P?»: ${a}`)
  })
  test('reopening', () => {
    assert.equal(reopenedLine('Guga', 'Telha ou laje?'), 'Guga reabriu a decisão «Telha ou laje?»')
  })
})
