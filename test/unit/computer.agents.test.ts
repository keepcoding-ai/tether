// Computer use handed to the agents of the panes (M5-B): the launch middleware with and without the profile option, a shell
// left out, an agent without MCP left out, the HTTP path (the key in the env and granted, never in the file), the stdio
// reserve (the relay, the key only in its file), a refused name, a revoke on a failed write, and the profile reading of the
// daemon entry. No screen is touched: the slots' servers here are inert.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ENV_COMPUTER_MCP_KEY, createComputerLaunchMiddleware, keyFileOf, mcpFileOf, releaseSlot, sweepStale } from '../../extensions/computer/agents.ts'
import { serveFor } from '../../extensions/computer/daemon.ts'
import { emblemPanes } from '../../extensions/computer/rules.ts'
import { MCP_SERVER_NAME } from '../../extensions/computer/server.ts'
import { MCP_CONFIG_FLAG, withMcpConfigFlag } from '../../src/agents/mcp.ts'
import type { AgentContribution } from '../../src/agents/registry.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { McpBackendSpec, McpSlotRoutes } from '../../src/daemon/mcp-http.ts'

const KEY = 'k'.repeat(32)
const RELAY = 'C:/app/extensions/computer/mcp-stdio.mjs'
const NODE = 'C:/Program Files/nodejs/node.exe'
const base = (): LaunchPlan => ({ command: 'agent.exe', args: ['--model', 'haiku'], cwd: 'D:/w', env: { PATH: 'p' } })
const slotOf = (agent: string, slotId = 'abc123'): SlotMeta => ({ slotId, agent, cwd: 'D:/w', createdAt: '2026-11-28T00:00:00Z' } as SlotMeta)

const httpAgent = { name: 'claude', mcp: { inject: withMcpConfigFlag, http: true } } as unknown as AgentContribution
const stdioAgent = { name: 'soul', mcp: { inject: withMcpConfigFlag } } as unknown as AgentContribution
const noMcpAgent = { name: 'plain' } as unknown as AgentContribution
// Like the Codex inject: reads the config file at once to build its launch flags (ENOENT if it is not on disk yet).
const readingInject: NonNullable<AgentContribution['mcp']>['inject'] = (plan, file, names) => {
  const cfg = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, unknown> }
  const out = withMcpConfigFlag(plan, file, names)
  return { ...out, args: [...out.args, '-c', `servers=${Object.keys(cfg.mcpServers).join(',')}`] }
}
const readingHttpAgent = { name: 'reader', mcp: { inject: readingInject, http: true } } as unknown as AgentContribution
const readingStdioAgent = { name: 'readerstdio', mcp: { inject: readingInject } } as unknown as AgentContribution

function routes(listening = true) {
  const grants: Array<{ slotId: string; key: string; spec: McpBackendSpec }> = []
  const revoked: string[] = []
  const http: McpSlotRoutes = {
    urlOf: id => (listening ? `http://localhost:4321/mcp/${id}` : undefined),
    grant: (slotId, key, spec) => { grants.push({ slotId, key, spec }) },
    revoke: slotId => { revoked.push(slotId) },
  }
  return { http, grants, revoked }
}

function setup(over: { serve?: boolean; listening?: boolean; node?: string | undefined; relayExists?: boolean; failWrite?: boolean } = {}) {
  const parent = join(tmpdir(), 'tether-tests')
  mkdirSync(parent, { recursive: true })
  const home = mkdtempSync(join(parent, 'computer-agents-'))
  const logs: string[] = []
  const r = routes(over.listening ?? true)
  const made: string[] = []
  const agents: Record<string, AgentContribution> = { claude: httpAgent, soul: stdioAgent, plain: noMcpAgent, reader: readingHttpAgent, readerstdio: readingStdioAgent }
  const mw = createComputerLaunchMiddleware({
    home,
    agent: n => agents[n],
    serve: () => over.serve ?? true,
    http: r.http,
    backend: slotId => { made.push(slotId); return { connect: async () => undefined, close: async () => undefined } },
    relay: RELAY,
    node: () => ('node' in over ? over.node : NODE),
    log: m => logs.push(m),
    exists: p => (p === RELAY ? over.relayExists ?? true : true),
    key: () => KEY,
    privateDir: async () => undefined,
    ...(over.failWrite ? { io: { ...fsIo, writeTextAtomic: async () => { throw new Error('disco cheio') } } } : {}),
  })
  return { home, logs, mw, made, ...r, done: () => rmSync(home, { recursive: true, force: true }) }
}

describe('computer: the launch middleware', () => {
  test('profile without the option: the same plan object, nothing on disk, nothing granted', async () => {
    const t = setup({ serve: false })
    try {
      const plan = base()
      assert.equal(await t.mw(plan, slotOf('claude')), plan)
      assert.equal(existsSync(join(t.home, 'computer')), false)
      assert.equal(t.grants.length, 0)
    } finally { t.done() }
  })

  test('a shell never gets it, nor an agent without MCP support', async () => {
    const t = setup()
    try {
      const plan = base()
      assert.equal(await t.mw(plan, slotOf('shell')), plan)
      assert.equal(await t.mw(plan, slotOf('plain')), plan)
      assert.equal(t.grants.length, 0)
    } finally { t.done() }
  })

  test('HTTP: one more --mcp-config, the file is { type: http, url, ${VAR} bearer }, the key in the env and granted, never on disk', async () => {
    const t = setup()
    try {
      const plan = base()
      const out = await t.mw(plan, slotOf('claude'))
      assert.deepEqual(plan, base(), 'the plan given is not mutated')
      assert.deepEqual(out.args, [...base().args, MCP_CONFIG_FLAG, mcpFileOf(t.home, 'abc123')])
      assert.deepEqual(out.mcpServers, { [MCP_SERVER_NAME]: mcpFileOf(t.home, 'abc123') })
      const text = readFileSync(mcpFileOf(t.home, 'abc123'), 'utf8')
      assert.deepEqual(JSON.parse(text), { mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: 'http://localhost:4321/mcp/abc123', headers: { Authorization: `Bearer \${${ENV_COMPUTER_MCP_KEY}}` } } } })
      assert.ok(!text.includes(KEY), 'the file holds no key')
      assert.equal(out.env[ENV_COMPUTER_MCP_KEY], KEY)
      assert.equal(existsSync(keyFileOf(t.home, 'abc123')), false, 'no key file on the HTTP path')
      assert.deepEqual(t.grants.map(g => [g.slotId, g.key]), [['abc123', KEY]])
      await t.grants[0]!.spec.create()
      assert.deepEqual(t.made, ['abc123'], 'the grant makes the slot\'s own server')
    } finally { t.done() }
  })

  test('stdio reserve: node runs the relay with the url and the key FILE; the key only in its file; granted the same', async () => {
    const t = setup()
    try {
      const out = await t.mw(base(), slotOf('soul'))
      const cfg = JSON.parse(readFileSync(mcpFileOf(t.home, 'abc123'), 'utf8'))
      assert.deepEqual(cfg, { mcpServers: { [MCP_SERVER_NAME]: { command: NODE, args: [RELAY, 'http://localhost:4321/mcp/abc123', keyFileOf(t.home, 'abc123')] } } })
      assert.equal(readFileSync(keyFileOf(t.home, 'abc123'), 'utf8').trim(), KEY)
      assert.equal(out.env[ENV_COMPUTER_MCP_KEY], undefined, 'no key in the env')
      assert.deepEqual(t.grants.map(g => g.slotId), ['abc123'])
    } finally { t.done() }
  })

  test('stdio reserve without the relay or without node: the plan untouched, warned once', async () => {
    for (const over of [{ relayExists: false }, { node: undefined }]) {
      const t = setup(over)
      try {
        const plan = base()
        assert.equal(await t.mw(plan, slotOf('soul')), plan)
        assert.equal(await t.mw(plan, slotOf('soul', 'def456')), plan)
        assert.equal(t.logs.length, 1)
        assert.equal(t.grants.length, 0)
      } finally { t.done() }
    }
  })

  test('the host not listening: the plan untouched', async () => {
    const t = setup({ listening: false })
    try {
      const plan = base()
      assert.equal(await t.mw(plan, slotOf('claude')), plan)
      assert.equal(t.grants.length, 0)
    } finally { t.done() }
  })

  test('a taken server name is refused: the plan untouched', async () => {
    const t = setup()
    try {
      const plan = { ...base(), mcpServers: { [MCP_SERVER_NAME]: 'C:/other.json' } }
      assert.equal(await t.mw(plan, slotOf('claude')), plan)
      assert.match(t.logs.join('\n'), /tether-computer/)
      assert.equal(t.grants.length, 0)
    } finally { t.done() }
  })

  test('an inject that reads the config file gets the server (HTTP and stdio): the file exists before inject', async () => {
    for (const name of ['reader', 'readerstdio']) {
      const t = setup()
      try {
        const out = await t.mw(base(), slotOf(name))
        assert.ok(out.args.includes(`servers=${MCP_SERVER_NAME}`), name)
        assert.deepEqual(t.grants.map(g => g.slotId), ['abc123'])
      } finally { t.done() }
    }
  })

  test('a collision on a reading agent leaves no config nor key on disk, nothing granted', async () => {
    for (const name of ['reader', 'readerstdio']) {
      const t = setup()
      try {
        const plan = { ...base(), mcpServers: { [MCP_SERVER_NAME]: 'C:/other.json' } }
        assert.equal(await t.mw(plan, slotOf(name)), plan)
        assert.equal(existsSync(mcpFileOf(t.home, 'abc123')), false)
        assert.equal(existsSync(keyFileOf(t.home, 'abc123')), false)
        assert.equal(t.grants.length, 0)
      } finally { t.done() }
    }
  })

  test('a failed write: revoked, nothing left, the plan untouched; the log never carries the key', async () => {
    const t = setup({ failWrite: true })
    try {
      const plan = base()
      assert.equal(await t.mw(plan, slotOf('claude')), plan)
      assert.deepEqual(t.revoked, ['abc123'])
      assert.equal(existsSync(mcpFileOf(t.home, 'abc123')), false)
      assert.ok(!t.logs.join('\n').includes(KEY))
    } finally { t.done() }
  })

  test('the sweep spares the files of the agents adopted from the previous tetherd', async () => {
    const t = setup()
    try {
      mkdirSync(join(t.home, 'slots'), { recursive: true })
      for (const dir of [dirname(keyFileOf(t.home, 'x')), dirname(mcpFileOf(t.home, 'x'))]) mkdirSync(dir, { recursive: true })
      for (const id of ['alive', 'dead']) for (const f of [join(t.home, 'slots', `${id}.json`), keyFileOf(t.home, id), mcpFileOf(t.home, id)]) writeFileSync(f, '{}')
      await new Promise(r => setTimeout(r, 20)) // the files are older than the sweep
      assert.equal(await sweepStale(t.home, undefined, ['alive']), 2)
      assert.ok(existsSync(keyFileOf(t.home, 'alive')) && existsSync(mcpFileOf(t.home, 'alive')))
      assert.ok(!existsSync(keyFileOf(t.home, 'dead')) && !existsSync(mcpFileOf(t.home, 'dead')))
    } finally { t.done() }
  })

  test('release removes the key and the MCP file; the sweep removes only files of slots of this home', async () => {
    const t = setup()
    try {
      await t.mw(base(), slotOf('soul'))
      await releaseSlot(t.home, 'abc123')
      assert.equal(existsSync(mcpFileOf(t.home, 'abc123')), false)
      assert.equal(existsSync(keyFileOf(t.home, 'abc123')), false)
      // A file of no slot of this home is not ours to judge.
      await t.mw(base(), slotOf('soul', 'zzz999'))
      assert.equal(await sweepStale(t.home), 0)
      assert.ok(existsSync(mcpFileOf(t.home, 'zzz999')))
    } finally { t.done() }
  })
})

describe('computer: the profile decides', () => {
  const profiles = (ext: unknown) => ({ profiles: { get: (id: string) => (id === 'p1' ? { id: 'p1', name: 'P', agent: 'claude', args: [], ...(ext === undefined ? {} : { extensions: ext }) } : undefined) } }) as never
  test('only a profile with extensions.computer.serve === true serves', () => {
    assert.equal(serveFor(profiles({ computer: { serve: true } }), { profileId: 'p1' }), true)
    assert.equal(serveFor(profiles({ computer: { serve: false } }), { profileId: 'p1' }), false)
    assert.equal(serveFor(profiles({ browser: { serve: true } }), { profileId: 'p1' }), false)
    assert.equal(serveFor(profiles(undefined), { profileId: 'p1' }), false)
    assert.equal(serveFor(profiles({ computer: { serve: true } }), { profileId: 'gone' }), false)
    assert.equal(serveFor(profiles({ computer: { serve: true } }), {}), false)
  })
  test('the slot\'s own ext.computer.serve wins over the profile, a false too', () => {
    assert.equal(serveFor(profiles(undefined), { profileId: 'p1', ext: { computer: { serve: true } } }), true)
    assert.equal(serveFor(profiles({ computer: { serve: true } }), { profileId: 'p1', ext: { computer: { serve: false } } }), false)
    assert.equal(serveFor(profiles(undefined), { ext: { computer: { serve: true } } }), true)
    // not a boolean, or another extension's options: the profile decides
    assert.equal(serveFor(profiles({ computer: { serve: true } }), { profileId: 'p1', ext: { computer: { serve: 'no' } } }), true)
    assert.equal(serveFor(profiles({ computer: { serve: true } }), { profileId: 'p1', ext: { browser: { serve: false } } }), true)
  })
})

describe('computer: the tab emblem (emblemPanes)', () => {
  const prof = (id: string) => (id === 'on' ? { computer: { serve: true } } : undefined)
  test('slot true, or no slot option and a profile with it; never a pane-less agent', () => {
    const got = emblemPanes([
      { paneId: 'a', ext: { computer: { serve: true } } },
      { paneId: 'b', ext: { computer: { serve: false } }, profile: { id: 'on' } },
      { paneId: 'c', profile: { id: 'on' } },
      { paneId: 'd', profile: { id: 'off' } },
      { paneId: 'e' },
      { paneId: 'f', placed: false, ext: { computer: { serve: true } } },
    ], prof)
    assert.deepEqual([...got].sort(), ['a', 'c'])
  })
})
