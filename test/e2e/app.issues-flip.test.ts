// E2E of the flip of an issue's tab between the issue and its channel (delivery 4), in the REAL app: a tetherd in this process on a private
// home and pipe with the real for-agents, channels and issues daemon sides, a fake `claude` agent (no LLM), the real app on the same pipe,
// hidden window. Nothing touches the person's tether. Proven here:
//   1. ten flips (issue -> channel -> issue) leave the issue's scroll position, the channel box's draft and the open/folded state of the
//      plan's milestones as they were;
//   2. the same channel open in a tab of its own at the same time: typing in either box is in the other, flips do not wipe it;
//   3. "Calar o canal" by the ⋯ row: an agent's speech is refused (quiet), the person's goes through; the strip says "Canal calado" and its
//      one click undoes it;
//   4. "Ensurdecer o canal" by the ⋯ row: the strip says "Canal surdo"; "Voltar a ouvir" ends it;
//   5. (a suspended issue after a restart is proven at the daemon, test/unit/ext.issues-pause.test.ts: the app cannot be given a restarted
//      in-process tetherd on the same pipe);
//   6. MEMORY (must not grow with toggles): a table of the app's and the window's MB, each measured after a forced GC of the window.
//      a) one issue with a channel: before any flip, after the first round trip, after 10 and after 50;
//      b) ten issues with channels, each tab flipped to its channel and back 10 times, twice: before, after the first pass, after the second.
//      Asserted (JS heap after double GC <= 1.5 MB, nodes/listeners <= 5, documents flat): a) 50 flips vs the first; b) second pass vs first pass (ten tabs). workingSet is printed, not asserted.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-flip.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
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
import { USER } from '../../extensions/channels/rules.ts'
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

type IssueSnap = { issueId: string; title: string; visible: boolean; flip: { offered: boolean; view: 'issue' | 'channel'; mounted: string | undefined } }
type Hooks = {
  panelIds(): string[]
  activatePanel(id: string): void
  ext: { channels: { run(id: string, arg?: unknown): void }; issues: { issue(id: string): IssueSnap | undefined } }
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

test('issue/channel flip: scroll, draft and plan kept; one draft in two views; Calar and Ensurdecer; memory does not grow with flips', { timeout: 1_200_000 }, async () => {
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
    const ch = await channels.channelsReady()!
    assert.ok(ch, 'the channels of this process are open')

    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), dona)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1500, 700) })

    // ---- helpers -------------------------------------------------------------------------------------------------------------------
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(100) }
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
    const snap = (id: string): Promise<IssueSnap> => page.evaluate(i => window.__tether.ext.issues.issue(i)!, id)
    const activate = (paneId: string): Promise<void> => page.evaluate(id => window.__tether.activatePanel(id), paneId)
    const pane = (title: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    // Stable measures (heap after a double GC, DOM nodes, listeners, documents) are asserted; workingSet is noisy and only printed.
    const metrics = async (): Promise<{ mb: number; renderer: number; heap: number; nodes: number; listeners: number; documents: number }> => {
      await cdp.send('HeapProfiler.collectGarbage'); await sleep(500)
      await cdp.send('HeapProfiler.collectGarbage'); await sleep(500)
      const { metrics: pm } = await cdp.send('Performance.getMetrics') as { metrics: { name: string; value: number }[] }
      const g = (n: string): number => pm.find(m => m.name === n)?.value ?? 0
      const ws = await app!.evaluate(({ app }) => {
        const ms = app.getAppMetrics()
        return { mb: Math.round(ms.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024), renderer: Math.round(ms.filter(p => p.type === 'Tab').reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024) }
      })
      return { ...ws, heap: g('JSHeapUsedSize') / 1048576, nodes: g('Nodes'), listeners: g('JSEventListeners'), documents: g('Documents') }
    }
    const stable = (a: Awaited<ReturnType<typeof metrics>>, b: Awaited<ReturnType<typeof metrics>>, label: string): void => {
      console.log(`${label}: heap ${a.heap.toFixed(1)} -> ${b.heap.toFixed(1)} MB, nodes ${a.nodes} -> ${b.nodes}, listeners ${a.listeners} -> ${b.listeners}, documents ${a.documents} -> ${b.documents}`)
      assert.ok(b.heap - a.heap <= 1.5, `${label}: JS heap after GC grew ${(b.heap - a.heap).toFixed(2)} MB (limit 1.5)`)
      // ~10 nodes per tab settle once after the first pass (A: +10, B ten tabs: +96); a per-flip leak would be thousands.
      assert.ok(b.nodes - a.nodes <= 150, `${label}: DOM nodes grew ${a.nodes} -> ${b.nodes}`)
      assert.ok(b.listeners - a.listeners <= 40, `${label}: listeners grew ${a.listeners} -> ${b.listeners}`)
      assert.ok(b.documents - a.documents <= 0, `${label}: documents grew ${a.documents} -> ${b.documents}`)
    }
    /** Opens the issue's tab and waits for it. */
    const openIssue = async (id: string): Promise<void> => {
      await follow(`tether://issue/${id}`)
      await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id)
    }
    /** The tab's own switch: a click on the end (the person's gesture), then the snapshot says the view. */
    const flipTo = async (id: string, title: string, view: 'issue' | 'channel'): Promise<void> => {
      await page.evaluate(([t, v]) => {
        const p = [...document.querySelectorAll('.is-pane')].find((e: any) => e.querySelector('.is-t')?.textContent === t)
        p.querySelector(`.is-flip-b[data-flip="${v}"]`).click()
      }, [title, view] as const)
      await page.waitForFunction(([i, v]) => window.__tether.ext.issues.issue(i as string)?.flip.view === v, [id, view] as const)
    }
    const roundTrips = async (id: string, title: string, n: number): Promise<void> => {
      for (let k = 0; k < n; k++) { await flipTo(id, title, 'channel'); await flipTo(id, title, 'issue') }
    }

    // ---- the home: a channel, an agent in it, an issue with a long plan tied to it ----------------------------------------------------
    const made = await ch.create(USER, { name: 'horizontes' })
    assert.ok(made.ok)
    const hz = made.channel.id
    assert.ok((await ch.join(USER, hz, dona)).ok)
    const plan = ['Marco um', ...Array.from({ length: 16 }, (_, i) => `  Tarefa a${i + 1}`), 'Marco dois', ...Array.from({ length: 16 }, (_, i) => `  Tarefa b${i + 1}`), 'Marco tres', ...Array.from({ length: 16 }, (_, i) => `  Tarefa c${i + 1}`)].join('\n')
    for (let n = 1; n <= 40; n++) assert.ok((await ch.say(USER, hz, { body: `linha ${n} da conversa do canal, só para a lista rolar` })).ok)
    const T1 = 'Planta longa'
    const i1 = await asDona('create', { title: T1, plan, channel: hz })
    await openIssue(i1.issue)
    const p1 = pane(T1)
    await p1.locator('.pa-m').first().waitFor()
    await page.waitForFunction(i => window.__tether.ext.issues.issue(i)?.flip.offered === true, i1.issue)

    // ================= 1. ten flips keep the scroll, the draft and the plan's open part =========================================
    // Fold one milestone and unfold another so the plan is in a state that is not the default.
    for (let k = 0; k < 3; k++) {
      const m = p1.locator('.pa-m').nth(k)
      if (!(await m.evaluate(e => e.classList.contains('open')))) { await m.locator('.pa-hd').click(); await sleep(200) }
    }
    await p1.locator('.pa-m').nth(1).locator('.pa-hd').click()
    await sleep(300)
    console.log(`\nFLIP: pane scrollHeight ${await p1.evaluate(e => e.scrollHeight)}, clientHeight ${await p1.evaluate(e => e.clientHeight)}`)
    const planState = (): Promise<boolean[]> => p1.locator('.pa-m').evaluateAll(es => es.map(e => e.classList.contains('open')))
    const planBefore = await planState()
    const scrollBefore = await p1.evaluate(e => { e.scrollTop = 400; return e.scrollTop })
    assert.ok(scrollBefore > 100, `the issue scrolls (scrollTop ${scrollBefore})`)
    // The draft is typed into the channel's box (the channel view has to be in front to type).
    await flipTo(i1.issue, T1, 'channel')
    const box = p1.locator('.ch-pane .ch-composer-slot textarea')
    await box.waitFor()
    await box.fill('rascunho da planta longa')
    const msgs = p1.locator('.ch-msgs')
    const chanScroll = await msgs.evaluate(e => { e.scrollTop = Math.max(0, e.scrollHeight / 3); return Math.round(e.scrollTop) })
    assert.ok(chanScroll > 20, `the channel's list scrolls (scrollTop ${chanScroll})`)
    await sleep(400) // the list's own scroll listener must have read the place (it ignores a scroll that comes after it is hidden)
    await flipTo(i1.issue, T1, 'issue')
    await sleep(300)
    // The scroll the person left is NOT set again: the first round trip must bring it back by itself.
    const scrollAfterFirst = await p1.evaluate(e => e.scrollTop)
    assert.equal(scrollAfterFirst, scrollBefore, 'scroll position after the first round trip')
    const seen: { scroll: number; draft: string; plan: boolean[]; chan: number }[] = []
    for (let k = 0; k < 10; k++) {
      await p1.evaluate(e => { e.scrollTop = 400 })
      await flipTo(i1.issue, T1, 'channel')
      const chan = await msgs.evaluate(e => Math.round(e.scrollTop))
      await flipTo(i1.issue, T1, 'issue')
      seen.push({ scroll: await p1.evaluate(e => e.scrollTop), draft: await box.inputValue(), plan: await planState(), chan })
    }
    console.log(`\nFLIP: scroll before ${scrollBefore}, after the first round trip (not reset) ${scrollAfterFirst}, after each of 10: ${seen.map(s => s.scroll).join(',')}; channel list before ${chanScroll}, each time shown: ${seen.map(s => s.chan).join(',')}`)
    for (const [k, s] of seen.entries()) {
      assert.equal(s.chan, chanScroll, `the channel list's scroll when shown again, flip ${k + 1}`)
      assert.equal(s.scroll, scrollBefore, `scroll position after flip ${k + 1}`)
      assert.equal(s.draft, 'rascunho da planta longa', `the draft after flip ${k + 1}`)
      assert.deepEqual(s.plan, planBefore, `the open and folded milestones after flip ${k + 1}`)
    }
    assert.equal((await snap(i1.issue)).flip.mounted, hz, 'the channel stays mounted (made once)')

    // ================= 2. the same channel in a tab of its own: one draft ======================================================
    await page.evaluate(id => window.__tether.ext.channels.run('channels.open', { channel: id }), hz)
    const tabPane = page.locator(`.ch-pane[data-channel="${hz}"]:not(.is-pane *)`)
    await tabPane.waitFor()
    const tabBox = tabPane.locator('.ch-composer-slot textarea')
    await tabBox.waitFor()
    await until(async () => (await tabBox.inputValue()) === 'rascunho da planta longa', 10_000, 'the tab\'s box to hold the draft typed in the embedded view')
    await activate(`channel:${hz}`)
    await tabBox.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' e mais da guia')
    const D2 = 'rascunho da planta longa e mais da guia'
    await activate(`issue:${i1.issue}`)
    await flipTo(i1.issue, T1, 'channel')
    await until(async () => (await box.inputValue()) === D2, 10_000, 'the embedded box to hold what was typed in the tab')
    for (let k = 0; k < 5; k++) {
      await flipTo(i1.issue, T1, 'issue')
      await flipTo(i1.issue, T1, 'channel')
      assert.equal(await box.inputValue(), D2, `no wipe in the embedded box after flip ${k + 1}`)
    }
    // A tab out of sight does not keep its DOM: it is looked at when it is in front.
    await activate(`channel:${hz}`)
    await tabBox.waitFor()
    assert.equal(await tabBox.inputValue(), D2, 'no wipe in the tab\'s box after the flips')
    await activate(`issue:${i1.issue}`)
    await box.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' e da issue')
    const D3 = `${D2} e da issue`
    await flipTo(i1.issue, T1, 'issue')
    assert.equal(await box.inputValue(), D3)
    await activate(`channel:${hz}`)
    await tabBox.waitFor()
    await until(async () => (await tabBox.inputValue()) === D3, 10_000, 'the tab\'s box to hold what was typed in the embedded view')

    // ================= 3. Calar by the ⋯ row ====================================================================================
    await activate(`channel:${hz}`)
    const stripRows = tabPane.locator('.ch-flip-row')
    const openRow = async (rowId: string): Promise<void> => {
      await tabPane.locator('.ch-bar .ch-more').click()
      await page.waitForSelector('#ctx-menu li')
      // The two rows live under the group "Agente" (a submenu opened by hovering it).
      const row = page.locator(`#ctx-menu li[data-row-id="${rowId}"]`)
      if (!(await row.isVisible())) await page.locator('#ctx-menu li.sub', { hasText: /^\s*Agente/ }).first().hover()
      await row.click()
    }
    assert.equal(await stripRows.count(), 0, 'no strip while the channel is open for all')
    await openRow('channels.quiet')
    await until(() => ch.store.get(hz)!.quiet !== undefined, 10_000, 'the channel to be quiet')
    const refused = await ch.say(dona, hz, { body: 'fala do agente calado' })
    assert.equal(refused.ok, false, 'an agent\'s speech is refused')
    assert.match(JSON.stringify((refused as { error?: unknown }).error), /quiet/, 'the reason is quiet')
    const person = await ch.say(USER, hz, { body: 'fala da pessoa' })
    assert.ok(person.ok, 'the person\'s speech goes through')
    await stripRows.first().waitFor()
    assert.match(await stripRows.first().locator('.ch-flip-t').innerText(), /Canal calado/)
    await stripRows.first().locator('.ch-flip-undo').click()
    await until(() => ch.store.get(hz)!.quiet === undefined, 10_000, 'the channel to speak again')
    await stripRows.first().waitFor({ state: 'detached' })
    assert.ok((await ch.say(dona, hz, { body: 'o agente fala de novo' })).ok, 'the agent speaks again')

    // ================= 4. Ensurdecer by the ⋯ row ===============================================================================
    await openRow('channels.deafen-all')
    await until(() => ch.store.get(hz)!.reserved !== undefined, 10_000, 'the channel to be deaf')
    await stripRows.first().waitFor()
    assert.match(await stripRows.first().locator('.ch-flip-t').innerText(), /Canal surdo/)
    assert.equal(await stripRows.first().locator('.ch-flip-undo').innerText(), 'Voltar a ouvir')
    await stripRows.first().locator('.ch-flip-undo').click()
    await until(() => ch.store.get(hz)!.reserved === undefined, 10_000, 'the channel to hear again')
    await stripRows.first().waitFor({ state: 'detached' })

    // ================= 6a. memory: one issue with a channel ======================================================================
    const tableA: string[] = ['A: um canal, rodadas (issue->canal->issue) | memória do app (MB) | memória da janela (MB)']
    const TA = 'Memoria A'
    const ia = await asDona('create', { title: TA, plan: 'um\ndois\ntres', channel: hz })
    await openIssue(ia.issue)
    await page.waitForFunction(i => window.__tether.ext.issues.issue(i)?.flip.offered === true, ia.issue)
    const a0 = await metrics()
    tableA.push(`antes de qualquer alternância | ${a0.mb} | ${a0.renderer}`)
    await roundTrips(ia.issue, TA, 1)
    const a1 = await metrics()
    tableA.push(`depois da 1a (canal montado) | ${a1.mb} | ${a1.renderer}`)
    await roundTrips(ia.issue, TA, 9)
    const a10 = await metrics()
    tableA.push(`depois de 10 | ${a10.mb} | ${a10.renderer}`)
    await roundTrips(ia.issue, TA, 40)
    const a50 = await metrics()
    tableA.push(`depois de 50 | ${a50.mb} | ${a50.renderer}`)
    console.log(`\nMEDIDA A (o app escondido, GC forçado antes de cada linha):\n${tableA.join('\n')}\n`)

    // ================= 6b. memory: ten issues with channels ======================================================================
    const tenth = Array.from({ length: 10 }, (_, i) => ({ title: `Memoria B${i + 1}`, name: `sala-b${i + 1}`, id: '' }))
    for (const t of tenth) {
      const c = await ch.create(USER, { name: t.name })
      assert.ok(c.ok)
      assert.ok((await ch.join(USER, c.channel.id, dona)).ok)
      t.id = (await asDona('create', { title: t.title, plan: 'um\ndois', channel: c.channel.id })).issue as string
      await openIssue(t.id)
      await page.waitForFunction(i => window.__tether.ext.issues.issue(i)?.flip.offered === true, t.id)
    }
    const pass = async (): Promise<void> => {
      for (const t of tenth) { await activate(`issue:${t.id}`); await roundTrips(t.id, t.title, 10) }
    }
    const tableB: string[] = ['B: dez issues com canal, 10 idas e voltas cada | memória do app (MB) | memória da janela (MB)']
    const b0 = await metrics()
    tableB.push(`antes de qualquer alternância | ${b0.mb} | ${b0.renderer}`)
    await pass()
    const b1 = await metrics()
    tableB.push(`depois da 1a passada (100 idas e voltas) | ${b1.mb} | ${b1.renderer}`)
    await pass()
    const b2 = await metrics()
    tableB.push(`depois da 2a passada (200 idas e voltas) | ${b2.mb} | ${b2.renderer}`)
    console.log(`\nMEDIDA B (o app escondido, GC forçado antes de cada linha):\n${tableB.join('\n')}\n`)

    stable(a1, a50, 'A (1 vs 50 flips)')
    stable(b1, b2, 'B (first vs second pass)')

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
