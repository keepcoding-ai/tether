// The efforts' pure rules (extensions/efforts/rules.ts): statuses, ids, colors and contrast, attachment names.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  base36, contrastRatio, contrastWarning, isColor, isSafeId, isStatus, newEffortId, newLabelId, numberedName, oneLine, safeAttachmentName,
  STATUS_LABEL, STATUSES, statusOrder, summaryOf, type Effort,
} from '../../extensions/efforts/rules.ts'

describe('statuses', () => {
  test('five columns in order, each with a Portuguese label', () => {
    assert.deepEqual([...STATUSES], ['queued', 'doing', 'stalled', 'review', 'done'])
    assert.deepEqual(STATUSES.map((s) => STATUS_LABEL[s]), ['Na fila', 'Andando', 'Parado', 'Para conferir', 'Concluído'])
    assert.equal(statusOrder('review'), 3)
    assert.ok(isStatus('doing'))
    assert.ok(!isStatus('Andando') && !isStatus(undefined))
  })
})

describe('ids', () => {
  test('effort e_ + 7, label l_ + 6, cut from the random chunks', () => {
    assert.equal(newEffortId(() => 'ABCDEFGHIJ'), 'e_abcdefg')
    assert.equal(newLabelId(() => 'xyz'), 'l_xyzxyz')
    assert.equal(base36(() => '!!ab', 3), 'aba')
    assert.throws(() => base36(() => '!!', 3))
  })
  test('a safe id has no separators or dots', () => {
    assert.ok(isSafeId('e_abc1234'))
    for (const bad of ['', '..', 'a/b', 'a\\b', 'a.b', 'x'.repeat(65), 3]) assert.ok(!isSafeId(bad))
  })
  test('oneLine collapses any whitespace', () => assert.equal(oneLine('  a \n b\t c '), 'a b c'))
})

describe('labels: colors and contrast', () => {
  test('#rrggbb only', () => {
    assert.ok(isColor('#0a1B2c'))
    for (const bad of ['#fff', 'red', '0a1b2c', '#0a1b2cc']) assert.ok(!isColor(bad))
  })
  test('WCAG ratio: black on white is 21, same colors 1, invalid is NaN', () => {
    assert.equal(Math.round(contrastRatio('#000000', '#ffffff')), 21)
    assert.equal(contrastRatio('#336699', '#336699'), 1)
    assert.ok(Number.isNaN(contrastRatio('red', '#fff')))
  })
  test('the warning appears below 4.5 and never otherwise', () => {
    assert.equal(contrastWarning('#000000', '#ffffff'), undefined)
    assert.match(contrastWarning('#777777', '#888888')!, /abaixo de 4,5:1/)
    assert.equal(contrastWarning('nope', '#fff'), undefined)
    // #767676 on white is the classic 4.54 pass; #777777 is 4.48 and warns
    assert.equal(contrastWarning('#767676', '#ffffff'), undefined)
    assert.ok(contrastWarning('#777777', '#ffffff'))
  })
})

describe('attachment names', () => {
  test('separators, control characters and hidden names', () => {
    assert.equal(safeAttachmentName('C:\\x\\y\\plan.pdf'), 'plan.pdf')
    assert.equal(safeAttachmentName('/a/b/notes.md'), 'notes.md')
    assert.equal(safeAttachmentName('a:b?.txt'), 'a_b_.txt')
    assert.equal(safeAttachmentName('.removed'), undefined)
    assert.equal(safeAttachmentName('..'), undefined)
    assert.equal(safeAttachmentName('  '), undefined)
  })
  test('numbered names keep the extension', () => {
    assert.equal(numberedName('x.png', 1), 'x.png')
    assert.equal(numberedName('x.png', 2), 'x (2).png')
    assert.equal(numberedName('README', 3), 'README (3)')
    assert.equal(numberedName('.env', 2), '.env (2)')
  })
})

describe('summary', () => {
  test('carries the counts and drops what is empty', () => {
    const e: Effort = {
      id: 'e_1', title: 'T', status: 'doing', owner: 'a1', ownerName: 'ana', labels: ['l_1'], now: 'n',
      created: 'c', createdBy: 'user', createdByName: 'G', updated: 'u', updatedBy: 'a1', updatedByName: 'ana',
    }
    const s = summaryOf(e, 2, 3)
    assert.deepEqual(s, { id: 'e_1', title: 'T', status: 'doing', owner: 'a1', ownerName: 'ana', labels: ['l_1'], now: 'n', openDecisions: 2, attachments: 3, updated: 'u', updatedBy: 'a1' })
    assert.notEqual(s.labels, e.labels)
    const q = summaryOf(e, 1, 0, { id: 'd1', question: 'Qual?', askedBy: 'a1', askedByName: 'ana', askedAt: 't' })
    assert.deepEqual(q.question, { id: 'd1', text: 'Qual?', askedByName: 'ana' })
    assert.equal('question' in s, false)
  })
})
