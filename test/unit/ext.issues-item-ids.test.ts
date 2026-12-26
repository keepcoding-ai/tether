// The ids of an issue's items with a machine's mark (`p43-k3x`): made only when an act is given a mark, read everywhere an id is
// read, ordered by number then text, and never found in prose.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { detectUrlLinks, linkTargetOfUrl } from '../../app/shared/links.ts'
import { issueUrl, ITEM_ID_RE, parseTetherUrl } from '../../app/shared/tether-url.ts'
import { addDeliverables, applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { findIssueTokens, kindOf } from '../../extensions/issues/renderer/quote-rules.ts'
import { sectionOfId } from '../../extensions/issues/renderer/doc-rules.ts'
import { machineMark } from '../../app/shared/records/ids.ts'
import { byId, CHECK_ID_RE, idMark, itemId, listOf, parseIssueRef, type Stamp } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc, readArgs, type ItemsDoc as Doc } from '../../extensions/issues/schema.ts'
import { applyUsed } from '../../extensions/issues/used-rules.ts'
import { deviate, setRules } from '../../extensions/issues/workflow-rules.ts'
import { ITEM_ID_RE as REMOTE_ID_RE, itemsArgs } from '../../src/remote/items.ts'

const ANA: Stamp = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const AWAY: Stamp = { ...ANA, mark: 'k3x' }
const ISSUE = 'i_ab12cd3'

/** One of each kind, in the same order, by who `stamp` is. */
function everyKind(stamp: Stamp): Doc {
  let { doc } = applyOutline(emptyItems(stamp), { outline: 'M\n  a' }, stamp)
  doc = askQuestion(doc, { question: 'q?' }, stamp).doc
  doc = applyItem(doc, { add: { section: 'yours', text: 'olhar' } }, stamp).doc
  doc = addDeliverables(doc, [{ text: 'A tela', passlist: ['abre'], milestone: doc.plan[0]!.id }], stamp).doc
  doc = setRules(doc, ['provar'], stamp, { said: 'mudou' }).doc
  doc = deviate(doc, { text: 'não medi', why: 'era pequeno' }, stamp, { id: stamp.by, name: stamp.byName }).doc
  return applyUsed(doc, { add: { what: 'a porta', kind: 'port', where: '7070', undo: 'fechar', until: doc.plan[1]!.id } }, stamp, { number: 7, owner: stamp.by, ownerName: stamp.byName }).doc
}
const idsOf = (d: Doc): string[] => [...d.plan, ...d.questions, ...d.yours, ...d.deliverables, ...d.deliverables.flatMap((x) => x.passlist), ...d.workflow, ...d.dev, ...d.used].map((i) => i.id)
const PLAIN = ['p1', 'p2', 'q3', 'y4', 'd5', 'c6', 'r7', 'dev8', 'u9']

describe('the next id', () => {
  test('with no mark, the ids of today; with one, every kind carries it, and the counter is the same', () => {
    const [home, away] = [everyKind(ANA), everyKind(AWAY)]
    assert.deepEqual(idsOf(home), PLAIN)
    assert.deepEqual(idsOf(away), PLAIN.map((id) => `${id}-k3x`))
    assert.equal(away.next, home.next)
    assert.deepEqual(away.used[0]!.until, { milestone: 'p2-k3x' })
    assert.deepEqual([itemId('p', 43), itemId('p', 43, 'k3x')], ['p43', 'p43-k3x'])
  })

  test('marked ids pass items.json and come back the same; a counter below one of them is refused', () => {
    const doc = everyKind(AWAY)
    assert.deepEqual(ItemsDoc.parse(JSON.parse(JSON.stringify(doc))), doc)
    // A mark of digits alone is not read as the number.
    const digits = everyKind({ ...ANA, mark: '999' })
    assert.deepEqual(ItemsDoc.parse(digits), digits)
    for (const next of [1, 5]) assert.equal(ItemsDoc.safeParse({ ...doc, next }).success, false, String(next))
  })

  test('acts find marked items and checks by their ids', () => {
    const doc = everyKind(AWAY)
    assert.equal(applyItem(doc, { ids: ['p2-k3x'], state: 'done' }, ANA).doc.plan[1]!.state, 'done')
    assert.deepEqual(applyItem(doc, { ids: ['c6-k3x'], text: 'fecha' }, ANA).doc.deliverables[0]!.passlist, [{ id: 'c6-k3x', text: 'fecha' }])
    assert.equal(readArgs('item', { issue: 1, ids: ['c6-k3x', 'dev8-k3x'] }).ids!.length, 2)
    assert.equal(readArgs('pass', { issue: 1, check: 'c6-k3x' }).check, 'c6-k3x')
    assert.equal(readArgs('block', { issue: 1, item: 'p2-k3x', text: 't' }).item, 'p2-k3x')
    assert.equal(readArgs('resource', { issue: 1, ids: ['u9-k3x'], remove: true }).ids![0], 'u9-k3x')
  })
})

describe('who uses a mark', () => {
  test('none on the machine where the issue was born, its own anywhere else', () => {
    assert.equal(idMark('m1', 'm1', 'k3x'), undefined)
    assert.equal(idMark('m1', 'm2', 'k3x'), 'k3x')
    assert.equal(idMark(undefined, 'm2', 'k3x'), 'k3x')
  })

  test('3 characters from the machine id, the same every time; others while another machine has them', () => {
    const first = machineMark('machine-a')
    assert.match(first, /^[0-9a-z]{3}$/)
    assert.equal(machineMark('machine-a'), first)
    assert.notEqual(machineMark('machine-b'), first)
    const second = machineMark('machine-a', new Set([first]))
    assert.match(second, /^[0-9a-z]{3}$/)
    assert.notEqual(second, first)
    assert.ok(![first, second].includes(machineMark('machine-a', new Set([first, second]))))
  })
})

describe('reading a marked id', () => {
  test('ordered by number, then as text', () => {
    assert.deepEqual(['p43-k3x', 'p5', 'p43-7qp', 'p100', 'p43', 'p9-zzz'].sort(byId), ['p5', 'p9-zzz', 'p43', 'p43-7qp', 'p43-k3x', 'p100'])
  })

  test('the list it belongs to, in the rules and on the screen', () => {
    assert.deepEqual(['q1-k3x', 'p43-k3x', 'y2-000', 'd3-k3x', 'r4-k3x', 'dev5-k3x'].map(listOf), ['questions', 'plan', 'yours', 'deliverables', 'workflow', 'dev'])
    assert.deepEqual([sectionOfId('d3-k3x'), kindOf('dev5-k3x')], ['deliverables', 'dev'])
    assert.match('c7-k3x', CHECK_ID_RE)
  })

  test('a link names it, and so does the reference an agent writes', () => {
    const url = issueUrl(ISSUE, 'p43-k3x')
    assert.equal(url, `tether://issue/${ISSUE}?item=p43-k3x`)
    assert.deepEqual(parseTetherUrl(url), { kind: 'issue', id: ISSUE, item: 'p43-k3x' })
    assert.deepEqual(parseIssueRef(url), { id: ISSUE, item: 'p43-k3x' })
    assert.deepEqual(linkTargetOfUrl(url), { kind: 'issue', id: ISSUE, item: 'p43-k3x' })
  })

  test('a shape that is not the mark is no id; a topic of the vision takes none', () => {
    for (const bad of ['p43-', 'p43-k3', 'p43-k3xa', 'p43-K3X', 'p43-k3x-k3x', 'p43_k3x', 'v1-k3x', 'x1-k3x', 'p0-k3x']) {
      assert.doesNotMatch(bad, ITEM_ID_RE, bad)
      assert.doesNotMatch(bad, REMOTE_ID_RE, bad)
      assert.equal(parseTetherUrl(`tether://issue/${ISSUE}?item=${bad}`), undefined, bad)
    }
    assert.match('v1', ITEM_ID_RE)
  })

  test('a device may name marked items, each verb its own kind', () => {
    assert.match('p43-k3x', REMOTE_ID_RE)
    const ask = (op: Parameters<typeof itemsArgs>[0], body: Record<string, unknown>): unknown => itemsArgs(op, { issue: 7, ...body })
    assert.deepEqual(ask('issues.read', { item: 'd3-k3x' }), { issue: 7, item: 'd3-k3x' })
    assert.deepEqual(ask('issues.resolve', { item: 'q1-k3x', answer: 'sim' }), { issue: 7, item: 'q1-k3x', answer: 'sim' })
    assert.deepEqual(ask('issues.approve', { items: ['d3', 'd3-k3x'] }), { issue: 7, items: ['d3', 'd3-k3x'] })
    assert.deepEqual(ask('issues.return', { item: 'd3-k3x' }), { issue: 7, item: 'd3-k3x' })
    assert.equal(ask('issues.resolve', { item: 'p1-k3x', answer: 'sim' }), 'bad-request')
    assert.equal(ask('issues.return', { item: 'd3-lib4' }), 'bad-request')
    for (const [act, item] of [['answer', 'q1-k3x'], ['approve', 'd3-k3x']] as const) {
      assert.deepEqual(itemsArgs('boards.act', { issue: ISSUE, do: act, item, ...(act === 'answer' ? { text: 's' } : {}) }), { issue: ISSUE, do: act, item, ...(act === 'answer' ? { text: 's' } : {}) })
    }
  })

  test('in prose, an id is never a link by itself: only a tether link is', () => {
    const prose = 'usei d3-lib e p5-api; o passo p43-k3x e c7-k3x seguem, como q1 e #p43-k3x'
    assert.deepEqual(detectUrlLinks(prose), [])
    assert.deepEqual(findIssueTokens(prose), [])
    const url = `tether://issue/${ISSUE}?item=p43-k3x`
    assert.deepEqual(detectUrlLinks(`veja ${url}.`).map((l) => l.url), [url])
    // Glued to more text, it names no item: no link rather than a wrong one.
    assert.deepEqual(detectUrlLinks(`veja ${url}-velho`), [])
  })
})
