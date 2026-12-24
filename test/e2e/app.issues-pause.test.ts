// E2E of the issue's pauses on the screen, in the REAL app: a tetherd in this process on a private home and pipe with the real for-agents,
// channels and issues daemon sides, a fake `claude` agent (no LLM), the real app on the same pipe, hidden window. Nothing touches the
// person's tether. Proven here (what only the app shows):
//   1. the person suspends by the ⋯ menu with a reason: the bar says "suspended" and the strip under the header the reason and the day; the menu then offers Hibernar… and
//      Retomar (never Suspender…); Retomar takes the word off;
//   2. hibernating by the ⋯ menu: the issue leaves the default list (counted in `hibernated`) and is in the list of the hibernated;
//   3. a pause by a filter over 3 issues, by request, then the resume of the batch brings back the 3;
//   4. an agent suspends an issue whose tab is not open: it waits for the person (withYou 1, seal on the agent's tab, in the with_you list);
//      opening the issue marks it seen and the seal goes; her own pause never waits;
//   5. "pode voltar" is on the bar once the issue the pause waits for closes.
// Captures of the tab with a suspended issue (light, wide and narrow) in ISSUE_PAUSE_SHOTS_DIR (default C:/atrium/.tmp/issue-real-shots).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-pause.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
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
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(scheme: string): Promise<unknown> } }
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

test('issue pauses: the bar, the ⋯ rows and form, hibernating, a batch, an agent\'s pause that waits for the person, "pode voltar"', { timeout: 600_000 }, async () => {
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
    const summaryOf = async (n: number): Promise<any> => (await req('read', { issue: n })).summary
    const bar = (title: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const menuTexts = async (): Promise<string[]> => (await page.locator('#ctx-menu li[role^=menuitem]:not([data-row-id="menu.quick-actions"])').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
    // The ⋯ menu gathers rows in submenus (Canal ›, Mesa ›, Dormir ›). The menu draws every submenu's rows with it, hidden until
    // their submenu opens (app/renderer/main.ts), so they are all read from the DOM without opening any.
    const deepTexts = async (): Promise<string[]> => {
      // Rows are read by id (a word like "canal" also names the "Discutir" rows). A row's text also holds its hint; its
      // accessible name (`aria-label`) is the label alone (app/renderer/menu-row-name.ts).
      const rows = await page.locator('#ctx-menu li[data-row-id]').evaluateAll(es => es.map(e => [(e as HTMLElement).dataset.rowId ?? '', e.getAttribute('aria-label') ?? ''] as const))
      return [...new Map(rows)].filter(([id]) => /^issues\.(suspend|hibernate|resume)/.test(id)).map(([, t]) => t)
    }
    const pressText = async (text: string): Promise<void> => {
      const sel = 'li[data-row-id^="issues."]:not([data-row-id^="issues.discuss"]):not(.sub)'
      const row = page.locator(`#ctx-menu ${sel}`, { hasText: text }).first()
      await row.waitFor({ state: 'attached', timeout: 15_000 })
      // The submenus that hold the row, outermost first (DOM order). A click opens one at once; hover opens it only after a delay
      // that a redraw of the menu cancels (app/renderer/menu-submenus.ts).
      const holders = page.locator('#ctx-menu li.sub').filter({ has: page.locator(sel, { hasText: text }) })
      for (let k = 0; k < await holders.count(); k++) await holders.nth(k).click()
      await row.waitFor({ state: 'visible', timeout: 15_000 }).catch((e: Error) => { throw new Error(`the menu row "${text}" did not become visible: ${e.message}`) })
      await row.click()
    }
    // A pane's button is clicked only once it is the element at its own centre: while the layout is being placed, another pane (a
    // terminal's textarea) can lie over it.
    const clickOnTop = async (target: ReturnType<Page['locator']>, what: string): Promise<void> => {
      await target.waitFor({ timeout: 30_000 }).catch((e: Error) => { throw new Error(`${what} did not become visible: ${e.message}`) })
      let over = ''
      await until(async () => {
        await target.scrollIntoViewIfNeeded()
        over = await target.evaluate((el: any) => {
          const r = el.getBoundingClientRect()
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          if (el.contains(hit)) return ''
          const name = (e: any): string => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}`
          const owner = hit?.closest('.panel, .is-pane')
          return `${hit ? name(hit) : 'nothing'}${owner ? ` in ${name(owner)} ${owner.getAttribute('data-slot-id') ?? ''}` : ''}, at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`
        })
        return over === ''
      }, 30_000, `${what} to be on top`).catch((e: Error) => { throw new Error(`${e.message}; on top of it: ${over}`) })
      await target.click()
    }
    const openDots = (pane: ReturnType<typeof bar>): Promise<void> => clickOnTop(pane.locator('.ab-more').first(), 'the ⋯ of the issue pane')
    const openMenu = async (pane: ReturnType<typeof bar>): Promise<string[]> => {
      await openDots(pane)
      await page.waitForSelector('#ctx-menu li')
      return await deepTexts()
    }
    const pick = async (label: RegExp | string): Promise<void> => {
      await page.locator('dialog.picker[open] li.pk-item', { has: page.locator('.pk-label', { hasText: label }) }).click()
    }
    const word = (pane: ReturnType<typeof bar>) => pane.locator('.is-pr.is-pause')
    const strip = (pane: ReturnType<typeof bar>) => pane.locator('.is-strip .is-strip-m')
    const sealsOn = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('.tether-tab')].filter(t => { const a = t.querySelector('.attn'); return a !== null && a.className !== 'attn' }).map(t => (t as HTMLElement).dataset.slot ?? '?'))
    const SHOTS = process.env.ISSUE_PAUSE_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
    const lines: string[] = []

    // ---- 1. the person suspends by the ⋯ menu ------------------------------------------------------------------------------------
    const mine = await req<{ summary: { id: string; number: number } }>('create', { title: 'Pausar pela barra' })
    await follow(`tether://issue/${mine.summary.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), mine.summary.id)
    const pane = bar('Pausar pela barra')
    await pane.locator('.is-t').waitFor()
    assert.deepEqual(await openMenu(pane), ['Suspender…', 'Hibernar…'], 'not paused: both ways in, no Retomar (no dead button)')
    await pressText('Suspender…')
    await page.locator('dialog.picker[open]').waitFor()
    await page.keyboard.type('espera o contrato')
    await page.keyboard.press('Enter')
    await page.locator('dialog.picker[open] li.pk-item').first().waitFor()
    await pick(/^Pronto/)
    await word(pane).waitFor()
    assert.equal(await word(pane).innerText(), 'suspensa')
    assert.equal(await strip(pane).innerText(), 'espera o contrato · hoje')
    const rec = await summaryOf(mine.summary.number)
    assert.deepEqual([rec.pause.kind, rec.pause.reason, rec.pause.by], ['suspended', 'espera o contrato', 'user'])
    assert.deepEqual(await openMenu(pane), ['Hibernar…', 'Retomar'], 'suspended: Hibernar… and Retomar, never Suspender…')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))
    // Captures of the tab with the suspended issue: light, wide then narrow.
    await page.evaluate(() => window.tether.setTheme('light'))
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
    for (const [name, w] of [['wide', 1700], ['narrow', 900]] as const) {
      await app!.evaluate(({ BrowserWindow }, ww) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww, 900) }, w)
      await sleep(700)
      await page.screenshot({ path: join(SHOTS, `pause-${name}.png`) })
    }
    await page.evaluate(() => window.tether.setTheme('dark'))
    // The strip's own button brings it back (the same act as the ⋯'s Retomar).
    await clickOnTop(pane.locator('.is-strip [data-resume]'), 'the strip\'s resume button')
    await word(pane).waitFor({ state: 'detached' })
    assert.equal((await summaryOf(mine.summary.number)).pause, undefined, 'resumed: the record has no pause')
    assert.deepEqual(await openMenu(pane), ['Suspender…', 'Hibernar…'])
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.getElementById('ctx-menu'))

    // ---- 2. hibernating: out of the default list, in the list of the hibernated ---------------------------------------------------
    const idsOf = async (args: unknown): Promise<{ numbers: number[]; hibernated: number }> => {
      const p = await req<{ issues: { number: number }[]; hibernated?: number }>('list', args)
      return { numbers: p.issues.map(i => i.number), hibernated: p.hibernated ?? 0 }
    }
    await openDots(pane)
    await pressText('Hibernar…')
    await page.locator('dialog.picker[open]').waitFor()
    await page.keyboard.press('Enter')
    await page.locator('dialog.picker[open] li.pk-item').first().waitFor()
    await pick(/^Pronto/)
    await until(async () => (await word(pane).innerText().catch(() => '')) === 'hibernada' && (await strip(pane).innerText()) === 'hoje', 10_000, 'the bar to say hibernada with no reason')
    const def = await idsOf({})
    assert.ok(!def.numbers.includes(mine.summary.number), 'hibernated: out of the default list')
    assert.ok(def.hibernated >= 1, `the list says how many it left out (${def.hibernated})`)
    assert.ok((await idsOf({ pause: 'hibernated' })).numbers.includes(mine.summary.number), 'and it is in the hibernated ones')
    await req('resume', { issue: mine.summary.number })
    await word(pane).waitFor({ state: 'detached' })

    // ---- 3. a pause by a filter, then the batch ----------------------------------------------------------------------------------
    const three: number[] = []
    for (const n of [1, 2, 3]) three.push((await req<{ summary: { number: number } }>('create', { title: `Lote ${n}`, tags: ['lote-pausa'] })).summary.number)
    const lot = await req<{ took: number; batch: string }>('suspend', { filter: { tag: 'lote-pausa' }, reason: 'semana parada' })
    assert.equal(lot.took, 3)
    assert.ok(lot.batch)
    assert.deepEqual((await idsOf({ batch: lot.batch })).numbers.sort(), [...three].sort())
    const back = await req<{ took: number }>('resume', { batch: lot.batch })
    assert.equal(back.took, 3)
    assert.deepEqual((await idsOf({ pause: 'any' })).numbers.filter(n => three.includes(n)), [], 'the batch is back')

    // ---- 4. an agent suspends: it waits for the person, in no tab -----------------------------------------------------------------
    const theirs = await asDona('create', { title: 'Da dona' })
    assert.deepEqual(await sealsOn(), [], 'nothing calls the person yet')
    await asDona('suspend', { issue: theirs.number, reason: 'esperando o contrato' })
    const told = await summaryOf(theirs.number)
    assert.equal(told.withYou, 1, 'the unseen pause waits for her')
    assert.ok((await idsOf({ with_you: true })).numbers.includes(theirs.number), 'and it is in her list of what waits')
    await until(async () => (await sealsOn()).includes(dona), 15_000, 'the seal on dona\'s tab')
    await follow(`tether://issue/${theirs.issue}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), theirs.issue)
    await until(async () => (await summaryOf(theirs.number)).pause?.seen === true, 15_000, 'the daemon to know she opened it')
    assert.equal((await summaryOf(theirs.number)).withYou, 0, 'seen: it no longer waits')
    await until(async () => !(await sealsOn()).includes(dona), 15_000, 'the seal to go once the issue is open')
    assert.equal(await word(bar('Da dona')).innerText(), 'suspensa')
    assert.equal(await strip(bar('Da dona')).innerText(), 'esperando o contrato · hoje')
    const hers = await req<{ summary: { number: number } }>('create', { title: 'Pausa dela' })
    await req('suspend', { issue: hers.summary.number, reason: 'minha' })
    assert.equal((await summaryOf(hers.summary.number)).withYou, 0, 'her own pause never waits for her')

    // ---- 5. "pode voltar" once the issue it waited for closes --------------------------------------------------------------------
    const needed = await req<{ summary: { number: number } }>('create', { title: 'Contrato assinado' })
    const waits = await req<{ summary: { id: string; number: number } }>('create', { title: 'Espera o contrato' })
    await req('suspend', { issue: waits.summary.number, back: { issue: needed.summary.number, phrase: 'e o aval do cliente' } })
    await follow(`tether://issue/${waits.summary.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), waits.summary.id)
    const wp = bar('Espera o contrato')
    await word(wp).waitFor()
    assert.equal(await wp.locator('.is-pr.is-back').count(), 0, 'not yet')
    assert.deepEqual((await idsOf({ canReturn: true })).numbers.filter(n => n === waits.summary.number), [])
    await req('close', { issue: needed.summary.number })
    assert.equal((await summaryOf(waits.summary.number)).pause.canReturn, true)
    await wp.locator('.is-pr.is-back').waitFor()
    assert.match(await wp.locator('.is-pnote').innerText(), /^volta quando .+ fechar; e o aval do cliente$/)
    lines.push('ok')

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
