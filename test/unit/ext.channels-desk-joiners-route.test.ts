// The join notice given to the DESK CHANNEL's joiners (fanout.ts `joinNotices`, used by desk.open/setOwner/enter) follows the
// member's ROUTE (`delivery.routeOf`), not the instant (`pathOf`, which also reads the interlock). A pane with the MCP stream open
// is told "inside". A pane with no path inside that is not the desk's owner is told NOTHING, even a held one in the middle of a turn
// (`pathOf` says `wait`), even one not held yet (route `wait`): typed, the notice would open a turn of its own right after the owner's brief, and the owner's
// `agents last-answer` would read the answer to the notice instead of the answer to the brief (issue #83). Real tetherd on a test
// home and pipe; fake `claude` slots (test/fixtures/channels/agent.cjs), no LLM; the user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { slotAttentionPath } from '../../src/core/paths.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DeliveryMessage, DoorApi } from '../../src/daemon/door/types.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { claudeToolName, DESK_JOINER, joinedNotice } from '../../extensions/channels/daemon/notices.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { deskChannelId } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))

describe('desk channel joiners: the join notice follows the route, not the instant', () => {
  let home: string
  let daemon: Daemon
  let door: DoorHost
  let doorApi: DoorApi
  let ch: Channels
  const own = new DisposableStore()
  const logs: string[] = []
  const sent: { slotId: string; body: string }[] = []

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = input.slot.name === 'dentro' ? '1' : '0'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  before(async () => {
    home = tempHome()
    door = new DoorHost({ log: (m) => logs.push(m) })
    daemon = await startDaemon({
      home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
      log: (m) => logs.push(m),
    })
    doorApi = door.apiFor('channels', own)
    own.add(doorApi.delivery.enable())
    const api: ChannelsApi = {
      slots: doorApi.slots, attention: doorApi.attention,
      events: { emit: () => {} },
      delivery: Object.assign(Object.create(doorApi.delivery) as DoorApi['delivery'], {
        deliver: (slotId: string, msg: DeliveryMessage, opts?: { paths?: readonly ('inside' | 'terminal')[] }) => {
          sent.push({ slotId, body: msg.body })
          return doorApi.delivery.deliver(slotId, msg, opts)
        },
      }),
      settings: { get: () => undefined }, log: (m) => logs.push(m),
    }
    ch = createChannels(api, await openStore(fsIo, home))
  })
  after(async () => {
    ch?.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon?.close()
    await door.mcp.close()
    await removeHome(home)
  })

  /** What was typed into a fake slot's stdin, joined. */
  const readEcho = (slotId: string): string => {
    const f = join(home, `echo-${slotId}.log`)
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string).join('') : ''
  }

  const running = async (name: string): Promise<string> => {
    const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
    await waitUntil(() => doorApi.slots.get(id)?.status === 'running' && doorApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
    return id
  }

  test('a held pane in a turn hears nothing (pathOf says wait, the route is the terminal); a stream open hears "inside"', async () => {
    const owner = await running('dono')
    const held = await running('terminal')
    const inside = await running('dentro')
    await waitUntil(() => doorApi.delivery.pathOf(inside) === 'inside', 30_000, 'the fake agent opened its stream')
    await doorApi.slots.setHeld(held, { ext: 'probe', by: 'owner-slot' })

    // The turn opens: the interlock closes the terminal for the delivery right now, the route stays.
    writeFileSync(slotAttentionPath(home, held), JSON.stringify({ ts: new Date().toISOString(), kind: 'start' }) + '\n')
    await waitUntil(() => doorApi.slots.get(held)?.turn === 'busy', 10_000, 'the held pane is busy')
    assert.equal(doorApi.delivery.pathOf(held), 'wait', 'the instant: busy')
    assert.equal(doorApi.delivery.routeOf(held), 'terminal', 'the route: the held pane')
    assert.equal(doorApi.delivery.routeOf(inside), 'inside', 'the route: the stream open')

    // The joiners enter with the desk channel opening (the `joinNotices` of desk.open).
    const opened = await ch.desk.open('mesa-1', { name: 'mesa', title: 'Mesa', owner, panes: [owner, held, inside] })
    assert.ok(opened.ok, 'the desk channel opened')
    assert.equal(deskChannelId('mesa-1'), opened.channel.id)

    const noticeOf = (agent: string): string => sent.find((s) => s.slotId === agent && s.body.includes('você entrou em #mesa'))?.body ?? ''
    const memberNames = (agent: string): string[] => Object.keys(opened.channel.members).filter((m) => m !== agent).map((m) => opened.channel.members[m]!.name ?? m)

    assert.deepEqual(sent.filter((s) => s.slotId === held), [], 'held and busy, on the terminal route: nothing of the desk channel is delivered to it')

    const insideNotice = noticeOf(inside)
    assert.ok(insideNotice.includes(claudeToolName('say')), 'stream open: told it speaks inside')
    assert.equal(insideNotice.includes('channels say mesa'), false, 'stream open: no terminal hint')

    // Discrimination: a caller using `pathOf` would have queued a "waiting" notice for the held pane (it is `wait` right now).
    const bad = joinedNotice('mesa', DESK_JOINER, memberNames(held), doorApi.delivery.pathOf(held))
    assert.ok(bad.includes('não ouve'), 'the pathOf text says the pane does not hear')
  })

  test('a commanded pane without channel, idle after its brief, enters the desk channel: nothing is typed after the brief', async () => {
    const owner = await running('dono-2')
    const pane = await running('filha')
    await doorApi.slots.setHeld(pane, { ext: 'probe', by: 'owner-slot' })
    await waitUntil(() => doorApi.delivery.pathOf(pane) === 'terminal', 10_000, 'the held pane is ready by the terminal')

    // The owner's brief, typed into the pane as for-agents' `deliverAsOwner` does; then the pane is done and idle.
    const brief = await doorApi.delivery.deliver(pane, { kind: 'message', from: { name: 'dono-2', id: owner, role: 'owner' }, body: 'Responda só com a palavra pong' })
    assert.equal(brief.state, 'typed', 'the brief went by the terminal')
    await waitUntil(() => readEcho(pane).includes('pong'), 10_000, 'the brief reached the pane')
    await waitUntil(() => doorApi.delivery.pathOf(pane) === 'terminal', 30_000, 'the pane is ready again after the brief')

    // The desk channel was there before the pane; the pane comes into the desk (desk-channel.ts `followPanes` -> desk.enter).
    const opened = await ch.desk.open('mesa-2', { name: 'mesa-dois', title: 'Mesa 2', owner, panes: [owner] })
    assert.ok(opened.ok, 'the desk channel opened')
    const before = sent.length
    const entered = await ch.desk.enter(opened.channel.id, pane)
    assert.ok(entered.ok && entered.joined, 'the pane joined the desk channel')
    assert.ok(entered.channel.members[pane], 'it is a member: what is said in the room reaches it')
    await door.delivery.flush()
    await sleep(1500)
    assert.deepEqual(sent.slice(before).filter((s) => s.slotId === pane), [], 'nothing of the desk channel is delivered to the pane')
    assert.equal(readEcho(pane).includes('você entrou'), false, 'no join notice typed after the brief')
    assert.equal(readEcho(pane).includes('mesa-dois'), false, 'nor the join line')

    // A pane not held yet (route `wait`: a pane just opened, before the desk map makes it commanded) is told nothing either,
    // not even queued: once held and up, the queued notice would be typed next to the brief.
    const loose = await running('solta')
    assert.equal(doorApi.delivery.routeOf(loose), 'wait', 'not held: the route is wait')
    const before2 = sent.length
    const looseIn = await ch.desk.enter(opened.channel.id, loose)
    assert.ok(looseIn.ok && looseIn.joined, 'the loose pane joined')
    assert.deepEqual(sent.slice(before2).filter((s) => s.slotId === loose), [], 'nothing delivered nor queued for the pane on the wait route')

    // A speech in the room still reaches it by the terminal, with how to answer.
    assert.ok((await ch.say(owner, opened.channel.id, { body: 'bom dia à mesa' })).ok, 'the owner spoke')
    await waitUntil(() => sent.some((s) => s.slotId === pane && s.body.includes('bom dia à mesa')), 10_000, 'the speech reached the pane')
    assert.ok(sent.find((s) => s.slotId === pane && s.body.includes('bom dia à mesa'))!.body.includes('channels say mesa-dois'), 'the speech carries the reply hint')
  })
})
