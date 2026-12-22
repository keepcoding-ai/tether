// E2E of the issue in the channel's slice (M5), in the REAL app: a tetherd in this process on a private home and pipe with the real
// for-agents, channels and issues daemon sides on one extension host, fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM),
// the real app on the same pipe, hidden window. Nothing touches the person's tether. Issues are made through the screen's own requests.
//   1. strip: an issue tied to a COMMON channel and another to a DESK channel show the strip (flag, title, the "now" line) in the
//      channel's header; with two open issues on one channel the "+N" switches the current one; the issue's bar says the channel and its
//      ⋯ menu offers Ligar/Trocar/Desligar (Criar canal only while unlinked); link, switch, create and unlink are done by screen and the
//      strip comes and goes with them;
//   4. through all of that the owner of every channel stays the one it had;
//   3. a speech with `issue#N` and the link of an item that sits in a FOLDED milestone draws live quotes (with the state); a click on one
//      opens the issue at the item with the milestone unfolded;
//   6. captures of the issue beside the channel on a desk of their own (strip, live quote and the box with its citation in view), wide
//      and narrow, light and dark;
//   2. "Discutir esse assunto" (the title and an item) with the channel hidden behind another tab of the desk (it comes forward), open
//      nowhere and open on another desk (the issue's own tab turns to it): each time the box has the citation and the speech sent
//      carries the link at the start of its body;
//   5. an issue tab out of sight does not paint when the issue changes; it paints once when it comes back.
// Captures (never in the repo): ISSUE_CHANNEL_SHOTS_DIR, default C:/atrium/.tmp/issue-real-shots.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-channel.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as forAgents, EXT_ID as FOR_AGENTS_ID } from '../../extensions/for-agents/manifest.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import * as channels from '../../extensions/channels/daemon.ts'
import * as issuesDaemon from '../../extensions/issues/daemon.ts'
import { USER } from '../../extensions/channels/rules.ts'
import { issueUrl } from '../../extensions/issues/rules.ts'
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

type Snap = { loaded: boolean; closed: boolean; title: string; members: { name: string; role: string }[]; hasComposerSlot: boolean; composer?: unknown }
type IssueSnap = { issueId: string; title: string; visible: boolean; stale: boolean; paints: number; rows: string[] }
type Hooks = {
  panelIds(): string[]
  activeDesk(): string
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  switchDesk(id: string): void
  deskOf(id: string): string | undefined
  closePanel(id: string): void
  activatePanel(id: string): void
  peekState(): unknown
  openNote(path: string): Promise<void>
  ext: { channels: { run(id: string, arg?: unknown): void; view(channelId: string): Snap | undefined }; issues: { issue(id: string): IssueSnap | undefined } }
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.ISSUE_CHANNEL_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-real-shots'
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
  // An app that did not come up is nobody's: killed here, or it holds this process open and starts a tetherd of its own.
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 90_000 }) // a busy machine is slow here; nothing of this test is measured by it
    return { app, page, errors }
  } catch (e) {
    await killElectron(app, root).catch(() => {})
    throw e
  }
}

test('issue in the channel: strip, bar and menu, Discutir by the three doors, live quotes, hidden tab', { timeout: 900_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(SHOTS, { recursive: true })
  const home = tempHome()
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['issues'] } }))
  const pipe = uniquePipe(home)
  const logs: string[] = []
  const door = new DoorHost({ log: m => logs.push(m) })
  const own = new DisposableStore()

  // Each stand-in writes who it is (its slot's id and key) to a private file of the home, then runs the fake agent: the test calls the
  // issues verbs as that agent through the CLI (the plan is the agent's, a person's request cannot make it). Nothing prints the key.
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
    const agent = async (name: string): Promise<string> => {
      const id = (await api.slots.create({ kind: 'claude', cwd: home, name, desk: 'desk-1' })).slotId
      await waitUntil(() => api.slots.get(id)?.status === 'running' && api.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      return id
    }
    const dona = await agent('dona')
    const conferente = await agent('conferente')
    const bancada = await agent('bancada')
    const ch = await channels.channelsReady()!
    assert.ok(ch, 'the channels of this process are open')

    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function')
    for (const id of [dona, conferente, bancada]) await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
    await waitUntil(() => (api.desks.map()?.desks.length ?? 0) >= 1, 20_000, 'desk map')

    // ---- helpers -------------------------------------------------------------------------------------------------------------------
    const req = async <T = any>(ext: string, name: string, args: unknown): Promise<T> => {
      const r = await page.evaluate(([e, n, a]) => window.tether.request({ t: 'ext-request', ext: e, name: n, args: a }), [ext, name, args] as const)
      if (r?.result === undefined) throw new Error(`request ${ext}.${name} ${JSON.stringify(args)} answered no result: ${JSON.stringify(r).slice(0, 400)}`)
      return r.result as T
    }
    /** `tether issues <verb>` as the pane of agent `who` (a slot id) runs it; a failure says the verb, who and the answer (never the key). */
    const verbAs = async (who: string, name: string, args: Record<string, unknown>): Promise<any> => {
      const file = join(home, `who-${who}.json`)
      await until(() => existsSync(file), 20_000, `the stand-in ${who} to write who it is`)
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
          try { data = JSON.parse(text) } catch { rej(new Error(`issues ${name} as ${who}: exit ${code}, not JSON: ${text.slice(0, 400)}`)); return }
          if (code !== 0 || data.error !== undefined) rej(new Error(`issues ${name} as ${who} should work; exit ${code}, answer ${JSON.stringify(data).slice(0, 400)}`))
          else res(data)
        })
      })
    }
    const names: Record<string, string> = { conferente, bancada }
    const verb = (who: string, name: string, args: Record<string, unknown>): Promise<any> => verbAs(names[who]!, name, args)
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
    }
    const run = (id: string, arg?: unknown): Promise<void> => page.evaluate(([i, x]) => window.__tether.ext.channels.run(i as string, x), [id, arg] as const)
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const size = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(ww!, hh!) }, [w, h])
      await page.waitForFunction(ww => Math.abs(document.documentElement.clientWidth - ww) < 24, w)
      await sleep(400)
    }
    const setTheme = async (scheme: 'light' | 'dark'): Promise<void> => {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) === scheme) return
      await page.evaluate(sc => window.tether.setTheme(sc), scheme)
      await page.waitForFunction(s => document.documentElement.dataset.theme === s, scheme)
      await page.mouse.move(5, 5)
      await sleep(350)
    }
    const tab = (paneId: string) => page.locator(`.dv-tab[data-tab-panel-id="${paneId}"]`)
    /** The tab to the front (a strip of many tabs hides the ones that overflow: no click can reach them). */
    const activate = (paneId: string): Promise<void> => page.evaluate(id => window.__tether.activatePanel(id), paneId)
    const tabActive = (paneId: string): Promise<boolean> => page.evaluate(id => document.querySelector(`.dv-tab[data-tab-panel-id="${id}"]`)?.classList.contains('dv-active-tab') === true, paneId)
    const chPane = (id: string) => page.locator(`.ch-pane[data-channel="${id}"]`)
    const shown = (id: string): Promise<boolean> => page.evaluate(i => ((document.querySelector(`.ch-pane[data-channel="${i}"]`) as { clientWidth: number } | null)?.clientWidth ?? 0) > 0, id)
    const issuePane = (title: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const menuTexts = async (): Promise<string[]> => (await page.locator('#ctx-menu li[role^=menuitem]:not([data-row-id="menu.quick-actions"])').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
    // The ⋯ menu gathers rows in submenus (Canal ›, Mesa ›, Dormir ›): the rows are read by hovering each, and pressed where they are.
    const deepTexts = async (): Promise<string[]> => {
      // Rows are read by id (a word like "canal" also names the "Discutir" rows), the submenus hovered one by one.
      const all = new Map<string, string>()
      const read = async (): Promise<void> => { for (const r of await page.locator('#ctx-menu li[data-row-id]').evaluateAll(es => es.map(e => [(e as HTMLElement).dataset.rowId ?? '', (e.textContent ?? '').replace(/\s+/g, ' ').trim()] as const))) all.set(r[0], r[1]) }
      await read()
      const subs = page.locator('#ctx-menu li.sub')
      for (let k = 0; k < await subs.count(); k++) { await subs.nth(k).hover(); await read() }
      return [...all].filter(([id]) => /^issues\.channel-/.test(id)).map(([, t]) => t)
    }
    const pressText = async (text: string): Promise<void> => {
      const row = page.locator('#ctx-menu li[data-row-id^="issues."]:not([data-row-id^="issues.discuss"]):not(.sub)', { hasText: text }).first()
      if (!(await row.isVisible())) { const subs = page.locator('#ctx-menu li.sub'); for (let k = 0; k < await subs.count(); k++) { await subs.nth(k).hover(); if (await row.isVisible()) break } }
      await row.click()
    }
    const closeMenu = async (): Promise<void> => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('ctx-menu')) }
    const history = async (id: string): Promise<{ seq: number; body: string }[]> => await ch.store.history(id, undefined, 50)
    const ownerOf = (id: string): string => JSON.stringify(ch.store.get(id)!.owner)
    const MEET = 'horizontes'

    // ---- the home: two channels (a common one and the desk's), four issues ------------------------------------------------------------
    const made = await ch.create(USER, { name: MEET })
    assert.ok(made.ok)
    const hz = made.channel.id
    assert.ok((await ch.join(USER, hz, conferente)).ok)
    // The desk's channel, given by the real gesture of the pill menu.
    await page.click('#desk-switch .seg[data-desk="desk-1"]', { button: 'right' })
    await page.waitForSelector('#ctx-menu li')
    await page.locator('#ctx-menu > li', { hasText: /^\s*Dar a mesa a um agente…\s*$/ }).click()
    await page.locator('dialog.picker input').waitFor({ state: 'visible' })
    await page.locator('dialog.picker li.pk-item').filter({ has: page.locator('.pk-label', { hasText: /^dona$/ }) }).click()
    await page.locator('dialog.ask[data-dialog="for-agents.give-desk"] button.choice[data-choice="give"]').click()
    const DESK = 'desk_desk-1'
    await until(() => ch.store.get(DESK) !== undefined, 20_000, 'the desk channel')
    const deskName = ch.store.get(DESK)!.name

    const PLAN = 'Marco um\n  Tarefa a\n  Tarefa b\nMarco dois\n  Tarefa c'
    const mk = async (title: string, owner: string, channel?: string, plan?: string): Promise<{ id: string; number: number }> => {
      const r = await verb(owner, 'create', { title, ...(channel ? { channel } : {}), ...(plan ? { plan } : {}) })
      return { id: r.issue as string, number: r.number as number }
    }
    const planId = async (n: number, text: string): Promise<string> => {
      const d = await req('issues', 'read', { issue: n })
      const it = (d.plan as { id: string; text: string }[]).find(p => p.text === text)
      assert.ok(it, `plan item "${text}" in issue ${n}; the plan has ${JSON.stringify((d.plan as { text: string }[]).map(p => p.text))}`)
      return it.id
    }
    const I1 = await mk('Levantar a planta', 'conferente', hz, PLAN)
    const I2 = await mk('Medir a sala', 'conferente', hz)
    const I3 = await mk('Pintar a parede', 'bancada', DESK)
    const I4 = await mk('Trocar a fiação', 'conferente')
    const taskA = await planId(I1.number, 'Tarefa a')
    const taskC = await planId(I1.number, 'Tarefa c')
    // The doing line of the strip: I1 is the newest of the channel's two and has something being done.
    await verb('conferente', 'item', { issue: I1.number, ids: [taskA], state: 'doing' })

    const owners0 = { [hz]: ownerOf(hz), [DESK]: ownerOf(DESK) }
    const sameOwners = (extra: Record<string, string> = {}): void => {
      for (const [id, o] of Object.entries({ ...owners0, ...extra })) assert.equal(ownerOf(id), o, `the owner of channel ${id} does not change by the issue's link, switch or unlink`)
    }

    // ================= 1. the strip, the bar and the ⋯ menu ====================================================================
    console.log('step 1')
    await size(1700, 900)
    await run('channels.open', { channel: hz })
    await chPane(hz).waitFor()
    const strip = (id: string) => chPane(id).locator('.ch-strip')
    await strip(hz).waitFor()
    assert.equal(await strip(hz).locator('.ch-strip-flag-t').innerText(), 'andando', 'the flag is the issue\'s stage')
    assert.equal(await strip(hz).locator('.ch-strip-t').innerText(), `#${I1.number} Levantar a planta`, 'the current issue is the newest changed one')
    assert.match(await strip(hz).locator('.ch-strip-now-t').innerText(), /conferente faz: Tarefa a/, 'the "now" line')
    assert.equal(await strip(hz).locator('.ch-strip-more').innerText(), '+1', 'the other issue of the channel is behind +1')
    await strip(hz).locator('.ch-strip-more').click()
    await page.waitForSelector('#ctx-menu li')
    assert.deepEqual(await menuTexts(), [`#${I2.number} Medir a sala`])
    await page.locator('#ctx-menu li', { hasText: 'Medir a sala' }).click()
    await page.waitForFunction(([id, t]) => document.querySelector(`.ch-pane[data-channel="${id}"] .ch-strip-t`)?.textContent === t, [hz, `#${I2.number} Medir a sala`])
    assert.equal(await strip(hz).locator('.ch-strip-more').innerText(), '+1')
    await strip(hz).locator('.ch-strip-more').click()
    await page.locator('#ctx-menu li', { hasText: 'Levantar a planta' }).click()
    await page.waitForFunction(([id, t]) => document.querySelector(`.ch-pane[data-channel="${id}"] .ch-strip-t`)?.textContent === t, [hz, `#${I1.number} Levantar a planta`])
    sameOwners()

    await run('channels.open', { channel: DESK })
    await chPane(DESK).waitFor()
    await strip(DESK).waitFor()
    assert.equal(await strip(DESK).locator('.ch-strip-t').innerText(), `#${I3.number} Pintar a parede`, 'the desk channel has its own strip')
    assert.equal(await strip(DESK).locator('.ch-strip-more').count(), 0, 'one issue: no +N')
    assert.equal(await strip(DESK).locator('.ch-strip-flag-t').innerText(), 'planejando')

    // The issue's bar and its ⋯ menu, by screen: link, switch, unlink, create.
    await follow(`tether://issue/${I4.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), I4.id)
    const i4 = issuePane('Trocar a fiação')
    // Tabs share one group: what is not in front only marks its strip old, so each check brings the channel forward and back.
    const peekAt = async (id: string, cond: (id: string) => Promise<unknown>): Promise<void> => {
      await activate(`channel:${id}`)
      await page.waitForFunction(i => ((document.querySelector(`.ch-pane[data-channel="${i}"]`) as { clientWidth: number } | null)?.clientWidth ?? 0) > 0, id)
      await cond(id)
      await activate(`issue:${I4.id}`)
      await i4.locator('.is-t').waitFor({ state: 'visible' })
    }
    const moreIs = (id: string, want: string | null) => peekAt(id, i => page.waitForFunction(([c, w]) => (document.querySelector(`.ch-pane[data-channel="${c}"] .ch-strip-more`)?.textContent ?? null) === w, [i, want] as const))
    await i4.locator('.is-t').waitFor()
    const openMenu = async (): Promise<string[]> => {
      await i4.locator('.ab-more').first().click()
      await page.waitForSelector('#ctx-menu li')
      return await deepTexts()
    }
    // The tie shows by the daemon's event, which may come before the answer of the act that made it; until that answer the menu opens with
    // the rows of the tie off, and it is opened again. The row sits in the "Canal ›" submenu: it is reached by hovering, and picked by id.
    const unlink = async (): Promise<void> => {
      const row = page.locator('#ctx-menu li[data-row-id="issues.channel-unlink"]')
      const reach = async (): Promise<void> => { if (await row.isVisible()) return; const subs = page.locator('#ctx-menu li.sub'); for (let k = 0; k < await subs.count(); k++) { await subs.nth(k).hover(); if (await row.isVisible()) return } }
      await until(async () => { await i4.locator('.ab-more').first().click(); await row.first().waitFor({ state: 'attached' }); await reach(); if ((await row.getAttribute('aria-disabled')) !== 'true') return true; await closeMenu(); return false }, 20_000, '"Desligar do canal" to be on again after the last act')
      await row.click()
    }
    const pickChannel = async (label: string): Promise<void> => {
      await page.locator('dialog.picker[open] li.pk-item', { has: page.locator('.pk-label', { hasText: new RegExp(`^#${label}$`) }) }).click()
    }
    const barWord = (): Promise<string | undefined> => i4.locator('.is-pr.is-chan').count().then(n => (n === 0 ? undefined : i4.locator('.is-pr.is-chan').innerText()))
    assert.equal(await barWord(), undefined, 'unlinked: no channel in the bar')
    assert.deepEqual(await openMenu(), ['Ligar a um canal…', 'Criar canal'], 'unlinked: Ligar and Criar canal, no Trocar/Desligar')
    await pressText('Ligar a um canal…')
    await page.locator('dialog.picker[open]').waitFor()
    await pickChannel(MEET)
    await page.waitForFunction(() => document.querySelector('.is-pane .is-pr.is-chan') !== null)
    assert.equal(await barWord(), `#${MEET}`)
    assert.equal(await i4.locator('.is-pr.is-chan').getAttribute('title'), `Ir para #${MEET}. Botão direito: trocar de canal ou desligar dele`)
    assert.deepEqual(await openMenu(), ['Trocar de canal…', 'Desligar do canal'], 'linked: Trocar and Desligar, no Criar canal')
    await closeMenu()
    await moreIs(hz, '+2')
    sameOwners()
    // switch to the desk's channel
    await i4.locator('.ab-more').first().click()
    await pressText('Trocar de canal…')
    await page.locator('dialog.picker[open]').waitFor()
    await pickChannel(deskName)
    await page.waitForFunction(w => document.querySelector('.is-pane .is-pr.is-chan')?.textContent === `#${w}`, deskName)
    await moreIs(hz, '+1')
    await moreIs(DESK, '+1')
    sameOwners()
    // unlink
    await unlink()
    await page.waitForFunction(() => document.querySelector('.is-pane .is-pr.is-chan') === null)
    await moreIs(DESK, null)
    sameOwners()
    // create: a channel named after the issue; its strip comes with the channel's tab and goes with the unlink
    assert.deepEqual(await openMenu(), ['Ligar a um canal…', 'Criar canal'])
    await pressText('Criar canal')
    await page.waitForFunction(() => /^#issue-\d+/.test(document.querySelector('.is-pane .is-pr.is-chan')?.textContent ?? ''))
    const newName = (await barWord())!.slice(1)
    const fresh = ch.store.findOpen(newName)
    assert.ok(fresh, `the channel ${newName} was created`)
    const newId = fresh.id
    const newOwner = ownerOf(newId)
    await run('channels.open', { channel: newId })
    await chPane(newId).waitFor()
    await strip(newId).waitFor()
    assert.equal(await strip(newId).locator('.ch-strip-t').innerText(), `#${I4.number} Trocar a fiação`, 'the strip appears with the link')
    await activate(`issue:${I4.id}`)
    await i4.locator('.is-t').waitFor({ state: 'visible' })
    await unlink()
    await peekAt(newId, id => page.waitForFunction(c => document.querySelector(`.ch-pane[data-channel="${c}"] .ch-strip`) === null, id))
    sameOwners({ [newId]: newOwner })
    console.log(`owners unchanged: ${hz}, ${DESK}, ${newId}`)

    // The issue's tab and the channel's tab side by side: the channel's tab is split off the issue's group (when they share one).
    const sameGroup = (): Promise<boolean> => page.evaluate(([x, y]) => { const g = (id: string) => document.querySelector(`.dv-tab[data-tab-panel-id="${id}"]`)?.closest('.dv-groupview'); return g(x!) !== null && g(x!) === g(y!) }, [`issue:${I1.id}`, `channel:${hz}`] as const)
    const sideBySide = async (): Promise<void> => {
      await page.locator('.dv-groupview:visible').first().waitFor()
      if (await sameGroup()) {
        await activate(`channel:${hz}`)
        const tb = (await tab(`channel:${hz}`).boundingBox())!
        const gb = (await page.locator('.dv-groupview').filter({ has: tab(`channel:${hz}`) }).first().boundingBox())!
        await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2)
        await page.mouse.down()
        await page.mouse.move(tb.x + tb.width / 2 + 20, tb.y + 60, { steps: 6 })
        await page.mouse.move(gb.x + gb.width - 40, gb.y + gb.height / 2, { steps: 12 })
        await sleep(300)
        await page.mouse.up()
        await sleep(500)
      }
      assert.equal(await sameGroup(), false, 'the issue and the channel are side by side (a split), not in one group')
    }
    // Tidy: only the issue I1 and the channel `hz` stay open, side by side.
    for (const p of [`issue:${I4.id}`, `channel:${DESK}`, `channel:${newId}`]) await page.evaluate(id => window.__tether.closePanel(id), p)
    await follow(`tether://issue/${I1.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), I1.id)
    await run('channels.open', { channel: hz })
    await size(1700, 900)
    await sideBySide()
    await activate(`issue:${I1.id}`)
    assert.equal(await tabActive(`issue:${I1.id}`), true)
    assert.equal(await shown(hz), true, 'the channel is beside the issue, in view')

    // ================= 3. the live quotes ==============================================================================================
    console.log('step 3')
    const i1 = issuePane('Levantar a planta')
    // Fold "Marco um" (the item `Tarefa a` is in it) before the quote's click.
    await i1.locator('.pa-m').first().waitFor()
    const marco1 = i1.locator('.pa-m', { has: page.locator('.pa-hd', { hasText: 'Marco um' }) }).first()
    const isOpen = (): Promise<boolean> => marco1.evaluate(e => e.classList.contains('open'))
    if (await isOpen()) { await marco1.locator('.pa-hd').click(); await sleep(250) }
    assert.equal(await isOpen(), false, 'the milestone of the item is folded')
    const itemLink = issueUrl(I1.id, taskA)
    const said = await ch.say(conferente, hz, { body: `Veja issue#${I1.number} e este item ${itemLink} que já está em curso.` })
    assert.ok(said.ok)
    // (the tether's own lines of the links also name issues: only this speech is looked at)
    const speech = chPane(hz).locator('.ch-msg', { hasText: 'que já está em curso' })
    await speech.locator('.is-quote[data-state="found"]').nth(1).waitFor()
    const quotes = speech.locator('.is-quote[data-state="found"]')
    assert.equal(await quotes.count(), 2, 'the token and the link are both quotes')
    const issueQuote = quotes.filter({ hasNot: page.locator('[data-item]') }).first()
    const itemQuote = speech.locator('.is-cit[data-item]').first()
    assert.equal(await issueQuote.locator('.is-cite .is-cit-st').innerText(), 'andando', 'the issue\'s quote shows its stage now')
    assert.equal(await itemQuote.locator('.is-cit-q').innerText(), 'Tarefa a')
    assert.equal(await itemQuote.locator('.is-cit-ti').innerText(), 'Levantar a planta', 'the item\'s card names its issue')
    assert.match(await itemQuote.locator('.is-cit-pt').innerText(), /plano/i, 'and the part it lives in')
    // (one source for the words: extensions/issues/words.ts)
    assert.equal(await itemQuote.locator('.is-cit-st').innerText(), 'fazendo', 'the item\'s quote shows the item\'s state')
    // live: the state changes with the issue
    await verb('conferente', 'item', { issue: I1.number, ids: [taskA], state: 'done' })
    await page.waitForFunction(id => document.querySelector(`.ch-pane[data-channel="${id}"] .is-cit[data-item] .is-cit-st`)?.textContent === 'feito', hz)
    await verb('conferente', 'item', { issue: I1.number, ids: [taskA], state: 'doing' })
    await page.waitForFunction(id => document.querySelector(`.ch-pane[data-channel="${id}"] .is-cit[data-item] .is-cit-st`)?.textContent === 'fazendo', hz)
    // the click: the issue's tab at the item, the milestone unfolded
    await activate(`channel:${hz}`)
    await itemQuote.click()
    await page.waitForFunction(i => window.__tether.ext.issues.issue(i)?.visible === true, I1.id)
    await until(async () => isOpen(), 10_000, 'the milestone of the item to open after the quote\'s click')
    await i1.locator(`.pa [data-key="${taskA}"]`).waitFor({ state: 'visible' })
    assert.equal(await tabActive(`issue:${I1.id}`), true, 'the quote brought the issue forward')

    // ================= 6b. titles wrap by word at a narrow pane =========================================================================
    console.log('step 6b')
    await activate(`issue:${I1.id}`)
    for (const width of [360, 200]) {
    await i1.evaluate((e, w) => { (e as HTMLElement).style.width = `${w}px` }, width)
    try {
      // Every title of the tab, measured by the lines its characters fall on (Range rects): the line count, and the longest run of a line.
      const lines = await i1.evaluate(root => {
        const out: { what: string; text: string; lines: number; shortest: number }[] = []
        for (const [what, sel] of [['issue title', '.is-t'], ['milestone title', '.pa-ti'], ['task title', '.pa-tx']] as const) {
          for (const el of Array.from(root.querySelectorAll(sel))) {
            const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
            const tops: number[] = []
            const chars: number[] = []
            for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
              for (let i = 0; i < n.length; i++) {
                if (/\s/.test(n.data[i]!)) continue
                const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1)
                const rect = r.getClientRects()[0]
                if (!rect) continue
                let k = tops.findIndex(t => Math.abs(t - rect.top) < 3)
                if (k < 0) { tops.push(rect.top); chars.push(0); k = tops.length - 1 }
                chars[k]!++
              }
            }
            out.push({ what, text: (el.textContent ?? '').slice(0, 40), lines: tops.length, shortest: chars.length ? Math.min(...chars) : 0 })
          }
        }
        return out
      })
      console.log(`titles at a ${width} px pane:\n  ${lines.map(l => `${l.what} "${l.text}": ${l.lines} line(s), shortest ${l.shortest} letters`).join('\n  ')}`)
      assert.ok(lines.some(l => l.what === 'issue title') && lines.some(l => l.what === 'milestone title'), 'the issue title and a milestone title were measured')
      for (const l of lines) {
        assert.ok(l.lines <= 2, `${l.what} "${l.text}" wraps in ${l.lines} lines at ${width} px (at most 2)`)
        if (l.lines > 1) assert.ok(l.shortest >= 2, `${l.what} "${l.text}" has a line with a single letter at ${width} px: the row breaks mid-word`)
      }
    } finally {
      await i1.evaluate(e => { (e as HTMLElement).style.removeProperty('width') })
    }
    }

    // ================= 2. Discutir =====================================================================================================
    /** The issue's tab turned to its channel. */
    const turned = i1.locator('xpath=self::*[contains(concat(" ", @class, " "), " is-flipped ")]')
    const turnBack = async (): Promise<void> => { if ((await turned.count()) > 0) { await i1.locator('[data-flip="issue"]').click(); await turned.waitFor({ state: 'detached' }) } }
    /** The sign "Discutir esse assunto" at the title, or at the end of an item's row. */
    const discuss = async (item: string | undefined): Promise<{ link: string; words: string }> => {
      await activate(`issue:${I1.id}`)
      await turnBack()
      const target = item === undefined ? i1.locator('.is-t') : i1.locator(`.pa [data-key="${item}"]`)
      for (let i = 0; i < 4 && item !== undefined && (await target.count()) === 0; i++) { await i1.locator('.pa-m:not(.open) .pa-hd').first().click(); await sleep(250) }
      await target.scrollIntoViewIfNeeded()
      await (item === undefined ? i1.locator('.is-signs-p [data-id="issues.discuss"]') : target.locator('.is-ia > [data-do="issues.discuss"]')).first().click()
      return item === undefined ? { link: issueUrl(I1.id), words: 'Levantar a planta' } : { link: issueUrl(I1.id, item), words: 'Tarefa c' }
    }
    /** The box in `where` has the citation; what is sent carries the link at the start of the body. */
    const boxSays = async (where: string, quote: { link: string; words: string }, word: string): Promise<void> => {
      const bar = page.locator(`${where} .ch-reply.quote`)
      await bar.waitFor({ state: 'visible' })
      assert.ok((await bar.locator('.ch-cite').innerText()).includes(quote.words), `the citation shows "${quote.words}"; it shows ${await bar.innerText()}`)
      assert.equal(await bar.getAttribute('data-link'), quote.link)
      const field = page.locator(`${where} .ch-field`)
      await field.fill(word)
      await field.press('Enter')
      await until(async () => (await history(hz)).some(l => l.body.startsWith(quote.link) && l.body.includes(word)), 20_000, `the speech "${word}" to carry ${quote.link} at the start of its body`).catch(async e => { throw new Error(`${(e as Error).message}; the last lines are ${JSON.stringify((await history(hz)).slice(-3).map(l => l.body))}; the box says ${await page.locator(`${where} .ch-say-error`).innerText().catch(() => '(no box)')}; field ${JSON.stringify(await field.inputValue().catch(() => '?'))}; composer ${JSON.stringify(await page.evaluate(id => (window.__tether.ext.channels.view(id)?.composer as { busy?: boolean } | undefined)?.busy, hz))}`) })
      await bar.waitFor({ state: 'hidden' })
    }

    // ================= 6. the captures: the issue beside the channel, ALONE on a desk of their own ===========================================
    // The agent panes crowd the main desk (the issue's pane would be about 100 px wide): the two tabs go to a desk made for the shot, with
    // the quote of a Discutir in the box. Then they come back to the main desk, side by side again, for the steps that follow.
    console.log('step 6')
    const deskMain = await page.evaluate(() => window.__tether.activeDesk())
    const deskShot = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(id => window.__tether.switchDesk(id), deskShot)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, deskShot)
    for (const p of [`issue:${I1.id}`, `channel:${hz}`]) { await page.evaluate(id => window.__tether.closePanel(id), p); await page.waitForFunction(id => !window.__tether.panelIds().includes(id), p) }
    await follow(`tether://issue/${I1.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), I1.id)
    await run('channels.open', { channel: hz })
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), `channel:${hz}`)
    await size(1700, 900)
    await sideBySide()
    assert.equal(await page.locator('.dv-groupview:visible').count(), 2, 'the shot desk holds the issue and the channel only')
    await discuss(undefined)
    await page.locator(`.ch-pane[data-channel="${hz}"] .ch-reply.quote`).waitFor({ state: 'visible' })
    await chPane(hz).evaluate(e => { const m = e.querySelector('.ch-msgs') as { scrollTop: number; scrollHeight: number } | null; if (m) m.scrollTop = m.scrollHeight })
    for (const [kind, w] of [['wide', 1700], ['narrow', 900]] as const) {
      await size(w, 900)
      for (const scheme of ['light', 'dark'] as const) {
        await setTheme(scheme)
        await strip(hz).waitFor()
        await chPane(hz).locator('.is-cit, .is-cite').first().waitFor()
        await page.screenshot({ path: join(SHOTS, `ch-${kind}-${scheme}.png`) })
      }
    }
    await size(1700, 900)
    for (const p of [`issue:${I1.id}`, `channel:${hz}`]) { await page.evaluate(id => window.__tether.closePanel(id), p); await page.waitForFunction(id => !window.__tether.panelIds().includes(id), p) }
    await page.evaluate(id => window.__tether.switchDesk(id), deskMain)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, deskMain)
    await follow(`tether://issue/${I1.id}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), I1.id)
    await run('channels.open', { channel: hz })
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), `channel:${hz}`)
    await sideBySide()
    await activate(`issue:${I1.id}`)

    // 2b. the channel's tab hidden behind another tab of its group
    console.log('step 2b')
    const note = join(home, 'por-cima.md')
    writeFileSync(note, '# Por cima\n')
    await activate(`channel:${hz}`)
    await page.evaluate(p => window.__tether.openNote(p), note)
    await until(async () => !(await tabActive(`channel:${hz}`)), 10_000, 'the note to take the front over the channel')
    assert.equal(await shown(hz), false, 'the channel is out of sight')
    const q1 = await discuss(undefined)
    await until(() => tabActive(`channel:${hz}`), 10_000, 'the channel\'s tab to come forward')
    assert.equal(await shown(hz), true, 'the hidden channel tab became visible')
    await boxSays(`.ch-pane[data-channel="${hz}"]`, q1, 'oi pela aba escondida')
    const q2 = await discuss(taskC)
    await boxSays(`.ch-pane[data-channel="${hz}"]`, q2, 'item pela aba escondida')

    // 2c. the channel open nowhere: the issue's own tab turns to it, never a new tab; its box must carry the quote.
    const HERE = `.is-pane.is-flipped .ch-pane[data-channel="${hz}"]`
    console.log('step 2c')
    await page.evaluate(id => window.__tether.closePanel(id), `channel:${hz}`)
    await page.waitForFunction(id => !window.__tether.panelIds().includes(id), `channel:${hz}`)
    for (const [item, word] of [[undefined, 'oi sem aba'], [taskC, 'item sem aba']] as const) {
      const q = await discuss(item)
      await turned.waitFor()
      assert.equal(await page.evaluate(id => window.__tether.panelIds().includes(id), `channel:${hz}`), false, 'Discutir with the channel open nowhere turns this tab, and opens no new one')
      await boxSays(HERE, q, word)
    }

    // 2a. the channel open on another desk: the person stays where she is
    console.log('step 2a')
    const desk1 = await page.evaluate(() => window.__tether.activeDesk())
    const desk2 = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(id => window.__tether.switchDesk(id), desk2)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk2)
    // The channel has one tab only: the one of the desk 1 goes, so the open here makes it on this desk.
    if (await page.evaluate(id => window.__tether.panelIds().includes(id), `channel:${hz}`)) {
      await page.evaluate(id => window.__tether.closePanel(id), `channel:${hz}`)
      await page.waitForFunction(id => !window.__tether.panelIds().includes(id), `channel:${hz}`)
    }
    await run('channels.open', { channel: hz })
    await page.waitForFunction(id => window.__tether.panelIds().includes(id), `channel:${hz}`)
    assert.equal(await page.evaluate(id => window.__tether.deskOf(id), `channel:${hz}`), desk2)
    await page.evaluate(id => window.__tether.switchDesk(id), desk1)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk1)
    await activate(`issue:${I1.id}`)
    const q5 = await discuss(undefined)
    await turned.waitFor()
    await boxSays(HERE, q5, 'oi pela outra mesa')
    const q6 = await discuss(taskC)
    await turned.waitFor()
    await boxSays(HERE, q6, 'item pela outra mesa')
    assert.equal(await page.evaluate(() => window.__tether.activeDesk()), desk1, 'the desk did not change')
    await turnBack()
    sameOwners()

    // ================= 5. a hidden issue tab does not paint ===========================================================================
    console.log('step 5')
    await page.evaluate(id => window.__tether.switchDesk(id), desk1)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk1)
    await activate(`issue:${I1.id}`)
    // Out of sight: another tab of its group in front (a note opened into the group when it has no other).
    const siblingOf = (): Promise<string | undefined> => page.evaluate(id => { const g = document.querySelector(`.dv-tab[data-tab-panel-id="${id}"]`)?.closest('.dv-groupview'); return [...(g?.querySelectorAll('.dv-tab') ?? [])].map(t => (t as HTMLElement).dataset.tabPanelId!).find(p => p !== id) }, `issue:${I1.id}`)
    if ((await siblingOf()) === undefined) { const note2 = join(home, 'ao-lado.md'); writeFileSync(note2, '# Ao lado\n'); await tab(`issue:${I1.id}`).click(); await page.evaluate(p => window.__tether.openNote(p), note2) }
    const sibling = await until(async () => (await siblingOf()) !== undefined, 10_000, 'a tab beside the issue\'s in its group').then(siblingOf)
    await activate(sibling!)
    await until(async () => (await page.evaluate(i => window.__tether.ext.issues.issue(i)?.visible, I1.id)) === false, 10_000, 'the issue tab to be out of sight')
    const snap = (): Promise<IssueSnap> => page.evaluate(i => window.__tether.ext.issues.issue(i)!, I1.id)
    const hidden0 = await snap()
    await verb('conferente', 'set', { issue: I1.number, title: 'Levantar a planta do prédio' })
    await verb('conferente', 'item', { issue: I1.number, ids: [taskC], state: 'doing' })
    await sleep(1500)
    const hidden1 = await snap()
    assert.equal(hidden1.paints, hidden0.paints, `a hidden issue tab paints nothing (paints ${hidden0.paints} -> ${hidden1.paints})`)
    assert.equal(hidden1.stale, true, 'it only marks itself old')
    await page.evaluate(id => window.__tether.switchDesk(id), desk1)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk1)
    await activate(`issue:${I1.id}`)
    await until(async () => (await snap()).visible, 10_000, 'the issue tab to come back')
    const back = await snap()
    assert.equal(back.stale, false)
    assert.ok(back.paints >= hidden1.paints + 1 && back.paints <= hidden1.paints + 2, `on show it paints what it missed once (paints ${hidden1.paints} -> ${back.paints})`)
    assert.equal(back.title, 'Levantar a planta do prédio')
    console.log(`hidden issue tab: paints ${hidden0.paints} -> ${hidden1.paints} while hidden, ${back.paints} after show`)

    // ---- nothing broke on the page ----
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
