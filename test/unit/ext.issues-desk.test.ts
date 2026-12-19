// The issue's `desk` property (extensions/issues): set at creation (asked for, or the creating agent's own desk, once), moved and
// taken out by the verb's operation, never changed by the owner, kept in a closed issue's summary, and filtered with honest counts.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { createNotifier, type DeliveryPort } from '../../extensions/issues/daemon/notify.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const slot = (slotId: string, name: string, over: object = {}): SlotState => ({ slotId, name, kind: 'claude', cwd: 'C:/x', status: 'running', ...over }) as unknown as SlotState
const SLOTS = [slot('a1', 'ana', { desk: { id: 'd_obra', name: 'Obra' } }), slot('b1', 'bia'), slot('c1', 'caio', { inDrawer: true, drawer: 'drawer-2' }), slot('e1', 'edu', { inDrawer: true })]
const ANA = { id: 'a1', name: 'ana' }
const BIA = { id: 'b1', name: 'bia' }
const CAIO = { id: 'c1', name: 'caio' }
const EDU = { id: 'e1', name: 'edu' }
const GUGA = { id: 'user', name: 'Guga' }
const MAP: DeskMap = { desks: [{ id: 'd_obra', name: 'Obra', kind: 'queue', panes: [] }, { id: 'd_casa', name: 'Casa', kind: 'queue', panes: [] }], drawer: [] }

const nobody: DeliveryPort = { deliver: async () => { throw new Error('sem entrega') }, pending: () => [], cancel: () => false }

async function bench(map: DeskMap | null = MAP) {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-desk-'))
  homes.push(home)
  let n = 0
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: (id) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    channels: () => Promise.resolve({ nameOf: () => 'Guga' } as unknown as ops.ChannelsPort),
    notifier: createNotifier(nobody, () => undefined),
    desks: { map: () => map ?? undefined },
  }
  return ctx
}

describe('the desk at creation', () => {
  test('asked for: it is set; without it the person\'s issue has none', async () => {
    const ctx = await bench()
    const a = await ops.createIssue(ctx, GUGA, { title: 'A', desk: 'd_casa' })
    const b = await ops.createIssue(ctx, GUGA, { title: 'B' })
    assert.deepEqual([a.summary.desk, b.summary.desk, 'desk' in b.summary], ['d_casa', undefined, false])
    assert.equal((await ops.readDocument(ctx, 1)).summary.desk, 'd_casa')
  })

  test('an agent\'s issue takes its pane\'s desk once; the option wins; a pane in a drawer gives that drawer; a pane outside desks gives none', async () => {
    const ctx = await bench()
    const own = await ops.createIssue(ctx, ANA, { title: 'Da mesa dela' })
    const asked = await ops.createIssue(ctx, ANA, { title: 'Pedida', desk: 'd_casa' })
    const loose = await ops.createIssue(ctx, BIA, { title: 'Solta' })
    const drawer = await ops.createIssue(ctx, CAIO, { title: 'Gaveta' })
    assert.deepEqual([own.summary.desk, asked.summary.desk, loose.summary.desk, drawer.summary.desk], ['d_obra', 'd_casa', undefined, 'drawer-2'])
    assert.equal((await ops.createIssue(ctx, EDU, { title: 'Gaveta 1' })).summary.desk, 'drawer', 'an older map names no drawer: the first')
    // Once: the pane moves to another desk and the issue stays where it was born.
    SLOTS[0] = slot('a1', 'ana', { desk: { id: 'd_casa', name: 'Casa' } })
    try { assert.equal((await ops.readDocument(ctx, own.summary.id)).summary.desk, 'd_obra') } finally { SLOTS[0] = slot('a1', 'ana', { desk: { id: 'd_obra', name: 'Obra' } }) }
  })

  test('an unknown desk refuses and leaves no issue behind, naming the id and how to list the desks', async () => {
    const ctx = await bench()
    await assert.rejects(ops.createIssue(ctx, GUGA, { title: 'X', desk: 'd_zumbi' }), code('no-desk', /"d_zumbi".*agents_list/))
    assert.equal((await ctx.store.list({ closed: true })).total, 0)
  })
})

describe('moving and taking out', () => {
  test('moves, takes out, one entry per change, and what is already so counts as nothing', async () => {
    const ctx = await bench()
    await ops.createIssue(ctx, GUGA, { title: 'A' })
    const put = await ops.linkDesk(ctx, GUGA, { issue: 1, desk: 'd_obra' })
    assert.deepEqual([put.acted, put.summary.desk, put.entries.map((e) => e.act), put.entries[0]!.text], [true, 'd_obra', ['desk'], 'levou a issue para a mesa Obra'])
    const same = await ops.linkDesk(ctx, GUGA, { issue: 1, desk: 'd_obra' })
    assert.deepEqual([same.acted, same.entries.length], [false, 0])
    const moved = await ops.linkDesk(ctx, GUGA, { issue: 1, desk: 'd_casa' })
    assert.equal(moved.entries[0]!.text, 'trocou a issue da mesa Obra para Casa')
    const out = await ops.linkDesk(ctx, GUGA, { issue: 1, desk: '' })
    assert.deepEqual([out.summary.desk, 'desk' in out.summary, out.entries[0]!.text], [undefined, false, 'tirou a issue da mesa Casa'])
    assert.equal((await ops.linkDesk(ctx, GUGA, { issue: 1, desk: '' })).acted, false)
  })

  test('an unknown id refuses, names the id and says how to list; the issue stays', async () => {
    const ctx = await bench()
    await ops.createIssue(ctx, GUGA, { title: 'A', desk: 'd_obra' })
    await assert.rejects(ops.linkDesk(ctx, GUGA, { issue: 1, desk: 'd_zumbi' }), code('no-desk', /"d_zumbi".*agents_list/))
    assert.equal((await ops.readDocument(ctx, 1)).summary.desk, 'd_obra')
  })

  test('with no desk map known the id is taken as given', async () => {
    const ctx = await bench(null)
    await ops.createIssue(ctx, GUGA, { title: 'A' })
    assert.equal((await ops.linkDesk(ctx, GUGA, { issue: 1, desk: 'd_qualquer' })).summary.desk, 'd_qualquer')
  })

  test('changing the owner never changes the desk', async () => {
    const ctx = await bench()
    await ops.createIssue(ctx, ANA, { title: 'A' })
    const r = await ops.setProperties(ctx, GUGA, { issue: 1, owner: 'bia' })
    assert.deepEqual([r.summary.owner, r.summary.desk], ['b1', 'd_obra'])
    const none = await ops.setProperties(ctx, GUGA, { issue: 1, owner: '' })
    assert.equal(none.summary.desk, 'd_obra')
  })

  test('the verb answers the desk', async () => {
    const ctx = await bench()
    await ops.createIssue(ctx, GUGA, { title: 'A' })
    const verb = ISSUE_VERBS.find((v) => v.name === 'desk')!
    const answered = await verb.run(ctx, GUGA, { issue: 1, desk: 'd_casa' } as never)
    assert.match(JSON.stringify(answered), /"desk":"d_casa"/)
  })
})

describe('the desk of a closed issue and the filter', () => {
  test('a closed issue\'s summary keeps the desk (from closed.json, after a restart too), and the filter counts it', async () => {
    const ctx = await bench()
    await ops.createIssue(ctx, GUGA, { title: 'Aberta', desk: 'd_obra' })
    await ops.createIssue(ctx, GUGA, { title: 'Fechada', desk: 'd_obra' })
    await ops.createIssue(ctx, GUGA, { title: 'Outra', desk: 'd_casa' })
    await ops.createIssue(ctx, GUGA, { title: 'Sem mesa' })
    await ops.close(ctx, GUGA, { issue: 2 })
    await ctx.store.flush()
    const memory = ctx.store.memoryEntries()
    assert.equal(memory <= 3, true)
    {
      const shown = await ops.listIssues(ctx, { desk: 'd_obra' })
      assert.deepEqual([shown.issues.map((s) => s.number), shown.counts.closed, shown.total], [[1], 1, 1])
      const withClosed = await ops.listIssues(ctx, { desk: 'd_obra', closed: true })
      assert.deepEqual([withClosed.issues.map((s) => s.number).sort(), withClosed.issues.find((s) => s.number === 2)?.desk], [[1, 2], 'd_obra'])
      assert.equal((await ops.listIssues(ctx, { desk: 'd_casa', closed: true })).total, 1)
      assert.equal((await ops.listIssues(ctx, { desk: 'd_zumbi', closed: true })).total, 0)
    }
  })
})

describe('the drawers as desks', () => {
  test('a drawer id is accepted by the desk act and at creation, and named in the activity', async () => {
    const ctx = await bench()
    await ops.createIssue(ctx, GUGA, { title: 'A', desk: 'drawer-3' })
    const put = await ops.linkDesk(ctx, GUGA, { issue: 1, desk: 'drawer' })
    assert.deepEqual([put.summary.desk, put.entries[0]!.text], ['drawer', 'trocou a issue da mesa Gaveta 3 para Gaveta'])
    await assert.rejects(ops.linkDesk(ctx, GUGA, { issue: 1, desk: 'drawer-5' }), code('no-desk'))
  })

  test('converting a drawer into a desk moves its issues (open, closed) and leaves the others', async () => {
    const ctx = await bench()
    await ops.createIssue(ctx, CAIO, { title: 'Da gaveta 2' })
    await ops.createIssue(ctx, CAIO, { title: 'Outra da gaveta 2' })
    await ops.createIssue(ctx, GUGA, { title: 'Da gaveta 1', desk: 'drawer' })
    await ops.createIssue(ctx, GUGA, { title: 'Da obra', desk: 'd_obra' })
    const r = await ops.rehomeDesk(ctx, GUGA, 'drawer-2', 'd_casa')
    assert.equal(r.moved, 2)
    const desks = (await ctx.store.list({ closed: true })).issues.map((s) => s.desk).sort()
    assert.deepEqual(desks, ['d_casa', 'd_casa', 'd_obra', 'drawer'])
    assert.deepEqual(await ops.rehomeDesk(ctx, GUGA, 'drawer-2', 'd_casa'), { moved: 0 })
    await assert.rejects(ops.rehomeDesk(ctx, GUGA, 'd_obra', 'd_casa'), code('no-desk'))
  })
})
