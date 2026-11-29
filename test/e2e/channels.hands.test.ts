// A hands guide in a channel with no MCP: the daemon types the line with its header (`[tether · channels · #room · de <who> (<role>) · <id>]`,
// the terminal path of door/delivery.ts, with the typing the hands contribution declares) and the guide answers in the channel through the CLI its
// pane's environment names (`node "$TETHER_CLI" channels say`). The fake client is test/fixtures/hands/hands.cjs (no LLM, no server), found through
// TETHER_HANDS_CMD. A PRIVATE tetherd (own home, pipe and pane host); the real `hands`, ~/.hands and the person's tether are never touched.
// Run alone: node --test test/e2e/channels.hands.test.ts
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { HostClient } from '../../src/procd/client.ts'
import { claim, killOwned } from '../kill.ts'
import { Screen } from './harness.ts'
import { pidAlive } from './daemon-driver.ts'

const MAIN = resolve(import.meta.dirname, '../../src/daemon/main.ts')
const FAKE_HANDS = resolve(import.meta.dirname, '../fixtures/hands/hands.cjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The environment of the test daemon (and so of its agents): no CLAUDE*, no TETHER_* and no NODE_TEST_CONTEXT of where this test runs. */
function cleanDaemonEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^CLAUDE/i.test(k) || /^TETHER_/i.test(k) || /^HANDS_/i.test(k) || k === 'NODE_TEST_CONTEXT') continue
    env[k] = v
  }
  return Object.assign(env, extra)
}

interface HistLine { kind: string; seq: number; from: { id: string; name?: string }; body?: string }

const roots: string[] = []
const seen = new Set<number>()
let client: DaemonClient | undefined
let app: DaemonClient | undefined
let ptydPipe = ''
let home = ''
after(async () => {
  try { app?.close() } catch { /* gone */ }
  try { await client?.request({ t: 'shutdown' }) } catch { /* gone */ }
  try { client?.close() } catch { /* gone */ }
  const host = ptydPipe ? await HostClient.ping(ptydPipe, home).catch(() => undefined) : undefined
  if (host) seen.add(host.pid)
  for (const end = Date.now() + 15_000; [...seen].some(pidAlive) && Date.now() < end; await sleep(200));
  for (const pid of [...seen].reverse()) {
    if (!pidAlive(pid)) continue
    const owned = await claim(pid, { what: 'channels hands e2e process' }).catch(() => undefined)
    if (owned) await killOwned(owned, { tree: true })
  }
  for (const dir of roots) for (let i = 0; i < 5; i++) { try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) } }
})

test('hands in a channel without MCP: the line is typed with its header and the guide answers through the CLI', { timeout: 240_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tether-chands-'))
  roots.push(root)
  home = join(root, 'home')
  const work = join(root, 'work')
  mkdirSync(home); mkdirSync(work)
  const id = randomBytes(4).toString('hex')
  const BS = String.fromCharCode(92)
  const winPipe = (n: string): string => [BS, BS, '.', BS, 'pipe', BS, n].join('')
  const pipe = process.platform === 'win32' ? winPipe(`tether-chands-${id}`) : join(home, 'd.sock')
  ptydPipe = process.platform === 'win32' ? winPipe(`tether-chands-ptyd-${id}`) : join(home, 'ptyd.sock')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['web-bridge', 'browser', 'conductor-claude'] } }))

  const env = cleanDaemonEnv({ TETHER_PANEL_HOST: '1', TETHER_PTYD_PIPE: ptydPipe, TETHER_HANDS_CMD: `"${process.execPath}" "${FAKE_HANDS}"` })
  client = await DaemonClient.connect({ home, pipe, client: 'test', mainPath: MAIN, env, startTimeoutMs: 45_000 })
  seen.add(client.hello.pid)
  await claim(client.hello.pid, { cmdIncludes: MAIN, what: 'tetherd (channels hands)' })
  const screens = new Map<string, Screen>()
  client.on('data', (slotId: string, data: string) => {
    const screen = screens.get(slotId) ?? new Screen(120, 40)
    screens.set(slotId, screen)
    screen.write(data)
  })
  app = await DaemonClient.open(pipe, 'app', { home })
  const ask = async <T = any>(name: string, args?: unknown): Promise<T> =>
    (await app!.request({ t: 'ext-request', ext: 'channels', name, ...(args !== undefined ? { args } : {}) })).result as T
  const state = async (slotId: string): Promise<SlotState | undefined> => ((await client!.request({ t: 'list' })).slots ?? []).find((s) => s.slotId === slotId)
  const waitFor = async <T>(what: string, fn: () => Promise<T | undefined | false> | T | undefined | false, timeout = 60_000): Promise<T> => {
    const deadline = Date.now() + timeout
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > deadline) {
        const log = existsSync(join(home, 'tetherd.log')) ? readFileSync(join(home, 'tetherd.log'), 'utf8').slice(-2000) : ''
        throw new Error(`timeout waiting for ${what}\n--- screens ---\n${[...screens.values()].map((s) => s.text()).join('\n')}\n--- daemon log ---\n${log}`)
      }
      await sleep(250)
    }
  }

  const slot = (await client.request({ t: 'create', kind: 'hands', cwd: work, name: 'Maos', start: true })).slot!.slotId
  await client.request({ t: 'attach', slotId: slot, cols: 120, rows: 40 })
  await waitFor('the fake hands runs and reported its start', async () => {
    const s = await state(slot)
    if (s?.pid) seen.add(s.pid)
    return s?.status === 'running' && s.binding?.sessionId?.startsWith('fake-hands-') === true
  })

  // The guide is delivered to by the terminal only while an agent holds its pane: a desk of an owner (a plain shell slot) holds it, as for-agents reconciles.
  const owner = (await client.request({ t: 'create', kind: 'shell', cwd: work, name: 'dono', start: true })).slot!.slotId
  await waitFor('the owner runs', async () => { const s = await state(owner); if (s?.pid) seen.add(s.pid); return s?.status === 'running' })
  const desk = (did: string, panes: string[], kind: 'queue' | 'system' = 'queue') => ({ id: did, name: did, kind, panes: panes.map((p) => ({ id: p, type: 'terminal' })) })
  await client.request({ t: 'desk-map', map: { desks: [desk('cena', [slot]), desk('casa', [owner]), desk('sistema', [], 'system')], drawer: [] } } as never)
  const since = new Date().toISOString()
  for (const [kind, objectId] of [['desk', 'cena'], ['pane', owner]] as const) {
    await client.request({ t: 'object-set', ext: 'for-agents', kind, objectId, key: 'owner', value: { owner, since, givenBy: 'user' } })
  }
  await waitFor('the pane is held', async () => (await state(slot) as { held?: unknown } | undefined)?.held)

  const { channel } = await ask('create', { name: 'sala-maos', title: 'Sala das maos' })
  const CH: string = channel.id
  await ask('join', { channel: CH, agent: slot })
  await waitFor('the entry notice is typed on the pane', async () => /tether · channels/.test((screens.get(slot)?.text() ?? '').replace(/\s+/g, ' ')))

  const handsLines = async (): Promise<HistLine[]> => ((await ask('history', { channel: CH })).lines as HistLine[]).filter((l) => l.kind === 'message' && l.from.id === slot)
  const before = (await handsLines()).length
  await waitFor('the guide is quiet again', async () => (await state(slot))?.turn !== 'busy')
  await ask('say', { channel: CH, text: 'PING da pessoa' })
  const line = await waitFor('a line of the hands in the channel', async () => { const l = await handsLines(); return l.length > before ? l[l.length - 1] : undefined }, 90_000)
  assert.match(line.body ?? '', /^PONG sala-maos /, 'the guide read the header (room, who) and answered through the CLI')
  assert.match((screens.get(slot)?.text() ?? '').replace(/\s+/g, ' '), /SAID 0/, 'the CLI call of the guide succeeded')
})
