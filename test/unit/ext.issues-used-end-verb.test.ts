// Giving the machine back, end to end (verbs.ts and requests' operations over a real record in a temporary home): how an entry ends,
// the milestone that asks back and whom it tells, and the closing that waits.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { registerIssueVerbs } from '../../extensions/issues/daemon/verbs.ts'
import { noticesOf } from '../../extensions/issues/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })
const slot = (slotId: string, name: string): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running' }) as unknown as SlotState
const data = (r: VerbResult): Record<string, any> => r.data as Record<string, any>

/** Issue #1 of ana: p1 with p2 and p3; u4 a folder for p2, u5 a server for p1. */
async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-used-end-'))
  homes.push(home)
  let n = 0
  const store = openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0'), flushMs: 60_000 })
  const slots = [slot('a1', 'ana'), slot('b1', 'bia')]
  const told: { slot: string; line: string }[] = []
  const ctx: ops.IssuesCtx = {
    store, slots: { get: (id) => slots.find((s) => s.slotId === id), list: () => slots },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort),
    notifier: { tell: (...a) => { told.push(...noticesOf(...a)) } },
  }
  const verbs = new Map<string, VerbContribution>()
  registerIssueVerbs({ verbs: { register: (v) => { verbs.set(v.name, v); return { dispose: () => {} } }, instructions: () => ({ dispose: () => {} }) }, log: () => {} }, Promise.resolve(ctx))
  const as = (slotId: string) => async (name: string, args: Record<string, unknown>): Promise<VerbResult> =>
    verbs.get(name)!.run({ slotId, state: slot(slotId, slotId === 'a1' ? 'ana' : 'bia'), via: 'mcp', proven: true }, { issue: 1, ...args }) as Promise<VerbResult>
  const ana = as('a1')
  await verbs.get('create')!.run({ slotId: 'a1', state: slots[0]!, via: 'mcp', proven: true }, { title: 'A', plan: 'Marco\n  a\n  b' })
  await ana('resource', { add: [{ what: 'a pasta', kind: 'pasta', where: 'C:/t/x', until: 'p2' }, { what: 'o servidor', kind: 'processo', where: 'localhost:4100', undo: 'parar', until: 'p1' }] })
  const person = await ops.authorOf(ctx, 'user')
  return { ctx, store, ana, bia: as('b1'), person, told, gone: (id: string) => { slots.splice(slots.findIndex((s) => s.slotId === id), 1) } }
}

test('the milestone asks back in the answer; when another did it, the owner is told too', async () => {
  const { ana, bia, told } = await bench()
  const r = await bia('item', { ids: ['p2'], state: 'done' })
  assert.match(r.text, /Atenção: o marco p2 "a" terminou e só a ele servia u4 "a pasta" \(pasta, C:\/t\/x\)\. Devolva agora: .*issues_clean/)
  assert.deepEqual(data(r).ended, [{ milestone: 'p2', how: 'done', used: ['u4'] }])
  assert.deepEqual(told.map((n) => n.slot), ['a1'])
  assert.match(told[0]!.line, /^#1 "A": bia mexeu no plano; o marco p2 .*issues_read \{"issue":"#1","section":"used"\}$/)
  const text = (await ana('read', {})).text
  assert.match(text, /u4 \[pasta\] a pasta · C:\/t\/x · o marco terminou\n/)
  assert.doesNotMatch(text, /localhost:4100 · o marco/)

  told.length = 0
  const group = await ana('item', { ids: ['p3'], state: 'done' })
  assert.match(group.text, /o marco p1 "Marco" terminou e só a ele servia u5/)
  assert.deepEqual(told, [], 'the owner did it: the answer is enough')
  assert.doesNotMatch((await ana('item', { ids: ['p3'], why: 'x' })).text, /Atenção/)
})

test('closing waits for what is in use, and says what was left', async () => {
  const { ctx, ana, bia, person } = await bench()
  const no = await ana('close', {})
  assert.deepEqual([no.isError, data(no).error], [true, 'in-use'])
  assert.match(no.text, /2 coisas em uso na máquina: u4 "a pasta" \(pasta, C:\/t\/x\); u5/)
  assert.match((await bia('close', {})).text, /Quem limpa é o dono, ana/)
  await assert.rejects(ops.close(ctx, person, { issue: 1 }), { code: 'in-use' }, 'the owner still has its pane')
  assert.equal((await ops.readDocument(ctx, 1)).summary.closedAt, undefined)
  assert.equal(data(await ana('resource', { ids: ['u4'], state: 'clean' })).error, 'bad-state')
  await ana('resource', { ids: ['u5'], state: 'clean' })
  await ana('resource', { ids: ['u4'], state: 'left', left: 'aberta no editor' })
  const yes = await ana('close', { note: 'feito' })
  assert.equal(yes.isError ?? false, false, yes.text)
  assert.match(yes.text, /1 coisa deixada na máquina: u4 "a pasta"/)
  assert.equal(data(yes).open.left, 1)
})

test('with no agent left the person closes, in one act, and what was in use is left with the reason', async () => {
  const { ctx, store, bia, person, gone } = await bench()
  gone('a1')
  assert.match((await bia('close', {})).text, /ana, não existe mais: fique com ela/)
  const events: unknown[] = []
  store.onChange((e) => events.push(e))
  const o = await ops.close(ctx, person, { issue: 1, note: 'chega' })
  assert.deepEqual([o.summary.stage, o.summary.outcome, 'used' in o.summary], ['closed', 'chega', false])
  assert.deepEqual(o.entries.map((e) => e.act), ['close', 'end-used'])
  assert.deepEqual(o.open.left.map((u) => u.id), ['u4', 'u5'])
  assert.equal(events.length, 1)
  const doc = await ops.readDocument(ctx, 1)
  assert.deepEqual(doc.used!.map((u) => [u.state, u.left]), [['left', 'sem agente para limpar'], ['left', 'sem agente para limpar']])
  assert.deepEqual((await ops.readActivity(ctx, { issue: 1, limit: 2 })).map((e) => e.act).sort(), ['close', 'end-used'])
})

test('an issue without an owner: the person closes it, an agent takes it first', async () => {
  const { ctx, ana, bia, person } = await bench()
  await ana('set', { owner: '' })
  assert.match((await bia('close', {})).text, /sem dono: fique com ela/)
  assert.equal((await ops.close(ctx, person, { issue: 1 })).open.left.length, 2)
})

test('linking and closing at the same time never closes over something in use', async () => {
  const add = { add: { what: 'outra', kind: 'pasta', where: 'C:/t/y', until: 'x' } }
  for (const linkFirst of [true, false]) {
    const { ctx, ana } = await bench()
    await ana('resource', { ids: ['u4', 'u5'], remove: true })
    const calls = [() => ana('resource', add), () => ana('close', {})]
    const [a, b] = await Promise.all((linkFirst ? calls : calls.reverse()).map((f) => f()))
    assert.deepEqual([a!.isError ?? false, b!.isError ?? false], [false, true], 'the first one in wins and the other is refused')
    assert.equal(data(b!).error, linkFirst ? 'in-use' : 'bad-state')
    const { summary } = await ops.readDocument(ctx, 1)
    assert.equal(summary.stage === 'closed' && summary.used !== undefined, false)
  }
})
