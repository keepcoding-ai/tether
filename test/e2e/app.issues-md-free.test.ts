// DIAGNOSIS (scratch measure, no product change): do the 20 markdown block readers of an issue leak, or is the window's memory a plateau?
// Opens 20 readers under the items of one issue, closes them, five times; reads after EVERY close (and at the baseline and with 20 open),
// always after two HeapProfiler.collectGarbage, via CDP Performance.getMetrics (JSHeapUsedSize, Nodes, JSEventListeners, Documents, Frames)
// plus the live editor count, the iframe count in the issue pane and the renderer working set. Prints a table; asserts only that the page has no error.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-md-free.test.ts   (TETHER_* cleared; TETHER_E2E_HIDDEN='1')
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import * as issuesDaemon from '../../extensions/issues/daemon.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { Profile } from '../../src/core/profile.ts'
import { writeProfiles } from '../../src/core/profile-sync.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = { panelIds(): string[] }
declare const window: { __tether: Hooks & { ext: Record<string, Record<string, any>> }; tether: { request(r: unknown): Promise<any> } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const errors: string[] = []
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page, errors }
}

const BLOCK_MD = [
  '# Desenho da tela',
  '',
  '| Parte | Estado |',
  '|---|---|',
  '| tabela | pronta |',
  '',
  'Veja [a documentação](https://example.com/docs), fale em #geral e leia C:/Windows/win.ini.',
].join('\n')

test('issue blocks: 20 readers opened and closed five times, memory read after a double GC (diagnosis)', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  const WRAP = join(home, 'wrap-agent.cjs')
  writeFileSync(WRAP, `const fs = require('node:fs'), path = require('node:path')\nfs.writeFileSync(path.join(${JSON.stringify(home)}, 'who-' + process.env.TETHER_SLOT_ID + '.json'), JSON.stringify({ id: process.env.TETHER_SLOT_ID, key: process.env.TETHER_SLOT_KEY }))\nrequire(${JSON.stringify(AGENT)})\n`)
  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CLAUDE/i.test(k)) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      return { command: process.execPath, args: [WRAP], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async b => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  contribution.channels = () => []

  const profiles: Profile[] = [{ id: 'claude', name: 'claude', agent: 'claude', args: [], default: true }]
  writeProfiles(home, profiles)
  const entries: ExtensionEntry<TetherDaemon>[] = [
    { manifest: forAgents, activate: api => wire(api).disposables },
    { manifest: channels.manifest, activate: api => channels.activate(api) },
    { manifest: issuesDaemon.manifest, activate: api => issuesDaemon.activate(api) },
  ]
  const host = new DaemonExtensionHost({ home, enabled: ['issues'], log: m => logs.push(m), door, extensions: entries, profileStore: { profiles: () => profiles } })
  host.activate()
  const daemon = await startDaemon({
    home, pipe, memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
    transformPlan: host.transformPlan, onSlot: host.emitSlot, log: m => logs.push(m),
  })
  await door.releaseInactive(host.activated)
  host.emitStarted()
  const api = door.apiFor(FOR_AGENTS_ID, own)

  let app: ElectronApplication | undefined
  try {
    const dona = (await api.slots.create({ kind: 'claude', cwd: home, name: 'dona', desk: 'desk-1' })).slotId
    await waitUntil(() => api.slots.get(dona)?.status === 'running' && api.slots.readScreen(dona).data.includes('READY'), 30_000, 'dona running')

    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), dona)

    const req = async <T = any>(name: string, args: unknown): Promise<T> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined) throw new Error(`request issues.${name} ${JSON.stringify(args)} answered no result: ${JSON.stringify(r).slice(0, 400)}`)
      return r.result as T
    }
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
    }
    const asDona = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const file = join(home, `who-${dona}.json`)
      await until(() => existsSync(file), 20_000, 'the stand-in to write who it is')
      const me = JSON.parse(readFileSync(file, 'utf8')) as { id: string; key: string }
      const env: NodeJS.ProcessEnv = { ...process.env }
      for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
      delete env.NODE_TEST_CONTEXT
      Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_SLOT_ID: me.id, TETHER_SLOT_KEY: me.key })
      return new Promise((res, rej) => {
        execFile(process.execPath, [BIN, 'issues', name, '--json', JSON.stringify(args), '--json'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
          const text = (code === 0 ? stdout : stderr).trim()
          let data: any
          try { data = JSON.parse(text) } catch { rej(new Error(`issues ${name} as dona: exit ${code}, not JSON: ${text.slice(0, 400)}`)); return }
          if (code !== 0 || data.error !== undefined) rej(new Error(`issues ${name} as dona refused; exit ${code}, answer ${JSON.stringify(data).slice(0, 400)}`))
          else res(data)
        })
      })
    }
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const snap = (id: string): Promise<any> => page.evaluate(i => window.__tether.ext!.issues!.issue(i), id)
    const editors = (): Promise<{ slot: number; dom: number; holder?: string }> => page.evaluate(() => window.__tether.ext!.issues!.issueEditors())
    const pane = (title: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const renderer = (): Promise<number> => app!.evaluate(({ app }) => Math.round(app.getAppMetrics().filter(p => p.type === 'Tab').reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024))

    const bigMade = await asDona('create', { title: 'Vinte trechos', plan: Array.from({ length: 20 }, (_, i) => `item ${i + 1}`).join('\n') })
    const issueId = bigMade.issue as string
    for (let n = 1; n <= 20; n++) await req('block', { issue: bigMade.number, item: `p${n}`, text: `${BLOCK_MD}\n\nItem ${n}.` })
    await follow(`tether://issue/${issueId}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), issueId)
    const bp = pane('Vinte trechos')
    await bp.locator('[data-key="p20"] .is-bs').waitFor()
    const toggle = (n: number) => page.evaluate(([i, item]) => window.__tether.ext!.issues!.issueBlock(i, item, 'toggle'), [issueId, `p${n}`] as const)

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const row = async (label: string): Promise<string> => {
      await cdp.send('HeapProfiler.collectGarbage'); await sleep(500)
      await cdp.send('HeapProfiler.collectGarbage'); await sleep(500)
      const { metrics } = await cdp.send('Performance.getMetrics') as { metrics: { name: string; value: number }[] }
      const g = (k: string): number => metrics.find(m => m.name === k)?.value ?? -1
      const heapMb = (g('JSHeapUsedSize') / 1048576).toFixed(1)
      return `${label} | ${heapMb} | ${g('Nodes')} | ${g('JSEventListeners')} | ${g('Documents')} | ${g('Frames')} | ${(await editors()).dom} | ${await bp.locator('iframe').count()} | ${await renderer()}`
    }
    const openAll = async (): Promise<void> => {
      for (let n = 1; n <= 20; n++) await toggle(n)
      await until(async () => (await snap(issueId)).blocks.frames === 20, 60_000, '20 readers')
      // No Playwright element handle is kept (a handle holds the iframe alive and would fake a leak): the page itself says every frame drew its table.
      await until(() => page.evaluate(() => [...(globalThis as any).document.querySelectorAll('.is-pane iframe.is-md')].filter((f: any) => f.contentDocument?.querySelector('#root table')).length === 20), 60_000, '20 tables drawn')
      await sleep(500)
    }
    const closeAll = async (): Promise<void> => {
      for (let n = 1; n <= 20; n++) await toggle(n)
      await until(async () => (await snap(issueId)).blocks.frames === 0, 60_000, 'the 20 readers to go')
      await sleep(500)
    }

    const table: string[] = ['momento | heap MB | Nodes | Listeners | Documents | Frames | editores | iframes no painel | janela MB (workingSet)']
    table.push(await row('a baseline fechados'))
    await openAll()
    table.push(await row('b 20 abertos'))
    await closeAll()
    table.push(await row('c 20 fechados (ciclo 1)'))
    for (let c = 2; c <= 6; c++) {
      await openAll()
      await closeAll()
      table.push(await row(`fechados (ciclo ${c})`))
    }
    console.log(`\nMEDIDA DE CICLOS (GC duplo antes de cada leitura):\n${table.join('\n')}\n`)

    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    assert.deepEqual(bad, [], `no error in the page: ${bad.join('\n')}`)
  } finally {
    contribution.channels = savedChannels
    if (app) await killElectron(app, root).catch(() => {})
    own.dispose()
    host.dispose?.()
    await door.delivery.flush().catch(() => {})
    door.delivery.dispose()
    await daemon.close()
    await door.mcp.close()
    await removeHome(home)
  }
})
