// The effort pane's pure rules (extensions/efforts/renderer/effort-rules.ts): what is editable, the order of the open decisions,
// the arguments of each request, the words of the owner's state and what a click or Space on a card means.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Decision } from '../../extensions/efforts/rules.ts'
import {
  answeredDecisions, answerArgs, askArgs, closeVerb, editChange, editedOptions, optionsFieldText, effortIdOf, effortPaneId, gestureOf, linkHref, neighbourCard, openDecisions, ownerStateText, paneTitle, parseOptions,
  peekSize, sendBackText, showReview, STATUS_ROWS, textChange, titleChange,
} from '../../extensions/efforts/renderer/effort-rules.ts'

const dec = (id: string, askedAt: string, extra: Partial<Decision> = {}): Decision => ({ id, question: `q ${id}`, askedBy: 'a1', askedByName: 'Ana', askedAt, ...extra })

describe('effort pane rules', () => {
  test('the pane id and the effort id go both ways; params win', () => {
    assert.equal(effortPaneId('e_1'), 'effort:e_1')
    assert.equal(effortIdOf(undefined, 'effort:e_1'), 'e_1')
    assert.equal(effortIdOf({ effortId: 'e_2' }, 'effort:e_1'), 'e_2')
    assert.equal(effortIdOf({}, 'efforts:workbench'), undefined)
  })

  test('the text cells save only a real change; blank clears', () => {
    assert.equal(textChange('  same  ', 'same'), undefined)
    assert.equal(textChange('novo\ntexto', 'velho'), 'novo texto')
    assert.equal(textChange('  ', 'algo'), '')
    assert.equal(textChange('', undefined), undefined)
  })

  test('the title never goes empty: blank reverts, same does nothing', () => {
    assert.deepEqual(titleChange('   ', 'A'), { revert: true })
    assert.equal(titleChange(' A ', 'A'), undefined)
    assert.deepEqual(titleChange('B  c', 'A'), { save: 'B c' })
  })

  test('only http(s) addresses become links', () => {
    assert.equal(linkHref('https://x.dev/a'), 'https://x.dev/a')
    assert.equal(linkHref('javascript:alert(1)'), undefined)
    assert.equal(linkHref('x'), undefined)
    assert.equal(linkHref(undefined), undefined)
  })

  test('the five statuses are all choices; Concluir becomes Reabrir at done; Conferir only at review', () => {
    assert.deepEqual(STATUS_ROWS.map(r => (r === 'sep' ? r : 'value' in r ? r.value : '?')), ['queued', 'doing', 'stalled', 'review', 'sep', 'done'])
    assert.deepEqual(STATUS_ROWS.flatMap(r => (r !== 'sep' && 'value' in r ? [r.dot] : [])), ['queued', 'doing', 'stalled', 'review', 'done'].map(s => `var(--effort-${s})`), 'every dot is a token of the one map')
    assert.equal(closeVerb('doing'), 'close')
    assert.equal(closeVerb('done'), 'reopen')
    assert.equal(showReview('review'), true)
    assert.equal(showReview('doing'), false)
  })

  test('the open decisions stand oldest first; the answered ones leave', () => {
    const list = [dec('b', '2026-11-29T10:00:00Z'), dec('a', '2026-11-29T09:00:00Z'), dec('c', '2026-11-29T08:00:00Z', { answeredAt: '2026-11-29T08:30:00Z', answer: 'x' })]
    assert.deepEqual(openDecisions(list).map(d => d.id), ['a', 'b'])
  })

  test('the answered decisions stand newest answer first; d10 before d9 on a tie; open ones are out', () => {
    const at = (id: string, answeredAt: string): Decision => dec(id, '2026-11-29T08:00:00Z', { answeredAt, answer: 'x' })
    const list = [at('d9', '2026-11-29T09:00:00Z'), at('d1', '2026-11-29T07:00:00Z'), at('d10', '2026-11-29T09:00:00Z'), at('d3', '2026-11-29T11:00:00Z'), dec('d4', '2026-11-29T08:00:00Z')]
    assert.deepEqual(answeredDecisions(list).map(d => d.id), ['d3', 'd10', 'd9', 'd1'])
  })

  test('options are one per line, no blanks and no repeats', () => {
    assert.deepEqual(parseOptions(' sim \n\nnão\r\nsim\n'), ['sim', 'não'])
    assert.deepEqual(parseOptions(''), [])
  })

  test('ask needs a question; options ride only when there are some', () => {
    assert.equal(askArgs('e', '  ', 'a'), undefined)
    assert.deepEqual(askArgs('e', ' Qual? ', ''), { effort: 'e', question: 'Qual?' })
    assert.deepEqual(askArgs('e', 'Qual?', 'a\nb'), { effort: 'e', question: 'Qual?', options: ['a', 'b'] })
  })

  test('an answer is a choice (index 0 included) or a non-empty text', () => {
    assert.deepEqual(answerArgs('e', 'd', { choice: 0 }), { effort: 'e', decision: 'd', choice: 0 })
    assert.deepEqual(answerArgs('e', 'd', { text: ' ok ' }), { effort: 'e', decision: 'd', answer: 'ok' })
    assert.equal(answerArgs('e', 'd', { text: ' ' }), undefined)
    // The screen sends the revision it shows (0 included); the edit sends [] to remove the options.
    assert.deepEqual(answerArgs('e', 'd', { choice: 0 }, 0), { effort: 'e', decision: 'd', choice: 0, rev: 0 })
    assert.deepEqual(answerArgs('e', 'd', { text: 'ok' }, 3), { effort: 'e', decision: 'd', answer: 'ok', rev: 3 })
    const init = { question: 'Linha um\nlinha dois', options: ['a', 'b  c', 'a'] }
    const same = { question: 'Linha um\nlinha dois', optionsText: 'a\nb  c\na' }
    assert.equal(editChange('e', 'd', init, { ...same, question: '  ' }, 0), 'empty')
    assert.equal(editChange('e', 'd', init, same, 0), 'same', 'nothing changed: no request')
    assert.equal(editChange('e', 'd', init, { ...same, optionsText: '\na\n b  c \n\na\n' }, 0), 'same', 'blank lines and edge spaces are not a change')
    // Only the question changed: no `options`; the line breaks stay (trim only).
    assert.deepEqual(editChange('e', 'd', init, { ...same, question: ' Linha um\nlinha 2\n\nterceira ' }, 2), { effort: 'e', decision: 'd', rev: 2, question: 'Linha um\nlinha 2\n\nterceira' })
    // Only the options changed: no `question` (a multi-line question is not flattened); repeats and inner spaces of the list are kept.
    assert.deepEqual(editChange('e', 'd', init, { ...same, optionsText: 'a\nb  c\na\nd' }, 1), { effort: 'e', decision: 'd', rev: 1, options: ['a', 'b  c', 'a', 'd'] })
    // All the options removed: `[]`.
    assert.deepEqual(editChange('e', 'd', init, { ...same, optionsText: ' \n' }, 0), { effort: 'e', decision: 'd', rev: 0, options: [] })
    // An option that has a line break stays one option while its lines stay together.
    const multi = { question: 'Q?', options: ['x\ny', 'z'] }
    assert.equal(editChange('e', 'd', multi, { question: 'Q?', optionsText: optionsFieldText(multi.options) }, 0), 'same')
    assert.deepEqual(editedOptions('x\ny\nz\nw', multi.options), ['x\ny', 'z', 'w'])
    assert.deepEqual(editedOptions('x\nz', multi.options), ['x', 'z'])
    assert.equal(sendBackText('  '), undefined)
    assert.equal(sendBackText(' falta X '), 'falta X')
  })

  test('the owner state and the tab title have their words', () => {
    assert.equal(ownerStateText('live'), 'guia viva')
    assert.equal(ownerStateText('ended'), 'guia encerrada')
    assert.equal(ownerStateText('working'), 'trabalhando')
    assert.equal(paneTitle('Carta'), 'Carta')
    assert.equal(paneTitle(undefined), 'Frente')
  })

  test('gestures: click opens, Alt peeks, Ctrl peeks large, Space reuses the last size', () => {
    assert.equal(gestureOf(undefined), 'open')
    assert.equal(gestureOf({ alt: false, ctrl: false }), 'open')
    assert.equal(gestureOf({ alt: true, ctrl: false }), 'peek')
    assert.equal(gestureOf({ alt: false, ctrl: true }), 'peek-large')
    assert.equal(gestureOf({ alt: false, ctrl: false, space: true }), 'peek-last')
    assert.equal(peekSize('peek', 'large'), 'docked')
    assert.equal(peekSize('peek-large', 'docked'), 'large')
    assert.equal(peekSize('peek-last', 'large'), 'large')
  })

  test('arrow keys walk the column and stop at its ends', () => {
    const ids = ['a', 'b', 'c']
    assert.equal(neighbourCard(ids, 'a', 'ArrowDown'), 'b')
    assert.equal(neighbourCard(ids, 'c', 'ArrowDown'), 'c')
    assert.equal(neighbourCard(ids, 'b', 'ArrowUp'), 'a')
    assert.equal(neighbourCard(ids, 'a', 'ArrowUp'), 'a')
    assert.equal(neighbourCard(ids, 'a', 'x'), undefined)
    assert.equal(neighbourCard([], undefined, 'ArrowDown'), undefined)
  })
})

import { speechOrigin } from '../../extensions/efforts/renderer/effort-rules.ts'
describe('speechOrigin', () => {
  test('reads <channel>#<number>, by id or name, and nothing else', () => {
    assert.deepEqual(speechOrigin('c_ab12#7'), { channel: 'c_ab12', seq: 7 })
    assert.deepEqual(speechOrigin('geral-1#12'), { channel: 'geral-1', seq: 12 })
    assert.equal(speechOrigin('Guga'), undefined)
    assert.equal(speechOrigin('#12'), undefined)
    assert.equal(speechOrigin('geral#0'), undefined)
    assert.equal(speechOrigin('a b#3'), undefined)
    assert.equal(speechOrigin(undefined), undefined)
  })
})
import { isNarrow, PANE_CUT } from '../../extensions/efforts/renderer/effort-rules.ts'
describe('isNarrow', () => {
  test('cuts at the pane width, and an unmeasured pane is not narrow', () => {
    assert.equal(isNarrow(PANE_CUT - 1), true)
    assert.equal(isNarrow(PANE_CUT), false)
    assert.equal(isNarrow(1200), false)
    assert.equal(isNarrow(0), false)
    assert.equal(isNarrow(500, 400), false)
  })
})
