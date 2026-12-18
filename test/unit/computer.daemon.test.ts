// Computer use through a test tetherd (own home and pipe, in process; a fake agent process, no LLM, no screen): an agent
// launched with a profile that has `extensions.computer.serve` gets an MCP file declaring `tether-computer`, and the agent
// itself, with the key of its env, lists the tools over the daemon's HTTP host. The agent prints only what it found, never
// the key. A slot of a profile without the option gets nothing. With a decision only the person can take open in that tetherd,
// the agent's act is refused before its arguments are even read (wrong ones: no act ever reaches an executor here).
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { ENV_COMPUTER_MCP_KEY, mcpFileOf } from '../../extensions/computer/agents.ts'
import { ENV_BROWSER_MCP_KEY, keyFileOf, MCP_SERVER_NAME as BROWSER } from '../../extensions/browser/agents.ts'
import { mcpStateFileOf } from '../../src/daemon/mcp-state.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { MCP_SERVER_NAME, TOOLS } from '../../extensions/computer/server.ts'
import { AgentRegistry } from '../../src/agents/registry.ts'
import type { AgentAdapter } from '../../src/agents/types.ts'
import { ProfileStore } from '../../src/core/profile.ts'
import { UserSettings } from '../../src/core/user-settings.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NODE_TEST_CONTEXT' && !k.startsWith('TETHER_') && !k.startsWith('CLAUDE')) env[k] = v
  return env
}

/** The fake agent: finds the MCP file that declares tether-computer, initializes and lists the tools with its env's key. */
const PROBE = `
const fs = require('fs')
const a = process.argv
const files = a.map((x, i) => (x === '--mcp-config' ? a[i + 1] : undefined)).filter(Boolean)
const file = files.find(f => { try { return !!JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers['${MCP_SERVER_NAME}'] } catch { return false } })
const say = s => process.stdout.write(s + '\\n')
if (!file) { say('COMPUTER-NONE'); setInterval(() => {}, 1000) } else {
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers['${MCP_SERVER_NAME}']
  const auth = cfg.headers.Authorization.replace(/\\$\\{(\\w+)\\}/, (_, v) => process.env[v] || '')
  const post = async (body, session) => {
    const r = await fetch(cfg.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: auth, ...(session ? { 'mcp-session-id': session } : {}) }, body: JSON.stringify(body) })
    const text = await r.text()
    const data = text.split('\\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)))
    return { session: r.headers.get('mcp-session-id'), msg: data.at(-1) || (text ? JSON.parse(text) : undefined), status: r.status }
  }
  ;(async () => {
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } } })
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, init.session)
    const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, init.session)
    say('COMPUTER-TOOLS ' + cfg.type + ' ' + list.msg.result.tools.map(t => t.name).join(','))
    for (let n = 3; ; n++) {
      const act = await post({ jsonrpc: '2.0', id: n, method: 'tools/call', params: { name: 'ComputerAct', arguments: { id: 'wrong', do: 'invoke' } } }, init.session)
      say('COMPUTER-ACT ' + act.msg.result.content[0].text)
      await new Promise(r => setTimeout(r, 200))
    }
  })().catch(e => say('COMPUTER-FAILED ' + e.message))
  setInterval(() => {}, 1000)
}
`

describe('computer use in a test tetherd', () => {
  const homes: string[] = []
  after(async () => { for (const h of homes) await removeHome(h) })

  test('a profile with the option: the MCP file declares tether-computer and tools/list over the host answers the tools', async () => {
    const home = tempHome()
    homes.push(home)
    const cwd = join(home, 'work')
    mkdirSync(cwd)
    writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [
      { id: 'cu', name: 'Com computador', agent: 'claude', args: [], extensions: { computer: { serve: true } } },
      { id: 'plain', name: 'Sem computador', agent: 'claude', args: [] },
    ] }))
    const probe = join(home, 'probe.cjs')
    writeFileSync(probe, PROBE)
    const executor = createExecutor({ mode: 'inline' })
    const logs: string[] = []
    const log = (m: string): void => { logs.push(m) }
    const registry = new AgentRegistry()
    const profileStore = new ProfileStore(home, executor, log)
    const userSettings = new UserSettings(home, executor, process.env, log)
    await userSettings.fresh()
    const door = new DoorHost({ log })
    const host = new DaemonExtensionHost({
      home, log, door, agents: registry, executor, profileStore, settings: userSettings,
      extensions: daemonIndex.filter(e => e.manifest.id === 'claude' || e.manifest.id === 'computer'),
    })
    host.activate()
    assert.ok(host.activated.includes('computer'), `computer activated (failed: ${JSON.stringify(host.failed)})`)
    host.emitStarted()
    const fakeClaude: AgentAdapter = {
      name: 'claude',
      plan: (input) => ({ command: process.execPath, args: [probe], cwd: input.slot.cwd, env: childEnv() }),
      sessionExists: async () => 'unknown',
      title: async (b) => b.title,
    }
    const daemon: Daemon = await startDaemon({
      home, door, pipe: uniquePipe(home), readyFallbackMs: 60_000, minAgentAgeMs: 0, memoryIntervalMs: 0, log,
      executor, profileStore, userSettings, adapters: { claude: fakeClaude }, transformPlan: (plan, meta, state) => host.transformPlan(plan, meta, state), onSlot: host.emitSlot,
    })
    const rec = await Recorder.connect(daemon.pipe)
    try {
      const report = async (profileId: string): Promise<{ id: string; line: string }> => {
        const { slot } = await rec.client.request({ t: 'create', kind: 'claude', cwd, start: true, profileId })
        const id = slot!.slotId
        const attached = await rec.client.request({ t: 'attach', slotId: id, cols: 300, rows: 30 })
        const seen = (): string => (attached.scrollback ?? '') + rec.text(id)
        let m: RegExpExecArray | null = null
        await waitUntil(() => (m = /COMPUTER-(?:TOOLS|NONE|FAILED)[^\r\n]*/.exec(seen())) !== null, 60_000, 'the agent\'s report').catch((e: Error) => {
          throw new Error(`${e.message}; log: ${logs.slice(-12).join(' | ')}; output: ${seen().slice(-500)}`)
        })
        return { id, line: m![0] }
      }
      const on = await report('cu')
      const cfg = JSON.parse(readFileSync(mcpFileOf(home, on.id), 'utf8')) as { mcpServers: Record<string, { type: string; url: string }> }
      assert.equal(cfg.mcpServers[MCP_SERVER_NAME]?.type, 'http')
      assert.match(cfg.mcpServers[MCP_SERVER_NAME]!.url, /^http:\/\/localhost:\d+\/mcp\//)
      assert.equal(on.line.trim(), `COMPUTER-TOOLS http ${TOOLS.map(t => t.name).join(',')}`, `log: ${logs.slice(-8).join(' | ')}`)
      const app = await DaemonClient.open(daemon.pipe, 'app', { home })
      const acts = (): string[] => [...rec.text(on.id).matchAll(/COMPUTER-ACT ([^\r\n]*)/g)].map(m => m[1]!)
      const next = async (re: RegExp): Promise<void> => { const from = acts().length; await waitUntil(() => acts().slice(from).some(a => re.test(a)), 20_000, `${re} in ${acts().at(-1)}`) }
      await next(/must be an element id/)
      await app.request({ t: 'decision-hold', hold: 'h' })
      await next(/the person is deciding/)
      app.close()
      await next(/must be an element id/)
      // The agent exits: the key is revoked and its MCP file goes.
      await rec.client.request({ t: 'stop', slotId: on.id })
      await waitUntil(() => { try { readFileSync(mcpFileOf(home, on.id)); return false } catch { return true } }, 30_000, 'the MCP file removed at exit')
      const off = await report('plain')
      assert.equal(off.line.trim(), 'COMPUTER-NONE')
    } finally {
      rec.close()
      await daemon.close()
      host.dispose()
      await executor.close()
    }
  })

  test('a swap of tetherd: the computer and the browser of an adopted agent answer its old key on the old port, their files spared', async () => {
    const home = tempHome()
    homes.push(home)
    mkdirSync(join(home, 'slots'))
    writeFileSync(join(home, 'slots', 'ad01.json'), '{}')
    const extensions = daemonIndex.filter(e => ['claude', 'computer', 'browser'].includes(e.manifest.id))
    const profileStore = { profiles: () => [{ id: 'p', name: 'P', agent: 'claude', args: [], extensions: { computer: { serve: true }, browser: { serve: true } } }] }
    const start = (adopted: string[]) => {
      const logs: string[] = []
      const host = new DaemonExtensionHost({ home, log: m => logs.push(m), agents: new AgentRegistry(), extensions, profileStore: profileStore as never })
      host.activate()
      host.emitStarted(adopted)
      return { host, logs }
    }
    const one = start([])
    const plan = await one.host.transformPlan({ command: 'claude', args: [], cwd: home, env: { API_TOKEN: 'segredo' } }, { slotId: 'ad01', agent: 'claude', cwd: home, profileId: 'p' } as SlotMeta)
    const served = ([[MCP_SERVER_NAME, ENV_COMPUTER_MCP_KEY], [BROWSER, ENV_BROWSER_MCP_KEY]] as const).map(([name, env]) => {
      const file = plan.mcpServers![name]!
      return { name, file, key: plan.env[env]!, url: (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, { url: string }> }).mcpServers[name]!.url }
    })
    const kept = new Map<string, string>()
    for (const s of served) {
      const f = mcpStateFileOf(home, s.name)
      await waitUntil(() => { try { kept.set(f, readFileSync(f, 'utf8')); return true } catch { return false } }, 20_000, `${f}; log: ${one.logs.join(' | ')}`)
      assert.ok(!kept.get(f)!.includes(s.key) && !kept.get(f)!.includes('segredo'))
    }
    // A dispose revokes; a killed tetherd would have left the files as they were.
    one.host.dispose()
    await waitUntil(() => [...kept.keys()].every(f => { try { readFileSync(f); return false } catch { return true } }), 10_000, 'the revoked state gone')
    for (const [f, text] of kept) writeFileSync(f, text)

    const two = start(['ad01'])
    try {
      // With the right key and no session a GET is 400; with a wrong one, 401: no server is made for it.
      const get = (url: string, key: string) => fetch(url, { headers: { accept: 'text/event-stream', authorization: `Bearer ${key}` } }).then(r => r.status, () => 0)
      for (const s of served) {
        let status = 0
        for (let i = 0; i < 100 && status === 0; i++) { status = await get(s.url, s.key); if (!status) await new Promise(r => setTimeout(r, 50)) }
        assert.equal(status, 400, `${s.name}; log: ${two.logs.join(' | ')}`)
        assert.equal(await get(s.url, 'x'.repeat(32)), 401)
        assert.ok(readFileSync(s.file, 'utf8'))
      }
      assert.ok(readFileSync(keyFileOf(home, 'ad01'), 'utf8').trim() === served[1]!.key, 'the gate still finds the browser key')
    } finally { two.host.dispose() }
  })
})
