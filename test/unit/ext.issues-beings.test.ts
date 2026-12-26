// The issues, for beings: Ana has the person's power, Bia and Caio are isolated. What an isolated being does not reach answers,
// word for word, as what nobody has.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { activate as channels, channelsReady } from '../../extensions/channels/daemon.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { activate as issues, issuesReady } from '../../extensions/issues/daemon.ts'
import { BEING_ISSUE_VERBS, ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { type Being, BeingsBench, until } from './daemon.beings-bench.ts'

const NOBODY = 'i_zzzzzzz'

describe('issues: beings', () => {
  let b: BeingsBench
  let ana: Being, bia: Being, caio: Being
  /** An issue of the person, in desk p1, tied to #segredo. */
  let hidden: { id: string; number: number }
  const open = async (who: Being, input: Record<string, unknown>): Promise<{ id: string; number: number }> => {
    const d = await b.does(who, 'issues.create', input)
    return { id: d.issue, number: d.number }
  }

  beforeEach(async () => {
    b = new BeingsBench()
    await b.start({ id: 'channels', activate: channels }, { id: 'issues', activate: issues })
    const rooms = await channelsReady()!
    await issuesReady()
    await b.setMap({ desks: [{ id: 'p1', name: 'Obra Secreta', kind: 'queue', panes: [] }], drawer: [], onScreen: 'p1' })
    await b.addPane('s1', 'p1')
    ana = await b.register('Ana', true)
    bia = await b.register('Bia Luz')
    caio = await b.register('Caio')
    assert.ok((await rooms.create(USER, { name: 'segredo' })).ok)
    hidden = await open(ana, { title: 'Escondida', owner: 's1', desk: 'p1', channel: 'segredo' })
  })
  afterEach(() => b.stop())

  test('a total being acts as the person would and signs with its own name', async () => {
    const door = (await issuesReady())!
    const { summary } = await door.read(hidden.id)
    assert.deepEqual([summary.openedBy, summary.openedByName, summary.owner], [ana.id, 'Ana', 's1'])
    await b.does(ana, 'issues.item', { issue: hidden.id, add: { section: 'deliverables', text: 'peça', passlist: ['abre'] } })
    const d1 = (await door.read(hidden.id)).deliverables[0]!
    await b.does(ana, 'issues.pass', { issue: hidden.id, check: d1.passlist![0]!.id })
    await b.does(ana, 'issues.deliver', { issue: hidden.id, item: d1.id })
    // Of an agent `said` and `reason` are asked; of the person, and of who has her power, not.
    await b.does(ana, 'issues.approve', { issue: hidden.id, items: [d1.id] })
    await b.does(ana, 'issues.suspend', { issue: hidden.id })
    await b.does(ana, 'issues.resume', { issue: hidden.id })
    await b.does(ana, 'issues.close', { issue: hidden.id })
    const { activity } = await b.does(ana, 'issues.read', { issue: hidden.id, activity: true })
    for (const act of ['approve', 'suspend', 'resume', 'close']) assert.equal(activity.find((e: any) => e.act === act)?.byName, 'Ana', act)
    const room = (await channelsReady()!).store.findOpen('segredo')!
    assert.ok((await (await channelsReady()!).store.history(room.id)).some((l) => l.body?.includes('Ana fechou a #')), 'the room is told in its name')
    assert.equal((await b.does(ana, 'issues.list', { closed: true })).total, 1)
  })

  test('an isolated being: an issue out of its reach answers as one that does not exist, in every verb', async () => {
    const by: Record<string, Record<string, unknown>> = {
      read: {}, set: { title: 'x' }, channel: { channel: '' }, desk: { desk: '' }, plan: { outline: '- a' }, item: { ids: ['p1'], state: 'doing' }, ask: { question: 'q?' },
      resolve: { item: 'q1' }, deliver: { item: 'd1' }, pass: { check: 'c1' }, approve: { items: ['d1'], said: 'x' }, return: { item: 'd1', note: 'x' }, close: {}, reopen: {},
      suspend: { reason: 'x' }, hibernate: { reason: 'x' }, resume: {}, block: { item: 'p1', text: 'x' }, attach: { content: 'eA==', name: 'a.txt' }, detach: { name: 'a.txt' }, link: {},
    }
    for (const def of ISSUE_VERBS) {
      if (def.name === 'create' || def.name === 'list' || def.beings === 'total') continue
      assert.ok(by[def.name], `${def.name} is covered`)
      await b.sameAsInvented(bia, `issues.${def.name}`, (issue) => ({ issue, ...by[def.name] }), hidden.id, NOBODY)
      await b.sameAsInvented(bia, `issues.${def.name}`, (issue) => ({ issue, ...by[def.name] }), `#${hidden.number}`, '#987')
    }
    await b.does(ana, 'issues.close', { issue: hidden.id })
    await b.sameAsInvented(bia, 'issues.read', (issue) => ({ issue }), hidden.id, NOBODY)
    for (const v of ['clean', 'resource', 'workflow']) {
      assert.equal(b.door.functions.describe({ verb: { slotId: bia.id, being: bia } as never, by: {} }, `issues.${v}`), undefined, v)
      const said = async (id: string): Promise<string> => JSON.stringify(await b.run(bia, id, { issue: hidden.id })).replaceAll(id, 'X')
      assert.equal(await said(`issues.${v}`), await said('issues.nope'))
    }
  })

  test('an isolated being: every reference in a field answers as an invented one', async () => {
    const own = await open(bia, { title: 'Da Bia' })
    const { id: roomId } = (await channelsReady()!).store.findOpen('segredo')!
    const cases: [string, (ref: string) => Record<string, unknown>, string, string][] = [
      ['set', (owner) => ({ issue: own.id, owner }), 's1', 's7'],
      ['set', (to) => ({ issue: own.id, to }), 's1', 's7'],
      ['desk', (desk) => ({ issue: own.id, desk }), 'p1', 'p7'],
      ['desk', (desk) => ({ issue: own.id, desk }), 'drawer', 'p7'],
      ['channel', (channel) => ({ issue: own.id, channel }), 'segredo', 'inventado'],
      ['channel', (channel) => ({ issue: own.id, channel }), roomId, 'c_zzzzzzz'],
      ['suspend', (issue) => ({ issue: own.id, reason: 'x', back: { issue } }), hidden.id, NOBODY],
      ['suspend', (issue) => ({ issue: own.id, reason: 'x', back: { issue } }), `#${hidden.number}`, '#987'],
      ['create', (owner) => ({ title: 't', owner }), 's1', 's7'],
      ['create', (to) => ({ title: 't', to }), 's1', 's7'],
      ['create', (desk) => ({ title: 't', desk }), 'p1', 'p7'],
      ['create', (channel) => ({ title: 't', channel }), 'segredo', 'inventado'],
      ['create', (workflow) => ({ title: 't', workflow }), 'Modelo', 'Nenhum'],
    ]
    await b.does(ana, 'issues.workflow', { op: 'save', text: '# Modelo\nlinha\n- regra' })
    for (const [verb, make, real, invented] of cases) await b.sameAsInvented(bia, `issues.${verb}`, make, real, invented)
    await b.does(bia, 'issues.plan', { issue: own.id, outline: '- passo' })
    const step = (await b.does(bia, 'issues.read', { issue: own.id, section: 'plan' })).plan[0].id
    for (const [real, invented] of [[hidden.id, NOBODY], [`#${hidden.number}`, '#987']]) await b.sameAsInvented(bia, 'issues.item', (issue) => ({ issue: own.id, ids: [step], state: 'blocked', hold: { reason: 'x', wait: { issue } } }), real!, invented!)
    assert.equal((await b.does(bia, 'issues.list', {})).total, 1, 'nothing was made by a refusal')
  })

  test('the lists tell nothing of what is out of reach, nor do the filters', async () => {
    const own = await open(bia, { title: 'Da Bia' })
    for (const input of [{}, { closed: true }, { pause: 'any' }, { text: 'Escondida' }, { owner: 's1' }, { desk: 'p1' }, { channel: 'segredo' }]) {
      const list = await b.does(bia, 'issues.list', input)
      assert.doesNotMatch(JSON.stringify(list), /Escondida/)
      assert.equal(list.total, Object.keys(input).length === 0 || 'closed' in input ? 1 : 0, JSON.stringify(input))
      assert.equal(Object.values(list.counts as Record<string, number>).reduce((x, y) => x + y, 0), list.total)
    }
    await b.does(ana, 'issues.hibernate', { issue: hidden.id })
    assert.equal((await b.does(bia, 'issues.list')).hibernated, 0)
    await b.does(ana, 'issues.close', { issue: hidden.id })
    assert.equal((await b.does(bia, 'issues.list')).counts.closed, 0)
    // One of hers put by another in a desk and a room she does not reach: she reads it, not where it is.
    await b.does(ana, 'issues.desk', { issue: own.id, desk: 'p1' })
    const read = await b.does(bia, 'issues.read', { issue: own.id })
    assert.equal(read.summary.desk, undefined)
    assert.equal((await b.does(bia, 'issues.list', { desk: 'p1' })).total, 0)
    const text = JSON.stringify(await b.run(bia, 'issues.desk', { issue: own.id, desk: '' }))
    assert.doesNotMatch(text, /Obra Secreta|"p1"/)
  })

  test('what an isolated being takes part in: owner, for whom, its pane, the room; it is told of it by the verb that reads it', async () => {
    const reads = async (who: Being, id: string): Promise<boolean> => (await b.run(who, 'issues.read', { issue: id })).ok
    await b.does(ana, 'issues.set', { issue: hidden.id, owner: bia.id })
    await until('Bia is told', () => b.pushed.some((p) => p.to === bia.id && p.event.target?.kind === 'issue'))
    const told = b.pushed.find((p) => p.to === bia.id && p.event.target?.kind === 'issue')!.event
    assert.deepEqual([told.target, told.open], [{ kind: 'issue', id: hidden.id }, { tool: 'run', args: { id: 'issues.read', input: { issue: hidden.id } } }])
    assert.equal(await reads(bia, hidden.id), true)
    assert.equal(await reads(caio, hidden.id), false)
    const forCaio = await open(bia, { title: 'Para o Caio', to: 'Caio' })
    assert.equal(await reads(caio, forCaio.id), true)
    await b.addPane('s2', 'p1', b.home, caio)
    const ofPane = await open(ana, { title: 'Da guia', owner: 's2' })
    assert.deepEqual([await reads(caio, ofPane.id), await reads(bia, ofPane.id)], [true, false])
    // The pane has the sight of the being it comes from, and signs as itself.
    assert.match((await b.byPane('s2', 'issues.read', { issue: hidden.id })).text, /no-issue/)
    await b.byPane('s2', 'issues.set', { issue: ofPane.id, title: 'Outro' })
    assert.equal((await b.does(caio, 'issues.read', { issue: ofPane.id })).summary.updatedBy, 's2')
    // A pane of the house sees all of them, as ever.
    assert.equal((await b.byPane('s1', 'issues.list')).data.total, 3)
  })

  test('a file by its path: an isolated being hands over only what is in a folder of its panes', async () => {
    const own = await open(bia, { title: 'Da Bia' })
    writeFileSync(join(b.home, 'fora.txt'), 'x')
    await b.sameAsInvented(bia, 'issues.attach', (path) => ({ issue: own.id, path }), join(b.home, 'fora.txt').replaceAll('\\', '/'), 'C:/nada/nenhum.txt')
    await b.does(ana, 'issues.attach', { issue: own.id, path: join(b.home, 'fora.txt') })
  })

  test('each act leaves one line in the log: who, what and on what, and nothing of what was written', async () => {
    const at = b.runs().length
    await b.does(ana, 'issues.ask', { issue: hidden.id, question: 's3cret?' })
    await b.run(bia, 'issues.set', { issue: hidden.id, title: 's3cret' })
    await b.does(ana, 'issues.read', { issue: hidden.id })
    const lines = b.runs().slice(at)
    assert.equal(lines.length, 2)
    assert.match(lines[0]!, new RegExp(`Ana.*issues\\.ask on issue "${hidden.id}": ended ok`))
    assert.match(lines[1]!, new RegExp(`Bia Luz.*issues\\.set on issue "${hidden.id}": ended "no-issue"`))
    assert.doesNotMatch(b.logs.join('\n'), /s3cret/)
    for (const def of [...ISSUE_VERBS, ...BEING_ISSUE_VERBS]) assert.equal(def.houseEffect === undefined, ['list', 'read', 'link', 'path'].includes(def.name), def.name)
  })

  test('a total being finds an attachment on the disk and puts a changed vision back, in its name; an isolated one finds neither verb', async () => {
    const vision = (phrase: string): string => `## Visão\n\nComo a pessoa eu quero:\n- v1: ${phrase}`
    await b.does(ana, 'issues.set', { issue: hidden.id, description: vision('ler'), to: 'user' })
    await b.byPane('s1', 'issues.set', { issue: hidden.id, description: vision('s3cret'), why: 'mudou o rumo' })
    const door = (await issuesReady())!
    const change = (await door.read(hidden.id)).visionChange
    assert.ok(change, 'the vision of the person was changed by an agent')
    const at = /\(at\): (\S+)/.exec((await b.run(ana, 'issues.read', { issue: hidden.id, all: true }) as { output: { text: string } }).output.text)?.[1]
    assert.equal(at, change.at, 'the read says the moment that names the change')
    const from = b.runs().length
    const early = await b.run(ana, 'issues.vision-restore', { issue: hidden.id, at: '2020-01-01T00:00:00.000Z' })
    assert.equal(!early.ok && early.code, 'vision-changed-again')
    await b.does(ana, 'issues.vision-restore', { issue: hidden.id, at })
    const doc = await door.read(hidden.id)
    assert.match(doc.description, /v1: ler/)
    assert.deepEqual([doc.visionChange, doc.summary.updatedBy], [undefined, ana.id])
    assert.match(b.runs().slice(from).at(-1)!, new RegExp(`Ana.*issues\\.vision-restore on issue "${hidden.id}", at .*: ended ok`))

    await b.does(ana, 'issues.attach', { issue: hidden.id, name: 'a.txt', content: 'eA==' })
    assert.match((await b.does(ana, 'issues.path', { issue: hidden.id, name: 'a.txt' })).path, /attachments[\\/]a\.txt$/)
    const out = await b.run(ana, 'issues.path', { issue: hidden.id, name: '../../x' })
    assert.equal(out.ok, false, 'a name is never a path')
    for (const { name } of BEING_ISSUE_VERBS) {
      const said = async (id: string): Promise<string> => JSON.stringify(await b.run(bia, id, { issue: hidden.id, at })).replaceAll(id, 'X')
      assert.equal(await said(`issues.${name}`), await said('issues.nope'), name)
    }
    for (const exit of ['mcp', 'cli'] as const) assert.deepEqual(b.door.verbs.list(exit).filter((v) => v.verb.ns === 'issues').map((v) => v.verb.name), ISSUE_VERBS.map((v) => v.name))
  })
})
