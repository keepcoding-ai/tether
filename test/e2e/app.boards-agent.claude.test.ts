// E2E of the boards with a REAL AI agent (Claude Code, haiku) in the REAL app (own home, pipe and tetherd, hidden window, extensions
// `issues` and `boards` on). Nobody briefs the agent beyond the person's sentence: it gets only what tether gives a real agent (the
// `tether` MCP door, the skills plugin: the skill `board`). One round:
//   the person says "cria um quadro de tarefas para esta mesa na prancheta de mesa";
//   asserts: a board exists (made by the agent's verb) and a board pane sits in the DESK pad of that agent's desk.
// Skipped unless BOARDS_AGENT_CLAUDE=1 (it uses the real model). Evidence on failure: the agent's screen and tool calls, in the output.
// Run alone: BOARDS_AGENT_CLAUDE=1 node --test test/e2e/app.boards-agent.claude.test.ts   (TETHER_* unset; one E2E at a time)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { findTranscript } from '../../src/agents/claude-sync.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, killOwned, killTestPtyd, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { pidAlive } from './daemon-driver.ts'
import { killElectron } from './electron.ts'
import { Screen } from './harness.ts'

type Hooks = { panelIds(): string[]; connection(): { pid: number } | undefined; profiles(): unknown[]; desks(): { id: string; panes: string[] }[]; padFrames(): { pad: string; desk?: string; panes: string[]; shown: boolean }[] }
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const PROMPT = 'cria um quadro de tarefas para esta mesa na prancheta de mesa'
/** The permissions a person gives this agent in a normal session: the tether door, its skills and the CLI that opens the link. */
const AGENT_ARGS = ['--model', 'haiku', '--allowedTools', 'mcp__tether,Skill,Read,Bash(node:*)']
const REAL = process.env.BOARDS_AGENT_CLAUDE === '1'

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !/^CLAUDE/i.test(k) && !/^TETHER_/i.test(k)) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page, errors }
}

test('board with a real agent: "cria um quadro de tarefas para esta mesa na prancheta de mesa" makes a board and opens it in the desk pad of the agent\'s desk', { skip: REAL ? false : 'BOARDS_AGENT_CLAUDE=1 not set (uses the real model)', timeout: 900_000 }, async () => {
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-boards-agent-claude-work-')) // outside the house: no CLAUDE.md up the tree
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues', 'boards'] } }))
  writeFileSync(join(home, 'profiles.json'), JSON.stringify({ v: 1, profiles: [{ id: 'claude-haiku', name: 'Claude haiku', agent: 'claude', args: AGENT_ARGS }] }))
  const pipe = uniquePipe(home)
  const daemons: Owned[] = []
  const seenPids = new Set<number>()
  let app: ElectronApplication | undefined
  let watcher: DaemonClient | undefined
  let screenOf: (() => Promise<string>) | undefined
  let slotId = ''
  let failure: unknown
  let page!: Page
  let errors: string[] = []
  const stateOf = async (): Promise<SlotState | undefined> => (await watcher!.request({ t: 'list' })).slots?.find((s: SlotState) => s.slotId === slotId)
  try {
    ;({ app, page, errors } = await launch(home, pipe))
    const pid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(pid, 'the app has its own tetherd')
    daemons.push(await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    seenPids.add(pid)
    await page.waitForFunction(() => window.__tether.profiles().length >= 2)
    await page.waitForFunction(() => typeof (window.__tether as any).ext?.boards?.boardPlaces === 'function')

    // ---- the agent's tab, opened by the app's own dialog; the trust dialog answered as the person would ----
    const before = await page.evaluate(() => window.__tether.panelIds())
    await page.click('#btn-new')
    await page.waitForSelector('#dlg-new[open]')
    await page.fill('#dlg-new .ch-path-input', work)
    await page.click('#dlg-new .ch-item[data-id="claude-haiku"]')
    await page.click('#dlg-new .btn.primary.go')
    await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
    await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
    slotId = (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
    watcher = await DaemonClient.connect({ home, pipe, client: 'test', spawn: false })
    for (let i = 0; i < 120 && !(await stateOf())?.pid; i++) await sleep(500)
    const first = await stateOf()
    assert.ok(first?.pid, `the agent did not start: slot ${slotId} state ${JSON.stringify(first)}; see the daemon log in ${home}`)
    seenPids.add(first.pid)
    screenOf = async (): Promise<string> => {
      const r = (await watcher!.request({ t: 'read-screen', slotId })).screen
      if (!r) return ''
      const sc = new Screen(r.cols, r.rows)
      sc.write(r.data)
      return sc.text()
    }
    let trustAnswered = false
    for (let quiet = 0, tries = 0; quiet < 4; await sleep(700)) {
      if (++tries > 260) throw new Error(`the agent did not reach its prompt in 3 min; screen:\n${await screenOf()}`)
      const text = await screenOf()
      if (/trust this folder/i.test(text)) {
        quiet = 0
        if (/^\s*❯\s*Yes, I trust/m.test(text)) { if (!trustAnswered || tries % 4 === 0) { watcher.input(slotId, '\r'); trustAnswered = true } } else watcher.input(slotId, '\x1b[B')
        continue
      }
      quiet = /^❯/m.test(text) && !(await stateOf())?.turn ? quiet + 1 : 0
    }
    const deskOfAgent = await page.evaluate((s: string) => window.__tether.desks().find(d => d.panes.includes(s))?.id, slotId)
    assert.ok(deskOfAgent, 'the agent pane lives in a desk')

    // ---- one round: the person's sentence ----
    watcher.input(slotId, PROMPT)
    await sleep(300)
    watcher.input(slotId, '\r')
    const ask = async (name: string, args: unknown): Promise<any> => (await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'boards', name: n, args: a }), [name, args] as const))?.result
    const boardsNow = async (): Promise<{ id: string }[]> => ((await ask('list', {}))?.boards ?? []) as { id: string }[]
    const inDeskPad = (): Promise<string | undefined> => page.evaluate(d => window.__tether.padFrames().find(f => f.desk === d && f.panes.some(p => p.startsWith('board:')))?.panes.find(p => p.startsWith('board:')), deskOfAgent)
    const end = Date.now() + 6 * 60_000
    let made: { id: string }[] = [], pane: string | undefined
    for (; Date.now() < end; await sleep(2000)) {
      made = await boardsNow()
      pane = await inDeskPad()
      if (made.length > 0 && pane) break
    }
    assert.ok(made.length > 0, `the agent made a board; its screen:\n${await screenOf()}`)
    assert.ok(pane, `a board pane sits in the desk pad of the agent's desk (${deskOfAgent}); pads: ${JSON.stringify(await page.evaluate(() => window.__tether.padFrames()))}`)
    const deskPad = (await page.evaluate(() => window.__tether.padFrames())).find(f => f.desk === deskOfAgent && f.panes.includes(pane!))
    assert.ok(deskPad?.shown, `the person asked, so the desk pad is brought to the front (--front); pads: ${JSON.stringify(await page.evaluate(() => window.__tether.padFrames()))}`)
    assert.ok(made.some(b => pane === `board:${b.id}`), `the pane is one of the boards the agent made (${pane}; boards ${made.map(b => b.id).join(', ')})`)
    assert.ok(!(await page.evaluate(() => window.__tether.panelIds())).some(p => p.startsWith('board:')), 'not a tab')
    const st = await stateOf()
    if (st?.binding) {
      const file = findTranscript({ sessionId: st.binding.sessionId, cwd: st.binding.cwd })
      assert.ok(file && existsSync(file), 'the agent transcript was found')
      assert.match(readFileSync(file, 'utf8'), /boards_create|boards create/, 'the agent made the board through the verb')
    }
    assert.deepEqual(errors, [], 'no error in the console')
  } catch (e) {
    failure = e
    throw e
  } finally {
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
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    await killTestPtyd(home).catch(() => [])
    const left: string[] = []
    for (const name of ['node.exe', 'claude.exe', 'tether-ptyd.exe', 'tetherd.exe', 'electron.exe', 'powershell.exe', 'cmd.exe']) {
      for (const p of await findProcesses({ name, cmdIncludes: home }).catch(() => [])) { left.push(`${p.name} ${p.pid}`); await killOwned(p, { tree: true }).catch(() => undefined) }
    }
    for (const pid of seenPids) if (pidAlive(pid)) left.push(`pid ${pid} still alive`)
    console.log(`# processes of the test home left: ${left.length === 0 ? 'none' : left.join(', ')}`)
    if (existsSync(home)) await removeHome(home).catch(() => {})
    if (existsSync(work)) await removeHome(work).catch(() => {})
    if (!failure) assert.deepEqual(left, [], 'no process of the test home was left')
  }
})
