// The openclaw extension: one background process recipe (the OpenClaw Gateway, in the foreground, its state in the tether's home,
// a 24 h lease with a reason, no secret anywhere), the doctor's checks with the binary absent (as on a machine without it) and
// present, and its place in the catalog, the indexes and the product's list. No agent, no new tab.
import '../../src/doctor.ts'
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { activate, checkOpenclawNode, checkOpenclawToken, nodeFitsOpenclaw, NODE_CHECK, openclawChecks, openclawInstallHint } from '../../extensions/openclaw/daemon.ts'
import { GATEWAY_RECIPE, manifest } from '../../extensions/openclaw/manifest.ts'
import { extensions as daemonIndex } from '../../extensions/index.daemon.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { fillProcRecipe, procRecipeProblems } from '../../app/renderer/proc-recipes.ts'
import { looksSecretName, looksSecretValue } from '../../src/core/redact-args.ts'
import type { CliCommand, CliResolveSpec } from '../../src/agents/cli-kit/index.ts'

describe('openclaw: the recipe', () => {
  test('gateway in the foreground on ${port}, its state in the tether home, a 24 h lease with a reason', () => {
    assert.deepEqual(manifest.contributes?.procRecipes, [GATEWAY_RECIPE])
    assert.equal(GATEWAY_RECIPE.label, 'OpenClaw Gateway')
    assert.equal(GATEWAY_RECIPE.command, 'openclaw')
    assert.deepEqual(GATEWAY_RECIPE.args, ['gateway', '--port', '${port}'])
    assert.ok(!GATEWAY_RECIPE.args.includes('install'), 'never `gateway install`')
    assert.deepEqual(GATEWAY_RECIPE.env, { OPENCLAW_STATE_DIR: '${home}/openclaw/state' })
    assert.equal(GATEWAY_RECIPE.lease.duration, '24h')
    assert.ok(GATEWAY_RECIPE.lease.reason.trim().length > 0)
    assert.deepEqual(procRecipeProblems('openclaw', [GATEWAY_RECIPE]), [])
    const f = fillProcRecipe(GATEWAY_RECIPE, { home: 'C:\\Users\\p\\.tether', port: 18790 })
    assert.deepEqual(f.args, ['gateway', '--port', '18790'])
    assert.equal(f.env.OPENCLAW_STATE_DIR, 'C:\\Users\\p\\.tether/openclaw/state')
    assert.deepEqual(f.ports, [18790])
  })

  test('no secret: no token-looking name or value in args or env', () => {
    const r = GATEWAY_RECIPE
    for (const [k, v] of Object.entries(r.env ?? {})) {
      assert.ok(!looksSecretName(k), k)
      assert.ok(!looksSecretValue(v), k)
      assert.ok(!/TOKEN|PASSWORD|SECRET|KEY/i.test(k), k)
    }
    for (const a of [r.command, ...r.args]) assert.ok(!/token|password|secret/i.test(a), a)
  })
})

describe('openclaw: the doctor', () => {
  const absent = async (s: CliResolveSpec): Promise<CliCommand> =>
    s.name === 'node' ? { command: 'C:\\node\\node.exe', prefix: [], found: true, via: 'binary' } : { command: s.name, prefix: [], found: false, via: 'none' }

  test('binary absent: AVISO with the official install; Node checked on PATH; the token rule said', async () => {
    const ran: string[] = []
    const [install, node, token] = openclawChecks({ resolve: absent, run: (cmd, args) => { ran.push(`${cmd} ${args.join(' ')}`); return 'v24.22.1' } }, 'win32')
    const i = await install!()
    assert.equal(i.level, 'AVISO')
    assert.equal(i.name, 'OpenClaw')
    assert.match(i.hint ?? '', /iwr -useb https:\/\/openclaw\.ai\/install\.ps1 \| iex/)
    const n = await node!()
    assert.deepEqual([n.level, n.name], ['OK', NODE_CHECK])
    assert.match(n.detail, /24\.22\.1/)
    assert.deepEqual(ran, ['C:\\node\\node.exe --version'], 'openclaw itself never ran')
    const t = await token!()
    assert.equal(t.level, 'OK')
    assert.match(t.detail, /OPENCLAW_GATEWAY_TOKEN/)
    assert.deepEqual(t, checkOpenclawToken())
  })

  test('installed through the npm shim: its version, and the shim\'s own node checked', async () => {
    const shim = async (s: CliResolveSpec): Promise<CliCommand> =>
      s.name === 'openclaw' ? { command: 'C:\\n\\node.exe', prefix: ['C:\\n\\node_modules\\openclaw\\openclaw.mjs'], found: true, via: 'npm-shim' } : { command: 'node', prefix: [], found: false, via: 'none' }
    const ran: string[] = []
    const run = (cmd: string, args: string[]): string => { ran.push(`${cmd} ${args.join(' ')}`); return args.length > 1 ? 'OpenClaw 2026.12.1' : 'v24.10.0' }
    const [install, node] = openclawChecks({ resolve: shim, run }, 'win32')
    assert.equal((await install!()).level, 'OK')
    const n = await node!()
    assert.equal(n.level, 'AVISO', 'Node 24.10 is under 24.16')
    assert.ok(ran.includes('C:\\n\\node.exe --version'))
  })

  test('the Node range: >=24.16.0 <25 || >=26.1.0', () => {
    for (const v of ['24.16.0', 'v24.22.1', '26.1.0', '27.0.0']) assert.ok(nodeFitsOpenclaw(v), v)
    for (const v of ['24.15.9', '25.3.0', '26.0.5', '22.11.0', 'x']) assert.ok(!nodeFitsOpenclaw(v), v)
    assert.equal(checkOpenclawNode({ level: 'AVISO', name: 'node', detail: 'não encontrado no PATH' }).level, 'AVISO')
    assert.match(openclawInstallHint('linux'), /curl -fsSL https:\/\/openclaw\.ai\/install\.sh \| bash/)
  })
})

describe('openclaw: registration', () => {
  test('activate registers the three doctor checks and nothing else', () => {
    let checks = 0
    const api = { doctor: { register: () => { checks++; return { dispose() {} } } } }
    const out = activate(api as unknown as Parameters<typeof activate>[0])
    assert.equal(checks, 3)
    assert.equal(out.length, 3)
  })

  test('in the catalog, the daemon index and the product\'s defaults; no agent, no pane type, no chooser item', () => {
    assert.ok(manifests.includes(manifest))
    assert.ok(daemonIndex.some(e => e.manifest === manifest))
    assert.deepEqual(manifest.hosts, ['renderer', 'daemon'])
    assert.ok(!PRODUCT_EXTENSIONS.default.includes('openclaw'))
    assert.equal(manifest.contributes?.paneTypes, undefined)
    assert.equal(manifest.contributes?.chooser, undefined)
  })
})
