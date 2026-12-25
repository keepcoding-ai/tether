// The first flight of a being: the REAL app and its own tetherd (own home, pipe and preferences, hidden window) and the reference
// client (clients/being/). A being registered before the daemon starts connects, the window is closed to the tray, the being
// makes a desk and opens a REAL agent (Claude Code, haiku) in it, is told that the agent finished, and the window opened again
// shows the desk with the pane. Each step and each event is printed with its time; the being's key never is.
// Skipped unless BEING_FLIGHT=1 (it uses the real model). Run alone, with TETHER_* unset:
//   BEING_FLIGHT=1 node --test test/e2e/app.being-flight.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { BeingRegistry } from '../../src/daemon/beings/registry.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { pidAlive } from './daemon-driver.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { pid: number } | undefined
  layout(): { desks: { id: string; name?: string }[] }
  deskOf(id: string): string | undefined
}
declare const window: { __tether: Hooks; __samePage?: boolean }
type G = { __tetherTray: { windowOpen(): boolean; open(): Promise<void> } }

type BeingEvent = { id: string; at: string; kind: string; origin: string; target?: { kind: string; id: string }; body?: string; data?: unknown }
type ToolResult = { content?: { type: string; text?: string }[]; structuredContent?: any; isError?: boolean }
type Client = { start(): Promise<unknown>; stop(): void; listTools(): Promise<{ name: string; inputSchema: unknown }[]>; call(name: string, args?: unknown): Promise<ToolResult> }
type Module = { BeingClient: new (o: Record<string, unknown>) => Client; fileCursorStore(path: string): unknown }
// By URL: the client is plain JavaScript, with no types of its own.
const { BeingClient, fileCursorStore } = await import(new URL('../../clients/being/being-client.mjs', import.meta.url).href) as Module

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const REAL = process.env.BEING_FLIGHT === '1'

/** The tools the flight uses, found by name among the ones the server offers to beings. */
const DESK_TOOL = /^desks_create$/
const OPEN_TOOL = /^agents_open$/

/** A verb's data: structured when the tool declares an output schema, else the JSON of the last text block. */
const dataOf = (r: ToolResult): any => r.structuredContent ?? JSON.parse(r.content?.at(-1)?.text ?? 'null')

const t0 = Date.now()
const say = (line: string): void => console.log(`# ${new Date().toISOString().slice(11, 23)} +${((Date.now() - t0) / 1000).toFixed(1)}s ${line}`)

async function until<T>(what: string, ms: number, get: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  for (const end = Date.now() + ms; ; await sleep(250)) {
    const got = await get()
    if (got) return got
    if (Date.now() > end) assert.fail(`timed out: ${what}`)
  }
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !/^CLAUDE/i.test(k) && !/^TETHER_/i.test(k)) env[k] = v
  Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_TRAY: '1' })
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('the first flight: with the window closed, a being makes a desk, opens an agent in it and is told that it finished', { skip: REAL ? false : 'BEING_FLIGHT=1 not set (uses the real model)', timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-being-flight-work-')) // outside the house: no CLAUDE.md up the tree
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ trayNoticeShown: true })) // no first-close notice in the way
  const pipe = uniquePipe(home)
  const { being, keyPath } = await new BeingRegistry(home, say).add('Voo')
  say(`being registered: ${being.id}`)

  const events: BeingEvent[] = []
  const client = new BeingClient({
    endpointFile: join(home, 'beings', 'endpoint.json'),
    keyFile: keyPath,
    cursorStore: fileCursorStore(join(home, 'being-cursor')),
    onEvent: async (e: BeingEvent) => { events.push(e); say(`event ${JSON.stringify(e)}`) },
    onGap: async (g: unknown) => say(`gap ${JSON.stringify(g)}`),
    onReplaced: () => say('replaced'),
    onState: (s: string, reason?: string) => say(`client ${s}${reason ? `: ${reason}` : ''}`),
  })
  const tool = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    say(`call ${name} ${JSON.stringify(args)}`)
    const r = await client.call(name, args)
    const text = r.content?.map(c => c.text ?? '').join('\n') ?? ''
    say(`answer ${name}: ${text}`)
    assert.ok(!r.isError, `${name}: ${text}`)
    return r
  }

  const daemons: Owned[] = []
  const seenPids = new Set<number>()
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let failure: unknown
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    seenPids.add(pid)
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
    say('app and tetherd up')

    await Promise.race([client.start(), sleep(30_000).then(() => assert.fail('the being did not connect in 30 s'))])
    say('being connected')
    const tools = await client.listTools()
    say(`tools: ${tools.map(t => t.name).join(', ')}`)
    const named = (re: RegExp): string => {
      const found = tools.find(t => re.test(t.name))
      assert.ok(found, `no tool matches ${re}: ${JSON.stringify(tools)}`)
      return found.name
    }

    // ---- close to the tray ----
    await page.evaluate(() => { window.__samePage = true })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close() })
    const open = (): Promise<boolean> => app!.evaluate(() => (globalThis as unknown as G).__tetherTray.windowOpen())
    await until('the window closed to the tray', 5000, async () => !await open())
    say('window closed')

    // ---- the desk and the agent ----
    const made = await tool(named(DESK_TOOL), {})
    const deskId: string = dataOf(made)?.desk?.id
    assert.ok(deskId, 'the desk tool answered the desk')
    const opened = await tool(named(OPEN_TOOL), { kind: 'claude', model: 'haiku', desk: deskId, cwd: work, brief: 'Responda só com a palavra pronto, sem usar ferramenta.' })
    const paneId: string = dataOf(opened)?.pane
    assert.ok(paneId, 'the open tool answered the pane')
    const state = await until('the agent process', 60_000, async () => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === paneId && s.pid))
    seenPids.add((state as SlotState).pid!)
    say(`agent running in pane ${paneId}`)

    const done = await until('the notice "terminou" of the pane', 6 * 60_000, () => events.find(e => e.body?.startsWith('terminou') && JSON.stringify(e).includes(paneId)))
    say(`told that the pane finished (event ${done.id})`)
    assert.equal(await open(), false, 'the window stayed closed')

    // ---- open again ----
    await app.evaluate(() => (globalThis as unknown as G).__tetherTray.open())
    assert.equal(await open(), true)
    assert.equal(await page.evaluate(() => window.__samePage), true, 'the renderer was never destroyed')
    await page.waitForFunction(([p, d]) => window.__tether.deskOf(p) === d, [paneId, deskId] as const)
    assert.ok(await page.evaluate(d => window.__tether.layout().desks.some(x => x.id === d), deskId), 'the desk is in the window')
    say('window open: the desk and its pane are there')
  } catch (e) {
    failure = e
    throw e
  } finally {
    client.stop()
    try {
      if (watcher) {
        for (const s of (await watcher.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots ?? []) {
          if (s.pid) { seenPids.add(s.pid); await watcher.request({ t: 'stop', slotId: s.slotId }).catch(() => undefined) }
        }
        for (const stop = Date.now() + 40_000; Date.now() < stop; await sleep(250)) {
          if ((await watcher.request({ t: 'list' }).catch(() => ({ slots: [] as SlotState[] }))).slots?.every((s: SlotState) => !s.pid)) break
        }
      }
    } catch { /* daemon gone */ }
    try { watcher?.close() } catch { /* gone */ }
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      if (await killOwned(d, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    await killTestPtyd(home).catch(() => [])
    const left: string[] = []
    for (const name of ['node.exe', 'claude.exe', 'tether-ptyd.exe', 'tetherd.exe', 'electron.exe', 'powershell.exe', 'cmd.exe']) {
      for (const p of await findProcesses({ name, cmdIncludes: home }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
    }
    for (const pid of seenPids) if (pidAlive(pid)) left.push(`pid ${pid} still alive`)
    say(`processes of the test home left: ${left.length === 0 ? 'none' : left.join(', ')}`)
    if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
    if (!failure) assert.deepEqual(left, [], 'no process of the test home was left')
  }
})
