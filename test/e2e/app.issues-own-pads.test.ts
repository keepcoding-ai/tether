// E2E of the two own pads of the issues extension, "Issue da guia" (scope panel) and "Issue da mesa" (scope desk), in the REAL app: a tetherd in this
// process on a private home and pipe with the real for-agents, channels and issues daemon sides, fake `claude` agents (test/fixtures/channels/agent.cjs,
// no LLM, no network), the real app on the same pipe, HIDDEN window. Nothing touches the person's tether.
// Two tests, in this one file (they share the world builder below; each builds and tears down its own):
//   1. scenes: two agent tabs each owning an issue: focusing each tab shows ITS issue in "Issue da guia" by itself; "Issue da mesa" shows the issue of
//      the desk's conductor; then an issue put in each pad by the issue's own ⋯ ("Pôr na prancheta"), swapped by "Qual issue fica aqui?", opened by
//      "Abrir como guia", taken out by "Tirar da prancheta" (the empty state and "Escolher uma"); in a narrow window only one pad is open at a time.
//   2. memory and rest: 10 agent tabs, "Issue da guia" open, focus switched across them for several rounds: the renderer's heap after the last round stays
//      within a small bound of the heap after the first round, and ONE IssuePane is mounted (a count of the DOM); with both pads closed the daemon is
//      asked neither for 'desk-owners' nor for the issue list. The requests are seen on the daemon side (the door's ext-request handler is wrapped in
//      this process). Every launch is hidden; at the end the test checks that no process of this worktree or of this test's private home is left.
// Run alone, from Git Bash (TETHER_* cleared; one E2E at a time; the build is remade first, OWN_PADS_NO_BUILD=1 skips it):
//   cd /c/atrium/.tmp/wt/issue-own-pads && env $(env | grep -o '^TETHER_[A-Za-z0-9_]*' | sed 's/^/-u /') node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/app.issues-own-pads.test.ts
// (npm run test:e2e runs the whole folder; this file alone is the line above.)
// Hooks used (window.__tether): panelIds, activatePanel, togglePad, sidebars (activeDesk is typed, unused); the rest are DOM only: .op-view, .op-empty, .op-choose,
// .is-pane, .is-t, .ab-more, .pad-more, the picker dialog and the ctx-menu rows by data-row-id. No hook of the own pads exists; none is assumed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import * as issuesDaemon from '../../extensions/issues/daemon.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { Profile } from '../../src/core/profile.ts'
import { writeProfiles } from '../../src/core/profile-sync.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type SideSnap = { open?: string; float?: string }
type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  activatePanel(id: string): void
  togglePad(id: string): void
  sidebars(): { left: SideSnap; right: SideSnap } | undefined
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const TAB_PAD = 'issues.tab-issue'
const DESK_PAD = 'issues.desk-issue'
const TAB_ICON = `button.sb-icon[data-pad="${TAB_PAD}"]`
const EMPTY_TEXT = 'Nenhuma issue nesta prancheta.'
const flat = (t: string | null | undefined): string => (t ?? '').replace(/\s+/g, ' ').trim()

interface World {
  home: string
  pipe: string
  slots: ReturnType<DoorHost['apiFor']>['slots']
  objects: ReturnType<DoorHost['apiFor']>['objects']
  /** `ext.name` of every ext-request the daemon answered, in order. */
  reqs: string[]
  agent(name: string): Promise<string>
  /** `tether issues <verb>` as the stand-in of this slot runs it. */
  asAgent(slot: string, verb: string, args: Record<string, unknown>): Promise<any>
  launch(): Promise<{ app: ElectronApplication; page: Page; errors: string[] }>
  close(): Promise<void>
}

/** The daemon in this process (real extensions, fake agent) on a private home and pipe; the app is launched by `launch`, hidden. */
async function world(): Promise<World> {
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const reqs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  // Every ext-request that reaches the daemon is noted before it is answered (the way to see what the renderer asks, with no change in the product).
  const original = door.requestHandler.bind(door)
  ;(door as unknown as { requestHandler: (t: string) => unknown }).requestHandler = (t: string) => {
    const handler = original(t) as ((req: any, ctx: any) => unknown) | undefined
    if (t !== 'ext-request' || !handler) return handler
    return (req: any, ctx: any) => { reqs.push(`${String(req.ext)}.${String(req.name)}`); return handler(req, ctx) }
  }
  const own = new DisposableStore()
  const WRAP = join(home, 'wrap-agent.cjs')
  writeFileSync(WRAP, `const fs = require('node:fs'), path = require('node:path')\nfs.writeFileSync(path.join(${JSON.stringify(home)}, 'who-' + process.env.TETHER_SLOT_ID + '.json'), JSON.stringify({ id: process.env.TETHER_SLOT_ID, key: process.env.TETHER_SLOT_KEY }))\nrequire(${JSON.stringify(AGENT)})\n`)
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      return { command: process.execPath, args: [WRAP], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []
  const profiles: Profile[] = [{ id: 'claude', name: 'claude', agent: 'claude', args: [], default: true }]
  writeProfiles(home, profiles)
  const entries: ExtensionEntry<TetherDaemon>[] = [
    { manifest: forAgents, activate: api => wire(api).disposables },
    { manifest: channels.manifest, activate: api => channels.activate(api) },
    { manifest: issuesDaemon.manifest, activate: api => issuesDaemon.activate(api) },
  ]
  const host = new DaemonExtensionHost({ home, enabled: ['issues'], log: m => logs.push(m), door, extensions: entries, profileStore: { profiles: () => profiles } })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)
  let app: ElectronApplication | undefined

  return {
    home, pipe, slots: api.slots, objects: api.objects, reqs,
    async agent(name) {
      const id = (await api.slots.create({ kind: 'claude', cwd: home, name, desk: 'desk-1' })).slotId
      await waitUntil(() => api.slots.get(id)?.status === 'running' && api.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      return id
    },
    async asAgent(slot, verb, args) {
      const file = join(home, `who-${slot}.json`)
      await waitUntil(() => existsSync(file), 20_000, 'the stand-in to write who it is')
      const me = JSON.parse(readFileSync(file, 'utf8')) as { id: string; key: string }
      const env: NodeJS.ProcessEnv = { ...process.env }
      for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
      delete env.NODE_TEST_CONTEXT
      Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_SLOT_ID: me.id, TETHER_SLOT_KEY: me.key })
      return new Promise((res, rej) => {
        execFile(process.execPath, [BIN, 'issues', verb, '--json', JSON.stringify(args), '--json'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
          const text = (code === 0 ? stdout : stderr).trim()
          let data: any
          try { data = JSON.parse(text) } catch { rej(new Error(`issues ${verb}: exit ${code}, not JSON: ${text.slice(0, 300)}`)); return }
          if (code !== 0 || data.error !== undefined) rej(new Error(`issues ${verb} refused; exit ${code}, answer ${JSON.stringify(data).slice(0, 300)}`))
          else res(data)
        })
      })
    },
    async launch() {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
      env.TETHER_PIPE = pipe
      env.TETHER_HOME = home
      env.TETHER_E2E_HIDDEN = '1' // the window is never shown
      delete env.NODE_TEST_CONTEXT
      const errors: string[] = []
      app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
      const page = await app.firstWindow()
      page.setDefaultTimeout(15_000)
      page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
      page.on('console', m => { if (m.type() === 'error' && !/ResizeObserver loop/.test(m.text())) errors.push(`console: ${m.text()}`) })
      await page.waitForSelector('#conn.on', { timeout: 30_000 })
      return { app, page, errors }
    },
    async close() {
      contribution.channels = savedChannels
      if (app) await killElectron(app, root).catch(() => {})
      own.dispose()
      host.dispose?.()
      await door.delivery.flush().catch(() => {})
      door.delivery.dispose()
      await daemon.close()
      await door.mcp.close()
      await removeHome(home)
    },
  }
}

/** The processes left that belong to this worktree or to this world's private home (this test's own ancestors are not counted). Names and ids only. */
async function leftovers(home: string): Promise<string[]> {
  const q = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'
  const text = await new Promise<string>((res, rej) => {
    execFile('powershell', ['-NoProfile', '-Command', q], { encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => { if (err) rej(err); else res(stdout) })
  })
  const all = (JSON.parse(text) as { ProcessId: number; ParentProcessId: number; Name: string; CommandLine: string | null }[])
  const parent = new Map(all.map(p => [p.ProcessId, p.ParentProcessId]))
  const ancestors = new Set<number>([process.pid])
  for (let p = parent.get(process.pid); p !== undefined && !ancestors.has(p); p = parent.get(p)) ancestors.add(p)
  const mine = [root, root.replace(/\//g, '\\')].map(s => s.toLowerCase())
  // Only THIS world's private home: other worktrees' tests run at the same time on their own %TEMP%/tether-daemon-* homes and are not ours.
  const temp = home.replace(/\//g, '\\').toLowerCase()
  return all
    .filter(p => !ancestors.has(p.ProcessId) && p.ProcessId !== process.pid)
    .filter(p => { const c = (p.CommandLine ?? '').toLowerCase(); return mine.some(m => c.includes(m)) || c.replace(/\//g, '\\').includes(temp) })
    .map(p => `${p.ProcessId} ${p.Name}`)
}

/** What a page helper kit needs, bound to one page. */
function kit(page: Page, app: ElectronApplication) {
  const req = async <T = any>(name: string, args: unknown): Promise<T> => {
    const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
    if (r?.result === undefined) throw new Error(`request issues.${name} answered no result: ${JSON.stringify(r).slice(0, 300)}`)
    return r.result as T
  }
  const size = async (w: number, h = 900): Promise<void> => {
    await app.evaluate(({ BrowserWindow }, [cw, ch]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(cw!, ch!) }, [w, h])
    await sleep(700)
  }
  const follow = async (url: string): Promise<void> => { await app.evaluate(({ app: a }, u) => { a.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
  const activate = (id: string): Promise<void> => page.evaluate(i => window.__tether.activatePanel(i), id)
  /** The title of the issue the VISIBLE pad view shows ('' when it shows none). A string, never an element. */
  const shownTitle = (): Promise<string> => page.evaluate(() => {
    // The core keeps one view per panel in the DOM; only the one in the SHOWN pad is the person's (the others stay in the page, hidden but with boxes).
    const views: any[] = [...document.querySelectorAll('.pad.shown .op-view')]
    const t = views[0]?.querySelector('.is-pane .is-t')
    return (t?.textContent ?? '').replace(/\s+/g, ' ').trim()
  })
  const emptyText = (): Promise<string> => page.evaluate(() => {
    const views: any[] = [...document.querySelectorAll('.pad.shown .op-view')]
    const e = views[0]?.querySelector('.op-empty')
    return e && !e.hidden ? (e.querySelector('p')?.textContent ?? '').replace(/\s+/g, ' ').trim() : ''
  })
  const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
    const end = Date.now() + ms
    while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
  }
  const showing = async (title: string): Promise<void> => until(async () => (await shownTitle()).includes(title), 15_000, `the pad to show "${title}" (shows "${await shownTitle()}")`)
  /** The pads open on both sides, as small strings. */
  const openPads = (): Promise<string[]> => page.evaluate(() => {
    const s = window.__tether.sidebars()
    return s ? [s.left.open, s.left.float, s.right.open, s.right.float].filter((x): x is string => !!x) : []
  })
  /** Presses a row of the open #ctx-menu by its id, hovering the submenus (one level, then the next) until it is in sight. */
  const pressRow = async (rowId: string): Promise<void> => {
    const row = page.locator(`#ctx-menu li[data-row-id="${rowId}"]`).first()
    const hovered = new Set<number>()
    for (let pass = 0; pass < 3 && !(await row.isVisible()); pass++) {
      const subs = page.locator('#ctx-menu li.sub')
      for (let k = 0; k < await subs.count(); k++) {
        if (hovered.has(k)) continue
        hovered.add(k)
        await subs.nth(k).hover()
        await sleep(150)
        if (await row.isVisible()) break
      }
    }
    await row.click()
  }
  /** The ⋯ of a pad (the pad header's), then the row. */
  const padRow = async (pad: string, rowId: string): Promise<void> => {
    await page.locator(`.pad.shown[data-pad="${pad}"] .pad-head .pad-more`).first().click()
    await page.locator('#ctx-menu').waitFor()
    await pressRow(rowId)
  }
  /** The issue's own ⋯ (on its tab), then the row. */
  const issueRow = async (title: string, rowId: string): Promise<void> => {
    const pane = page.locator('.is-pane:not(.op-view .is-pane)').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    await pane.locator('.ab-more').first().click()
    await page.locator('#ctx-menu').waitFor()
    await pressRow(rowId)
  }
  const pick = async (title: string): Promise<void> => {
    await page.locator('dialog.picker[open]').waitFor()
    await page.locator('dialog.picker[open] li.pk-item', { has: page.locator('.pk-label', { hasText: title }) }).first().click()
    await page.locator('dialog.picker[open]').waitFor({ state: 'detached' })
  }
  const paneCount = (): Promise<number> => page.evaluate(() => document.querySelectorAll('.op-view .is-pane').length)
  return { req, size, follow, activate, shownTitle, emptyText, until, showing, openPads, pressRow, padRow, issueRow, pick, paneCount }
}

test('issue own pads: the tab pad follows the focus, the desk pad shows the conductor\'s issue; put, swap, open as tab, take out; narrow keeps one pad', { timeout: 900_000 }, async () => {
  if (process.env.OWN_PADS_NO_BUILD !== '1') {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
    assert.equal(build.status, 0, 'app build failed')
  }
  const w = await world()
  try {
    const ana = await w.agent('ana')
    const beto = await w.agent('beto')
    // The desk is asked for by id: an issue takes the desk its author's pane is in, and the daemon knows that only once the app has sent its desk map
    // (the app is launched below, after the issues exist).
    const anaMade = await w.asAgent(ana, 'create', { title: 'Issue da Ana', desk: 'desk-1' })
    const betoMade = await w.asAgent(beto, 'create', { title: 'Issue do Beto', desk: 'desk-1' })
    assert.ok(anaMade.issue && betoMade.issue, 'both agents opened an issue')
    // Ana conducts the desk: the desk pad shows the open issue she owns.
    await w.objects.set('desk', 'desk-1', 'owner', { owner: ana, since: new Date().toISOString(), givenBy: 'user' })

    const { app, page, errors } = await w.launch()
    const k = kit(page, app)
    await k.size(1500, 900)
    await page.waitForFunction(([a, b]) => window.__tether.panelIds().includes(a!) && window.__tether.panelIds().includes(b!), [ana, beto] as const)

    // ---- 1. "Issue da guia" follows the focused tab, by itself ----------------------------------------------------------------------------
    await k.activate(ana)
    await page.waitForSelector(TAB_ICON)
    await page.click(TAB_ICON)
    await k.showing('Issue da Ana')
    await k.activate(beto)
    await k.showing('Issue do Beto')
    await k.activate(ana)
    await k.showing('Issue da Ana')
    assert.equal(await k.paneCount(), 1, 'one IssuePane is mounted while the tab pad is shown')

    // ---- 2. "Issue da mesa" shows the conductor's issue, whichever tab is focused ----------------------------------------------------------
    await page.waitForSelector(`button.sb-icon[data-pad="${DESK_PAD}"]`)
    await page.click(`button.sb-icon[data-pad="${DESK_PAD}"]`)
    await k.until(async () => (await k.openPads()).includes(DESK_PAD), 10_000, 'the desk pad to open')
    await k.activate(beto)
    // The desk pad is the one on the right; read its own view.
    const deskTitle = async (): Promise<string> => page.evaluate(() => {
      const el: any = document.querySelector('.pad.shown[data-pad="issues.desk-issue"] .op-view .is-pane .is-t')
      return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
    })
    await k.until(async () => (await deskTitle()).includes('Issue da Ana'), 15_000, 'the desk pad to show the conductor\'s issue')
    await k.activate(ana)
    await k.until(async () => (await deskTitle()).includes('Issue da Ana'), 15_000, 'the desk pad to keep the conductor\'s issue')
    // Close both pads: the scenes below open what they need.
    for (const id of [TAB_PAD, DESK_PAD]) if ((await k.openPads()).includes(id)) await page.evaluate(i => window.__tether.togglePad(i), id)
    await k.until(async () => (await k.openPads()).length === 0, 10_000, 'both pads closed')

    // ---- 3. put an issue in each pad, swap it, open it as a tab, take it out ---------------------------------------------------------------
    const p1 = (await k.req<{ summary: { id: string } }>('create', { title: 'Da pessoa um' })).summary.id
    const p2 = (await k.req<{ summary: { id: string } }>('create', { title: 'Da pessoa dois' })).summary.id
    await k.follow(`tether://issue/${p1}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), p1)
    await k.activate(`issue:${p1}`)
    // 3a. the issue's ⋯ "Pôr na prancheta ▸ Prancheta da guia": the pad opens with it.
    await k.issueRow('Da pessoa um', 'issues.put-tab-pad')
    await k.until(async () => (await k.openPads()).includes(TAB_PAD), 10_000, 'the tab pad to open')
    await k.showing('Da pessoa um')
    // 3b. the pad's ⋯ "Qual issue fica aqui?": swap for the other.
    await k.padRow(TAB_PAD, 'issues.own-pick')
    await k.pick('Da pessoa dois')
    await k.showing('Da pessoa dois')
    // 3c. "Abrir como guia": the tab of the shown issue opens.
    await k.padRow(TAB_PAD, 'issues.own-open-tab')
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), p2)
    await k.activate(`issue:${p1}`)
    await k.showing('Da pessoa dois')
    // 3d. "Tirar da prancheta": the empty state, then "Escolher uma" puts one back.
    await k.padRow(TAB_PAD, 'issues.own-remove')
    await k.until(async () => (await k.emptyText()) === EMPTY_TEXT, 10_000, 'the empty state')
    assert.equal(await k.shownTitle(), '', 'nothing is shown once the issue is taken out')
    await page.locator('.op-view .op-choose').filter({ visible: true }).first().click()
    await k.pick('Da pessoa um')
    await k.showing('Da pessoa um')
    // 3e. the desk pad: put by the issue's ⋯, then swap and take out (the pick wins over the conductor's issue, and "emptied" stays empty).
    await k.issueRow('Da pessoa um', 'issues.put-desk-pad')
    await k.until(async () => (await k.openPads()).includes(DESK_PAD), 10_000, 'the desk pad to open')
    await k.until(async () => (await deskTitle()).includes('Da pessoa um'), 15_000, 'the desk pad to show the put issue')
    await k.padRow(DESK_PAD, 'issues.own-pick')
    await k.pick('Da pessoa dois')
    await k.until(async () => (await deskTitle()).includes('Da pessoa dois'), 15_000, 'the desk pad to show the swapped issue')
    await k.padRow(DESK_PAD, 'issues.own-remove')
    await k.until(async () => (await k.emptyText()) === EMPTY_TEXT, 10_000, 'the desk pad empty state')

    // ---- 4. a narrow window: only one pad is open at a time --------------------------------------------------------------------------------
    await k.size(900, 900)
    await k.until(async () => (await k.openPads()).length <= 1, 10_000, 'at most one pad open once the window is narrow')
    await page.evaluate(i => window.__tether.togglePad(i), TAB_PAD)
    await k.until(async () => (await k.openPads()).join() === TAB_PAD, 10_000, 'only the tab pad open')
    await page.evaluate(i => window.__tether.togglePad(i), DESK_PAD)
    await k.until(async () => (await k.openPads()).join() === DESK_PAD, 10_000, 'opening the desk pad closes the tab pad')
    assert.equal((await k.openPads()).length, 1, 'one pad open in a narrow window')
    await k.size(1500, 900)

    assert.deepEqual(errors, [], `no error in the page: ${errors.join('\n')}`)
  } finally {
    await w.close()
  }
  assert.deepEqual(await leftovers(w.home), [], 'no process of this worktree or of this test\'s private home is left')
})

test('issue own pads: 10 tabs, focus rounds: the heap stays near the first round, one IssuePane is mounted, closed pads ask nothing', { timeout: 900_000 }, async () => {
  const TABS = 10
  const ROUNDS = 5
  /** The renderer's JS heap in MB after a double GC. */
  const heapMB = async (page: Page, cdp: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>>): Promise<number> => {
    await sleep(1500)
    await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage')
    const m = Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map(x => [x.name, x.value]))
    return Math.round((m.JSHeapUsedSize ?? 0) / 104857.6) / 10
  }
  const w = await world()
  try {
    const slots: string[] = []
    const titles: string[] = []
    for (let i = 1; i <= TABS; i++) {
      const id = await w.agent(`agente${i}`)
      slots.push(id)
      titles.push(`Memoria do agente ${i}`)
      await w.asAgent(id, 'create', { title: titles[i - 1] })
    }
    const { app, page, errors } = await w.launch()
    const k = kit(page, app)
    await k.size(1500, 900)
    await page.waitForFunction(ids => ids.every(id => window.__tether.panelIds().includes(id)), slots)
    await page.waitForSelector(TAB_ICON)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')

    // ---- closed pads cost nothing: the focus moves, the daemon is asked for neither the owners nor the list -----------------------------------
    await sleep(3000)
    const mark = w.reqs.length
    for (const id of slots) { await k.activate(id); await sleep(150) }
    await sleep(1500)
    const after = w.reqs.slice(mark)
    assert.equal(after.filter(r => r === 'issues.desk-owners').length, 0, `no desk-owners request with both pads closed (saw: ${after.join(',')})`)
    assert.equal(after.filter(r => r === 'issues.list').length, 0, `no issue list request with both pads closed (saw: ${after.join(',')})`)
    assert.equal(w.reqs.filter(r => r === 'issues.desk-owners').length, 0, 'desk-owners was never asked before a desk pad was shown')
    assert.equal(await k.paneCount(), 0, 'no IssuePane is mounted while the pads are closed')

    // ---- rounds of focus with "Issue da guia" open ------------------------------------------------------------------------------------------
    await k.activate(slots[0]!)
    await page.click(TAB_ICON)
    await k.showing(titles[0]!)
    const heaps: number[] = []
    for (let round = 1; round <= ROUNDS; round++) {
      for (let i = 0; i < TABS; i++) {
        await k.activate(slots[i]!)
        await k.showing(titles[i]!)
        assert.equal(await k.paneCount(), 1, `round ${round}, tab ${i + 1}: one IssuePane is mounted`)
      }
      if (round === 1 || round === ROUNDS) { heaps.push(await heapMB(page, cdp)); console.log(`OWNPADS heap after round ${round}: ${heaps[heaps.length - 1]} MB`) }
    }
    const growth = heaps[1]! - heaps[0]!
    assert.ok(growth < 8, `the heap after round ${ROUNDS} is within 8 MB of the heap after round 1 (${heaps[0]} -> ${heaps[1]} MB)`)
    assert.equal(w.reqs.filter(r => r === 'issues.desk-owners').length, 0, 'the tab pad alone never asks for the desk owners')

    // ---- hidden does not redraw: with the pad closed, a focus move adds no mutation inside the pad's views ---------------------------------------
    await page.evaluate(i => window.__tether.togglePad(i), TAB_PAD)
    await k.until(async () => (await k.openPads()).length === 0, 10_000, 'the tab pad closed')
    await k.until(async () => (await k.paneCount()) === 0, 10_000, 'the pane let go once the pad is hidden')
    await page.evaluate(() => {
      const w: any = window
      w.__ownMut = 0
      const mo = new MutationObserver(rs => { w.__ownMut += rs.length })
      for (const v of document.querySelectorAll('.op-view')) mo.observe(v, { subtree: true, childList: true, attributes: true, characterData: true })
      w.__ownMo = mo
    })
    for (const id of slots.slice(0, 4)) { await k.activate(id); await sleep(200) }
    await sleep(1000)
    const mutations = await page.evaluate(() => { const w: any = window; w.__ownMo.disconnect(); return w.__ownMut as number })
    assert.equal(mutations, 0, `a closed pad's views redraw nothing (${mutations} DOM mutations)`)

    // ---- the desk pad asks for the owners only once it is open ------------------------------------------------------------------------------
    await page.click(`button.sb-icon[data-pad="${DESK_PAD}"]`)
    await k.until(() => w.reqs.some(r => r === 'issues.desk-owners'), 15_000, 'the desk pad to ask for the desk owners')

    assert.deepEqual(errors, [], `no error in the page: ${errors.join('\n')}`)
  } finally {
    await w.close()
  }
  assert.deepEqual(await leftovers(w.home), [], 'no process of this worktree or of this test\'s private home is left')
})
