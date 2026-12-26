// What an issue names and this machine does not have (extensions/issues/away-rules.ts): born on one machine and read on another, each
// thing that stayed there is said by its name, nothing here acts on it, and nothing is erased for not being here.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { bring, place, slot } from './issues-two-rig.ts'

const ANA = { id: 'a1', name: 'ana' }
const BIA = { id: 'b1', name: 'bia' }
const GUGA = { id: 'user', name: 'Guga' }

/** Born on A: ana's, for bia of A, in a channel and a desk of A, using a folder there. B has another pane with ana's id. */
async function two() {
  const a = place('machine-a', { slots: [slot('a1', 'ana'), slot('b1', 'bia')], rooms: { c_obra: 'obra' }, desks: { 'desk-1': 'Site' } })
  const b = place('machine-b', { slots: [slot('a1', 'outra'), slot('z1', 'zeca')], rooms: { c_casa: 'casa' }, desks: { 'desk-1': 'Diversos' }, hour: 12, seed: 500, last: 100 })
  const { summary: { id } } = await ops.createIssue(a.ctx, ANA, { title: 'Viaja', plan: 'um', to: 'b1', channel: 'obra', desk: 'desk-1' })
  await ops.useOnMachine(a.ctx, ANA, { issue: id, add: { what: 'servidor', kind: 'processo', where: 'pid 7', undo: 'parar', until: 'o fim' } })
  await a.settled()
  await bring(b, a)
  b.sent.length = b.said.length = a.said.length = 0
  return { a, b, id }
}
const readText = async (p: Awaited<ReturnType<typeof two>>['a'], issue: string, more = {}): Promise<string> => (await p.verb('z1', 'read', { issue, ...more })).text

describe('an issue away from the machine it was born on', () => {
  test('the agent reads each thing by its name; where it was born nothing changes', async () => {
    const { a, b, id } = await two()
    const text = await readText(b, id)
    assert.match(text, /dono: ana \(a1\), não está nesta máquina · para: bia \(b1\), não está nesta máquina/)
    assert.match(text, /mesa: Site, não existe nesta máquina/)
    assert.match(text, /^canal #obra, não existe nesta máquina$/m)
    assert.match(text, /Em uso em outra máquina, e só lá se limpa \(1\):\n {2}u\d+ \[processo\] servidor$/m)
    assert.doesNotMatch(text, /pid 7/)
    assert.match(await readText(b, id, { section: 'used' }), /Em uso em outra máquina/)
    assert.match((await b.verb('z1', 'list', {})).text, /dono ana \(a1\), não está nesta máquina.*para bia \(b1\), não está nesta máquina/)
    const born = (await a.verb('a1', 'read', { issue: id })).text
    assert.doesNotMatch(born, /outra máquina|nesta máquina/)
    assert.match(born, /mesa: Site/)
    assert.deepEqual([(await a.opened.s.get(id)).summary.away, (await a.opened.s.get(id)).summary.awayOn], [undefined, undefined])
    assert.deepEqual((await b.opened.s.get(id)).summary.awayOn, { owner: 'machine-a', to: 'machine-a', openedBy: 'machine-a' }, 'the machine of each one')
    await ops.setProperties(b.ctx, GUGA, { issue: id, owner: 'a1' })
    assert.deepEqual((await b.opened.s.get(id)).summary.awayOn, { to: 'machine-a', openedBy: 'machine-a' })
    await bring(a, b)
    assert.deepEqual((await a.opened.s.get(id)).summary.awayOn, { owner: 'machine-b' })
  })

  test('the pane that has the owner\'s id here is not the owner: not told, not woken, not brought into a channel, and may not clean', async () => {
    const { b, id } = await two()
    await ops.setProperties(b.ctx, GUGA, { issue: id, description: 'outra' })
    await ops.linkChannel(b.ctx, GUGA, { issue: id, channel: 'casa' })
    await b.settled()
    assert.deepEqual([b.sent, b.woken, b.joins], [[], [], []])
    assert.deepEqual(b.said.map((s) => s.id), ['c_casa'], 'nothing is said in the channel that is not here')
    assert.match((await ops.readActivity(b.ctx, { issue: id, limit: 1 }))[0]!.text, /trocou a issue do canal #obra para #casa/)
    const r = await b.verb('a1', 'resource', { issue: id, add: { what: 'x', kind: 'pasta', where: 'C:/x', until: 'o fim' } })
    assert.match(r.text, /o dono .*, ana, não está nesta máquina; .*fique com ela antes/)
    assert.doesNotMatch((await b.verb('a1', 'read', { issue: id })).text, /conduct/)
  })

  test('taking it here is a normal act, also by the same id; the machine it left then says so, and the rest stays as it was', async () => {
    const { a, b, id } = await two()
    const o = await ops.setProperties(b.ctx, GUGA, { issue: id, owner: 'a1' })
    await b.settled()
    assert.deepEqual([o.acted, o.summary.owner, o.summary.ownerName, o.summary.away?.owner], [true, 'a1', 'outra', undefined])
    assert.equal(b.sent.length, 1)
    assert.deepEqual([o.summary.away?.to, o.summary.away?.channel, o.summary.away?.desk, o.summary.away?.used], [true, 'obra', 'Site', 1])
    await bring(a, b)
    const { summary } = await a.opened.s.get(id)
    assert.deepEqual([summary.owner, summary.away, summary.channel, summary.desk, summary.used], ['a1', { owner: true }, 'c_obra', 'desk-1', 1])
    // And back: the owner of the machine it was born on needs no word more.
    await ops.setProperties(a.ctx, GUGA, { issue: id, owner: 'a1' })
    await bring(b, a)
    assert.equal((await b.opened.s.get(id)).summary.away?.owner, true)
  })

  test('the desk and the channel can be taken out or changed here', async () => {
    const { a, b, id } = await two()
    const o = await ops.linkDesk(b.ctx, GUGA, { issue: id, desk: 'desk-1' })
    assert.deepEqual([o.summary.desk, o.summary.away?.desk], ['desk-1', undefined])
    assert.match(o.entries[0]!.text, /trocou a issue da mesa Site para Diversos/)
    const un = await ops.linkChannel(b.ctx, GUGA, { issue: id, channel: '' })
    assert.deepEqual([un.summary.channel, un.summary.away?.channel], [undefined, undefined])
    await bring(a, b)
    assert.deepEqual([(await a.opened.s.get(id)).summary.away, (await a.opened.s.get(id)).summary.desk], [{ desk: 'Diversos' }, undefined])
  })

  test('closing here says what stays in use there and refuses nothing; there, the list to clean stays and is given back', async () => {
    const { a, b, id } = await two()
    const r = await b.verb('z1', 'close', { issue: id })
    assert.equal(r.isError ?? false, false, r.text)
    assert.match(r.text, /1 coisa ficou em uso em outra máquina/)
    await bring(a, b)
    const { summary, doc } = await a.opened.s.get(id)
    assert.deepEqual([summary.stage, summary.used, doc.used.map((u) => [u.where, u.state])], ['closed', 1, [['pid 7', 'in-use']]])
    assert.match((await a.verb('a1', 'read', { issue: id })).text, /Em uso na máquina \(1\)/)
    const given = await a.verb('a1', 'resource', { issue: id, ids: [doc.used[0]!.id], state: 'clean' })
    assert.equal(given.isError ?? false, false, given.text)
    await bring(b, a)
    assert.equal((await b.opened.s.get(id)).summary.away?.used, undefined)
    const more = await a.verb('a1', 'resource', { issue: id, add: { what: 'x', kind: 'pasta', where: 'C:/x', until: 'o fim' } })
    assert.match(more.text, /está fechada/)
  })

  test('the activity says which authors are agents of another machine; the person is the same everywhere', async () => {
    const { a, b, id } = await two()
    await ops.setProperties(b.ctx, GUGA, { issue: id, description: 'outra' })
    await bring(a, b)
    const seen = async (p: typeof a): Promise<string[]> => (await ops.readActivity(p.ctx, { issue: id })).map((l) => `${l.by} ${l.away ?? 'aqui'}`)
    assert.deepEqual([new Set(await seen(b)), new Set(await seen(a))], [new Set(['user aqui', 'a1 true']), new Set(['user aqui', 'a1 aqui'])])
  })

  test('it survives a restart, served from the index', async () => {
    const { b, id } = await two()
    await b.opened.s.flush()
    await b.restart()
    const [s] = (await b.opened.s.list()).issues
    assert.deepEqual([s!.id, s!.away], [id, { owner: true, to: true, channel: 'obra', desk: 'Site', used: 1 }])
    b.rooms.c_obra = 'obra'
    assert.equal((await b.opened.s.list()).issues[0]!.away!.channel, undefined, 'the channel came to exist here')
  })
})
