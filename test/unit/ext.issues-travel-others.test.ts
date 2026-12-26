// What lives on the issues while no record of them is open (carried, or cut in the middle): the boards, their screen, the channels and
// the devices from afar go on, erase nothing, and have the issues back by themselves when the record opens. The real daemon.ts of each.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { TetherDaemon, VerbContribution } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { itemsChangedOf } from '../../src/remote/items.ts'
import { ITEMS_ERROR_CODES } from '../../src/remote/projection.ts'
import { refusalOf } from '../../remote/web/src/items-rules.ts'
import { wire } from '../../extensions/boards/daemon.ts'
import { BoardsClient } from '../../extensions/boards/renderer/client.ts'
import { BoardFeed } from '../../extensions/boards/renderer/feed.ts'
import { channelsReady } from '../../extensions/channels/daemon.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { issuesReady } from '../../extensions/issues/daemon.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { SLOTS, tether } from './issues-daemon-rig.ts'
import { machine } from './synced-machine.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await rm(h, { recursive: true, force: true, maxRetries: 5 }) })
const folder = async (): Promise<string> => { const h = await mkdtemp(join(tmpdir(), 'tether-travel-others-')); homes.push(h); return h }
const ANA = { id: 'a1', name: 'ana' }
const until = async (what: () => boolean, ms = 20_000): Promise<void> => { for (const end = Date.now() + ms; !what();) { if (Date.now() > end) throw new Error('it did not happen'); await new Promise((r) => setTimeout(r, 20)) } }

/** Three issues in today's record, one of them closed. */
async function record(home: string): Promise<string[]> {
  const store = openIssuesStore({ io: fsIo, home })
  await store.ready
  const ids: string[] = []
  for (const title of ['Um', 'Dois', 'Fechada']) ids.push((await store.create({ title, person: { id: 'user', name: 'Guga' } }, ANA)).issue.id)
  await store.actOnIssue(ids[2]!, ANA, ({ issue }, stamp) => ({ issue: { ...issue, state: 'closed', closedAt: stamp.at, updated: stamp.at }, entries: [{ at: stamp.at, by: stamp.by, byName: stamp.byName, act: 'close' }] as never }))
  await store.dispose()
  return ids
}

/** The boards of tetherd over a door, with the bus their events go by. */
function boards(home: string, door: ReturnType<typeof issuesReady>) {
  const handlers = new Map<string, (args: unknown, ctx: object) => Promise<any>>()
  const verbs = new Map<string, VerbContribution>()
  const listeners: ((name: string, payload: any) => void)[] = []
  const events: { name: string; payload: any }[] = []
  const sent: { slot: string; body: string }[] = []
  const none = { dispose: () => {} }
  let start!: () => void
  const subs = wire({
    io: fsIo, home, log: () => {}, slots: { get: (id: string) => SLOTS.find((s) => s.slotId === id), list: () => SLOTS },
    events: { emit: (name: string, payload: unknown) => { events.push({ name, payload }); for (const l of listeners) l(name, payload) } },
    requests: { handle: (name: string, fn: never) => { handlers.set(name, fn); return none }, onConnClosed: () => none },
    verbs: { register: (v: VerbContribution) => { verbs.set(v.name, v); return none }, instructions: () => none },
    delivery: { deliver: async (slot: string, msg: { body: string }) => { sent.push({ slot, body: msg.body }); return { id: `r${sent.length}`, slotId: slot, state: 'inside', at: '' } }, pending: () => [], cancel: () => false },
    onStarted: (l: () => void) => { start = l; return none },
  } as unknown as TetherDaemon, () => door)
  start()
  return {
    events, sent, verbs, listeners, ask: (name: string, args: unknown = {}): Promise<any> => handlers.get(name)!(args, { client: 'app', conn: 1 }),
    dispose: () => { for (const s of subs) s.dispose() },
  }
}

test('a board opened with no record: refused in words, nothing of it lost, and its screen reads again by itself when the record opens', async () => {
  const m = machine('machine-a')
  homes.push(m.home)
  const [one, two, closed] = await record(m.home)
  let failing = true
  const cut = ({ path }: { path: string }): void => { if (failing) m.beforeWrite(cut); if (failing && path.endsWith('registro.json')) throw new Error('caiu') }
  const t = tether(m, { on: true })
  m.beforeWrite(cut)
  const b = boards(m.home, t.door)
  assert.equal((await t.still()).record, 'none')

  const { board } = await b.ask('create', { name: 'Tudo', filter: { mom: ['planning', 'impeded', 'doing', 'presenting', 'closed'] } })
  const hand = { id: 'h_aaaaaaa', agent: 'a1', name: 'ana', ids: [one, two, closed], had: [one, two, closed], at: '2026-12-01T10:00:00.000Z', moved: [] }
  await b.ask('set', { id: board.id, order: [closed, one, two] })
  await b.ask('hands', { id: board.id, hands: [hand] })

  const client = new BoardsClient({ request: (name, args) => b.ask(name, args) as never, onEvent: (name, l) => { b.listeners.push((n, p) => { if (n === name) l(p) }); return { dispose: () => {} } } })
  client.start()
  const feed = new BoardFeed({ id: board.id, client, record: () => client.board(board.id), change: () => {} })
  client.onBoard(board.id, (r, again) => { if (again) feed.reload(); else feed.recordChanged(r) })
  client.onIssue(board.id, (e) => { feed.heard(e) })
  feed.setVisible(true)
  await until(() => feed.state.status === 'failed')
  assert.match(feed.state.error!, /^Não consegui ler as issues do quadro: as issues estão sendo levadas.*nada se perdeu/)
  // It is not said that a delivered issue is gone, nor by the agents' verb.
  await assert.rejects(b.ask('handstate', { ids: [one, closed] }), { code: 'moving' })
  await assert.rejects(b.ask('act', { issue: one, do: 'close' }), { code: 'moving' })
  const said = await b.verbs.get('read')!.run({ slotId: 'a1', state: SLOTS[0]!, via: 'mcp', proven: true } as never, { board: board.id }) as { text: string; isError?: boolean }
  assert.equal(said.isError, true)
  assert.match(said.text, /as issues estão sendo levadas/)

  // The order moves with nothing to read it from: the agent that holds the list is told when the record opens.
  await b.ask('set', { id: board.id, order: [closed, two, one] })
  await new Promise((r) => setTimeout(r, 2300))
  assert.equal(b.sent.length, 0)

  // The next try, by itself.
  failing = false
  await until(() => feed.state.status === 'ready')
  assert.equal((await t.state()).record, 'new')
  assert.deepEqual(feed.data.stages.flatMap((s) => feed.data.stage(s)!.issues.map((i) => i.title)).sort(), ['Dois', 'Fechada', 'Um'])
  const kept = (await b.ask('read', { id: board.id })).board
  assert.deepEqual([kept.order, kept.hands], [[closed, two, one], [hand]])
  await until(() => b.sent.length > 0)
  await new Promise((r) => setTimeout(r, 2300))
  assert.deepEqual(b.sent.map((x) => x.slot), ['a1'], 'once')
  assert.match(b.sent[0]!.body, /Dois[\s\S]*Um/)
  assert.deepEqual((await b.ask('handstate', { ids: [one, closed] })).issues.map((i: any) => i.title), ['Um', 'Fechada'])
  // What the board shows was built again too: a closed issue that changes is not new to it.
  b.events.length = 0
  await t.ask('reopen', { issue: closed })
  await until(() => b.events.some((e) => e.name === 'board-issue' && e.payload.id === closed))
  assert.equal(b.events.find((e) => e.payload.id === closed)!.payload.from, 'closed')
  // Who is far hears one change of an issue, which makes the lists and the open board old there.
  assert.equal(t.events.filter((e) => e.name === 'issue').map((e) => itemsChangedOf('issues', e.name, e.payload)?.kind)[0], 'issue')
  feed.dispose()
  b.dispose()
  await t.stop()
})

test('from afar only the code of a refusal goes, and it has words there', () => {
  for (const code of ['moving', 'secret-text']) assert.ok((ITEMS_ERROR_CODES as readonly string[]).includes(code), code)
  assert.match(refusalOf(9, { error: 'moving' }), /sendo levadas/)
  assert.match(refusalOf(9, { error: 'secret-text' }), /tire o segredo do texto e repita/)
})

test('the channels go on with no record: a speech that cites an issue\'s question goes as it was written', async () => {
  const home = await folder()
  await fsIo.writeTextAtomic(join(home, 'issues-local', 'migracao', 'marca.json'), '{')
  const logs: string[] = []
  const host = new DaemonExtensionHost({
    home, log: (m: string) => { logs.push(m) }, extensions: daemonIndex.filter((e) => ['issues', 'channels', 'boards'].includes(e.manifest.id)), enabled: ['issues', 'boards'],
    settings: { get: () => ({ extensions: { issues: { travel: true } } }) },
  })
  host.activate()
  host.emitStarted()
  assert.deepEqual(host.failed, [])
  const door = await issuesReady()!
  await assert.rejects(door.list(), { code: 'moving' })
  const channels = await channelsReady()!
  const made = await channels.create('user', { name: 'sala' })
  assert.ok(made.ok)
  const said = await channels.say('user', made.channel.id, { body: 'veja tether://issue/i_ab12cd3#q1' })
  assert.ok(said.ok)
  assert.equal(said.line.body, 'veja tether://issue/i_ab12cd3#q1')
  host.dispose()
  await new Promise((r) => setTimeout(r, 200))
})
