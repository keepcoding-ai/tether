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
const BIA: Author = { id: 'b1', name: 'Bia' }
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
    const done = await store.check(e.id, { op: 'set', item: 's2', state: 'done' }, BIA)
    assert.deepEqual([done.item.by, done.item.byName], ['b1', 'Bia'])
    assert.deepEqual(done.checklistCount, { agent: { done: 1, total: 1 }, user: { done: 0, total: 1 } })

    const disk = JSON.parse(await readFile(join(home, 'efforts', e.id, 'checklist.json'), 'utf8'))
    assert.equal(disk.version, 1)
    assert.equal(disk.seq, 3)
    assert.equal(disk.agent[0].items[0].state, 'done')
    assert.equal(disk.user[0].text, 'Aprovar o layout')

    const act = await store.activity(e.id)
    const checks = act.filter((x) => x.field === 'checklist')
    assert.equal(checks.length, 4)
    assert.deepEqual([checks[0]!.by, checks[0]!.byName, checks[0]!.text], ['b1', 'Bia', 'marcou o passo "Rodar os testes" como feito'])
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
    const made = await Promise.all(Array.from({ length: N }, (_, i) => store.check(e.id, { op: 'add', text: `p${i}`, list: i % 2 ? 'user' : 'agent' }, i % 2 ? BIA : ANA)))
    assert.equal(new Set(made.map((r) => r.item.id)).size, N)
    await Promise.all(made.map((r, i) => store.check(e.id, { op: 'set', item: r.item.id, state: 'done' }, i % 2 ? GUGA : ANA)))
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
    await store.check(e.id, { op: 'add', text: 'Revisar', list: 'user' }, ANA)
    await store.check(e.id, { op: 'add', text: 'Marco' }, ANA)
    const far = await ask({ effort: e.id, op: 'set', item: 's1', state: 'done' }, 'remote')
    assert.deepEqual(far.checklistCount.user, { done: 1, total: 1 })
    assert.equal(far.item.by, 'user')
    const back = await ask({ effort: e.id, op: 'set', item: 's1', state: 'queued', by: 'a1' }, 'app')
    assert.deepEqual([back.item.state, back.item.by], ['queued', 'user'])
    for (const client of ['app', 'remote']) {
      for (const args of [
        { op: 'add', text: 'x' }, { op: 'set', item: 's2', state: 'done' }, { op: 'rename', item: 's2', text: 'x' },
        { op: 'move', item: 's2', list: 'user' }, { op: 'remove', item: 's2' }, { op: 'set', item: 's2', state: 'done', by: 'a1' },
      ]) await assert.rejects(ask({ effort: e.id, ...args }, client), (x: { code?: string; message?: string }) => x.code === 'agent-only' && /^Marcos: só o agente marca/.test(x.message!))
      for (const args of [
        { op: 'add', text: 'x', list: 'user' }, { op: 'rename', item: 's1', text: 'x' }, { op: 'move', item: 's1', list: 'agent' }, { op: 'remove', item: 's1' },
      ]) await assert.rejects(ask({ effort: e.id, ...args }, client), (x: { code?: string }) => x.code === 'mark-only')
      await assert.rejects(ask({ effort: e.id, op: 'set', item: 's1', state: 'doing' }, client), (x: { code?: string }) => x.code === 'person-state')
    }
    await assert.rejects(ask({ effort: e.id, op: 'set', item: 's1', state: 'queued' }, 'cli'), (x: { code?: string }) => x.code === 'not-moderator')
    const act = (await store.activity(e.id)).filter((x) => x.field === 'checklist')
    assert.deepEqual(act.map((x) => x.by), ['user', 'user', 'a1', 'a1'])
  })

  test('the verb in user: never set nor add with a state; a marked step keeps its list; no mark is made or lost', async () => {
    const { ctx, home, store } = await setup()
    const e = await createEffort(ctx, ANA, { title: 'Donos' })
    const check = (args: Record<string, unknown>) => verb(ctx, 'check', { effort: e.id, ...args })
    const err = async (args: Record<string, unknown>): Promise<unknown> => data(await check(args)).error
    await check({ op: 'add', text: 'u', list: 'user' }) // s1
    await check({ op: 'add', text: 'g', list: 'user' }) // s2
    await check({ op: 'add', text: 'k', parent: 's2' }) // s3
    await check({ op: 'add', text: 'a' }) // s4
    for (const item of ['s1', 's2']) assert.equal(await err({ op: 'set', item, state: 'queued' }), 'person-only')
    const no = await check({ op: 'set', item: 's1', state: 'done' })
    assert.equal(no.isError, true)
    assert.match(no.text, /Fica para você: só a pessoa marca; você pode acrescentar, editar, mover ou tirar o passo/)
    assert.equal(await err({ op: 'add', text: 'x', list: 'user', state: 'done' }), 'add-state')
    assert.equal(data(await check({ op: 'add', text: 'b', state: 'done' })).item.state, 'queued') // s5
    await store.check(e.id, { op: 'set', item: 's3', state: 'done' }, GUGA)
    await check({ op: 'set', item: 's4', state: 'doing' })
    for (const args of [{ item: 's2', list: 'agent' }, { item: 's3', parent: 's5' }, { item: 's4', list: 'user' }, { item: 's4', parent: 's1' }]) assert.equal(await err({ op: 'move', ...args }), 'marked-move')
    assert.equal(await err({ op: 'add', text: 'x', parent: 's3' }), 'done-parent')
    const path = join(home, 'efforts', e.id, 'checklist.json')
    await check({ op: 'add', text: 'q', parent: 's2' }) // s6
    for (const [args, c, text] of [
      [{ op: 'rename', item: 's3', text: 'x' }, 'marked-rename', /já foi marcado como feito pela pessoa.*acrescente outro passo, a fazer/],
      [{ op: 'move', item: 's3', parent: 's1' }, 'marked-parent', /só muda de ordem entre os mesmos irmãos/],
      [{ op: 'remove', item: 's6' }, 'unmarked-done', /s2 "g" apareceria como feito sem a pessoa marcar nada.*acrescente antes em s2 outro passo a fazer/],
    ] as const) {
      const before = await readFile(path, 'utf8')
      const r = await check(args)
      assert.equal(r.isError, true)
      assert.equal(data(r).error, c)
      assert.match(r.text, text)
      assert.equal(await readFile(path, 'utf8'), before)
    }
    assert.equal(data(await check({ op: 'move', item: 's5', parent: 's1' })).item.state, 'queued')
    assert.equal(data(await check({ op: 'move', item: 's5', list: 'agent' })).item.state, 'queued')
    const emptied = data(await check({ op: 'remove', item: 's3' }))
    assert.equal(emptied.checklist.user.find((i: { id: string }) => i.id === 's2').state, 'queued')
  })

  test('an old doing in user: reading keeps the bytes of the file and shows queued; a gesture on another step keeps it', async () => {
    const { ctx, home, store } = await setup()
    const e = await createEffort(ctx, ANA, { title: 'Antigo' })
    const path = join(home, 'efforts', e.id, 'checklist.json')
    const bytes = '{"seq":2, "user":[{"id":"s1","text":"velho","state":"doing"},{"id":"s2","text":"outro","state":"queued"}]}'
    await fsIo.writeTextAtomic(path, bytes)
    const read = await verb(ctx, 'read', { effort: e.id })
    assert.match(read.text, /\[ \] s1 velho/)
    assert.equal(data(read).checklist.user[0].state, 'queued')
    await store.list()
    assert.equal(await readFile(path, 'utf8'), bytes)
    const kept = async (): Promise<string> => JSON.parse(await readFile(path, 'utf8')).user[0].state
    const other = await verb(ctx, 'check', { effort: e.id, op: 'rename', item: 's2', text: 'novo' })
    assert.match(other.text, /\[ \] s1 velho/)
    assert.equal(data(other).checklist.user[0].state, 'queued')
    assert.equal(await kept(), 'doing')
    await store.check(e.id, { op: 'set', item: 's2', state: 'done' }, GUGA)
    assert.equal(await kept(), 'doing')
    const same = await verb(ctx, 'check', { effort: e.id, op: 'rename', item: 's1', text: 'velho' })
    assert.equal(data(same).item.state, 'queued')
    await store.check(e.id, { op: 'set', item: 's1', state: 'done' }, GUGA)
    assert.equal(await kept(), 'done')
  })
})
