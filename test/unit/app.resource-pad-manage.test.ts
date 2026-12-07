// The management rules of the agent-resources pad mold (app/renderer/resource-pad-rules.ts): the row's anatomy and action
// bar, what each scope touches (and that nothing in use or free is ever cleaned), the one confirm's texts and the undo line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASK_OVER_ITEMS, CLOSE_ACTION, cleanLabel, confirmClearClosed, confirmFor, createUndoSlot, isNarrow, MAX_BAR_ICONS, NARROW_PX, planGeneralClean, planItem,
  planOwnerClean, planOwnerClose, ROW_LAYOUTS, rowBar, rowPitch, SHRINK_ORDER, type ResourceRecord, type RowAction, undoText, UNDO_MS,
  type UndoTimers, type UseRules, useOf,
} from '../../app/renderer/resource-pad-rules.ts'
import { memoryAdapter } from '../fixtures/resource-pad/memory-adapter.ts'

type Kind = 'use' | 'idle' | 'ended' | 'crash' | 'expired'
const rec = (id: string, owner: string, kind: Kind): ResourceRecord => ({ id, owner, state: 'active', at: 1, title: id, sub: kind })
const U: UseRules = { inUse: r => r.sub === 'use', abandoned: r => r.sub === 'ended' || r.sub === 'crash' || r.sub === 'expired' }
const name = (o: string): string => o

const act = (id: string, slot: RowAction['slot']): RowAction => ({ id, slot, icon: 'x', tip: id })

test('anatomy: two layouts, 16 px in 40 and 48×32 in 48, plus the 8 px gap; the detail cuts first, then the title', () => {
  assert.deepEqual(ROW_LAYOUTS.standard, { markWidth: 16, markHeight: 16, height: 40 })
  assert.deepEqual(ROW_LAYOUTS.thumb, { markWidth: 48, markHeight: 32, height: 48 })
  assert.equal(rowPitch('standard'), 48)
  assert.equal(rowPitch('thumb'), 56)
  assert.deepEqual([...SHRINK_ORDER], ['detail', 'title'])
  assert.equal(NARROW_PX, 280)
  assert.equal(isNarrow(279), true)
  assert.equal(isNarrow(280), false)
  assert.equal(isNarrow(0), false, 'a hidden pad (no width) is not narrow')
})

test('action bar: red, then state, then own, at most three icons, the rest to the ⋯', () => {
  const plan = rowBar([act('more1', 'own'), act('peek', 'own'), act('reopen', 'state'), act('close', 'red')])
  assert.deepEqual(plan.icons.map(a => a.id), ['close', 'reopen', 'more1'])
  assert.deepEqual(plan.more.map(a => a.id), ['peek'])
  assert.ok(plan.icons.length <= MAX_BAR_ICONS)
  const two = rowBar([act('stop', 'red'), act('close', 'red'), act('out', 'own')])
  assert.deepEqual(two.icons.map(a => a.id), ['stop', 'out'], 'one red in the bar: the first the pad declared for the state')
  assert.deepEqual(two.more.map(a => a.id), ['close'])
  assert.deepEqual(rowBar([]).icons, [], 'no actions: only the ⋯')
})

test('action bar: below 280 px only the red one; the person\'s pins choose the others (the red one always stays)', () => {
  const list = [act('close', 'red'), act('restart', 'state'), act('output', 'own')]
  const narrow = rowBar(list, { narrow: true })
  assert.deepEqual(narrow.icons.map(a => a.id), ['close'])
  assert.deepEqual(narrow.more.map(a => a.id), ['restart', 'output'], 'what the narrow bar hides is in the ⋯')
  const pinned = rowBar(list, { pinned: ['output'] })
  assert.deepEqual(pinned.icons.map(a => a.id), ['close', 'output'])
  assert.deepEqual(pinned.more.map(a => a.id), ['restart'])
  assert.deepEqual(rowBar(list, { pinned: [] }).icons.map(a => a.id), ['close'], 'nothing pinned: the red one alone')
  assert.equal(CLOSE_ACTION.slot, 'red')
  assert.equal(CLOSE_ACTION.tip, 'Fechar')
})

test('use: in use wins over abandoned; abandoned is ended, crashed or expired; the rest is free', () => {
  assert.equal(useOf(rec('a', 'k', 'use'), U), 'use')
  assert.equal(useOf(rec('a', 'k', 'idle'), U), 'free')
  for (const k of ['ended', 'crash', 'expired'] as const) assert.equal(useOf(rec('a', 'k', k), U), 'abandoned')
  const both: UseRules = { inUse: () => true, abandoned: () => true }
  assert.equal(useOf(rec('a', 'k', 'ended'), both), 'use', 'a record an agent uses is never abandoned')
})

const world = (): ResourceRecord[] => [
  rec('m1', 'motor', 'use'), rec('m2', 'motor', 'ended'), rec('m3', 'motor', 'crash'), rec('m4', 'motor', 'idle'), rec('m5', 'motor', 'expired'),
  rec('s1', 'servico', 'ended'), rec('s2', 'servico', 'idle'),
  rec('a1', 'admin', 'use'),
]

test('scope item: only that record; asks only when an agent is using it', () => {
  const [inUse, ended] = [world()[0]!, world()[1]!]
  const p = planItem(inUse, U)
  assert.deepEqual([p.scope, p.ids, p.ask, p.inUse], ['item', ['m1'], true, 1])
  const q = planItem(ended, U)
  assert.equal(q.ask, false, 'nobody using it: closes at once, with Desfazer')
  assert.equal(planItem(rec('x', 'k', 'idle'), U).ask, false)
})

test('scope agent: "Limpar" takes its abandoned only, never asks; "Fechar tudo" takes all and asks when something is in use', () => {
  const clean = planOwnerClean(world(), 'motor', U)
  assert.deepEqual(clean.ids, ['m2', 'm3', 'm5'])
  assert.equal(clean.ask, false)
  assert.equal(clean.kept, 2, 'the one in use and the free one stay')
  assert.ok(!clean.ids.includes('m1') && !clean.ids.includes('m4'), 'in use and free are never cleaned')
  const all = planOwnerClose(world(), 'motor', U)
  assert.deepEqual([all.ids.length, all.inUse, all.ask], [5, 1, true])
  const quiet = planOwnerClose(world(), 'servico', U)
  assert.deepEqual([quiet.ids.length, quiet.ask], [2, false], 'nothing in use: no question')
  assert.deepEqual(planOwnerClean(world(), 'admin', U).ids, [], 'an agent with nothing abandoned has nothing to clean')
})

test('scope general: every abandoned within the filter, of every agent; nothing in use or free; asks past 20 or past 3 agents', () => {
  const p = planGeneralClean(world(), U)
  assert.deepEqual(p.ids, ['m2', 'm3', 'm5', 's1'])
  assert.deepEqual([p.owners, p.kept, p.ask], [2, 4, false])
  assert.ok(p.ids.every(id => !['m1', 'm4', 's2', 'a1'].includes(id)), 'in use and free untouched')
  const filtered = planGeneralClean(world(), U, r => r.owner === 'servico')
  assert.deepEqual(filtered.ids, ['s1'], 'the active filter holds')
  const many = Array.from({ length: ASK_OVER_ITEMS + 1 }, (_, i) => rec(`r${i}`, 'one', 'ended'))
  assert.equal(planGeneralClean(many, U).ask, true, 'more than 20: asks')
  assert.equal(planGeneralClean(many.slice(0, ASK_OVER_ITEMS), U).ask, false, 'exactly 20: no question')
  const four = ['a', 'b', 'c', 'd'].map(o => rec(`x-${o}`, o, 'crash'))
  assert.equal(planGeneralClean(four, U).ask, true, 'more than 3 agents: asks')
  assert.equal(planGeneralClean(four.slice(0, 3), U).ask, false)
  assert.equal(planGeneralClean([rec('u', 'k', 'use')], U).ask, false, 'nothing to clean never asks')
  assert.deepEqual([...p.byOwner], [['motor', ['m2', 'm3', 'm5']], ['servico', ['s1']]], 'the adapter gets one owner at a time')
})

test('confirm: what happens with the number, what is not touched, the act in the verbs Fechar, Limpar, Apagar', () => {
  const words = { item: ['guia', 'guias'] as const }
  const item = confirmFor(planItem(world()[0]!, U), name, words, 'docs')
  assert.equal(item.title, 'Fechar docs, que motor está usando?')
  assert.equal(item.act, 'Fechar')
  assert.match(item.text, /perde o que estava fazendo/)
  const all = confirmFor(planOwnerClose(world(), 'motor', U), name, words)
  assert.equal(all.title, 'Fechar tudo de motor?')
  assert.equal(all.act, 'Fechar 5')
  assert.match(all.text, /^5 guias vão para os Fechados\. 1 está em uso/)
  const many = Array.from({ length: 21 }, (_, i) => rec(`r${i}`, `o${i % 4}`, 'ended')).concat([rec('u', 'o0', 'use'), rec('f', 'o1', 'idle')])
  const gen = confirmFor(planGeneralClean(many, U), name, words)
  assert.equal(gen.title, 'Limpar 21 abandonados de 4 agentes?')
  assert.equal(gen.act, cleanLabel(21))
  assert.equal(gen.keep, '2 guias não são tocados: tudo o que está em uso ou livre.')
  const cc = confirmClearClosed(6)
  assert.equal(cc.act, 'Apagar 6')
  assert.match(cc.text, /não volta/)
  for (const s of [item, all, gen, cc]) for (const t of Object.values(s)) assert.doesNotMatch(String(t), /Esquecer|lixeira/i)
})

test('undo texts: one line for any scope', () => {
  const w = world()
  assert.equal(undoText(planItem(w[1]!, U), name, undefined, 'docs'), 'Fechado: docs')
  assert.equal(undoText(planOwnerClean(w, 'motor', U), name), 'Limpos 3 abandonados de motor')
  assert.equal(undoText(planOwnerClose(w, 'servico', U), name, { item: ['guia', 'guias'] }), 'Fechados 2 guias de servico')
  assert.equal(undoText(planGeneralClean(w, U), name), 'Limpos 4 abandonados de 2 agentes')
})

/** A clock the test turns by hand. */
function fakeTimers(): UndoTimers & { tick(ms: number): void; live(): number } {
  let now = 0, seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    set(fn, ms) { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id },
    clear(h) { timers.delete(h as number) },
    tick(ms) {
      now += ms
      for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn() }
    },
    live: () => timers.size,
  }
}

test('undo: one line, never stacks, goes after 8 s or at the next operation, runs once', async () => {
  const seen: (string | undefined)[] = []
  const t = fakeTimers()
  const slot = createUndoSlot(text => seen.push(text), t)
  assert.equal(t.live(), 0, 'no timer at rest')
  let undone = ''
  slot.offer('Fechado: a', () => { undone += 'a' })
  slot.offer('Limpos 3 abandonados de motor', () => { undone += 'b' })
  assert.equal(slot.text(), 'Limpos 3 abandonados de motor', 'the new one replaces the old')
  assert.equal(t.live(), 1, 'one timer for the one line')
  await slot.take()
  assert.equal(undone, 'b', 'only the last operation is undone')
  assert.equal(slot.text(), undefined)
  assert.equal(slot.take(), undefined, 'twice: nothing')
  assert.equal(t.live(), 0)

  slot.offer('Fechado: c', () => { undone += 'c' })
  t.tick(UNDO_MS - 1)
  assert.equal(slot.text(), 'Fechado: c')
  t.tick(1)
  assert.equal(slot.text(), undefined, 'gone after 8 s')
  assert.equal(slot.take(), undefined)

  slot.offer('Fechado: d', () => { undone += 'd' })
  slot.clear()
  assert.equal(slot.text(), undefined, 'the next operation clears it')
  assert.equal(undone, 'b')
  assert.deepEqual(seen, ['Fechado: a', 'Limpos 3 abandonados de motor', undefined, 'Fechado: c', undefined, 'Fechado: d', undefined])
  slot.dispose()
  assert.equal(t.live(), 0)
})

test('undo of a clean: the reference adapter reopens what the clean closed, and nothing else', async () => {
  const a = memoryAdapter(world())
  const p = planOwnerClean([...a.records.values()], 'motor', U)
  for (const [o, ids] of p.byOwner) assert.equal(await a.close!(o, ids), ids.length)
  assert.deepEqual([...a.records.values()].filter(r => r.state === 'closed').map(r => r.id), ['m2', 'm3', 'm5'])
  const slot = createUndoSlot(() => {}, fakeTimers())
  slot.offer(undoText(p, name), async () => { for (const [o, ids] of p.byOwner) await a.reopen!(o, ids) })
  await slot.take()
  assert.deepEqual([...a.records.values()].filter(r => r.state === 'closed'), [])
  assert.equal(a.records.get('m1')!.state, 'active', 'the one in use was never touched')
})
