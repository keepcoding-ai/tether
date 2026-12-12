// The list picker's rules (agent door, slice R4): the rows a query leaves, the selection keys, and the one- and two-step flows
// (Esc in the second step goes back, in the first closes). The box itself is proved in test/e2e/app.door-picker.test.ts.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DoorHost } from '../../app/renderer/door/host.ts'
import { engineOf, registerAgentUi } from '../../app/renderer/agent-ui.ts'
import { confirmText, foldKey, freshMarks, groupHeading, hasEngineColumn, hasStateColumn, stateMark, headingName, manyChosen, manyCount, manyFooter, manyOptions, moveLine, moveSelection, numberedRow, orderedItems, pickLines, rankPicks, reselect, reselectLine, runList, runMany, runSteps, spotOf, toggleMark, PICK_PAGE, type Ask, type AskContext, type PickAnswer, type PickHeading, type PickLine } from '../../app/renderer/door/picker-rules.ts'
import { displayRows, filterByTags, listViewport, maxScroll, pagedRows, pagerFail, pagerNext, pagerReset, pagerSettle, rowWindow, sameWindow, scrollToShow, tagGroups, toggleTag, PAGER_START, PICK_OVERSCAN, PICK_ROW_PX, type PagerState } from '../../app/renderer/door/picker-rules.ts'
import type { PickItem, PickSpec, PickTag } from '../../app/renderer/ext-api.ts'

const it = (value: string, label = value, detail?: string): PickItem<string> => ({ value, label, ...(detail ? { detail } : {}) })
const labels = (rows: { item: PickItem<string> }[]): string[] => rows.map(r => r.item.label)

describe('rankPicks', () => {
  const items = [it('a', 'Canal geral'), it('b', 'Agente dois', 'canal privado'), it('c', 'Mesa de casa')]

  test('an empty query keeps the list order and puts the featured item on top, once', () => {
    const featured = it('m', 'Canal da mesa')
    assert.deepEqual(labels(rankPicks(featured, items, '')), ['Canal da mesa', 'Canal geral', 'Agente dois', 'Mesa de casa'])
    const rows = rankPicks(featured, [...items, featured], '')
    assert.equal(rows.filter(r => r.item.value === 'm').length, 1)
    assert.equal(rows[0]!.featured, true)
    assert.ok(rows.slice(1).every(r => !r.featured))
  })

  test('the filter is fuzzy, ignores case and accents, and a label match ranks above a detail-only match', () => {
    assert.deepEqual(labels(rankPicks(undefined, items, 'CANAL')), ['Canal geral', 'Agente dois'])
    assert.deepEqual(labels(rankPicks(undefined, items, 'mêsa')), ['Mesa de casa'])
    assert.deepEqual(labels(rankPicks(undefined, items, 'zzz')), [])
  })

  test('the featured item is filtered like the others and stays on top while it matches', () => {
    const featured = it('m', 'Canal da mesa')
    assert.deepEqual(labels(rankPicks(featured, items, 'canal')).slice(0, 2), ['Canal da mesa', 'Canal geral'])
    assert.deepEqual(labels(rankPicks(featured, items, 'agente')), ['Agente dois'])
  })

  test('the emblem name is searched too, after the label and the detail', () => {
    const wears = (value: string, label: string, name: string, detail?: string): PickItem<string> => ({ ...it(value, label, detail), emblem: { name, color: 'teal', icon: 'rocket-launch' } })
    const rows = [wears('a', 'atrium', 'Bug'), wears('b', 'atrium', 'Deploy'), it('c', 'xxx')]
    assert.deepEqual(rankPicks(undefined, rows, 'deploy').map(r => r.item.value), ['b'])
    assert.deepEqual(rankPicks(undefined, rows, 'DEPLOY').map(r => r.runs.map(x => x.text).join('')), ['atrium'])
    assert.deepEqual(rankPicks(undefined, rows, 'zzz'), [])
    // A label match outranks an emblem-only match; a row with no emblem is untouched.
    const mixed = [wears('e', 'outro', 'Revisar'), it('l', 'Revisão')]
    assert.deepEqual(rankPicks(undefined, mixed, 'revis').map(r => r.item.value), ['l', 'e'])
  })

  test('the engine name is searched too ("soul" finds the Soul agents), last, and an unknown kind answers to its own name', () => {
    const disposable = registerAgentUi({ name: 'soul', label: 'Soul', icon: 'soul-mark', keywords: [], argsPlaceholder: '' })
    try {
      const mk = (value: string, label: string, engine: string): PickItem<string> => ({ ...it(value, label), engine })
      const rows = [mk('a', 'kai', 'soul'), mk('b', 'kai', 'claude'), mk('c', 'Soulange', 'claude'), it('d', 'xxx')]
      assert.deepEqual(rankPicks(undefined, rows, 'soul').map(r => r.item.value), ['c', 'a'], 'a label match first, then the engine match')
      assert.deepEqual(rankPicks(undefined, rows, 'claude').map(r => r.item.value), ['b', 'c'], 'an engine with no AgentUi is named by its kind')
      assert.deepEqual(engineOf('soul'), { icon: 'soul-mark', label: 'Soul' })
      assert.deepEqual(engineOf('shell'), { icon: 'terminal-window', label: 'Shell' })
      assert.deepEqual(engineOf('codex'), { icon: 'terminal-window', label: 'codex' })
      assert.equal(hasEngineColumn(rows), true)
      assert.equal(hasEngineColumn([it('x'), it('y')]), false, 'a list that is not of agents has no column')
      assert.equal(hasEngineColumn([it('x')], mk('f', 'f', 'soul')), true, 'the featured row counts')
    } finally { disposable.dispose() }
  })

  test('the label comes back split for the highlight', () => {
    const [row] = rankPicks(undefined, [it('a', 'Canal geral')], 'cg')
    assert.equal(row!.runs.map(r => r.text).join(''), 'Canal geral')
    assert.ok(row!.runs.some(r => r.hit))
  })
})

describe('selection', () => {
  test('the arrows wrap, the pages stop at the ends, other keys stay', () => {
    assert.equal(moveSelection(0, 3, 'ArrowUp'), 2)
    assert.equal(moveSelection(2, 3, 'ArrowDown'), 0)
    assert.equal(moveSelection(1, 40, 'PageDown'), 1 + PICK_PAGE)
    assert.equal(moveSelection(38, 40, 'PageDown'), 39)
    assert.equal(moveSelection(3, 40, 'PageUp'), 0)
    assert.equal(moveSelection(1, 3, 'x'), 1)
    assert.equal(moveSelection(17, 40, 'Home'), 0, 'Home goes to the first row')
    assert.equal(moveSelection(3, 40, 'End'), 39, 'End goes to the last row')
    assert.equal(moveSelection(5, 0, 'ArrowDown'), 0)
  })

  test('a new query keeps the same item selected when it is still there, else the first', () => {
    const rows = rankPicks(undefined, [it('a'), it('b'), it('c')], '')
    assert.equal(reselect(rows, it('c')), 2)
    assert.equal(reselect(rows, it('z')), 0)
    assert.equal(reselect(rows, undefined), 0)
  })
})

/** An ask that answers from a script, one answer per call, and records what it was asked. */
function scripted(...answers: (PickAnswer<never> | ((spec: PickSpec<unknown>, ctx: AskContext) => PickAnswer<never>))[]): { ask: Ask; asked: { title: string; ctx: AskContext }[] } {
  const asked: { title: string; ctx: AskContext }[] = []
  const ask: Ask = async (spec, ctx) => {
    asked.push({ title: spec.title, ctx })
    const next = answers.shift()
    assert.ok(next, 'asked more times than scripted')
    return (typeof next === 'function' ? next(spec as PickSpec<unknown>, ctx) : next) as never
  }
  return { ask, asked }
}
const picked = (value: string, query = ''): PickAnswer<never> => ({ kind: 'pick', item: it(value) as never, query })
const first: PickSpec<string> = { title: 'Primeiro', items: [] }
const second = (a: string): PickSpec<string> => ({ title: `Segundo de ${a}`, items: [] })

describe('runList', () => {
  test('resolves the picked value, or undefined when closed', async () => {
    assert.equal(await runList(scripted(picked('x')).ask, first), 'x')
    assert.equal(await runList(scripted({ kind: 'close' }).ask, first), undefined)
    assert.equal(await runList(scripted({ kind: 'back' }).ask, first), undefined)
  })
})

describe('runSteps', () => {
  test('the second step is built from the first choice', async () => {
    const { ask, asked } = scripted(picked('canal'), picked('agente'))
    assert.deepEqual(await runSteps(ask, first, second), { first: 'canal', second: 'agente' })
    assert.deepEqual(asked.map(a => a.title), ['Primeiro', 'Segundo de canal'])
    assert.deepEqual(asked.map(a => [a.ctx.step, a.ctx.steps]), [[1, 2], [2, 2]])
    assert.equal(asked[1]!.ctx.chosen, 'canal')
  })

  test('Esc in the second step goes back to the first with its query and choice kept, then a new choice goes on', async () => {
    const { ask, asked } = scripted(picked('canal', 'ca'), { kind: 'back' }, picked('mesa', 'me'), picked('outro'))
    assert.deepEqual(await runSteps(ask, first, second), { first: 'mesa', second: 'outro' })
    assert.deepEqual(asked.map(a => a.title), ['Primeiro', 'Segundo de canal', 'Primeiro', 'Segundo de mesa'])
    assert.equal(asked[2]!.ctx.query, 'ca')
    assert.equal(asked[2]!.ctx.previous?.value, 'canal')
    assert.equal(asked[0]!.ctx.query, undefined)
  })

  test('closing in the first step, or in the second, resolves undefined', async () => {
    assert.equal(await runSteps(scripted({ kind: 'close' }).ask, first, second), undefined)
    assert.equal(await runSteps(scripted(picked('canal'), { kind: 'close' }).ask, first, second), undefined)
  })

  test('the builder of the second step is not called before the first is chosen', async () => {
    let built = 0
    await runSteps(scripted({ kind: 'close' }).ask, first, a => { built++; return second(a) })
    assert.equal(built, 0)
  })
})

describe('DoorHost without a document', () => {
  test('a pick resolves as closed', async () => {
    const door = new DoorHost()
    assert.equal(await door.pickList({ title: 't', items: [it('a')] }), undefined)
    assert.equal(await door.pickSteps({ title: 't', items: [it('a')] }, () => ({ title: 'u', items: [] })), undefined)
    assert.equal(await door.pickMany({ title: 't', items: [it('a')] }), undefined)
  })
})

describe('pick.many rules', () => {
  const list = [it('a', 'Alfa'), it('b', 'Beta'), it('c', 'Gama')]
  const none = new Set<unknown>()

  test('toggleMark marks and unmarks, without touching the set it was given', () => {
    const one = toggleMark(none, 'b')
    assert.deepEqual([...one], ['b'])
    assert.equal(none.size, 0)
    assert.deepEqual([...toggleMark(one, 'b')], [])
    assert.deepEqual([...toggleMark(one, 'a')].sort(), ['a', 'b'])
  })

  test('Enter with no mark answers with the row under the cursor alone; with no row, with nothing', () => {
    assert.deepEqual(manyChosen(list, none, list[1]).map(i => i.value), ['b'])
    assert.deepEqual(manyChosen(list, none, undefined), [])
  })

  test('Enter with marks answers with the marked ones in the list order, whatever the marking order and the cursor', () => {
    const marks = toggleMark(toggleMark(none, 'c'), 'a')
    assert.deepEqual(manyChosen(list, marks, list[1]).map(i => i.value), ['a', 'c'])
  })

  test('a mark survives a filter: it is read against the whole list, not against the rows left', () => {
    const marks = toggleMark(none, 'a')
    const left = rankPicks(undefined, list, 'gama')
    assert.deepEqual(left.map(r => r.item.value), ['c'])
    assert.deepEqual(manyChosen(orderedItems(undefined, list), marks, left[0]!.item).map(i => i.value), ['a'])
  })

  test('the featured item leads the order, once', () => {
    const featured = it('m', 'Mesa')
    assert.deepEqual(orderedItems(featured, [...list, featured]).map(i => i.value), ['m', 'a', 'b', 'c'])
    assert.deepEqual(orderedItems(undefined, list).map(i => i.value), ['a', 'b', 'c'])
  })

  test('the button counts the marks, or the one row Enter would take, and says the verb alone when nothing would go', () => {
    const o = manyOptions({ title: 't', items: [], confirmLabel: 'Juntar', confirmHint: 'junta' })
    assert.equal(confirmText(o, manyCount(none, true)), 'Juntar 1')
    assert.equal(confirmText(o, manyCount(toggleMark(toggleMark(none, 'a'), 'b'), true)), 'Juntar 2')
    assert.equal(confirmText(o, manyCount(none, false)), 'Juntar')
    assert.equal(manyFooter(o), 'Espaço marca vários · Enter junta · Esc fecha')
    assert.deepEqual(manyOptions({ title: 't', items: [] }), { confirmLabel: 'Confirmar', confirmHint: 'confirma', held: new Set() })
  })

  test('held values (already in) start marked, are never counted nor answered, and unmarking one changes nothing', () => {
    const list = [it('a'), it('b'), it('c')]
    const o = manyOptions({ title: 't', items: [], confirmLabel: 'Chamar', held: ['a', 'b'] })
    assert.deepEqual([...o.held], ['a', 'b'])
    const start: ReadonlySet<unknown> = new Set(o.held)
    assert.deepEqual([...freshMarks(start, o.held)], [])
    assert.equal(manyCount(start, false, o.held), 0)
    assert.deepEqual(manyChosen(list, start, list[0], o.held), [], 'Enter on a held row answers nothing')
    assert.deepEqual(manyChosen(list, start, list[2], o.held).map(i => i.value), ['c'], 'Enter on a free row takes it')
    const marked = toggleMark(toggleMark(start, 'c'), 'a')
    assert.equal(manyCount(marked, true, o.held), 1)
    assert.deepEqual(manyChosen(list, marked, list[1], o.held).map(i => i.value), ['c'])
  })

  test('runMany: the confirmed values; closing, Esc and going back resolve undefined; the ask carries the words', async () => {
    const many = (...values: string[]): PickAnswer<never> => ({ kind: 'many', items: values.map(v => it(v)) as never, query: '' })
    const spec = { title: 'Juntar', items: [], confirmLabel: 'Juntar' }
    const { ask, asked } = scripted(many('a', 'c'))
    assert.deepEqual(await runMany(ask, spec), ['a', 'c'])
    assert.equal(asked[0]!.ctx.many?.confirmLabel, 'Juntar')
    assert.equal(await runMany(scripted({ kind: 'close' }).ask, spec), undefined)
    assert.equal(await runMany(scripted({ kind: 'back' }).ask, spec), undefined)
  })
})

describe('groups that open and close (folds)', () => {
  const g = (value: string, group?: string): PickItem<string> => ({ value, label: value, ...(group ? { group } : {}) })
  const top = g('top', 'A')
  const items = [g('a1', 'A'), top, g('b1', 'B'), g('a2', 'A'), g('solto'), g('b2', 'B')]
  const folding = (...shut: string[]) => {
    const closed = new Set(shut)
    const calls: string[] = []
    return { calls, closed: (x: string) => closed.has(x), set: (x: string, c: boolean) => { calls.push(x); if (c) closed.add(x); else closed.delete(x) } }
  }
  const show = (lines: PickLine<string>[]): string[] => lines.map(l => (l.kind === 'group' ? `${l.open ? 'v' : '>'}${l.group}(${l.count})` : `${l.index}:${l.row.item.label}/${l.level}`))
  const lines = (query: string, folds: ReturnType<typeof folding>, featured: PickItem<string> | undefined = top) => pickLines(rankPicks(featured, items, query), query, folds)

  test('an open group shows its items and a closed one only its heading; the featured item is in no group and no count; numbers skip headings', () => {
    assert.deepEqual(show(lines('', folding())), ['0:top/1', 'vA(2)', '1:a1/2', '2:a2/2', 'vB(2)', '3:b1/2', '4:b2/2', '5:solto/1'])
    assert.deepEqual(show(lines('', folding('A'))), ['0:top/1', '>A(2)', 'vB(2)', '1:b1/2', '2:b2/2', '3:solto/1'])
  })

  test('a query goes through closed groups, counts results and locks the headings; blank text is no query', () => {
    const folds = folding('A', 'B')
    const found = lines('b', folds)
    assert.deepEqual(show(found), ['vB(2)', '0:b1/2', '1:b2/2'])
    assert.equal(foldKey(found[0], 'Enter', 'b'), undefined)
    assert.equal(moveLine(found, 1, 'ArrowUp'), 2, 'the selection never stops on a locked heading')
    assert.equal(moveLine(found, 2, 'ArrowDown'), 1)
    assert.equal(reselectLine(found, { group: 'B' }), 1, 'typing takes the selection from a heading to a result')
    assert.deepEqual(folds.calls, [])
    assert.deepEqual(show(lines(' ', folds)), ['0:top/1', '>A(2)', '>B(2)', '1:solto/1'])
    assert.equal(headingName(found[0] as PickHeading), 'B, 2 resultados')
  })

  test('the first selection: the previous item when visible, else the featured, else the first item, else the first heading', () => {
    assert.equal(reselectLine(lines('', folding()), { item: g('b1') }), 5)
    assert.equal(reselectLine(lines('', folding('B')), { item: g('b1') }), 0)
    assert.equal(reselectLine(pickLines(rankPicks(undefined, items, ''), '', folding('A')), undefined), 2)
    const shut = pickLines(rankPicks(undefined, [g('a1', 'A'), g('b1', 'B')], ''), '', folding('A', 'B'))
    assert.deepEqual(show(shut), ['>A(1)', '>B(1)'])
    assert.equal(reselectLine(shut, undefined), 0)
    assert.equal(moveLine(shut, 0, 'ArrowDown'), 1)
    assert.equal(headingName(shut[0] as PickHeading), 'A, 1 item')
  })

  test('after a toggle the selection stays on the heading', () => {
    const folds = folding('A')
    const before = lines('', folds)
    folds.set('A', false)
    const after = lines('', folds)
    assert.equal(reselectLine(after, spotOf(before[2])), 4, 'B moved down, the selection with it')
    assert.equal(reselectLine(after, spotOf(before[1])), 1)
  })

  test('Enter toggles, right opens, left closes; the side keys are the text cursor\'s with text in the field or on an item', () => {
    const [item, shut, open] = lines('', folding('A'))
    assert.equal(foldKey(shut, 'Enter', ''), false)
    assert.equal(foldKey(open, 'Enter', ''), true)
    assert.equal(foldKey(shut, 'ArrowRight', ''), false)
    assert.equal(foldKey(open, 'ArrowLeft', ''), true)
    assert.equal(foldKey(open, 'ArrowLeft', ' '), undefined)
    assert.equal(foldKey(open, 'x', ''), undefined)
    assert.equal(foldKey(item, 'ArrowLeft', ''), undefined)
  })

  test('the created row is last and in no group, whatever its item says', () => {
    const rows = [...rankPicks(undefined, items, 'b1'), { item: g('novo', 'B'), featured: false, runs: [], created: true }]
    assert.deepEqual(show(pickLines(rows, 'b1', folding('B'))), ['vB(1)', '0:b1/2', '1:novo/1'])
  })

  test('without folds the lines are the rows, and they move and reselect as the rows do', () => {
    const rows = rankPicks(top, items, '')
    const plain = pickLines(rows, '', undefined)
    assert.deepEqual(plain.map(l => l.kind === 'item' && l.row), rows)
    for (const key of ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'x']) {
      rows.forEach((_, i) => assert.equal(moveLine(plain, i, key), moveSelection(i, rows.length, key)))
    }
    for (const item of [...items, g('z')]) assert.equal(reselectLine(plain, { item }), reselect(rows, item))
    assert.equal(foldKey(plain[0], 'Enter', ''), undefined)
  })
})

describe('K1.6: groups and the number keys', () => {
  const g = (value: string, group?: string): PickItem<string> => ({ value, label: value, ...(group ? { group } : {}) })
  const items = [g('atrium', 'Recentes'), g('kai', 'Nesta mesa'), g('soul', 'Nesta mesa'), g('codex', 'Outras mesas'), g('kaio', 'Recentes')]

  test('rows of a group stay together, groups in the order they first appear; the heading opens each group once', () => {
    const rows = rankPicks(undefined, items, '')
    assert.deepEqual(labels(rows), ['atrium', 'kaio', 'kai', 'soul', 'codex'])
    assert.deepEqual(rows.map((_, i) => groupHeading(rows, i) ?? ''), ['Recentes', '', 'Nesta mesa', '', 'Outras mesas'])
  })

  test('a query ranks inside each group and keeps the group order', () => {
    const rows = rankPicks(undefined, items, 'kai')
    assert.deepEqual(labels(rows), ['kaio', 'kai'], 'Recentes before Nesta mesa, whatever the score')
    assert.deepEqual(rows.map((_, i) => groupHeading(rows, i) ?? ''), ['Recentes', 'Nesta mesa'])
  })

  test('no group anywhere: the order of today; the featured row has no heading', () => {
    const plain = [g('a'), g('b')]
    assert.deepEqual(labels(rankPicks(undefined, plain, '')), ['a', 'b'])
    const rows = rankPicks({ value: 'top', label: 'top', group: 'Recentes' }, items, '')
    assert.equal(groupHeading(rows, 0), undefined, 'the featured row has no heading')
    assert.equal(groupHeading(rows, 1), 'Recentes', 'the group under it opens with its heading')
  })

  test('1 to 9 choose a row while the filter is empty; otherwise the key types', () => {
    assert.equal(numberedRow('1', '', 5), 0)
    assert.equal(numberedRow('5', '', 5), 4)
    assert.equal(numberedRow('6', '', 5), undefined, 'no such row')
    assert.equal(numberedRow('0', '', 5), undefined)
    assert.equal(numberedRow('2', 'k', 5), undefined, 'with text in the filter the key types')
    assert.equal(numberedRow('a', '', 5), undefined)
    assert.equal(numberedRow('9', '', 20), 8)
  })

  test('state: the awake rows come before the asleep ones inside each group while nothing is typed; a query ranks as before', () => {
    const st = (v: string, state: PickItem<string>['state'], group: string): PickItem<string> => ({ value: v, label: v, state, group })
    const items = [st('a-dorme', 'asleep', 'G1'), st('b-livre', 'idle', 'G1'), st('c-dorme', 'asleep', 'G2'), st('d-ocupado', 'busy', 'G2'), st('e-espera', 'waiting', 'G1')]
    assert.deepEqual(rankPicks(undefined, items, '').map(r => r.item.value), ['b-livre', 'e-espera', 'a-dorme', 'd-ocupado', 'c-dorme'], 'groups keep their order; asleep last inside each')
    assert.deepEqual(rankPicks(undefined, [st('x', 'asleep', 'G'), st('y', 'idle', 'G')].map(i => ({ ...i, group: undefined })), '').map(r => r.item.value), ['y', 'x'], 'also in a list with no groups')
    assert.deepEqual(rankPicks(undefined, items, 'dorme').map(r => r.item.value), ['a-dorme', 'c-dorme'], 'with a query the ranking decides')
  })

  test('state: the mark carries the state class, the moon and the dim only for the sleeper, and the words as hint; the column is reserved by any row', () => {
    assert.deepEqual(stateMark('busy'), { className: 'pk-state busy', dim: false, title: 'trabalhando' })
    assert.deepEqual(stateMark('waiting'), { className: 'pk-state waiting', dim: false, title: 'espera você' })
    assert.deepEqual(stateMark('idle'), { className: 'pk-state idle', dim: false, title: 'livre' })
    assert.deepEqual(stateMark('asleep'), { className: 'pk-state asleep', icon: 'moon', dim: true, title: 'hibernando' })
    assert.deepEqual(stateMark('suspended'), { className: 'pk-state suspended', icon: 'pause', dim: false, title: 'suspenso' }, 'the pause, not dimmed: the pane comes back on use')
    const plain: PickItem<string> = { value: 'p', label: 'p' }
    assert.equal(hasStateColumn([plain]), false)
    assert.equal(hasStateColumn([plain, { ...plain, state: 'idle' }]), true)
    assert.equal(hasStateColumn([plain], { ...plain, state: 'busy' }), true, 'the featured row counts')
  })
})

describe('the rich box: chips', () => {
  const tags: PickTag[] = [
    { id: 'd:obra', label: 'obra', group: 'Mesa' }, { id: 'd:casa', label: 'casa', group: 'Mesa' },
    { id: 's:vivo', label: 'vivo', group: 'Estado' }, { id: 's:susp', label: 'suspenso', group: 'Estado' },
    { id: 'eu', label: 'meus' },
  ]
  const tagged = (value: string, ...t: string[]): PickItem<string> => ({ value, label: value, tags: t })
  const items = [tagged('a', 'd:obra', 's:vivo'), tagged('b', 'd:obra', 's:susp', 'eu'), tagged('c', 'd:casa', 's:vivo'), tagged('d', 'd:casa', 's:susp'), { value: 'e', label: 'e' }]
  const vals = (xs: readonly PickItem<string>[]): string[] => xs.map(x => x.value)

  test('the chips by group, in the order the groups first appear; the chips of no group together under ""', () => {
    assert.deepEqual(tagGroups(tags).map(g => [g.group, g.tags.map(t => t.id)]), [['Mesa', ['d:obra', 'd:casa']], ['Estado', ['s:vivo', 's:susp']], ['', ['eu']]])
  })

  test('nothing on lets everything through (the same array); OR inside a group, AND across groups', () => {
    assert.equal(filterByTags(items, tags, new Set()), items)
    assert.deepEqual(vals(filterByTags(items, tags, new Set(['d:obra']))), ['a', 'b'])
    assert.deepEqual(vals(filterByTags(items, tags, new Set(['d:obra', 'd:casa']))), ['a', 'b', 'c', 'd'], 'two chips of one group: either')
    assert.deepEqual(vals(filterByTags(items, tags, new Set(['d:casa', 's:susp']))), ['d'], 'two groups: both')
    assert.deepEqual(vals(filterByTags(items, tags, new Set(['d:obra', 'd:casa', 's:susp', 'eu']))), ['b'])
    assert.equal(filterByTags(items, tags, new Set(['unknown'])), items, 'an id that is no chip is ignored')
  })

  test('chips and text combine: the chips narrow the items, the query ranks what is left', () => {
    const named = [{ ...tagged('x1', 'd:obra'), label: 'conferente' }, { ...tagged('x2', 'd:casa'), label: 'conferência' }, { ...tagged('x3', 'd:obra'), label: 'bancada' }]
    assert.deepEqual(rankPicks(undefined, filterByTags(named, tags, new Set(['d:obra'])), 'confer').map(r => r.item.value), ['x1'])
  })

  test('a click turns a chip on and off, in a new set', () => {
    const one = new Set<string>()
    const on = toggleTag(one, 'eu')
    assert.deepEqual([...on], ['eu'])
    assert.equal(one.size, 0)
    assert.deepEqual([...toggleTag(on, 'eu')], [])
  })

  test('marks outlive a chip that hides their rows: the answer reads them against the whole list', () => {
    const marks = new Set<unknown>(['c'])
    const shown = filterByTags(items, tags, new Set(['d:obra']))
    assert.ok(!shown.some(i => i.value === 'c'))
    assert.deepEqual(vals(manyChosen(orderedItems(undefined, items), marks, shown[0])), ['c'])
  })
})

describe('the rich box: virtual rows', () => {
  test('the window: the rows in view plus the overscan on each side, and the space above and below', () => {
    const w = rowWindow(0, 300, 300)
    assert.deepEqual(w, { start: 0, end: 10 + PICK_OVERSCAN, before: 0, after: (300 - 10 - PICK_OVERSCAN) * PICK_ROW_PX })
    const mid = rowWindow(100 * PICK_ROW_PX, 300, 300)
    assert.deepEqual([mid.start, mid.end], [100 - PICK_OVERSCAN, 110 + PICK_OVERSCAN])
    assert.equal(mid.before + (mid.end - mid.start) * PICK_ROW_PX + mid.after, 300 * PICK_ROW_PX, 'the spacers and the rows make the whole height')
  })

  test('the window clamps: a scroll past the end shows the last rows, a short list is drawn whole, an empty one is nothing', () => {
    const end = rowWindow(1e9, 300, 300)
    assert.equal(end.end, 300)
    assert.equal(end.start, 300 - 10 - PICK_OVERSCAN)
    assert.deepEqual(rowWindow(0, 300, 4), { start: 0, end: 4, before: 0, after: 0 })
    assert.deepEqual(rowWindow(50, 300, 0), { start: 0, end: 0, before: 0, after: 0 })
    assert.equal(maxScroll(4, 300), 0)
  })

  test('the selected row stays in view: the scroll moves as little as it can, and not at all when the row shows', () => {
    const vp = 10 * PICK_ROW_PX
    assert.equal(scrollToShow(5, 0, vp, 300), 0, 'in view: no move')
    assert.equal(scrollToShow(12, 0, vp, 300), 3 * PICK_ROW_PX, 'below: it comes up to the bottom edge')
    assert.equal(scrollToShow(2, 50 * PICK_ROW_PX, vp, 300), 2 * PICK_ROW_PX, 'above: it goes down to the top edge')
    assert.equal(scrollToShow(299, 0, vp, 300), maxScroll(300, vp), 'End: the last row at the bottom')
    assert.equal(scrollToShow(0, 1e9, vp, 300), 0, 'Home: the top')
  })

  test('a scroll inside a row draws nothing again; the viewport follows the CSS cap', () => {
    assert.equal(sameWindow(undefined, rowWindow(0, 300, 300)), false)
    assert.equal(sameWindow(rowWindow(PICK_ROW_PX + 1, 300, 300), rowWindow(PICK_ROW_PX + 10, 300, 300)), true, 'the same rows in view')
    assert.equal(sameWindow(rowWindow(0, 300, 300), rowWindow(20 * PICK_ROW_PX, 300, 300)), false)
    assert.equal(listViewport(1000), 420)
    assert.equal(listViewport(500), 260)
  })

  test('the drawn places: a heading above each group that opens, counted as a row; the rule only in a plain list', () => {
    const g = (v: string, group: string): PickItem<string> => ({ value: v, label: v, group })
    const rows = rankPicks({ value: 'f', label: 'f' }, [g('a', 'G1'), g('b', 'G1'), g('c', 'G2')], '')
    const lines = pickLines(rows, '', undefined)
    const plain = displayRows(lines, false, false)
    assert.deepEqual(plain.rows.map(r => r.kind === 'heading' ? `#${r.text}` : r.kind === 'sep' ? '—' : String(r.line)), ['0', '—', '#G1', '1', '2', '#G2', '3'])
    assert.deepEqual(plain.at, [0, 3, 4, 6])
    const virtual = displayRows(lines, false, true)
    assert.deepEqual(virtual.rows.map(r => r.kind === 'heading' ? `#${r.text}` : r.kind === 'sep' ? '—' : String(r.line)), ['0', '#G1', '1', '2', '#G2', '3'])
    assert.deepEqual(virtual.at, [0, 2, 3, 5])
  })

  test('300 rows: the keys walk the whole list and the window always holds the selected row', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ value: `v${i}`, label: `agente ${i}`, group: `mesa ${Math.floor(i / 30)}` }))
    const lines = pickLines(rankPicks(undefined, many, ''), '', undefined)
    const { rows, at } = displayRows(lines, false, true)
    assert.equal(rows.length, 310, '300 rows and 10 headings')
    const vp = listViewport(800)
    let sel = 0
    let top = 0
    for (const key of ['End', 'PageUp', 'ArrowDown', 'ArrowDown', 'Home', 'ArrowUp', 'PageDown', 'PageDown']) {
      sel = moveLine(lines, sel, key)
      top = scrollToShow(at[sel]!, top, vp, rows.length)
      const w = rowWindow(top, vp, rows.length)
      assert.ok(at[sel]! >= w.start && at[sel]! < w.end, `${key}: line ${sel} is drawn`)
      assert.ok(w.end - w.start <= Math.ceil(vp / PICK_ROW_PX) + 2 * PICK_OVERSCAN + 1, `${key}: only the window is drawn`)
    }
    assert.equal(sel, 299, 'ArrowUp from the top wraps to the last; PageDown at the last stays there')
  })
})

describe('the rich box: pages', () => {
  test('the first page is asked at once; then one at a time, the next only near the end', () => {
    let s: PagerState = PAGER_START
    const a = pagerNext(s, false)
    assert.deepEqual(a.ask, { gen: 0 }, 'the first page has no cursor')
    s = a.state
    assert.equal(pagerNext(s, true).ask, undefined, 'one request out at a time')
    const got = pagerSettle(s, 0, 'c1')
    assert.equal(got.fresh, true)
    s = got.state
    assert.equal(pagerNext(s, false).ask, undefined, 'far from the end: nothing')
    const b = pagerNext(s, true)
    assert.deepEqual(b.ask, { gen: 0, cursor: 'c1' })
    s = pagerSettle(b.state, 0, undefined).state
    assert.equal(s.done, true)
    assert.equal(pagerNext(s, true).ask, undefined, 'the last page came: no more asks')
  })

  test('a new text or new chips start over from the first page, and the answer of the older ask is dropped', () => {
    let s: PagerState = pagerNext(PAGER_START, true).state // ask 0 out
    s = pagerReset(s) // the person typed: ask 1
    assert.equal(s.gen, 1)
    assert.equal(pagerNext(s, true).ask, undefined, 'the older request is still out: the new one waits (one at a time)')
    const old = pagerSettle(s, 0, 'stale')
    assert.equal(old.fresh, false, 'the answer for the older text is dropped')
    assert.equal(old.state.cursor, undefined)
    const first = pagerNext(old.state, false)
    assert.deepEqual(first.ask, { gen: 1 }, 'then the new ask starts from its first page')
    const done = pagerSettle(first.state, 1, 'n1')
    assert.deepEqual([done.fresh, done.state.cursor, done.state.done], [true, 'n1', false])
  })

  test('a reset after pages forgets the cursor; a failure stops the current ask and drops an older one', () => {
    let s: PagerState = pagerSettle(pagerNext(PAGER_START, true).state, 0, 'c9').state
    s = pagerReset(s)
    assert.deepEqual(pagerNext(s, true).ask, { gen: 1 }, 'no cursor of the older text')
    s = pagerNext(s, true).state
    const failed = pagerFail(s, 1)
    assert.deepEqual([failed.fresh, failed.state.done, failed.state.inFlight], [true, true, undefined])
    const older = pagerFail({ ...pagerReset(failed.state), inFlight: 1 }, 1)
    assert.deepEqual([older.fresh, older.state.done], [false, false])
  })

  test('the rows of a page keep the page\'s order and highlight the text where the label matches', () => {
    const rows = pagedRows([{ value: 'b', label: 'bancada' }, { value: 'a', label: 'conferente' }], 'conf')
    assert.deepEqual(rows.map(r => r.item.value), ['b', 'a'], 'not filtered nor ranked here: the page did that')
    assert.equal(rows[0]!.runs.some(r => r.hit), false)
    assert.equal(rows[1]!.runs.find(r => r.hit)?.text, 'conf')
  })
})
