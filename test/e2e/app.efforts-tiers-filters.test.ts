// E2E of the Workbench's header and filter bar in the four tiers (M19): the pane held at the whole desk, half, a third, a tablet
// width and a wide window. In each: the tier written on the root, nothing past the pane's edge, one line (or the compact mobile
// header), the chips giving way to +N, the Filtros sheet on mobile and the popover inside the pane. Captures in SHOTS.
// Run alone: node --test test/e2e/app.efforts-tiers-filters.test.ts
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
import type { WorkbenchSnapshot } from '../../extensions/efforts/renderer/workbench-pane.ts'
import { tierOf } from '../../extensions/regency/renderer/layout-rules.ts'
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
const SHOTS = 'C:/atrium/.tmp/tether-efforts/m19/filters'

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

test('efforts tiers: the header and the filter bar in the four tiers', { timeout: 420_000 }, async () => {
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
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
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

    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.waitForFunction(() => window.__tether.panelIds().includes('efforts:workbench'))
    await waitSnap('loaded', x => x.loaded)
    // Efforts, a decision and eight pinned labels (more than a tablet bar can hold).
    const mk = async (title: string, owner: string, status?: string): Promise<string> => {
      const e = await request('create', { title, owner })
      if (status) await request('set', { effort: e.id, status })
      return e.id as string
    }
    const e1 = await mk('Levantar a planta da obra', ana)
    await mk('Cobrir a laje do segundo andar', bia, 'doing')
    await mk('Conferir o orçamento', ana, 'review')
    const ask = door.verbs.find('efforts', 'ask')
    assert.ok(ask)
    const asked = await door.verbs.run(ask, { slotId: ana, state: doorApi.slots.get(ana)!, via: 'mcp', proven: true }, { effort: e1, question: 'Telha ou laje?' })
    assert.equal(asked.isError, undefined, asked.text)
    const names = ['Cliente', 'Urgente', 'Financeiro', 'Jurídico', 'Obra', 'Compras', 'Projeto', 'Entrega']
    for (const text of names) await request('label', { text, fg: '#ffffff', bg: '#2563eb', pinned: true })
    await waitSnap('the board and the pill', x => x.pill !== undefined && x.columns.reduce((n, c) => n + c.ids.length, 0) >= 3)
    await page.waitForFunction(n => document.querySelectorAll('.ef-fpin').length >= n, names.length)
    await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1366, 768) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1300)

    // The pane's width stands in for a split of the desk: the Workbench's own root is held at 1, 1/2 and 1/3 of the desk.
    const full = await page.evaluate(() => document.querySelector<HTMLElement>('.ef-wb')!.getBoundingClientRect().width)
    const hold = (w: number): Promise<void> => page.evaluate(px => {
      const wb = document.querySelector<HTMLElement>('.ef-wb')!
      wb.style.width = `${px}px`
      wb.style.maxWidth = `${px}px`
      wb.style.flex = 'none'
    }, w)
    const measure = (): Promise<{ tier: string; w: number; headRows: number; headH: number; barRows: number; barH: number; barOver: number; headOver: number; pins: number; shown: number; more: string; fits: boolean }> => page.evaluate(() => {
      const wb = document.querySelector<HTMLElement>('.ef-wb')!
      const head = wb.querySelector<HTMLElement>('.ef-head')!
      const bar = wb.querySelector<HTMLElement>('.ef-fbar')!
      const rows = (box: HTMLElement): number => {
        const cs = Array.from(box.querySelectorAll<HTMLElement>(':scope > *, :scope > .ef-fctl > *, :scope > .ef-head-r > *'))
          .filter(x => x.offsetParent !== null && x.getBoundingClientRect().height > 0 && !x.classList.contains('ef-fscrim'))
          .map(x => { const r = x.getBoundingClientRect(); return r.top + r.height / 2 }).sort((p, q) => p - q)
        return cs.reduce((n, c, i) => (i > 0 && c - cs[i - 1]! > 14 ? n + 1 : n), cs.length > 0 ? 1 : 0)
      }
      const pins = Array.from(bar.querySelectorAll<HTMLElement>('.ef-fpin'))
      const more = bar.querySelector<HTMLElement>('.ef-fmore')
      const wr = wb.getBoundingClientRect()
      const inside = Array.from(wb.querySelectorAll<HTMLElement>('.ef-head *, .ef-fbar *')).filter(x => x.offsetParent !== null && !x.closest('.ef-fpins') && x.getBoundingClientRect().width > 0)
      return {
        tier: wb.dataset.tier ?? '', w: Math.round(wr.width),
        headRows: rows(head), headH: Math.round(head.getBoundingClientRect().height),
        barRows: rows(bar), barH: Math.round(bar.getBoundingClientRect().height),
        barOver: bar.scrollWidth - bar.clientWidth, headOver: head.scrollWidth - head.clientWidth,
        pins: pins.length, shown: pins.filter(p => p.offsetParent !== null).length, more: more && more.offsetParent !== null ? more.textContent ?? '' : '',
        fits: inside.every(x => { const r = x.getBoundingClientRect(); return r.right <= wr.right + 1 && r.left >= wr.left - 1 }),
      }
    })

    // The tier each width must give (the ruler of four); 900 stands for a tablet pane and 2800 (a wide window) for the wide.
    const cases: { name: string; w: number; wide?: boolean }[] = [
      { name: 'inteira', w: full }, { name: 'metade', w: Math.floor(full / 2) }, { name: 'terco', w: Math.floor(full / 3) },
      { name: 'tablet', w: 900 }, { name: 'larga', w: 0, wide: true },
    ]
    for (const c of cases) {
      console.log(`${c.name} ${c.w}`)
      if (c.wide) {
        await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(2800, 900) })
        await page.waitForFunction(() => document.documentElement.clientWidth >= 2600)
        await page.evaluate(() => { const wb = document.querySelector<HTMLElement>('.ef-wb')!; wb.style.width = ''; wb.style.maxWidth = ''; wb.style.flex = '' })
        await page.waitForFunction(() => document.querySelector<HTMLElement>('.ef-wb')!.getBoundingClientRect().width >= 2560)
      } else await hold(c.w)
      const width = c.wide ? await page.evaluate(() => document.querySelector<HTMLElement>('.ef-wb')!.getBoundingClientRect().width) : c.w
      const tier = tierOf(width)
      await page.waitForFunction(t => document.querySelector<HTMLElement>('.ef-wb')!.dataset.tier === t, tier)
      await new Promise(r => setTimeout(r, 300))
      const m = await measure()
      console.log(JSON.stringify(m))
      assert.equal(m.tier, tier, `${c.name}: the tier written`)
      assert.ok(m.fits, `${c.name}: nothing in the header or the bar passes the pane's edge`)
      assert.ok(m.barOver <= 0 && m.headOver <= 0, `${c.name}: no horizontal overflow (${m.barOver}, ${m.headOver})`)
      if (tier !== 'mobile') {
        assert.equal(m.headRows, 1, `${c.name}: the header is one line`)
        assert.equal(m.barRows, 1, `${c.name}: the bar is one line`)
      }
      if (tier === 'tablet') {
        assert.ok(m.shown < m.pins && m.more.startsWith('+'), `tablet: the chips that do not fit give way to +N (${m.shown}/${m.pins} ${m.more})`)
        assert.equal(m.shown + Number(m.more.slice(1)), m.pins, 'tablet: +N counts the hidden ones')
      }
      if (tier === 'wide') { assert.equal(m.more, '', 'wide: every chip'); assert.equal(m.shown, m.pins) }
      if (tier === 'mobile') {
        assert.equal(await page.locator('.ef-fmob').isVisible(), true, 'mobile: the Filtros button')
        assert.equal(await page.locator('.ef-fctl .ef-sel').first().isVisible(), false, 'mobile: the controls stay folded')
        assert.equal(m.shown, m.pins, 'mobile: every chip is in the row that scrolls')
        assert.ok(m.headH <= 100, `mobile: the header stays compact (${m.headH}px)`)
        await page.locator('.ef-fmob').click()
        await page.locator('.ef-fbar.open .ef-fctl').waitFor()
        const box = await page.locator('.ef-fctl .ef-sel').first().boundingBox()
        assert.ok(box && box.height >= 44, 'mobile: touch targets of 44px')
        await page.locator('.ef-fctl .ef-lbwrap .ef-fbtn').click()
        await page.locator('.ef-fctl .ef-pop').waitFor()
        const pop = await page.locator('.ef-fctl .ef-pop').boundingBox()
        const wbBox = await page.locator('.ef-wb').boundingBox()
        assert.ok(pop && wbBox && pop.x >= wbBox.x - 1 && pop.x + pop.width <= wbBox.x + wbBox.width + 1, 'mobile: the labels open inside the sheet')
        await page.locator('.ef-fctl .ef-pop-row').first().locator('input').check()
        await page.locator('.ef-fmob .ef-fbtn-k').waitFor()
        assert.equal(await page.locator('.ef-fmob .ef-fbtn-k').innerText(), '1', 'mobile: the count of filters on')
        await page.locator('.ef-wb').screenshot({ path: join(SHOTS, `${c.name}-folhas.png`) })
        await page.locator('.ef-fsheet-x').click()
        assert.equal(await page.locator('.ef-fbar.open').count(), 0, 'mobile: Pronto closes the sheet')
        await page.locator('.ef-fmob').click()
        await page.locator('.ef-fctl .ef-clear').click()
        await page.locator('.ef-fsheet-x').click()
      } else {
        // The popover never passes the pane's edge, wherever the button is.
        await page.locator('.ef-lbwrap .ef-fbtn').click()
        await page.locator('.ef-pop').waitFor()
        const pop = await page.locator('.ef-pop').boundingBox()
        const wbBox = await page.locator('.ef-wb').boundingBox()
        assert.ok(pop && wbBox && pop.x >= wbBox.x && pop.x + pop.width <= wbBox.x + wbBox.width, `${c.name}: the popover stays inside the pane`)
        await page.locator('.ef-wb').screenshot({ path: join(SHOTS, `${c.name}-popover.png`) })
        await page.locator('.ef-lbwrap .ef-fbtn').click()
      }
      await page.locator('.ef-wb').screenshot({ path: join(SHOTS, `${c.name}.png`) })
    }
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
