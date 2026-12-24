// How the filter changes under the person's hand, and the rows of each editor: switches and choices commit at once, read the filter
// as it is now, and keep what the screen does not edit.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ContextMenuItem, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import { conds, type Filter } from '../../extensions/boards/filter-rules.ts'
import {
  addRows, clearAll, dropCond, editorRows, keepWord, missing, setDateBy, setDateKind, setText, toggleAgent, toggleDir, toggleRest, toggleStage, toggleTag, type EditorCtx,
} from '../../extensions/boards/renderer/filter-edit.ts'

const item = (rows: ContextMenuRow[], id: string): ContextMenuItem => {
  const r = rows.find((x) => typeof x === 'object' && 'id' in x && x.id === id)
  assert.ok(r && typeof r === 'object' && 'run' in r, `row ${id}`)
  return r as ContextMenuItem
}

describe('the changes', () => {
  test('stages: never none; all of them is no condition; the rest stays', () => {
    const open: Filter = { mom: ['planning', 'impeded', 'doing', 'presenting'], text: 'x' }
    assert.deepEqual(toggleStage(open, 'impeded', false).mom, ['planning', 'doing', 'presenting'])
    assert.deepEqual(toggleStage(open, 'closed', true).mom, undefined)
    // the rests: in and out keep the stages; with none left the board is what it was
    const h = toggleRest(open, 'hibernated', true)
    assert.deepEqual(h.mom, ['planning', 'impeded', 'doing', 'presenting', 'hibernated'])
    assert.deepEqual(toggleStage(h, 'doing', false).mom, ['planning', 'impeded', 'presenting', 'hibernated'], 'a stage out keeps the rest')
    assert.deepEqual(toggleRest(h, 'hibernated', false).mom, ['planning', 'impeded', 'doing', 'presenting'])
    assert.equal(toggleRest({ mom: ['planning', 'impeded', 'doing', 'presenting', 'closed', 'suspended'] }, 'suspended', false).mom, undefined)
    assert.deepEqual(toggleRest({ mom: ['suspended'] }, 'hibernated', true).mom, ['suspended', 'hibernated'], 'a mom of rests alone stays rests alone')
    assert.deepEqual(toggleStage(open, 'doing', false).mom, ['planning', 'impeded', 'presenting'])
    assert.equal(toggleStage({ mom: ['doing'] }, 'doing', false).mom?.[0], 'doing', 'the last one cannot go')
    assert.equal(toggleStage({}, 'closed', false).mom?.join(), 'planning,impeded,doing,presenting')
    assert.equal(toggleStage(open, 'closed', true).text, 'x')
  })
  test('agents and tags toggle without doubling; roles and modes keep the choice', () => {
    let f: Filter = toggleAgent({}, 's_a', true)
    f = toggleAgent(f, 's_a', true)
    f = toggleAgent(f, 's_b', true)
    assert.deepEqual(f.agent, { role: 'any', not: false, v: ['s_a', 's_b'] })
    assert.deepEqual(toggleAgent(f, 's_a', false).agent?.v, ['s_b'])
    assert.deepEqual(toggleTag(toggleTag({}, 'perf', true), 'perf', true).tags, { how: 'any', v: ['perf'] })
  })
  test('date: the kind and the "by" keep each other; the word is trimmed and an empty one goes; keeping a word joins the old', () => {
    assert.deepEqual(setDateKind(setDateBy({}, 'opened'), '30').date, { by: 'opened', k: '30' })
    assert.deepEqual(setDateBy(setDateKind({}, '0'), 'opened').date, { by: 'opened', k: '0' })
    assert.equal(setText({ text: 'a' }, '   ').text, undefined)
    assert.equal(keepWord({ text: 'lento' }, 'troca').text, 'lento troca')
    assert.equal(keepWord({}, ' troca  de ').text, 'troca de')
  })
  test('drop and clear', () => {
    const f: Filter = { me: 'q', text: 'a', desk: ['here'], dir: ['/x'] }
    assert.deepEqual(conds(dropCond(f, 'me')), ['dir', 'desk', 'text'])
    assert.deepEqual(clearAll(f), {})
  })
  test('projects toggle without doubling; the last one out takes the condition away', () => {
    let f: Filter = toggleDir({ me: 'q' }, '/a/tether', true)
    f = toggleDir(toggleDir(f, '/a/tether', true), '/b/atrium', true)
    assert.deepEqual(f.dir, ['/a/tether', '/b/atrium'])
    assert.deepEqual(toggleDir(f, '/a/tether', false).dir, ['/b/atrium'])
    assert.deepEqual(toggleDir(toggleDir(f, '/a/tether', false), '/b/atrium', false), { me: 'q' })
  })
  test('what can still be added', () => {
    assert.deepEqual(missing({ me: 'any', mom: ['doing'] }), ['agent', 'tags', 'dir', 'desk', 'date', 'text'])
    const opened: string[] = []
    const rows = addRows({ me: 'any' }, (k) => opened.push(k))
    assert.equal(rows.filter((r) => r !== 'sep').length, 7, 'the seven conditions, in blocks apart by a separator')
    item(rows, 'boards.add.tags').run()
    assert.deepEqual(opened, ['tags'])
  })
})

describe('the editors', () => {
  function ctx(start: Filter): { c: EditorCtx; now(): Filter; commits: number } {
    const box: { f: Filter; commits: number; pin: string | undefined } = { f: start, commits: 0, pin: undefined }
    const c: EditorCtx = {
      filter: () => box.f, commit: (f) => { box.f = f; box.commits++ },
      agents: () => [{ slot: 's_a', name: 'Ana' }], tags: () => ['perf', 'ux'], dirs: () => ['C:/w/tether', '/w/atrium'], desks: () => [{ id: 'd_1', name: 'Loja' }, { id: 'd_2', name: 'Site' }], pinned: () => box.pin, pin: (d) => { box.pin = d ?? undefined }, askText: () => {},
    }
    return { c, now: () => box.f, get commits() { return box.commits } }
  }

  test('mesa: "esta mesa", "sem mesa" and each desk are switches; the last one out takes the condition away; the pin is a choice of its own', () => {
    const x = ctx({ mom: ['doing'] })
    let rows = editorRows('desk', x.c)
    const sw = (id: string) => (item(rows, id) as { control: { get(): boolean; set(on: boolean): void } }).control
    sw('boards.desk.here').set(true)
    sw('boards.desk.d_2').set(true)
    assert.deepEqual(x.now().desk, ['here', 'd_2'])
    sw('boards.desk.here').set(false)
    sw('boards.desk.d_2').set(false)
    assert.equal('desk' in x.now(), false)
    assert.deepEqual(x.now().mom, ['doing'])
    rows = editorRows('desk', x.c)
    item(rows, 'boards.pin.d_1').run()
    rows = editorRows('desk', x.c)
    assert.equal((item(rows, 'boards.pin.d_1') as { checked: boolean }).checked, true)
    assert.equal((item(rows, 'boards.pin.none') as { checked: boolean }).checked, false)
    item(rows, 'boards.pin.none').run()
    assert.equal(x.c.pinned(), undefined)
  })

  test('projeto: a switch per folder that appears among the owners, named by its last segment; the chosen one stays even if no owner has it now', () => {
    const x = ctx({ dir: ['/gone/kai'] })
    const rows = editorRows('dir', x.c)
    const names = rows.filter((r) => typeof r === 'object' && 'id' in r).map((r) => (r as ContextMenuItem).label)
    assert.deepEqual(names, ['atrium', 'kai', 'tether', 'Tirar esta condição'])
    const tether = item(rows, 'boards.dir.C:/w/tether')
    assert.equal(tether.control?.kind === 'switch' && tether.control.get(), false)
    tether.control?.kind === 'switch' && tether.control.set(true)
    assert.deepEqual(x.now().dir, ['/gone/kai', 'C:/w/tether'])
    item(rows, 'boards.dir./gone/kai').control?.kind === 'switch' && (item(rows, 'boards.dir./gone/kai').control as { set(on: boolean): void }).set(false)
    assert.deepEqual(x.now().dir, ['C:/w/tether'])
    const empty = editorRows('dir', { ...x.c, dirs: () => [], filter: () => ({}) })
    assert.equal(item(empty, 'boards.dir.none').disabled, true)
  })

  test('momento: a switch per stage reads the filter now and commits at once', () => {
    const x = ctx({ mom: ['planning', 'impeded', 'doing', 'presenting'] })
    const rows = editorRows('mom', x.c)
    assert.equal(item(rows, 'boards.mom.impeded').control?.kind, 'switch')
    const closed = item(rows, 'boards.mom.closed')
    assert.equal(closed.control?.kind === 'switch' && closed.control.get(), false)
    ;(closed.control as { set(v: boolean): void }).set(true)
    assert.equal(x.now().mom, undefined, 'all of them: no condition')
    const doing = item(editorRows('mom', x.c), 'boards.mom.doing')
    assert.equal(doing.control?.kind === 'switch' && doing.control.get(), true)
  })

  test('agente: role and "esconder" are choices, agents are switches, "Tirar" appears once the condition is there', () => {
    const x = ctx({})
    let rows = editorRows('agent', x.c)
    assert.ok(!rows.some((r) => typeof r === 'object' && 'id' in r && r.id === 'boards.drop.agent'))
    const sw = item(rows, 'boards.agent.s_a').control as { set(v: boolean): void }
    sw.set(true)
    const role = item(rows, 'boards.agent.role').control as { kind: 'choice'; get(): string; set(v: string): void }
    role.set('owner')
    ;(item(rows, 'boards.agent.not').control as { set(v: string): void }).set('hide')
    assert.deepEqual(x.now().agent, { role: 'owner', not: true, v: ['s_a'] })
    rows = editorRows('agent', x.c)
    item(rows, 'boards.drop.agent').run()
    assert.deepEqual(conds(x.now()), [])
  })

  test('tags: the ones seen and the ones chosen, how as a choice; none seen says so', () => {
    const x = ctx({ tags: { how: 'any', v: ['velha'] } })
    const rows = editorRows('tags', x.c)
    for (const t of ['perf', 'ux', 'velha']) item(rows, `boards.tag.${t}`)
    ;(item(rows, 'boards.tags.how').control as { set(v: string): void }).set('all')
    assert.equal(x.now().tags?.how, 'all')
    const empty = editorRows('tags', { ...x.c, tags: () => [], filter: () => ({}) })
    assert.equal(item(empty, 'boards.tags.none').disabled, true)
  })

  test('com você and data are radio rows; the text editor asks the word', () => {
    const x = ctx({ me: 'q' })
    const me = editorRows('me', x.c)
    assert.equal(item(me, 'boards.me.q').checked, true)
    item(me, 'boards.me.d').run()
    assert.equal(x.now().me, 'd')
    item(editorRows('date', x.c), 'boards.date.7').run()
    assert.equal(x.now().date?.k, '7')
    let asked: string | undefined
    item(editorRows('text', { ...x.c, askText: (c) => { asked = c } }), 'boards.text.edit').run()
    assert.equal(asked, '')
  })
})
