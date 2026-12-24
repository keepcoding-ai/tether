// E2E of talking about an issue from where it is, in the REAL app: a tetherd in this process on a private home and pipe with the real
// for-agents, channels and issues daemon sides, fake `claude` agents (test/fixtures/channels/agent.cjs, no LLM), the real app, hidden
// window. Nothing touches the person's tether. The issue stands alone on a desk of its own.
//   1. the sign at the title and at an item turns the tab to the channel: the citation's card, the placeholder, "para" the issue's owner;
//      what is sent carries the address, and the speech draws it as a live quote;
//   2. a question: one click lands in the conversation with it cited; the owner's delivery says that closing it is its own act; the
//      person closes it from the speech, and the issue shows it resolved at once; what she had left written in its field is the answer;
//   3. an issue with no channel asks where to talk; creating one goes on by itself to the same box with the same item;
//   4. the caret's menu: one lit row, the agents with who runs the issue first (what a choice does is in the second suite, below);
//   6. the owner at work gets what she said meanwhile as one notice that names the channel and the question she cited, when its turn ends;
//   7. the owner answers a question while she writes on it: the question stays where it was, with who answered and the long answer folded
//      under it, and her text whole; Esc does not take it; "Responder assim mesmo" records hers, and the owner is told once;
//   5. captures, dark and light, wide and narrow: the whole issue, an open question, the plan, the box with a question cited, the speech
//      with the question open and then resolved, the caret's menu, the menu of an issue with no channel, and the question answered over her text.
// Then, in an app of its own, "Discutir" with one agent (the suite "the box at the foot of the agent's tab"): the box under the
// terminal with the keyboard, the text kept through a switch, the ✕ and Escape, Shift+Enter and Enter; and the pick box for an agent
// with no tab.
// Captures (never in the repo): ISSUE_TALK_SHOTS_DIR, default C:/atrium/.tmp/issue-talk/shots; of the box, only with ASK_SHOTS=<folder>.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-talk.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
// Only the box: add --test-name-pattern="box at the foot" before the file.
import { after, afterEach, before, describe, test } from 'node:test'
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
import { slotAttentionPath } from '../../src/core/paths.ts'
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

let built = false
/** The app is built once, by whichever suite comes first. */
function buildApp(): void {
  if (built) return
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  built = true
}

/** A private tether with "kai" and the owner "tether-god" on desk-1, the app up on it, and what a test asks of both. */
async function openWorld() {
  buildApp()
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
      env.OPEN_STREAM = input.slot.name === 'tether-god' ? '1' : '0'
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
  const close = async (): Promise<void> => {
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
  try {
    /** `desk` null: an agent with no tab anywhere. */
    const agent = async (name: string, desk: string | null = 'desk-1'): Promise<string> => {
      const id = (await api.slots.create({ kind: 'claude', cwd: home, name, ...(desk === null ? {} : { desk }) })).slotId
      await waitUntil(() => api.slots.get(id)?.status === 'running' && api.slots.readScreen(id).data.includes('READY'), 30_000, `${name} running`)
      return id
    }
    const kai = await agent('kai')
    const god = await agent('tether-god')
    const ch = await channels.channelsReady()!
    assert.ok(ch, 'the channels of this process are open')

    let page: Page, errors: string[]
    ;({ app, page, errors } = await launch(home, pipe))
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function', undefined, { timeout: 60_000 }) // a busy machine loads them late
    await waitUntil(() => door.delivery.routeOf(god) === 'inside', 20_000, 'the owner to open its stream')
    for (const id of [kai, god]) await page.waitForFunction(p => window.__tether.panelIds().includes(p), id)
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
    /** What waits for an agent's pane (it is at work), oldest first; what it was handed is in `typed`. */
    const got = async (slot: string): Promise<{ body: string; room?: string; from: { id: string; role: string } }[]> => {
      await door.delivery.flush()
      const file = inboxPath(home, slot)
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => (JSON.parse(l) as { msg: { body: string; room?: string; from: { id: string; role: string } } }).msg) : []
    }
    return { home, door, logs, api, agent, kai, god, ch, app: app!, page, errors, req, verbAs, until, follow, size, setTheme, doc, got, close }
  } catch (e) {
    await close().catch(() => {})
    throw e
  }
}

test('talking about an issue: the title and the items, a question closed by talking, no channel yet, an agent', { timeout: 600_000 }, async () => {
  mkdirSync(SHOTS, { recursive: true })
  const { home, door, logs, api, kai, god, ch, page, errors, req, verbAs, until, follow, size, setTheme, doc, got, close } = await openWorld()
  try {
    const issuePane = (id: string) => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: titles[id]! }) }).first()
    const titles: Record<string, string> = {}, numbers: Record<string, number> = {}
    const mk = async (title: string, more: Record<string, unknown>): Promise<string> => {
      const r = await verbAs(god, 'create', { title, ...more })
      titles[r.issue as string] = title; numbers[r.issue as string] = r.number as number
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
    const cited = async (id: string, link: string, words: string, part: string, owner = /tether-god/) => {
      await until(() => flipped(id), 15_000, 'the tab to turn to the channel')
      const pane = issuePane(id).locator('.ch-pane')
      const bar = pane.locator('.ch-reply.quote')
      await bar.waitFor({ state: 'visible' })
      assert.equal(await bar.getAttribute('data-link'), link)
      assert.equal((await bar.locator('.ch-cite-ti').innerText()).trim(), `#${numbers[id]} ${titles[id]}`)
      if (part === '') assert.equal(await bar.locator('.ch-cite-q').count(), 0)
      else { assert.equal((await bar.locator('.ch-cite-q').innerText()).trim(), words); assert.equal((await bar.locator('.ch-cite-pt').innerText()).trim().toLowerCase(), part) }
      assert.equal(await pane.locator('.ch-field').getAttribute('placeholder'), 'O que você quer dizer sobre isso?')
      await until(async () => owner.test(await pane.locator('.ch-dsel').innerText()), 15_000, '"para" to be the owner of the issue')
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
    // The owner's stand-in opens the tether's stream, as Claude does: what is said to it goes in at once, with its words. "kai" opens none:
    // an agent of that kind hears only through its pane, once an agent holds it and its turn is over (the test plays the turn's hook).
    let turn = Date.now()
    const report = (slot: string, kind: 'start' | 'done'): void => { turn = Math.max(turn + 1, Date.now()); writeFileSync(slotAttentionPath(home, slot), JSON.stringify({ ts: new Date(turn).toISOString(), kind }) + '\n') }
    const logged = (file: string): any[] => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
    /** Everything the tether typed into an agent's pane. */
    const typed = (slot: string): string => logged(join(home, `echo-${slot}.log`)).join('')
    /** The bodies that came to an agent by its stream, oldest first. */
    const inside = (slot: string): string[] => logged(join(home, `chan-${slot}.log`)).map(m => m.params?.content).filter(c => typeof c === 'string')
    /** What the owner was handed with `words` in it. */
    const heard = async (words: string): Promise<string> => {
      await until(() => inside(god).some(b => b.includes(words)), 20_000, `"${words}" to reach the owner`)
        .catch(async e => { throw new Error(`${(e as Error).message}; it got ${JSON.stringify(inside(god).slice(-3))}; it waits: ${door.delivery.waitReason(god)}; the queue ${JSON.stringify(await got(god))}; the record:\n${logs.filter(l => /entrega/.test(l)).slice(-15).join('\n')}`) })
      return inside(god).findLast(b => b.includes(words))!
    }
    /** The speech of the conversation that says `words`. */
    const speech = (id: string, words: string) => issuePane(id).locator('.ch-pane .ch-msg').filter({ hasText: words }).last()

    // ---- the home: a channel, an issue in it and one with none, both run by "god" -------------------------------------------------
    const made = await ch.create(USER, { name: 'seletor-de-guia' })
    assert.ok(made.ok)
    const room = made.channel.id
    for (const who of [god, kai]) assert.ok((await ch.join(USER, room, who)).ok)
    for (const name of ['tether-geral', 'vitrine']) assert.ok((await ch.create(USER, { name })).ok)
    const A = await mk('Seletor de nova guia', { channel: room })
    const B = await mk('Trocar o ícone da prancheta', {})
    await verbAs(god, 'plan', { issue: A, outline: [
      'Barra lateral com os tipos', '  Clicar no tipo escreve o prefixo', '  Sete tipos com ícone e nome', '  Trilho de ícones na guia estreita',
      'Paleta com prefixos', '  Digitar o prefixo marca o tipo', '  Setas trocam de tipo',
      'Sugestões pelo uso', '  Contar o que você mais abre', '  Três sugestões no alto',
    ].join('\n') })
    const planned = (text: string): string => a0.plan.find(p => p.text === text)!.id
    let a0 = await doc(A)
    const p1 = planned('Contar o que você mais abre')
    await verbAs(god, 'item', { issue: A, ids: [planned('Clicar no tipo escreve o prefixo'), planned('Sete tipos com ícone e nome')], state: 'done' })
    await verbAs(god, 'item', { issue: A, ids: [planned('Trilho de ícones na guia estreita')], state: 'blocked', why: 'espera a sua resposta sobre a guia estreita', hold: { reason: 'espera a sua resposta sobre a guia estreita', plan: 'sigo com o que você disser', wait: { date: true }, review: '1d' } })
    await verbAs(god, 'item', { issue: A, ids: [p1], state: 'doing' })
    for (const [text, milestone, check] of [
      ['Estudo com as três propostas', 'Barra lateral com os tipos', 'Abra o estudo e compare as três.'],
      ['Barra lateral com os sete tipos', 'Barra lateral com os tipos', 'Ctrl+T numa guia larga. Clique em cada tipo: a lista muda e o prefixo aparece no campo.'],
      ['Paleta que abre qualquer coisa pelo prefixo', 'Paleta com prefixos', 'Digite > no campo.'],
      ['Três sugestões no alto, pelo que você mais abre', 'Sugestões pelo uso', 'Abra o + depois de usar um dia.'],
    ] as const) await verbAs(god, 'item', { issue: A, add: { section: 'deliverables', text, passlist: [check], milestone: planned(milestone) } })
    // Three questions already answered, then the two this test talks about.
    for (const question of ['Ícones do tether ou do Phosphor?', 'A paleta abre com Ctrl+K?', 'Mostrar os atalhos sempre?']) await verbAs(god, 'ask', { issue: A, question })
    a0 = await doc(A)
    for (const [i, answer] of ['os do tether', 'sim', 'só no tipo marcado'].entries()) await req('issues', 'resolve', { issue: A, item: a0.questions[i]!.id, answer })
    for (const [i, act] of (['approve', undefined] as const).entries()) {
      for (const c of a0.deliverables[i]!.passlist) await verbAs(god, 'pass', { issue: A, check: c.id })
      await verbAs(god, 'deliver', { issue: A, item: a0.deliverables[i]!.id })
      if (act !== undefined) await req('issues', act, { issue: A, items: [a0.deliverables[i]!.id] })
    }
    await verbAs(god, 'ask', { issue: A, question: 'Na guia estreita: barra inteira ou só ícones?', detail: 'A barra com nomes come 160 px. Na mesa de três colunas sobra pouco para a lista.', suggestion: 'Eu iria de ícones, com o prefixo embaixo de cada um.' })
    await verbAs(god, 'ask', { issue: A, question: 'O “Hoje” continua no alto da lista?', detail: 'Com a barra lateral, ele pode virar um tipo entre os outros.', suggestion: 'Deixaria no alto: é o que você mais abre.' })
    await verbAs(god, 'ask', { issue: B, question: 'Qual ícone vale no tema claro?', detail: 'O de hoje some no tema claro.', suggestion: 'Eu usaria o de contorno.' })
    for (const text of ['Reiniciar o tether para pegar a barra nova', 'Mostrar a paleta para a equipe na quinta']) await req('issues', 'item', { issue: A, add: { section: 'yours', text } })
    a0 = await doc(A)
    const [q1, q2] = ['Na guia estreita: barra inteira ou só ícones?', 'O “Hoje” continua no alto da lista?'].map(t => a0.questions.find(q => q.text === t)!.id) as [string, string]
    for (const [who, body] of [
      [god, 'Marcos no lugar: a barra, a paleta e as sugestões pelo uso. A barra já está pronta para você conferir.'],
      [USER, 'gostei da barra. C é muito prático pra quem usa teclado, B é organizado pra quem usa mouse. quero os dois'],
      [god, 'Os dois viram a mesma coisa: digitar o prefixo marca o tipo na barra, e clicar no tipo escreve o prefixo. Pus na issue.'],
      [kai, 'Conferi a barra no tema claro. Está boa.'],
    ] as const) {
      assert.ok((await ch.say(who, room, { body })).ok)
      if (who !== god) await heard(body)
    }
    const desk = await page.evaluate(() => window.__tether.createDesk('after'))
    await page.evaluate(id => window.__tether.switchDesk(id), desk)
    await page.waitForFunction(d => window.__tether.activeDesk() === d, desk)
    await size(1500, 900)
    await show(A)

    // ================= 5. the captures (the box with its citation last: the steps below go on from a turned tab) =========================
    console.log('captures')
    const shoot = async (what: string, ready: () => Promise<void>, after?: () => Promise<void>): Promise<void> => {
      for (const [kind, w] of [['wide', 1500], ['narrow', 620]] as const) {
        await size(w, 900)
        for (const scheme of ['dark', 'light'] as const) {
          await setTheme(scheme)
          await ready()
          await sleep(250)
          await page.screenshot({ path: join(SHOTS, `talk-${what}-${kind}-${scheme}.png`) })
          await after?.()
        }
      }
      await size(1500, 900)
    }
    const closeMenu = async (): Promise<void> => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('ctx-menu')) }
    const unhovered = async (): Promise<void> => { await page.mouse.move(5, 5) }
    await shoot('issue', async () => { await issuePane(A).evaluate(e => { (e as unknown as { scrollTop: number }).scrollTop = 0 }); await unhovered() })
    await shoot('question', () => reach(A, q1))
    await shoot('plan', () => reach(A, p1))

    // ================= 1. the title and an item ===========================================================================================
    console.log('step 1')
    await discuss(A)
    await cited(A, issueUrl(A), titles[A]!, '')
    assert.equal(await issuePane(A).locator('.ch-strip').count(), 0, 'the issue is in the header of its tab: the channel inside it does not show it again')
    await send(A, room, issueUrl(A), 'por onde a gente começa')
    await speech(A, 'por onde a gente começa').locator('.is-cite').waitFor() // the plain button is the address alone, until the issue is read
    assert.match(await speech(A, 'por onde a gente começa').locator('.is-cite .is-cite-ti').innerText(), /Seletor de nova guia/)
    await heard('por onde a gente começa')
    await discuss(A, p1)
    await cited(A, issueUrl(A, p1), 'Contar o que você mais abre', 'plano')
    await send(A, room, issueUrl(A, p1), 'conta por semana')
    assert.equal((await heard('conta por semana')).includes('issues_resolve'), false, 'only about an open question')
    assert.match(await speech(A, 'conta por semana').locator('.is-cit .is-cit-q').innerText(), /Contar o que você mais abre/)
    assert.match(await speech(A, 'conta por semana').locator('.is-cit .is-cit-pt').innerText(), /plano/i)
    assert.match(await speech(A, 'conta por semana').locator('.is-cit .is-cit-ti').innerText(), /Seletor de nova guia/)
    assert.equal(await speech(A, 'conta por semana').locator('.is-quote-do').count(), 0, 'a plan item is not resolved from the conversation')

    // ================= 2. a question closed by talking =====================================================================================
    console.log('step 2')
    await discuss(A, q1)
    await cited(A, issueUrl(A, q1), 'Na guia estreita: barra inteira ou só ícones?', 'precisa de você')
    await shoot('box', async () => { await issuePane(A).locator('.ch-reply.quote').waitFor(); await unhovered() })
    await send(A, room, issueUrl(A, q1), 'só ícones, com o prefixo embaixo')
    const told = await heard('só ícones, com o prefixo embaixo')
    assert.ok(told.includes(issueUrl(A, q1)), 'a free owner gets the address of the question with her words')
    assert.match(told, new RegExp(`issues_resolve .*item "${q1}"`), 'the owner is told that closing it is its own act')
    const act = speech(A, 'só ícones, com o prefixo embaixo').locator('.is-quote-do')
    assert.equal((await act.innerText()).trim(), 'Marcar como resolvida')
    await act.click()
    await speech(A, 'só ícones, com o prefixo embaixo').locator('.is-quote-done').waitFor()
    assert.equal((await speech(A, 'só ícones, com o prefixo embaixo').locator('.is-quote-done').innerText()).trim(), 'resolvida')
    assert.equal((await doc(A)).questions.find(q => q.id === q1)!.state, 'resolved')

    // What she left written in the issue's field is the answer; the field has nothing more to ask and goes.
    await toIssue(A)
    await reach(A, q2)
    assert.equal(await row(A, q2).locator('.is-in').count(), 0, 'only "Resolver" until she asks for more')
    await row(A, q2).locator('[data-act="resolve"]').click()
    await row(A, q2).locator('.is-in').fill('fica no alto')
    await discuss(A, q2)
    await cited(A, issueUrl(A, q2), 'O “Hoje” continua no alto da lista?', 'precisa de você')
    await send(A, room, issueUrl(A, q2), 'fechamos assim')
    await speech(A, 'fechamos assim').locator('.is-quote-do').waitFor()
    await shoot('speech-open', unhovered)
    await speech(A, 'fechamos assim').locator('.is-quote-do').click()
    await speech(A, 'fechamos assim').locator('.is-quote-done').waitFor()
    assert.equal((await speech(A, 'fechamos assim').locator('.is-quote-done').innerText()).trim(), 'resolvida: fica no alto')
    await shoot('speech-done', unhovered)
    await heard('fechamos assim')
    await toIssue(A)
    await until(async () => /5 respondidas.*O “Hoje” continua no alto da lista\? fica no alto/s.test((await issuePane(A).innerText()).replace(/\s+/g, ' ')), 10_000, 'the issue to show both answered, the last with its answer')
    assert.equal(await issuePane(A).locator('.is-in').count(), 0, 'no field left open')

    await show(B)

    // ================= 3. no channel yet ===================================================================================================
    console.log('step 3')
    const qb = (await doc(B)).questions[0]!.id
    const askWhere = async (): Promise<void> => { await discuss(B, qb); await page.waitForSelector('#ctx-menu li') }
    await shoot('no-channel', askWhere, closeMenu)
    await askWhere()
    assert.equal((await page.locator('#ctx-menu li.hd').first().innerText()).trim(), 'Esta issue ainda não tem canal. Onde vocês conversam?')
    assert.match((await page.locator(`#ctx-menu li[data-row-id="issues.talk-in:${room}"]`).innerText()).replace(/\s+/g, ' '), /#seletor-de-guia.*1 issue/)
    await page.locator('#ctx-menu li[data-row-id="issues.talk-create"]').click()
    await cited(B, issueUrl(B, qb), 'Qual ícone vale no tema claro?', 'precisa de você')
    const roomB = (await doc(B)).summary.channel!
    assert.ok(ch.store.get(roomB)!.name.startsWith('issue-'), 'a channel named after the issue')
    await send(B, roomB, issueUrl(B, qb), 'o de contorno')
    await heard('o de contorno')
    await verbAs(god, 'resolve', { issue: B, item: qb, answer: 'o de contorno, 1,5 px' })
    await until(async () => (await speech(B, 'o de contorno').locator('.is-quote-done').innerText().catch(() => '')).trim() === 'resolvida: o de contorno, 1,5 px', 15_000, 'the citation to show what the owner closed it with')

    // ================= 4. straight to an agent =============================================================================================
    console.log('step 4')
    await show(A)
    await toIssue(A)
    const where = async (): Promise<void> => {
      await reach(A, p1)
      await row(A, p1).locator('.is-ia > [data-do="issues.discuss-other"]').click()
      await page.waitForSelector('#ctx-menu li')
    }
    await shoot('menu', where, closeMenu)
    await where()
    const lit = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('#ctx-menu li[role^=menuitem]')].filter((l: any) => getComputedStyle(l).backgroundColor !== 'rgba(0, 0, 0, 0)').map((l: any) => l.dataset.rowId))
    assert.equal((await lit()).length, 1, 'one lit row, wherever the pointer rests')
    await page.locator(`#ctx-menu li[data-row-id="issues.discuss-agent:${kai}"]`).hover()
    assert.deepEqual(await lit(), [`issues.discuss-agent:${kai}`], 'and it goes with the pointer')
    const agents = await page.locator('#ctx-menu li[data-row-id^="issues.discuss-agent:"]').allInnerTexts()
    assert.match(agents[0]!.replace(/\s+/g, ' '), /god.*dono/, 'who runs the issue first')
    await closeMenu()

    // ================= 6. an owner at work ===================================================================================================
    console.log('step 6')
    const C = await mk('Contar as aberturas', { channel: room, owner: kai })
    await verbAs(kai, 'ask', { issue: C, question: 'Conto por dia ou por semana?' })
    const qc = (await doc(C)).questions[0]!.id
    report(kai, 'start')
    await until(() => api.slots.get(kai)?.turn === 'busy', 10_000, 'the owner to be at work')
    await api.slots.setHeld(kai, { ext: FOR_AGENTS_ID, by: god })
    await show(C)
    for (const words of ['primeira enquanto trabalha', 'segunda enquanto trabalha']) {
      await discuss(C, qc)
      await cited(C, issueUrl(C, qc), 'Conto por dia ou por semana?', 'precisa de você', /kai/)
      await send(C, room, issueUrl(C, qc), words)
    }
    assert.equal(await issuePane(C).locator('.ch-strip-t').innerText(), `#${numbers[A]} ${titles[A]}`, 'another issue of the channel still shows')
    const piled = (await got(kai)).filter(m => m.room === 'seletor-de-guia')
    assert.equal(piled.filter(m => /falas? novas?/.test(m.body)).length, 1, `what she said meanwhile is one notice: ${JSON.stringify(piled)}`)
    assert.ok(piled.at(-1)!.body.startsWith('#seletor-de-guia: '), 'and it names the channel')
    const named = `Nelas há pergunta aberta da sua issue: #${(await doc(C)).summary.number} ${qc}.`
    assert.ok(piled.at(-1)!.body.includes(named), `and the question she cited, once: ${piled.at(-1)!.body}`)
    assert.equal(typed(kai), '', 'nothing is typed over its turn')
    await until(() => { report(kai, 'done'); return typed(kai).includes('#seletor-de-guia: ') && typed(kai).includes(named) }, 30_000, 'the notice, with the question, to reach the owner when its turn ends')

    // ================= 7. the owner answers while she writes =================================================================================
    console.log('step 7')
    const asked = 'O que a lista mostra antes de você digitar?'
    await verbAs(god, 'ask', { issue: A, question: asked, detail: 'Com o campo vazio a lista precisa começar por alguma coisa.', options: [
      'As três sugestões pelo uso no alto e, embaixo delas, os sete tipos com o ícone e o nome de cada um',
      'Só o que você abriu por último, em ordem de data, com a mesa onde cada guia está agora',
      'Nada além do campo: a lista aparece quando a primeira letra é digitada',
    ] })
    await verbAs(god, 'ask', { issue: A, question: 'A lista guarda o último tipo usado?' })
    const [q3, q4] = (await doc(A)).questions.slice(-2).map(q => q.id) as [string, string]
    const hers = 'Começa pelas três sugestões, mas sem repetir embaixo o que já está em cima. Se eu ainda não usei nada, mostra os tipos e pronto: lista vazia parece defeito.'
    const his = [
      'Fechei com as três sugestões pelo uso no alto da lista e, logo abaixo, os sete tipos com o ícone e o nome de cada um, na mesma ordem da barra lateral.',
      'A contagem é por semana, e o que ficou trinta dias sem abrir sai das sugestões sozinho, sem aviso.',
      'Na guia estreita entram só duas sugestões, para o campo e os tipos caberem sem rolar.',
      'Quando ainda não há uso para contar, as três linhas do alto mostram o navegador, o terminal e a nota.',
    ].join('\n')
    /** The questions that wait on the screen, from the top. */
    const waiting = (): Promise<string[]> => issuePane(A).locator('[data-k="question"]:is([data-st="open"], [data-st="taken"])').evaluateAll(all => all.map((e: any) => e.dataset.id))
    await show(A)
    await toIssue(A)
    await reach(A, q3)
    await row(A, q4).waitFor()
    assert.deepEqual(await waiting(), [q3, q4])
    await row(A, q3).locator('[data-act="resolve"]').click()
    const field = row(A, q3).locator('.is-in')
    await field.fill(hers)
    await verbAs(god, 'resolve', { issue: A, item: q3, answer: his })
    await row(A, q3).locator('.is-tl').waitFor()
    assert.equal((await row(A, q3).locator('.is-tl').innerText()).trim(), 'respondida por tether-god enquanto você escrevia')
    assert.deepEqual(await waiting(), [q3, q4], 'the question stays where it was')
    assert.equal(await field.inputValue(), hers, 'her text is whole')
    const answer = row(A, q3).locator('.is-an')
    assert.equal(await answer.count(), 1)
    assert.equal((await answer.evaluate((e: any) => e.textContent)), his)
    assert.equal((await issuePane(A).evaluate((e: any) => e.textContent as string)).split('Fechei com as três sugestões').length - 1, 1, 'his answer is on the page once')
    assert.deepEqual(await row(A, q3).locator('.is-fd button:visible').allInnerTexts(), ['Responder assim mesmo', 'Conversar', 'Descartar'], 'the options are no longer offered')
    await field.press('Escape')
    assert.equal(await field.evaluate(e => e === document.activeElement), false, 'Esc takes the focus out')
    assert.equal(await field.inputValue(), hers, 'and leaves her text')
    await shoot('answered-over', async () => {
      await row(A, q3).evaluate((e: any) => e.scrollIntoView({ block: 'center' }))
      await unhovered()
      await row(A, q3).locator('.is-vt').waitFor({ state: 'visible' })
      assert.equal((await row(A, q3).locator('.is-vt').innerText()).trim(), 'ver tudo')
      assert.ok(await answer.evaluate((e: any) => e.scrollHeight > e.clientHeight + 1), 'his answer is folded')
      assert.ok(await field.evaluate((e: any) => e.scrollHeight <= e.clientHeight + 1), 'her text shows whole, with nothing to scroll')
      assert.equal(await field.inputValue(), hers)
    })
    const before = inside(god).length
    await row(A, q3).locator('[data-fa="submit"]').click()
    await until(async () => { const q = (await doc(A)).questions.find(x => x.id === q3)!; return q.state === 'resolved' && q.answer === hers && q.resolvedBy === USER }, 15_000, 'her answer to take the place of his')
    await field.waitFor({ state: 'detached' })
    assert.deepEqual(await waiting(), [q4], 'the question is answered')
    const toldAgain = await heard('respondeu de novo a pergunta')
    assert.ok(toldAgain.includes(asked) && toldAgain.includes('Começa pelas três sugestões'), `the notice says the question and her answer: ${toldAgain}`)
    await sleep(2_000) // a second notice, if there were one, has the time to come
    assert.equal(inside(god).slice(before).filter(b => b.includes(asked)).length, 1, `one notice: ${JSON.stringify(inside(god).slice(before))}`)
    assert.deepEqual((await got(god)).filter(m => m.body.includes(asked)), [], 'and none waits')

    // ---- nothing broke on the page ----
    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    assert.deepEqual(bad, [], `no error in the page: ${bad.join('\n')}`)
  } finally {
    await close()
  }
})

const ASK_SHOTS = process.env.ASK_SHOTS

describe('the box at the foot of the agent\'s tab', { timeout: 240_000 }, () => {
  let w: Awaited<ReturnType<typeof openWorld>>
  let issue = '', question = '', issueDesk = '', loose = ''
  /** The terminal's height with no box under it. */
  let full = 0

  before(async () => {
    w = await openWorld()
    loose = await w.agent('solto', null)
    issue = (await w.verbAs(w.god, 'create', { title: 'Seletor de nova guia' })).issue as string
    await w.verbAs(w.god, 'ask', { issue, question: 'Na guia estreita: barra inteira ou só ícones?' })
    question = (await w.doc(issue)).questions[0]!.id
    issueDesk = await w.page.evaluate(() => window.__tether.createDesk('after'))
    await w.size(1500, 900)
    await front(w.kai)
    full = await terminalHeight()
  }, { timeout: 180_000 })

  // Each test starts with no box and nothing kept, whatever the one before left: a sent text drops the draft.
  afterEach(async () => {
    if (w === undefined) return
    if ((await w.page.locator('#ctx-menu, dialog.picker[open]').count()) > 0) await w.page.keyboard.press('Escape').catch(() => {})
    await w.size(1500, 900).catch(() => {})
    await w.setTheme('dark').catch(() => {})
    if (!kept) return
    await discuss(w.kai)
    await field().fill('limpa')
    await field().press('Enter')
    await w.page.locator('.panel-foot').waitFor({ state: 'detached' })
    kept = false
  })

  after(async () => { await w?.close() })

  // ---- helpers ---------------------------------------------------------------------------------------------------------------------
  const panel = (slot: string) => w.page.locator(`.panel[data-slot-id="${slot}"]`)
  const box = () => panel(w.kai).locator('.panel-foot .is-ask')
  const field = () => box().locator('.is-ask-in')
  const terminalHeight = async (): Promise<number> => (await panel(w.kai).locator('.panel-term').boundingBox())!.height
  const fieldHeight = async (): Promise<number> => (await field().boundingBox())!.height
  /** Where the keyboard is: 'field', 'terminal' (kai's), or what else holds it. */
  const keyboard = (): Promise<string> => w.page.evaluate(id => {
    const a = document.activeElement
    if (!a?.closest(`.panel[data-slot-id="${id}"]`)) return `elsewhere: ${a?.tagName} ${a?.className}`
    return a.classList.contains('is-ask-in') ? 'field' : a.closest('.panel-term') ? 'terminal' : `in the pane: ${a.tagName} ${a.className}`
  }, w.kai)
  const keyboardIn = async (where: 'field' | 'terminal'): Promise<void> => {
    await w.until(async () => (await keyboard()) === where, 8_000, `the keyboard in the ${where}`)
      .catch(async e => { throw new Error(`${(e as Error).message}; it is ${await keyboard()}`) })
  }
  const front = async (slot: string): Promise<void> => {
    await w.page.evaluate(() => window.__tether.switchDesk('desk-1'))
    await w.page.locator(`.tether-tab[data-slot="${slot}"]`).click()
    await panel(slot).locator('.panel-term').waitFor({ state: 'visible' })
  }
  /** The issue's tab, on its own desk, with the question in sight. */
  const showIssue = async (): Promise<void> => {
    await w.page.evaluate(d => window.__tether.switchDesk(d), issueDesk)
    await w.follow(`tether://issue/${issue}`)
    await w.page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), issue)
    await w.page.evaluate(i => window.__tether.activatePanel(`issue:${i}`), issue)
    await w.page.locator(`.is-pane [data-id="${question}"]`).first().waitFor({ state: 'visible' })
  }
  /** "Discutir com outro canal ou agente" of the question, then the agent's row. */
  const discuss = async (agent: string): Promise<void> => {
    await showIssue()
    const row = w.page.locator(`.is-pane [data-id="${question}"]`).first()
    await row.hover()
    await row.locator('.is-ia > [data-do="issues.discuss-other"]').click()
    await w.page.locator(`#ctx-menu li[data-row-id="issues.discuss-agent:${agent}"]`).click()
  }
  const open = async (): Promise<void> => {
    await discuss(w.kai)
    await box().waitFor({ state: 'visible' })
    await keyboardIn('field')
  }
  /** A box or a text of the last test may still be kept for kai. */
  let kept = false

  // ---- the tests -------------------------------------------------------------------------------------------------------------------
  test('choosing the agent brings its tab, with the terminal above the box and the keyboard in the field', async () => {
    await discuss(w.kai)
    await box().waitFor({ state: 'visible' })
    await panel(w.kai).locator('.panel-term').waitFor({ state: 'visible' })
    await w.until(async () => (await terminalHeight()) < full - 40, 8_000, 'the terminal to give the box its room')
    assert.equal(await box().locator('.is-cit .is-cit-q').innerText(), 'Na guia estreita: barra inteira ou só ícones?')
    await keyboardIn('field')
    await w.page.keyboard.type('sem clique')
    await w.until(async () => (await field().inputValue()) === 'sem clique', 5_000, 'what she types to land in the field')
    assert.equal(await keyboard(), 'field')
    kept = true
  })

  test('another tab and back keeps the text and the keyboard; the terminal keeps the keyboard it was given', async () => {
    await open()
    kept = true
    await field().fill('fica aqui')
    const away = async (): Promise<void> => {
      await w.page.locator(`.tether-tab[data-slot="${w.god}"]`).click()
      await w.page.evaluate(d => window.__tether.switchDesk(d), issueDesk)
      await w.page.locator('.panel-foot .is-ask').waitFor({ state: 'detached' }) // out of screen the view is taken down
    }
    await away()
    await front(w.kai)
    await box().waitFor({ state: 'visible' })
    assert.equal(await field().inputValue(), 'fica aqui')
    await keyboardIn('field')
    await panel(w.kai).locator('.panel-term').click()
    await keyboardIn('terminal')
    await away()
    await front(w.kai)
    await box().waitFor({ state: 'visible' })
    await keyboardIn('terminal')
  })

  test('the ✕ and Escape take the box and keep what was written', async () => {
    await open()
    kept = true
    await field().fill('meio escrito')
    await box().locator('.is-ask-x').click()
    await w.page.locator('.panel-foot').waitFor({ state: 'detached' })
    await keyboardIn('terminal')
    await open()
    assert.equal(await field().inputValue(), 'meio escrito')
    await w.page.keyboard.press('Escape')
    await w.page.locator('.panel-foot').waitFor({ state: 'detached' })
    await keyboardIn('terminal')
    await open()
    assert.equal(await field().inputValue(), 'meio escrito')
  })

  test('Shift+Enter makes the field taller; Enter sends, and the terminal gets its room and the keyboard back', async () => {
    await open()
    kept = true
    await field().fill('')
    const one = await fieldHeight()
    await w.page.keyboard.type('dá uma olhada')
    await w.page.keyboard.press('Shift+Enter')
    await w.page.keyboard.type('e me diz')
    await w.until(async () => (await fieldHeight()) > one + 8, 5_000, 'the field to grow with the second line')
    await w.until(async () => !(await w.page.evaluate(() => window.__tether.uiToast())), 10_000, 'the notice of the test before to go')
    await w.page.keyboard.press('Enter')
    await w.page.locator('.panel-foot').waitFor({ state: 'detached' })
    kept = false
    await w.until(async () => Math.abs((await terminalHeight()) - full) < 4, 8_000, 'the terminal to have its height back')
    await keyboardIn('terminal')
    await w.until(async () => /^kai recebe/.test((await w.page.evaluate(() => window.__tether.uiToast()))?.text ?? ''), 10_000, 'the notice to say "kai" got it')
    const body = `dá uma olhada\ne me diz\n${issueUrl(issue, question)}`
    await w.until(async () => (await w.got(w.kai)).some(m => m.body === body && m.from.role === 'user'), 20_000, 'her words and the address to reach "kai"')
  })

  test('captures of the box', { skip: ASK_SHOTS ? false : 'ASK_SHOTS names no folder' }, async () => {
    mkdirSync(ASK_SHOTS!, { recursive: true })
    await open()
    kept = true
    await field().fill('Na guia estreita eu iria de ícones,\ncom o prefixo embaixo de cada um.')
    await w.page.mouse.move(5, 5)
    const shot = async (name: string): Promise<void> => { await sleep(300); await w.page.screenshot({ path: join(ASK_SHOTS!, `ask-${name}.png`) }) }
    await w.until(async () => !(await w.page.evaluate(() => window.__tether.uiToast())), 15_000, 'no notice over the box')
    for (const scheme of ['dark', 'light'] as const) { await w.setTheme(scheme); await shot(`wide-${scheme}`) }
    // The window's minimum holds the panes wide: kai's is brought to about 320px by the divider beside it, as she would.
    const width = async (): Promise<number> => (await panel(w.kai).boundingBox())!.width
    const rect = (await panel(w.kai).boundingBox())!
    const sash = await w.page.evaluate(({ left, right }) => [...document.querySelectorAll('.dv-sash')].flatMap((e: any) => {
      const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
      if (r.height <= 100 || !e.contains(document.elementFromPoint(x, y))) return [] // not a vertical divider in sight
      return [{ x, y, grows: Math.abs(x - right) < Math.abs(x - left) ? 1 : -1, off: Math.min(Math.abs(x - left), Math.abs(x - right)) }]
    }).sort((a, b) => a.off - b.off)[0], { left: rect.x, right: rect.x + rect.width })
    assert.ok(sash && sash.off < 24, `a divider beside kai's pane: ${JSON.stringify(sash)}`)
    await w.page.mouse.move(sash.x, sash.y)
    await w.page.mouse.down()
    await w.page.mouse.move(sash.x + sash.grows * (320 - rect.width), sash.y, { steps: 8 })
    await w.page.mouse.up()
    await w.until(async () => Math.abs((await width()) - 320) <= 20, 5_000, 'a pane about 320px wide').catch(() => {})
    const narrow = await width()
    assert.ok(narrow >= 300 && narrow <= 340, `kai's pane is ${narrow}px wide`)
    await box().waitFor({ state: 'visible' })
    // The divider took the keyboard (a terminal's too): a click brings it back, and the captures have the focus border.
    await field().click()
    await keyboardIn('field')
    await w.page.mouse.move(5, 5)
    const fits = await box().evaluate((e: any) => {
      const b = e.querySelector('.is-ask-box').getBoundingClientRect()
      const within = (s: string): boolean => { const r = e.querySelector(s).getBoundingClientRect(); return r.width > 0 && r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom }
      return { overflows: e.scrollWidth > e.clientWidth, send: within('.is-ask-go'), x: within('.is-ask-x') }
    })
    assert.deepEqual(fits, { overflows: false, send: true, x: true }, 'the box fits the narrow pane')
    for (const scheme of ['dark', 'light'] as const) { await w.setTheme(scheme); await shot(`narrow-${scheme}`) }
  })

  test('an agent with no tab still gets the pick box', async () => {
    await discuss(loose)
    await w.page.locator('dialog.picker input').waitFor({ state: 'visible' })
    assert.match(await w.page.locator('dialog.picker').innerText(), /Para solto, citando “Na guia estreita/)
    assert.equal(await w.page.locator('.panel-foot').count(), 0)
    await w.page.locator('dialog.picker input').fill('dá uma olhada')
    await w.page.keyboard.press('Enter')
    await w.until(async () => (await w.got(loose)).some(m => m.body === `dá uma olhada\n${issueUrl(issue, question)}` && m.from.role === 'user'), 20_000, 'her words and the address to reach "solto"')
    await w.until(async () => /solto/.test((await w.page.evaluate(() => window.__tether.uiToast()))?.text ?? ''), 10_000, 'the notice about "solto"')
  })

  test('no error in the page', () => {
    const bad = w.errors.filter(e => !/ResizeObserver loop/.test(e))
    assert.deepEqual(bad, [], bad.join('\n'))
  })
})
