// E2E of the efforts' label editor and the pinned chips (M2 T5): a tetherd in this process on a private home and pipe, with the real
// efforts record on its door and two fake `claude` agents (no LLM); the real app on the same pipe, hidden window. Nothing touches
// the person's tether.
//   1. the editor creates a label (text + icon + colours; a poor contrast warns and does not stop; no text refuses);
//   2. it stands in the popover (with its count) and, once pinned, as a chip of the bar; applied to two efforts by `tag`;
//   3. the chip's click adds and removes, Alt+click leaves only that one (again: back to all), the middle button does the same;
//   4. editing a colour changes the chip on the card without reloading;
//   5. removing asks (saying in how many efforts it is), then the label leaves the cards, the bar and the filter.
// Run alone: node --test test/e2e/app.efforts-labels.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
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
import { hueHex } from '../../extensions/efforts/renderer/label-rules.ts'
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
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m2'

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

test('efforts labels: editor, popover, pinned chips and their gestures, edit and remove', { timeout: 420_000 }, async () => {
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

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
    const snap = (): Promise<WorkbenchSnapshot | undefined> => page.evaluate(() => window.__tether.ext.efforts.snapshot())
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const waitSnap = async (what: string, fn: (s: WorkbenchSnapshot) => boolean, ms = 15_000): Promise<WorkbenchSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await snap()
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }
    const shownIds = (s: WorkbenchSnapshot): string[] => s.columns.flatMap(c => c.ids).sort()

    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.waitForFunction(() => window.__tether.panelIds().includes('efforts:workbench'))
    await waitSnap('loaded', x => x.loaded)
    const mk = async (title: string): Promise<string> => (await request('create', { title, owner: ana })).id as string
    const e1 = await mk('Levantar a planta')
    const e2 = await mk('Cobrir a laje')
    const e3 = await mk('Conferir o orçamento')
    await waitSnap('three cards', x => shownIds(x).length === 3)
    const fb = page.locator('.ef-fbar')
    const editor = page.locator('.ef-led')
    const swatch = (group: 'Fundo' | 'Letra', tone: string) => editor.locator(`[role="radiogroup"][aria-label="${group}"] .ef-led-sw[title="${tone}"]`)

    // ---- 1. the editor creates a label ----
    console.log('step 1')
    await fb.locator('.ef-fbtn').click()
    await page.locator('.ef-pop-new').click()
    assert.equal(await editor.count(), 1, 'the editor opened')
    await editor.locator('.ef-led-ic:not(.no)').first().waitFor()
    // No text: refused, with the words.
    await editor.locator('button[type="submit"]').click()
    assert.match(await editor.locator('.ef-err').innerText(), /precisa de texto/)
    assert.equal((await request('labels')).length, 0, 'nothing saved without text')
    await editor.locator('input[type="text"]').first().fill('Urgente')
    // The icon from the grid, narrowed by a search.
    await editor.locator('input[type="search"]').fill('fogo')
    const icon = editor.locator('.ef-led-ic:not(.no)').first()
    await icon.waitFor()
    const iconName = (await icon.getAttribute('data-icon'))!
    await icon.click()
    assert.equal(await icon.getAttribute('aria-checked'), 'true')
    // The same colour on both sides: the warning shows, saving stays possible.
    await swatch('Fundo', 'vermelho').click()
    await swatch('Letra', 'vermelho').click()
    assert.match(await editor.locator('.ef-led-warn').innerText(), /pode ficar difícil de ler/)
    assert.equal(await editor.locator('button[type="submit"]').isEnabled(), true, 'a poor contrast does not stop saving')
    // The letter in white, by the swatch; the background typed by hand.
    await swatch('Letra', 'branco').click()
    const red = hueHex('red')
    assert.equal(await editor.locator('.ef-led-pvbig .ef-lb').evaluate(n => (n as HTMLElement).style.getPropertyValue('--lb-bg')), red, 'the preview follows the choice')
    await editor.locator('.ef-led-hex').first().fill('#b00020')
    assert.equal(await editor.locator('.ef-led-warn').isHidden(), true, 'a readable pair clears the warning')
    assert.equal(await editor.locator('.ef-led-pvbig .ef-lb').evaluate(n => (n as HTMLElement).style.getPropertyValue('--lb-bg')), '#b00020')
    await page.screenshot({ path: join(SHOTS, 'label-editor.png') })
    await editor.locator('button[type="submit"]').click()
    await page.waitForFunction(() => document.querySelector('.ef-led') === null)
    const made = (await request('labels')) as { id: string; text: string; icon?: string; fg: string; bg: string; pinned?: boolean }[]
    assert.equal(made.length, 1)
    assert.deepEqual({ text: made[0]!.text, icon: made[0]!.icon, fg: made[0]!.fg, bg: made[0]!.bg }, { text: 'Urgente', icon: iconName, fg: '#ffffff', bg: '#b00020' })
    const l1 = made[0]!.id
    // A second one by the request (the verbs of the daemon: parity), already pinned.
    const l2 = (await request('label', { text: 'Cliente', fg: '#ffffff', bg: hueHex('blue'), pinned: true })).label.id as string
    await request('tag', { effort: e1, add: [l1] })
    await request('tag', { effort: e2, add: [l1, l2] })
    await request('tag', { effort: e3, add: [l2] })

    // ---- 2. the popover lists it, the pin fixes it on the bar ----
    console.log('step 2')
    await fb.locator('.ef-fbtn').click()
    const row1 = page.locator(`.ef-pop-row[data-label="${l1}"]`)
    await row1.waitFor()
    assert.equal(await row1.locator('.ef-pop-n').innerText(), '2', 'the popover counts the efforts of the label')
    assert.equal(await page.locator('.ef-pop-q').isHidden(), true, 'the search shows only above 8 labels')
    assert.equal(await fb.locator(`.ef-fpin[data-label="${l1}"]`).count(), 0, 'not pinned yet')
    await row1.locator('.ef-pop-ib.pin').click()
    await fb.locator(`.ef-fpin[data-label="${l1}"]`).waitFor()
    assert.equal(await fb.locator(`.ef-fpin[data-label="${l1}"] .ef-fpin-n`).innerText(), '2', 'the chip shows its count')
    assert.equal((await request('labels')).find((l: { id: string }) => l.id === l1).pinned, true)
    await page.screenshot({ path: join(SHOTS, 'label-popover.png') })
    await fb.locator('.ef-fbtn').click()

    // ---- 3. the chips' gestures ----
    console.log('step 3')
    const pin1 = fb.locator(`.ef-fpin[data-label="${l1}"]`)
    const pin2 = fb.locator(`.ef-fpin[data-label="${l2}"]`)
    await pin1.click()
    let s = await waitSnap('only Urgente', x => x.filter.labels.length === 1)
    assert.deepEqual(s.filter.labels, [l1])
    assert.deepEqual(shownIds(s), [e1, e2].sort())
    await pin2.click()
    s = await waitSnap('adding Cliente', x => x.filter.labels.length === 2)
    assert.deepEqual(shownIds(s), [e1, e2, e3].sort(), 'several labels: an effort with any of them passes')
    await pin2.click({ modifiers: ['Alt'] })
    s = await waitSnap('only Cliente', x => x.filter.labels.length === 1 && x.filter.labels[0] === l2)
    assert.deepEqual(shownIds(s), [e2, e3].sort())
    await pin2.click({ modifiers: ['Alt'] })
    s = await waitSnap('back to all', x => x.filter.labels.length === 0)
    assert.equal(shownIds(s).length, 3)
    await pin1.click({ button: 'middle' })
    s = await waitSnap('the middle button leaves only Urgente', x => x.filter.labels.length === 1 && x.filter.labels[0] === l1)
    assert.deepEqual(shownIds(s), [e1, e2].sort())
    await pin1.click({ button: 'middle' })
    await waitSnap('the middle button again: back to all', x => x.filter.labels.length === 0)

    // ---- 4. editing a colour changes the chip on the card, no reload ----
    console.log('step 4')
    const chip = (id: string) => page.locator(`.ef-card[data-effort="${id}"] .ef-lb`).filter({ hasText: 'Urgente' })
    const bgOf = (id: string): Promise<string> => chip(id).evaluate(n => (n as HTMLElement).style.getPropertyValue('--lb-bg'))
    assert.equal(await bgOf(e1), '#b00020')
    await page.evaluate(() => { (document.querySelector('.ef-card') as unknown as { __kept: number }).__kept = 1 })
    await fb.locator('.ef-fbtn').click()
    await page.locator(`.ef-pop-row[data-label="${l1}"] .ef-pop-ib.edit`).click()
    assert.equal(await editor.locator('input[type="text"]').first().inputValue(), 'Urgente', 'the editor holds the label')
    assert.equal(await editor.locator('.ef-led-icons .ef-led-ic[aria-checked="true"]').getAttribute('data-icon'), iconName)
    await swatch('Fundo', 'verde').click()
    await editor.locator('button[type="submit"]').click()
    await page.waitForFunction(() => document.querySelector('.ef-led') === null)
    const green = hueHex('green')
    await page.waitForFunction(([id, c]) => (document.querySelector(`.ef-card[data-effort="${id}"] .ef-lb`) as HTMLElement | null)?.style.getPropertyValue('--lb-bg') === c, [e1, green] as const)
    assert.equal(await bgOf(e2), green, 'every card of the label changed')
    assert.equal(await page.evaluate(() => (document.querySelector('.ef-card') as unknown as { __kept?: number }).__kept), 1, 'no reload: the board kept its nodes')
    assert.equal((await request('labels')).find((l: { id: string }) => l.id === l1).pinned, true, 'editing keeps the pin')

    // ---- 5. removing: the question, then the label leaves everything ----
    console.log('step 5')
    await pin1.click()
    await waitSnap('filtering by Urgente', x => x.filter.labels.length === 1)
    await fb.locator('.ef-fbtn').click()
    await page.locator(`.ef-pop-row[data-label="${l1}"] .ef-pop-ib.edit`).click()
    await editor.locator('button', { hasText: 'Remover etiqueta' }).click()
    const ask = await editor.locator('.ef-led-ask').innerText()
    assert.match(ask, /Sai de 2 frentes e da barra/)
    await editor.locator('button', { hasText: /^Não$/ }).click()
    assert.equal(await editor.count(), 1, 'No keeps the editor')
    await editor.locator('button', { hasText: 'Remover etiqueta' }).click()
    await editor.locator('button', { hasText: /^Remover$/ }).click()
    await page.waitForFunction(() => document.querySelector('.ef-led') === null)
    s = await waitSnap('the label left the filter', x => x.filter.labels.length === 0 && shownIds(x).length === 3)
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('.ef-card .ef-lb')).some(n => n.textContent === 'Urgente'))
    assert.equal(await fb.locator(`.ef-fpin[data-label="${l1}"]`).count(), 0, 'gone from the bar')
    assert.deepEqual((await request('labels')).map((l: { id: string }) => l.id), [l2], 'gone from the catalog')
    assert.equal((await request('read', { effort: e1 })).effort.labels.length, 0, 'gone from the efforts')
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
