// Agent CLI kit, MCP strategies: the same `{ mcpServers }` files reach a CLI as a repeated flag, as override args (Codex
// style) or merged into one config file of the slot's own; a server name taken by another file is refused in all three.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mcpConfigFlag, mcpOverrides, mcpSlotConfig, codexStyleApproval } from '../../src/agents/cli-kit/index.ts'
import { MCP_CONFIG_FLAG, McpNameCollisionError } from '../../src/agents/mcp.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import { ENV_HOME, ENV_SLOT } from '../../src/agents/types.ts'
import { withCodexMcpOverrides } from '../../src/agents/codex.ts'
import { createExecutor } from '../../src/exec/executor.ts'

const A = 'C:/h/mcp/a.json'
const B = 'C:/h/mcp/b.json'
const files: Record<string, unknown> = {
  [A]: { mcpServers: { alpha: { type: 'http', url: 'http://localhost:1/mcp', headers: { Authorization: 'Bearer ${K}' } } } },
  [B]: { mcpServers: { beta: { command: 'node', args: ['b.js'] } } },
}
const read = async (f: string) => JSON.stringify(files[f])
const base = (env: Record<string, string> = {}): LaunchPlan => ({ command: 'cli', args: ['--model', 'm'], cwd: '.', env })

describe('mcpConfigFlag', () => {
  test('default flag is the --mcp-config of claude/soul, repeated per file, last on the line', async () => {
    const m = mcpConfigFlag()
    const out = await m.inject(await m.inject(base(), A, ['alpha']), B, ['beta'])
    assert.deepEqual(out.args, ['--model', 'm', MCP_CONFIG_FLAG, A, MCP_CONFIG_FLAG, B])
    assert.deepEqual(out.mcpServers, { alpha: A, beta: B })
  })

  test('another flag, http passed through, collisions refused', async () => {
    const m = mcpConfigFlag('--mcp', { http: true })
    assert.equal(m.http, true)
    const one = await m.inject(base(), A, ['alpha'])
    assert.deepEqual(one.args.slice(-2), ['--mcp', A])
    assert.throws(() => m.inject(one, B, ['alpha']) as LaunchPlan, McpNameCollisionError)
  })
})

describe('mcpOverrides', () => {
  test('default rendering is exactly what codex does today', async () => {
    const kit = mcpOverrides({ read, declared: codexStyleApproval })
    const mine = await kit.inject(base(), A, ['alpha'])
    const codex = await withCodexMcpOverrides(base(), A, ['alpha'], read)
    assert.deepEqual(mine, codex)
  })

  test('own rendering; undeclared names are claimed too', async () => {
    const kit = mcpOverrides({ read, render: (n, s) => ['--server', `${n}=${s.url ?? s.command}`] })
    const out = await kit.inject(base(), B)
    assert.deepEqual(out.args.slice(-2), ['--server', 'beta=node'])
    assert.deepEqual(out.mcpServers, { beta: B })
    await assert.rejects(Promise.resolve(kit.inject(out, A, ['beta'])), McpNameCollisionError)
  })
})

describe('mcpSlotConfig', () => {
  const home = 'C:/th'
  const env = { [ENV_HOME]: home, [ENV_SLOT]: 's1' }
  const writes: Record<string, string> = {}
  const write = async (f: string, t: string) => { writes[f.replace(/\\/g, '/')] = t }
  const file = `${home}/mcp/whale/s1.json`

  test('flag: one file of the slot with every server so far, named once on the line', async () => {
    const m = mcpSlotConfig({ agent: 'whale', deliver: { flag: '--config' }, read, write })
    const one = await m.inject(base(env), A, ['alpha'])
    const two = await m.inject(one, B, ['beta'])
    assert.equal(two.args.filter((a) => a === '--config').length, 1)
    assert.equal(two.args.at(-1)!.replace(/\\/g, '/'), file)
    assert.deepEqual(Object.keys(JSON.parse(writes[file]!).mcpServers), ['alpha', 'beta'])
    assert.deepEqual(two.mcpServers, { alpha: A, beta: B })
    await assert.rejects(Promise.resolve(m.inject(two, B.replace('b', 'c'), ['beta'])), McpNameCollisionError)
  })

  test('env var and an own format (TOML-like render, ext)', async () => {
    const m = mcpSlotConfig({ agent: 'oc', deliver: { env: 'OPENCODE_CONFIG' }, ext: 'toml', read, write, render: (s) => Object.keys(s).map((n) => `[mcp_servers.${n}]`).join('\n') })
    const out = await m.inject(base(env), B)
    assert.equal(out.env.OPENCODE_CONFIG!.replace(/\\/g, '/'), `${home}/mcp/oc/s1.toml`)
    assert.deepEqual(out.args, base().args)
    assert.equal(writes[`${home}/mcp/oc/s1.toml`], '[mcp_servers.beta]')
  })

  test('a plan without TETHER_HOME / slot id is refused (nowhere to write)', async () => {
    const m = mcpSlotConfig({ agent: 'whale', deliver: { flag: '--config' }, read, write })
    await assert.rejects(Promise.resolve(m.inject(base(), A)), /TETHER_HOME/)
  })

  test('default read/write go through the executor and make the folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clikit-mcp-'))
    const src = join(dir, 'a.json')
    writeFileSync(src, JSON.stringify(files[A]))
    const m = mcpSlotConfig({ agent: 'whale', deliver: { flag: '--config' }, exec: createExecutor({ mode: 'inline' }) })
    const out = await m.inject(base({ [ENV_HOME]: dir, [ENV_SLOT]: 's9' }), src, ['alpha'])
    assert.equal(JSON.parse(readFileSync(out.args.at(-1)!, 'utf8')).mcpServers.alpha.url, 'http://localhost:1/mcp')
  })
})
