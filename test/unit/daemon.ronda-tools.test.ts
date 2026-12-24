// The ronda as MCP tools of `tether-ronda` (src/daemon/ronda-tools.ts, #50), for the agent whose shell has no TETHER_*: the
// real daemon and its real HTTP server, called with the key and route a launch got. Switch on, see, switch off; the criterion's
// stimulus and force; the refusals; only the pane of the connection; `server/discover` still without a result.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { AgentAdapter } from '../../src/agents/types.ts'
import { withMcpConfigFlag } from '../../src/agents/mcp.ts'
import { slotRondaPath } from '../../src/core/paths.ts'
import { ENV_RONDA_MCP_KEY, RONDA_INSTRUCTIONS, RONDA_MCP_SERVER, type RondaChannelAgent } from '../../src/daemon/ronda-channel.ts'
import { callRondaTool, RONDA_TOOL_FORCE, RONDA_TOOLS, type RondaOps } from '../../src/daemon/ronda-tools.ts'
import { criterionStimulus } from '../../src/daemon/ronda.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

type Json = Record<string, any>
interface Said { text: string; isError: boolean }

/** An MCP client of one slot's `tether-ronda`. */
class Client {
  private session: string | undefined
  private n = 0
  private readonly url: string
  private readonly key: string
  constructor(url: string, key: string) { this.url = url; this.key = key }
  async ask(method: string, params: Json = {}): Promise<Json> {
    const r = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${this.key}`, ...(this.session ? { 'mcp-session-id': this.session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.n, method, params }),
    })
    this.session ??= r.headers.get('mcp-session-id') ?? undefined
    const body = await r.text()
    const line = body.split('\n').filter((l) => l.startsWith('data: ')).at(-1)
    return JSON.parse(line ? line.slice(6) : body) as Json
  }
  async call(name: string, args?: Json): Promise<Said> {
    const { result } = await this.ask('tools/call', { name, ...(args ? { arguments: args } : {}) })
    return { text: result.content[0].text, isError: result.isError === true }
  }
}

describe('ronda tools: over the daemon', () => {
  const homes: string[] = []
  const daemons: Daemon[] = []
  after(async () => {
    for (const d of daemons) await d.close()
    for (const h of homes) await removeHome(h)
  })
  async function boot() {
    const home = tempHome()
    homes.push(home)
    // An agent that only stays up: the test itself is the MCP client, with the key taken from the launch plan.
    const adapter: AgentAdapter = {
      name: 'claude', sessionExists: async () => 'unknown', title: async (b) => b.title,
      plan: () => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1 << 30)'], cwd: home, env: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)) }),
    }
    let key = ''
    const channel: RondaChannelAgent = { args: [], inject: withMcpConfigFlag, plan: (p) => { key = p.env[ENV_RONDA_MCP_KEY]!; return p } }
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), readyFallbackMs: 300, minAgentAgeMs: 0, memoryIntervalMs: 0, adapters: { claude: adapter }, channelOf: () => channel, log: () => {} })
    daemons.push(daemon)
    const rec = await Recorder.connect(daemon.pipe)
    const pane = async () => {
      const id = (await rec.client.request({ t: 'create', kind: 'claude', cwd: home, start: true })).slot!.slotId
      const { url } = JSON.parse(readFileSync(join(home, 'ronda', 'mcp', `${id}.json`), 'utf8')).mcpServers[RONDA_MCP_SERVER]
      const mcp = new Client(url, key)
      await mcp.ask('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } })
      return { id, mcp, ronda: async () => (await rec.client.request({ t: 'ronda-get', slotId: id })).ronda }
    }
    return { home, rec, pane }
  }

  test('lists the three tools, none of which takes a pane; server/discover stays without a result', async () => {
    const { rec, pane } = await boot()
    const { mcp } = await pane()
    const { tools } = (await mcp.ask('tools/list')).result
    assert.deepEqual(tools.map((t: Json) => t.name), ['patrol_on', 'patrol_status', 'patrol_off'])
    assert.deepEqual(tools.map((t: Json) => Object.keys(t.inputSchema.properties)), [['interval', 'nudge', 'criterion'], [], ['force']])
    for (const t of tools) assert.ok(RONDA_INSTRUCTIONS.includes(`\`${t.name}\``), `the instructions name ${t.name}`)
    const discover = await mcp.ask('server/discover')
    assert.equal(discover.error.code, -32601)
    assert.equal(discover.result, undefined)
    assert.equal((await mcp.ask('tools/call', { name: 'nope' })).error.code, -32602)
    rec.close()
  })

  test('on, status, adjust and off without a criterion; the daemon holds what the tool set, and only in its own pane', async () => {
    const { home, rec, pane } = await boot()
    const a = await pane()
    const b = await pane()
    assert.equal((await a.mcp.call('patrol_status')).text, 'Ronda desligada neste painel.')
    assert.deepEqual(await a.mcp.call('patrol_off'), { text: 'A ronda já estava desligada.', isError: false })

    const on = await a.mcp.call('patrol_on')
    assert.equal(on.isError, false)
    assert.match(on.text, /^Ronda ligada \(padrão 20m\)\.\nRonda ligada: a cada 20m\./)
    assert.equal((await a.ronda())?.intervalMs, 20 * 60_000)
    assert.ok(existsSync(slotRondaPath(home, a.id)))
    assert.match((await a.mcp.call('patrol_on')).text, /^A ronda já está ligada assim/)

    assert.match((await a.mcp.call('patrol_on', { interval: '1h', nudge: 'Registre.' })).text, /^Ronda atualizada\.[\s\S]*Registre\./)
    assert.equal((await a.ronda())?.setBy, undefined, 'set by the agent, not from afar')
    assert.match((await a.mcp.call('patrol_status')).text, /a cada 1h\.[\s\S]*Cutucão extra: Registre\./)

    assert.equal(await b.ronda(), null, 'the other pane is untouched')
    assert.equal((await b.mcp.call('patrol_off')).text, 'A ronda já estava desligada.')
    assert.ok(await a.ronda())

    assert.deepEqual(await a.mcp.call('patrol_off'), { text: 'Ronda desligada.', isError: false })
    assert.equal(await a.ronda(), null)
    assert.ok(!existsSync(slotRondaPath(home, a.id)))
    rec.close()
  })

  test('off with a criterion: the stimulus, and the ronda stays on; force switches it off', async () => {
    const { rec, pane } = await boot()
    const { mcp, ronda } = await pane()
    await mcp.call('patrol_on', { criterion: 'merge feito' })
    for (const args of [undefined, { force: false }]) {
      assert.deepEqual(await mcp.call('patrol_off', args), { text: `A ronda segue ligada. ${criterionStimulus('merge feito', RONDA_TOOL_FORCE)}`, isError: false })
      assert.equal((await ronda())?.criterion, 'merge feito')
    }
    assert.equal((await mcp.call('patrol_off', { force: true })).text, 'Ronda desligada.')
    assert.equal(await ronda(), null)
    rec.close()
  })

  test('refusals change nothing: a bad interval, a text that is not text, another pane, a force that is not a boolean', async () => {
    const { rec, pane } = await boot()
    const { mcp, ronda, id } = await pane()
    for (const [args, why] of [[{ interval: '5x' }, /intervalo inválido/], [{ interval: '30s' }, /intervalo inválido/], [{ interval: '25h' }, /longo demais/], [{ nudge: 3 }, /nudge deve ser texto/], [{ slotId: id }, /não recebe slotId/]] as const) {
      const r = await mcp.call('patrol_on', args)
      assert.equal(r.isError, true)
      assert.match(r.text, why)
    }
    assert.equal(await ronda(), null)
    await mcp.call('patrol_on', { criterion: 'x' })
    assert.equal((await mcp.call('patrol_off', { force: 'true' })).isError, true)
    assert.ok(await ronda())
    rec.close()
  })
})

test('ronda tools: an unavailable ronda is refused in the CLI\'s words', async () => {
  const no = async (): Promise<never> => { throw Object.assign(new Error('o Soul remoto não recebe.'), { code: 'ronda-unavailable' }) }
  const ops: RondaOps = { set: no, get: async () => null, off: no }
  assert.equal(RONDA_TOOLS.length, 3)
  assert.deepEqual(await callRondaTool(ops, 's', { name: 'patrol_on' }), { result: { content: [{ type: 'text', text: 'Ronda indisponível neste painel: o Soul remoto não recebe.' }], isError: true } })
})
