// The efforts, for beings: Ana has the person's power, Bia and Caio are isolated. An effort Bia does not reach, and a reference to
// a pane, a desk or a label she does not reach, answers word for word as an invented one.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { activate as channels, channelsReady } from '../../extensions/channels/daemon.ts'
import { activate as efforts } from '../../extensions/efforts/daemon.ts'
import { EFFORT_VERBS } from '../../extensions/efforts/daemon/verbs.ts'
import { type Being, BeingsBench } from './daemon.beings-bench.ts'

const NOBODY = 'e_zzzzzzz'

describe('efforts: beings', () => {
  let b: BeingsBench
  let ana: Being, bia: Being, caio: Being
  /** Of the pane s1, in desk p1. */
  let hidden: { id: string; channel: string }
  const make = async (who: Being, input: Record<string, unknown>): Promise<{ id: string; channel: string }> => (await b.does(who, 'efforts.create', input)).effort

  beforeEach(async () => {
    b = new BeingsBench()
    await b.start({ id: 'channels', activate: channels }, { id: 'efforts', activate: efforts })
    await channelsReady()
    await b.setMap({ desks: [{ id: 'p1', name: 'Obra Secreta', kind: 'queue', panes: [] }], drawer: [], onScreen: 'p1' })
    await b.addPane('s1', 'p1')
    ana = await b.register('Ana', true)
    bia = await b.register('Bia Luz')
    caio = await b.register('Caio')
    hidden = await make(ana, { title: 'Escondida', owner: 's1', desk: 'p1' })
  })
  afterEach(() => b.stop())

  test('a total being acts as the person would and signs with its own name', async () => {
    const { effort } = await b.does(ana, 'efforts.read', { effort: hidden.id })
    assert.deepEqual([effort.createdBy, effort.createdByName, effort.owner, effort.deskName], [ana.id, 'Ana', 's1', 'Obra Secreta'])
    const { label } = await b.does(ana, 'efforts.label', { text: 'urgente', fg: '#ffffff', bg: '#000000' })
    await b.does(ana, 'efforts.tag', { effort: hidden.id, add: [label.id] })
    const { item } = await b.does(ana, 'efforts.check', { effort: hidden.id, op: 'add', list: 'user', text: 'ver' })
    // The person's own list is marked only by her, or by who has her power.
    await b.does(ana, 'efforts.check', { effort: hidden.id, op: 'set', item: item.id, state: 'done' })
    assert.equal((await b.does(ana, 'efforts.close', { effort: hidden.id })).effort.status, 'done')
    const { entries } = await b.does(ana, 'efforts.activity', { effort: hidden.id })
    assert.equal(entries.find((e: any) => e.field === 'status' && e.to === 'done').byName, 'Ana')
    await b.does(ana, 'efforts.owner', { effort: hidden.id, agent: 'Bia Luz' })
    assert.equal((await b.does(bia, 'efforts.read', { effort: hidden.id })).effort.ownerName, 'Bia Luz')
  })

  test('an isolated being: an effort out of its reach answers as one that does not exist, in every verb', async () => {
    const by: Record<string, Record<string, unknown>> = {
      read: {}, set: { title: 'x' }, write: { body: 'x' }, owner: { agent: 'Bia Luz' }, close: {}, reopen: {}, ask: { question: 'q' }, answer: { decision: 'd1', answer: 'x' },
      unanswer: { decision: 'd1' }, 'edit-decision': { decision: 'd1', question: 'x' }, note: { text: 'x' }, activity: {}, attach: { content: 'eA==', name: 'a.txt' },
      'rename-attachment': { from: 'a', to: 'b' }, detach: { name: 'a' }, path: {}, code: {}, check: { op: 'add', text: 'x' },
    }
    const room = (await channelsReady()!).store.get(hidden.channel)!.name
    for (const def of EFFORT_VERBS) {
      if (def.name === 'create' || def.name === 'list' || def.name === 'code-many' || def.beings === 'total') continue
      assert.ok(by[def.name], `${def.name} is covered`)
      await b.sameAsInvented(bia, `efforts.${def.name}`, (effort) => ({ effort, ...by[def.name] }), hidden.id, NOBODY)
      await b.sameAsInvented(bia, `efforts.${def.name}`, (effort) => ({ effort, ...by[def.name] }), room, 'inventada')
    }
    assert.deepEqual(await b.does(bia, 'efforts.code-many', { efforts: [hidden.id, NOBODY] }), { efforts: [], unknown: [hidden.id, NOBODY] })
    for (const def of EFFORT_VERBS.filter((d) => d.beings === 'total')) {
      const said = async (id: string): Promise<string> => JSON.stringify(await b.run(bia, id, { effort: hidden.id })).replaceAll(id, 'X')
      assert.equal(await said(`efforts.${def.name}`), await said('efforts.nope'), def.name)
    }
  })

  test('an isolated being: every reference in a field answers as an invented one, and the desks it does not reach are not offered', async () => {
    const own = await make(bia, { title: 'Da Bia' })
    await b.does(ana, 'efforts.label', { text: 'urgente', fg: '#ffffff', bg: '#000000' })
    const cases: [string, (ref: string) => Record<string, unknown>, string, string][] = [
      ['owner', (agent) => ({ effort: own.id, agent }), 's1', 's7'],
      ['set', (desk) => ({ effort: own.id, desk }), 'p1', 'p7'],
      ['set', (desk) => ({ effort: own.id, desk }), 'Obra Secreta', 'Mesa Nenhuma'],
      ['set', (label) => ({ effort: own.id, labels: [label] }), 'urgente', 'nenhuma'],
      ['create', (owner) => ({ title: 't', owner }), 's1', 's7'],
      ['create', (desk) => ({ title: 't', desk }), 'p1', 'p7'],
      ['create', (label) => ({ title: 't', labels: [label] }), 'urgente', 'nenhuma'],
      ['list', (label) => ({ labels: [label] }), 'urgente', 'nenhuma'],
    ]
    for (const [verb, input, real, invented] of cases) await b.sameAsInvented(bia, `efforts.${verb}`, input, real, invented)
    assert.doesNotMatch(JSON.stringify(await b.run(bia, 'efforts.set', { effort: own.id, desk: 'p7' })), /Obra/)
    writeFileSync(join(b.home, 'fora.txt'), 'x')
    await b.sameAsInvented(bia, 'efforts.attach', (path) => ({ effort: own.id, path }), join(b.home, 'fora.txt').replaceAll('\\', '/'), 'C:/nada/nenhum.txt')
    await b.does(ana, 'efforts.attach', { effort: own.id, path: join(b.home, 'fora.txt') })
  })

  test('the lists and what it reads of its own tell nothing of what is out of reach', async () => {
    const own = await make(bia, { title: 'Da Bia' })
    assert.deepEqual((await b.does(bia, 'efforts.list')).efforts.map((e: any) => e.id), [own.id])
    assert.deepEqual((await b.does(bia, 'efforts.list', { owner: 's1' })).efforts, [])
    await b.does(ana, 'efforts.set', { effort: own.id, desk: 'p1' })
    assert.deepEqual((await b.does(bia, 'efforts.list', { desk: 'p1' })).efforts, [])
    const all = [await b.run(bia, 'efforts.read', { effort: own.id }), await b.run(bia, 'efforts.activity', { effort: own.id }), await b.run(bia, 'efforts.list'), await b.run(bia, 'efforts.set', { effort: own.id, now: 'x' }), await b.run(bia, 'efforts.write', { effort: own.id, body: 'x' })]
    for (const r of all) { assert.ok(r.ok); assert.doesNotMatch(JSON.stringify(r), /Obra Secreta|"p1"|Escondida/) }
  })

  test('what an isolated being takes part in, and its pane; a desk made for an effort does not come with it', async () => {
    const reads = async (who: Being, id: string): Promise<boolean> => (await b.run(who, 'efforts.read', { effort: id })).ok
    const forCaio = await make(bia, { title: 'Para o Caio', owner: 'Caio' })
    assert.deepEqual([await reads(bia, forCaio.id), await reads(caio, forCaio.id)], [true, true])
    await b.addPane('s2', 'p1', b.home, caio)
    const made = (await b.byPane('s2', 'efforts.create', { title: 'Da guia' })).data.effort
    assert.deepEqual([made.createdBy, await reads(caio, made.id), await reads(bia, made.id)], ['s2', true, false])
    assert.match((await b.byPane('s2', 'efforts.read', { effort: hidden.id })).text, /no-effort/)
    assert.equal((await b.byPane('s1', 'efforts.list')).data.efforts.length, 3)
    await b.person('efforts', 'set', { effort: forCaio.id, desk: 'p1', deskCreated: true })
    const r = await b.run(bia, 'efforts.owner', { effort: forCaio.id, agent: bia.id })
    assert.equal(r.ok ? '' : r.code, 'desk-follows')
    assert.doesNotMatch(JSON.stringify(r), /Obra|p1/)
  })

  test('each act leaves one line in the log, with the effort and not what was written', async () => {
    const at = b.runs().length
    await b.does(ana, 'efforts.note', { effort: hidden.id, text: 's3cret' })
    await b.run(bia, 'efforts.note', { effort: hidden.id, text: 's3cret' })
    await b.does(ana, 'efforts.read', { effort: hidden.id })
    const lines = b.runs().slice(at)
    assert.equal(lines.length, 2)
    assert.match(lines[0]!, new RegExp(`Ana.*efforts\\.note on effort "${hidden.id}": ended ok`))
    assert.match(lines[1]!, new RegExp(`Bia Luz.*efforts\\.note on effort "${hidden.id}": ended "no-effort"`))
    assert.doesNotMatch(lines.join('\n'), /s3cret/)
    for (const def of EFFORT_VERBS) assert.equal(def.houseEffect === undefined, ['list', 'read', 'activity', 'labels', 'path', 'code', 'code-many', 'code-probe'].includes(def.name), def.name)
  })
})
