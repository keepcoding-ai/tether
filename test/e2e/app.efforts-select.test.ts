// E2E of the tether's select button (app/renderer/select-button.ts) as the efforts use it: a tetherd in this process on a private
// home and pipe with the real efforts record and two fake agents, the real app on the same pipe, hidden window.
//   1. the Workbench's "Estado" select opens on click with the current row checked, ↑ ↓ Enter pick one, the filter follows;
//   2. Esc closes it, aria-expanded goes back to false and the focus returns to the button;
//   3. Space opens it from the keyboard; the system <select> is gone from the Workbench;
//   4. with more than eight options (the effort's "Mesa" with nine desks) typing filters the rows, and Enter picks the one left.
//   5. the status: a dot on the button and on each row, a line before "Concluído", a letter finds, a second click closes, Tab goes on;
//   6. "Nova frente": the list is over the dialog, Esc closes only the list, the keys pick the owner;
//   7. in a narrow window the list stays inside it.
// Run alone: node --test test/e2e/app.efforts-select.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
import { assertOnTop, pickOption, resizeTo, selectText, shootSelect } from './select-kit.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { emitChanges } from '../../extensions/efforts/daemon.ts'
import type { EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import type { WorkbenchSnapshot } from '../../extensions/efforts/renderer/workbench-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { efforts: {
    open(): void
    snapshot(): WorkbenchSnapshot | undefined
    opened(): string[]
    request(name: string, args?: unknown): Promise<any>
  } }
  createDesk(side: 'before' | 'after', relativeTo?: string): string
}
declare const window: { __tether: Hooks }

/** The list scrolled to its last row. */
async function assertLastSeen(row: Locator): Promise<void> {
  const seen = await row.evaluate(li => { const r = li.getBoundingClientRect(), m = li.parentElement!.getBoundingClientRect(); return r.bottom <= m.bottom + 1 && r.top >= m.top - 1 })
  assert.equal(seen, true, 'the last row is in view')
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.TETHER_SHOT_DIR ?? join(root, 'test', 'e2e', 'artifacts')

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer ${m.type()}: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('efforts select: open, keys, pick, Esc, type to filter', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '0'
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
  const api: ChannelsApi = { slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery, events: { emit: () => {} }, settings: { get: () => undefined }, log: m => logs.push(m) }
  const ch: Channels = createChannels(api, await openStore(fsIo, home))
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const running = async (name: string): Promise<string> => {
      const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
      await waitUntil(() => doorApi.slots.get(id)?.status === 'running', 30_000, `${name} running`)
      return id
    }
    const ana = await running('ana')
    const bia = await running('bia')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function').catch(async (e: unknown) => {
      const seen = await page.evaluate(() => Object.keys(window.__tether.ext ?? {}))
      throw new Error(`the efforts hooks never came (extensions with hooks: ${seen.join(', ')}); ${(e as Error).message}`)
    })
    const snap = (): Promise<WorkbenchSnapshot | undefined> => page.evaluate(() => window.__tether.ext.efforts.snapshot())
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    // The page forbids eval (CSP): the test polls the snapshot and judges it here.
    const waitSnap = async (what: string, fn: (s: WorkbenchSnapshot) => boolean, ms = 15_000): Promise<WorkbenchSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await snap()
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const col = (s: WorkbenchSnapshot, status: string): string[] => s.columns.find(c => c.status === status)!.ids

    // ---- 1. click opens, the current row is checked, the keys pick ----
    console.log('step 1')
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await waitSnap('loaded', x => x.loaded)
    const e1 = (await request('create', { title: 'Levantar a planta', owner: ana })).id as string
    const e2 = (await request('create', { title: 'Cobrir a laje', owner: bia })).id as string
    await request('set', { effort: e2, status: 'doing' })
    await waitSnap('two cards', x => x.columns.some(c => c.ids.includes(e1)) && x.columns.some(c => c.ids.includes(e2)))
    assert.equal(await page.locator('.ef-wb select, .ef-layer select').count(), 0, 'no system <select> left in the Workbench')
    const est = page.locator('.ef-fbar .tsel[data-label="Estado"]')
    assert.equal(await selectText(est), 'Estado: todos')
    assert.equal(await est.getAttribute('aria-haspopup'), 'menu')
    assert.equal(await est.getAttribute('aria-expanded'), 'false')
    await est.click()
    await page.locator('#ctx-menu').waitFor()
    assert.equal(await est.getAttribute('aria-expanded'), 'true')
    assert.equal(await page.locator('#ctx-menu li[aria-checked="true"]').innerText(), 'Estado: todos')
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).textContent), 'Estado: todos', 'the keyboard starts on the current row')
    await page.screenshot({ path: join(SHOTS, 'seletor-aberto.png') })
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    assert.equal(await selectText(est), 'Andando', 'two down from "todos" is the second status')
    await waitSnap('the filter follows', x => x.filter.status === 'doing')
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-label')), 'Estado', 'the focus is back on the button')

    // ---- 2. Esc closes and gives the focus back ----
    console.log('step 2')
    await est.click()
    await page.locator('#ctx-menu').waitFor()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    assert.equal(await est.getAttribute('aria-expanded'), 'false')
    assert.equal(await selectText(est), 'Andando', 'Esc picks nothing')
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-label')), 'Estado')

    // ---- 3. Space opens from the keyboard ----
    console.log('step 3')
    await page.keyboard.press('Space')
    await page.locator('#ctx-menu').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    await pickOption(page, est, 'Estado: todos')
    await waitSnap('filter cleared', x => x.filter.status === '')

    // ---- 4. more than eight options: typing filters ----
    console.log('step 4')
    for (let i = 0; i < 9; i++) await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.locator(`.ef-card[data-effort="${e1}"]`).click()
    const mesa = page.locator('.ef-pr-v .tsel[data-label="Mesa"]')
    await mesa.waitFor()
    await mesa.click()
    await page.locator('#ctx-menu').waitFor()
    const rows = await page.locator('#ctx-menu li[role^=menuitem]').count()
    assert.ok(rows > 8, `the menu lists more than eight rows (${rows})`)
    await page.keyboard.type('nova mesa')
    assert.equal(await page.locator('#ctx-menu li.tsel-q').innerText(), 'Filtro: nova mesa')
    assert.equal(await page.locator('#ctx-menu li[role^=menuitem]').count(), 1, 'one row matches')
    await page.screenshot({ path: join(SHOTS, 'seletor-filtro.png') })
    await page.keyboard.press('Escape')
    await page.locator('#ctx-menu').waitFor({ state: 'detached' })
    await shootSelect(page, mesa, 'frente-mesa')

    // ---- 5. the status select ----
    console.log('step 5')
    const menu = page.locator('#ctx-menu')
    const focused = (): Promise<string | null> => page.evaluate(() => (document.activeElement as HTMLElement).textContent)
    const status = page.locator('.ef-ep-status')
    assert.equal(await status.getAttribute('aria-label'), 'Estado: Na fila', 'the name says the label and the choice')
    assert.equal(await status.locator('.tsel-m .tsel-d').count(), 1, 'a dot on the button')
    await status.click()
    await menu.waitFor()
    await assertOnTop(page)
    assert.equal(await menu.locator('[role=menuitemradio] .tsel-d').count(), 5, 'a dot on each row')
    assert.deepEqual(await menu.locator(':scope > li').evaluateAll(ls => ls.map(l => l.getAttribute('role') === 'separator' ? '--' : l.textContent)), ['Na fila', 'Andando', 'Parado', 'Para conferir', '--', 'Concluído'])
    await page.keyboard.press('p')
    assert.equal(await focused(), 'Parado')
    await page.keyboard.press('p')
    assert.equal(await focused(), 'Para conferir', 'the same letter walks')
    await page.keyboard.press('End')
    assert.equal(await focused(), 'Concluído')
    await page.keyboard.press('Home')
    assert.equal(await focused(), 'Na fila')
    await status.click()
    await menu.waitFor({ state: 'detached' })
    assert.equal(await status.getAttribute('aria-expanded'), 'false', 'a click on the open select closes it')
    await page.keyboard.press('ArrowDown')
    await menu.waitFor()
    await page.keyboard.press('Tab')
    await menu.waitFor({ state: 'detached' })
    assert.equal(await page.evaluate(() => document.activeElement !== document.body && !document.activeElement?.classList.contains('ef-ep-status')), true, 'Tab goes on from the button')
    await status.focus()
    await page.keyboard.press('Enter')
    await menu.waitFor()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await menu.waitFor({ state: 'detached' })
    await waitSnap('the status is written', x => col(x, 'doing').includes(e1))
    assert.equal(await selectText(status), 'Andando')
    await shootSelect(page, status, 'frente-estado')

    // ---- 6. the dialog ----
    console.log('step 6')
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.locator('.ef-wb .ef-head .ef-btn.pri').click()
    const owner = page.locator('.ef-dialog .tsel[data-label="Dono"]')
    await owner.waitFor()
    assert.equal(await selectText(owner), 'Escolha o dono')
    await owner.focus()
    await page.keyboard.press('Space')
    await menu.waitFor()
    await assertOnTop(page)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    assert.equal(await page.locator('.ef-dialog').count(), 1, 'Esc closed only the list')
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-label')), 'Dono')
    await page.keyboard.press('ArrowDown')
    await menu.waitFor()
    await page.keyboard.press('b')
    await page.keyboard.press('Enter')
    await menu.waitFor({ state: 'detached' })
    assert.equal(await selectText(owner), 'bia')
    await shootSelect(page, owner, 'nova-frente-dono')
    await shootSelect(page, page.locator('.ef-dialog .tsel[data-label="Mesa"]'), 'nova-frente-mesa')

    // ---- 7. narrow ----
    console.log('step 7')
    await resizeTo(app, page, 420, 560)
    const desk = page.locator('.ef-dialog .tsel[data-label="Mesa"]')
    await desk.click()
    await menu.waitFor()
    await assertOnTop(page)
    const last = menu.locator('[role=menuitemradio]').last()
    await page.keyboard.press('End')
    assert.equal(await last.evaluate(li => li === document.activeElement), true)
    await assertLastSeen(last)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    await shootSelect(page, desk, 'estreita-nova-frente-mesa')
    await page.keyboard.press('Escape')
    await page.locator('.ef-dialog').waitFor({ state: 'detached' })
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    ch.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
