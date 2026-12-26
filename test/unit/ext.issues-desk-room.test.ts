// An issue tied to the channel of a desk, between machines (extensions/issues/room-ref.ts): the id of that channel is made of the desk's
// number, which each machine gives alone. Both machines here have a desk-1 with a channel of its own, and neither opens the other's.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { differences } from '../../extensions/issues/conflict-words.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { propsOf } from '../../extensions/issues/renderer/view-rules.ts'
import { isRoomElsewhere, roomIn, roomOut } from '../../extensions/issues/room-ref.ts'
import { setIssue } from '../../extensions/issues/rules.ts'
import { ANA, GUGA } from './issues-store-kits.ts'
import { migrate, newStore, oldStore } from './issues-migrate-rig.ts'
import { bring, place, slot, type Place } from './issues-two-rig.ts'
import { machine } from './synced-machine.ts'

const ROOM = 'desk_desk-1'
const PART = 'partes/lugar.json'
const partOf = async (p: Place, id: string): Promise<Record<string, unknown>> => JSON.parse(await p.m.synced.readText(`registros/${id}/${PART}`)) as Record<string, unknown>

async function two() {
  const a = place('machine-a', { slots: [slot('a1', 'ana')], rooms: { [ROOM]: 'site-desk', c_obra: 'obra' }, desks: { 'desk-1': 'Site' } })
  const b = place('machine-b', { slots: [slot('z1', 'zeca')], rooms: { [ROOM]: 'casa-desk', c_obra: 'obra' }, desks: { 'desk-1': 'Casa' }, hour: 12, seed: 500, last: 100 })
  const { summary: { id } } = await ops.createIssue(a.ctx, ANA, { title: 'De A', plan: 'um', channel: ROOM })
  await a.settled()
  await bring(b, a)
  a.said.length = b.said.length = 0
  return { a, b, id }
}
const seen = async (p: Place, id: string) => (await p.opened.s.get(id)).summary

test('the id says its machine when it travels, and opens only there; the one of an ordinary channel is the same everywhere', () => {
  assert.deepEqual([roomOut(ROOM, 'm-a'), roomIn(`${ROOM}@m-a`, 'm-a'), roomIn(`${ROOM}@m-a`, 'm-b')], [`${ROOM}@m-a`, ROOM, `${ROOM}@m-a`])
  assert.deepEqual([roomOut('c_ab1', 'm-a'), roomIn('c_ab1', 'm-b'), roomOut(`${ROOM}@m-a`, 'm-b')], ['c_ab1', 'c_ab1', `${ROOM}@m-a`])
  // One that does not say of which machine is of none.
  assert.ok(isRoomElsewhere(roomIn(ROOM, 'm-a')))
  assert.equal(isRoomElsewhere(ROOM), false)
})

describe('the channel of a desk, with the same number on both machines', () => {
  test('where it was tied it is as today; elsewhere it is the channel of that desk of another machine, and what travels says so', async () => {
    const { a, b, id } = await two()
    assert.deepEqual([(await seen(a, id)).channel, (await seen(a, id)).away], [ROOM, undefined])
    assert.match((await a.verb('a1', 'read', { issue: id })).text, /^canal #site-desk$/m)
    const there = await seen(b, id)
    assert.notEqual(there.channel, ROOM)
    assert.equal(there.away?.channel, 'Site')
    assert.match((await b.verb('z1', 'read', { issue: id })).text, /^canal da mesa Site, de outra máquina$/m)
    const row = propsOf(there).find((p) => p.key === 'channel')!.value as { word: string; away?: true }
    assert.deepEqual([row.word, row.away], ['canal da mesa Site, de outra máquina', true])
    const part = await partOf(a, id)
    assert.deepEqual([part.channel, part.channelName], [`${ROOM}@machine-a`, 'Site'])
  })

  test('no room here hears of it, and no filter by the room here finds it', async () => {
    const { a, b, id } = await two()
    await ops.setProperties(b.ctx, GUGA, { issue: id, description: 'outra' })
    await ops.ask(b.ctx, { id: 'z1', name: 'zeca' }, { issue: id, question: 'Pode?' })
    await ops.pauseIssues(b.ctx, GUGA, 'suspended', { issue: id, reason: 'espera' })
    await ops.resumeIssues(b.ctx, GUGA, { issue: id })
    await b.settled()
    assert.deepEqual([b.said, b.joins], [[], []])
    const own = (await ops.createIssue(b.ctx, { id: 'z1', name: 'zeca' }, { title: 'De B', channel: ROOM })).summary.id
    for (const channel of [ROOM, 'casa-desk', '#casa-desk']) assert.deepEqual((await ops.listIssues(b.ctx, { channel })).issues.map((s) => s.id), [own])
    assert.deepEqual(b.opened.s.issuesOfChannel(ROOM), [own])
    await bring(a, b)
    assert.deepEqual((await ops.listIssues(a.ctx, { channel: ROOM })).issues.map((s) => s.id), [id])
    assert.equal((await seen(a, own)).away?.channel, 'Casa')
  })

  test('an act elsewhere leaves the tie as it was; tied there to its own desk\'s channel, it is that one, there only', async () => {
    const { a, b, id } = await two()
    await b.opened.s.actOnIssue(id, GUGA, ({ issue }, stamp) => setIssue(issue, { title: 'Outro' }, stamp))
    await ops.linkDesk(b.ctx, GUGA, { issue: id, desk: 'desk-1' })
    assert.deepEqual([(await partOf(b, id)).channel, (await partOf(b, id)).channelName], [`${ROOM}@machine-a`, 'Site'])
    await bring(a, b)
    assert.deepEqual([(await seen(a, id)).channel, (await seen(a, id)).away?.channel], [ROOM, undefined])

    await bring(b, a)
    const tied = await ops.linkChannel(b.ctx, GUGA, { issue: id, channel: ROOM })
    await b.settled()
    assert.deepEqual([tied.acted, tied.summary.channel, tied.summary.away?.channel], [true, ROOM, undefined])
    assert.match(tied.entries[0]!.text, /trocou a issue do canal da mesa Site para #casa-desk/)
    assert.ok(b.said.length > 0 && b.said.every((s) => s.id === ROOM))
    assert.deepEqual([(await partOf(b, id)).channel, (await partOf(b, id)).channelName], [`${ROOM}@machine-b`, 'Casa'])
    a.said.length = 0
    await bring(a, b)
    assert.deepEqual([(await seen(a, id)).channel, (await seen(a, id)).away?.channel], [`${ROOM}@machine-b`, 'Casa'])
    await ops.setProperties(a.ctx, GUGA, { issue: id, description: 'mais' })
    await a.settled()
    assert.deepEqual(a.said, [])
    const un = await ops.linkChannel(a.ctx, GUGA, { issue: id, channel: '' })
    assert.match(un.entries[0]!.text, /desligou a issue do canal da mesa Casa/)
  })

  test('also after a restart, and with the channels off, when nobody can say which rooms exist', async () => {
    const { a, b, id } = await two()
    await b.restart()
    assert.equal((await seen(b, id)).away?.channel, 'Site')
    await b.restart({ names: {} })
    assert.equal((await seen(b, id)).away?.channel, 'Site')
    await a.restart({ names: {} })
    assert.deepEqual([(await seen(a, id)).channel, (await seen(a, id)).away], [ROOM, undefined])
  })

  test('an ordinary channel is as it was: the same id on both, here when it exists', async () => {
    const { a, b, id } = await two()
    await ops.linkChannel(a.ctx, GUGA, { issue: id, channel: 'obra' })
    await bring(b, a)
    assert.deepEqual([(await seen(b, id)).channel, (await seen(b, id)).away?.channel, (await partOf(a, id)).channel], ['c_obra', undefined, 'c_obra'])
  })

  test('the choice between two versions names the desk, never the id', () => {
    const [said] = differences(PART, { channel: `${ROOM}@machine-a`, channelName: 'Site' }, { channel: 'c_obra', channelName: 'obra' }, {} as never)
    const text = JSON.stringify(said)
    assert.ok(text.includes('canal da mesa Site') && text.includes('#obra'), text)
    assert.doesNotMatch(text, /desk_/)
  })
})

test('what is carried from today\'s record has the same shape, and reads the same here', async () => {
  const m = machine('machine-a')
  const old = await oldStore(m.home)
  const { issue: { id } } = await old.create({ title: 'Da mesa', person: GUGA, channel: 'desk_desk-2' }, ANA)
  await old.dispose()
  const r = await migrate(m)
  assert.deepEqual([r.use, r.phase, r.stopped], ['new', 'done', undefined])
  const part = JSON.parse(await m.synced.readText(`registros/${id}/${PART}`)) as Record<string, unknown>
  assert.deepEqual([part.channel, part.channelName], ['desk_desk-2@machine-a', 'Obra'])
  assert.equal((await (await newStore(m)).get(id)).issue.channel, 'desk_desk-2')
})
