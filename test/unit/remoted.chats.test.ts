// M2 "catálogo remoto": the pocket app's chats on the remote protocol. Proved here:
// - the projectors (src/remote/projection.ts): the catalog drops `pc-only` and anything off its allow list; the list's
//   directs are the live slots of a `direct` engine, with name, engine, desk and busy/idle/asks, never a path; its rooms
//   are the marks' channels and broadcasts, only when the device may read the channels;
// - ReadFeeds.takeChats: paced, and a slot event that changes no direct says nothing;
// - a real House (remoted.house-bench.ts): chats.catalog and chats.list served from the init's catalog and the kept slots,
//   refused 0x03 without the `chats` scope, rooms only with `channels`, and `chats.changed` only to a session that read.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { OP_CODES, RES_STATUS, toHex } from '../../src/remote/index.ts'
import { chatsCatalog, chatsList, type ChatSlotSource } from '../../src/remote/projection.ts'
import { EVT } from '../../src/remote/scopes.ts'
import { AttentionView } from '../../src/remoted/attention.ts'
import { CHATS_NOTICE_GAP_MS, ReadFeeds } from '../../src/remoted/feeds.ts'
import type { ExtReadOp } from '../../src/remoted/gate.ts'
import type { PipeReads } from '../../src/remoted/reads.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { remoteCatalog } from '../../app/shared/remote-catalog.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'

const HOME = 'C:\\Users\\guga'
const CATALOG = [
  { extension: 'claude', kind: 'feature', id: 'claude', use: 'direct', title: 'Claude' },
  { extension: 'codex', kind: 'feature', id: 'codex', use: 'direct', title: 'Codex' },
  { extension: 'channels', kind: 'feature', id: 'channel', use: 'chat', title: 'Canais', icon: 'chats-circle' },
  { extension: 'note', kind: 'paneType', id: 'note', use: 'item' },
  { extension: 'core', kind: 'paneType', id: 'terminal', use: 'pc-only' },
] as const

const slot = (o: Partial<SlotState> & { slotId: string }): SlotState => ({ kind: 'claude', cwd: 'C:/x', status: 'running', ...o } as SlotState)

describe('the chats projectors', () => {
  test('chatsCatalog: the entries that reach a remote screen, field by field; pc-only and odd entries dropped', () => {
    const c = chatsCatalog({ entries: [...CATALOG, { extension: '../x', kind: 'feature', id: 'x', use: 'direct' }, { extension: 'y', kind: 'tab', id: 'y', use: 'chat' }, { extension: 'z', kind: 'feature', id: 'z', use: 'root', title: 'Z' }] })
    assert.deepEqual(c.entries, [
      { extension: 'claude', kind: 'feature', id: 'claude', use: 'direct', title: 'Claude' },
      { extension: 'codex', kind: 'feature', id: 'codex', use: 'direct', title: 'Codex' },
      { extension: 'channels', kind: 'feature', id: 'channel', use: 'chat', title: 'Canais', icon: 'chats-circle' },
      { extension: 'note', kind: 'paneType', id: 'note', use: 'item' },
    ])
  })

  test("the product's catalog: every agent engine is a direct, channel and broadcast are chats", () => {
    const c = chatsCatalog({ entries: remoteCatalog(manifests) })
    const directs = c.entries.filter((e) => e.use === 'direct').map((e) => e.id)
    for (const e of ['claude', 'codex', 'soul', 'hands', 'opencode', 'omp', 'openclaude', 'qwen', 'grok', 'crush', 'aider', 'codewhale', 'hermes']) assert.ok(directs.includes(e), e)
    assert.deepEqual(c.entries.filter((e) => e.kind === 'feature' && e.extension === 'channels').map((e) => [e.id, e.use]), [['broadcast', 'chat'], ['channel', 'chat']])
    assert.equal(c.entries.some((e) => (e.use as string) === 'pc-only'), false)
  })

  test('chatsList: the live slots of a direct engine, with their state and desk, never a path; shells and ended ones out', () => {
    const slots: ChatSlotSource[] = [
      slot({ slotId: 'b1', name: 'revisor', turn: 'busy', desk: { id: 'desk-1', name: 'Obra' } }),
      slot({ slotId: 'a1', name: 'arquiteta', attention: 'waiting', turn: 'busy' }),
      slot({ slotId: 'c1', title: `rodando em ${HOME}\\proj`, kind: 'codex' }),
      slot({ slotId: 'd1', kind: 'shell', name: 'bash' }),
      slot({ slotId: 'e1', name: 'parada', status: 'exited' }),
      slot({ slotId: 'f1', name: 'fila', status: 'queued' }),
      slot({ slotId: 'g1', kind: 'soul', name: 'sem catálogo' }),
    ]
    const l = chatsList({ slots, direct: new Set(['claude', 'codex']), home: HOME })
    assert.deepEqual(l, {
      directs: [
        { id: 'a1', name: 'arquiteta', engine: 'claude', state: 'asks' },
        { id: 'f1', name: 'fila', engine: 'claude', state: 'idle' },
        { id: 'b1', name: 'revisor', engine: 'claude', state: 'busy', desk: { id: 'desk-1', name: 'Obra' } },
        { id: 'c1', name: 'rodando em ~\\proj', engine: 'codex', state: 'idle' },
      ],
      directsMore: 0, rooms: [], roomsMore: 0, channels: false, direct: true,
    })
  })

  test('chatsList: the rooms are the marks, channels and broadcasts with their counts, only when the marks are given', () => {
    const marks = { channels: [
      { channel: 'c_1', name: 'obra', unread: 2, toMe: 1, seen: 3, asks: 0, owed: 0, members: ['a1'] },
      { channel: 'c_2', name: 'todos', unread: 0, toMe: 0, seen: 0, asks: 0, owed: 0, kind: 'broadcast' },
      { channel: '../c', name: 'torta', unread: 0, toMe: 0, seen: 0, asks: 0, owed: 0 },
    ] }
    const l = chatsList({ slots: [], direct: new Set(), marks })
    assert.deepEqual([l.rooms, l.channels], [[
      { id: 'c_1', name: 'obra', kind: 'channel', unread: 2, toMe: 1 },
      { id: 'c_2', name: 'todos', kind: 'broadcast', unread: 0, toMe: 0 },
    ], true])
  })
})

describe('ReadFeeds: the chats notice', () => {
  test('paced; a slot event that changes no direct makes no notice; a channel event always does', () => {
    const f = new ReadFeeds()
    let key = 'k1'
    let asked = 0
    const k = (): string => { asked++; return key }
    assert.equal(f.takeChats(0, k), undefined, 'nothing changed')
    f.sawDirects('k1')
    f.slotsChanged()
    assert.equal(f.takeChats(0, k), undefined, 'the same directs')
    assert.equal(asked, 1)
    key = 'k2'
    f.slotsChanged()
    assert.deepEqual(f.takeChats(1, k), { directs: true, rooms: false })
    f.extEvent('channels', 'line', { channelId: 'c_1' })
    assert.equal(f.takeChats(2, k), undefined, 'inside the gap')
    assert.deepEqual(f.takeChats(1 + CHATS_NOTICE_GAP_MS, k), { directs: false, rooms: true })
  })
})

describe('the chats through a real House', () => {
  let bench: HouseBench
  let s: DeviceSession
  const attention = new AttentionView()
  const calls: ExtReadOp[] = []
  const MARKS = { channels: [{ channel: 'c_1', name: 'obra', unread: 2, toMe: 1, seen: 3, asks: 0, owed: 0, members: ['a1'] }], moderator: { name: 'Guga' } }
  const reads: PipeReads = { read: async (op) => { calls.push(op); return MARKS } }
  const deviceId = (): string => toHex(bench.device.result!.deviceId)
  const allScopes: string[] = []
  const scopes = (list: readonly string[]): void => {
    const d = bench.registry.get(deviceId())!
    d.scopes = [...list]
    bench.house.upsertDevice(structuredClone(d))
  }

  before(async () => {
    attention.reset([slot({ slotId: 'a1', name: 'arquiteta' }), slot({ slotId: 'd1', kind: 'shell' })])
    bench = await startHouseBench({ reads, attention, catalog: [...CATALOG], noticeGapsMs: { channels: 0, regency: 0, chats: 0 } })
    allScopes.push(...bench.registry.get(deviceId())!.scopes)
    s = await bench.connect()
  })
  after(async () => { await bench?.stop() })

  test('a new pairing holds chats; the catalog and the list answer from the init and the kept slots', async () => {
    assert.ok(allScopes.includes('chats'))
    const c = await s.request(OP_CODES['chats.catalog'])
    assert.equal(c.status, RES_STATUS.ok)
    assert.deepEqual((c.body.entries as { id: string }[]).map((e) => e.id), ['claude', 'codex', 'channel', 'note'])
    calls.length = 0
    const l = await s.request(OP_CODES['chats.list'])
    assert.deepEqual(l, { status: RES_STATUS.ok, body: {
      directs: [{ id: 'a1', name: 'arquiteta', engine: 'claude', state: 'idle' }], directsMore: 0,
      rooms: [{ id: 'c_1', name: 'obra', kind: 'channel', unread: 2, toMe: 1 }], roomsMore: 0, channels: true, direct: true,
    } })
    assert.deepEqual(calls, ['channels.marks'], 'the rooms are the shared marks read')
  })

  test('a strict body: any key is 0x01', async () => {
    assert.equal((await s.request(OP_CODES['chats.list'], { ext: 'channels' })).status, RES_STATUS.badRequest)
  })

  test('without chats both lines are 0x03; without channels the list goes without rooms and reads no marks', async () => {
    scopes(allScopes.filter((x) => x !== 'chats'))
    assert.equal((await s.request(OP_CODES['chats.catalog'])).status, RES_STATUS.noScope)
    assert.equal((await s.request(OP_CODES['chats.list'])).status, RES_STATUS.noScope)
    // Without the Direto's scope the directs are still listed by name, marked so the app says "sem permissão".
    scopes(allScopes.filter((x) => x !== 'direct' && x !== 'direct:write'))
    const nod = await s.request(OP_CODES['chats.list'])
    assert.deepEqual([nod.status, (nod.body.directs as { id: string }[]).map((d) => d.id), nod.body.direct], [RES_STATUS.ok, ['a1'], false])
    scopes(allScopes.filter((x) => x !== 'channels'))
    calls.length = 0
    const l = await s.request(OP_CODES['chats.list'])
    assert.equal(l.status, RES_STATUS.ok)
    assert.deepEqual([l.body.rooms, l.body.channels], [[], false])
    assert.deepEqual(calls, [])
    scopes(allScopes)
  })

  test('chats.changed: a direct that comes reaches the session that read; a busy shell says nothing', async () => {
    await s.request(OP_CODES['chats.list'])
    const from = s.events.length
    attention.state(slot({ slotId: 'd1', kind: 'shell', turn: 'busy' }))
    bench.house.slotsChanged()
    await new Promise((r) => setTimeout(r, 400))
    assert.deepEqual(s.events.slice(from).filter((e) => e.evt === EVT.chatsChanged.code), [], 'a shell is no direct')
    attention.state(slot({ slotId: 'b1', name: 'revisor', kind: 'codex' }))
    bench.house.slotsChanged()
    const ev = await until(() => s.events.slice(from).find((e) => e.evt === EVT.chatsChanged.code), 5_000, 'the chats notice')
    assert.deepEqual(ev.body, { directs: true, rooms: false }, 'thin: which half, no content')
    const l = await s.request(OP_CODES['chats.list'])
    assert.deepEqual((l.body.directs as { id: string }[]).map((d) => d.id), ['a1', 'b1'])
  })
})
