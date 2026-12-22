// The ⋯ of a channel's tab about issues: which of the three rows are there, what "Trazer uma issue para cá…" lists and does, and what
// "Tirar a issue deste canal" lets go. Data only: the host is a table of fakes.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { channelMenuRows, MOST_BROUGHT, type ChannelMenuHost } from '../../extensions/issues/renderer/channel-menu.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

function sum(n: number, o: Partial<Summary> = {}): Summary {
  return {
    id: `i${n}`, number: n, title: `Issue ${n}`, stage: 'doing', to: 'user', toName: 'Você', openedBy: 'user', openedByName: 'Você', tags: [],
    created: '2026-12-12T09:00:00.000Z', updated: `2026-12-12T10:${String(n % 60).padStart(2, '0')}:00.000Z`, withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0,
    counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, ...o,
  }
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

function rig(o: { pages?: { issues: Summary[]; next?: string }[]; focus?: Summary | (() => Summary | undefined); pick?: (items: { label: string; detail?: string; value: Summary }[]) => Summary | undefined; set?: () => Promise<unknown>; holds?: () => boolean } = {}) {
  const log = { lists: [] as unknown[], sets: [] as [string, string][], said: [] as string[], picks: [] as { title: string; empty?: string; items: { label: string; detail?: string; value: Summary }[] }[], focusReads: 0 }
  const pages = o.pages ?? [{ issues: [] }]
  const host: ChannelMenuHost = {
    channels: () => [{ id: 'c_1', name: 'obra' }, { id: 'c_2', name: 'velho', closed: true }, { id: 'c_3', name: 'outro' }],
    agents: () => [], agentOf: () => undefined, make: () => undefined,
    list: (args: Parameters<ChannelMenuHost['list']>[0]) => { log.lists.push(args); const p = pages[log.lists.length - 1] ?? { issues: [] }; return Promise.resolve(p) },
    holds: () => o.holds?.() ?? true,
    focus: () => { log.focusReads++; return typeof o.focus === 'function' ? o.focus() : o.focus },
    pick: (spec: Parameters<ChannelMenuHost['pick']>[0]) => { const items = spec.items as { label: string; detail?: string; value: Summary }[]; log.picks.push({ title: spec.title, emptyText: spec.emptyText, items } as never); return Promise.resolve(o.pick?.(items)) },
    setChannel: (i: string, c: string) => { log.sets.push([i, c]); return o.set ? o.set() : Promise.resolve({}) },
    say: (t: string) => { log.said.push(t) },
  } as never
  const rows = (pane: string) => channelMenuRows({ id: pane }, host).filter((r): r is Exclude<typeof r, string | { heading: string }> => typeof r !== 'string' && !('heading' in r))
  return { log, rows }
}
const ids = (r: ReturnType<typeof rig>, pane: string): string[] => r.rows(pane).map((x) => x.id ?? '')

describe('which rows the channel has', () => {
  test('open channel with an issue in focus: the three, "Nova issue" first', () => {
    const r = rig({ focus: sum(12, { title: 'A issue em foco' }) })
    assert.deepEqual(ids(r, 'channel:c_1'), ['issues.new-in-channel', 'issues.bring-to-channel', 'issues.take-from-channel'])
    const take = r.rows('channel:c_1')[2]!
    assert.equal(take.icon, 'link-break')
    assert.equal(take.hint, 'A issue em foco')
    assert.equal(r.rows('channel:c_1')[1]!.icon, 'link')
  })
  test('the hint is cut when long', () => {
    const r = rig({ focus: sum(1, { title: 'x'.repeat(100) }) })
    assert.ok(r.rows('channel:c_1')[2]!.hint!.length <= 40)
    assert.ok(r.rows('channel:c_1')[2]!.hint!.endsWith('…'))
  })
  test('strip without issue: no "Tirar"; closed or unknown channel: none', () => {
    const r = rig({})
    assert.deepEqual(ids(r, 'channel:c_1'), ['issues.new-in-channel', 'issues.bring-to-channel'])
    assert.deepEqual(ids(r, 'channel:c_2'), [])
    assert.deepEqual(ids(r, 'channel:c_9'), [])
  })
  test('building the rows reads no list', () => {
    const r = rig({ focus: sum(1) }); r.rows('channel:c_1')
    assert.deepEqual(r.log.lists, [])
  })
})

describe('"Trazer uma issue para cá…"', () => {
  const bring = (r: ReturnType<typeof rig>) => { r.rows('channel:c_1')[1]!.run(); return tick() }
  test('lists the open ones from other channels, newest first, with the channel in the detail', async () => {
    const r = rig({ pages: [{ issues: [
      sum(1, { channel: 'c_3' }), sum(2, { channel: 'c_1' }), sum(3), sum(4, { stage: 'closed', closedAt: '2026-12-12T11:00:00.000Z' }), sum(5, { channel: 'c_3' }),
    ] }] })
    await bring(r)
    assert.equal(r.log.picks.length, 1)
    assert.equal(r.log.picks[0]!.title, 'Trazer uma issue para #obra')
    assert.equal((r.log.picks[0] as { emptyText?: string }).emptyText, 'Nenhuma outra issue aberta.')
    assert.deepEqual(r.log.picks[0]!.items.map((i) => [i.label, i.detail]), [['#5 Issue 5', '#outro'], ['#3 Issue 3', 'sem canal'], ['#1 Issue 1', '#outro']])
  })
  test('reads the following pages, up to 500 issues', async () => {
    const page = (from: number, next?: string) => ({ issues: Array.from({ length: 200 }, (_, i) => sum(from + i)), ...(next ? { next } : {}) })
    const r = rig({ pages: [page(1, 'p2'), page(201, 'p3'), page(401, 'p4')] })
    await bring(r)
    assert.deepEqual(r.log.lists, [{ limit: 200 }, { limit: 200, cursor: 'p2' }, { limit: 200, cursor: 'p3' }])
    assert.equal(r.log.picks[0]!.items.length, MOST_BROUGHT)
  })
  test('two pages end where the daemon says', async () => {
    const r = rig({ pages: [{ issues: [sum(1)], next: 'p2' }, { issues: [sum(2)] }] })
    await bring(r)
    assert.equal(r.log.lists.length, 2)
    assert.equal(r.log.picks[0]!.items.length, 2)
  })
  test('choosing ties the issue to this channel; giving up changes nothing', async () => {
    const issue = sum(7, { channel: 'c_3' })
    const r = rig({ pages: [{ issues: [issue] }], pick: (items) => items[0]!.value })
    await bring(r)
    assert.deepEqual(r.log.sets, [['i7', 'c_1']])
    const q = rig({ pages: [{ issues: [issue] }], pick: () => undefined })
    await bring(q)
    assert.deepEqual(q.log.sets, [])
    assert.deepEqual(q.log.said, [])
  })
  test('empty list: the picker opens with its empty text; a refusal is said in the daemon\'s words', async () => {
    const e = rig(); await bring(e)
    assert.deepEqual(e.log.picks[0]!.items, [])
    const r = rig({ pages: [{ issues: [sum(1)] }], pick: (i) => i[0]!.value, set: () => Promise.reject(new Error('o canal está fechado')) })
    await bring(r)
    assert.deepEqual(r.log.said, ['o canal está fechado'])
  })
})

describe('"Tirar a issue deste canal"', () => {
  test('lets the issue go and says it goes on, with its number', async () => {
    const r = rig({ focus: sum(12) })
    r.rows('channel:c_1')[2]!.run(); await tick()
    assert.deepEqual(r.log.sets, [['i12', '']])
    assert.deepEqual(r.log.said, ['A #12 continua, sem canal.'])
  })
  test('a refusal is said and nothing else', async () => {
    const r = rig({ focus: sum(12), set: () => Promise.reject(new Error('não pode')) })
    r.rows('channel:c_1')[2]!.run(); await tick()
    assert.deepEqual(r.log.said, ['não pode'])
  })
  test('the strip moved on after the menu opened: the issue the row named is let go', async () => {
    let now: Summary | undefined = sum(12)
    const r = rig({ focus: () => now })
    const row = r.rows('channel:c_1')[2]!
    now = sum(30)
    row.run(); await tick()
    assert.deepEqual(r.log.sets, [['i12', '']])
  })
  test('the issue went to another channel meanwhile: no request, the notice', async () => {
    const r = rig({ focus: sum(12), holds: () => false })
    r.rows('channel:c_1')[2]!.run(); await tick()
    assert.deepEqual(r.log.sets, [])
    assert.deepEqual(r.log.said, ['A #12 já não está neste canal.'])
  })
})
