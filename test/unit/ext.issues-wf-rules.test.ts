// The workflow on the issue's tab: the pure rules (renderer/wf-rules.ts) and what the document rules do with rules, deviations and
// the model's origin (doc-rules.ts, view-rules.ts hasBlock, quote-rules.ts itemFacts). Counts and words, never time.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { itemFacts } from '../../extensions/issues/renderer/quote-rules.ts'
import { reconcile } from '../../extensions/issues/renderer/doc-rules.ts'
import { hasBlock } from '../../extensions/issues/renderer/view-rules.ts'
import {
  applyAsk, askTitle, countWords, devLine, editText, headCount, mergeHint, originParts, originWords, propText, replaceHint, ruleLine, ruleLines, rulesTaken, sameRules, saveKind, saveName, sharedDetail, showsWorkflow, wfTakenLine, wfTakerOf,
} from '../../extensions/issues/renderer/wf-rules.ts'
import type { Deviation, IssueDocument, WfRule } from '../../extensions/issues/schema.ts'

const AT = '2026-12-12T12:00:00.000Z'
const stamp = { at: AT, by: 'a_ana', byName: 'Ana', updated: AT }
const rule = (n: number, text: string, extra: Partial<WfRule> = {}): WfRule => ({ id: `r${n}`, text, ...stamp, ...extra })
const dev = (n: number, text: string, why: string, extra: Partial<Deviation> = {}): Deviation => ({ id: `dev${n}`, text, why, ...stamp, ...extra })

const base = (extra: Partial<IssueDocument> = {}): IssueDocument => ({
  summary: { id: 'i_aaaaaaa', number: 1, title: 'Lista de guias some no tema claro', updated: AT } as never, description: '', rev: 1,
  questions: [], plan: [], yours: [], deliverables: [], ...extra,
})

describe('workflow words', () => {
  test('the count says rules and, only when there are, deviations', () => {
    assert.equal(countWords(3, 0), '3 regras')
    assert.equal(countWords(1, 1), '1 regra, 1 desvio')
    assert.equal(countWords(4, 2), '4 regras, 2 desvios')
    assert.equal(headCount(base({ workflow: [rule(1, 'a'), rule(2, 'b')], dev: [dev(1, 'x', 'y')] })), '2 regras, 1 desvio')
  })

  test('the properties row is there only while the issue has rules or deviations', () => {
    assert.equal(propText(base()), undefined)
    assert.equal(propText(base({ workflow: [], dev: [] })), undefined)
    assert.equal(propText(base({ workflow: [rule(1, 'a'), rule(2, 'b')], dev: [dev(1, 'x', 'y')] })), 'workflow: 2 regras, 1 desvio')
  })

  test('the section is drawn with rules or deviations, or while the person writes', () => {
    assert.equal(showsWorkflow(base(), false), false)
    assert.equal(showsWorkflow(base(), true), true)
    assert.equal(showsWorkflow(base({ workflow: [rule(1, 'a')] }), false), true)
    assert.equal(showsWorkflow(base({ dev: [dev(1, 'x', 'y')] }), false), true)
  })

  test('a deviation reads who did it differently and when, over the text and why', () => {
    const now = Date.parse('2026-12-12T15:00:00.000Z')
    const l = devLine(dev(2, 'fiz sem teste', 'era só um texto', { rule: 'r1' }), now)
    assert.match(l.head, /^Ana fez diferente, /)
    assert.equal(l.id, 'dev2')
    assert.equal(l.text, 'fiz sem teste')
    assert.equal(l.why, 'era só um texto')
    assert.equal(l.rule, 'r1')
    assert.notEqual(devLine(dev(2, 'fiz sem teste', 'outro motivo'), now).sig, l.sig, 'a new why redoes the row')
    assert.notEqual(ruleLine(rule(1, 'a', { block: true })).sig, ruleLine(rule(1, 'a')).sig, 'a block marks the row for the sign')
  })
})

describe('where the rules came from', () => {
  const wf = (names: string[], rules: string[], extra: object = {}): Pick<IssueDocument, 'workflow' | 'wf' | 'modelGone'> => ({
    workflow: rules.map((t, i) => rule(i + 1, t)), wf: { from: names.map((_, i) => `w_000000${i}`), fromName: names, base: ['a', 'b', 'c'] }, ...extra,
  })

  test('no origin: rules written by hand say nothing', () => {
    assert.equal(originWords({ workflow: [rule(1, 'a')] }), undefined)
  })

  test('the model and what changed here, with the count of each side', () => {
    assert.equal(originWords(wf(['Entrega'], ['a', 'b', 'c'])), 'modelo Entrega. Igual ao modelo')
    assert.equal(originWords(wf(['Entrega'], ['a', 'b', 'c', 'd', 'e'])), 'modelo Entrega. Mudou aqui: 2 regras a mais')
    assert.equal(originWords(wf(['Entrega'], ['a', 'b', 'x'])), 'modelo Entrega. Mudou aqui: 1 regra a mais, 1 a menos')
    assert.equal(originWords(wf(['Entrega'], ['a'])), 'modelo Entrega. Mudou aqui: 2 regras a menos')
  })

  test('two models read joined, and a deleted one says so', () => {
    assert.equal(originWords(wf(['Entrega', 'Revisão'], ['a', 'b', 'c'])), 'modelo Entrega e Revisão. Igual ao modelo')
    assert.equal(originWords(wf(['Entrega'], ['a', 'b', 'c'], { modelGone: true })), 'modelo Entrega, já apagado. Igual ao modelo')
  })

  test('the model name is a link to its tab; a deleted single model is plain text', () => {
    const parts = originParts(wf(['Entrega'], ['a', 'b', 'c']))!
    assert.deepEqual(parts.filter((p) => p.workflow !== undefined), [{ text: 'Entrega', workflow: 'w_0000000' }])
    assert.equal(parts.map((p) => p.text).join(''), originWords(wf(['Entrega'], ['a', 'b', 'c'])), 'the pieces say the same words')
    const gone = originParts(wf(['Entrega'], ['a', 'b', 'c'], { modelGone: true }))!
    assert.equal(gone.some((p) => p.workflow !== undefined), false, 'X, já apagado: no link')
    assert.equal(gone.map((p) => p.text).join(''), 'modelo Entrega, já apagado. Igual ao modelo')
    const two = originParts(wf(['Entrega', 'Revisão'], ['a', 'b', 'c']))!
    assert.deepEqual(two.filter((p) => p.workflow !== undefined).map((p) => p.workflow), ['w_0000000', 'w_0000001'])
    assert.equal(originParts({ workflow: [rule(1, 'a')] }), undefined)
    assert.equal(originParts({ workflow: [rule(1, 'a')], wf: { from: [], fromName: ['Velho'], base: [] } })!.some((p) => p.workflow !== undefined), false, 'a name with no id stays plain')
  })
})

describe('the text the person writes', () => {
  test('one rule per line, bullets and empty lines gone', () => {
    assert.deepEqual(ruleLines('  primeira  \r\n\n- segunda\n2) terceira\n'), ['primeira', 'segunda', 'terceira'])
  })

  test('the field starts with the rules as they are, one per line', () => {
    assert.equal(editText({ workflow: [rule(1, 'a'), rule(2, 'b')] }), 'a\nb')
    assert.equal(editText({}), '')
  })

  test('saving says whether there is nothing written, nothing changed, or something to write', () => {
    const doc = { workflow: [rule(1, 'a'), rule(2, 'b')] }
    assert.equal(saveKind('  \n', doc), 'empty')
    assert.equal(saveKind('a\nb', doc), 'same')
    assert.equal(saveKind('- a\n- b\n', doc), 'same', 'bullets do not count')
    assert.equal(saveKind('b\na', doc), 'write', 'the order is part of the rules')
    assert.equal(saveKind('a', doc), 'write')
  })
})

describe('applying a shared workflow', () => {
  test('an issue with no rules takes the model at once', () => {
    assert.deepEqual(applyAsk([], ['a', 'b']), { kind: 'apply' })
  })

  test('the same rules ask nothing', () => {
    assert.deepEqual(applyAsk(['a', 'b'], ['a', 'b']), { kind: 'same' })
    assert.deepEqual(applyAsk(['b', 'a'], ['a', 'b']), { kind: 'same' }, 'the daemon says "same" only for the same order, but the person has them all and no rule to add')
  })

  test('different rules ask Trocar, and Juntar only when something is missing', () => {
    assert.deepEqual(applyAsk(['a', 'x'], ['a', 'b', 'c']), { kind: 'ask', have: 2, take: 3, missing: 2, merge: true })
    assert.deepEqual(applyAsk(['a', 'b', 'x'], ['a', 'b']), { kind: 'ask', have: 3, take: 2, missing: 0, merge: false }, 'nothing to add: only Trocar')
    assert.deepEqual(applyAsk(['a'], ['b', 'b', 'c']), { kind: 'ask', have: 1, take: 3, missing: 2, merge: true }, 'a repeated rule counts once')
  })

  test('the words of the question', () => {
    assert.equal(askTitle(1), 'A issue já tem 1 regra')
    assert.equal(askTitle(4), 'A issue já tem 4 regras')
    assert.equal(replaceHint(5, 'Entrega'), 'ficam só as 5 de Entrega')
    assert.equal(mergeHint(2, 4), 'soma 2 às 4')
    assert.equal(sharedDetail({ rules: 1 }), '1 regra')
    assert.equal(sharedDetail({ rules: 6 }), '6 regras')
  })

  test('the name offered to a saved workflow is the issue\'s title, in one line and within the limit', () => {
    assert.equal(saveName('  Lista   de guias\nsome '), 'Lista de guias some')
    assert.ok(saveName('x'.repeat(500)).length <= 200)
  })
})

describe('rules and deviations in the document', () => {
  test('an item id tells a rule and a deviation from a deliverable (dev1 and d1 share a letter)', () => {
    const doc = base({ workflow: [rule(1, 'a', { block: true })], dev: [dev(1, 'x', 'y', { block: true })], deliverables: [{ id: 'd1', text: 'z' } as never] })
    assert.equal(hasBlock(doc, 'r1'), true)
    assert.equal(hasBlock(doc, 'dev1'), true)
    assert.equal(hasBlock(doc, 'd1'), false, 'the deliverable has none')
    assert.equal(hasBlock(base(), 'r1'), false)
  })

  test('a rule and a deviation can be quoted in the channel by their text', () => {
    const doc = base({ workflow: [rule(1, 'testar antes')], dev: [dev(1, 'não testei', 'sem tempo')] })
    assert.equal(itemFacts(doc, 'r1')?.text, 'testar antes')
    assert.equal(itemFacts(doc, 'dev1')?.text, 'não testei')
    assert.equal(itemFacts(doc, 'r9'), undefined)
  })

  test('a reading names the rules and deviations that changed, and keeps the objects of those that did not', () => {
    const old = base({ workflow: [rule(1, 'a'), rule(2, 'b')], dev: [dev(1, 'x', 'y')] })
    const fresh = base({ workflow: [rule(1, 'a'), rule(2, 'b'), rule(3, 'c')], dev: [dev(1, 'x', 'y'), dev(2, 'z', 'w')] })
    const got = reconcile(old, JSON.parse(JSON.stringify(fresh)) as IssueDocument)
    assert.deepEqual(got.ids.sort(), ['dev2', 'r3'])
    assert.equal(got.doc.workflow![0], old.workflow![0], 'the same rule keeps its object')
    assert.equal(got.doc.dev![0], old.dev![0])
    assert.equal(got.doc.workflow!.length, 3)
  })

  test('a reading with the same rules changes nothing and keeps the lists', () => {
    const old = base({ workflow: [rule(1, 'a')], dev: [dev(1, 'x', 'y')] })
    const got = reconcile(old, JSON.parse(JSON.stringify(old)) as IssueDocument)
    assert.deepEqual(got.ids, [])
    assert.equal(got.doc.workflow, old.workflow)
    assert.equal(got.doc.dev, old.dev)
  })

  test('a rule taken out is named, and a new origin or a model gone marks "wf"', () => {
    const old = base({ workflow: [rule(1, 'a'), rule(2, 'b')], wf: { from: ['w_0000000'], fromName: ['M'], base: ['a', 'b'] } })
    const fresh = base({ workflow: [rule(2, 'b')], wf: { from: ['w_0000000'], fromName: ['M'], base: ['a', 'b'] }, modelGone: true })
    const got = reconcile(old, JSON.parse(JSON.stringify(fresh)) as IssueDocument)
    assert.deepEqual(got.ids.sort(), ['r1', 'wf'])
    assert.equal(got.doc.modelGone, true)
    assert.equal(got.doc.wf?.fromName?.[0], 'M')
  })

  test('a reorder with the same rules is a change of the list, with no row to redo', () => {
    const old = base({ workflow: [rule(1, 'a'), rule(2, 'b')] })
    const got = reconcile(old, JSON.parse(JSON.stringify(base({ workflow: [rule(2, 'b'), rule(1, 'a')] }))) as IssueDocument)
    assert.deepEqual(got.doc.workflow!.map((r) => r.id), ['r2', 'r1'])
    assert.deepEqual(got.ids, [])
  })
})

describe('the rules changed by somebody else while the person writes', () => {
  test('rules that say her base or her draft tell nothing; bullets and blank lines read the same', () => {
    assert.equal(sameRules('- a\n\n2. b', 'a\nb'), true)
    assert.equal(rulesTaken('a\nb', 'a\nc', 'a\nb\nd'), true)
    assert.equal(rulesTaken('a\nb', 'a\nc', '- a\n- b'), false, 'went back to her base')
    assert.equal(rulesTaken('a\nb', 'a\nc', 'a\nc'), false, 'says what she wrote')
  })

  test('the line says who and what, and that her text wins on save; her own change elsewhere is "Você"', () => {
    assert.equal(wfTakenLine('a', 'b', undefined), 'As regras foram mudadas enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(wfTakenLine('a', 'b', 'nobody'), 'Alguém mudou as regras enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(wfTakenLine('a', 'b', { by: 'k2', byName: 'kai' }), 'kai mudou as regras enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(wfTakenLine('', 'b', { by: 'k2', byName: 'kai' }), 'kai escreveu as regras enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(wfTakenLine('a', '', { by: 'k2', byName: 'kai' }), 'kai tirou as regras enquanto você escrevia. Se você salvar, vale a sua.')
    assert.equal(wfTakenLine('a', 'b', { by: 'user', byName: 'Guga' }), 'Você mudou as regras noutra guia. Se salvar aqui, vale esta.')
  })

  test('who: the newest "workflow" line of the activity; none says nobody', () => {
    const lines = [{ by: 'a1', byName: 'ana', act: 'describe' }, { by: 'k2', byName: 'kai', act: 'workflow' }, { by: 'a1', byName: 'ana', act: 'workflow' }]
    assert.deepEqual(wfTakerOf(lines), { by: 'k2', byName: 'kai' })
    assert.equal(wfTakerOf([{ by: 'a1', byName: 'ana', act: 'deviate' }]), undefined)
  })
})
