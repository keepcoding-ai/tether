// E2E of the issue's desk in the REAL app: a tetherd in this process on a private home and pipe with the real for-agents, channels and
// issues daemon sides, a fake `claude` agent (test/fixtures/channels/agent.cjs, no LLM), the real app on the same pipe, hidden window.
// Nothing touches the person's tether. What is proven here is what only the app shows:
//   1. an issue the agent opens takes the desk of its pane (once); one the person opens has none (no desk row in Propriedades);
//   2. the bar shows the desk's name and follows a rename; "Levar para uma mesa…" (a picker of the desks) moves the issue,
//      "Tirar da mesa" (only while it is in one) takes it out; the daemon's record says so each time;
//   3. the verb `desk` as the agent does the same and the bar follows; an unknown id is refused naming the id;
//   4. a desk that was closed leaves the issue with "mesa removida" on the bar.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-desk.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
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

type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  renameDesk(id: string, name: string): void
  closeDesk(id: string): void
  switchDesk(id: string): void
  activatePanel(id: string): void
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any> } }
declare const document: any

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

test('issue desk: the agent\'s default, the bar, the ⋯ rows, the verb, a renamed and a removed desk', { timeout: 600_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  // The stand-in writes who it is (its slot's id and key) to a private file of the home, then runs the fake agent: the test calls the
  // verbs as that agent through the CLI. Nothing prints the key.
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
    await waitUntil(() => api.slots.get(dona)?.desk?.id === 'desk-1', 20_000, 'the desk map to say where dona is')

    const req = async <T = any>(name: string, args: unknown): Promise<T> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined) throw new Error(`request issues.${name} ${JSON.stringify(args)} answered no result: ${JSON.stringify(r).slice(0, 400)}`)
      return r.result as T
    }
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
    }
    /** `tether issues <verb>` as dona's pane runs it; a refusal rejects with the answer (never the key). */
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
    const deskOfIssue = async (n: number): Promise<string | undefined> => (await req('read', { issue: n })).summary.desk
    const bar = (title: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const menuTexts = async (): Promise<string[]> => (await page.locator('#ctx-menu li[role^=menuitem]:not([data-row-id="menu.quick-actions"])').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
    // The ⋯ menu gathers rows in submenus (Canal ›, Mesa ›, Dormir ›): the rows are read by hovering each, and pressed where they are.
    const deepTexts = async (): Promise<string[]> => {
      // Rows are read by id (a word like "canal" also names the "Discutir" rows), the submenus hovered one by one.
      const all = new Map<string, string>()
      const read = async (): Promise<void> => { for (const r of await page.locator('#ctx-menu li[data-row-id]').evaluateAll(es => es.map(e => [(e as HTMLElement).dataset.rowId ?? '', (e.textContent ?? '').replace(/\s+/g, ' ').trim()] as const))) all.set(r[0], r[1]) }
      await read()
      const subs = page.locator('#ctx-menu li.sub')
      for (let k = 0; k < await subs.count(); k++) { await subs.nth(k).hover(); await read() }
      return [...all].filter(([id]) => /^issues\.desk-/.test(id)).map(([, t]) => t)
    }
    const pressText = async (text: string): Promise<void> => {
      const row = page.locator('#ctx-menu li[data-row-id^="issues."]:not([data-row-id^="issues.discuss"]):not(.sub)', { hasText: text }).first()
      if (!(await row.isVisible())) { const subs = page.locator('#ctx-menu li.sub'); for (let k = 0; k < await subs.count(); k++) { await subs.nth(k).hover(); if (await row.isVisible()) break } }
      await row.click()
    }
    const deskMenu = async (pane: ReturnType<typeof bar>): Promise<string[]> => {
      await pane.locator('.ab-more').first().click()
      await page.waitForSelector('#ctx-menu li')
      return await deepTexts()
    }
    const word = (pane: ReturnType<typeof bar>) => pane.locator('.is-pr.is-desk')
    const nameOfDesk = (id: string): string => api.desks.map()!.desks.find(d => d.id === id)!.name

    // ---- 1. the default at creation ----------------------------------------------------------------------------------------------
    const desk1 = await page.evaluate(() => window.__tether.activeDesk())
    assert.equal(desk1, 'desk-1')
    const agentMade = await asDona('create', { title: 'Da mesa da dona' })
    assert.equal(await deskOfIssue(agentMade.number), 'desk-1', 'the agent\'s issue takes the desk of its pane')
    const personMade = await req<{ summary: { id: string; number: number; desk?: string } }>('create', { title: 'Da pessoa' })
    assert.equal(personMade.summary.desk, undefined, 'the person\'s issue has no desk')

    const desk2 = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(([id, n]) => window.__tether.renameDesk(id!, n!), [desk2, 'Obra nova'] as const)
    await waitUntil(() => api.desks.map()?.desks.some(d => d.id === desk2 && d.name === 'Obra nova') === true, 20_000, 'the desk map to know the second desk')

    // The issue's tab opens in the desk in view: it stays in desk 1, so the second desk is empty and closes with no question.
    await page.evaluate(id => window.__tether.switchDesk(id), desk1)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk1)

    // ---- 2. the bar and the ⋯ rows -----------------------------------------------------------------------------------------------
    await follow(`tether://issue/${personMade.summary.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), personMade.summary.id)
    const pane = bar('Da pessoa')
    // The desk is a row of the open table; an issue in no desk has no such row.
    await pane.locator('.is-pb-x').click()
    await pane.locator('.is-prr').first().waitFor()
    assert.equal(await word(pane).count(), 0, 'no desk, no row')
    assert.deepEqual(await deskMenu(pane), ['Levar para uma mesa…'], 'no desk: only the way in')
    await pressText('Levar para uma mesa…')
    await page.locator('dialog.picker[open]').waitFor()
    await page.locator('dialog.picker[open] li.pk-item', { has: page.locator('.pk-label', { hasText: /^Obra nova$/ }) }).click()
    await page.waitForFunction(() => document.querySelector('.is-pane .is-pr.is-desk')?.textContent === 'Obra nova')
    assert.equal(await deskOfIssue(personMade.summary.number), desk2, 'the record says the desk')
    assert.deepEqual(await deskMenu(pane), ['Levar para uma mesa…', 'Tirar da mesa'], 'in a desk: Levar and Tirar')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))

    // A rename shows on the bar with nobody asking.
    await page.evaluate(([id, n]) => window.__tether.renameDesk(id!, n!), [desk2, 'Obra velha'] as const)
    await until(async () => (await word(pane).innerText()) === 'Obra velha', 10_000, 'the bar to follow the rename')

    // Tirar da mesa.
    await pane.locator('.ab-more').first().click()
    await pressText('Tirar da mesa')
    await page.waitForFunction(() => document.querySelector('.is-pane .is-prr') !== null && document.querySelector('.is-pane .is-pr.is-desk') === null)
    assert.equal(await deskOfIssue(personMade.summary.number), undefined)
    assert.deepEqual(await deskMenu(pane), ['Levar para uma mesa…'])
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))

    // ---- 3. the verb -------------------------------------------------------------------------------------------------------------
    const moved = await asDona('desk', { issue: personMade.summary.number, desk: desk2 })
    assert.equal(moved.desk, desk2)
    await until(async () => (await word(pane).innerText()) === 'Obra velha', 10_000, 'the bar to show the desk the verb gave')
    await assert.rejects(asDona('desk', { issue: personMade.summary.number, desk: 'd_zumbi' }), /no-desk/)
    assert.equal(await deskOfIssue(personMade.summary.number), desk2, 'a refused desk changes nothing')
    const out = await asDona('desk', { issue: personMade.summary.number, desk: '' })
    assert.equal(out.desk, '')
    await until(async () => (await word(pane).count()) === 0, 10_000, 'the bar to follow the verb taking it out')
    await asDona('desk', { issue: personMade.summary.number, desk: desk2 })
    await until(async () => (await word(pane).innerText()) === 'Obra velha', 10_000, 'the desk again')
    assert.equal(nameOfDesk(desk2), 'Obra velha')

    // ---- 4. a desk that is gone --------------------------------------------------------------------------------------------------
    await page.evaluate(id => window.__tether.closeDesk(id), desk2)
    await until(async () => (await word(pane).innerText()) === 'mesa removida', 15_000, 'the bar to say the desk is gone')
    assert.equal(await deskOfIssue(personMade.summary.number), desk2, 'the issue keeps the id it had')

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
