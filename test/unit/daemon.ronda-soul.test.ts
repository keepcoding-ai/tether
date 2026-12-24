// The ronda for soul (#50): an in-process soul gets `--channels tether-ronda`, alone or joined by the door's `tether`; a remote one
// (-H, --host, --target) starts exactly as before and `ronda-set` refuses it with the reason, also when the args come from the
// profile or the session's recipe and after another tetherd adopts the live pane. The contribution is soul's own; the processes are fakes.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import '../../src/agents/load.ts'
import { soulAgent as soul } from '../../extensions/soul/daemon.ts'
import { handsAgent } from '../../extensions/hands/daemon.ts'
import { claudeAgent } from '../../extensions/claude/daemon.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { slotEventsPath } from '../../src/core/paths.ts'
import { DaemonError } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DOOR_MCP_SERVER } from '../../src/daemon/door/types.ts'
import { ENV_RONDA_MCP_KEY, RONDA_MCP_SERVER, RondaChannel, rondaChannelOf, type RondaChannelAgent } from '../../src/daemon/ronda-channel.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const soulChannel = (): RondaChannelAgent => rondaChannelOf(soul)!
const soulPlan = (...args: string[]): LaunchPlan => ({ command: 'node', args: ['soul.mjs', '-g', ...args], cwd: '.', env: { PATH: 'x' } })
const REMOTES = [['-H', 'https://x'], ['--host', 'https://x'], ['--host=https://x'], ['--target', 'y'], ['--target=y']]
const REFUSED = (e: unknown): boolean => e instanceof DaemonError && e.code === 'ronda-unavailable' && /Soul remoto/.test(e.message)

describe('ronda for soul: the launch plan', () => {
  const homes: string[] = []
  const channels: RondaChannel[] = []
  after(async () => {
    for (const c of channels) await c.close()
    for (const h of homes) await removeHome(h)
  })
  async function make(): Promise<{ ronda: RondaChannel; home: string }> {
    const home = tempHome()
    homes.push(home)
    const ronda = new RondaChannel({ home, log: () => {}, onChange: () => {} })
    channels.push(ronda)
    await ronda.listen()
    return { ronda, home }
  }

  test('local, alone: the script stays first, then the MCP file and `--channels tether-ronda`; the key only in the env', async () => {
    const { ronda } = await make()
    const offer = await ronda.prepare(soulPlan(), 's1', soulChannel())
    assert.equal(offer.offered, true)
    const file = offer.plan.args[3]!
    assert.deepEqual(offer.plan.args, ['soul.mjs', '-g', '--mcp-config', file, '--channels', RONDA_MCP_SERVER])
    const key = offer.plan.env[ENV_RONDA_MCP_KEY]!
    assert.ok(key)
    assert.ok(!readFileSync(file, 'utf8').includes(key))
  })

  test('local, with the door: both servers and both channels', async () => {
    const { ronda, home } = await make()
    const door = new DoorHost({ log: () => {} })
    door.attach({ home, stateOf: () => undefined } as never)
    const on = door.mcp.enableDelivery()
    try {
      const offer = await ronda.prepare(soulPlan(), 's1', soulChannel())
      const out = await door.mcp.prepare(offer.plan, { meta: { slotId: 's1' } as SlotMeta, agent: soul, channel: soulChannel(), rondaOffered: offer.offered })
      assert.equal(out.channel, true)
      const { args } = out.plan
      assert.deepEqual(args.slice(0, 2), ['soul.mjs', '-g'])
      // soul's --channels is repeatable and adds up
      assert.deepEqual(args.flatMap((a, i) => (a === '--channels' ? args[i + 1]!.split(',') : [])), [RONDA_MCP_SERVER, DOOR_MCP_SERVER])
      assert.deepEqual(Object.keys(out.plan.mcpServers ?? {}).sort(), [DOOR_MCP_SERVER, RONDA_MCP_SERVER].sort())
    } finally { on.dispose(); await door.mcp.close() }
  })

  test('the ronda\'s tools come pre-allowed for Claude, also with the door; soul, remote soul and shell get no such arg', async () => {
    const { ronda, home } = await make()
    const LICENSE = `--allowedTools=mcp__${RONDA_MCP_SERVER}`
    const claude = claudeAgent
    const claudeChannel = rondaChannelOf(claude)!
    const offer = await ronda.prepare({ command: 'claude', args: ['--model', 'x'], cwd: '.', env: {} }, 'c1', claudeChannel)
    const flag = ['--dangerously-load-development-channels', `server:${RONDA_MCP_SERVER}`]
    assert.deepEqual(offer.plan.args.slice(0, 5), [...flag, LICENSE, '--model', 'x'])

    const door = new DoorHost({ log: () => {} })
    door.attach({ home, stateOf: () => undefined } as never)
    const on = door.mcp.enableDelivery()
    try {
      const out = await door.mcp.prepare(offer.plan, { meta: { slotId: 'c1' } as SlotMeta, agent: claude, channel: claudeChannel, rondaOffered: offer.offered })
      assert.deepEqual(out.plan.args.slice(0, 5), [...flag, `server:${DOOR_MCP_SERVER}`, LICENSE, '--model'])
    } finally { on.dispose(); await door.mcp.close() }

    // soul takes `--allowedTools` only with `--print`: interactive, it would not start
    for (const [slot, args] of [['s3', []], ['s4', ['-H', 'https://x']]] as const) {
      const soulOffer = await ronda.prepare(soulPlan(...args), slot, soulChannel())
      assert.ok(!soulOffer.plan.args.some((a) => a.startsWith('--allowedTools')), slot)
    }
    const shell = soulPlan()
    assert.equal((await ronda.prepare(shell, 'sh', undefined)).plan, shell)
  })

  test('an agent with `channelPlan` and no `rondaPlan` (hands) still has no ronda', () => {
    assert.ok(handsAgent.channelPlan)
    assert.equal(rondaChannelOf(handsAgent), undefined)
  })

  test('remote: the plan is the one given, nothing written', async () => {
    const { ronda, home } = await make()
    for (const remote of REMOTES) {
      const plan = soulPlan(...remote)
      const offer = await ronda.prepare(plan, 's2', soulChannel())
      assert.equal(offer.offered, false, remote.join(' '))
      assert.equal(offer.plan, plan)
      assert.match(soul.rondaPlan!.refusal(plan.args)!, /Soul remoto/)
    }
    await ronda.flush()
    assert.ok(!existsSync(join(home, 'ronda', 'mcp', 's2.json')))
  })
})

const AGENT_SCRIPT = fileURLToPath(new URL('./ronda-channel-agent.ts', import.meta.url))
/** Soul's place taken by a fake process: the fake MCP client in process, a process that only stays up for a remote one. */
const fakeSoul: AgentAdapter = {
  name: 'soul',
  plan: (input) => {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
    delete env.FAKE_DIALOG
    const args = [...(input.profile?.args ?? []), ...(input.resume?.resume?.args ?? []), ...input.slot.args]
    const remote = soul.rondaPlan!.refusal(args) !== undefined
    return { command: process.execPath, args: [...(remote ? ['-e', 'setInterval(() => {}, 1 << 30)', '--'] : [AGENT_SCRIPT]), ...args], cwd: input.slot.cwd, env }
  },
  sessionExists: async () => 'unknown',
  title: async (b) => b.title,
}

describe('ronda for soul: ronda-set by pane', () => {
  const closers: (() => Promise<unknown>)[] = []
  after(async () => { for (const c of closers.reverse()) await c() })

  test('a local soul takes the ronda; a remote one is refused, running, stopped and after another tetherd adopts it', async () => {
    const home = tempHome()
    closers.push(() => removeHome(home))
    const cwd = join(home, 'work')
    mkdirSync(cwd)
    mkdirSync(join(home, 'host'))
    const hostPipe = uniquePipe(home)
    const host = new ProcHost({ home: join(home, 'host'), pipe: hostPipe, persist: false })
    await host.listen()
    closers.push(() => host.close())
    const connectPanelHost = (launch: boolean): Promise<HostClient | undefined> => (launch ? HostClient.open(hostPipe) : HostClient.tryOpen(hostPipe))
    const boot = (): Promise<Daemon> => startDaemon({
      home, pipe: uniquePipe(home), readyFallbackMs: 300, minAgentAgeMs: 0, memoryIntervalMs: 0, panelHost: true, connectPanelHost,
      adapters: { soul: fakeSoul }, channelOf: (agent) => (agent === 'soul' ? soulChannel() : undefined),
    })
    let daemon = await boot()
    closers.push(() => daemon.close())
    let rec = await Recorder.connect(daemon.pipe)
    const create = async (args: string[], start: boolean): Promise<string> => (await rec.client.request({ t: 'create', kind: 'soul', cwd, args, start })).slot!.slotId
    const set = (slotId: string) => rec.client.request({ t: 'ronda-set', slotId, interval: '30m' })

    const local = await create([], true)
    const remote = await create(['-H', 'https://x'], true)
    const stopped = await create(['--host=https://x'], false)
    await waitUntil(() => daemon.slots().find((s) => s.slotId === local)?.status === 'running', 15_000, 'the local soul running')
    await rec.client.request({ t: 'attach', slotId: local, cols: 300, rows: 30 })
    await waitUntil(() => rec.text(local).includes('AGENT-LISTENING'), 30_000, 'the local soul listening')
    const on = await set(local)
    assert.equal(on.rondaOutcome, 'created')
    assert.equal(on.ronda?.channel, 'listening')
    await assert.rejects(set(remote), REFUSED)
    await assert.rejects(set(stopped), REFUSED)

    // a session whose recipe names the host, in a slot whose own args do not
    const byRecipe = await create([], false)
    const ts = new Date().toISOString()
    writeFileSync(slotEventsPath(home, byRecipe), JSON.stringify({ v: 1, ts, slotId: byRecipe, kind: 'start', source: 'startup', agent: 'soul', sessionId: 'r1', cwd, resume: { args: ['-H', 'https://x', '-r', 'r1'], cwd } }) + '\n')
    const pid = daemon.slots().find((s) => s.slotId === remote)!.pid
    assert.ok(pid)

    rec.close()
    await daemon.abandon()
    daemon = await boot()
    rec = await Recorder.connect(daemon.pipe)
    const s = daemon.slots().find((x) => x.slotId === remote)!
    assert.equal(s.status, 'running')
    assert.equal(s.pid, pid, 'the same process, adopted')
    await assert.rejects(set(remote), REFUSED)
    await assert.rejects(set(byRecipe), REFUSED)
    assert.equal((await set(local)).rondaOutcome, 'unchanged', 'the local one keeps its ronda')
    rec.close()
  })
})
