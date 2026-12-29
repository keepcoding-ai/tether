// The plan's accordion without DOM: which rows are on show, in what order and with what words; what the person folds lasts through
// changes of the plan; revealing an item; and the arithmetic of the window, with counts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CARD_END, foldEverything, foldState, guessExtent, isFold, OVERSCAN, piecesOf, planRows, reveal, rowAfter, rowDescription, rowName, rowShowing, spanAt, toggleFold, TOP_GAP, topsOf,
  type PlanFolds, type PlanRow,
} from '../../extensions/issues/renderer/plan-rows.ts'
import { derivePlan } from '../../extensions/issues/plan-walk.ts'
import type { PlanItem, PlanState } from '../../extensions/issues/schema.ts'

const AT = '2026-12-12T10:00:00.000Z'
/** "id state parent? | text | why": the plan in lines. */
const planOf = (...lines: string[]): PlanItem[] => lines.map((l) => {
  const [head, text, why] = l.split('|').map((s) => s.trim())
  const [id, state, parent] = head!.split(/\s+/)
  return { id: id!, text: text || id!, ...(why ? { why } : {}), state: state as PlanState, ...(parent ? { parent } : {}), at: AT, by: 'a1', byName: 'ana', updated: AT }
})
const rowsOf = (plan: PlanItem[], folds: PlanFolds = {}, light = false): PlanRow[] => planRows(derivePlan(plan), folds, light).rows
const keys = (rows: PlanRow[]): string => rows.map((r) => r.key).join(' ')

const PLAN = planOf(
  'p1 planned', 'p2 done p1', 'p3 done p1',
  'p4 planned', 'p5 done p4', 'p6 done p4', 'p7 doing p4 | Escrever', 'p8 planned p4', 'p9 doing p8 | Parte', 'p10 blocked p8 | Outra | espera a rede',
  'p11 planned | Rede', 'p12 done p11', 'p13 blocked p11 | Escolher | espera você', 'p14 planned p11',
  'p15 planned | Fim | depois da rede', 'p16 planned p15', 'p17 parked p15',
)

test('the current and the blocked milestones are open, the others only a strip with counts', () => {
  const rows = rowsOf(PLAN)
  assert.equal(keys(rows), 'p1 p4 p5+ p7 p8 p11 p12 p13 p14 p15')
  const [done, here, run, , group] = rows as [PlanRow, PlanRow, PlanRow, PlanRow, PlanRow]
  assert.ok(done.kind === 'milestone' && !done.open && done.word === 'feito' && !done.here)
  assert.ok(here.kind === 'milestone' && here.open && here.here)
  assert.deepEqual(here.counts, { done: 2, doing: 2, blocked: 0, all: 4 })
  assert.ok(run.kind === 'run' && run.label === '2 tarefas feitas' && run.peek === 'p6 · p5' && !run.open)
  // A closed group says what is stuck, with its reason, and what runs.
  assert.ok(group.kind === 'task' && group.open === false)
  assert.deepEqual(group.says.map((s) => [s.label, s.text, s.why, s.more]), [['impedido', 'Outra', 'espera a rede', 0], ['fazendo', 'Parte', undefined, 0]])
  assert.equal(rowDescription(group), 'impedido: Outra: espera a rede. fazendo: Parte')
  const last = rows.at(-1)!
  assert.ok(last.kind === 'milestone' && last.counts.all === 1, 'a parked child is not counted')
  assert.equal(rowName(last), 'Fim, a fazer, 0 de 1')
  assert.equal(rowName(here), 'p4, fazendo, 2 de 4, estamos aqui')
})

test('levels, positions and the way up', () => {
  const rows = rowsOf(PLAN, { 'p5+': true, p8: true })
  const of = (key: string): PlanRow => rows.find((r) => r.key === key)!
  assert.deepEqual([of('p1'), of('p4'), of('p15')].map((r) => [r.level, r.pos, r.size, r.up]), [[1, 1, 4, undefined], [1, 2, 4, undefined], [1, 4, 4, undefined]])
  assert.deepEqual([of('p5+'), of('p6'), of('p8'), of('p10')].map((r) => [r.level, r.pos, r.size, r.up, r.card]),
    [[2, 1, 3, 'p4', 'p4'], [3, 2, 2, 'p5+', 'p4'], [2, 3, 3, 'p4', 'p4'], [3, 2, 2, 'p8', 'p4']])
})

test('what the person folded lasts through any change; what she did not touch follows the plan', () => {
  let folds: PlanFolds = {}
  const toggle = (plan: PlanItem[], key: string): void => { const v = derivePlan(plan); folds = toggleFold(v, folds, planRows(v, folds).rows.find((r) => r.key === key)!) }
  toggle(PLAN, 'p4') // closes the current one
  toggle(PLAN, 'p1') // opens a finished one
  assert.deepEqual(folds, { p4: false, p1: true })
  // p13 is no longer stuck: its milestone closes by itself. p4, still the current one, stays closed; p1 stays open.
  const later = PLAN.map((p) => (p.id === 'p13' ? { ...p, state: 'done' as const } : p))
  assert.equal(keys(rowsOf(later, folds)), 'p1 p2+ p4 p11 p15')
  assert.equal(keys(rowsOf(later)), 'p1 p4 p5+ p7 p8 p11 p15')
  // A run opened stays open when a neighbour joins it at either end.
  folds = {}
  toggle(PLAN, 'p5+')
  const grown = PLAN.map((p) => (p.id === 'p7' ? { ...p, state: 'done' as const } : p))
  grown.splice(4, 0, ...planOf('p20 done p4'))
  const run = rowsOf(grown, folds)[2]!
  assert.ok(run.kind === 'run' && run.key === 'p20+' && run.open && run.ids.length === 4)
  toggle(grown, 'p20+')
  assert.deepEqual(folds, {})
  // What was said of an item that left the plan goes.
  assert.deepEqual(toggleFold(derivePlan(PLAN), { p99: true, 'p98+': true }, rowsOf(PLAN)[0]!), { p1: true })
})

test('a plan with no milestones: plain lines, no strip; the light form has no runs and fewer words', () => {
  const flat = planOf('p1 done', 'p2 done', 'p3 doing', 'p4 blocked', 'p5 planned')
  assert.deepEqual(rowsOf(flat).map((r) => [r.key, r.kind]), [['p1+', 'run'], ['p3', 'task'], ['p4', 'task'], ['p5', 'task']])
  const light = rowsOf(flat, {}, true)
  assert.equal(keys(light), 'p1 p2 p3 p4 p5')
  assert.deepEqual(light.map((r) => (r.kind === 'task' ? r.word : '?')), ['', '', '', 'impedido', ''])
  assert.ok(light.every((r) => !isFold(r)))
})

test('reveal opens the way down to an item and nothing else', () => {
  const view = derivePlan(PLAN)
  assert.deepEqual(reveal(view, {}, 'p2'), { p1: true, 'p2+': true })
  assert.deepEqual(reveal(view, { p4: false }, 'p9'), { p4: true, p8: true })
  const folds = {}
  assert.equal(reveal(view, folds, 'p7'), folds, 'already on show: the same folds')
  assert.equal(reveal(view, folds, 'p99'), folds)
  for (const id of view.at.keys()) assert.ok(rowsOf(PLAN, reveal(view, {}, id)).some((r) => r.key === id), id)
})

test('where the keyboard goes when its row leaves', () => {
  const old = planRows(derivePlan(PLAN))
  const to = (plan: PlanItem[], key: string): string | undefined => {
    const v = derivePlan(plan)
    const l = planRows(v)
    const i = rowAfter(old, v, l, key)
    return i === undefined ? undefined : l.rows[i]!.key
  }
  assert.equal(to(PLAN.filter((p) => p.id !== 'p13'), 'p13'), 'p11', 'its milestone is no longer stuck and closed: the strip has it')
  assert.equal(to(PLAN.filter((p) => p.id !== 'p7'), 'p7'), 'p8', 'the next one')
  assert.equal(to(PLAN.slice(0, 14), 'p15'), 'p14', 'no next one: the one before')
  assert.equal(to(PLAN.map((p) => (p.id === 'p7' ? { ...p, state: 'done' } : p)), 'p7'), 'p5+', 'finished: the run that has it now')
  assert.equal(to([], 'p7'), undefined)
  const v = derivePlan(PLAN)
  assert.equal(old.rows[rowShowing(v, old, 'p10')!]!.key, 'p8')
})

// ---- the window ------------------------------------------------------------------------------

const BIG: PlanItem[] = Array.from({ length: 40 }, (_, m) => planOf(`m${m} planned`, ...Array.from({ length: 49 }, (_, k) => `m${m}k${k} planned m${m}`))).flat()
const ALL: PlanFolds = Object.fromEntries(Array.from({ length: 40 }, (_, m) => [`m${m}`, true]))

test('the window: the rows in view and ten on each side, whatever the plan holds', () => {
  const { rows } = planRows(derivePlan(BIG), ALL)
  assert.equal(rows.length, 2000)
  const tops = topsOf(rows, new Map())
  for (const top of [-500, 0, 20_000, tops[2000]! - 600, tops[2000]! + 400]) {
    const { start, end } = spanAt(tops, top, 600, OVERSCAN)
    assert.ok(start >= 0 && end <= 2000 && end - start <= Math.ceil(600 / 24) + 1 + 2 * OVERSCAN, `${top}: ${start}..${end}`)
    const first = rows.findIndex((_, i) => tops[i + 1]! > top)
    if (first >= 0 && top > 0) assert.equal(start, Math.max(0, first - OVERSCAN))
  }
})

test('the pieces and their spaces add up to the whole plan', () => {
  const { rows } = planRows(derivePlan(BIG), ALL)
  const tops = topsOf(rows, new Map())
  for (const [start, end, extra] of [[0, 2000, -1], [700, 745, 3], [730, 775, 1999], [1960, 2000, 0], [0, 0, -1]] as const) {
    let height = 0
    let drawn = 0
    const add = (i: number): void => { drawn++; height += guessExtent(rows, i) }
    for (const p of piecesOf(rows, tops, (i) => (i >= start && i < end) || i === extra)) {
      if ('space' in p) { height += p.space + TOP_GAP; continue }
      add('card' in p ? p.card : p.row)
      if (!('card' in p)) continue
      for (const b of p.body) { if ('space' in b) height += b.space; else add(b.row) }
      if ('space' in p.body.at(-1)!) height += CARD_END
    }
    assert.ok(Math.abs(height - tops[2000]!) < 0.01, `${start}..${end}: ${height} of ${tops[2000]}`)
    assert.ok(drawn <= end - start + 4)
  }
})

test('a task with something inside folds: a reason, a block or what holds it; closed unless blocked, and only then without its lines', () => {
  const plan = planOf('p1 planned | Só o nome', 'p2 planned | Com porquê | depois da rede', 'p3 blocked | Parado | espera a rede', 'p4 planned | Com trecho')
  plan[3]!.block = true
  const open = (rows: PlanRow[]): unknown[] => rows.map((r) => (r.kind === 'task' ? r.open : r.kind))
  assert.deepEqual(open(rowsOf(plan)), [undefined, false, true, false])
  assert.deepEqual(rowsOf(plan).map(isFold), [false, true, true, true])
  assert.ok(rowsOf(plan).every((r) => r.kind === 'task' && r.counts === undefined), 'the count is of parts')
  const view = derivePlan(plan)
  assert.deepEqual(open(planRows(view, {}, false, new Set(), new Map([['p1', { text: 'a conta' }]])).rows), [false, false, true, false], 'what holds a step is inside it')
  assert.deepEqual(open(planRows(view, {}, false, new Set(), new Map(), false).rows), [undefined, false, true, undefined], 'nothing shows blocks: a block alone is nothing to open')
  // What is guessed of a height follows what is drawn.
  const at = (folds: PlanFolds): number[] => { const rows = rowsOf(plan, folds); return rows.map((_, i) => guessExtent(rows, i)) }
  const shut = at({ p3: false })
  assert.equal(new Set(shut).size, 1, 'closed, a reason is not on show')
  assert.ok(at({ p2: true })[1]! > shut[1]!)
  // A blocked group is open by itself too.
  const group = planOf('m doing', 'g planned m', 'g1 blocked g', 'x doing m')
  assert.equal(keys(rowsOf(group)), 'm g g1 x')
})

test('reveal opens the item itself when it has something inside', () => {
  const plan = planOf('m planned', 'a planned m | A | porque sim', 'b planned m')
  const view = derivePlan(plan)
  assert.deepEqual(reveal(view, {}, 'a'), { m: true, a: true })
  assert.deepEqual(reveal(view, {}, 'b'), { m: true })
  assert.deepEqual(reveal(view, { m: true, a: false }, 'a'), { m: true, a: true })
})

test('everything at once: every group, every task with something inside and every run; closed, only the first level is on show', () => {
  const view = derivePlan(PLAN)
  assert.deepEqual(foldState(view, {}), { has: true, open: true })
  const all = planRows(view, foldEverything(view, true)).rows
  assert.deepEqual([...view.at.keys()].filter((id) => !all.some((r) => r.key === id)), [], 'every item is on show')
  const none = foldEverything(view, false)
  assert.equal(keys(planRows(view, none).rows), 'p1 p4 p11 p15')
  assert.deepEqual(foldState(view, none), { has: true, open: false })
  assert.deepEqual(foldState(derivePlan(planOf('p1 planned', 'p2 doing')), {}), { has: false, open: false })
  assert.deepEqual(foldState(derivePlan(planOf('p1 done', 'p2 done')), {}), { has: true, open: false }, 'a run is something to open')
})
