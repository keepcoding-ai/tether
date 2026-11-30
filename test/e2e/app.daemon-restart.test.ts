// E2E of the app surviving a tetherd restart from outside (a crash, `tether daemon restart`) WITHOUT being relaunched:
// hidden window, private home/pipe, real tetherd, an inert stand-in for the soul (TETHER_SOUL_CMD), CLAUDE* stripped.
// In both cases one agent tab is running, the tetherd is killed by PID, the main reconnects (spawning a new one) and
// reloads the page, and the NEW page learns the connection by itself (pull at boot): the connection shows the new pid and
// the tab is back. It used to stay on "Conectando ao serviço…" forever. What the agent does depends on what died:
//   1. tetherd AND tether-ptyd (the agent dies with its host): the boot relaunches it, resuming the SAME session. Only an
//      agent with a confirmed binding comes back by itself; one with no session is left for the person to start
//      (daemon.lifecycle-boot.test.ts, case 5).
//   2. only the tetherd: the agent lives on in tether-ptyd and is adopted, the same process, with no other launch.
// The stand-in writes each of its starts (pid and the session it resumes) down: 'running' alone may come from the ready fallback.
import { before, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { TetherEvent } from '../../src/core/event.ts'
import { slotEventsPath } from '../../src/core/paths.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, killOwned, stillOurs, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'

type Hooks = {
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  openSlot(slotId: string): Promise<void>
}
declare const window: { __tether: Hooks; __beforeRestart?: boolean; tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }> } }
declare const document: { querySelectorAll(selector: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
let pipes = 0

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
async function until(what: string, cond: () => Promise<boolean> | boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error(`timeout (${ms} ms): ${what}`); await sleep(100) }
}

/** One launch of the stand-in, as it wrote it down itself: `resumed` has the id after each `-r` (the other args are the MCP offers of the door and the extensions). */
interface Start { pid: number; resumed: string[] }

/** The stand-in of one test: it never ends nor reports a session, and appends each of its starts to `starts.ndjson` of the home. */
function fakeSoul(home: string): { cmd: string; starts(): Start[] } {
  const script = join(home, 'fake-soul.cjs')
  const log = join(home, 'starts.ndjson')
  writeFileSync(script, `require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, resumed: process.argv.filter((_, i, all) => all[i - 1] === '-r') }) + '\\n')\nsetInterval(() => {}, 1000)\n`)
  return {
    cmd: `"${process.execPath}" "${script}"`,
    starts: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Start) : []),
  }
}

/** The images a test home runs (each command line names the home), the ones that start others first. */
const HOME_IMAGES = ['tetherd.exe', 'tether-ptyd.exe', 'tether-procd.exe', 'tether-soul.exe', 'node.exe']

/**
 * Ends, by identity, whatever still runs for `home`, scanning until nothing is found: a run that failed half way may leave
 * a tetherd, a host or an agent the test never claimed. Returns what it could not end.
 */
async function endHome(home: string): Promise<string[]> {
  const end = Date.now() + 20_000
  for (;;) {
    let left: string[]
    try {
      const found = (await Promise.all(HOME_IMAGES.map(name => findProcesses({ name, cmdIncludes: home })))).flat()
      if (found.length === 0) return []
      for (const p of found) await killOwned(p, { tree: true })
      left = found.map(p => `${p.name} pid ${p.pid}`)
    } catch (e) {
      left = [`cannot scan or end the processes of ${home}: ${(e as Error).message}`]
    }
    if (Date.now() > end) return left
    await sleep(300)
  }
}

interface Scene {
  home: string
  page: Page
  slotId: string
  /** The running tetherd, its terminal-pane host and the agent in it, each claimed by identity. */
  daemon: Owned
  ptyd: Owned
  agent: Owned
  starts(): Start[]
  slot(): Promise<SlotState | undefined>
}

/**
 * The app with one agent tab running; `fell` kills what the case is about (the tetherd among it), the steps every case
 * shares are checked (reconnection, reloaded page, tab back, the app never relaunched), then `after` checks the agent.
 */
async function scenario(t: TestContext, fell: (s: Scene) => Promise<void>, after: (s: Scene) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'tether-dmrestart-'))
  const pipe = `\\\\.\\pipe\\tether-dmrestart-${process.pid}-${++pipes}`
  const soul = fakeSoul(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let leftovers: string[] = []
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    env.TETHER_SOUL_CMD = soul.cmd
    delete env.NODE_TEST_CONTEXT
    delete env.TETHER_CLAUDE_ARGS
    ptydEnv(env, undefined)
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(10_000)
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    const appPid = await app.evaluate(() => process.pid)
    const pid1 = (await page.evaluate(() => window.__tether.connection()))!.pid!
    const daemon = await claim(pid1, { cmdIncludes: daemonMain, what: 'tetherd' })
    daemons.push(daemon)

    // ---- one agent tab, running ----
    const slotId = await page.evaluate(async cwd => (await window.tether.request({ t: 'create', kind: 'soul', cwd, name: 'Sonda', start: true })).slot!.slotId, home)
    const slot = (): Promise<SlotState | undefined> => page.evaluate(id => window.__tether.slots().find(s => s.slotId === id), slotId)
    await until('the renderer knows the slot', async () => (await slot()) !== undefined)
    await page.evaluate(id => window.__tether.openSlot(id), slotId)
    await page.waitForFunction(() => document.querySelectorAll('.tether-tab').length === 1)
    await until('the agent runs', async () => (await slot())?.status === 'running', 20_000)
    await until('the agent to write its start down', () => soul.starts().length === 1)
    const agent = await claim((await slot())!.pid!, { cmdIncludes: home, what: 'agent' })
    assert.deepEqual(soul.starts(), [{ pid: agent.pid, resumed: [] }], 'launched once, with no session to resume')
    const hosts = await findProcesses({ name: 'tether-ptyd.exe', cmdIncludes: home })
    assert.equal(hosts.length, 1, 'the agent runs in the terminal-pane host of this home')
    await sleep(800) // let the debounced layout save land: the reloaded page restores from it
    const scene: Scene = { home, page, slotId, daemon, ptyd: hosts[0]!, agent, starts: soul.starts, slot }

    // ---- the tetherd dies from outside ----
    await page.evaluate(() => { window.__beforeRestart = true })
    await fell(scene)
    await until('the old tetherd to die', () => !pidAlive(pid1), 10_000)

    // ---- the app reconnects to a new tetherd and the reloaded page follows, with no relaunch ----
    await until('the reloaded page to see the new tetherd', async () => {
      try {
        const now = await page.evaluate(() => ({ pid: window.__tether.connection()?.pid, reloaded: window.__beforeRestart === undefined }))
        return now.reloaded && (now.pid ?? pid1) !== pid1
      } catch { return false } // mid-reload
    }, 40_000)
    const pid2 = (await page.evaluate(() => window.__tether.connection()))!.pid!
    assert.ok(pid2 !== pid1 && pidAlive(pid2), 'a new tetherd')
    daemons.push(await claim(pid2, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await page.waitForFunction(() => document.querySelectorAll('.tether-tab').length === 1, undefined, { timeout: 20_000 })
    await after(scene)
    assert.equal(await app.evaluate(() => process.pid), appPid, 'the app was never relaunched')
  } finally {
    // The app first: it would start another tetherd. No step may keep the next ones from running.
    if (app) await killElectron(app, root).catch((e: Error) => t.diagnostic(`app cleanup: ${e.message}`))
    for (const d of daemons) await killOwned(d, { tree: true }).catch((e: Error) => t.diagnostic(`tetherd cleanup: ${e.message}`))
    await stopPtyd(home).catch((e: Error) => t.diagnostic(`tether-ptyd cleanup: ${e.message}`))
    leftovers = await endHome(home)
    for (const l of leftovers) t.diagnostic(`left running: ${l}`)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
  assert.deepEqual(leftovers, [], 'nothing of the test home is left running')
}

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
})

test('app: tetherd and tether-ptyd down: the reloaded page follows the new tetherd and the agent resumes its session, no relaunch', { timeout: 180_000 }, async t => {
  const sessionId = 'sess-dmrestart'
  await scenario(t, async ({ home, page, slotId, slot, daemon, ptyd, agent }) => {
    // The agent reports its session (what its hook writes): only a confirmed binding is resumed at boot.
    const event: TetherEvent = { v: 1, ts: new Date().toISOString(), slotId, agent: 'soul', kind: 'start', source: 'startup', sessionId, cwd: home, resume: { cwd: home, args: ['-r', sessionId] } }
    appendFileSync(slotEventsPath(home, slotId), JSON.stringify(event) + '\n')
    await until('the binding to be confirmed', async () => {
      const b = (await slot())?.binding
      return b?.sessionId === sessionId && b.confirmed
    })
    assert.equal(await page.evaluate(() => window.__beforeRestart), true, 'still the first page')
    // The host first, with the agent in it: a new tetherd that came up before the host died would adopt the dying agent.
    assert.equal(await killOwned(ptyd, { tree: true }), 'killed', 'tether-ptyd killed by identity')
    await until('the first agent to die', () => !pidAlive(agent.pid))
    assert.equal(await killOwned(daemon), 'killed', 'tetherd killed by identity')
  }, async ({ slot, agent, starts }) => {
    await until('the agent to be launched again', () => starts().length > 1, 30_000)
    await until('the agent runs again', async () => (await slot())?.status === 'running', 30_000)
    const now = (await slot())!
    assert.notEqual(now.pid, agent.pid, 'a new process')
    assert.deepEqual(starts().slice(1), [{ pid: now.pid, resumed: [sessionId] }], 'relaunched once, resuming the same session')
    assert.equal(now.binding?.sessionId, sessionId, 'the slot is still bound to that session')
  })
})

test('app: only the tetherd down: the reloaded page follows the new tetherd and the same agent process is adopted, no relaunch', { timeout: 180_000 }, async t => {
  await scenario(t, async ({ daemon, ptyd, agent }) => {
    // Its identity alone (pid and creation time, what the kill checks): given its command line too, killOwned would find the
    // test home there and end the tether-ptyd with it, and here the host must survive.
    assert.equal(await killOwned({ pid: daemon.pid, created: daemon.created }), 'killed', 'tetherd killed by identity')
    assert.ok(await stillOurs(ptyd), 'the terminal-pane host survives the tetherd')
    assert.ok(await stillOurs(agent), 'and so does the agent')
  }, async ({ slot, ptyd, agent, starts }) => {
    await until('the agent runs again', async () => (await slot())?.status === 'running', 30_000)
    await sleep(2_000) // time for a launch that must not happen
    const now = (await slot())!
    assert.equal(now.status, 'running', 'still running')
    assert.equal(now.pid, agent.pid, 'the same pid')
    assert.ok(await stillOurs(agent), 'and the same process')
    assert.ok(await stillOurs(ptyd), 'in the same terminal-pane host')
    assert.deepEqual(starts(), [{ pid: agent.pid, resumed: [] }], 'never launched again')
  })
})
