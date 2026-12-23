// E2E of the pane that stays with the person (for-agents): a tetherd in this process on a private home and pipe, with the real
// daemon side of the extension; the real app on the same pipe, hidden window; the owner is a fake agent that only stays alive, no LLM.
// She types in a shell of Atrium's and it stays with her:
//   1. the seal "Com você · Atrium" is on the pane's header with the status bar folded, no card shows and the terminal keeps its rows;
//   2. its menu gives the pane back or keeps it from being asked for (a lock: the request is refused);
//   3. the owner's request docks the card, with the countdown; "Ainda preciso" and typing keep the pane; out of sight it is on the
//      corner, and answers there;
//   4. with no answer in the time of the setting the pane goes back; with no deadline it waits; turned off, nothing is asked.
// With TETHER_SHOTS=<folder> it saves pictures of the seal, the menu and the card.
// Every kill goes through test/kill.ts (pid + creation time); the daemon here is closed in-process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { wire, type ForAgentsDaemon } from '../../extensions/for-agents/daemon.ts'
import { EXT_ID, manifest } from '../../extensions/for-agents/manifest.ts'
import { ANSWER_KEY, NUDGE_KEY, type Ask } from '../../extensions/for-agents/with-you-rules.ts'
import type { Hand } from '../../extensions/for-agents/rules.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  activeDesk(): string
  openSlot(id: string): Promise<void>
  termSize(id: string): { cols: number; rows: number } | undefined
  text(id: string): string
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const STAY = ["process.stdout.write('READY\\r\\n')", 'process.stdin.resume()', 'setInterval(() => {}, 1000)'].join('\n')
const shots = process.env.TETHER_SHOTS

async function launch(home: string, pipe: string, started: (app: ElectronApplication) => void): Promise<Page> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  started(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 60_000 })
  return page
}

/** Puts one setting of the extension in the home's settings.json, as the settings screen does. */
function writeSetting(home: string, key: string, value: string): void {
  const file = join(home, 'settings.json')
  const all = JSON.parse(readFileSync(file, 'utf8')) as { extensions?: Record<string, unknown> }
  const mine = (all.extensions?.[EXT_ID] ?? {}) as Record<string, unknown>
  writeFileSync(file, JSON.stringify({ ...all, extensions: { ...all.extensions, [EXT_ID]: { ...mine, [key]: value } } }))
}

test('for-agents with you: the seal and its menu, the request answered, denied by typing, timed out, and turned off', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  turnComputerOff(home) // its system-wide shortcut would be taken from the person
  writeSetting(home, NUDGE_KEY, '10')
  writeSetting(home, ANSWER_KEY, '60')
  const pipe = uniquePipe(home)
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
  const log = (): void => {}
  const door = new DoorHost({ log })
  let forAgents: ForAgentsDaemon | undefined
  const entry: ExtensionEntry<TetherDaemon> = { manifest, activate: api => { const w = wire(api); forAgents = w.forAgents; return w.disposables } }
  const host = new DaemonExtensionHost({ home, log, door, extensions: [entry], settings: { get: () => parseSettings(readFileSync(join(home, 'settings.json'), 'utf8')).value as Record<string, unknown> } })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 500, minAgentAgeMs: 0, adapters: { soul: fake }, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log,
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(EXT_ID, new DisposableStore())
  let app: ElectronApplication | undefined
  try {
    const page = await launch(home, pipe, a => { app = a })
    await confirmComputerOff(home)
    const A = (await api.slots.create({ kind: 'soul', cwd: home, name: 'Atrium' })).slotId
    const C = (await api.slots.create({ kind: 'shell', cwd: home, name: 'bancada' })).slotId
    for (const id of [A, C]) { await page.evaluate(id => window.__tether.openSlot(id), id); await page.locator(`.tether-tab[data-slot="${id}"]`).waitFor() }
    await page.waitForFunction(id => window.__tether.text(id).includes('PS '), C, { timeout: 60_000 })
    await waitUntil(() => (api.desks.map()?.desks.length ?? 0) >= 1, 20_000, 'desk map')

    const { withYou } = forAgents!
    const seal = page.locator('.tab-actions .tab-heads .ext-head-item')
    const card = page.locator(`.pane-shell[data-pane="${C}"] .preq-card`)
    const corner = page.locator('.ask-host .ask-card')
    const front = (id: string): Promise<void> => page.locator(`.tether-tab[data-slot="${id}"]`).click()
    const until = (fn: () => boolean, what: string, ms = 20_000): Promise<void> => waitUntil(fn, ms, what)
    const hand = (): Hand | undefined => api.objects.get<Hand>('pane', C, 'hand')
    const ask = (): Ask | undefined => api.objects.get<Ask>('pane', C, 'ask')
    const rows = (): Promise<number> => page.evaluate(id => window.__tether.termSize(id)!.rows, C)
    const shot = async (name: string): Promise<void> => { if (shots) { await page.waitForTimeout(300); await page.screenshot({ path: join(shots, `${name}.png`) }) } }
    const menuRows = (): Promise<string[]> => page.locator('#ctx-menu > li:not(.sep):not(.ctx-strip)').evaluateAll(lis => lis.map(li => (li.textContent ?? '').trim()))
    const pickRow = (label: string): Promise<void> => page.locator('#ctx-menu > li', { hasText: label }).click()
    const type = async (keys: string): Promise<void> => { await page.locator(`.panel[data-slot-id="${C}"] .xterm-screen`).click(); await page.keyboard.type(keys) }
    /** She types a line and sends it: the pane is hers and her box is empty. */
    const take = async (): Promise<void> => { await type('echo oi'); await page.keyboard.press('Enter'); await until(() => hand()?.why === 'taken', 'typing took the pane'); await seal.waitFor() }
    /** The owner asks as soon as she has been quiet for the time of the setting. */
    const request = async (): Promise<void> => {
      let r = await withYou.request(C, A)
      for (const end = Date.now() + 25_000; 'refused' in r && r.refused === 'in-use' && Date.now() < end;) { await page.waitForTimeout(500); r = await withYou.request(C, A) }
      assert.equal('state' in r && r.state, 'asked', JSON.stringify(r))
    }
    const setting = async (key: string, value: string): Promise<void> => {
      writeSetting(home, key, value)
      await page.waitForTimeout(1500) // the app reads the file again on its own watch
    }

    // ---- 1. the seal ----
    console.log('step 1: the seal')
    await api.objects.set('pane', C, 'owner', { owner: A, since: new Date().toISOString(), givenBy: 'user' })
    await until(() => api.slots.get(C)?.held?.by === A, 'the pane held by Atrium')
    assert.equal(await seal.count(), 0, 'nothing pinned while Atrium has the hand')
    await page.waitForTimeout(500)
    const free = await rows()
    await take()
    assert.equal(await seal.innerText(), 'Com você · Atrium')
    assert.equal(await page.locator(`.panel[data-slot-id="${C}"]`).getAttribute('data-details') === 'true', false, 'with the status bar folded')
    await page.waitForTimeout(500)
    assert.equal(await card.count(), 0, 'the state is no card')
    assert.equal(await rows(), free, 'and takes no room of the terminal')
    await shot('selo')
    await front(A)
    await seal.waitFor({ state: 'hidden' })
    assert.equal(await corner.count(), 0, 'nor goes to the corner')
    await front(C)
    await seal.waitFor()

    // ---- 2. its menu ----
    console.log('step 2: the menu')
    await api.objects.set('pane', C, 'hand', { ...hand()!, since: new Date(Date.now() - 3 * 60_000 - 5_000).toISOString() })
    await page.waitForTimeout(500)
    await seal.click()
    await page.waitForSelector('#ctx-menu li')
    assert.deepEqual(await menuRows(), ['Devolver a Atrium', 'Pegar para mim (ele não pede)', 'com você há 3 min'])
    await shot('menu')
    await pickRow('Pegar para mim')
    await until(() => hand()?.keep === true, 'kept')
    assert.deepEqual(await withYou.request(C, A), { refused: 'kept' })
    await page.waitForTimeout(500)
    await seal.click()
    await page.waitForSelector('#ctx-menu li')
    assert.deepEqual(await menuRows(), ['Devolver a Atrium', 'com você há 3 min'])
    await shot('menu-para-mim')
    await pickRow('Devolver a Atrium')
    await until(() => hand() === undefined, 'given back')
    await seal.waitFor({ state: 'hidden' })

    // ---- 3. the request ----
    console.log('step 3: the request')
    await take()
    await request()
    await card.waitFor()
    assert.match(await card.innerText(), /Atrium[\s\S]*Pede esta guia de volta\. Sem resposta, ela volta para Atrium\./)
    assert.match(await card.locator('.preq-left').innerText(), /^\d+ s$/)
    assert.deepEqual(await card.locator('.preq-act').allInnerTexts(), ['Devolver', 'Ainda preciso'])
    assert.equal(await seal.innerText(), 'Com você · Atrium', 'the seal stays with it')
    await shot('cartao')
    await card.locator('.preq-act', { hasText: 'Ainda preciso' }).click()
    await card.waitFor({ state: 'detached' })
    await until(() => ask() === undefined, 'the request closed')
    assert.equal(hand()?.why, 'taken', '"Ainda preciso" keeps the pane')
    assert.deepEqual(await withYou.request(C, A), { refused: 'in-use' })

    console.log('step 3b: denied by typing')
    await type('a')
    await request()
    await card.waitFor()
    await page.keyboard.type('b')
    await card.waitFor({ state: 'detached' })
    await until(() => ask() === undefined, 'typing closed the request')
    assert.equal(hand()?.why, 'taken', 'typing keeps the pane')

    console.log('step 3c: out of sight')
    await request()
    await card.waitFor()
    await front(A)
    await corner.waitFor()
    await shot('cartao-canto')
    await corner.locator('[data-action="for-agents.give-back"]').click()
    await until(() => hand() === undefined && ask() === undefined, 'given back from the corner')
    await corner.waitFor({ state: 'detached' })
    await front(C)
    assert.equal(await seal.count() === 0 || !await seal.isVisible(), true, 'no seal once it is back with Atrium')

    // ---- 4. the time of the setting ----
    console.log('step 4: no answer')
    await setting(ANSWER_KEY, '10')
    await take()
    await request()
    const asked = Date.parse(ask()!.at)
    await card.waitFor()
    await until(() => hand() === undefined, 'no answer: the pane goes back', 25_000)
    assert.ok(Date.now() - asked >= 10_000, 'not before the deadline')
    assert.equal(ask(), undefined)
    await card.waitFor({ state: 'detached' })
    await seal.waitFor({ state: 'hidden' })

    console.log('step 4b: no deadline')
    await setting(ANSWER_KEY, 'off')
    await take()
    await request()
    await card.waitFor()
    assert.equal(await card.locator('.preq-left').count(), 0, 'no countdown')
    assert.doesNotMatch(await card.innerText(), /Sem resposta/)
    await page.waitForTimeout(12_000)
    assert.equal(hand()?.why, 'taken', 'it waits for her')
    await card.locator('.preq-act', { hasText: 'Devolver' }).click()
    await until(() => hand() === undefined, 'given back')

    console.log('step 4c: off')
    await setting(NUDGE_KEY, 'off')
    await take()
    assert.deepEqual(await withYou.request(C, A), { refused: 'off' })
    await seal.click()
    await page.waitForSelector('#ctx-menu li')
    assert.deepEqual(await menuRows(), ['Devolver a Atrium', 'com você agora'], 'nothing asks, so there is nothing to keep it from')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await door.mcp.close().catch(() => {})
    await daemon.close().catch(() => {})
    await removeHome(home)
  }
})
