// E2E of the browser handed to the agents (Tether Browser E8), in a PRIVATE tetherd (temp home, unique pipe, no window): a
// stand-in for the soul (TETHER_SOUL_CMD) records the command line it was launched with.
//   - `extensions.browser.serveToAgents` on (and `evaluate` on): the launch carries the bridge's --mcp-config and the
//     browser's, the key exists while the agent lives, its text is in no command line or log, the MCP file holds paths only,
//     and key and MCP file are gone when the agent exits;
//   - the old boolean `true` reads as `all`; absent / `perProfile` (the default): only a soul launched with a profile that
//     marks `extensions.browser.serve` gets it, an unmarked profile and a slot without profile do not; `all`: even without a profile;
//   - `off`: nobody, not even a marked profile. Nothing served: no --mcp-config of the browser, no key, no file, no `browser` folder.
// Run: node --test test/e2e/browser-agents.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENV_BROWSER_MCP_KEY, keyFileOf, mcpFileOf, MCP_SERVER_NAME } from '../../extensions/browser/agents.ts'
import { httpMcpConfigPathOf, mcpConfigPathOf } from '../../extensions/web-bridge/paths.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { pidAlive, SuiteDaemon } from './daemon-driver.ts'

// The --mcp-config files a launch carries, in order: the bridge (one file per slot), the browser when served, the tether's door (always).
const bridgeOf = (r: { home: string, slotId: string }): string => httpMcpConfigPathOf(r.home, r.slotId)
const doorOf = (r: { home: string, slotId: string }): string => join(r.home, 'door', 'mcp', `${r.slotId}.json`)

/** Every file below `dir`, relative and sorted; [] when the folder is missing. The daemon creates `<home>/browser` and `keys` at its start (empty, owner-only), so the folder says nothing: its files do. */
function filesUnder(dir: string, rel = ''): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? filesUnder(join(dir, d.name), join(rel, d.name)) : [join(rel, d.name)])).sort()
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
async function waitFor(cond: () => boolean, ms: number, what: string, diag?: () => string): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}${diag ? `\n${diag()}` : ''}`)
    await sleep(100)
  }
}

/** One tetherd, one soul slot launched with the stand-in; returns what the agent saw and what was on disk while it lived and after. */
async function run(settings: object | undefined, profile?: { marked: boolean } | 'none') {
  const base = mkdtempSync(join(tmpdir(), 'tether-bragent-'))
  const home = join(base, 'home'); mkdirSync(home)
  const work = join(base, 'work'); mkdirSync(work)
  const argvFile = join(base, 'argv.json')
  const stub = join(base, 'soul-stub.mjs')
  writeFileSync(stub, [
    "import { writeFileSync } from 'node:fs'",
    `writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))`,
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  if (settings) writeFileSync(join(home, 'settings.json'), JSON.stringify(settings))
  if (profile && profile !== 'none') {
    const p = { id: 'p1', name: 'P1', agent: 'soul', args: [], ...(profile.marked ? { extensions: { browser: { serve: true } } } : {}) }
    writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [p] }))
  }
  const previous = process.env.TETHER_SOUL_CMD
  process.env.TETHER_SOUL_CMD = `"${process.execPath}" "${stub}"`
  // The bridge's file is planted: the web-bridge setup rewrites it with the same content shape (or leaves it when its vendor is not whole), and either way the launch carries it.
  const bridgeFile = mcpConfigPathOf(home)
  mkdirSync(join(home, 'mcp'), { recursive: true })
  writeFileSync(bridgeFile, JSON.stringify({ mcpServers: { 'tether-bridge': { command: 'node', args: ['x'], env: {} } } }))
  const suite = new SuiteDaemon(home, `\\\\.\\pipe\\tether-bragent-${process.pid}-${Date.now()}`)
  let agent: Owned | undefined
  try {
    await suite.connect()
    const { slot } = await suite.client.request({ t: 'create', kind: 'soul', cwd: work, args: [], ...(profile && profile !== 'none' ? { profileId: 'p1' } : {}) })
    const slotId = slot!.slotId
    await suite.client.request({ t: 'attach', slotId, cols: 100, rows: 30 })
    const started = await suite.client.request({ t: 'start', slotId })
    agent = await claim(started.slot!.pid!, { cmdIncludes: stub, what: 'soul stub' })
    await waitFor(() => existsSync(argvFile), 20_000, 'the stub to record its command line', () => suite.log())
    const argv = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
    const flags = argv.flatMap((a, i) => (a === '--mcp-config' ? [argv[i + 1]!] : []))
    const during = {
      key: existsSync(keyFileOf(home, slotId)) ? readFileSync(keyFileOf(home, slotId), 'utf8').trim() : undefined,
      mcp: existsSync(mcpFileOf(home, slotId)) ? readFileSync(mcpFileOf(home, slotId), 'utf8') : undefined,
      browserFiles: filesUnder(join(home, 'browser')),
    }
    await suite.client.request({ t: 'stop', slotId })
    await waitFor(() => !pidAlive(agent!.pid), 20_000, 'the agent to exit', () => suite.log())
    await sleep(500) // the exit event reaches the extensions right after the process is gone
    const after = { key: existsSync(keyFileOf(home, slotId)), mcp: existsSync(mcpFileOf(home, slotId)) }
    return { home, slotId, argv, flags, bridgeFile, during, after, log: suite.log() }
  } finally {
    if (agent) await killOwned(agent)
    try { await suite.shutdown() } catch (e) { console.error(String(e)) }
    if (previous === undefined) delete process.env.TETHER_SOUL_CMD; else process.env.TETHER_SOUL_CMD = previous
    for (let i = 0; i < 10; i++) { try { rmSync(base, { recursive: true, force: true }); break } catch { await sleep(500) } }
  }
}

test('serveToAgents true (the old boolean, now all): the launch carries the bridge and the browser, the key lives with the agent and goes with it', { timeout: 180_000 }, async () => {
  const r = await run({ extensions: { browser: { serveToAgents: true, evaluate: true } } })
  assert.deepEqual(r.flags, [bridgeOf(r), mcpFileOf(r.home, r.slotId), doorOf(r)], 'three --mcp-config: the bridge, the browser, the door')
  assert.ok(r.during.key && /^[A-Za-z0-9_-]{32}$/.test(r.during.key), 'a 192-bit base64url key exists while the agent lives')
  const server = JSON.parse(r.during.mcp!).mcpServers[MCP_SERVER_NAME]
  // The browser reaches the agent over HTTP (an agent with mcp.http): the file names the slot's route and a bearer by env var, never the key.
  assert.equal(server.type, 'http')
  assert.match(server.url, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/mcp/${r.slotId}$`))
  assert.deepEqual(server.headers, { Authorization: `Bearer \${${ENV_BROWSER_MCP_KEY}}` })
  assert.ok(!r.during.mcp!.includes(r.during.key), 'the MCP file holds paths, not the key')
  assert.ok(!r.argv.join(' ').includes(r.during.key), 'the key is not on the command line')
  assert.ok(!r.log.includes(r.during.key), 'the key is not in tetherd.log')
  assert.equal(r.after.key, false, 'the key is gone when the agent exits')
  assert.equal(r.after.mcp, false, 'the MCP file is gone when the agent exits')
})

test('serveToAgents absent (perProfile): a slot without profile gets no browser flag, no key, no file, no folder', { timeout: 180_000 }, async () => {
  const r = await run(undefined)
  assert.deepEqual(r.flags, [bridgeOf(r), doorOf(r)], 'the bridge and the door, no browser')
  assert.equal(r.during.key, undefined)
  assert.equal(r.during.mcp, undefined)
  assert.deepEqual(r.during.browserFiles, [], 'no file of the browser on disk: no key, no MCP file (the gate is Electron main\'s, not running here)')
})

const NOTHING = (r: Awaited<ReturnType<typeof run>>): void => {
  assert.deepEqual(r.flags, [bridgeOf(r), doorOf(r)], 'the bridge and the door, no browser')
  assert.equal(r.during.key, undefined)
  assert.equal(r.during.mcp, undefined)
  assert.deepEqual(r.during.browserFiles, [])
}
const SERVED = (r: Awaited<ReturnType<typeof run>>): void => {
  assert.deepEqual(r.flags, [bridgeOf(r), mcpFileOf(r.home, r.slotId), doorOf(r)], 'the bridge, the browser, the door')
  assert.ok(r.during.key)
  assert.equal(r.after.key, false)
}

test('perProfile: a soul with a marked profile gets the browser', { timeout: 180_000 }, async () => {
  SERVED(await run({ extensions: { browser: { serveToAgents: 'perProfile' } } }, { marked: true }))
})

test('perProfile: a soul with an unmarked profile does not', { timeout: 180_000 }, async () => {
  NOTHING(await run({ extensions: { browser: { serveToAgents: 'perProfile' } } }, { marked: false }))
})

test('perProfile: a soul without profile does not', { timeout: 180_000 }, async () => {
  NOTHING(await run({ extensions: { browser: { serveToAgents: 'perProfile' } } }, 'none'))
})

test('all: a soul without profile gets the browser', { timeout: 180_000 }, async () => {
  SERVED(await run({ extensions: { browser: { serveToAgents: 'all' } } }, 'none'))
})

test('off: not even a marked profile', { timeout: 180_000 }, async () => {
  NOTHING(await run({ extensions: { browser: { serveToAgents: 'off' } } }, { marked: true }))
})
