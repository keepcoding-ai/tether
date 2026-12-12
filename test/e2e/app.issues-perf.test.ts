// E2E MEASUREMENT of what the issues extension costs (not a gate: it prints a table and asserts only that each scenario was built).
// Three scenarios, each on a fresh private home and pipe, in the REAL app (hidden window, the app's own tetherd, panes created with
// start:false so no agent and no LLM runs):
//   a. the extension off;
//   b. on (settings.json {extensions:{enabled:['issues']}}), no issue; its list (the `+` tab with `!`) is open on the desk in view;
//   c. on, with SEED_OPEN open and SEED_CLOSED closed issues seeded BEFORE the launch, through the store's own write path
//      (openIssuesStore over fsIo: create, then closeIssue through actOnIssue, then dispose writes the index); one issue's tab is open;
//   d. as c, and LINKED_OPEN of the open issues tied to channels (the channel request of the issues extension, after the launch):
//      CHANNELS_COMMON common channels plus the desk channel of the desk in view (born by the real gesture "Dar a mesa a um agente…");
//      the desk channel's tab and the busiest common channel's tab are open on the desk in view, each showing its strip.
//      e and f split d: e has the channels and the desk owner but no link; f has the links but no channel tab open.
//      ISSUES_PERF_ONLY=<scenario names, comma separated> runs just those scenarios (to try a change; the table and the file then hold only it).
// Every scenario has 6 desks and 200 agent panes. What is measured, per scenario:
//   1. memory after settling: the app's processes (main = Browser, renderer = Tab, GPU, the rest) and tetherd, private and working set;
//   2. window response: median and p95 of TAB_SWITCHES tab switches (pointerdown to the second frame after the tab is active) and
//      the time of one desk switch (switchDesk to the second frame);
//   3. timers at rest after a QUIET_MS quiet stretch: in the renderer, the live setInterval, the interval fires and the setTimeout
//      created (re-armed) during the stretch, through a wrapper installed before the app code; in tetherd, the runs per label of its
//      perf ruler (`perf` request, labels 'timer:*' and 'req:*') during the stretch, and its CPU time. NOT REACHABLE from here:
//      process.getActiveResourcesInfo() of tetherd (no request, no inspector port; only tether-ptyd reports handles).
// The table is printed and written to C:/atrium/.tmp/issues-perf-<ISSUES_PERF_LABEL|run>.json.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-perf.test.ts   (the build is remade; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { closeIssue } from '../../extensions/issues/rules.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string
  activeId(): string | undefined
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  addSlotPane(slotId: string): void
  connection(): { pid: number } | undefined
  newTab(): void
  empties(): { id: string }[]
  empty(id: string): { scope: string } | undefined
  ext: { channels: { run(id: string, arg?: unknown): void } }
}
declare const window: {
  __tether: Hooks
  tether: { request(r: unknown): Promise<{ slot?: { slotId: string }; perf?: { labels?: Record<string, { n: number }> } }> }
  requestAnimationFrame(cb: (t: number) => void): number
  __timers: TimerBox
  __t0: number
}
declare const document: { querySelectorAll<T>(s: string): Iterable<T>; documentElement: { clientWidth: number }; addEventListener(t: string, f: () => void, capture: boolean): void }
interface TimerBox { on: boolean; live: Map<number, { site: string; ms: number }>; fires: Map<string, number>; made: Map<string, number> }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const OUT_DIR = 'C:/atrium/.tmp'

const DESKS = 6
const PANES = 200
const SEED_OPEN = 50
const SEED_CLOSED = 400
const TAB_SWITCHES = 20
const SETTLE_MS = 4000
const QUIET_MS = 10_000
const LINKED_OPEN = 20
const CHANNELS_COMMON = 4

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => { window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r()) }) }))
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s.length === 0 ? NaN : s[Math.floor((s.length - 1) / 2)]! }
const p95 = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]! }
const r1 = (n: number): number => Math.round(n * 10) / 10

// Runs in the page before any app code: counts the live setInterval, their fires and the setTimeout created, per creation site.
const TIMERS_SCRIPT = `(() => {
  if (window.__timers) return;
  const T = { on: false, live: new Map(), fires: new Map(), made: new Map() };
  window.__timers = T;
  const site = () => {
    const lines = String(new Error().stack || '').split('\\n').slice(1).map(l => l.trim()).filter(l => l.startsWith('at ') && !/<anonymous>/.test(l));
    const short = l => l.replace(/\\(?(?:file|https?):\\/\\/\\/?[^)]*?([^/\\\\)]+\\.(?:c?js|ts)):(\\d+):\\d+\\)?/, '($1:$2)');
    return lines.slice(0, 2).map(short).join(' <- ') || '(no stack)';
  };
  const nSI = window.setInterval, nCI = window.clearInterval, nST = window.setTimeout;
  window.setInterval = function (fn, ms, ...a) {
    const s = site();
    const wrapped = typeof fn === 'function' ? function (...x) { if (T.on) T.fires.set(s, (T.fires.get(s) || 0) + 1); return fn.apply(this, x) } : fn;
    const id = nSI.call(window, wrapped, ms, ...a);
    T.live.set(id, { site: s, ms: Number(ms) || 0 });
    return id;
  };
  window.clearInterval = function (id) { T.live.delete(id); return nCI.call(window, id) };
  window.setTimeout = function (fn, ms, ...a) {
    if (T.on) { const s = site(); T.made.set(s, (T.made.get(s) || 0) + 1) }
    return nST.call(window, fn, ms, ...a);
  };
})()`

interface Scenario { name: string; enabled: boolean; seed: boolean; channels?: { link: boolean; tabs: boolean } }
const SCENARIOS: Scenario[] = [
  { name: 'a-off', enabled: false, seed: false },
  { name: 'b-on-empty', enabled: true, seed: false },
  { name: 'c-on-450', enabled: true, seed: true },
  { name: 'd-on-450-channels', enabled: true, seed: true, channels: { link: true, tabs: true } },
  // Separation of d: e = the same channels and desk owner, no link; f = the same links, no channel tab open.
  { name: 'e-on-450-chan-nolink', enabled: true, seed: true, channels: { link: false, tabs: true } },
  { name: 'f-on-450-link-nochan-tabs', enabled: true, seed: true, channels: { link: true, tabs: false } },
]

interface Mem { privateMB: number; workingSetMB: number }
interface Result {
  scenario: string
  built: { desks: number; panes: number; issueOpen: boolean; seededOpen: number; seededClosed: number; linked: number; channelTabs: number; stripsShown: number; perChannel: Record<string, number> }
  memory: { main: Mem; renderer: Mem; gpu: Mem; otherApp: Mem; appTotal: Mem; tetherd: Mem }
  response: { tabSwitchMs: { n: number; median: number; p95: number; all: number[] }; deskSwitchMs: number }
  timers: {
    quietMs: number
    renderer: { liveIntervals: number; intervalFires: number; timeoutsCreated: number; reArmingTimeouts: number; topSites: string[] }
    tetherd: { runs: number; byLabel: Record<string, number>; cpuMs: number; activeResources: string }
  }
}

/** Seeds the store the daemon reads, by its own write path (the same code tetherd runs), before the app starts. */
async function seedIssues(home: string): Promise<{ id: string; open: number; closed: number }> {
  const store = openIssuesStore({ io: fsIo, home, flushMs: 60_000 })
  await store.ready
  const person = { id: 'user', name: 'Pessoa' }
  const ids: string[] = []
  for (let i = 1; i <= SEED_OPEN + SEED_CLOSED; i++) {
    const made = await store.create({ title: `Assunto ${i} da bateria de medida`, person, tags: [`t${i % 7}`], description: `Descrição da issue ${i}.\n\nUm segundo parágrafo, para o arquivo não ser vazio.` }, person)
    ids.push(made.issue.id)
  }
  for (const id of ids.slice(0, SEED_CLOSED)) await store.actOnIssue(id, person, ({ issue }, stamp) => closeIssue(issue, 'fechada pela semeadura', stamp))
  await store.dispose()
  const index = JSON.parse(readFileSync(join(home, 'issues', 'index.json'), 'utf8')) as { issues: { closedAt?: string }[] }
  const closedFile = JSON.parse(readFileSync(join(home, 'issues', 'closed.json'), 'utf8')) as { issues: { closedAt?: string }[] }
  const closed = closedFile.issues.length
  assert.equal(index.issues.length, SEED_OPEN, `index.json should hold ${SEED_OPEN} open issues; it holds ${index.issues.length} (${join(home, 'issues', 'index.json')})`)
  assert.equal(closed, SEED_CLOSED, `closed.json should hold ${SEED_CLOSED} closed issues; it holds ${closed} (${join(home, 'issues', 'closed.json')})`)
  assert.equal(index.issues.length + closed, SEED_OPEN + SEED_CLOSED, `the seeded issues should total ${SEED_OPEN + SEED_CLOSED}`)
  return { id: ids[ids.length - 1]!, open: index.issues.length, closed }
}

/** Private and working set of a process, by pid (what Task Manager calls "memory" and "working set"). */
function memOfPid(pid: number): Mem {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${pid} -ErrorAction Stop; "$($p.PrivateMemorySize64) $($p.WorkingSet64)"`], { encoding: 'utf8' })
  const [priv, ws] = r.stdout.trim().split(/\s+/).map(Number)
  assert.ok(Number.isFinite(priv) && Number.isFinite(ws), `could not read the memory of pid ${pid}: status ${r.status}, stdout "${r.stdout.trim()}", stderr "${r.stderr.trim().slice(0, 200)}"; check that powershell runs and the pid is alive`)
  return { privateMB: r1(priv! / 1048576), workingSetMB: r1(ws! / 1048576) }
}
function cpuMsOfPid(pid: number): number {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).TotalProcessorTime.TotalMilliseconds -as [int64]`], { encoding: 'utf8' })
  const ms = Number(r.stdout.trim())
  assert.ok(Number.isFinite(ms), `could not read the CPU time of pid ${pid}: stdout "${r.stdout.trim()}"`)
  return ms
}
const addMem = (a: Mem, b: Mem): Mem => ({ privateMB: r1(a.privateMB + b.privateMB), workingSetMB: r1(a.workingSetMB + b.workingSetMB) })

async function perfLabels(page: Page): Promise<Record<string, number>> {
  const labels = await page.evaluate(async () => (await window.tether.request({ t: 'perf' })).perf?.labels ?? {})
  return Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, v.n]))
}

/**
 * Scenario d: five channels (CHANNELS_COMMON common ones and the desk channel of the desk in view), LINKED_OPEN open issues tied to
 * them through the extension's own `channel` request, then the tab of the desk channel and of the busiest common one opened on the
 * desk in view. Issue numbers 1..SEED_CLOSED are the closed ones (seeded first), so the open ones are SEED_CLOSED+1..SEED_CLOSED+open.
 */
async function linkIssuesToChannels(page: Page, app: ElectronApplication, name: string, deskId: string, ownerPane: string, open: number, mode: { link: boolean; tabs: boolean }): Promise<{ linked: number; channelTabs: number; stripsShown: number; perChannel: Record<string, number> }> {
  const ask = async <T>(ext: string, req: string, args: unknown): Promise<T> => {
    const r = await page.evaluate(([e, n, a]) => window.tether.request({ t: 'ext-request', ext: e, name: n, args: a }), [ext, req, args] as const) as { result?: T; error?: unknown }
    if (r?.result === undefined) throw new Error(`[${name}] request ${ext}.${req} ${JSON.stringify(args)} answered no result: ${JSON.stringify(r).slice(0, 300)}; check that the extension is on and the home is the test's`)
    return r.result
  }
  // The desk channel is born when a desk gets an owner. The gesture's own write (for-agents, gestures.ts `give`: object-set of the
  // desk's `owner`) with a pane of the desk as the owner: the picker lists only live agents and none runs here (start:false).
  await page.evaluate(([ext, desk, owner]) => window.tether.request({ t: 'object-set', ext, kind: 'desk', objectId: desk, key: 'owner', value: { owner, since: new Date().toISOString(), givenBy: 'user' } }), ['for-agents', deskId, ownerPane] as const)
  const deskChannel = `desk_${deskId}`
  const end = Date.now() + 30_000
  for (;;) {
    const list = await ask<{ channels: { id: string }[] }>('channels', 'list', {})
    if (list.channels.some(c => c.id === deskChannel)) break
    if (Date.now() > end) throw new Error(`[${name}] the desk channel ${deskChannel} was not born in 30 s after giving the desk; channels now: ${JSON.stringify(list.channels.map(c => c.id))}; the gesture or the for-agents extension may be off`)
    await sleep(200)
  }
  const common: string[] = []
  for (let i = 1; i <= CHANNELS_COMMON; i++) common.push((await ask<{ channel: { id: string } }>('channels', 'create', { name: `sala-medida-${i}` })).channel.id)
  // 20 open issues over 5 channels: the first 8 to common[0] (the busiest, "+7"), 5 to the desk channel, the rest 3, 2, 2 to the other commons.
  const targets: string[] = [...Array(8).fill(common[0]), ...Array(5).fill(deskChannel), ...Array(3).fill(common[1]), ...Array(2).fill(common[2]), ...Array(2).fill(common[3])]
  assert.equal(targets.length, LINKED_OPEN, `[${name}] the link plan should cover ${LINKED_OPEN} issues`)
  const perChannel: Record<string, number> = {}
  for (let i = 0; i < (mode.link ? LINKED_OPEN : 0); i++) {
    const number = SEED_CLOSED + 1 + i
    assert.ok(number <= SEED_CLOSED + open, `[${name}] issue ${number} should be one of the ${open} open ones`)
    await ask('issues', 'channel', { issue: number, channel: targets[i] })
    perChannel[targets[i]!] = (perChannel[targets[i]!] ?? 0) + 1
  }
  let stripsShown = 0
  for (const id of mode.tabs ? [deskChannel, common[0]!] : []) {
    await page.evaluate(([i]) => window.__tether.ext.channels.run('channels.open', { channel: i }), [id] as const)
    await page.waitForSelector(`.ch-pane[data-channel="${id}"]${mode.link ? ' .ch-strip' : ''}`, { timeout: 20_000 }).catch(e => { throw new Error(`[${name}] the channel ${id} pane${mode.link ? ' with its strip' : ''} did not show in 20 s (${String(e).slice(0, 120)}); linked per channel ${JSON.stringify(perChannel)}`) })
    if (mode.link) stripsShown++
  }
  const panels = await page.evaluate(() => window.__tether.panelIds())
  const channelTabs = panels.filter(p => p.startsWith('channel:')).length
  return { linked: mode.link ? LINKED_OPEN : 0, channelTabs, stripsShown, perChannel }
}

async function runScenario(sc: Scenario): Promise<Result> {
  const home = tempHome()
  const pipe = uniquePipe(home)
  writeFileSync(join(home, 'settings.json'), JSON.stringify(sc.enabled ? { extensions: { enabled: ['issues'] } } : {}))
  let seeded: { id: string; open: number; closed: number } | undefined
  if (sc.seed) seeded = await seedIssues(home)
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    delete env.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    page.on('pageerror', e => console.error(`[${sc.name}] renderer error: ${e.stack}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1500)
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid, `[${sc.name}] the app should have its own tetherd; connection() gave ${daemonPid}`)
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // The timers wrapper must run before the app's code: install it for new documents and reload the (still empty) window.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.enable')
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: TIMERS_SCRIPT }) // secret-guard:allow (a CDP method name, no secret)
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    assert.ok(await page.evaluate(() => window.__timers !== undefined), `[${sc.name}] the timers wrapper should be installed before the app code (Page.addScriptToEvaluateOnNewDocument + reload)`) // secret-guard:allow (message text, no secret)
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1500)
    await page.evaluate(() => { document.addEventListener('pointerdown', () => { window.__t0 = performance.now() }, true) })

    // ---- the window: DESKS desks, PANES agent panes spread over them (tabs of one group per desk) ----
    const first = await page.evaluate(() => window.__tether.activeDesk())
    const deskIds = [first]
    for (let i = 1; i < DESKS; i++) deskIds.push(await page.evaluate(rel => window.__tether.createDesk('after', rel), deskIds[i - 1]!))
    let n = 0
    const firstPanes: string[] = []
    for (let d = 0; d < DESKS; d++) {
      const desk = deskIds[d]!
      await page.evaluate(id => window.__tether.switchDesk(id), desk)
      await page.waitForFunction(id => window.__tether.activeDesk() === id, desk)
      const count = Math.floor(PANES / DESKS) + (d < PANES % DESKS ? 1 : 0)
      for (let i = 0; i < count; i++) {
        const name = `agente-${++n}`
        const id = await page.evaluate(async ({ cwd, name }) => (await window.tether.request({ t: 'create', kind: 'claude', cwd, name, start: false })).slot!.slotId, { cwd: home, name })
        await page.waitForFunction(id => { window.__tether.addSlotPane(id); return window.__tether.panelIds().includes(id) }, id, { polling: 100 })
        if (d === 0) firstPanes.push(id)
      }
    }
    await page.evaluate(id => window.__tether.switchDesk(id), first)
    await page.waitForFunction(id => window.__tether.activeDesk() === id, first)
    const layout = await page.evaluate(() => window.__tether.desks().map(d => d.panes.length))
    assert.equal(layout.slice(0, DESKS).reduce((a, b) => a + b, 0) >= PANES, true, `[${sc.name}] the ${DESKS} desks should hold ${PANES} panes; layout ${layout.join(',')}`)

    // ---- the issues surface on the desk in view ----
    let issueOpen = false
    let linked = 0, channelTabs = 0, stripsShown = 0
    let perChannel: Record<string, number> = {}
    if (sc.enabled && sc.seed) {
      // The person follows a link tether://issue/<id> (the app's own second-instance path); the core places the tab.
      const id = seeded!.id
      await app.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, `tether://issue/${id}`)
      await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id, { timeout: 30_000 })
      issueOpen = true
      if (sc.channels) {
        const ch = await linkIssuesToChannels(page, app, sc.name, first, firstPanes[0]!, seeded!.open, sc.channels)
        linked = ch.linked; channelTabs = ch.channelTabs; stripsShown = ch.stripsShown; perChannel = ch.perChannel
      }
    } else if (sc.enabled) {
      // No issue exists: the list is the `+` tab with `!` typed (the issues scope of the chooser). It stays open as a pane of the desk.
      const before = await page.evaluate(() => window.__tether.empties().map(e => e.id))
      await page.evaluate(() => window.__tether.newTab())
      await page.waitForFunction(b => window.__tether.empties().length === b.length + 1, before)
      await page.keyboard.type('!')
      const eid = (await page.evaluate(() => window.__tether.empties().map(e => e.id))).find(i => !before.includes(i))!
      await page.waitForFunction(i => window.__tether.empty(i)?.scope === 'issue', eid, { timeout: 20_000 })
      issueOpen = true
    }

    // ---- 1. memory after settling ----
    await sleep(SETTLE_MS)
    await frames(page)
    const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map(m => ({ type: m.type, pid: m.pid, priv: m.memory.privateBytes ?? 0, ws: m.memory.workingSetSize })))
    const sum = (types: string[]): Mem => metrics.filter(m => types.includes(m.type)).reduce<Mem>((a, m) => addMem(a, { privateMB: r1(m.priv / 1024), workingSetMB: r1(m.ws / 1024) }), { privateMB: 0, workingSetMB: 0 })
    const known = ['Browser', 'Tab', 'GPU']
    const memory = {
      main: sum(['Browser']), renderer: sum(['Tab']), gpu: sum(['GPU']),
      otherApp: sum(metrics.map(m => m.type).filter(t => !known.includes(t))),
      appTotal: sum(metrics.map(m => m.type)),
      tetherd: memOfPid(daemons[0]!.pid),
    }

    // ---- 3. timers at rest, after a quiet stretch (the memory reads above are the last thing that touched the app) ----
    await sleep(2000)
    const labels0 = await perfLabels(page)
    const cpu0 = cpuMsOfPid(daemons[0]!.pid)
    await page.evaluate(() => { window.__timers.fires.clear(); window.__timers.made.clear(); window.__timers.on = true })
    await sleep(QUIET_MS)
    const rt = await page.evaluate(() => {
      window.__timers.on = false
      const T = window.__timers
      return { live: [...T.live.values()].map(v => ({ site: v.site, ms: v.ms })), fires: [...T.fires.entries()], made: [...T.made.entries()] }
    })
    const labels1 = await perfLabels(page)
    const cpu1 = cpuMsOfPid(daemons[0]!.pid)
    const byLabel: Record<string, number> = {}
    for (const [k, v] of Object.entries(labels1)) {
      if (k.startsWith('req:perf')) continue
      const d = v - (labels0[k] ?? 0)
      if (d > 0) byLabel[k] = d
    }
    const intervalFires = rt.fires.reduce((a, [, c]) => a + c, 0)
    const timeoutsCreated = rt.made.reduce((a, [, c]) => a + c, 0)
    const reArmingTimeouts = rt.made.filter(([, c]) => c >= 2).reduce((a, [, c]) => a + c, 0)
    const topSites = [...rt.made.map(([s, c]) => [`timeout ${s}`, c] as const), ...rt.fires.map(([s, c]) => [`interval ${s}`, c] as const)]
      .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([s, c]) => `${c}x ${s}`)

    // ---- 2. window response ----
    const tabMs: number[] = []
    // 34 tabs do not fit in one strip: dockview hides the overflowing ones (class tab-hidden), which no click can reach. Each
    // switch goes to the next tab the person can click on the desk in view (read again each time: the strip moves), round and round.
    const clickable = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.dv-tab:not(.tab-hidden):not([inert] *)')].map(t => t.dataset.tabPanelId!).filter(Boolean))
    for (let i = 0; i < TAB_SWITCHES; i++) {
      const active = await page.evaluate(() => window.__tether.activeId())
      const options = (await clickable()).filter(x => x !== active)
      assert.ok(options.length >= 1, `[${sc.name}] a clickable tab other than the active one is expected on the desk in view; found none (active ${active}); the strip may be hidden`)
      const id = options[i % options.length]!
      await page.locator(`.dv-tab[data-tab-panel-id="${id}"]:not([inert] *)`).first().click()
      await page.waitForFunction(i => window.__tether.activeId() === i, id, { timeout: 10_000 })
      tabMs.push(await page.evaluate(() => new Promise<number>(r => { window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r(performance.now() - window.__t0)) }) })))
    }
    const target = deskIds[3]!
    const deskMs = await page.evaluate(id => new Promise<number>(r => {
      const t = performance.now()
      window.__tether.switchDesk(id)
      window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r(performance.now() - t)) })
    }), target)
    await page.waitForFunction(id => window.__tether.activeDesk() === id, target)

    const result: Result = {
      scenario: sc.name,
      built: { desks: DESKS, panes: n, issueOpen, seededOpen: seeded?.open ?? 0, seededClosed: seeded?.closed ?? 0, linked, channelTabs, stripsShown, perChannel },
      memory,
      response: { tabSwitchMs: { n: tabMs.length, median: r1(median(tabMs)), p95: r1(p95(tabMs)), all: tabMs.map(r1) }, deskSwitchMs: r1(deskMs) },
      timers: {
        quietMs: QUIET_MS,
        renderer: { liveIntervals: rt.live.length, intervalFires, timeoutsCreated, reArmingTimeouts, topSites },
        tetherd: {
          runs: Object.values(byLabel).reduce((a, b) => a + b, 0), byLabel, cpuMs: r1(cpu1 - cpu0),
          activeResources: 'not reachable: process.getActiveResourcesInfo() of tetherd has no request or inspector port from a test; only tether-ptyd logs handles',
        },
      },
    }
    // What this measurement promises: the scenario was built (not any limit).
    assert.equal(n, PANES, `[${sc.name}] ${PANES} agent panes should be built; ${n} were`)
    assert.equal(tabMs.length > 0, true, `[${sc.name}] at least one tab switch should be measured; no clickable tab was found`)
    if (sc.enabled) assert.equal(issueOpen, true, `[${sc.name}] the issues surface should be open`)
    if (sc.channels) assert.deepEqual([linked, channelTabs, stripsShown], [sc.channels.link ? LINKED_OPEN : 0, sc.channels.tabs ? 2 : 0, sc.channels.tabs && sc.channels.link ? 2 : 0], `[${sc.name}] linked issues, channel tabs and strips shown`)
    if (sc.seed) assert.deepEqual([result.built.seededOpen, result.built.seededClosed], [SEED_OPEN, SEED_CLOSED], `[${sc.name}] the seeded counts`)
    return result
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(`[${sc.name}] killElectron: ${String(e)}`))
    for (const d of daemons.splice(0)) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`[${sc.name}] tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    await removeHome(home).catch(e => console.error(`[${sc.name}] home left in place: ${home} (${String(e)})`))
  }
}

function table(results: Result[]): string {
  const col = (v: string | number): string => String(v).padStart(14)
  const rows: [string, (r: Result) => string | number][] = [
    ['desks / panes', r => `${r.built.desks}/${r.built.panes}`],
    ['linked / ch tabs / strips', r => `${r.built.linked}/${r.built.channelTabs}/${r.built.stripsShown}`],
    ['issues open/closed', r => `${r.built.seededOpen}/${r.built.seededClosed}`],
    ['mem MB main priv/ws', r => `${r.memory.main.privateMB}/${r.memory.main.workingSetMB}`],
    ['mem MB renderer p/ws', r => `${r.memory.renderer.privateMB}/${r.memory.renderer.workingSetMB}`],
    ['mem MB gpu priv/ws', r => `${r.memory.gpu.privateMB}/${r.memory.gpu.workingSetMB}`],
    ['mem MB app total p/ws', r => `${r.memory.appTotal.privateMB}/${r.memory.appTotal.workingSetMB}`],
    ['mem MB tetherd p/ws', r => `${r.memory.tetherd.privateMB}/${r.memory.tetherd.workingSetMB}`],
    [`tab switch ms med (n)`, r => `${r.response.tabSwitchMs.median} (${r.response.tabSwitchMs.n})`],
    ['tab switch ms p95', r => r.response.tabSwitchMs.p95],
    ['desk switch ms', r => r.response.deskSwitchMs],
    ['rend. live setInterval', r => r.timers.renderer.liveIntervals],
    [`rend. interval fires/${QUIET_MS / 1000}s`, r => r.timers.renderer.intervalFires],
    [`rend. timeouts made/${QUIET_MS / 1000}s`, r => r.timers.renderer.timeoutsCreated],
    ['rend. re-arming timeouts', r => r.timers.renderer.reArmingTimeouts],
    [`tetherd runs/${QUIET_MS / 1000}s (labels)`, r => `${r.timers.tetherd.runs}`],
    ['tetherd CPU ms/quiet', r => r.timers.tetherd.cpuMs],
  ]
  const head = 'metric'.padEnd(34) + results.map(r => col(r.scenario)).join('')
  const lines = rows.map(([name, f]) => name.padEnd(34) + results.map(r => col(f(r))).join(''))
  const extra = results.map(r => `  ${r.scenario}: tetherd labels ${JSON.stringify(r.timers.tetherd.byLabel)}; renderer top ${JSON.stringify(r.timers.renderer.topSites)}`)
  return [head, ...lines, '', ...extra, `  tetherd active resources: ${results[0]!.timers.tetherd.activeResources}`].join('\n')
}

test('issues cost: memory, window response and timers at rest, extension off / on empty / on with 450 issues', { timeout: 1_800_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const results: Result[] = []
  for (const sc of SCENARIOS.filter(x => !process.env.ISSUES_PERF_ONLY || process.env.ISSUES_PERF_ONLY.split(',').includes(x.name))) {
    console.log(`\n[issues-perf] scenario ${sc.name}`)
    results.push(await runScenario(sc))
  }
  const text = table(results)
  console.log(`\n${text}\n`)
  mkdirSync(OUT_DIR, { recursive: true })
  const file = join(OUT_DIR, `issues-perf-${process.env.ISSUES_PERF_LABEL || 'run'}.json`)
  writeFileSync(file, JSON.stringify({ label: process.env.ISSUES_PERF_LABEL || 'run', at: new Date().toISOString(), quietMs: QUIET_MS, results }, null, 2))
  console.log(`[issues-perf] written ${file}`)
  assert.ok(results.length > 0, 'every scenario should have been measured')
})
