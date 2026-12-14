// E2E of talking about an issue from where it is, in the REAL app: a tetherd in this process on a private home and pipe with the real
// for-agents, channels and issues daemon sides, fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM), the real app, hidden
// window. Nothing touches the person's tether. The issue stands alone on a desk of its own.
//   1. the sign at the title and at an item turns the tab to the channel: the citation's card, the placeholder, "para" the issue's owner;
//      what is sent carries the address, and the speech draws it as a live quote;
//   2. a question: one click lands in the conversation with it cited; the owner's delivery says that closing it is its own act; the
//      person closes it from the speech, and the issue shows it resolved at once; what she had left written in its field is the answer;
//   3. an issue with no channel asks where to talk; creating one goes on by itself to the same box with the same item;
//   4. an agent of the caret's menu gets her words and the address, and the notice says it got them;
//   5. captures of the title, a question, the plan and the box, dark and light, wide and narrow.
// Captures (never in the repo): ISSUE_TALK_SHOTS_DIR, default C:/atrium/.tmp/issue-talk/shots.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-talk.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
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
import type { IssueDocument } from '../../extensions/issues/schema.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import type { Profile } from '../../src/core/profile.ts'
import { writeProfiles } from '../../src/core/profile-sync.ts'
import { inboxPath } from '../../src/daemon/door/delivery.ts'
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
  switchDesk(id: string): void
  activatePanel(id: string): void
  uiToast(): { text: string } | undefined
  ext: { channels: { run(id: string, arg?: unknown): void }; issues: { issue(id: string): unknown } }
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<any>; setTheme(s: string): Promise<void> } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.ISSUE_TALK_SHOTS_DIR ?? 'C:/atrium/.tmp/issue-talk/shots'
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

test('talking about an issue: the title and the items, a question closed by talking, no channel yet, an agent', { timeout: 600_000 }, async () => {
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
    const ch = await channels.channelsReady()!
    assert.ok(ch, 'the channels of this process are open')

    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function')
    for (const id of [dona, conferente]) await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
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
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(120) }
    }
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
    const doc = (id: string): Promise<IssueDocument> => req('issues', 'read', { issue: id })
    /** What the tether handed to an agent's pane, oldest first. */
    const got = async (slot: string): Promise<{ body: string; from: { id: string; role: string } }[]> => {
      await door.delivery.flush()
      const file = inboxPath(home, slot)
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => (JSON.parse(l) as { msg: { body: string; from: { id: string; role: string } } }).msg) : []
    }
    const issuePane = (id: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: titles[id]! }) }).first()
    const titles: Record<string, string> = {}
    const mk = async (title: string, more: Record<string, unknown>): Promise<string> => {
      const r = await verbAs(conferente, 'create', { title, ...more })
      titles[r.issue as string] = title
      return r.issue as string
    }
    const show = async (id: string): Promise<void> => {
      await follow(`tether://issue/${id}`)
      await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id)
      await page.evaluate(i => window.__tether.activatePanel(`issue:${i}`), id)
      await issuePane(id).locator('.is-t').waitFor({ state: 'visible' })
    }
    const flipped = (id: string): Promise<boolean> => issuePane(id).evaluate(e => (e as unknown as { classList: { contains(c: string): boolean } }).classList.contains('is-flipped'))
    const toIssue = async (id: string): Promise<void> => {
      if (await flipped(id)) await issuePane(id).locator('[data-flip="issue"]').click()
      await until(async () => !(await flipped(id)), 10_000, 'the tab to turn back to the issue')
    }
    const row = (id: string, item: string) => issuePane(id).locator(`[data-id="${item}"], [data-key="${item}"]`).first()
    const reach = async (id: string, item: string): Promise<void> => {
      for (let i = 0; i < 6 && (await row(id, item).count()) === 0; i++) { await issuePane(id).locator('.pa-m:not(.open) .pa-hd').first().click(); await sleep(250) }
      await row(id, item).scrollIntoViewIfNeeded()
      await row(id, item).hover()
    }
    /** One click on the sign "Discutir esse assunto" of the title, or of an item. */
    const discuss = async (id: string, item?: string): Promise<void> => {
      await toIssue(id)
      if (item !== undefined) await reach(id, item)
      await (item === undefined ? issuePane(id).locator('.is-signs-p [data-id="issues.discuss"]') : row(id, item).locator('.is-ia > [data-do="issues.discuss"]')).first().click()
    }
    /** The tab is turned, its box has the keyboard and the citation of `words`; returns the conversation. */
    const cited = async (id: string, link: string, words: string, part: string) => {
      await until(() => flipped(id), 15_000, 'the tab to turn to the channel')
      const pane = issuePane(id).locator('.ch-pane')
      const bar = pane.locator('.ch-reply.quote')
      await bar.waitFor({ state: 'visible' })
      assert.equal(await bar.getAttribute('data-link'), link)
      assert.equal((await bar.locator('.ch-cite-ti').innerText()).trim(), titles[id])
      if (part === '') assert.equal(await bar.locator('.ch-cite-q').count(), 0)
      else { assert.equal((await bar.locator('.ch-cite-q').innerText()).trim(), words); assert.equal((await bar.locator('.ch-cite-pt').innerText()).trim().toLowerCase(), part) }
      assert.equal(await pane.locator('.ch-field').getAttribute('placeholder'), 'O que você quer dizer sobre isso?')
      await until(async () => /conferente/.test(await pane.locator('.ch-dsel').innerText()), 15_000, '"para" to be the owner of the issue')
      await until(() => pane.locator('.ch-field').evaluate(e => e === document.activeElement), 5_000, 'the box to have the keyboard')
      return pane
    }
    const send = async (id: string, channel: string, link: string, words: string): Promise<void> => {
      const pane = issuePane(id).locator('.ch-pane')
      await pane.locator('.ch-field').fill(words)
      await pane.locator('.ch-field').press('Enter')
      await until(async () => (await ch.store.history(channel, undefined, 50)).some(l => l.body.startsWith(link) && l.body.includes(words)), 20_000, `the speech "${words}" with ${link}`)
      await pane.locator('.ch-reply.quote').waitFor({ state: 'hidden' })
    }
    /** The speech of the conversation that says `words`. */
    const speech = (id: string, words: string) => issuePane(id).locator('.ch-pane .ch-msg').filter({ hasText: words }).last()

    // ---- the home: a channel, an issue in it and one with none, both run by "conferente" -------------------------------------------------
    const made = await ch.create(USER, { name: 'obra' })
    assert.ok(made.ok)
    const room = made.channel.id
    const A = await mk('Levantar a planta', { channel: room, plan: 'Medir o terreno\nDesenhar a planta' })
    const B = await mk('Trocar a fiação', {})
    for (const [id, q] of [[A, 'Qual planta vale?'], [A, 'Quantos andares?'], [B, 'Que fio usar?']] as const) await verbAs(conferente, 'ask', { issue: id, question: q, options: ['a primeira', 'a segunda'] })
    const a0 = await doc(A)
    const [q1, q2] = a0.questions.map(q => q.id) as [string, string]
    const p1 = a0.plan.find(p => p.text === 'Medir o terreno')!.id
    const desk = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(id => window.__tether.switchDesk(id), desk)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk)
    await size(1500, 900)
    await show(A)

    // ================= 5. the captures (the box with its citation last: the steps below go on from a turned tab) =========================
    console.log('captures')
    const shoot = async (what: string, ready: () => Promise<void>): Promise<void> => {
      for (const [kind, w] of [['wide', 1500], ['narrow', 620]] as const) {
        await size(w, 900)
        for (const scheme of ['dark', 'light'] as const) {
          await setTheme(scheme)
          await ready()
          await sleep(250)
          await page.screenshot({ path: join(SHOTS, `talk-${what}-${kind}-${scheme}.png`) })
        }
      }
      await size(1500, 900)
    }
    await shoot('title', () => issuePane(A).locator('.is-t').hover())
    await shoot('question', () => reach(A, q1))
    await shoot('plan', () => reach(A, p1))

    // ================= 1. the title and an item ===========================================================================================
    console.log('step 1')
    await discuss(A)
    await cited(A, issueUrl(A), titles[A]!, '')
    await send(A, room, issueUrl(A), 'por onde a gente começa')
    await speech(A, 'por onde a gente começa').locator('.is-quote-btn').waitFor()
    assert.match(await speech(A, 'por onde a gente começa').locator('.is-quote-btn').innerText(), /Levantar a planta/)
    await discuss(A, p1)
    await cited(A, issueUrl(A, p1), 'Medir o terreno', 'plan')
    await shoot('box', async () => { await issuePane(A).locator('.ch-reply.quote').waitFor() })
    await send(A, room, issueUrl(A, p1), 'mede de novo')
    assert.match(await speech(A, 'mede de novo').locator('.is-quote-btn').innerText(), /Medir o terreno/)
    assert.equal(await speech(A, 'mede de novo').locator('.is-quote-do').count(), 0, 'a plan item is not resolved from the conversation')

    // ================= 2. a question closed by talking =====================================================================================
    console.log('step 2')
    const heard = async (words: string): Promise<string> => {
      await until(async () => (await got(conferente)).some(m => m.body.includes(words)), 20_000, `"${words}" to reach the owner`)
      return (await got(conferente)).findLast(m => m.body.includes(words))!.body
    }
    await discuss(A, q1)
    await cited(A, issueUrl(A, q1), 'Qual planta vale?', 'needs-you')
    await send(A, room, issueUrl(A, q1), 'vale a de 2024')
    const told = await heard('vale a de 2024')
    assert.match(told, new RegExp(`issues_resolve .*item "${q1}"`), 'the owner is told that closing it is its own act')
    assert.equal((await heard('mede de novo')).includes('issues_resolve'), false, 'only about an open question')
    const act = speech(A, 'vale a de 2024').locator('.is-quote-do')
    assert.equal((await act.innerText()).trim(), 'Marcar como resolvida')
    await act.click()
    await speech(A, 'vale a de 2024').locator('.is-quote-done').waitFor()
    assert.equal((await speech(A, 'vale a de 2024').locator('.is-quote-done').innerText()).trim(), 'resolvida')
    assert.equal((await doc(A)).questions.find(q => q.id === q1)!.state, 'resolved')

    // What she left written in the issue's field is the answer; the field has nothing more to ask and goes.
    await toIssue(A)
    await reach(A, q2)
    assert.equal(await row(A, q2).locator('.is-in').count(), 0, 'only "Resolver" until she asks for more')
    await row(A, q2).locator('[data-act="resolve"]').click()
    await row(A, q2).locator('.is-in').fill('dois andares')
    await discuss(A, q2)
    await cited(A, issueUrl(A, q2), 'Quantos andares?', 'needs-you')
    await send(A, room, issueUrl(A, q2), 'fechamos assim')
    await speech(A, 'fechamos assim').locator('.is-quote-do').click()
    await speech(A, 'fechamos assim').locator('.is-quote-done').waitFor()
    assert.equal((await speech(A, 'fechamos assim').locator('.is-quote-done').innerText()).trim(), 'resolvida: dois andares')
    await toIssue(A)
    await until(async () => /2 respondidas.*Quantos andares\? dois andares/s.test((await issuePane(A).innerText()).replace(/\s+/g, ' ')), 10_000, 'the issue to show both answered, the last with its answer')
    assert.equal(await issuePane(A).locator('.is-in').count(), 0, 'no field left open')

    await show(B)

    // ================= 3. no channel yet ===================================================================================================
    console.log('step 3')
    const qb = (await doc(B)).questions[0]!.id
    await discuss(B, qb)
    await page.waitForSelector('#ctx-menu li')
    assert.equal((await page.locator('#ctx-menu li.hd').first().innerText()).trim(), 'Esta issue ainda não tem canal. Onde vocês conversam?')
    assert.match((await page.locator(`#ctx-menu li[data-row-id="issues.talk-in:${room}"]`).innerText()).replace(/\s+/g, ' '), /#obra.*1 issue/)
    await page.locator('#ctx-menu li[data-row-id="issues.talk-create"]').click()
    await cited(B, issueUrl(B, qb), 'Que fio usar?', 'needs-you')
    const roomB = (await doc(B)).summary.channel!
    assert.ok(ch.store.get(roomB)!.name.startsWith('issue-'), 'a channel named after the issue')
    await send(B, roomB, issueUrl(B, qb), 'o de cobre')
    await heard('o de cobre')
    await verbAs(conferente, 'resolve', { issue: B, item: qb, answer: 'cobre, 4 mm' })
    await until(async () => (await speech(B, 'o de cobre').locator('.is-quote-done').innerText().catch(() => '')).trim() === 'resolvida: cobre, 4 mm', 15_000, 'the citation to show what the owner closed it with')

    // ================= 4. straight to an agent =============================================================================================
    console.log('step 4')
    await show(A)
    await toIssue(A)
    await reach(A, p1)
    await row(A, p1).locator('.is-ia > [data-do="issues.discuss-other"]').click()
    await page.waitForSelector('#ctx-menu li')
    const agents = await page.locator('#ctx-menu li[data-row-id^="issues.discuss-agent:"]').allInnerTexts()
    assert.match(agents[0]!.replace(/\s+/g, ' '), /conferente.*dono/, 'who runs the issue first')
    await page.locator(`#ctx-menu li[data-row-id="issues.discuss-agent:${dona}"]`).click()
    await page.locator('dialog.picker input').waitFor({ state: 'visible' })
    assert.match(await page.locator('dialog.picker').innerText(), /Para dona, citando “Medir o terreno”/)
    await page.screenshot({ path: join(SHOTS, 'talk-agent.png') })
    await page.locator('dialog.picker input').fill('dá uma olhada')
    await page.keyboard.press('Enter')
    await until(async () => (await got(dona)).some(m => m.body === `dá uma olhada\n${issueUrl(A, p1)}` && m.from.role === 'user'), 20_000, 'her words and the address to reach "dona"')
    await until(async () => /^dona recebe/.test((await page.evaluate(() => window.__tether.uiToast()))?.text ?? ''), 10_000, 'the notice to say "dona" got it')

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
