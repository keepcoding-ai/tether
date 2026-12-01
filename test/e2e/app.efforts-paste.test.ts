// E2E of a print pasted or dragged into the effort pane (M8 T16): a tetherd in this process on a private home and pipe, with the real
// channels and the real efforts record on its door and one fake `claude` agent (no LLM); the real app on the same pipe, hidden window.
// Nothing touches the person's tether.
//   1. a PNG File pasted on the pane (a ClipboardEvent with no file on disk) becomes an attachment: the file is in the effort's folder
//      with the channels' print name, the row is in Anexos, Activity says it;
//   2. a PNG File dragged onto Anexos with no path does the same, never over the first (a taken name gets " (2)"; here the names
//      differ by the second, so the drag keeps its own);
//   3. a dropped file that is not an image and has no path is still told.
// Run alone: node --test test/e2e/app.efforts-paste.test.ts   (one E2E at a time: the build is remade)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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
import type { WorkbenchSnapshot } from '../../extensions/efforts/renderer/workbench-pane.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  panelIds(): string[]
  ext: { efforts: {
    open(): void
    snapshot(): WorkbenchSnapshot | undefined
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
/** A 1x1 PNG. */
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG = Buffer.from(PNG_B64, 'base64')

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
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

test('efforts paste: a print pasted or dragged with no file becomes an attachment', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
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
    const ana = (await doorApi.slots.create({ kind: 'claude', cwd: home, name: 'ana' })).slotId
    await waitUntil(() => doorApi.slots.get(ana)?.status === 'running', 30_000, 'ana running')

    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.efforts?.open === 'function')
    const request = (name: string, args?: unknown): Promise<any> => page.evaluate(([n, a]) => window.__tether.ext.efforts.request(n as string, a), [name, args] as const)
    const waitEffort = async (id: string, what: string, fn: (s: EffortSnapshot) => boolean, ms = 15_000): Promise<EffortSnapshot> => {
      const end = Date.now() + ms
      for (;;) {
        const s = await page.evaluate(i => window.__tether.ext.efforts.effort(i), id)
        if (s !== undefined && fn(s)) return s
        if (Date.now() > end) throw new Error(`timeout: ${what}\n${JSON.stringify(s)}`)
        await new Promise(r => setTimeout(r, 100))
      }
    }

    const id = (await request('create', { title: 'Reforma da laje', owner: ana, body: 'Plano.' })).id as string
    const dir = join(home, 'efforts', id, 'attachments')
    await page.evaluate(() => window.__tether.ext.efforts.open())
    await page.waitForFunction(() => window.__tether.ext.efforts.snapshot()?.loaded === true)
    await page.locator(`.ef-card[data-effort="${id}"]`).click()
    await page.waitForFunction(i => window.__tether.panelIds().includes(`effort:${i}`), id)
    await waitEffort(id, 'loaded', x => x.loaded && x.title !== '')

    // ---- 1. paste: a PNG File on the pane, no file on disk ----
    await page.evaluate(b64 => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
      document.querySelector('.ef-place-attachments')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, PNG_B64)
    let s = await waitEffort(id, 'print pasted', x => x.attachments.count === 1)
    const first = s.attachments.names[0]!
    assert.match(first, /^Captura de tela \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}\.png$/)
    assert.deepEqual(readFileSync(join(dir, first)), PNG, 'the bytes are the pasted ones')
    assert.deepEqual(s.attachments.kinds, ['imagem'])
    const act = await request('activity', { effort: id })
    assert.ok(JSON.stringify(act).includes(first), 'Activity says it')

    // ---- 2. drag: a PNG File dropped on Anexos with no path ----
    await page.evaluate(b64 => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'da-web.png', { type: 'image/png' }))
      document.querySelector('.ef-place-attachments')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
    }, PNG_B64)
    s = await waitEffort(id, 'print dropped', x => x.attachments.count === 2)
    assert.ok(s.attachments.names.includes('da-web.png'))
    assert.ok(existsSync(join(dir, 'da-web.png')))

    // ---- 3. a non-image with no path is still told ----
    await page.evaluate(() => {
      const dt = new DataTransfer()
      dt.items.add(new File(['x'], 'solto.txt'))
      document.querySelector('.ef-place-attachments')!.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
    })
    s = await waitEffort(id, 'drop told', x => x.attachments.note.includes('lugar no disco'))
    assert.equal(s.attachments.count, 2)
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
