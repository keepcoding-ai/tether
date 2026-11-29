// E2E of the effort pane's three regions (marco 18a), window 1366x768: the effort | the channel | the management.
//   1. the whole pane: the three regions, the channel at least 360 px, nothing past the pane; "Mesa da frente" draws the desk;
//   2. the effort's divider dragged to its maximum (the channel stops at ~360) and to the rail; the rail opens back;
//   3. the management folds to its rail of faces and opens back;
//   4. the pane at half and at a third: only the channel (and the strip); the effort opens over it and Esc closes it; the
//      management too;
//   5. the effort's width comes back after a reload.
// Real channels and efforts record on the door, two fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM). Private home
// and pipe, hidden window. Run alone: node --test test/e2e/app.efforts-frente-layout.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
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
import type { EffortSnapshot } from '../../extensions/efforts/renderer/effort-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  desks(): { id: string; name: string; panes: string[] }[]
  ext: { efforts: {
    openEffort(id: string): void
    effort(id: string): EffortSnapshot | undefined
    request(name: string, args?: unknown): Promise<any>
  } }
}
declare const window: { __tether: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m18'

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

test('efforts frente layout: three regions, the dividers, the four tiers, the width kept', { timeout: 480_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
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
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), desks: doorApi.desks, log: m => logs.push(m) }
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
    await running('bia')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.openEffort === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const snap = (id: string): Promise<EffortSnapshot | undefined> => page.evaluate(i => window.__tether.ext.efforts.effort(i), id)
    // The page forbids eval (CSP): poll the snapshot and judge it here.
    const waitEffort = async (id: string, what: string, fn: (s: EffortSnapshot) => boolean, ms = 15_000): Promise<EffortSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await snap(id)
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s?.layout ?? s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }

    const e1 = (await request('create', { title: 'Oficina: agenda de reparos', owner: ana })).id as string
    // The effort on the desk where the agents are: "Mesa da frente" draws it.
    await page.waitForFunction(() => window.__tether.desks().length > 0)
    const desks = await page.evaluate(() => window.__tether.desks())
    const home1 = desks.find(d => d.panes.includes(ana)) ?? desks[0]!
    await waitUntil(() => doorApi.desks.map()?.desks.some(d => d.id === home1.id) === true, 15_000, 'the daemon knows the desk')
    await request('set', { effort: e1, desk: home1.name })

    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    await page.waitForFunction(() => Math.abs(document.documentElement.clientWidth - 1366) < 10)
    await page.evaluate(i => window.__tether.ext.efforts.openEffort(i), e1)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), e1)
    await waitEffort(e1, 'channel mounted', x => x.loaded && x.channel.mounted)

    const sizeWindow = async (w: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, ww) => { BrowserWindow.getAllWindows()[0]?.setSize(ww, 768) }, w)
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 20, w)
      await new Promise(r => setTimeout(r, 350))
    }
    // Nothing of the pane passes its edges (what is closed over the channel is out of sight and skipped).
    const overflowing = (): Promise<string[]> => page.evaluate(() => {
      const pane = document.querySelector('.ef-ep')!.getBoundingClientRect()
      const out: string[] = []
      for (const e of Array.from(document.querySelectorAll<HTMLElement>('.ef-ep *'))) {
        const b = e.getBoundingClientRect()
        if (b.width === 0 || b.height === 0) continue
        if (e.closest('[hidden]') || e.closest('.ef-ep-toast') || e.closest('[aria-hidden="true"]')) continue
        if (getComputedStyle(e).visibility === 'hidden') continue
        if (b.right > pane.right + 1 || b.left < pane.left - 1) out.push(`${e.className || e.tagName} [${Math.round(b.left)},${Math.round(b.right)}] pane=[${Math.round(pane.left)},${Math.round(pane.right)}]`)
      }
      return out.slice(0, 8)
    })
    const grip = async (sel: string): Promise<{ x: number; y: number }> => {
      const b = (await page.locator(sel).boundingBox())!
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    const dragTo = async (sel: string, x: number): Promise<void> => {
      const g = await grip(sel)
      await page.mouse.move(g.x, g.y)
      await page.mouse.down()
      for (let i = 1; i <= 8; i++) await page.mouse.move(g.x + ((x - g.x) * i) / 8, g.y)
      await page.mouse.up()
      await new Promise(r => setTimeout(r, 150))
    }

    // ---- 1. the whole pane: the three regions ----
    console.log('whole')
    let s = await waitEffort(e1, 'desktop, three regions, the desk drawn', x => x.layout.tier === 'desktop' && x.layout.front === 'region' && x.layout.gest === 'region' && x.layout.deskRows > 0)
    assert.ok(s.layout.channelWidth >= 360, `the channel at least 360 (${JSON.stringify(s.layout)})`)
    assert.ok(s.layout.frontWidth > 300 && s.layout.gestWidth >= 240, `the effort and the management shown (${JSON.stringify(s.layout)})`)
    assert.ok(Math.abs(s.layout.frontWidth + s.layout.channelWidth + s.layout.gestWidth - s.layout.pane) <= 8, `the three fill the pane (${JSON.stringify(s.layout)})`)
    assert.deepEqual(await overflowing(), [], 'nothing passes the pane (whole)')
    assert.equal(await page.locator('.ef-ep .ef-ep-side-n').count(), 0, 'no header of the pane over the channel view')
    assert.equal(await page.locator('.ef-ep-center .ef-ep-chan').count(), 1, 'the channel view in the centre')
    assert.ok(await page.locator('.ef-ep-gsec-members .ef-ep-members > *').count() > 0, '"Neste canal": the members column of the channel view')
    await page.screenshot({ path: join(SHOTS, 'inteira.png') })

    // ---- 2. the effort's divider: to the maximum, to the rail, and back ----
    console.log('drag max')
    const pane = (await page.locator('.ef-ep').boundingBox())!
    await dragTo('.ef-ep-div-front', pane.x + pane.width - 20)
    s = (await snap(e1))!
    assert.ok(s.layout.channelWidth >= 355 && s.layout.channelWidth <= 375, `the channel stops at ~360 (${JSON.stringify(s.layout)})`)
    assert.ok(s.layout.frontWidth <= pane.width * 0.7 + 1, 'the effort at most 70%')
    assert.deepEqual(await overflowing(), [], 'nothing passes the pane (effort at its maximum)')
    await page.screenshot({ path: join(SHOTS, 'frente-maximo.png') })
    const maxWidth = s.layout.frontWidth

    console.log('drag rail')
    await dragTo('.ef-ep-div-front', pane.x + 90)
    s = await waitEffort(e1, 'the rail', x => x.layout.front === 'rail')
    assert.ok(s.layout.frontWidth >= 40 && s.layout.frontWidth <= 48, `the rail is ~44 px (${JSON.stringify(s.layout)})`)
    assert.ok(await page.locator('.ef-ep-front-rail').isVisible(), 'the rail with the title')
    assert.equal(await page.locator('.ef-ep-rail-t').innerText(), 'Oficina: agenda de reparos')
    await page.screenshot({ path: join(SHOTS, 'frente-trilho.png') })
    await page.locator('.ef-ep-front-rail').click()
    s = await waitEffort(e1, 'the rail opened back', x => x.layout.front === 'region')
    assert.ok(Math.abs(s.layout.frontWidth - maxWidth) <= 2, `back to the width before the drag (${s.layout.frontWidth} vs ${maxWidth})`)
    // The fold button folds it too.
    await page.locator('.ef-ep-front-fold').click()
    await waitEffort(e1, 'folded by the button', x => x.layout.front === 'rail')
    await page.locator('.ef-ep-front-rail').click()
    await waitEffort(e1, 'open again', x => x.layout.front === 'region')

    // ---- 3. the management folds to its rail of faces ----
    console.log('management')
    await page.locator('.ef-ep-gest-fold').click()
    s = await waitEffort(e1, 'the management on its rail', x => x.layout.gest === 'rail')
    assert.ok(s.layout.gestWidth >= 44 && s.layout.gestWidth <= 52, `the rail of faces (${JSON.stringify(s.layout)})`)
    assert.ok(await page.locator('.ef-ep-gest-rail .ef-ep-face').count() > 0, 'the faces on the rail')
    await page.locator('.ef-ep-gest-rail').click()
    await waitEffort(e1, 'the management open', x => x.layout.gest === 'region')

    // A known width, kept for the reload.
    await dragTo('.ef-ep-div-front', pane.x + 600)
    s = (await snap(e1))!
    const kept = s.layout.saved.front
    assert.ok(Math.abs(kept - 600) <= 4, `the width dragged (${kept})`)

    // ---- 4. half and a third: only the channel; the effort and the management over it ----
    for (const [w, name] of [[683, 'metade'], [455, 'um-terco']] as const) {
      console.log(name)
      await sizeWindow(w)
      s = await waitEffort(e1, `${name}: mobile`, x => x.layout.tier === 'mobile')
      assert.equal(s.layout.frontWidth, 0, 'the effort is not a column')
      assert.equal(s.layout.gestWidth, 0, 'the management is not a column')
      assert.ok(Math.abs(s.layout.channelWidth - s.layout.pane) <= 2, `only the channel (${JSON.stringify(s.layout)})`)
      assert.ok(await page.locator('.ef-ep-strip').isVisible(), 'the strip on top')
      assert.equal(await page.locator('.ef-ep-strip-t').innerText(), 'Oficina: agenda de reparos')
      assert.deepEqual(await overflowing(), [], `nothing passes the pane (${name})`)
      await page.screenshot({ path: join(SHOTS, `${name}.png`) })
      await page.locator('.ef-ep-strip-t').click()
      s = await waitEffort(e1, `${name}: the effort over the channel`, x => x.layout.over === 'front')
      await new Promise(r => setTimeout(r, 300))
      assert.ok(await page.locator('.ef-ep-veil').isVisible(), 'the veil under it')
      assert.ok(await page.locator('.ef-ep-front .ef-ep-title').isVisible(), 'the document over the channel')
      await page.screenshot({ path: join(SHOTS, `${name}-frente-por-cima.png`) })
      await page.keyboard.press('Escape')
      await waitEffort(e1, `${name}: Esc closes`, x => x.layout.over === '')
      await page.locator('.ef-ep-strip-faces').click()
      await waitEffort(e1, `${name}: the management over the channel`, x => x.layout.over === 'gest')
      await new Promise(r => setTimeout(r, 300))
      assert.ok(await page.locator('.ef-ep-gsec-desk').isVisible(), '"Mesa da frente" over the channel')
      await page.keyboard.press('Escape')
      await waitEffort(e1, `${name}: Esc closes the management`, x => x.layout.over === '')
    }

    // ---- the tablet: effort | channel, the management over it on demand ----
    console.log('tablet')
    await sizeWindow(1100)
    s = await waitEffort(e1, 'tablet', x => x.layout.tier === 'tablet')
    assert.equal(s.layout.front, 'region')
    assert.equal(s.layout.gest, 'rail')
    assert.ok(s.layout.channelWidth >= 360, `tablet: the channel at least 360 (${JSON.stringify(s.layout)})`)
    assert.deepEqual(await overflowing(), [], 'nothing passes the pane (tablet)')
    await page.locator('.ef-ep-gest-rail').click()
    await waitEffort(e1, 'tablet: the management over', x => x.layout.over === 'gest')
    await page.keyboard.press('Escape')
    await waitEffort(e1, 'tablet: closed', x => x.layout.over === '')

    // ---- 5. the width comes back after a reload ----
    console.log('reload')
    await sizeWindow(1366)
    await waitUntil(() => { try { return new RegExp(`"front":\\s*${kept}\\b`).test(readFileSync(join(home, 'layout.json'), 'utf8')) } catch { return false } }, 15_000, 'the width reached layout.json')
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.effort === 'function')
    s = await waitEffort(e1, 'the pane back with its width', x => x.loaded && x.layout.tier === 'desktop' && x.layout.saved.front === kept, 30_000)
    assert.ok(Math.abs(s.layout.frontWidth - kept) <= 2, `the effort's width came back (${s.layout.frontWidth} vs ${kept})`)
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
