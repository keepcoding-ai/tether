// The plan as an indented outline (extensions/issues/outline-rules.ts): marks, whys, levels, the way back and the bad lines.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { applyItem } from '../../extensions/issues/item-rules.ts'
import { applyOutline, formatOutline, parseOutline } from '../../extensions/issues/outline-rules.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc } from '../../extensions/issues/schema.ts'
import { planOf } from './issues-hold-fixture.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const code = (c: string, words: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && words.test(e.message)

const WHOLE = [
  'Base | sem ela nada anda',
  '  x Esquema',
  '  Regras | o coração',
  '    ! Casos | espera o Guga | e a Bia',
  '    . x marca o lugar',
  '- Adiado',
  '  x feito antes de parar',
  'Um \\| dois',
  '> Andando',
].join('\n')

describe('outline', () => {
  test('marks, whys and levels go in and come back the same', () => {
    // The `!` is only written back: the step goes in with no mark and is blocked with its impediment.
    const doc = planOf(emptyItems(ANA), WHOLE, ANA)
    ItemsDoc.parse(doc)
    assert.deepEqual(doc.plan.map((i) => [i.id, i.parent, i.state, i.text, i.why]), [
      ['p1', undefined, 'planned', 'Base', 'sem ela nada anda'],
      ['p2', 'p1', 'done', 'Esquema', undefined],
      ['p3', 'p1', 'planned', 'Regras', 'o coração'],
      ['p4', 'p3', 'blocked', 'Casos', 'espera o Guga | e a Bia'],
      ['p5', 'p3', 'planned', 'x marca o lugar', undefined],
      ['p6', undefined, 'parked', 'Adiado', undefined],
      ['p7', 'p6', 'done', 'feito antes de parar', undefined],
      ['p8', undefined, 'planned', 'Um | dois', undefined],
      ['p9', undefined, 'doing', 'Andando', undefined],
    ])
    assert.equal(formatOutline(doc.plan), WHOLE)
  })

  test('any text survives the way back: lone marks, bars anywhere', () => {
    let doc = emptyItems(ANA)
    const texts = ['x', '-', '> a', '| a', 'a |', 'a | | b', '|', 'a|b', 'a \\ b']
    for (const text of texts) doc = applyItem(doc, { add: { section: 'plan', text, why: '| w | x' } }, ANA).doc
    const back = applyOutline(emptyItems(ANA), { outline: formatOutline(doc.plan) }, ANA).doc
    assert.deepEqual(back.plan.map((i) => [i.text, i.why]), texts.map((t) => [t, '| w | x']))
  })

  test('it is one act: one revision, one entry; a single line is named', () => {
    const r = applyOutline(emptyItems(ANA), { outline: 'a\r\n\r\n  b\r\n' }, ANA)
    assert.deepEqual([r.doc.rev, r.changed.length, r.entries.length, r.entries[0]!.text], [1, 2, 1, 'acrescentou 2 itens no primeiro nível do plano'])
    const one = applyOutline(r.doc, { outline: 'c', under: 'p1' }, ANA)
    assert.deepEqual([one.entries[0]!.item, one.entries[0]!.text], ['p3', 'acrescentou "c" em "a"'])
  })

  test('under: at the end of that item\'s branch, its levels counted from there', () => {
    const { doc } = applyOutline(emptyItems(ANA), { outline: 'A\n  a\n    aa\nB' }, ANA)
    assert.equal(formatOutline(applyOutline(doc, { outline: 'b\n  bb', under: 'p1' }, ANA).doc.plan), 'A\n  a\n    aa\n  b\n    bb\nB')
    assert.throws(() => applyOutline(doc, { outline: 'y', under: 'p9' }, ANA), code('no-item', /p9/))
    assert.throws(() => applyOutline(doc, { outline: '1\n  2\n    3\n      4', under: 'p3' }, ANA), code('too-deep', /"4".*nível 7/))
  })

  test('one bad line refuses all, naming the line and its text', () => {
    const bad = (outline: string, words: RegExp): void => assert.throws(() => parseOutline(outline), code('bad-line', words), outline.slice(0, 40))
    bad('a\n   b', /linha 2 .*"b".*3 espaço/)
    bad('a\n\tb', /linha 2 .*tab/)
    bad('a\n\n    b', /linha 3 .*nível 3.*máximo aqui é o 2/)
    bad('  a', /linha 1 .*sem recuo/)
    bad('a\n> ', /linha 2 .*vazio/)
    bad('a\n. | so o porque', /linha 2 .*vazio/)
    bad(`a\n${'x'.repeat(501)}`, /linha 2 .*501.*500/)
    bad(`a | ${'x'.repeat(4001)}`, /linha 1 .*4001/)
    bad('> M\n  x a', /linha 2 .*"M".*marca ">"/)
    bad('a\n  ! b | espera', /linha 2 .*não nasce impedido.*motivo, saída e prazo.*issues_item \{.*"hold".*\. ! /)
    assert.equal(parseOutline('. ! b')[0]!.text, '! b')
    bad('\n \n', /sem nenhuma linha/)
  })
})
