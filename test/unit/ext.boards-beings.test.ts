// The boards, for beings: Ana has the person's power, Bia is isolated. What Bia does not reach (a board, an issue in it, a desk,
// an agent) answers, word for word, as what nobody has.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { activate as boards } from '../../extensions/boards/daemon.ts'
import { BEING_BOARD_VERBS, BOARD_VERBS } from '../../extensions/boards/daemon/verbs.ts'
import { activate as channels, channelsReady } from '../../extensions/channels/daemon.ts'
import { activate as issues, issuesReady } from '../../extensions/issues/daemon.ts'
import { type Being, BeingsBench, until } from './daemon.beings-bench.ts'

const NOBODY = 'b_zzzzzzz'

describe('boards: beings', () => {
  let b: BeingsBench
  let ana: Being, bia: Being
  /** Of Ana, pinned to p1. */
  let hidden: string
  let i1: string, i2: string
  const record = async (id: string): Promise<any> => (await b.person('boards', 'read', { id })).board
  const issue = async (who: Being, title: string, input: Record<string, unknown> = {}): Promise<string> => (await b.does(who, 'issues.create', { title, ...input })).issue

  beforeEach(async () => {
    b = new BeingsBench()
    await b.start({ id: 'channels', activate: channels }, { id: 'issues', activate: issues }, { id: 'boards', activate: boards })
    await channelsReady(); await issuesReady()
    await b.setMap({ desks: [{ id: 'p1', name: 'Obra', kind: 'queue', panes: [] }], drawer: [], onScreen: 'p1' })
    await b.addPane('s1', 'p1')
    ana = await b.register('Ana', true)
    bia = await b.register('Bia Luz')
    hidden = (await b.does(ana, 'boards.create', { name: 'Escondido', desk: 'p1', filter: {} })).board
    i1 = await issue(ana, 'Uma', { owner: 's1' })
    i2 = await issue(ana, 'Duas', { owner: 's1' })
  })
  afterEach(() => b.stop())

  test('a total being makes, changes, orders and hands over, and the record and the issues have its name', async () => {
    assert.deepEqual((await record(hidden)).madeBy, { id: ana.id, name: 'Ana' })
    await b.does(ana, 'boards.set', { board: hidden, name: 'Outro' })
    assert.deepEqual((await record(hidden)).editedBy, { id: ana.id, name: 'Ana' })
    await b.does(ana, 'boards.order', { board: hidden, ids: [i1] })
    assert.equal((await record(hidden)).order[0], i1)
    await b.does(ana, 'boards.hand', { board: hidden, agent: bia.id, all: true })
    const doc = await (await issuesReady())!.read(i1)
    assert.deepEqual([doc.summary.owner, doc.summary.updatedBy], [bia.id, ana.id])
    await until('Bia is told', () => b.pushed.some((p) => p.to === bia.id && p.event.target?.kind === 'board'))
    // The person's own change is signed by nobody.
    await b.person('boards', 'set', { id: hidden, name: 'Dela' })
    assert.equal((await record(hidden)).editedBy, undefined)
    assert.equal((await b.does(ana, 'boards.list')).total, 1)
  })

  test('an isolated being: a board, a desk and an agent out of its reach answer as invented ones', async () => {
    const own = (await b.does(bia, 'boards.create', { name: 'Da Bia', filter: {} })).board
    await issue(bia, 'Da Bia')
    const by: Record<string, Record<string, unknown>> = { read: {}, set: { name: 'x' }, order: { ids: ['#1'] }, hand: { agent: 'being-bia-luz', all: true } }
    for (const def of BOARD_VERBS) {
      if (def.name === 'create' || def.name === 'list') continue
      await b.sameAsInvented(bia, `boards.${def.name}`, (board) => ({ board, ...by[def.name]! }), hidden, NOBODY)
    }
    await b.sameAsInvented(bia, 'boards.create', (desk) => ({ name: 'x', desk }), 'p1', 'p7')
    await b.sameAsInvented(bia, 'boards.set', (desk) => ({ board: own, desk }), 'p1', 'p7')
    await b.sameAsInvented(bia, 'boards.hand', (agent) => ({ board: own, agent, all: true }), 's1', 's7')
    await b.sameAsInvented(bia, 'boards.hand', (id) => ({ board: own, agent: bia.id, ids: [id] }), i1, 'i_zzzzzzz')
    assert.equal((await record(hidden)).name, 'Escondido')
    assert.equal((await record(hidden)).rev, 1)
    // The board the person touched last is not there either.
    await b.person('boards', 'choice', { id: hidden, ids: [i1], n: 1 })
    const none = await b.run(bia, 'boards.read')
    assert.ok(!none.ok && /não tocou em nenhum/.test(none.message), JSON.stringify(none))
  })

  test('the lists and the counts tell nothing of what is out of reach', async () => {
    const own = (await b.does(bia, 'boards.create', { name: 'Da Bia', filter: {} })).board
    const mine = await issue(bia, 'Da Bia')
    assert.deepEqual((await b.does(bia, 'boards.list')).boards.map((x: any) => x.board), [own])
    const read = await b.does(bia, 'boards.read', { board: own })
    assert.equal(Object.values(read.counts as Record<string, number>).reduce((x, y) => x + y, 0), 1)
    await b.person('boards', 'choice', { id: own, ids: [i1, mine], n: 2 })
    assert.deepEqual((await b.does(bia, 'boards.read')).chosen, { n: 1, ids: [mine] })
    // Naming a hidden one places nothing, and what it cannot see keeps its seat.
    await b.does(ana, 'boards.order', { board: own, ids: [i2, i1, mine] })
    const lost = await b.does(bia, 'boards.order', { board: own, ids: [i1] })
    assert.deepEqual([lost.acted, lost.missing], [false, [i1]])
    await b.does(bia, 'boards.order', { board: own, ids: [mine] })
    assert.deepEqual((await record(own)).order, [mine, i2, i1])
    // Pinned by another to a desk she does not reach, and handed to a pane she does not reach: neither shows.
    await b.does(ana, 'boards.set', { board: own, desk: 'p1' })
    await b.does(ana, 'boards.hand', { board: own, agent: 's1', all: true })
    const again = JSON.stringify([await b.does(bia, 'boards.read', { board: own }), await b.run(bia, 'boards.read', { board: own }), await b.run(bia, 'boards.list')])
    assert.doesNotMatch(again, /p1|s1|Escondido/)
  })

  test('a board handed to an isolated being is there for it; a pane of it signs as itself', async () => {
    await b.does(ana, 'boards.hand', { board: hidden, agent: bia.id, all: true })
    const read = await b.does(bia, 'boards.read', { board: hidden })
    assert.deepEqual([read.name, read.desk], ['Escondido', undefined])
    await b.addPane('s2', 'p1', b.home, bia)
    const made = (await b.byPane('s2', 'boards.create', { name: 'Da guia' })).data.board
    assert.deepEqual((await record(made)).madeBy, { id: 's2', name: 's2' })
    assert.equal((await b.does(bia, 'boards.read', { board: made })).name, 'Da guia')
    assert.equal((await b.byPane('s2', 'boards.list')).data.total, 2)
    // A pane of the house signs nothing in the record and sees all of them, as ever.
    const house = (await b.byPane('s1', 'boards.create', { name: 'Da casa' })).data.board
    assert.equal((await record(house)).madeBy, undefined)
    assert.equal((await b.byPane('s1', 'boards.list')).data.total, 3)
  })

  test('a total being ends a delivery and removes a board, in its name; an isolated one finds neither verb, not even for its own board', async () => {
    await b.does(ana, 'boards.hand', { board: hidden, agent: 's1', all: true })
    await b.person('boards', 'set', { id: hidden, name: 'Dela' })
    assert.equal((await b.does(ana, 'boards.hands', { board: hidden, agent: bia.id })).acted, false)
    assert.deepEqual((await b.does(ana, 'boards.hands', { board: hidden, agent: 's1' })).ended, ['s1'])
    const after = await record(hidden)
    assert.deepEqual([after.hands, after.editedBy], [undefined, { id: ana.id, name: 'Ana' }])
    assert.equal((await (await issuesReady())!.read(i1)).summary.owner, 's1', 'who directs each issue stays')
    await b.does(ana, 'boards.hand', { board: hidden, agent: bia.id, all: true })
    assert.deepEqual((await b.does(ana, 'boards.hands', { board: hidden })).ended, [bia.id])

    const own = (await b.does(bia, 'boards.create', { name: 'Da Bia', filter: {} })).board
    for (const { name } of BEING_BOARD_VERBS) {
      const said = async (id: string): Promise<string> => JSON.stringify(await b.run(bia, id, { board: own, confirm: true })).replaceAll(id, 'X')
      assert.equal(await said(`boards.${name}`), await said('boards.nope'), name)
    }
    const unsure = await b.run(ana, 'boards.remove', { board: hidden })
    assert.equal(!unsure.ok && unsure.code, 'needs-confirm')
    assert.ok(await record(hidden))
    const nobody = await b.run(ana, 'boards.remove', { board: NOBODY, confirm: true })
    assert.equal(!nobody.ok && nobody.code, 'no-board')
    await b.does(ana, 'boards.remove', { board: hidden, confirm: true })
    assert.equal((await b.does(ana, 'boards.list')).total, 1)
    assert.match(b.runs().at(-1)!, new RegExp(`Ana.*boards\\.remove on board "${hidden}": ended ok`))
    for (const exit of ['mcp', 'cli'] as const) assert.deepEqual(b.door.verbs.list(exit).filter((v) => v.verb.ns === 'boards').map((v) => v.verb.name), BOARD_VERBS.map((v) => v.name))
  })

  test('each act leaves one line in the log, with the board and not what was written', async () => {
    const at = b.runs().length
    await b.does(ana, 'boards.set', { board: hidden, filter: { text: 's3cret' } })
    await b.run(bia, 'boards.set', { board: hidden, filter: { text: 's3cret' } })
    await b.does(ana, 'boards.read', { board: hidden })
    const lines = b.runs().slice(at)
    assert.equal(lines.length, 2)
    assert.match(lines[0]!, new RegExp(`Ana.*boards\\.set on board "${hidden}": ended ok`))
    assert.match(lines[1]!, new RegExp(`Bia Luz.*boards\\.set on board "${hidden}": ended "no-board"`))
    assert.doesNotMatch(lines.join('\n'), /s3cret/)
  })
})
