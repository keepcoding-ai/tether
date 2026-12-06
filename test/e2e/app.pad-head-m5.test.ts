// E2E of the core's pad header on four pads brought to the model in M5 (hidden window, private home and pipe, no LLM):
//   A. "O que o agente pode" (for-agents.inventory): no own header any more (a core card: .pad-card > .pad-head, ⋯ and X);
//      the title is the pad's name, owner and desk are the context; "Ligar tudo" and "Ir para ‹dono›" are declared pins that
//      keep their place when the desk has no owner ("Ir para" disabled in place). A tetherd in this process with the real
//      for-agents daemon side, as app.for-agents-inventory does.
//   B. Processos: the view and the sort leave the content for two pinned groups (a caret, the choices in a menu, the current
//      one marked); the sort group stays in place, disabled, in the ports view; free memory stays in the content.
//      Guias: "Pausar" ↔ "Retomar" are one slot in one place (the tooltip says the reach); "Pausar" with nothing to pause and
//      "Mostrar todas" with no filter stay in place, disabled. Computador: "Pausar" ↔ "Retomar" in one place.
//   "In place": the same pins in the same order, the slot's right edge and everything after it where they were (the bar packs
//   to the end, so only what comes before a face whose text changes moves with it).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { terminalConductor } from '../../extensions/conductor-terminal/conductor.ts'
import { conductorRegistry } from '../../extensions/for-agents/conductor-api.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { EXT_ID, manifest } from '../../extensions/for-agents/manifest.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { cleanEnv, daemonMain, electronPath, FAKE_SOUL_CMD, inBrowser, mainPath, root, sleep } from './browser-kit.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { connected: boolean; pid?: number } | undefined
  slots(): SlotState[]
  openSlot(id: string): Promise<void>
  switchDesk(id: string): void
  renameDesk(id: string, name: string): void
  activeDesk(): string
  forAgentsRun(id: string, arg?: unknown): Promise<string>
  processesOpenPad(): void
  processesPad(): { view: string; sort: string; sysmem: string; groups: { id: string; rows: { name: string }[] }[] } | null
  browserPadOpen(): void
  browserPad(): { filter: string; groups: { slotId: string }[] } | undefined
  computerPadOpen(): void
  computerPad(): { mode: string } | undefined
}
type R = { left: number; right: number; width: number; height: number }
type El = {
  getBoundingClientRect(): R; className: string; textContent: string | null; title: string; disabled: boolean
  querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> & Iterable<El>; getAttribute(n: string): string | null
  dataset: Record<string, string>; closest(s: string): El | null
}
declare const window: { __tether: Hooks; innerWidth: number; tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }> } }
declare const document: { querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> & Iterable<El> }

const shownPad = (id: string): string => `#pads .pad.shown[data-pad="${id}"]`
const pin = (padSel: string, id: string): string => `${padSel} .pad-head .ab-act[data-id="${id}"]`

type Head = {
  absorbed: boolean; float: boolean; ownTop: number; height: number; title: string | null; context: string | null
  pins: string[]; more: boolean; close: boolean; handBuilt: number
}
/** The header of a shown pad as the core draws it (undefined: no core header in the card). */
const headOf = (page: Page, sel: string): Promise<Head | undefined> => page.evaluate(s => {
  const w = document.querySelector(s)
  const head = w?.querySelector(':scope > .pad-card > .pad-head')
  if (!w || !head) return undefined
  const pins = [...head.querySelectorAll('.action-bar > .ab-act[data-id]')].filter(b => !b.className.split(/\s+/).includes('ab-more'))
  return {
    absorbed: w.className.split(/\s+/).includes('absorbed'),
    float: !!w.querySelector('.pad-float'),
    ownTop: w.querySelectorAll('.fa-inv-top, .pr-head').length,
    height: head.getBoundingClientRect().height,
    title: head.querySelector(':scope > .pad-title')?.textContent ?? null,
    context: head.querySelector(':scope > .pad-context')?.textContent ?? null,
    pins: pins.map(b => b.dataset.id!),
    more: !!head.querySelector('.action-bar > .pad-more'),
    close: !!head.querySelector(':scope > .pad-close'),
    handBuilt: [...head.querySelectorAll('button')].filter(b => !b.closest('.action-bar') && !b.className.split(/\s+/).includes('pad-close')).length,
  }
}, sel)

type Spot = { ids: string[]; right: Record<string, number>; more: number; label: Record<string, string>; disabled: Record<string, boolean>; title: Record<string, string> }
/** Where each pin of a shown pad's header is (right edges), its label, its state and its tooltip; the ⋯'s right edge. */
const spotOf = (page: Page, sel: string): Promise<Spot> => page.evaluate(s => {
  const head = document.querySelector(s)!.querySelector(':scope > .pad-card > .pad-head')!
  const pins = [...head.querySelectorAll('.action-bar > .ab-act[data-id]')].filter(b => !b.className.split(/\s+/).includes('ab-more'))
  const out: Spot = { ids: [], right: {}, more: head.querySelector('.action-bar > .pad-more')!.getBoundingClientRect().right, label: {}, disabled: {}, title: {} }
  for (const b of pins) {
    const id = b.dataset.id!
    out.ids.push(id); out.right[id] = b.getBoundingClientRect().right; out.label[id] = b.getAttribute('aria-label') ?? ''
    out.disabled[id] = b.disabled; out.title[id] = b.title
  }
  return out
}, sel)

/** The bar did not jump: same pins, same order, the ⋯ where it was, and `from` and every pin after it at the same right edge. */
function samePlace(a: Spot, b: Spot, from: string, what: string): void {
  assert.deepEqual(b.ids, a.ids, `${what}: the same pins in the same order`)
  assert.ok(Math.abs(b.more - a.more) < 0.5, `${what}: the ⋯ stays (${a.more} → ${b.more})`)
  for (const id of a.ids.slice(a.ids.indexOf(from))) assert.ok(Math.abs(b.right[id]! - a.right[id]!) < 0.5, `${what}: ${id} stays (${a.right[id]} → ${b.right[id]})`)
}

function assertCoreHead(h: Head | undefined, title: string, pins: string[], what: string): void {
  assert.ok(h, `${what}: a core header inside the card`)
  assert.equal(h.absorbed, false, `${what}: does not absorb its header`)
  assert.equal(h.float, false, `${what}: no floating ⋯`)
  assert.equal(h.ownTop, 0, `${what}: no header of its own in the content`)
  assert.equal(Math.round(h.height), 32, `${what}: header 32 px`)
  assert.equal(h.title, title, `${what}: the title is the pad's name`)
  assert.deepEqual(h.pins, pins, `${what}: the declared pins, in order`)
  assert.ok(h.more && h.close, `${what}: ⋯ and X`)
  assert.equal(h.handBuilt, 0, `${what}: no hand-built button in the header`)
}

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

function build(): void {
  const r = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(r.status, 0, 'app build failed')
}

async function launch(home: string, pipe: string, extra: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const env = cleanEnv()
  for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
  Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1' }, extra)
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  app.context().on('dialog', () => {})
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  try { await page.waitForSelector('#conn.on', { timeout: 30_000 }) } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1600, 900) })
  await page.waitForFunction(() => window.innerWidth >= 1500)
  return { app, page }
}

const STAY = ["process.stdout.write('READY\\r\\n')", 'setInterval(() => {}, 1000)'].join('\n')
const INVENTORY = 'for-agents.inventory'
const INVENTORY_PINS = ['for-agents.all-on', 'for-agents.go-to-owner']

test('M5 A: "O que o agente pode" on the core header, owner and desk as context, pins in place', { timeout: 300_000 }, async () => {
  build()
  const home = tempHome()
  const pipe = uniquePipe(home)
  const logs: string[] = []
  writeFileSync(join(home, 'stay.cjs'), STAY)
  const fake: AgentAdapter = {
    name: 'soul',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      return { command: process.execPath, args: [join(home, 'stay.cjs')], cwd: input.resume?.cwd ?? input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const unregister = conductorRegistry.register(terminalConductor)
  const door = new DoorHost({ log: m => logs.push(m) })
  let fa: ReturnType<typeof wire>['forAgents'] | undefined
  const entry: ExtensionEntry<TetherDaemon> = { manifest, activate: api => { const w = wire(api); fa = w.forAgents; return w.disposables } }
  const host = new DaemonExtensionHost({ home, log: m => logs.push(m), door, extensions: [entry] })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 500, minAgentAgeMs: 0, adapters: { soul: fake }, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(EXT_ID, new DisposableStore())
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-2')
    await page.evaluate(() => { window.__tether.renameDesk('desk-1', 'kai-aware'); window.__tether.renameDesk('desk-2', 'geral') })
    await page.evaluate(() => window.__tether.switchDesk('desk-1'))
    const A = (await api.slots.create({ kind: 'soul', cwd: home, name: 'Atrium' })).slotId
    await page.evaluate(id => window.__tether.openSlot(id), A)
    await page.locator(`.tether-tab[data-slot="${A}"]`).waitFor()
    await fa!.store.giveDesk('desk-1', A)
    await waitUntil(() => api.objects.get('desk', 'desk-1', 'owner') !== undefined, 20_000, 'desk-1 given to Atrium')

    const P = shownPad(INVENTORY)
    await page.evaluate(() => window.__tether.forAgentsRun('for-agents.inventory', { kind: 'desk', id: 'desk-1' }))
    await page.waitForFunction(s => document.querySelector(`${s} .pad-head > .pad-context`)?.textContent === 'Atrium · kai-aware', P)
    await sleep(300)
    const h = await headOf(page, P)
    console.log(JSON.stringify({ inventory: h }))
    assertCoreHead(h, 'O que o agente pode', INVENTORY_PINS, 'inventory')
    assert.equal(h!.context, 'Atrium · kai-aware', 'owner and desk are the context')
    assert.equal(await page.locator(`${P} .fa-inv-title, ${P} .fa-inv-top`).count(), 0, 'the old own header is gone')
    const owned = await spotOf(page, P)
    assert.equal(owned.label['for-agents.go-to-owner'], 'Ir para Atrium')
    assert.equal(owned.disabled['for-agents.go-to-owner'], false)
    assert.equal(owned.label['for-agents.all-on'], 'Ligar tudo')
    assert.equal(await page.getAttribute(pin(P, 'for-agents.all-on'), 'data-pin'), 'primary', '"Ligar tudo" keeps its text look')

    // A desk with no owner: the context is the desk alone, "Ir para" stays in place, disabled.
    await page.evaluate(() => window.__tether.forAgentsRun('for-agents.inventory', { kind: 'desk', id: 'desk-2' }))
    await page.waitForFunction(s => document.querySelector(`${s} .pad-head > .pad-context`)?.textContent === 'geral', P)
    const free = await spotOf(page, P)
    console.log(JSON.stringify({ owned, free }))
    samePlace(owned, free, 'for-agents.go-to-owner', 'inventory, a desk with no owner')
    assert.equal(free.disabled['for-agents.go-to-owner'], true, 'no owner: "Ir para" disabled in place')

    // And back: "Ir para Atrium" comes alive in the same place.
    await page.evaluate(() => window.__tether.forAgentsRun('for-agents.inventory', { kind: 'desk', id: 'desk-1' }))
    await page.waitForFunction(s => document.querySelector(`${s} .pad-head > .pad-context`)?.textContent === 'Atrium · kai-aware', P)
    const back = await spotOf(page, P)
    samePlace(free, back, 'for-agents.go-to-owner', 'inventory, back to the owned desk')
    assert.equal(back.disabled['for-agents.go-to-owner'], false)
  } catch (e) {
    console.error(`daemon log:\n${logs.slice(-25).join('\n')}`)
    throw e
  } finally {
    unregister.dispose()
    if (app) await killElectron(app, root).catch(() => {})
    await door.mcp.close().catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})

const PROCESSES = 'processes.list'
const VIEW = 'group:processes.view'
const SORT = 'group:processes.sort'
const BROWSER = 'browser.tabs'
const BRAKE = 'browser.brake-all'
const SHOW_ALL = 'browser.show-all'
const COMPUTER = 'computer.control'
const COMPUTER_SLOT = 'computer.pause-resume'

function serve(): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Página</title><body><h1>${req.url ?? '/'}</h1>`)
  })
  return new Promise(r => server.listen(0, 'localhost', () => r({ server, base: `http://localhost:${(server.address() as AddressInfo).port}` })))
}

test('M5 B: Processos (two pinned groups), Guias and Computador (Pausar ↔ Retomar in one place)', { timeout: 420_000 }, async () => {
  build()
  const site = await serve()
  const home = mkdtempSync(join(tmpdir(), 'tether-pad-m5-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'allow' } } }))
  const pipe = `\\\\.\\pipe\\tether-pad-m5-${process.pid}`
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe, { TETHER_SOUL_CMD: FAKE_SOUL_CMD, TETHER_BROWSER_EAGER: '1', TETHER_DAEMON_START_TIMEOUT_MS: '90000' }))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // ---- Processos ----
    const PR = shownPad(PROCESSES)
    await page.evaluate(() => window.__tether.processesOpenPad())
    await page.waitForSelector(`${PR} .pr-pad-in`)
    await sleep(300)
    const ph = await headOf(page, PR)
    console.log(JSON.stringify({ processes: ph }))
    assertCoreHead(ph, 'Processos', [VIEW, SORT], 'processes')
    assert.equal(await page.locator(`${PR} .pad-body .pr-chipbtn, ${PR} .pad-body [data-role="sort"]`).count(), 0, 'no view or sort buttons in the content')
    assert.equal(await page.locator(`${PR} .pad-body [data-role="sysmem"]`).count(), 1, 'free memory stays in the content')
    assert.equal(await page.getAttribute(pin(PR, VIEW), 'aria-haspopup'), 'menu', 'the view group opens its choices')
    assert.equal(await page.locator(`${pin(PR, VIEW)} .pin-caret`).count(), 1, 'the view group has a caret')
    assert.equal(await page.locator(`${pin(PR, SORT)} .pin-caret`).count(), 1, 'the sort group has a caret')
    assert.equal(await page.getAttribute(pin(PR, VIEW), 'aria-label'), 'Processos', 'the view group says the current view')
    const procsSpot = await spotOf(page, PR)
    assert.equal(procsSpot.disabled[SORT], false)

    /** Opens a group pin and returns its rows (id, checked) as the menu draws them. */
    const groupRows = async (id: string): Promise<{ id: string; checked: string | null }[]> => {
      await page.click(pin(PR, id))
      await page.waitForSelector('#ctx-menu li[data-row-id]')
      const rows = await page.locator('#ctx-menu > li[data-row-id]').evaluateAll(els => els.map(e => ({ id: (e as HTMLElement).dataset.rowId!, checked: e.getAttribute('aria-checked') })))
      return rows.filter(r => r.id.startsWith('processes.'))
    }
    assert.deepEqual(await groupRows(VIEW), [{ id: 'processes.view-procs', checked: 'true' }, { id: 'processes.view-ports', checked: 'false' }], 'the view choices, the current one marked')
    await page.click('#ctx-menu li[data-row-id="processes.view-ports"]')
    await until('the ports view', async () => (await page.evaluate(() => window.__tether.processesPad()))?.view === 'ports')
    await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-label') === 'Portas', pin(PR, VIEW))
    const portsSpot = await spotOf(page, PR)
    console.log(JSON.stringify({ procsSpot, portsSpot }))
    samePlace(procsSpot, portsSpot, SORT, 'processes, the ports view')
    assert.equal(portsSpot.disabled[SORT], true, 'the ports view: the sort group stays in place, disabled')
    assert.deepEqual(await groupRows(VIEW), [{ id: 'processes.view-procs', checked: 'false' }, { id: 'processes.view-ports', checked: 'true' }])
    await page.click('#ctx-menu li[data-row-id="processes.view-procs"]')
    await until('back to the processes view', async () => (await page.evaluate(() => window.__tether.processesPad()))?.view === 'procs')

    assert.deepEqual(await groupRows(SORT), [{ id: 'processes.sort-name', checked: 'true' }, { id: 'processes.sort-memory', checked: 'false' }], 'the sort choices, the current one marked')
    await page.click('#ctx-menu li[data-row-id="processes.sort-memory"]')
    await until('sorted by memory', async () => (await page.evaluate(() => window.__tether.processesPad()))?.sort === 'memory')
    assert.deepEqual(await groupRows(SORT), [{ id: 'processes.sort-name', checked: 'false' }, { id: 'processes.sort-memory', checked: 'true' }])
    await page.click('#ctx-menu li[data-row-id="processes.sort-name"]')
    await until('sorted by name', async () => (await page.evaluate(() => window.__tether.processesPad()))?.sort === 'name')
    samePlace(procsSpot, await spotOf(page, PR), VIEW, 'processes, after the sort')

    // ---- Guias ----
    const BR = shownPad(BROWSER)
    await page.evaluate(() => window.__tether.browserPadOpen())
    await page.waitForSelector(`${BR} .pad-head`)
    await sleep(300)
    const bh = await headOf(page, BR)
    console.log(JSON.stringify({ browser: bh }))
    assertCoreHead(bh, 'Guias', [SHOW_ALL, BRAKE, 'browser.new-tab'], 'browser')
    const empty = await spotOf(page, BR)
    assert.equal(empty.label[BRAKE], 'Pausar', 'the same name as the Computador')
    assert.equal(empty.disabled[BRAKE], true, 'nothing to pause: "Pausar" disabled in place')
    assert.equal(empty.label[SHOW_ALL], 'Mostrar todas')
    assert.equal(empty.disabled[SHOW_ALL], true, 'no filter: "Mostrar todas" disabled in place')
    assert.match(empty.title[BRAKE]!, /todas as guias/, 'the tooltip says the reach')

    // An agent with a tab: something to pause, in the same place.
    const sonda = await page.evaluate(async a => {
      const r = await window.tether.request({ t: 'create', kind: 'soul', cwd: a, name: 'Sonda', start: true })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, home)
    await until('Sonda runs', async () => (await page.evaluate(() => window.__tether.slots())).find(s => s.slotId === sonda)?.status === 'running', 20_000)
    await inBrowser(app, new Function('_e', 'a', 'return globalThis.__browserTabs.create(a.owner, a.url)') as never, { owner: sonda, url: `${site.base}/a1` })
    await page.evaluate(() => window.__tether.browserPadOpen())
    await page.waitForFunction(s => document.querySelector(s) && !document.querySelector(s)!.disabled, pin(BR, BRAKE))
    const live = await spotOf(page, BR)
    samePlace(empty, live, BRAKE, 'browser, something to pause')
    assert.equal(live.label[BRAKE], 'Pausar')

    await page.click(pin(BR, BRAKE))
    await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-label') === 'Retomar', pin(BR, BRAKE))
    const paused = await spotOf(page, BR)
    console.log(JSON.stringify({ empty, live, paused }))
    samePlace(live, paused, BRAKE, 'browser, paused')
    assert.match(paused.title[BRAKE]!, /todas/, 'the tooltip of "Retomar" says the reach')
    await page.click(pin(BR, BRAKE))
    await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-label') === 'Pausar', pin(BR, BRAKE))
    samePlace(paused, await spotOf(page, BR), BRAKE, 'browser, resumed')

    // A filter: "Mostrar todas" comes alive in place, and clears it.
    await page.locator(`${BR} [data-agent="${sonda}"] .ab-more`).first().click()
    await page.click('#ctx-menu li:has-text("Ver guias do Sonda")')
    await until('the pad filtered', async () => (await page.evaluate(() => window.__tether.browserPad()))?.filter ? true : undefined)
    await page.waitForFunction(s => document.querySelector(s) && !document.querySelector(s)!.disabled, pin(BR, SHOW_ALL))
    const filtered = await spotOf(page, BR)
    samePlace(live, filtered, SHOW_ALL, 'browser, filtered')
    await page.click(pin(BR, SHOW_ALL))
    await page.waitForFunction(s => document.querySelector(s)?.disabled === true, pin(BR, SHOW_ALL))
    assert.equal((await page.evaluate(() => window.__tether.browserPad()))?.filter ?? '', '', 'the filter cleared')
    samePlace(filtered, await spotOf(page, BR), SHOW_ALL, 'browser, filter cleared')

    // ---- Computador ----
    const CU = shownPad(COMPUTER)
    await page.evaluate(() => window.__tether.computerPadOpen())
    await page.waitForSelector(`${CU} .pad-head`)
    await until('the computer pad with the agents', async () => (await page.evaluate(() => window.__tether.computerPad()))?.mode === 'agent')
    await sleep(300)
    const ch = await headOf(page, CU)
    console.log(JSON.stringify({ computer: ch }))
    assertCoreHead(ch, 'Computador', [COMPUTER_SLOT], 'computer')
    const running = await spotOf(page, CU)
    assert.equal(running.label[COMPUTER_SLOT], 'Pausar')
    assert.equal(running.disabled[COMPUTER_SLOT], false)
    await page.click(pin(CU, COMPUTER_SLOT))
    await until('paused', async () => (await page.evaluate(() => window.__tether.computerPad()))?.mode === 'paused')
    await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-label') === 'Retomar', pin(CU, COMPUTER_SLOT))
    const cuPaused = await spotOf(page, CU)
    console.log(JSON.stringify({ running, cuPaused }))
    samePlace(running, cuPaused, COMPUTER_SLOT, 'computer, paused')
    await page.click(pin(CU, COMPUTER_SLOT))
    await until('resumed', async () => (await page.evaluate(() => window.__tether.computerPad()))?.mode === 'agent')
    await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-label') === 'Pausar', pin(CU, COMPUTER_SLOT))
    samePlace(cuPaused, await spotOf(page, CU), COMPUTER_SLOT, 'computer, resumed')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    site.server.close()
  }
})
