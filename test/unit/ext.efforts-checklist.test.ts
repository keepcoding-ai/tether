// The checklist of an effort on the daemon's side: the store (checklist.json beside EFFORT.md, the Activity, the index's count),
// `read` and `list` carrying it, the verb `check` (as the door runs it) and the screen's request `check` (who may ask). A real
// store over the real `api.io` in a temporary home; fake slots; no channels. The user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { createEffort, listEfforts, readEffort, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { EFFORT_REQUESTS, registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore, type ChangeEvent, type EffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { EFFORT_VERBS } from '../../extensions/efforts/daemon/verbs.ts'
import { failOf } from '../../extensions/efforts/daemon/verbs/common.ts'
import { ChecklistError } from '../../extensions/efforts/checklist-rules.ts'
import type { Author } from '../../extensions/efforts/rules.ts'
import type { ExtRequestContext } from '../../src/daemon/door/types.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const GUGA: Author = { id: 'user', name: 'Guga' }
const ANA: Author = { id: 'a1', name: 'Ana' }
const slot = (slotId: string, name: string): SlotState => ({ slotId, kind: 'claude', name, cwd: '/x' }) as unknown as SlotState
const data = (r: { data?: unknown }): Record<string, any> => r.data as Record<string, any>
const code = (c: string) => (e: unknown): boolean => e instanceof ChecklistError && e.code === c

async function setup(): Promise<{ home: string; store: EffortsStore; ctx: EffortsCtx }> {
  const home = await mkdtemp(join(tmpdir(), 'tether-efforts-checklist-'))
  homes.push(home)
  let tick = 0
  let n = 0
  const store = openEffortsStore({ io: fsIo, home, now: () => new Date(Date.UTC(2026, 10, 29, 12, 0, tick++)), random: () => (n++).toString(36).padEnd(8, 'q') })
  await store.ready
  const slots = new Map([['a1', slot('a1', 'Ana')]])
  const ctx: EffortsCtx = { store, slots: { get: (id: string) => slots.get(id), list: () => [...slots.values()] } as never, channels: () => undefined, log: () => {} }
  return { home, store, ctx }
}
const newEffort = (s: EffortsStore, title = 'Frente') => s.create({ title, owner: ANA.id, ownerName: ANA.name }, GUGA)

describe('store', () => {
  test('a new effort has an empty checklist; get gives the lists and the count; the summary has no count yet', async () => {
    const { store } = await setup()
    const e = await newEffort(store)
    const got = await store.get(e.id)
    assert.deepEqual(got!.checklist, { agent: [], user: [] })
    assert.deepEqual(got!.checklistCount, { agent: { done: 0, total: 0 }, user: { done: 0, total: 0 } })
    const { efforts } = await store.list()
    assert.equal('checklist' in efforts[0]!, false)
  })

  test('gestures go to checklist.json beside EFFORT.md, each one to the Activity by who did it, and survive a reopen', async () => {
    const { home, store } = await setup()
    const e = await newEffort(store)
    const a = await store.check(e.id, { op: 'add', text: 'Montar a base' }, ANA)
    assert.equal(a.changed, true)
    assert.equal(a.item.id, 's1')
    await store.check(e.id, { op: 'add', text: 'Rodar os testes', parent: 's1' }, ANA)
    await store.check(e.id, { op: 'add', text: 'Aprovar o layout', list: 'user' }, ANA)
    const done = await store.check(e.id, { op: 'set', item: 's2', state: 'done' }, GUGA)
    assert.deepEqual([done.item.by, done.item.byName], ['user', 'Guga'])
    assert.deepEqual(done.checklistCount, { agent: { done: 1, total: 1 }, user: { done: 0, total: 1 } })

    const disk = JSON.parse(await readFile(join(home, 'efforts', e.id, 'checklist.json'), 'utf8'))
    assert.equal(disk.version, 1)
    assert.equal(disk.seq, 3)
    assert.equal(disk.agent[0].items[0].state, 'done')
    assert.equal(disk.user[0].text, 'Aprovar o layout')

    const act = await store.activity(e.id)
    const checks = act.filter((x) => x.field === 'checklist')
    assert.equal(checks.length, 4)
    assert.deepEqual([checks[0]!.by, checks[0]!.byName, checks[0]!.text], ['user', 'Guga', 'marcou o passo "Rodar os testes" como feito'])
    assert.deepEqual([checks[3]!.by, checks[3]!.to], ['a1', 's1: Montar a base'])

    const again = openEffortsStore({ io: fsIo, home })
    const got = await again.get(e.id)
    assert.equal(got!.checklist.agent[0]!.items![0]!.state, 'done')
    assert.deepEqual(got!.checklistCount.agent, { done: 1, total: 1 })
  })

  test('the index carries the count of each list; a change announces the effort with it; the effort is touched', async () => {
    const { home, store } = await setup()
    const e = await newEffort(store)
    const seen: ChangeEvent[] = []
    store.onChange((x) => seen.push(x))
    await store.check(e.id, { op: 'add', text: 'p', list: 'user' }, ANA)
    const last = seen.at(-1) as { kind: 'effort'; summary: Record<string, any> }
    assert.deepEqual(last.summary.checklist, { agent: { done: 0, total: 0 }, user: { done: 0, total: 1 } })
    const { efforts } = await store.list()
    assert.deepEqual((efforts[0] as any).checklist.user, { done: 0, total: 1 })
    assert.equal(efforts[0]!.updatedBy, 'a1')
    const index = JSON.parse(await readFile(join(home, 'efforts', 'index.json'), 'utf8'))
    assert.deepEqual(index.efforts[0].checklist.user, { done: 0, total: 1 })
    await store.check(e.id, { op: 'remove', item: 's1' }, ANA)
    assert.equal('checklist' in (await store.list()).efforts[0]!, false)
  })

  test('a gesture that changes nothing writes nothing; a refusal keeps the file and the Activity as they were', async () => {
    const { home, store } = await setup()
    const e = await newEffort(store)
    await store.check(e.id, { op: 'add', text: 'p' }, ANA)
    const before = await readFile(join(home, 'efforts', e.id, 'checklist.json'), 'utf8')
    const actBefore = (await store.activity(e.id)).length
    const same = await store.check(e.id, { op: 'set', item: 's1', state: 'queued' }, ANA)
    assert.equal(same.changed, false)
    await assert.rejects(store.check(e.id, { op: 'add', text: '  ' }, ANA), code('empty-text'))
    await assert.rejects(store.check(e.id, { op: 'move', item: 's1', parent: 's1' }, ANA), code('into-itself'))
    await assert.rejects(store.check(e.id, { op: 'rename', item: 's9', text: 'x' }, ANA), code('no-item'))
    assert.equal(await readFile(join(home, 'efforts', e.id, 'checklist.json'), 'utf8'), before)
    assert.equal((await store.activity(e.id)).length, actBefore)
    await assert.rejects(store.check('e_nope', { op: 'add', text: 'x' }, ANA), (x: { code?: string }) => x.code === 'no-effort')
  })

  test('gestures made at the same time lose nothing: every step is kept, with its own id, in the file and the Activity', async () => {
    const { home, store } = await setup()
    const e = await newEffort(store)
    const N = 25
    const made = await Promise.all(Array.from({ length: N }, (_, i) => store.check(e.id, { op: 'add', text: `p${i}`, list: i % 2 ? 'user' : 'agent' }, i % 2 ? GUGA : ANA)))
    assert.equal(new Set(made.map((r) => r.item.id)).size, N)
    await Promise.all(made.map((r) => store.check(e.id, { op: 'set', item: r.item.id, state: 'done' }, ANA)))
    const disk = JSON.parse(await readFile(join(home, 'efforts', e.id, 'checklist.json'), 'utf8'))
    assert.equal(disk.seq, N)
    const all = [...disk.agent, ...disk.user] as Array<{ text: string; state: string }>
    assert.deepEqual(all.map((i) => i.text).sort(), Array.from({ length: N }, (_, i) => `p${i}`).sort())
    assert.ok(all.every((i) => i.state === 'done'))
    assert.equal((await store.activity(e.id, { limit: 200 })).filter((x) => x.field === 'checklist').length, 2 * N)
  })

  test('a broken checklist.json reads as what can be saved of it', async () => {
    const { home, store } = await setup()
    const e = await newEffort(store)
    await fsIo.writeTextAtomic(join(home, 'efforts', e.id, 'checklist.json'), '{ not json')
    assert.deepEqual((await store.get(e.id))!.checklist, { agent: [], user: [] })
    await fsIo.writeTextAtomic(join(home, 'efforts', e.id, 'checklist.json'), JSON.stringify({ agent: [{ id: 's4', text: 'kept' }, { id: 'zz', text: 'dropped' }] }))
    const r = await store.check(e.id, { op: 'add', text: 'next' }, ANA)
    assert.equal(r.item.id, 's5')
    assert.deepEqual(r.checklist.agent.map((i) => i.text), ['kept', 'next'])
  })
})

describe('read, list, verb and request', () => {
  const caller = { slotId: 'a1', state: slot('a1', 'Ana'), proven: true, via: 'mcp' } as never
  const def = (name: string) => EFFORT_VERBS.find((v) => v.name === name)!
  // as the door runs a verb: an error with a code becomes the verb's error result
  const verb = (ctx: EffortsCtx, name: string, args: Record<string, unknown>) => def(name).run(ctx, caller, args).catch(failOf)

  test('read carries the lists and the count, and prints them; list carries the count', async () => {
    const { ctx } = await setup()
    const e = await createEffort(ctx, ANA, { title: 'Ler' })
    await verb(ctx, 'check', { effort: e.id, op: 'add', text: 'Grupo' })
    await verb(ctx, 'check', { effort: e.id, op: 'add', text: 'Folha', parent: 's1' })
    const v = await readEffort(ctx, e.id)
    assert.equal(v.checklist.agent[0]!.items![0]!.text, 'Folha')
    assert.deepEqual(v.checklistCount.agent, { done: 0, total: 1 })
    const read = await verb(ctx, 'read', { effort: e.id })
    assert.match(read.text, /Marcos \(0\/1\):\n {2}\[ \] s1 Grupo\n {4}\[ \] s2 Folha/)
    assert.deepEqual(data(read).checklistCount.agent, { done: 0, total: 1 })
    const listed = await listEfforts(ctx, {})
    assert.deepEqual((listed.efforts[0] as any).checklist, { agent: { done: 0, total: 1 }, user: { done: 0, total: 0 } })
    const viaVerb = await verb(ctx, 'list', {})
    assert.deepEqual(data(viaVerb).efforts[0].checklist.agent, { done: 0, total: 1 })
  })

  test('the verb: every op, the text it prints, and its refusals with clear codes', async () => {
    const { ctx, store } = await setup()
    const e = await createEffort(ctx, ANA, { title: 'Verbo' })
    const add = await verb(ctx, 'check', { effort: e.id, op: 'add', text: 'Um', list: 'agent' })
    assert.equal(add.isError, undefined)
    assert.equal(data(add).item.id, 's1')
    assert.equal(data(add).effort, e.id)
    assert.match(add.text, /^Passo s1 acrescentado: Um\.\nMarcos 0\/1 · Fica para você 0\/0\n/)
    await verb(ctx, 'check', { effort: e.id, op: 'add', text: 'Dois', list: 'user' })
    const set = await verb(ctx, 'check', { effort: e.id, op: 'set', item: 's1', state: 'doing' })
    assert.match(set.text, /^Passo s1 marcado como fazendo: Um\./)
    const ren = await verb(ctx, 'check', { effort: e.id, op: 'rename', item: 's2', text: 'Dois!' })
    assert.equal(data(ren).item.text, 'Dois!')
    const mv = await verb(ctx, 'check', { effort: e.id, op: 'move', item: 's2', parent: 's1' })
    assert.equal(data(mv).checklist.agent[0].items[0].id, 's2')
    const top = await verb(ctx, 'check', { effort: e.id, op: 'move', item: 's2', parent: '', list: 'user' })
    assert.deepEqual(data(top).checklist.user.map((i: { id: string }) => i.id), ['s2'])
    // s1 was doing; as a group it took the state of s2 (queued), and keeps it as a leaf again.
    const same = await verb(ctx, 'check', { effort: e.id, op: 'set', item: 's1', state: 'queued' })
    assert.equal(same.text.split('\n')[0], 'Nada mudou no passo s1.')
    const rm = await verb(ctx, 'check', { effort: e.id, op: 'remove', item: 's2' })
    assert.match(rm.text, /^Passo s2 tirado: Dois!\./)
    assert.equal((await store.activity(e.id)).filter((x) => x.field === 'checklist' && x.by === 'a1' && x.byName === 'Ana').length, 7)

    const err = async (args: Record<string, unknown>): Promise<unknown> => data(await verb(ctx, 'check', { effort: e.id, ...args })).error
    assert.equal(await err({ op: 'toggle' }), 'bad-op')
    assert.equal(await err({ op: 'add' }), 'empty-text')
    assert.equal(await err({ op: 'add', text: 'x', list: 'both' }), 'bad-list')
    assert.equal(await err({ op: 'set', item: 's1', state: 'stalled' }), 'bad-state')
    assert.equal(await err({ op: 'set', item: 's77', state: 'done' }), 'no-item')
    assert.equal(await err({ op: 'set', state: 'done' }), 'bad-request')
    await verb(ctx, 'check', { effort: e.id, op: 'add', text: 'Filho', parent: 's1' })
    const group = await verb(ctx, 'check', { effort: e.id, op: 'set', item: 's1', state: 'done' })
    assert.equal(data(group).error, 'group-state')
    assert.equal(group.isError, true)
    assert.match(group.text, /é um grupo: o estado dele vem dos passos dentro dele/)
    assert.equal(await err({ op: 'move', item: 's1', parent: 's1' }), 'into-itself')
    assert.equal(await err({ op: 'add', text: 'x', position: -1 }), 'bad-request') // the shared reader of integers refuses it first
    assert.equal(data(await verb(ctx, 'check', { effort: 'e_nope', op: 'add', text: 'x' })).error, 'no-effort')
  })

  test('the request: the person from the app or from afar, refused to anyone else; the same gesture, by the person', async () => {
    const { ctx, store } = await setup()
    const e = await createEffort(ctx, ANA, { title: 'Pedido' })
    assert.ok(EFFORT_REQUESTS.some(([n]) => n === 'check'))
    type Handler = (args: unknown, rctx: ExtRequestContext) => Promise<unknown>
    const handlers = new Map<string, Handler>()
    const api = { requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return { dispose: () => { handlers.delete(name) } } } } }
    registerEffortRequests(api as never, Promise.resolve(ctx))
    const ask = (args: Record<string, unknown>, client: string) => handlers.get('check')!(args, { client } as ExtRequestContext) as Promise<any>
    const r = await ask({ effort: e.id, op: 'add', text: 'Revisar', list: 'user' }, 'app')
    assert.equal(r.item.id, 's1')
    assert.equal(r.item.by, 'user')
    const far = await ask({ effort: e.id, op: 'set', item: 's1', state: 'done' }, 'remote')
    assert.deepEqual(far.checklistCount.user, { done: 1, total: 1 })
    await assert.rejects(ask({ effort: e.id, op: 'set', item: 's1', state: 'queued' }, 'cli'), (x: { code?: string }) => x.code === 'not-moderator')
    await assert.rejects(ask({ effort: e.id, op: 'move', item: 's1', parent: 's1' }, 'app'), (x: { code?: string }) => x.code === 'into-itself')
    const act = (await store.activity(e.id)).filter((x) => x.field === 'checklist')
    assert.deepEqual(act.map((x) => x.by), ['user', 'user'])
  })
})
