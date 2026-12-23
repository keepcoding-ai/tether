// E2E of the one tab: every type of pane opened side by side, each tab measured against the terminal's and photographed. A
// tetherd in this process on a private home and pipe, with the real channels and efforts records on its door, a real process
// host, fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM) and a page served here; the real app (built with
// TETHER_TEST_EXTENSIONS=1, for the door probe's emblems) on the same pipe, hidden window at twice the scale.
//   1. on one desk, in one strip: terminal, empty, extensions, note, markdown, HTML and image previews, browser (the person's,
//      one still loading, an agent's), channel, effort, process (on, stopped, in trouble), settings, shortcuts,
//      performance;
//      the replace preview, which is born in a group of its own, has a desk of its own, beside a terminal;
//   2. each of them active and inactive, at 1366x768, 1920x1080 and 800x600, dark and light: the same height, shape, font,
//      colours, icon and × as the terminal's in the same state;
//   3. the marks: attention, its routed and busy forms, a channel's ring and counter (the counter takes the seal's place), the
//      person's emblem, the extensions' emblems and line, the owner, the shield, the ronda, "não suspender", from afar, the eye
//      of the quick view, the note being saved, the states; a long title cut; the mouse over each tab; no tab shrinks beside
//      another, and in a strip too narrow for the active one alone only its title does;
//   4. the Regency's desk: the Regency and the docked Workbench are fixed (a pin, no ×), beside an effort's tab;
//   5. the "+N" lists the types that used to stay out of it, with the icon of their tab;
//   6. renaming a tab of another desk shows it and opens the field with the keyboard;
//   7. restarted with two extensions off: a tab of a disabled extension and the Workbench loose, beside the restored ones.
// Nothing stops at the first difference (nor at a step that fails): everything is listed at the end, with its numbers.
// Screenshots go to TETHER_SHOT_DIR (default test/e2e/artifacts): tab-gallery-*.png; the strips are cut in rows, enlarged.
// Run alone: node --test --test-force-exit test/e2e/app.tab-gallery.test.ts   (TETHER_GALLERY_NOBUILD=1 keeps the app/dist of a
// build made with TETHER_TEST_EXTENSIONS=1). Every kill goes through test/kill.ts; the daemon here is closed in-process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { MODERATOR_NAME } from '../../extensions/channels/daemon/notices.ts'
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID as EFFORTS_ID } from '../../extensions/efforts/manifest.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { removeHome, sleep, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'
import { clickCtxItem } from './ctx-menu-helpers.ts'
import { checkTab, compareTabs, Problems, readTabs, saveStack, stripPieces, summary, TITLE_MAX, TOLERANCE, type TabReading } from './tab-gallery-kit.ts'

type Marks = { unread: number; toMe: number; seal: boolean }
type Hooks = {
  panelIds(): string[]
  activate(id: string): void
  activeDesk(): string
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  movePaneToDesk(id: string, deskId: string): void
  deskOf(id: string): string | undefined
  groupOf(id: string): string | undefined
  slots(): SlotState[]
  applyState(slot: SlotState): void
  openSlot(id: string): void
  closePanel(id: string): void
  newTab(): void
  openFile(path: string): Promise<void>
  openFolder(path: string): void
  openNote(path: string): Promise<void>
  notes(): { id: string; text: string }[]
  openPreview(side: boolean): string | undefined
  openSettings(): unknown
  openKeybindings(): unknown
  openPerf(): unknown
  runCommand(id: string): Promise<string>
  togglePad(id: string): void
  processesOpenPad(): void
  browserNewTabOn(url: string | undefined, deskId: string): Promise<{ ok: boolean; tabId?: string; why?: string }>
  browserNewTabFor(slotId: string, deskId: string): Promise<{ ok: boolean; tabId?: string; why?: string }>
  peekPane(id: string, over?: string): void
  peekState(): { open: boolean }
  startRename(id: string): void
  ext: {
    channels: { open(id: string, name?: string): void; marks(id: string): Marks }
    soul: { openChat(folder: string): void }
    efforts: { open(): void; openEffort(id: string): void; request(name: string, args?: unknown): Promise<{ id: string }> }
    'door-probe': {
      emblem(paneId: string, emblem: { icon: string; hue?: number; tooltip: string; label?: string; clickable?: boolean } | undefined): void
      raiseAttention(paneId: string): void
      tabLine(paneId: string, hue: number | undefined): void
    }
  }
}
declare const window: { __tether: Hooks; innerWidth: number; innerHeight: number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const CLI = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.TETHER_SHOT_DIR ?? join(root, 'test', 'e2e', 'artifacts')
const REGENCY_DESK = 'regency.main'
const REGENCY_PANE = 'regency:main'
const WORKBENCH_PANE = 'efforts:workbench'
const SEARCH_PAD = '.pad[data-pad="search.view"]'
const SIZES = [{ w: 1366, h: 768 }, { w: 1920, h: 1080 }, { w: 800, h: 600 }] as const
const SCHEMES = ['dark', 'light'] as const
type Scheme = typeof SCHEMES[number]
const SCHEME_NAME: Record<Scheme, string> = { dark: 'escuro', light: 'claro' }
const LONG_TITLE = 'Revisão completa da migração de todas as abas do tether para a aba única'
/** A 16x16 square, the favicon of the page served here. */
const ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mP4z8BAEmIY1TCqYfhqAACQ+f8B8u7oVwAAAABJRU5ErkJggg=='

const PROC = `
console.log('pronto')
if (process.argv[2] === 'falha') setTimeout(() => process.exit(3), 400)
else setInterval(() => console.log('tick'), 2000)
`

/** `/lenta` never answers: its tab stays loading. */
function servePages(): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    if (req.url === '/lenta') return
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Página da pessoa</title><link rel="icon" href="${ICON}"><h1>PÁGINA</h1>`)
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, base: `http://localhost:${(server.address() as AddressInfo).port}` })))
}

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_E2E_SCALE = '2'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  app.context().on('dialog', () => {})
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
  try { await page.waitForSelector('#conn.on', { timeout: 30_000 }) } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
  return { app, page }
}

/** One run of the app and what the steps do in it. */
class Gallery {
  readonly app: ElectronApplication
  readonly page: Page
  readonly problems: Problems
  /** The terminal every tab is compared with. */
  readonly ref: string
  scheme: Scheme = 'dark'
  size = ''

  constructor(app: ElectronApplication, page: Page, problems: Problems, ref: string) {
    this.app = app
    this.page = page
    this.problems = problems
    this.ref = ref
  }

  /** A step that fails is a problem of its own, with a capture; the next ones still run. */
  async step(what: string, run: () => Promise<void>): Promise<void> {
    console.log(`step: ${what}`)
    try { await run() } catch (e) {
      this.problems.add(`step failed: ${what}`, (e as Error).stack?.split('\n').filter(l => !l.includes('node:internal')).slice(0, 6).join(' / ') ?? String(e), this.where(what))
      await this.page.screenshot({ path: join(SHOTS, `debug-${what.replace(/[^\p{L}\d]+/gu, '-')}.png`), scale: 'css' }).catch(() => {})
      // What it left open must not cover the next steps. Only then: Esc in an empty pane closes the pane.
      for (let i = 0; i < 2; i++) {
        if (await this.page.locator('#ctx-menu, dialog[open], #peek').filter({ visible: true }).count() > 0) await this.page.keyboard.press('Escape')
      }
    }
  }

  async until(what: string, fn: () => Promise<unknown>, ms = 15_000): Promise<void> {
    const end = Date.now() + ms
    let last: unknown
    while (Date.now() < end) {
      try { if (await fn()) return } catch (e) { last = e }
      await sleep(100)
    }
    throw new Error(`timeout: ${what}${last ? ` (${(last as Error).message})` : ''}`)
  }

  /** The strip has measured itself and no tab is glowing. */
  async settle(): Promise<void> {
    await this.page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))))
    await this.page.waitForFunction(() => document.querySelector('.dv-tab.attention-tab') === null)
  }

  async activate(id: string): Promise<void> {
    await this.page.evaluate(i => window.__tether.activate(i), id)
    await this.page.waitForFunction(i => document.querySelector(`.dv-tab.dv-active-tab .tether-tab[data-slot="${CSS.escape(i)}"]`) !== null, id)
    await this.settle()
  }

  async toDesk(id: string): Promise<void> {
    await this.page.evaluate(d => window.__tether.switchDesk(d), id)
    await this.page.waitForFunction(d => window.__tether.activeDesk() === d, id)
    await this.settle()
  }

  async read(id: string): Promise<TabReading> {
    const tabs = await readTabs(this.page)
    const t = tabs.find(x => x.id === id)
    assert.ok(t, `the tab ${id} is on screen, among ${tabs.map(x => x.id).join(', ')}`)
    return t
  }

  where(what: string): string { return `${what}, ${SCHEME_NAME[this.scheme]}, ${this.size}` }

  /** Leaves a window wide enough for the theme's button (a narrow one hides it): resize after it. */
  async theme(scheme: Scheme): Promise<void> {
    if (!await this.page.locator('#btn-theme').isVisible()) await this.resize(1366, 768)
    await this.page.click('#btn-theme')
    await this.page.click(`#ctx-menu li[data-row-id="theme.${scheme}"]`)
    await this.page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
    this.scheme = scheme
    await sleep(300)
  }

  /** The window at this size (a fractional display scale may round it by a pixel). */
  async resize(w: number, h: number): Promise<void> {
    await this.app.evaluate(({ BrowserWindow }, s) => { const win = BrowserWindow.getAllWindows()[0]!; win.unmaximize(); win.setContentSize(s.w, s.h) }, { w, h })
    await this.page.waitForFunction(s => Math.abs(window.innerWidth - s.w) <= 1 && Math.abs(window.innerHeight - s.h) <= 1, { w, h })
    this.size = `${w}x${h}`
    await this.settle()
  }

  /** Each tab of `ids` active once, compared with the terminal active; every tab beside it, with the terminal inactive. */
  async round(what: string, ids: readonly string[]): Promise<TabReading> {
    await this.page.mouse.move(2, 2)
    await this.activate(this.ref)
    const refActive = await this.read(this.ref)
    checkTab(refActive, this.where(what), this.problems)
    for (const id of ids) {
      await this.activate(id)
      let tabs = await readTabs(this.page)
      if (!tabs.some(t => t.id === this.ref)) {
        // The terminal went to the "+N": used just before, it stays.
        await this.activate(this.ref)
        await this.activate(id)
        tabs = await readTabs(this.page)
      }
      const beside = tabs.find(t => t.id === this.ref)
      assert.ok(tabs.find(t => t.id === id)?.active, `${id} is the active tab`)
      assert.ok(beside && !beside.active, `the terminal's tab is beside ${id}`)
      for (const t of tabs) {
        checkTab(t, this.where(what), this.problems)
        if (!t.active) { compareTabs(beside, t, this.where(`${what}, inativa`), this.problems, true); continue }
        // The ground of an active tab follows its group's content (checkTab); everything else is the same in all of them.
        compareTabs(refActive, { ...t, dvBackground: refActive.dvBackground }, this.where(`${what}, ativa`), this.problems, true)
      }
    }
    return refActive
  }

  /** Every tab on screen now, checked by itself and against the terminal's beside it (inactive). */
  async checkNow(what: string): Promise<TabReading[]> {
    const tabs = await readTabs(this.page)
    const beside = tabs.find(t => t.id === this.ref && !t.active)
    for (const t of tabs) {
      checkTab(t, this.where(what), this.problems)
      if (beside && !t.active && !t.hover) compareTabs(beside, t, this.where(what), this.problems, true)
    }
    return tabs
  }

  /** The mouse over each inactive tab on screen: the same colours as the terminal under the mouse, and the × shows. */
  async hover(): Promise<void> {
    const tabs = (await readTabs(this.page)).filter(t => !t.active)
    const over = async (t: TabReading): Promise<TabReading> => {
      await this.page.mouse.move(t.screen.left + 30, t.screen.top + t.screen.height / 2)
      await this.settle()
      const now = await this.read(t.id)
      if (!now.hover) this.problems.add(`${t.type} hover`, 'the mouse is not over it', this.where('mouse em cima'))
      return now
    }
    const first = tabs.find(t => t.id === this.ref)
    assert.ok(first, 'the terminal is inactive and on screen')
    const refHover = await over(first)
    for (const t of tabs) {
      if (t.id === this.ref) continue
      const now = await over(t)
      checkTab(now, this.where('mouse em cima'), this.problems)
      compareTabs(refHover, now, this.where('mouse em cima'), this.problems, true)
    }
    await this.page.mouse.move(2, 2)
  }

  async shotStrip(id: string, name: string): Promise<void> {
    await saveStack(this.app, await stripPieces(this.page, id), join(SHOTS, `tab-gallery-${name}.png`))
  }

  /** The strip as it is now, to be saved with `saveStrips` (alone or under another). */
  strip(id: string): Promise<string[]> { return stripPieces(this.page, id) }

  async saveStrips(pieces: readonly string[], name: string): Promise<void> {
    await saveStack(this.app, pieces, join(SHOTS, `tab-gallery-${name}.png`))
  }

  shotWindow(name: string): Promise<Buffer> {
    return this.page.screenshot({ path: join(SHOTS, `tab-gallery-${name}.png`), scale: 'css' })
  }
}

test('tab gallery: the tab of every type of pane is the same tab', { timeout: 900_000 }, async () => {
  if (process.env.TETHER_GALLERY_NOBUILD !== '1') {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
    assert.equal(build.status, 0, 'app build failed')
  }
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts', 'door-probe'] } })) // all three are off until the settings turn them on
  const pipe = uniquePipe(home)
  // tether-procd is started by the daemon here: what it starts must not think it is under node's test runner.
  const testContext = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT
  const work = join(home, 'obra')
  mkdirSync(work, { recursive: true })
  const file = (name: string, content: string | Buffer): string => { const p = join(work, name); writeFileSync(p, content); return p }
  const noteFile = file('anotações.txt', 'linha um\n')
  const mdFile = file('planta.md', '# Planta\n\ntexto\n')
  const htmlFile = file('planta.html', '<!doctype html><title>Planta</title><h1>Planta</h1>')
  const pngFile = file('planta.png', Buffer.from(ICON.slice(ICON.indexOf(',') + 1), 'base64'))
  file('busca.ts', 'const TROCAQ = 1\n')
  const procFile = join(home, 'proc.mjs')
  writeFileSync(procFile, PROC)

  const problems = new Problems()
  const logs: string[] = []
  const owned: Owned[] = []
  const pages = await servePages()
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '1'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []

  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    log: m => logs.push(m),
  })
  const chApi = door.apiFor('channels', own)
  own.add(chApi.delivery.enable())
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: chApi.events, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  for (const d of registerChannelRequests(chApi, Promise.resolve(ch))) own.add(d)
  const efApi = door.apiFor(EFFORTS_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: efApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: efApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: efApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(efApi, Promise.resolve(ctx))) own.add(d)

  const cli = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const env: NodeJS.ProcessEnv = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    for (const k of ['TETHER_SLOT_ID', 'TETHER_PROCD_PIPE', 'TETHER_CLAUDE_ARGS']) delete env[k]
    env.TETHER_HOME = home
    env.TETHER_PIPE = pipe
    return new Promise(res => execFile(process.execPath, [CLI, ...args], { env, cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000 },
      (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  }
  const ok = async (...args: string[]): Promise<string> => { const r = await cli(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }

  let app: ElectronApplication | undefined
  try {
    // ---------- the records: agents, channels, processes ----------
    const agent = async (name: string): Promise<string> => {
      const id = (await chApi.slots.create({ kind: 'claude', cwd: work, name })).slotId
      await waitUntil(() => chApi.slots.get(id)?.status === 'running' && chApi.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      await waitUntil(() => chApi.delivery.pathOf(id) === 'inside', 30_000, `${name} opened its stream`)
      return id
    }
    const ref = (await chApi.slots.create({ kind: 'shell', cwd: work, name: 'terminal' })).slotId
    const marked = await agent('conferente')
    const waiting = await agent('mestra')
    const busy = await agent(LONG_TITLE)
    const routed = await agent('servente')
    const channel = async (name: string): Promise<string> => {
      const made = await ch.create(USER, { name })
      assert.ok(made.ok)
      assert.ok((await ch.join(USER, made.channel.id, marked)).ok)
      return made.channel.id
    }
    const toMe = await channel('conferencia')
    const toAll = await channel('avisos')
    for (const name of ['servidor', 'parado', 'falha']) await ok('proc', 'start', name, '--', 'node', procFile, name)
    await ok('proc', 'stop', 'parado')
    for (const p of JSON.parse(await ok('proc', 'ls', '--json')) as { pid?: number }[]) {
      const o = p.pid ? await claim(p.pid, { cmdIncludes: procFile, what: 'process fixture' }).catch(() => undefined) : undefined
      if (o) owned.push(o)
    }

    // ---------- 1. every type opened in one strip ----------
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    const g = new Gallery(app, page, problems, ref)
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.request === 'function' && typeof window.__tether.ext?.channels?.marks === 'function'
      && typeof window.__tether.ext?.['door-probe']?.tabLine === 'function')
    await g.resize(1920, 1080)
    // Opened here, each one is a tab of the same strip (a pane the daemon asks for is born beside the others, in a group of its own).
    for (const id of [ref, marked, waiting, busy, routed]) {
      await page.waitForFunction(p => window.__tether.slots().some(s => s.slotId === p), id)
      await page.evaluate(p => { window.__tether.openSlot(p) }, id)
      await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
      assert.equal(await page.evaluate(p => window.__tether.groupOf(p), id), await page.evaluate(p => window.__tether.groupOf(p), ref), 'the terminals share a strip')
    }
    const desk = await page.evaluate(() => window.__tether.activeDesk())
    /** The panes opened, by what they are; one that did not open is a problem and is not here. */
    const panes = new Map<string, string>()
    const pane = (what: string): string => { const id = panes.get(what); assert.ok(id, `${what} was opened`); return id }
    /** Opens a pane of `type` from the terminal (so it is born in its strip). */
    const open = (what: string, type: string, run: () => Promise<unknown>): Promise<void> => g.step(`abrir ${what}`, async () => {
      const before = new Set(await page.evaluate(() => window.__tether.panelIds()))
      await g.activate(ref)
      await run()
      await g.until(`a ${type} pane`, async () => {
        const all = await page.evaluate(t => [...document.querySelectorAll<HTMLElement>(`.tether-tab[data-pane-type="${t}"]`)].map(e => e.dataset.slot ?? ''), type)
        const id = all.find(x => !before.has(x))
        if (id) panes.set(what, id)
        return id !== undefined
      })
      assert.equal(await page.evaluate(i => window.__tether.groupOf(i), pane(what)), await page.evaluate(i => window.__tether.groupOf(i), ref), `${what} is in the terminal's strip`)
    })
    /** These open in the quick view; its "Abrir nesta mesa" makes them a tab. */
    const openScreen = (what: string, type: string, run: () => Promise<unknown>): Promise<void> => open(what, type, async () => { await run(); await page.click('#peek .peek-open') })
    await open('vazia', 'empty', () => page.evaluate(() => window.__tether.newTab()))
    await openScreen('extensões', 'extensions', () => page.evaluate(() => window.__tether.runCommand('extensions.show')))
    await open('nota', 'note', () => page.evaluate(p => window.__tether.openNote(p), noteFile))
    await open('nota md', 'note', () => page.evaluate(p => window.__tether.openNote(p), mdFile))
    await open('prévia md', 'md-preview', async () => {
      const id = pane('nota md')
      await g.until('the markdown note', () => page.evaluate(i => window.__tether.notes().some(n => n.id === i && n.text.includes('Planta')), id))
      await g.activate(id)
      await page.evaluate(() => window.__tether.openPreview(false))
    })
    await open('prévia html', 'html-preview', () => page.evaluate(p => window.__tether.openFile(p), htmlFile))
    await open('prévia imagem', 'image-preview', () => page.evaluate(p => window.__tether.openFile(p), pngFile))
    const web = (what: string, run: () => Promise<{ ok: boolean; why?: string }>): Promise<void> =>
      open(what, 'web', async () => { const r = await run(); assert.equal(r.ok, true, `browser tab: ${r.why ?? ''}`) })
    await web('navegador', () => page.evaluate(a => window.__tether.browserNewTabOn(a.url, a.desk), { url: `${pages.base}/`, desk }))
    await web('navegador carregando', () => page.evaluate(a => window.__tether.browserNewTabOn(a.url, a.desk), { url: `${pages.base}/lenta`, desk }))
    await web('navegador do agente', () => page.evaluate(a => window.__tether.browserNewTabFor(a.slot, a.desk), { slot: marked, desk }))
    await open('canal', 'channel', () => page.evaluate(c => window.__tether.ext.channels.open(c, 'conferencia'), toMe))
    await open('canal avisos', 'channel', () => page.evaluate(c => window.__tether.ext.channels.open(c, 'avisos'), toAll))
    await open('soul em chat', 'soul-chat', () => page.evaluate(() => { window.__tether.ext.soul.openChat('C:\\') }))
    const makeEffort = async (title: string): Promise<string> => (await page.evaluate(a => window.__tether.ext.efforts.request('create', a), { title, owner: marked })).id
    const e1 = await makeEffort('Levantar a planta')
    const e2 = await makeEffort('Cobrir a laje')
    await open('frente', 'efforts-effort', () => page.evaluate(i => window.__tether.ext.efforts.openEffort(i), e1))
    await page.evaluate(() => window.__tether.processesOpenPad())
    for (const name of ['servidor', 'parado', 'falha']) {
      await open(`processo ${name}`, 'process', async () => {
        if (name !== 'servidor') {
          // An ended process lives in "Fechados", whose rows have only "Saída": the pad's own gesture for the tab is the menu action.
          await page.evaluate(n => (window as unknown as { __tether: { processesMenuRun(n: string, a: string): void } }).__tether.processesMenuRun(n, 'pane'), name)
          return
        }
        // "Abrir em guia" (the row's ⋯): the process as a tab.
        await page.evaluate(() => (window as unknown as { __tether: { processesPadExpand(): void } }).__tether.processesPadExpand())
        const row = page.locator('#pads div[data-pad="processes.list"] .rpad-row[data-key="r:servidor"]')
        await row.hover() // the row's actions show on hover (the pads' mold)
        await row.locator('button[data-ract="more"]').click()
        await page.locator('#ctx-menu li[data-row-id="processes.pane"]').click()
      })
    }
    await page.evaluate(() => window.__tether.togglePad('processes.list'))
    await openScreen('configurações', 'settings', () => page.evaluate(() => { window.__tether.openSettings() }))
    await openScreen('atalhos', 'keybindings', () => page.evaluate(() => { window.__tether.openKeybindings() }))
    await openScreen('desempenho', 'perf', () => page.evaluate(() => { window.__tether.openPerf() }))
    const all = [...panes.values()]
    console.log(`panes: ${[...panes].map(([what, id]) => `${what}=${id}`).join(', ')}`)

    // ---------- 2. active and inactive, three sizes, two themes ----------
    for (const scheme of SCHEMES) {
      for (const s of SIZES) {
        await g.step(`galeria ${SCHEME_NAME[scheme]} ${s.w}x${s.h}`, async () => {
          if (s === SIZES[0]) { await g.resize(s.w, s.h); await g.theme(scheme) }
          await g.resize(s.w, s.h)
          console.log(`reference (terminal, active, ${g.scheme}, ${g.size}): ${summary(await g.round('galeria', all))}`)
          await g.activate(all.at(-1)!)
          console.log(`reference (terminal, inactive): ${summary(await g.read(ref).catch(async () => { await g.activate(ref); await g.activate(all.at(-1)!); return g.read(ref) }))}`)
        })
      }
    }

    // ---------- 3. the marks ----------
    const slotOf = async (id: string): Promise<SlotState> => {
      const s = (await page.evaluate(() => window.__tether.slots())).find(x => x.slotId === id)
      assert.ok(s)
      return s
    }
    const put = async (id: string, patch: Partial<SlotState>): Promise<void> => {
      const s = { ...await slotOf(id), ...patch }
      await page.evaluate(x => window.__tether.applyState(x), s)
    }
    const speak = async (c: string, body: string, to?: string[]): Promise<void> => {
      const r = await ch.say(marked, c, { body, ...(to ? { to } : {}) })
      assert.ok(r.ok, JSON.stringify(r))
    }
    const marks = (c: string): Promise<Marks> => page.evaluate(i => window.__tether.ext.channels.marks(i), c)
    const has = (id: string, selector: string): Promise<number> => page.locator(`.tether-tab[data-slot="${id}"] ${selector}`).count()
    const menu = async (id: string, label: string): Promise<void> => {
      await g.activate(id)
      await page.locator(`.tether-tab[data-slot="${id}"]`).click({ button: 'right' })
      await clickCtxItem(page, label)
    }
    await g.resize(1920, 1080)
    await g.step('não suspender', () => menu(marked, 'Não suspender'))
    for (const id of [waiting, panes.get('frente')]) {
      await g.step(`emblema da pessoa ${id ?? ''}`, async () => {
        assert.ok(id)
        await menu(id, 'Emblema…')
        await page.locator('#ctx-menu li[role=menuitemcheckbox]', { hasText: 'Cliente' }).click()
        await page.locator('#ctx-menu').waitFor({ state: 'detached' })
      })
    }
    await g.step('emblemas de extensão', () => page.evaluate(p => {
      const probe = window.__tether.ext['door-probe']
      probe.emblem(p.channel, { icon: 'puzzle-piece', hue: 200, tooltip: 'Emblema da sonda' })
      probe.emblem(p.effort, { icon: '', label: 'K', hue: 30, tooltip: 'Comandada por K', clickable: true })
      probe.tabLine(p.effort, 30)
      probe.raiseAttention(p.process)
    }, { channel: pane('canal'), effort: pane('frente'), process: pane('processo parado') }))

    /** The terminals in the states only a daemon's message brings, and lines in the channels, which nobody is looking at. */
    const light = async (): Promise<void> => {
      const now = Date.now()
      await put(marked, {
        unsafe: true, attention: undefined, afar: {},
        ronda: { v: 1, intervalMs: 600_000, createdAt: new Date(now).toISOString(), nextAt: new Date(now + 600_000).toISOString(), channel: 'listening' },
      })
      await put(waiting, { attention: 'waiting' })
      await put(busy, { attention: undefined, turn: 'busy', busySince: new Date(now).toISOString() })
      await put(routed, { attention: undefined, turn: undefined, attentionFor: { slotId: marked, value: 'waiting' } })
      await speak(toMe, 'mais um comentário')
      await speak(toMe, 'pode aprovar?', [MODERATOR_NAME])
      await speak(toAll, 'bom dia a todos')
      const [conf, news] = [pane('canal'), pane('canal avisos')]
      await g.until('the channels\' marks', async () => (await marks(toMe)).seal && (await has(conf, '.tab-count')) === 1 && (await has(conf, '.tab-unread')) === 1 && (await has(news, '.tab-unread')) === 1)
      await g.settle()
    }
    for (const scheme of SCHEMES) {
      await g.step(`marcas ${SCHEME_NAME[scheme]}`, async () => {
        await g.theme(scheme)
        await g.resize(1920, 1080)
        const [on, stopped, failed] = ['servidor', 'parado', 'falha'].map(n => pane(`processo ${n}`)) as [string, string, string]
        const [effort, theirs, slow, person, news, conf] = ['frente', 'navegador do agente', 'navegador carregando', 'navegador', 'canal avisos', 'canal'].map(pane) as [string, string, string, string, string, string]
        // The last ones used are the ones on screen. No tab shrinks, so they do not all fit in one strip: first the ones
        // whose marks end when they are activated; the marks of `others` stay, and they come in the second pass.
        const others = [failed, person, slow, theirs, effort]
        for (const id of [...others, on, stopped, news, conf, routed, busy, waiting, marked, ref]) await g.activate(id)
        await page.mouse.move(2, 2)
        await light()
        let tabs = await g.checkNow('marcas')
        const tab = (id: string): TabReading => { const t = tabs.find(x => x.id === id); assert.ok(t, `${id} is on screen among ${tabs.map(x => x.id).join(', ')}`); return t }
        const shows = (id: string, ...what: string[]): void => {
          const parts = tab(id).parts.flatMap(p => p.what.split('.'))
          for (const w of what) if (!parts.includes(w)) problems.add(`${tab(id).type} lacks ${w}`, `it shows ${parts.join(', ')}`, g.where('marcas'))
        }
        shows(marked, 'unsafe', 'ronda-mark', 'pin-mark', 'afar-mark')
        // The seal (`.attn`) sits on the corner of `.lead` and takes no width: it is no part of the tab, `seal` reads it.
        shows(waiting, 'emb-chip')
        assert.match(tab(waiting).seal, /waiting/)
        assert.match(tab(busy).seal, /busy/)
        assert.match(tab(routed).seal, /routed/)
        shows(conf, 'ext-emblem', 'tab-unread', 'tab-count')
        assert.notEqual(tab(conf).attention, '', 'the channel does ask for attention')
        assert.equal(tab(conf).seal, '', 'and its counter speaks for the seal')
        shows(news, 'tab-unread')
        for (const id of [on, stopped]) shows(id, 'tab-process')
        assert.match(tab(stopped).seal, /done|waiting/, 'the process asks for attention, by the probe')
        assert.equal(tab(busy).text.value, LONG_TITLE)
        assert.ok(tab(busy).text.clipped, 'the long title is cut')
        assert.ok(Math.abs(tab(busy).text.width - TITLE_MAX) <= TOLERANCE, `the long title takes its most: ${tab(busy).text.width}`)

        // The capture has the mouse over the process that is on.
        const under = tab(on).screen
        await page.mouse.move(under.left + 30, under.top + under.height / 2)
        await g.settle()
        const firstStrip = await g.strip(ref)
        if (scheme === 'light') await g.shotWindow('janela-marcas-claro-1920x1080')
        await g.activate(busy)
        await g.hover()

        // Second pass: `others`, which the strip above may hide (the first used). Each active once, then another tab
        // takes its place, so they are inactive and on screen; every tab on screen is measured again.
        await page.mouse.move(2, 2)
        for (const id of [...others, ref]) await g.activate(id)
        tabs = await g.checkNow('marcas, segunda passada')
        for (const id of others) assert.ok(!tab(id).active, `${id} is inactive`)
        for (const id of [theirs, person]) shows(id, 'tab-owner')
        shows(slow, 'tab-owner', 'loading')
        shows(failed, 'tab-process')
        shows(effort, 'emb-chip', 'ext-emblem')
        assert.ok(tab(effort).extLine, 'the effort has the extension\'s line')
        await g.saveStrips([...firstStrip, ...await g.strip(ref)], `marcas-com-mouse-em-processo-${SCHEME_NAME[scheme]}-1920x1080`)
        await g.activate(effort)
        await g.hover()
      })
      await g.step(`marcas apertadas ${SCHEME_NAME[scheme]}`, async () => {
        await g.resize(800, 600)
        for (const id of [pane('frente'), marked, waiting]) { await g.activate(id); await g.checkNow('marcas, ativa') }
        await g.activate(ref)
        const t = (await g.checkNow('marcas apertadas')).find(x => x.id === marked)
        console.log(`crowded tab at 800x600: ${t ? `${t.box.width} px wide, ${t.text.width} px of text, ${JSON.stringify(t.parts.map(p => [p.what, p.inkLeft, p.inkRight]))}` : 'not on screen'}`)
        if (scheme === 'dark') await g.shotStrip(ref, 'marcas-apertadas-escuro-800x600')
        await g.resize(1920, 1080)
      })
    }

    await g.step('estados do agente', async () => {
      await g.activate(routed)
      await g.activate(ref)
      const before = await slotOf(routed)
      for (const status of ['queued', 'starting', 'error', 'exited'] as const) {
        const error: SlotState['error'] = status === 'error' ? { code: 'spawn-failed', message: 'falhou' } : undefined
        await page.evaluate(x => window.__tether.applyState(x), { ...before, status, ...(error ? { error } : {}) })
        await g.settle()
        const t = (await g.checkNow(`estado ${status}`)).find(x => x.id === routed)
        if (!t?.parts.some(p => p.what === `dot.${status}`)) problems.add(`terminal state ${status}`, `no dot: ${t?.parts.map(p => p.what).join(', ') ?? 'not on screen'}`, g.where('estados'))
      }
      await page.evaluate(x => window.__tether.applyState(x), before)
    })
    await g.step('nota gravando', async () => {
      const note = pane('nota')
      await g.activate(note)
      await page.locator('.note-panel .monaco-editor .view-lines').filter({ visible: true }).first().click()
      const [tabs] = await Promise.all([readTabs(page, { id: note, selector: '.tab-saving', ms: 5_000 }), page.keyboard.type('x')])
      const t = tabs.find(x => x.id === note)
      assert.ok(t, 'the note is on screen')
      assert.ok(t.parts.some(p => p.what === 'tab-saving'), `the note says it is being saved: ${t.parts.map(p => p.what).join(', ')}`)
      checkTab(t, g.where('nota gravando'), problems)
      await g.until('the note is saved', async () => (await has(note, '.tab-saving')) === 0)
    })
    await g.step('guia espiada', async () => {
      const note = pane('nota')
      await g.activate(note)
      await g.activate(ref)
      await page.evaluate(a => window.__tether.peekPane(a.note, a.over), { note, over: `.panel[data-slot-id="${ref}"]` })
      await page.waitForSelector(`.tether-tab[data-slot="${note}"] .peek-mark`)
      await g.settle()
      const t = (await g.checkNow('guia espiada')).find(x => x.id === note)
      assert.ok(t?.parts.some(p => p.what === 'peek-mark'), `the eye is on the note: ${t?.parts.map(p => p.what).join(', ')}`)
      await page.locator('#peek .peek-close').filter({ visible: true }).first().click()
      await page.waitForFunction(() => !window.__tether.peekState().open)
    })

    // The strip's header gets a width of its own (the window is not touched): room for the long-titled tab alone, then less,
    // then more, always too little for a second tab, and at last the whole strip again.
    await g.step('faixa estreita, só a ativa', async () => {
      await g.resize(1920, 1080)
      await g.activate(ref)
      await g.activate(busy)
      const whole = await g.read(busy)
      assert.ok(!whole.alone && Math.abs(whole.text.width - TITLE_MAX) <= TOLERANCE, `beside others, the whole title: ${JSON.stringify(whole.text)}`)
      /** The header with this much room for the tabs (undefined: its own width again). */
      const room = async (px: number | undefined): Promise<TabReading[]> => {
        await page.evaluate(a => {
          const head = document.querySelector(`.tether-tab[data-slot="${CSS.escape(a.id)}"]`)!.closest<HTMLElement>('.dv-tabs-and-actions-container')!
          // Everything of the row but the tabs and the empty ground; the void goes first when the row is short.
          const outer = (el: Element): number => { const s = getComputedStyle(el); return el.getBoundingClientRect().width + parseFloat(s.marginLeft) + parseFloat(s.marginRight) }
          const rest = [...head.children].filter(el => getComputedStyle(el).display !== 'none' && !el.matches('.dv-scrollable, .dv-tabs-container, .dv-void-container'))
          head.style.maxWidth = a.px === undefined ? '' : `${rest.reduce((sum, el) => sum + outer(el), 0) + a.px}px`
        }, { id: busy, px })
        await g.settle()
        return g.checkNow(`faixa estreita, ${px ?? 'toda'}`)
      }
      const only = (tabs: TabReading[]): TabReading => {
        assert.deepEqual(tabs.map(t => [t.id, t.active, t.alone]), [[busy, true, true]], 'only the active tab is on screen')
        return tabs[0]!
      }
      try {
        // Twice: the "+N" may get wider when its count grows, and the second one already counts that.
        await room(whole.box.width + 30)
        const fits = only(await room(whole.box.width + 30))
        assert.ok(Math.abs(fits.box.width - whole.box.width) <= TOLERANCE, `alone and with room, it does not shrink: ${fits.box.width} of ${whole.box.width}`)
        const squeezed = only(await room(whole.box.width - 60))
        assert.ok(Math.abs(squeezed.box.width - (whole.box.width - 60)) <= 1, `it shrinks to the room: ${squeezed.box.width} of ${whole.box.width - 60}`)
        assert.ok(Math.abs(squeezed.text.width - (TITLE_MAX - 60)) <= 1, `and only its title gives way: ${squeezed.text.width}`)
        await g.shotStrip(busy, 'faixa-estreita-so-a-ativa-escuro')
        const back = only(await room(whole.box.width + 30))
        assert.ok(Math.abs(back.box.width - whole.box.width) <= TOLERANCE, `with room again, its whole width: ${back.box.width} of ${whole.box.width}`)
      } finally {
        await room(undefined)
      }
      const now = await g.read(busy)
      assert.ok(!now.alone && Math.abs(now.box.width - whole.box.width) <= TOLERANCE, `the others are back beside it: ${JSON.stringify(now.box)}`)
      await g.activate(ref)
    })

    // ---------- the gallery itself: every type side by side, in rows ----------
    for (const scheme of SCHEMES) {
      await g.step(`imagem dos tipos ${SCHEME_NAME[scheme]}`, async () => {
        await g.theme(scheme)
        await g.resize(1920, 1080)
        const pieces: string[] = []
        // No tab shrinks: three rows, so that each one shows all of its tabs.
        const third = Math.ceil(all.length / 3)
        for (const ids of [all.slice(0, third), all.slice(third, 2 * third), all.slice(2 * third)]) {
          // The last one of each row is left in front, so a row's active tab is not the terminal.
          for (const id of [ref, ...ids]) await g.activate(id)
          await page.mouse.move(2, 2)
          await g.settle()
          const shown = new Set((await g.checkNow('imagem dos tipos')).map(t => t.id))
          for (const id of [ref, ...ids]) assert.ok(shown.has(id), `${id} is in its row, among ${[...shown].join(', ')}`)
          pieces.push(...await stripPieces(page, ref))
        }
        await saveStack(g.app, pieces, join(SHOTS, `tab-gallery-tipos-ativa-e-inativas-${SCHEME_NAME[scheme]}-1920x1080.png`))
      })
    }
    await g.step('janela 1366x768', async () => {
      await g.theme('dark')
      await g.resize(1366, 768)
      await g.activate(pane('canal'))
      await g.shotWindow('janela-canal-ativo-escuro-1366x768')
    })

    // The replace preview is always born in a group of its own, on the right of the pane in front: it has a desk of its own here,
    // where a terminal comes to its strip.
    await g.step('prévia da substituição', async () => {
      await g.resize(1920, 1080)
      const place = await page.evaluate(d => window.__tether.createDesk('after', d), desk)
      await g.toDesk(place)
      await page.evaluate(f => window.__tether.openFolder(f), work)
      await page.evaluate(() => window.__tether.togglePad('search.view'))
      await page.waitForSelector(`${SEARCH_PAD}.shown .srw`)
      await page.evaluate(() => window.__tether.runCommand('search.toggle-replace'))
      await page.fill(`${SEARCH_PAD} .srw-field[aria-label="Substituir"]`, 'NOVOQ')
      await page.fill(`${SEARCH_PAD} .srw-field[aria-label="Pesquisar"]`, 'TROCAQ')
      await page.getByText('1 resultado em 1 arquivo').filter({ visible: true }).first().waitFor()
      await g.settle()
      await page.locator(`${SEARCH_PAD} .sr-scroll .sr-row.sr-match`).click({ position: { x: 60, y: 10 } })
      const preview = await page.waitForSelector('.tether-tab[data-pane-type="search.replace-preview"]').then(t => t.getAttribute('data-slot'))
      assert.ok(preview)
      await page.evaluate(() => window.__tether.togglePad('search.view'))
      // The blank pane a new desk starts with goes, and with it the split.
      await page.evaluate(d => { for (const id of window.__tether.panelIds()) if (id.startsWith('empty:') && window.__tether.deskOf(id) === d) window.__tether.closePanel(id) }, place)
      await page.waitForFunction(d => !window.__tether.panelIds().some(id => id.startsWith('empty:') && window.__tether.deskOf(id) === d), place)
      await g.activate(preview)
      await page.evaluate(a => window.__tether.movePaneToDesk(a.busy, a.place), { busy, place })
      await page.waitForFunction(a => window.__tether.groupOf(a.busy) !== undefined && window.__tether.groupOf(a.busy) === window.__tether.groupOf(a.preview), { busy, preview })
      const here = new Gallery(g.app, page, problems, busy)
      const pieces: string[] = []
      for (const scheme of SCHEMES) {
        await here.theme(scheme)
        for (const s of SIZES) {
          await here.resize(s.w, s.h)
          await here.round('prévia da substituição', [preview])
        }
        await here.resize(1920, 1080)
        for (const id of [preview, busy]) {
          await here.activate(id)
          pieces.push(...await stripPieces(page, id, 900))
        }
      }
      await saveStack(g.app, pieces, join(SHOTS, 'tab-gallery-previa-da-substituicao-ativa-e-inativa-escuro-e-claro-1920x1080.png'))
    })
    await g.step('de volta da prévia', async () => { await g.theme('dark'); await g.toDesk(desk) })

    // ---------- 4. the Regency's desk: the fixed tabs ----------
    await g.step('Regência', async () => {
      await g.resize(1920, 1080)
      await g.activate(ref)
      const reference = new Map<Scheme, TabReading>()
      for (const scheme of SCHEMES) { await g.theme(scheme); reference.set(scheme, await g.read(ref)) }
      await page.evaluate(d => window.__tether.runCommand(`desk.system.${d}`), REGENCY_DESK)
      await page.waitForFunction(d => window.__tether.activeDesk() === d, REGENCY_DESK)
      await page.evaluate(() => window.__tether.ext.efforts.open())
      await page.locator(`.ef-card[data-effort="${e2}"]`).filter({ visible: true }).click()
      const common = `effort:${e2}`
      await page.waitForFunction(p => document.querySelector(`.tether-tab[data-slot="${CSS.escape(p)}"]`) !== null, common)
      const fixed = [REGENCY_PANE, WORKBENCH_PANE]
      const pieces: string[] = []
      for (const scheme of SCHEMES) {
        await g.theme(scheme)
        for (const s of SIZES) {
          await g.resize(s.w, s.h)
          for (const id of [common, ...fixed]) {
            await g.activate(id)
            const tabs = (await readTabs(page)).filter(t => [common, ...fixed].includes(t.id))
            assert.ok(tabs.some(t => t.id === id && t.active), `${id} is in front`)
            const beside = tabs.find(t => t.id === common && !t.active)
            for (const t of tabs) {
              checkTab(t, g.where('Regência'), problems)
              compareTabs(reference.get(scheme)!, t, g.where('Regência'), problems, false)
              if (beside && !t.active) compareTabs(beside, t, g.where('Regência, ao lado da frente'), problems, true)
              if (fixed.includes(t.id) !== t.pin) problems.add(`${t.type} pin`, `fixed ${fixed.includes(t.id)}, pin ${t.pin}`, g.where('Regência'))
            }
          }
        }
        await g.resize(1920, 1080)
        await page.mouse.move(2, 2)
        for (const id of [common, REGENCY_PANE]) {
          await g.activate(id)
          pieces.push(...await stripPieces(page, id, 900))
        }
      }
      await saveStack(g.app, pieces, join(SHOTS, 'tab-gallery-regencia-e-bancada-fixadas-escuro-e-claro-1920x1080.png'))
    })
    await g.step('de volta à mesa', async () => { await g.theme('dark'); await g.toDesk(desk) })

    // ---------- 5. the "+N" ----------
    await g.step('lista do +N', async () => {
      await g.resize(800, 600)
      const once = ['canal', 'frente', 'processo servidor'].map(pane)
      for (const id of once) await g.activate(id)
      for (const what of ['configurações', 'atalhos', 'desempenho', 'nota', 'nota md', 'prévia md', 'vazia']) await g.activate(pane(what))
      await g.activate(ref)
      const visible = new Set((await readTabs(page)).map(t => t.id))
      await page.locator('.desk-layer:not(.inactive) .dv-tabs-and-actions-container .tab-more[data-action="more"]').filter({ visible: true }).first().click()
      await page.locator('#ctx-menu').waitFor()
      const rows = await page.evaluate(() => [...document.querySelectorAll('#ctx-menu li[role^=menuitem]')].map(li => ({ label: li.textContent?.trim() ?? '', svgs: [...li.querySelectorAll('svg')].map(s => s.innerHTML) })))
      await g.shotWindow('lista-mais-n-escuro-800x600')
      let listed = 0
      for (const id of once) {
        if (visible.has(id)) continue
        const tab = await page.evaluate(i => {
          const t = document.querySelector<HTMLElement>(`.tether-tab[data-slot="${CSS.escape(i)}"]`)!
          return { type: t.dataset.paneType ?? '', title: t.querySelector('.text')?.textContent ?? '', svg: t.querySelector('.kind svg')?.innerHTML ?? '' }
        }, id)
        const row = rows.find(r => r.label.startsWith(tab.title))
        if (!row) problems.add(`${tab.type} in the "+N"`, `missing: ${rows.map(r => r.label).join(' | ')}`, g.where('+N'))
        else if (!tab.svg || !row.svgs.includes(tab.svg)) problems.add(`${tab.type} icon in the "+N"`, 'it is not the icon of the tab', g.where('+N'))
        else listed++
      }
      console.log(`"+N": ${rows.length} rows, ${listed} of the types once left out: ${rows.map(r => r.label).join(' | ')}`)
      assert.ok(listed > 0, 'a type once left out is in the "+N"')
      await page.keyboard.press('Escape')
      await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    })

    // ---------- 6. rename out of sight ----------
    await g.step('renomear em outra mesa', async () => {
      await g.resize(1366, 768)
      const far = await page.evaluate(d => window.__tether.createDesk('after', d), desk)
      await page.evaluate(a => window.__tether.movePaneToDesk(a.id, a.far), { id: routed, far })
      await page.waitForFunction(a => window.__tether.deskOf(a.id) === a.far, { id: routed, far })
      await g.toDesk(desk)
      await page.evaluate(i => window.__tether.startRename(i), routed)
      const field = `.tether-tab[data-slot="${routed}"] input.rename`
      await page.waitForSelector(field)
      assert.equal(await page.evaluate(() => window.__tether.activeDesk()), far, 'the rename showed the tab of the other desk')
      for (const ms of [0, 300, 1000]) {
        await sleep(ms)
        assert.equal(await page.evaluate(f => { const el = document.querySelector(f); return el !== null && document.activeElement === el && el.checkVisibility({ visibilityProperty: true }) }, field), true, `the field has the keyboard after ${ms} ms more`)
      }
      await g.shotStrip(routed, 'renomear-outra-mesa-escuro-1366x768')
      await page.keyboard.press('Escape')
      await page.waitForSelector(field, { state: 'detached' })
    })
    await g.toDesk(desk)

    // ---------- 7. restarted with the Regency and the processes off ----------
    const layoutFile = join(home, 'layout.json')
    await g.until('the layout is saved', async () => { const l = readFileSync(layoutFile, 'utf8'); return all.every(id => l.includes(JSON.stringify(id))) })
    await sleep(1500)
    await killElectron(app, root)
    app = undefined
    const settingsFile = join(home, 'settings.json')
    let settings: Record<string, unknown> = {}
    try { settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, unknown> } catch { /* none yet */ }
    // The enabled list is kept: an extension in both lists is off.
    writeFileSync(settingsFile, JSON.stringify({ ...settings, extensions: { ...(settings.extensions as object | undefined), disabled: ['regency', 'processes'] } }))
    ;({ app, page } = await launch(home, pipe))
    const off = new Gallery(app, page, problems, ref)
    await off.step('Bancada solta e extensão desligada', async () => {
      await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
      await off.resize(1920, 1080)
      const proc = pane('processo servidor')
      await off.until('the desk is back', () => page.evaluate(i => window.__tether.panelIds().includes(i), proc))
      await off.activate(ref)
      await page.evaluate(() => window.__tether.ext.efforts.open())
      await page.waitForFunction(p => document.querySelector(`.tether-tab[data-slot="${CSS.escape(p)}"]`) !== null, WORKBENCH_PANE)
      await off.activate(WORKBENCH_PANE)
      const loose = await off.read(WORKBENCH_PANE)
      assert.deepEqual([loose.pin, loose.close !== undefined], [false, true], 'loose, the Workbench has a × and no pin')
      await off.activate(proc)
      await page.locator(`.ext-off-pane[data-extension-off-id="${proc}"]`).waitFor()
      const pieces: string[] = []
      for (const scheme of SCHEMES) {
        await off.theme(scheme)
        for (const s of SIZES) {
          await off.resize(s.w, s.h)
          await off.round('reiniciado', [WORKBENCH_PANE, proc, pane('canal'), pane('frente'), pane('nota')])
        }
        await off.resize(1920, 1080)
        for (const id of [WORKBENCH_PANE, proc]) {
          await off.activate(id)
          pieces.push(...await stripPieces(page, ref))
        }
      }
      await saveStack(off.app, pieces, join(SHOTS, 'tab-gallery-bancada-solta-e-extensao-desligada-escuro-e-claro-1920x1080.png'))
    })

    assert.equal(problems.size, 0, `${problems.size} problems (listed above)`)
  } finally {
    console.log(`problems: ${problems.size}\n${problems.lines().join('\n')}`)
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    try {
      const h = await cli(['proc', 'host', '--json'])
      const host = h.code === 0 ? JSON.parse(h.stdout) as { pid: number } | null : null
      if (host?.pid) { const o = await claim(host.pid, { cmdIncludes: home, what: 'tether-procd' }).catch(() => undefined); if (o) owned.push(o) }
      await cli(['proc', 'host', 'stop', '--force'])
    } catch { /* the host goes with its processes below */ }
    for (const o of owned) await killOwned(o, { tree: true }).catch(() => {})
    pages.server.closeAllConnections()
    pages.server.close()
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext
    await removeHome(home)
  }
})
