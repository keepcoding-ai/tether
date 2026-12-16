// What the person does on an issue tied to a channel leaves one line of the tether there (extensions/issues/daemon/ops.ts, personSays):
// said to nobody, never for an agent or an act that changed nothing, never when the channel is closed or off, one per channel for a filter.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { createNotifier } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import type { Channel } from '../../extensions/channels/rules.ts'
import type { Workflows } from '../../extensions/issues/daemon/workflows.ts'

const homes: string[] = []
const stores: ReturnType<typeof openIssuesStore>[] = []
// Dispose every store first: its delayed index write must not land in a folder being removed.
after(async () => {
  for (const s of stores) await s.dispose()
  for (const h of homes) await fsIo.rm(h)
})

const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana')]
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }

async function rig() {
  const rooms: Record<string, { name: string; closed?: boolean }> = { c_obra: { name: 'obra' }, c_mesa: { name: 'mesa' } }
  const said: { id: string; body: string; to?: string }[] = []
  const fail = { say: false }
  const chan = (id: string): Channel | undefined => (rooms[id] ? ({ id, name: rooms[id]!.name, ...(rooms[id]!.closed ? { closed: { at: '' } } : {}) } as unknown as Channel) : undefined)
  const port = {
    nameOf: () => 'Guga',
    store: { get: chan, findOpen: (name: string) => chan(Object.keys(rooms).find((id) => rooms[id]!.name === name && !rooms[id]!.closed) ?? '') },
    join: async () => ({ ok: true }),
    system: { say: async (id: string, i: { body: string; to?: string }) => { if (fail.say) throw new Error('boom'); said.push({ id, body: i.body, ...(i.to ? { to: i.to } : {}) }); return { ok: true } } },
  } as unknown as ops.ChannelsPort
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-lines-'))
  homes.push(home)
  let n = 0
  const workflows = { get: async () => ({ id: 'w_1', name: 'Padrão', line: '', rules: ['uma regra', 'outra regra'], by: 'user' }) } as unknown as Workflows
  const store = openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') })
  stores.push(store)
  const ctx: ops.IssuesCtx = {
    store,
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => (state.off ? undefined : Promise.resolve(port)), notifier: createNotifier({ deliver: async () => { throw new Error('none') }, pending: () => [], cancel: () => false } as never, () => undefined),
    workflows,
  }
  const state = { off: false }
  /** An issue born in `obra`; the line of its tying is forgotten. */
  const born = async (title: string, channel: string | undefined = 'obra'): Promise<void> => {
    await ops.createIssue(ctx, GUGA, { title, ...(channel ? { channel } : {}) })
    said.length = 0
  }
  return { ctx, said, rooms, fail, state, born }
}
const bodies = (r: { said: { body: string }[] }): string[] => r.said.map((s) => s.body)

describe('the person\'s acts leave a line in the issue\'s channel', () => {
  test('approving: the deliverable quoted, or the count when many; said to nobody', async () => {
    const r = await rig()
    await r.born('Deploy')
    await ops.addPlan(r.ctx, ANA, { issue: 1, outline: 'Marco' })
    for (const t of ['a tela', 'o relatório', 'a conta']) await ops.deliverItem(r.ctx, ANA, { issue: 1, text: t, how: 'veja', milestone: 'p1' })
    const ids = (await ops.readDocument(r.ctx, 1)).deliverables.map((d) => d.id)
    await ops.approveItems(r.ctx, GUGA, { issue: 1, items: [ids[0]!] })
    await ops.approveItems(r.ctx, GUGA, { issue: 1, items: [ids[1]!, ids[2]!] })
    assert.deepEqual(bodies(r), ['Guga aprovou “a tela” na #1', 'Guga aprovou 2 entregas na #1'])
    assert.ok(r.said.every((s) => s.to === undefined && s.id === 'c_obra'))
  })

  test('returning with a note, and without; a long text is cut to one line', async () => {
    const r = await rig()
    await r.born('Deploy')
    await ops.addPlan(r.ctx, ANA, { issue: 1, outline: 'Marco' })
    await ops.deliverItem(r.ctx, ANA, { issue: 1, text: 'a tela', how: 'veja', milestone: 'p1' })
    await ops.deliverItem(r.ctx, ANA, { issue: 1, text: `longa ${'x'.repeat(300)}`, how: 'veja', milestone: 'p1' })
    const ids = (await ops.readDocument(r.ctx, 1)).deliverables.map((d) => d.id)
    await ops.returnItem(r.ctx, GUGA, { issue: 1, item: ids[0]!, note: 'falta o\nrodapé' })
    await ops.returnItem(r.ctx, GUGA, { issue: 1, item: ids[1]! })
    assert.equal(r.said[0]!.body, 'Guga devolveu “a tela” na #1: falta o rodapé')
    assert.match(r.said[1]!.body, /^Guga devolveu “longa x+…” na #1$/)
    assert.ok(!r.said[1]!.body.includes('\n') && r.said[1]!.body.length < 160)
  })

  test('answering a question says the answer; reopening one with no new answer says nothing', async () => {
    const r = await rig()
    await r.born('Deploy')
    const q = (await ops.ask(r.ctx, ANA, { issue: 1, question: 'qual cor?' })).items[0]!.id
    await ops.resolve(r.ctx, GUGA, { issue: 1, item: q, answer: 'verde' })
    assert.deepEqual(bodies(r), ['Guga resolveu “qual cor?” na #1: verde'])
    await ops.resolve(r.ctx, GUGA, { issue: 1, item: q, reopen: true })
    assert.equal(r.said.length, 1)
  })

  test('closing, reopening, suspending, hibernating and resuming, with and without a reason', async () => {
    const r = await rig()
    await r.born('Deploy')
    await ops.pauseIssues(r.ctx, GUGA, 'suspended', { issue: 1, reason: 'espera o Rui' })
    await ops.resumeIssues(r.ctx, GUGA, { issue: 1 })
    await ops.pauseIssues(r.ctx, GUGA, 'hibernated', { issue: 1 })
    await ops.resumeIssues(r.ctx, GUGA, { issue: 1, note: 'voltou' })
    await ops.close(r.ctx, GUGA, { issue: 1, note: 'pronto' })
    await ops.reopen(r.ctx, GUGA, { issue: 1 })
    assert.deepEqual(bodies(r), [
      'Guga suspendeu a #1: espera o Rui', 'Guga retomou a #1', 'Guga hibernou a #1', 'Guga retomou a #1: voltou', 'Guga fechou a #1: pronto', 'Guga reabriu a #1',
    ])
  })

  test('the workflow changed by hand, and a model applied', async () => {
    const r = await rig()
    await r.born('Deploy')
    await ops.workflowOp(r.ctx, GUGA, { op: 'set', issue: 1, text: '- regra um' })
    await ops.workflowOp(r.ctx, GUGA, { op: 'apply', issue: 1, shared: 'Padrão' })
    assert.deepEqual(bodies(r), ['Guga mudou o workflow da #1', 'Guga aplicou o workflow “Padrão” na #1'])
    await ops.workflowOp(r.ctx, GUGA, { op: 'apply', issue: 1, shared: 'Padrão' })
    assert.equal(r.said.length, 2, 'the same model again changes nothing: no line')
  })

  test('attaching quotes the file', async () => {
    const r = await rig()
    await r.born('Deploy')
    await ops.attachAny(r.ctx, GUGA, { issue: 1, name: 'print.png', content: Buffer.from('bytes').toString('base64') })
    assert.deepEqual(bodies(r), ['Guga anexou “print.png” na #1'])
  })
})

describe('when there is no line', () => {
  test('an agent\'s acts leave none', async () => {
    const r = await rig()
    await r.born('Deploy')
    await ops.pauseIssues(r.ctx, ANA, 'suspended', { issue: 1, reason: 'travado' })
    await ops.resumeIssues(r.ctx, ANA, { issue: 1 })
    await ops.close(r.ctx, ANA, { issue: 1 })
    await ops.reopen(r.ctx, ANA, { issue: 1 })
    await ops.attachAny(r.ctx, ANA, { issue: 1, name: 'a.md', content: Buffer.from('x').toString('base64') })
    await ops.workflowOp(r.ctx, ANA, { op: 'set', issue: 1, text: '- regra' })
    assert.deepEqual(bodies(r), [])
  })

  test('an act that changed nothing leaves none', async () => {
    const r = await rig()
    await r.born('Deploy')
    await ops.reopen(r.ctx, GUGA, { issue: 1 }).catch(() => undefined)
    await ops.pauseIssues(r.ctx, GUGA, 'suspended', { issue: 1 })
    r.said.length = 0
    await ops.pauseIssues(r.ctx, GUGA, 'suspended', { issue: 1 })
    assert.deepEqual(bodies(r), [])
  })

  test('a closed channel, or channels off: silence, the act stays and no failure is written', async () => {
    const r = await rig()
    await r.born('Deploy')
    r.rooms.c_obra!.closed = true
    const out = await ops.close(r.ctx, GUGA, { issue: 1 })
    assert.equal(out.acted, true)
    await ops.reopen(r.ctx, GUGA, { issue: 1 })
    r.state.off = true
    await ops.close(r.ctx, GUGA, { issue: 1 })
    assert.deepEqual(bodies(r), [])
    const acts = (await ops.readActivity(r.ctx, { issue: 1 })).map((e) => e.act)
    assert.ok(!acts.includes('channel') || acts.filter((a) => a === 'channel').length === 1, 'only the tying, no failure note')
    assert.equal(acts.filter((a) => a === 'close').length, 2)
  })

  test('a failing channel never undoes the act: the failure goes to the activity', async () => {
    const r = await rig()
    await r.born('Deploy')
    r.fail.say = true
    assert.equal((await ops.close(r.ctx, GUGA, { issue: 1 })).acted, true)
    const texts = (await ops.readActivity(r.ctx, { issue: 1 })).map((e) => e.text)
    assert.ok(texts.some((t) => /a linha do tether não foi dita no canal: boom/.test(t)))
  })

  test('an issue with no channel leaves none', async () => {
    const r = await rig()
    await r.born('Solta', '')
    await ops.close(r.ctx, GUGA, { issue: 1 })
    assert.deepEqual(bodies(r), [])
  })
})

describe('a pause over many issues', () => {
  test('one line per channel, naming the issues; above five, the count', async () => {
    const r = await rig()
    for (const t of ['Item um', 'Item dois', 'Item tres']) await r.born(t)
    await r.born('Item quatro', 'mesa')
    await ops.pauseIssues(r.ctx, GUGA, 'suspended', { filter: { text: 'Item' } })
    assert.deepEqual(bodies(r).sort(), ['Guga suspendeu #1, #2 e #3', 'Guga suspendeu a #4'])
    r.said.length = 0
    await ops.resumeIssues(r.ctx, GUGA, { filter: { channel: 'obra' }, note: 'passou' })
    assert.deepEqual(bodies(r), ['Guga retomou #1, #2 e #3: passou'])

    const big = await rig()
    for (let i = 0; i < 7; i++) await big.born(`Item ${i}`)
    await ops.pauseIssues(big.ctx, GUGA, 'hibernated', { filter: { channel: 'obra' } })
    assert.deepEqual(bodies(big), ['Guga hibernou 7 issues deste canal'])
  })
})
