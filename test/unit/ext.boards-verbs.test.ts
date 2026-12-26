// The verbs of `boards` (extensions/boards/daemon/verbs.ts over ops.ts): create, list, read and set answer briefly with the id and
// the link, refusals keep their code, a pin to a desk is `desk`, sorting the columns is not an argument, a desk condition is kept
// and the answer says it does not filter yet. The record is real, in a temporary home; the issues' door is a fake.
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { z } from 'zod'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { BOARD_VERBS, INSTRUCTIONS, inputOf, registerBoardVerbs } from '../../extensions/boards/daemon/verbs.ts'
import type { BoardsCtx } from '../../extensions/boards/daemon/ops.ts'
import { openBoardsStore } from '../../extensions/boards/daemon/store.ts'
import { VERB_ARGS } from '../../extensions/boards/schema.ts'
import type { IssuesDoor } from '../../extensions/issues/daemon.ts'
import type { ListPage, ListQuery } from '../../extensions/issues/daemon/store.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const NOW = new Date(2026, 11, 12, 15).getTime()
const sum = (n: number, stage: Summary['stage'], o: Partial<Summary> = {}): Summary => ({
  id: `i_${n.toString(36).padStart(7, '0')}`, number: n, title: `Issue ${n}`, stage, owner: 's_a', ownerName: 'Ana', to: 'user', toName: 'Você', openedBy: 's_a', openedByName: 'Ana',
  tags: [], created: '2026-12-01T10:00:00.000Z', updated: new Date(Date.UTC(2026, 11, 10, 10, 0, n)).toISOString(), withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
  counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
}) as Summary

const door = (items: Summary[]): Pick<IssuesDoor, 'list' | 'onChange'> => ({
  onChange: () => () => {},
  async list(q: ListQuery = {}): Promise<ListPage> {
    const hits = items.filter((s) => (q.stage?.length ? q.stage.includes(s.stage) : q.closed === true || s.stage !== 'closed'))
    return { issues: hits.slice(0, q.limit ?? 50), total: hits.length, counts: { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }, broken: 0 }
  },
})

const slot = { slotId: 'a1', name: 'ana', kind: 'claude', cwd: 'C:/x', status: 'running' } as unknown as SlotState
const CALLER: VerbCaller = { slotId: 'a1', state: slot, via: 'mcp', proven: true }

async function bench(items: Summary[] = [], before?: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'tether-boards-verbs-'))
  homes.push(home)
  await before?.(home)
  let n = 0
  const store = openBoardsStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') })
  const ctx = { store, door: door(items), watches: {}, now: () => NOW, names: (s: string) => (s === 's_a' ? 'Ana' : s) } as unknown as BoardsCtx
  const verbs = new Map<string, VerbContribution>()
  const logs: string[] = []
  const instructions: string[] = []
  registerBoardVerbs({ verbs: { register: (v: VerbContribution) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: (t: string) => { instructions.push(t); return { dispose: () => {} } } }, log: (m: string) => logs.push(m) } as never, Promise.resolve(ctx))
  const call = (name: string, args: Record<string, unknown> = {}, caller: VerbCaller = CALLER): Promise<VerbResult> => Promise.resolve(verbs.get(name)!.run(caller, args))
  return { home, store, verbs, call, logs, instructions }
}
const data = (r: VerbResult): Record<string, any> => r.data as Record<string, any>
const ID = 'b_0000000'

describe('registration and input schemas', () => {
  test('six verbs in the `boards` namespace, with the arguments of VERB_ARGS and no `open`, no sort', async () => {
    const t = await bench()
    assert.deepEqual([...t.verbs.keys()], ['create', 'list', 'read', 'set', 'order', 'hand', 'hands', 'remove'])
    assert.deepEqual([...t.verbs.values()].filter((v) => v.exits?.length === 0).map((v) => v.name), ['hands', 'remove'], 'only beings with the power of the person are offered these')
    assert.deepEqual(BOARD_VERBS.map((v) => v.name), ['create', 'list', 'read', 'set', 'order', 'hand'])
    for (const v of t.verbs.values()) assert.equal(v.ns, 'boards')
    for (const def of BOARD_VERBS) {
      const schema = inputOf(def) as { properties: Record<string, { type: unknown }>; required?: string[] }
      const shape = VERB_ARGS[def.name].shape as Record<string, z.ZodTypeAny>
      assert.deepEqual(Object.keys(schema.properties), Object.keys(shape), def.name)
      assert.deepEqual(schema.required ?? [], Object.entries(shape).filter(([, s]) => !s.isOptional()).map(([k]) => k), def.name)
      for (const [key, prop] of Object.entries(schema.properties)) assert.ok(prop.type !== undefined, `${def.name}.${key}`)
      for (const key of def.positional ?? []) assert.ok(key in shape)
      assert.ok(!('sort' in shape), 'sorting the columns is the screen\'s')
      assert.ok(def.description.length > 40 && def.help.length > 10)
    }
    assert.deepEqual(t.instructions, [INSTRUCTIONS])
    assert.ok(INSTRUCTIONS.split('\n').length <= 5)
  })

  test('the filter is the record\'s own shape, nested', async () => {
    const schema = inputOf(BOARD_VERBS.find((v) => v.name === 'create')!) as { properties: Record<string, any> }
    assert.deepEqual(Object.keys(schema.properties.filter.properties), ['me', 'agent', 'tags', 'mom', 'date', 'text', 'desk', 'dir'])
    assert.equal(schema.properties.filter.properties.mom.items.enum.length, 7)
  })
})

describe('create, list, read, set', () => {
  test('create answers the id, the filter in words and the link with the focus command; the record is on disk', async () => {
    const t = await bench()
    const r = await t.call('create', { name: 'Tarefas da mesa' })
    assert.ok(!r.isError)
    assert.match(r.text, /Criei o quadro b_0000000 "Tarefas da mesa" · kanban · rev 1\. Mostra: em aberto\./)
    assert.match(r.text, /tether:\/\/board\/b_0000000/)
    assert.match(r.text, /focus tether:\/\/board\/b_0000000 --pad desk\|panel\|global/)
    assert.equal(data(r).board, ID)
    assert.equal(data(r).url, `tether://board/${ID}`)
    const file = JSON.parse(await readFile(join(t.home, 'boards', `${ID}.json`), 'utf8'))
    assert.equal(file.name, 'Tarefas da mesa')
    assert.equal(file.pinDesk, undefined)
  })

  test('create with a filter, a view and a desk pin keeps all three', async () => {
    const t = await bench()
    const r = await t.call('create', { name: 'Minhas', view: 'list', filter: { me: 'any', mom: ['doing'] }, desk: 'desk-9' })
    assert.match(r.text, /fixado na mesa desk-9/)
    const b = t.store.get(ID)!
    assert.equal(b.view, 'list')
    assert.deepEqual(b.filter, { me: 'any', mom: ['doing'] })
    assert.equal(b.pinDesk, 'desk-9')
    assert.equal(data(r).desk, 'desk-9')
  })

  test('a desk condition filters now: it is kept, said in the filter sentence and no answer warns that it does not filter', async () => {
    const t = await bench()
    const r = await t.call('create', { name: 'Por mesa', filter: { desk: ['here'] } })
    assert.ok(!r.text.includes('não filtra'))
    assert.match(r.text, /Mostra: desta mesa\./)
    assert.equal(data(r).deskFilters, undefined)
    assert.deepEqual(t.store.get(ID)!.filter.desk, ['here'])
    const s = await t.call('set', { board: ID, filter: { desk: ['none'] } })
    assert.ok(!s.text.includes('não filtra'))
    assert.match(s.text, /sem mesa/)
  })

  describe('the filter a new board is born with (the agent\'s desk)', () => {
    const inDesk: VerbCaller = { ...CALLER, state: { ...slot, desk: { id: 'd_mine', name: 'Minha' } } as unknown as SlotState }
    const filterOf = async (args: Record<string, unknown>, caller?: VerbCaller): Promise<unknown> => {
      const t = await bench()
      await t.call('create', { name: 'Q', ...args }, caller)
      return t.store.get(ID)!.filter
    }
    test('an agent in a desk, asking nothing: "desta mesa" alone', async () => {
      assert.deepEqual(await filterOf({}, inDesk), { desk: ['here'] })
    })
    test('with --desk the desk is the one asked, even if the agent is in no desk', async () => {
      assert.deepEqual(await filterOf({ desk: 'd_other' }), { desk: ['here'] })
    })
    test('an agent in no desk or in the drawer: "em aberto" as before', async () => {
      assert.deepEqual(await filterOf({}), { mom: ['planning', 'impeded', 'doing', 'presenting'] })
      const drawer: VerbCaller = { ...CALLER, state: { ...slot, inDrawer: true } as unknown as SlotState }
      assert.deepEqual(await filterOf({}, drawer), { mom: ['planning', 'impeded', 'doing', 'presenting'] })
    })
    test('a filter asked is kept as it came, an empty one included', async () => {
      assert.deepEqual(await filterOf({ filter: { me: 'q' } }, inDesk), { me: 'q' })
      assert.deepEqual(await filterOf({ filter: {} }, inDesk), {})
    })
    test('a board already stored is never rewritten by a later create', async () => {
      const t = await bench()
      await t.call('create', { name: 'Velho' })
      const before = JSON.stringify(t.store.get(ID))
      await t.call('create', { name: 'Novo' }, inDesk)
      assert.equal(JSON.stringify(t.store.get(ID)), before)
      assert.deepEqual(t.store.get('b_0000001')!.filter, { desk: ['here'] })
    })
    test('the other verbs are told nothing of the desk', async () => {
      const t = await bench()
      await t.call('create', { name: 'Q' })
      await t.call('set', { board: ID, name: 'R' }, inDesk)
      assert.deepEqual(t.store.get(ID)!.filter, { mom: ['planning', 'impeded', 'doing', 'presenting'] })
    })
  })

  test('list: id, name, view and the filter in a line; empty says so', async () => {
    const t = await bench()
    assert.equal((await t.call('list')).text, 'Nenhum quadro.')
    await t.call('create', { name: 'A', filter: { me: 'any', agent: { role: 'owner', not: false, v: ['s_a'] } } })
    await t.call('create', { name: 'B', view: 'panel', desk: 'dk' })
    const r = await t.call('list')
    const ls = r.text.split('\n')
    assert.equal(ls[0], '2 quadros:')
    assert.equal(ls[1], 'b_0000000 "A" · kanban · que esperam por você, dirigidas por Ana')
    assert.equal(ls[2], 'b_0000001 "B" · panel · mesa dk · desta mesa')
    assert.equal(data(r).total, 2)
    assert.deepEqual(data(r).boards.map((b: any) => b.board), [ID, 'b_0000001'])
  })

  test('read: the board, the link and the count by column, without the issues; the id or the link names it', async () => {
    const t = await bench([sum(1, 'planning'), sum(2, 'doing'), sum(3, 'doing'), sum(4, 'closed')])
    await t.call('create', { name: 'Tudo', filter: { mom: ['planning', 'doing', 'closed'] }, desk: 'dk' })
    for (const ref of [ID, `tether://board/${ID}`]) {
      const r = await t.call('read', { board: ref })
      assert.ok(!r.isError, ref)
      assert.match(r.text, /quadro b_0000000 "Tudo" · kanban · fixado na mesa dk · rev 1/)
      assert.match(r.text, /planejando 1, andando 2, encerradas 1/)
      assert.match(r.text, /Link: tether:\/\/board\/b_0000000/)
      assert.deepEqual(data(r).counts, { planning: 1, doing: 2, closed: 1 })
      assert.equal(data(r).group, 'none')
      assert.ok(!r.text.includes('Issue 1'), 'no issue dump')
    }
  })

  test('set changes only what it is told; a new filter replaces the whole; group is the record\'s grp; same again says nothing changed', async () => {
    const t = await bench()
    await t.call('create', { name: 'Velho', filter: { mom: ['doing'], text: 'x' } })
    const r = await t.call('set', { board: ID, name: 'Novo', group: 'agent' })
    assert.match(r.text, /^Mudei o quadro b_0000000 "Novo" · kanban · rev 2\./)
    assert.equal(t.store.get(ID)!.grp, 'agent')
    assert.deepEqual(t.store.get(ID)!.filter, { mom: ['doing'], text: 'x' })
    await t.call('set', { board: ID, filter: { me: 'q' } })
    assert.deepEqual(t.store.get(ID)!.filter, { me: 'q' })
    const again = await t.call('set', { board: ID, name: 'Novo' })
    assert.match(again.text, /^Nada mudou no quadro/)
    assert.equal(data(again).acted, false)
    assert.equal(t.store.get(ID)!.rev, 3)
  })

  test('set pins a desk with `desk` and "" lets it go', async () => {
    const t = await bench()
    await t.call('create', { name: 'Q' })
    const pin = await t.call('set', { board: ID, desk: 'desk-1' })
    assert.match(pin.text, /fixado na mesa desk-1/)
    assert.equal(t.store.get(ID)!.pinDesk, 'desk-1')
    const free = await t.call('set', { board: ID, desk: '' })
    assert.ok(!free.text.includes('fixado'))
    assert.equal(t.store.get(ID)!.pinDesk, undefined)
    assert.equal(JSON.parse(await readFile(join(t.home, 'boards', `${ID}.json`), 'utf8')).pinDesk, undefined)
  })
})

describe('refusals keep their code', () => {
  test('no board, bad argument, sort is not an argument, a bad filter, and the verb never throws', async () => {
    const t = await bench()
    const none = await t.call('read', { board: 'b_zzzzzzz' })
    assert.equal(none.isError, true)
    assert.equal(data(none).error, 'no-board')
    assert.match(none.text, /^no-board: /)
    const noName = await t.call('create', {})
    assert.equal(data(noName).error, 'bad-arg')
    assert.match(noName.text, /name/)
    const sort = await t.call('create', { name: 'X', sort: 'title' })
    assert.equal(data(sort).error, 'bad-arg')
    assert.match(sort.text, /"sort" não existe/)
    const sortSet = await t.call('set', { board: ID, sort: 'title' })
    assert.equal(data(sortSet).error, 'bad-arg')
    assert.equal(data(await t.call('create', { name: 'X', view: 'wall' })).error, 'bad-arg')
    assert.equal(data(await t.call('create', { name: 'X', filter: { mom: ['soon'] } })).error, 'bad-arg')
    assert.equal(data(await t.call('create', { name: 'X', filter: { colour: 'red' } })).error, 'bad-arg')
    assert.equal(data(await t.call('read', { board: 'quadro' })).error, 'bad-arg')
    assert.equal(t.store.list().length, 0, 'nothing was made')
    assert.deepEqual(t.logs, [])
  })

  test('a broken file is refused by `set` with broken-file and `list` says it apart', async () => {
    const t = await bench([], async (home) => {
      await fsIo.mkdirp(join(home, 'boards'))
      await fsIo.writeTextAtomic(join(home, 'boards', 'b_abcdefg.json'), '{ not json')
    })
    const set = await t.call('set', { board: 'b_abcdefg', name: 'X' })
    assert.equal(data(set).error, 'broken-file')
    const list = await t.call('list')
    assert.match(list.text, /1 arquivo\(s\) de quadro ficaram fora da lista.*b_abcdefg/)
    assert.equal(data(list).broken.length, 1)
  })
})
