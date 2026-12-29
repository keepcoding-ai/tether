// The person's requests (extensions/channels/daemon/requests.ts, slice H4) over the pipe, in a real tetherd on a test home
// and test pipe: a `DaemonClient` that said hello as `app` asks, one that said hello as `cli` is refused the gestures. The
// agents are the fake `claude` slots of the fan-out test (test/fixtures/channels/agent.cjs). No real agent; the user's home,
// pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { userInfo } from 'node:os'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorApi } from '../../src/daemon/door/types.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore, PAGE } from '../../extensions/channels/daemon/store.ts'
import { appSideOf, beingInApp } from './being-call.ts'
import { removeHome, sleep, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SEEN_DELAY = 137

const readLines = <T>(file: string): T[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : [])
interface Note { method?: string; params?: { content: string; meta: Record<string, string> } }
const rejectsWith = (code: string) => (e: unknown): boolean => e instanceof DaemonError && e.code === code

describe('channels moderator requests (H4)', () => {
  let home: string
  let daemon: Daemon
  let app: DaemonClient
  let cli: DaemonClient
  let door: DoorHost
  let doorApi: DoorApi
  let ch: Channels
  const own = new DisposableStore()
  const logs: string[] = []
  const events: Array<{ ext: string; name: string; payload: any }> = []
  const cliEvents: Array<{ ext: string; name: string; payload: any }> = []

  const chanLog = (slotId: string): string => join(home, `chan-${slotId}.log`)
  const notes = (slotId: string): Note[] => readLines<Note>(chanLog(slotId)).filter((l) => l.method === 'notifications/claude/channel')

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = chanLog(input.slot.slotId)
      env.OPEN_STREAM = '1'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  const ask = <T = any>(client: DaemonClient, name: string, args?: unknown): Promise<T> =>
    client.request({ t: 'ext-request', ext: 'channels', name, ...(args !== undefined ? { args } : {}) }).then((r) => r.result as T)

  before(async () => {
    home = tempHome()
    door = new DoorHost({ personName: () => 'usuário', log: (m) => logs.push(m), beings: true })
    daemon = await startDaemon({
      home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
      log: (m) => logs.push(m),
    })
    app = await DaemonClient.open(daemon.pipe, 'app')
    cli = await DaemonClient.open(daemon.pipe, 'cli')
    app.on('ext-event', (e) => events.push(e as any))
    cli.on('ext-event', (e) => cliEvents.push(e as any))
    doorApi = door.apiFor('channels', own)
    own.add(doorApi.delivery.enable())
    const api: ChannelsApi = { slots: doorApi.slots, attention: doorApi.attention, delivery: doorApi.delivery, events: doorApi.events, settings: { get: () => undefined }, log: (m) => logs.push(m) }
    ch = createChannels(api, await openStore(fsIo, home))
    for (const d of registerChannelRequests(doorApi, Promise.resolve(ch), SEEN_DELAY)) own.add(d)
  })
  after(async () => {
    ch?.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    app?.close()
    cli?.close()
    await daemon?.close()
    await door.mcp.close()
    await removeHome(home)
  })

  const running = async (name: string): Promise<string> => {
    const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
    await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
    await waitUntil(() => doorApi.delivery.pathOf(id) === 'inside', 30_000, `${name} opened its stream`)
    return id
  }

  let a: string
  let b: string
  let id: string

  test('create is the person\'s (owner user), join needs agent, say reaches the members as moderator, with the marked names', async () => {
    a = await running('dentro-a')
    b = await running('dentro-b')
    const made = await ask(app, 'create', { name: 'obra', title: 'Obra' })
    id = made.channel.id
    assert.deepEqual(made.channel.owner, { kind: 'user' })
    await assert.rejects(ask(app, 'create', { name: 'obra' }), rejectsWith('name-taken'))
    await assert.rejects(ask(app, 'join', { channel: id }), rejectsWith('bad-request'))
    assert.equal((await ask(app, 'join', { channel: id, agent: a })).already, false)
    assert.equal((await ask(app, 'join', { channel: id, agent: a })).already, true)
    await ask(app, 'join', { channel: id, agent: b })
    await assert.rejects(ask(app, 'join', { channel: id, agent: 'nobody' }), rejectsWith('unknown-agent'))
    await assert.rejects(ask(app, 'join', { channel: 'ghost', agent: a }), rejectsWith('unknown-channel'))

    const said = await ask(app, 'say', { channel: id, text: 'bom dia', to: ['dentro-b'] })
    assert.equal(said.line.from.role, 'moderator')
    assert.deepEqual(Object.keys(said.receipts).sort(), [a, b].sort())
    for (const m of [a, b]) {
      await waitUntil(() => notes(m).some((n) => n.params!.content === 'bom dia'), 10_000, `the line at ${m}`)
      const n = notes(m).find((x) => x.params!.content === 'bom dia')!
      assert.equal(n.params!.meta.role, 'moderator')
      assert.equal(n.params!.meta.from_id, userInfo().username)
      assert.equal(n.params!.meta.to, 'dentro-b')
    }
    await assert.rejects(ask(app, 'say', { channel: id, text: '' }), rejectsWith('bad-request'))
    // What was said is the person's: the app hears the line, a cli connection on the same pipe hears no channel event at all.
    await waitUntil(() => events.some((e) => e.ext === 'channels' && e.name === 'line' && e.payload?.line?.body === 'bom dia'), 10_000, 'the line at the app')
    await cli.request({ t: 'list' }) // a round trip on the cli pipe: anything broadcast before it has reached the cli
    assert.deepEqual(cliEvents.filter((e) => e.ext === 'channels').map((e) => e.name), [], 'a cli client gets no channel event (no line, no channel, no read)')
  })

  test('list, members and history (paged by before and limit, capped at PAGE)', async () => {
    const listed = await ask(app, 'list')
    assert.deepEqual(listed.channels.map((c: any) => c.name), ['obra'])
    assert.equal(listed.channels[0].members, 2)
    const whole = await ask(app, 'members', { channel: id })
    assert.deepEqual(whole.members.map((m: any) => m.id).sort(), [a, b, 'user'].sort())
    assert.deepEqual(whole.members.map((m: any) => m.type).sort(), ['agent', 'agent', 'human'])
    const her = whole.members.find((m: any) => m.id === 'user')
    assert.deepEqual([her.userId, her.alive, her.path], [userInfo().username, true, 'screen'])
    const members = await ask(app, 'members', { channel: id, agents: true })
    assert.deepEqual(members.members.map((m: any) => m.id).sort(), [a, b].sort())
    assert.ok(members.members.every((m: any) => m.alive && m.path === 'inside' && m.muted === false))
    assert.equal(members.items, undefined, 'without page arguments the answer is the whole list, as before')
    // With page arguments: the rows of the page (with their state), where the next starts and how many pass.
    const p1 = await ask(app, 'members', { channel: id, agents: true, limit: 1 })
    assert.equal(p1.total, 2)
    assert.equal(p1.items.length, 1)
    assert.ok(p1.next)
    assert.equal(p1.members, undefined)
    const p2 = await ask(app, 'members', { channel: id, agents: true, limit: 1, cursor: p1.next })
    assert.equal(p2.next, undefined)
    assert.deepEqual([p1.items[0].id, p2.items[0].id].sort(), [a, b].sort())
    assert.ok([...p1.items, ...p2.items].every((m: any) => m.alive && m.state === 'idle'))

    for (let i = 0; i < 5; i++) await ask(app, 'say', { channel: id, text: `linha ${i}` })
    const all = await ask(app, 'history', { channel: id })
    const last = all.lines.at(-1).seq
    assert.equal(all.last, last)
    assert.equal(all.more, false)
    assert.deepEqual(all.members.map((m: any) => m.id).sort(), [a, b, 'user'].sort(), 'the page says who is in the channel now')
    assert.ok(all.members.every((m: any) => typeof m.name === 'string' && m.name !== '' && Object.keys(m).every((k) => ['id', 'type', 'userId', 'name', 'muted'].includes(k))))
    assert.equal(typeof all.moderator.name, 'string')
    assert.ok(all.moderator.name !== '', 'and the person\'s name')
    const marks = await ask(app, 'marks')
    assert.deepEqual(marks.channels.find((c: any) => c.channel === id).members.sort(), [a, b].sort())
    assert.equal(marks.moderator.name, all.moderator.name)
    const page = await ask(app, 'history', { channel: id, before: last, limit: 3 })
    assert.deepEqual(page.lines.map((l: any) => l.seq), [last - 3, last - 2, last - 1])
    assert.equal(page.more, true)
    const capped = await ask(app, 'history', { channel: id, limit: PAGE * 10 })
    assert.ok(capped.lines.length <= PAGE)
    await assert.rejects(ask(app, 'history', { channel: id, limit: 'x' }), rejectsWith('bad-request'))
    await assert.rejects(ask(app, 'members', { channel: 'ghost' }), rejectsWith('unknown-channel'))
  })

  test('mute, unmute, remove, close and reopen answer with the codes of the verbs; the channel and line events reach the client', async () => {
    assert.equal((await ask(app, 'mute', { channel: id, agent: b })).already, false)
    assert.equal((await ask(app, 'mute', { channel: id, agent: b })).already, true)
    assert.equal((await ask(app, 'unmute', { channel: id, agent: b })).already, false)
    await assert.rejects(ask(app, 'mute', { channel: id }), rejectsWith('bad-request'))
    await ask(app, 'remove', { channel: id, agent: b })
    await assert.rejects(ask(app, 'remove', { channel: id, agent: b }), rejectsWith('not-member'))
    await ask(app, 'close', { channel: id })
    await assert.rejects(ask(app, 'close', { channel: id }), rejectsWith('closed'))
    await assert.rejects(ask(app, 'say', { channel: id, text: 'oi' }), rejectsWith('closed'))
    assert.ok((await ask(app, 'history', { channel: id })).lines.length > 0, 'a closed channel stays readable')
    await assert.rejects(ask(app, 'reopen', { channel: 'ghost' }), rejectsWith('unknown-channel'))
    assert.ok((await ask(app, 'reopen', { channel: id })).channel.closed === undefined)
    await assert.rejects(ask(app, 'reopen', { channel: id }), rejectsWith('not-closed'))

    await waitUntil(() => events.some((e) => e.name === 'channel') && events.some((e) => e.name === 'line'), 5_000, 'events at the client')
    assert.ok(events.every((e) => e.ext === 'channels'))
    assert.ok(events.some((e) => e.name === 'line' && e.payload.room === 'obra' && e.payload.line.body === 'bom dia'))
    assert.ok(events.some((e) => e.name === 'channel' && e.payload.channel.id === id && e.payload.channel.closed === undefined))
  })

  test('rename: the person renames an open channel; the same name changes nothing; taken, bad, closed and unknown answer with their codes', async () => {
    const r = await ask(app, 'rename', { channel: id, name: 'obra-nova' })
    assert.equal(r.changed, true)
    assert.equal(r.channel.name, 'obra-nova')
    assert.equal(ch.store.get(id)!.name, 'obra-nova')
    assert.equal((await ask(app, 'rename', { channel: id, name: 'obra-nova' })).changed, false)
    const other = (await ask(app, 'create', { name: 'ocupado' })).channel.id
    await assert.rejects(ask(app, 'rename', { channel: other, name: 'obra-nova' }), rejectsWith('name-taken'))
    await assert.rejects(ask(app, 'rename', { channel: other, name: 'Nome Ruim!' }), rejectsWith('bad-name'))
    await assert.rejects(ask(app, 'rename', { channel: other, name: '16' }), /só números no nome: #16 é a issue 16/)
    await assert.rejects(ask(app, 'create', { name: '16' }), /só números no nome: #16 é a issue 16/)
    // A channel that already has such a name (before the rule) opens, is spoken to and is listed as ever.
    ch.store.get(other)!.name = '2026'
    await ask(app, 'say', { channel: other, text: 'ainda aqui' })
    assert.equal((await ask(app, 'rename', { channel: other, name: '2026' })).changed, false)
    assert.ok((await ask(app, 'list')).channels.some((c: { name: string }) => c.name === '2026'))
    await assert.rejects(ask(app, 'rename', { channel: other }), rejectsWith('bad-request'))
    await assert.rejects(ask(app, 'rename', { channel: 'ghost', name: 'x' }), rejectsWith('unknown-channel'))
    await ask(app, 'close', { channel: other })
    await assert.rejects(ask(app, 'rename', { channel: other, name: 'fechado' }), rejectsWith('closed'))
    await assert.rejects(ask(cli, 'rename', { channel: id, name: 'intruso' }), rejectsWith('not-moderator'))
    assert.equal(ch.store.get(id)!.name, 'obra-nova')
  })

  test('edit and delete: the person changes her OWN speech (the record only grows), the agents get a notice, the pane reads it folded; not-own, answered, deleted, closed and the others answer with their codes', async () => {
    const said = (await ask(app, 'say', { channel: id, text: 'primeira' })).line.seq
    const edited = await ask(app, 'edit', { channel: id, seq: said, text: 'primeira, corrigida' })
    assert.equal(edited.changed, true)
    // The record kept its line and appended the notice: the file has both, the read folds the first.
    const raw = readLines<any>(join(home, 'channels', id, '000001.jsonl'))
    assert.equal(raw.find((l) => l.seq === said).body, 'primeira')
    const note = raw.find((l) => l.seq === edited.seq)
    assert.deepEqual([note.kind, note.event.type, note.amend], ['notice', 'edit', { seq: said, body: 'primeira, corrigida' }])
    const page = await ask(app, 'history', { channel: id })
    const line = page.lines.find((l: any) => l.seq === said)
    assert.equal(line.body, 'primeira, corrigida')
    assert.equal(typeof line.editedAt, 'string')
    assert.equal(page.lines.some((l: any) => l.event?.type === 'edit' || l.event?.type === 'delete'), false, 'the notice is no row of the pane')
    // The members hear it, in the notice path, and the pane's `line` event carries it (it changes just that speech).
    await waitUntil(() => notes(a).some((n) => n.params!.content.endsWith(`editou a fala #${said}`)), 10_000, 'the edit notice at a')
    await waitUntil(() => events.some((e) => e.name === 'line' && e.payload.line.amend?.seq === said), 5_000, 'the line event of the edit')
    const before = ch.store.knownLast(id)
    assert.equal((await ask(app, 'edit', { channel: id, seq: said, text: 'primeira, corrigida' })).changed, false, 'the same text writes nothing')
    assert.equal(ch.store.knownLast(id), before)
    assert.equal((await ask(app, 'edit', { channel: id, seq: said, text: 'terceira versão' })).changed, true)
    assert.equal((await ask(app, 'history', { channel: id })).lines.find((l: any) => l.seq === said).body, 'terceira versão', 'the latest edit wins')
    await assert.rejects(ask(app, 'edit', { channel: id, seq: said, text: '   ' }), rejectsWith('bad-request'))
    await assert.rejects(ask(app, 'edit', { channel: id, seq: said }), rejectsWith('bad-request'))
    await assert.rejects(ask(app, 'edit', { channel: id, text: 'x' }), rejectsWith('bad-request'))
    await assert.rejects(ask(app, 'edit', { channel: id, seq: 99999, text: 'x' }), rejectsWith('unknown-line'))
    await assert.rejects(ask(app, 'edit', { channel: id, seq: edited.seq, text: 'x' }), rejectsWith('not-a-message'))

    // Another member speaks: the edit is refused (`answered`) and the pane offers "Corrigir"; the deletion still goes.
    const theirs = await ch.say(a, id, { body: 'resposta do agente' })
    assert.ok(theirs.ok)
    await assert.rejects(ask(app, 'edit', { channel: id, seq: said, text: 'tarde demais' }), rejectsWith('answered'))
    assert.equal((await ask(app, 'history', { channel: id })).lines.find((l: any) => l.seq === said).body, 'terceira versão')
    // What is not hers is not hers to change.
    await assert.rejects(ask(app, 'edit', { channel: id, seq: theirs.line.seq, text: 'minha' }), rejectsWith('not-own'))
    await assert.rejects(ask(app, 'delete', { channel: id, seq: theirs.line.seq }), rejectsWith('not-own'))
    // The deletion leaves a tombstone: no body, `deletedAt`, no files; the agents hear it; a second one and an edit say `deleted`.
    const gone = await ask(app, 'delete', { channel: id, seq: said })
    assert.equal(gone.changed, true)
    const tomb = (await ask(app, 'history', { channel: id })).lines.find((l: any) => l.seq === said)
    assert.equal(tomb.body, '')
    assert.equal(typeof tomb.deletedAt, 'string')
    assert.equal(readLines<any>(join(home, 'channels', id, '000001.jsonl')).find((l) => l.seq === said).body, 'primeira', 'the record still has what was said')
    await waitUntil(() => notes(a).some((n) => n.params!.content.endsWith(`apagou a fala #${said}`)), 10_000, 'the delete notice at a')
    await assert.rejects(ask(app, 'delete', { channel: id, seq: said }), rejectsWith('deleted'))
    await assert.rejects(ask(app, 'edit', { channel: id, seq: said, text: 'de volta' }), rejectsWith('deleted'))
    // The agent reads the channel: the tombstone and the notice.
    const hist = await ch.store.history(id, undefined, 50)
    assert.equal(hist.find((l) => l.seq === said)!.deletedAt !== undefined, true)
    // Only the app: the cli and the device are refused; a closed channel refuses.
    for (const client of [cli]) {
      await assert.rejects(ask(client, 'edit', { channel: id, seq: said, text: 'x' }), rejectsWith('not-moderator'))
      await assert.rejects(ask(client, 'delete', { channel: id, seq: said }), rejectsWith('not-moderator'))
    }
    const second = (await ask(app, 'say', { channel: id, text: 'última' })).line.seq
    await ask(app, 'close', { channel: id })
    await assert.rejects(ask(app, 'edit', { channel: id, seq: second, text: 'fechado' }), rejectsWith('closed'))
    await assert.rejects(ask(app, 'delete', { channel: id, seq: second }), rejectsWith('closed'))
    await ask(app, 'reopen', { channel: id })
    await assert.rejects(ask(app, 'delete', { channel: 'ghost', seq: second }), rejectsWith('unknown-channel'))
  })

  test("pin and unpin: the person pins any speech (an agent's too) up to 10, the record only grows, the agents get a notice, the strip comes with the page; the refusals answer with their codes", async () => {
    const made = (await ask(app, 'create', { name: 'fixadas' })).channel.id
    assert.equal((await ask(app, 'join', { channel: made, agent: a })).already, false)
    const mine = (await ask(app, 'say', { channel: made, text: 'primeira linha\nsegunda linha' })).line.seq
    const theirs = await ch.say(a, made, { body: 'fala do agente' })
    assert.ok(theirs.ok)
    // Pins an agent's speech and her own; the answer is the strip (first line of each, oldest pin first).
    const pinned = await ask(app, 'pin', { channel: made, seq: theirs.line.seq })
    assert.deepEqual(pinned.pins, [{ seq: theirs.line.seq, author: 'dentro-a', authorId: theirs.line.from.id, text: 'fala do agente', at: theirs.line.at }])
    const second = await ask(app, 'pin', { channel: made, seq: mine })
    assert.deepEqual(second.pins.map((p: any) => [p.seq, p.text]), [[theirs.line.seq, 'fala do agente'], [mine, 'primeira linha']])
    // The record kept both notices and rewrote nothing; the pin is no row of the pane; the strip is in the page and in `pins`.
    const raw = readLines<any>(join(home, 'channels', made, '000001.jsonl'))
    const note = raw.find((l) => l.seq === pinned.seq)
    assert.deepEqual([note.kind, note.event.type, note.pin], ['notice', 'pin', { seq: theirs.line.seq }])
    assert.equal(raw.find((l) => l.seq === mine).body, 'primeira linha\nsegunda linha')
    const page = await ask(app, 'history', { channel: made })
    assert.equal(page.lines.some((l: any) => l.event?.type === 'pin' || l.event?.type === 'unpin'), false)
    assert.deepEqual(page.pins.map((p: any) => p.seq), [theirs.line.seq, mine])
    assert.deepEqual((await ask(app, 'pins', { channel: made })).pins.map((p: any) => p.seq), [theirs.line.seq, mine])
    // The members hear it as a notice, and the pane's `line` event carries it.
    await waitUntil(() => notes(a).some((n) => n.params!.content.endsWith(`fixou a fala #${mine}`)), 10_000, 'the pin notice at a')
    await waitUntil(() => events.some((e) => e.name === 'line' && e.payload.line.pin?.seq === mine), 5_000, 'the line event of the pin')
    assert.equal(ch.store.get(made)!.pins!.length, 2)
    // Refusals.
    await assert.rejects(ask(app, 'pin', { channel: made, seq: mine }), rejectsWith('already-pinned'))
    await assert.rejects(ask(app, 'pin', { channel: made, seq: 99999 }), rejectsWith('unknown-line'))
    await assert.rejects(ask(app, 'pin', { channel: made, seq: pinned.seq }), rejectsWith('not-a-message'))
    await assert.rejects(ask(app, 'pin', { channel: made }), rejectsWith('bad-request'))
    await assert.rejects(ask(cli, 'pin', { channel: made, seq: mine }), rejectsWith('not-moderator'))
    await assert.rejects(ask(cli, 'unpin', { channel: made, seq: mine }), rejectsWith('not-moderator'))
    // Unpin, twice: the second is `not-pinned`.
    assert.deepEqual((await ask(app, 'unpin', { channel: made, seq: mine })).pins.map((p: any) => p.seq), [theirs.line.seq])
    await assert.rejects(ask(app, 'unpin', { channel: made, seq: mine }), rejectsWith('not-pinned'))
    await waitUntil(() => notes(a).some((n) => n.params!.content.endsWith(`desafixou a fala #${mine}`)), 10_000, 'the unpin notice at a')
    // A deleted speech is not pinned, and deleting a pinned one takes its pin.
    const gone = (await ask(app, 'say', { channel: made, text: 'some' })).line.seq
    await ask(app, 'pin', { channel: made, seq: gone })
    await ask(app, 'delete', { channel: made, seq: gone })
    assert.deepEqual((await ask(app, 'pins', { channel: made })).pins.map((p: any) => p.seq), [theirs.line.seq])
    await assert.rejects(ask(app, 'pin', { channel: made, seq: gone }), rejectsWith('deleted'))
    // At most 10.
    const seqs: number[] = [theirs.line.seq]
    for (let i = 0; i < 10; i++) seqs.push((await ask(app, 'say', { channel: made, text: `fala ${i}` })).line.seq)
    for (const s of seqs.slice(1, 10)) await ask(app, 'pin', { channel: made, seq: s })
    assert.equal(ch.store.get(made)!.pins!.length, 10)
    await assert.rejects(ask(app, 'pin', { channel: made, seq: seqs[10] }), rejectsWith('too-many-pins'))
    // The pins survive a restart of the store (they are in the index), and a closed channel refuses.
    assert.deepEqual((await openStore(fsIo, home)).get(made)!.pins, seqs.slice(0, 10))
    await ask(app, 'close', { channel: made })
    await assert.rejects(ask(app, 'unpin', { channel: made, seq: seqs[0] }), rejectsWith('closed'))
    await assert.rejects(ask(app, 'pin', { channel: made, seq: seqs[10] }), rejectsWith('closed'))
  })

  test('seen writes with a delay and one timer for every channel', async () => {
    const other = (await ask(app, 'create', { name: 'segundo' })).channel.id
    const indexSeen = async (cid: string): Promise<number> => JSON.parse(await fsIo.readText(join(home, 'channels', 'index.json'))).channels[cid].seenByUser
    const real = globalThis.setTimeout
    let mine = 0
    globalThis.setTimeout = ((fn: any, ms?: number, ...rest: any[]) => { if (ms === SEEN_DELAY) mine++; return real(fn, ms, ...rest) }) as typeof setTimeout
    try {
      const r1 = await ask(app, 'seen', { channel: id, seq: 4 })
      const r2 = await ask(app, 'seen', { channel: other, seq: 1 })
      await ask(app, 'seen', { channel: id, seq: 6 })
      assert.equal(r1.seenByUser, 4)
      assert.equal(r2.seenByUser, 1)
      assert.equal(mine, 1, 'one timer')
    } finally { globalThis.setTimeout = real }
    assert.equal(await indexSeen(id), 0, 'not written yet')
    await sleep(SEEN_DELAY + 400)
    assert.equal(await indexSeen(id), 6)
    assert.equal(await indexSeen(other), 1)
  })

  test('a cli client lists, but reads no line, and every gesture and speech is not-moderator; so is the test client', async () => {
    assert.equal((await ask(cli, 'list')).channels.length, 2)
    assert.ok((await ask(cli, 'members', { channel: id })).members)
    // What was said is the person's: a cli client (an agent's shell may be one) reads it only through `channels read`.
    for (const name of ['history', 'pins', 'asks', 'marks']) await assert.rejects(ask(cli, name, { channel: id }), rejectsWith('not-moderator'), `cli ${name}`)
    const probe = await DaemonClient.open(daemon.pipe, 'test')
    try {
      for (const [name, args] of [
        ['say', { channel: id, text: 'x' }], ['create', { name: 'x' }], ['join', { channel: id, agent: a }], ['remove', { channel: id, agent: a }],
        ['rename', { channel: id, name: 'x' }], ['edit', { channel: id, seq: 1, text: 'x' }], ['delete', { channel: id, seq: 1 }], ['mute', { channel: id, agent: a }], ['unmute', { channel: id, agent: a }], ['close', { channel: id }], ['reopen', { channel: id }],
        ['seen', { channel: id, seq: 1 }],
      ] as const) {
        await assert.rejects(ask(cli, name, args), rejectsWith('not-moderator'), `cli ${name}`)
        await assert.rejects(ask(probe, name, args), rejectsWith('not-moderator'), `test ${name}`)
      }
    } finally { probe.close() }
    assert.equal(ch.store.get(id)!.closed, undefined)
    assert.equal(ch.store.findOpen('x'), undefined)
  })

  test('a being that runs a command of the app: allowed as the person, recorded and told in its name; her own click still says her; a call that is over is refused', async () => {
    const ana = await beingInApp(door, appSideOf(app), 'Ana')
    const as = (name: string, args: object) => ana.run((call) => app.request({ t: 'ext-request', ext: 'channels', name, args, call }).then((r) => r.result as any))
    const lastLine = async (channel: string) => (await ch.store.history(channel, undefined, 1)).at(-1)!
    const heard = (text: string) => waitUntil(() => notes(a).some((n) => n.params!.content.includes(text)), 10_000, `"${text}" at a member`)
    const person = ch.nameOf('user')

    const made = (await as('create', { name: 'do-ser' })).value.channel
    const cid = made.id as string
    assert.deepEqual(made.owner, { kind: 'user' }, 'the channel is the person\'s')
    assert.equal(ch.store.get(cid)!.createdBy, ana.id)
    assert.equal((await lastLine(cid)).body, 'Ana abriu #do-ser')
    await as('join', { channel: cid, agent: a })
    assert.equal(ch.store.get(cid)!.members[a]!.by, ana.id)
    await heard('você entrou em #do-ser como «dentro-a» (por Ana)')
    await as('mute', { channel: cid, agent: a })
    assert.equal(ch.store.get(cid)!.members[a]!.muted!.by, ana.id)
    await heard('você foi calado em #do-ser por Ana')
    await as('unmute', { channel: cid, agent: a })
    assert.deepEqual((await lastLine(cid)).event, { type: 'unmute', who: a, by: ana.id })
    await as('deafen', { channel: cid, agent: a })
    assert.equal(ch.store.get(cid)!.members[a]!.deafened!.by, ana.id)
    await as('undeafen', { channel: cid, agent: a })
    await as('rename', { channel: cid, name: 'do-ser-2' })
    await heard('#do-ser agora é #do-ser-2, por Ana')

    const seq = (await ask(app, 'say', { channel: cid, text: 'e aí' })).line.seq
    await as('react', { channel: cid, seq, reaction: 'agree' })
    await ask(app, 'react', { channel: cid, seq, reaction: 'agree' })
    assert.deepEqual((await ask(app, 'history', { channel: cid })).reactions[0].tallies[0].by, [{ id: ana.id, name: 'Ana' }, { id: 'user', name: person }], 'two reactors, not one')
    const poll = (await as('poll', { channel: cid, question: 'Vamos?' })).value
    assert.deepEqual(poll.poll.author, { id: ana.id, name: 'Ana' })

    await as('give', { channel: cid, to: b })
    assert.equal(ch.store.get(cid)!.members[b]!.by, ana.id)
    assert.equal((await lastLine(cid)).event!.by, ana.id)
    await as('mute', { channel: cid, agent: b })
    assert.equal(ch.store.get(cid)!.members[b]!.muted!.by, ana.id, 'the channel is of another, and its owner is muted')
    await as('unmute', { channel: cid, agent: b })
    await as('give', { channel: cid, to: 'user' })
    await as('remove', { channel: cid, agent: b })
    assert.equal((await ch.store.history(cid, undefined, 5)).find((l) => l.event?.type === 'remove')!.event!.by, ana.id)

    const { call } = await as('close', { channel: cid })
    assert.equal(ch.store.get(cid)!.closed!.by, ana.id)
    assert.deepEqual([(await lastLine(cid)).body, (await lastLine(cid)).event], ['#do-ser-2 foi encerrado por Ana', { type: 'close', by: ana.id }])
    await heard('#do-ser-2 foi encerrado por Ana')
    await as('reopen', { channel: cid })
    await heard('#do-ser-2 foi reaberto por Ana')

    for (const lost of [call, 'inventado']) await assert.rejects(app.request({ t: 'ext-request', ext: 'channels', name: 'close', args: { channel: cid }, call: lost }), rejectsWith('door-denied'))
    assert.equal(ch.store.get(cid)!.closed, undefined)
    await ask(app, 'close', { channel: cid })
    assert.equal(ch.store.get(cid)!.closed!.by, 'user')
    assert.equal((await lastLine(cid)).body, `#do-ser-2 foi encerrado por ${person}`)
    await heard(`#do-ser-2 foi encerrado por ${person}`)
  })
})
