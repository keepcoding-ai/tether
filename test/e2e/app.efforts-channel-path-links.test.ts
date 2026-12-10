// E2E of the path link in the channel embedded beside an effort's document (1366x768): the same gestures that
// app.channels-path-links.test.ts proves in a plain channel tab must work in the effort's tab:
//   1. a plain click on the path (in inline code) opens the file in a tab, and the effort's tab is not the one that wins the focus;
//   2. Alt+click does the same as the click for a file (a peek only matters for a link to a pane);
//   3. the right button opens the link's menu ("Copiar caminho").
// Real channels and efforts on a private home and pipe, a fake `claude` agent (no LLM), hidden window.
// Run alone: node --test test/e2e/app.efforts-channel-path-links.test.ts   (one E2E at a time: the build is remade)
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
import { registerChannelRequests } from '../../extensions/channels/daemon/requests.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { USER } from '../../extensions/channels/rules.ts'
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
  activePanelId?(): string | undefined
  notes(): { id: string; path: string; cursor: { lineNumber: number; column: number } | undefined }[]
  ext: { efforts: {
    effort(id: string): EffortSnapshot | undefined
    request(name: string, args?: unknown): Promise<any>
  } }
}
declare const window: { __tether: Hooks }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.EFFORTS_CHANNEL_PATH_LINKS_SHOTS_DIR ?? 'C:/atrium/.tmp/tether-chat-texto/link-piece' // secret-guard:allow (env var name, not a value)
const slash = (p: string): string => p.replace(/\\/g, '/')
const same = (a: string, b: string): boolean => slash(a).toLowerCase() === slash(b).toLowerCase()

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('effort pane: a path link in the embedded channel follows, peeks and opens its menu like in a channel tab', { timeout: 420_000 }, async () => {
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
  for (const d of registerChannelRequests(chApi, Promise.resolve(ch))) own.add(d)
  const doorApi = door.apiFor(EXT_ID, own)
  const store = openEffortsStore({ io: fsIo, home })
  await store.ready
  const ctx: EffortsCtx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: m => logs.push(m) }
  own.add({ dispose: emitChanges({ events: doorApi.events, log: m => logs.push(m) }, ctx) })
  for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: m => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
  for (const d of registerEffortRequests(doorApi, Promise.resolve(ctx))) own.add(d)

  let app: ElectronApplication | undefined
  try {
    const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(id)?.status === 'running', 30_000, 'ana running')

    const dir = join(home, 'obra')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'AGENTS.md')
    writeFileSync(file, Array.from({ length: 14 }, (_, i) => `linha ${i + 1}`).join('\n') + '\n')
    const f = slash(file)

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.request === 'function')
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setSize(1366, 768) })
    await page.waitForFunction(() => document.documentElement.clientWidth >= 1360 && document.documentElement.clientWidth <= 1370)
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)

    const effort = (await request('create', { title: 'Obra com caminho', owner: id })).id as string
    const read = await request('read', { effort })
    const channelId = (read.effort ?? read).channel as string
    assert.ok(channelId, 'the effort has a channel')
    const said = await ch.say(USER, channelId, { body: `veja \`${f}:10\` na frente` })
    assert.ok(said.ok)
    const seq = said.line.seq

    // Open the effort's tab: the document on the left, the channel on the right.
    await page.evaluate(i => (window.__tether as any).ext.efforts.open?.(i), effort).catch(() => undefined)
    await page.evaluate(() => (window.__tether as any).ext.efforts.open())
    await page.locator(`.ef-card[data-effort="${effort}"]`).click()
    await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), effort)
    const end = Date.now() + 15_000
    for (;;) {
      const s = await page.evaluate(i => window.__tether.ext.efforts.effort(i), effort)
      if (s?.loaded && s.channel.mounted) break
      if (Date.now() > end) throw new Error(`timeout: channel mounted\n${JSON.stringify(s)}`)
      await new Promise(r => setTimeout(r, 100))
    }
    const side = page.locator('.ef-ep-chan')
    const link = side.locator(`.ch-msg[data-seq="${seq}"] a.ch-link`).first()
    await link.waitFor().catch(async e => {
      const dump = await side.evaluate((n: any) => `text=${n.innerText.slice(0, 600)}\nclasses=${Array.from(new Set(Array.from(n.querySelectorAll('*')).map((e: any) => String(e.getAttribute('class') ?? '')))).filter((c: any) => /msg|line|log|feed/.test(c)).join(' | ')}`)
      console.error(`embedded channel html: ${dump}`)
      throw e
    })
    assert.equal(slash(await link.innerText()), `${f}:10`, 'the path in code is a link in the embedded channel')
    await page.screenshot({ path: join(SHOTS, 'effort-link.png') })

    const effortPanel = `effort:${effort}`
    const notes = (): Promise<{ path: string; cursor?: { lineNumber: number } }[]> => page.evaluate(() => window.__tether.notes())
    const activeId = (): Promise<string | undefined> => page.evaluate(() => (window.__tether as any).activeId())
    const backToEffort = async (): Promise<void> => {
      await page.evaluate(p => (window.__tether as any).activate(p), effortPanel)
      await page.waitForFunction(p => (window.__tether as any).activeId() === p, effortPanel)
    }
    const noteIds = async (): Promise<string[]> => (await notes()).map(n => (n as any).id)

    // ---- 3. the right button: the link's menu ----
    await link.click({ button: 'right' })
    const menu = await page.waitForSelector('#ctx-menu', { timeout: 5_000 }).catch(() => null)
    const rows = menu ? (await page.locator('#ctx-menu li').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim()) : []
    console.log(`right button -> menu rows: ${JSON.stringify(rows)}`)
    if (menu) { await page.keyboard.press('Escape'); await page.waitForFunction(() => document.getElementById('ctx-menu') === null) }
    assert.ok(rows.includes('Copiar caminho'), `the right button opens the link's menu (rows: ${rows.join(' | ')})`)

    // ---- 2. Alt+click ----
    await link.click({ modifiers: ['Alt'] })
    await new Promise(r => setTimeout(r, 1500))
    const afterAlt = await notes()
    console.log(`alt+click -> notes: ${JSON.stringify(afterAlt.map(n => n.path))}`)
    const activeAfterAlt = await activeId()
    console.log(`alt+click -> active panel: ${activeAfterAlt}; panels: ${JSON.stringify(await page.evaluate(() => window.__tether.panelIds()))}`)
    assert.ok(afterAlt.some(n => same(n.path, file)), 'Alt+click opens the file')
    assert.ok((await noteIds()).includes(activeAfterAlt ?? ''), `Alt+click leaves the file's tab in front (active: ${activeAfterAlt})`)

    // ---- 1. plain click: back on the effort's tab, the note's tab exists already (the cursor and the front tab are the proof) ----
    await backToEffort()
    await link.waitFor()
    await link.click()
    await new Promise(r => setTimeout(r, 1500))
    const afterClick = await notes()
    const activeAfterClick = await activeId()
    console.log(`click -> notes: ${JSON.stringify(afterClick.map(n => ({ p: n.path, line: n.cursor?.lineNumber })))}; active: ${activeAfterClick}`)
    assert.ok(afterClick.some(n => same(n.path, file) && n.cursor?.lineNumber === 10), 'the click opens the file at line 10')
    assert.ok((await noteIds()).includes(activeAfterClick ?? ''), `the click leaves the file's tab in front (active: ${activeAfterClick})`)
    await page.screenshot({ path: join(SHOTS, 'after-click.png') })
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
