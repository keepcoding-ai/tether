// E2E of the workflows of an issue (delivery 5) on the screen, in the REAL app: a tetherd in this process on a private home and pipe with
// the real for-agents, channels and issues daemon sides, a fake `claude` agent (no LLM: an agent's acts are the CLI run with its slot key),
// the real app on the same pipe, hidden window. Nothing touches the person's tether. Proven here (what only the app shows):
//   1. an agent saves the shared workflow "deploy" (5 rules) and creates "Chamado de deploy" with it: the tab shows the section with the
//      5 rules and the origin line "modelo deploy";
//   2. the link tether://workflow/<id> opens the pad on the workflow's detail (no tab); the person edits the shared "deploy" there (Editar, one rule out, one in, Salvar): the issue's rules do not change and its
//      origin line is the same;
//   3. the person edits the issue's rules (⋯ Editar o workflow, Salvar): the owner gets ONE notice to reread, its read has the new rules,
//      the origin line says "Mudou aqui: ..."; the header's ⋯ "Escrever o workflow" opens the field on an issue with no rules;
//   4. a second shared workflow applied to that issue: the Trocar/Juntar question; Juntar adds only the missing rule; the origin names both;
//   5. the owner records a deviation with why: the row says "fez diferente ... Porque: ...";
//   6. "Salvar como compartilhado" from the issue makes a new shared workflow, listed in "Ver todos";
//   7. a channel line with tether://workflow/<id> draws the chip "workflow compartilhado · deploy · 5 regras"; pressing it opens the
//      workflow in the pad ("Ver todos" opens the pad's workflows side); after Apagar the chip says "Esse workflow não existe mais" and an issue that copied it keeps its rules ("deploy, já apagado");
//   8. no error in the page; one memory line (window MB with the workflow tab open and closed), printed and not asserted.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-workflow.test.ts   (one E2E at a time: the build is remade; TETHER_* cleared)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core'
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

declare const window: { __tether: { panelIds(): string[]; activeId(): string | undefined; activatePanel(id: string): void; ext: Record<string, Record<string, any>> }; tether: { request(r: unknown): Promise<any> } }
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

const DEPLOY_RULES = ['Rodar os testes antes', 'Avisar no canal', 'Publicar fora do horário de pico', 'Conferir a saúde depois', 'Anotar o que mudou']
const REVIEW_RULES = ['Rodar os testes antes', 'Pedir revisão de outra pessoa', 'Conferir a saúde depois']

test('issue workflows: the section and its origin, a shared edit that does not reach the issue, one notice, Trocar/Juntar, deviation, save as shared, the channel chip and Apagar', { timeout: 900_000 }, async () => {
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
      env.OPEN_STREAM = '1'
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
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function').catch(async (e: unknown) => {
      const seen = await page.evaluate(() => Object.keys(window.__tether.ext ?? {}).map(k => `${k}:${Object.keys((window.__tether.ext as Record<string, object>)[k]!).join('|')}`)).catch(() => ['(page unreadable)'])
      throw new Error(`the extensions' test hooks never appeared (hooks seen: ${seen.join(', ') || 'none'}; page errors: ${errors.join(' // ') || 'none'}); next step: read the first page error. ${String(e)}`)
    })
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), dona)
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w?.unmaximize(); w?.setContentSize(1500, 800) })

    // ---- helpers -------------------------------------------------------------------------------------------------------------------
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string | (() => string)): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${typeof what === 'function' ? what() : what}`); await sleep(120) }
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
    /** Saves a shared workflow as the agent and answers its id (read from the link the daemon's answer carries). */
    const saveShared = async (text: string): Promise<string> => {
      const out = await asDona('workflow', { op: 'save', text })
      const id = /tether:\/\/workflow\/(w_[^"\s\\]+)/.exec(JSON.stringify(out))?.[1]
      if (id === undefined) throw new Error(`workflow save as dona did not carry the workflow link; answer ${JSON.stringify(out).slice(0, 400)}; look at the verb's answer shape (extensions/issues/daemon/ops.ts, op save)`)
      return id
    }
    const sharedText = (name: string, line: string, rules: string[]): string => [`# ${name}`, line, ...rules.map(r => `- ${r}`)].join('\n')
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const openIssue = async (id: string): Promise<void> => { await follow(`tether://issue/${id}`); await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), id) }
    const activate = (paneId: string): Promise<void> => page.evaluate(id => window.__tether.activatePanel(id), paneId)
    const pane = (title: string): Locator => page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: title }) }).first()
    const wfPane = (id: string): Locator => page.locator(`.sw-pane[data-workflow="${id}"]`)
    const padView = (): Promise<any> => page.evaluate(() => window.__tether.ext.issues!.issuesPad!())
    /** The link, the chip and "Ver todos" open the pad (its own detail), never a tab: the pad is the way, the tab only where the pad cannot be made. */
    const openedInPad = async (id: string): Promise<void> => {
      await until(async () => (await padView())?.detail?.id === id, 15_000, `the pad to show the workflow ${id} as its detail`)
      assert.equal((await padView()).detail.kind, 'workflow')
      assert.equal(await page.evaluate(i => window.__tether.panelIds().includes(`workflow:${i}`), id), false, 'no workflow tab was opened for it')
    }
    const rulesOnScreen =(p: Locator): Promise<string[]> => p.locator('.wf .wf-it[data-k="rule"] .is-ti').allInnerTexts().then(a => a.map(t => t.trim()))
    const originOf = async (p: Locator): Promise<string> => (await p.locator('.wf .is-wf-from').innerText()).replace(/\s+/g, ' ').trim()
    const rulesOfRead = async (number: number): Promise<string[]> => {
      const read = await asDona('read', { issue: number, all: true })
      if (!Array.isArray(read.workflow)) throw new Error(`read --all as dona carried no workflow list; keys ${Object.keys(read).join(',')}`)
      return (read.workflow as { text: string }[]).map(r => r.text)
    }
    /** What reached the stand-in: the MCP channel stream it opened (where the tether's notices arrive), and what was typed into its pane. */
    const echoed = (): string => ['chan', 'echo'].map(k => { const f = join(home, `${k}-${dona}.log`); return existsSync(f) ? readFileSync(f, 'utf8') : '' }).join('\n')
    const noticesToReread = (): number => (echoed().match(/releia o workflow/g) ?? []).length
    /** Presses a row of a ⋯ menu (the bar's more button of `scope`): the row may sit in a submenu opened by hovering it. */
    const pressRow = async (scope: Locator, rowId: string): Promise<void> => {
      await scope.locator('.ab-more').first().click()
      await page.waitForSelector('#ctx-menu li')
      const row = page.locator(`#ctx-menu li[data-row-id="${rowId}"]`)
      if ((await row.count()) > 0 && !(await row.first().isVisible())) {
        // The submenu that holds the row opens SUBMENU_SHOW_DELAY after the hover: hover that one and wait, as a person would.
        await page.locator('#ctx-menu > li.sub', { has: page.locator(`li[data-row-id="${rowId}"]`) }).first().hover()
        await row.first().waitFor({ state: 'visible', timeout: 5_000 })
      }
      if ((await row.count()) === 0) throw new Error(`the ⋯ menu has no row ${rowId}; rows seen: ${(await page.locator('#ctx-menu li[data-row-id]').evaluateAll(es => es.map(e => (e as any).dataset.rowId))).join(', ')}`)
      await row.first().click()
    }
    /** In the picker: types a filter and presses the item with that label. */
    const pick = async (filter: string | undefined, label: string | RegExp): Promise<void> => {
      const input = page.locator('.picker input[role="combobox"]')
      await input.waitFor()
      if (filter !== undefined) await input.fill(filter)
      await page.locator('.picker .pk-item', { hasText: label }).first().click()
    }
    const metrics = (): Promise<{ mb: number; renderer: number }> => app!.evaluate(({ app }) => {
      const ms = app.getAppMetrics()
      return { mb: Math.round(ms.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024), renderer: Math.round(ms.filter(p => p.type === 'Tab').reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024) }
    })
    /** Diagnosis of the memory line: per process (type, pid, workingSet, private) and the window's own counters after a double GC. */
    const cdp = await page.context().newCDPSession(page)
    const deep = async (label: string): Promise<void> => {
      await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage')
      const m = Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map(x => [x.name, x.value]))
      const dom = (await cdp.send('Memory.getDOMCounters')) as { documents: number; nodes: number; jsEventListeners: number }
      const procs = await app!.evaluate(({ app }) => app.getAppMetrics().map(p => `${p.type}#${p.pid}:ws${Math.round(p.memory.workingSetSize / 1024)}/pv${Math.round((p.memory.privateBytes ?? 0) / 1024)}`))
      console.log(`MEMDIAG ${label} heapUsedMB=${Math.round(m.JSHeapUsedSize! / 1048576 * 10) / 10} nodes=${dom.nodes} listeners=${dom.jsEventListeners} documents=${dom.documents} | ${procs.join(' ')}`)
    }
    await cdp.send('Performance.enable')
    const ensureOpen = async (p: Locator): Promise<void> => {
      await p.locator('.wf').waitFor()
      if ((await p.locator('.wf .wf-it').count()) === 0) await p.locator('.wf [data-wf="head"]').click()
    }

    // ---- 1. the agent saves "deploy" and creates the issue with it ----------------------------------------------------------------
    const deployId = await saveShared(sharedText('deploy', 'Como publicar uma versão.', DEPLOY_RULES))
    const made = await asDona('create', { title: 'Chamado de deploy', plan: 'preparar\npublicar', workflow: 'deploy' })
    await openIssue(made.issue)
    const p = pane('Chamado de deploy')
    await ensureOpen(p)
    await until(async () => (await rulesOnScreen(p)).length === 5, 15_000, 'the section to show the 5 rules')
    assert.deepEqual(await rulesOnScreen(p), DEPLOY_RULES, 'the rules are the shared ones, in order')
    const origin1 = await originOf(p)
    assert.match(origin1, /^modelo deploy\b/, `the origin line names the model: ${origin1}`)
    assert.doesNotMatch(origin1, /Mudou aqui/, `no change yet: ${origin1}`)

    // ---- 2. the person edits the shared "deploy" in its tab: the issue does not change ---------------------------------------------
    await follow(`tether://workflow/${deployId}`)
    await openedInPad(deployId)
    const sw = wfPane(deployId)
    await until(async () => (await sw.locator('.sw-rule').count()) === 5, 15_000, 'the workflow detail to list 5 rules')
    await sw.locator('.ab-act[data-id="issues.swf-edit"]').click()
    const field = sw.locator('textarea.sw-in')
    await field.waitFor()
    const NEW_RULE = 'Fazer rollback se falhar'
    const edited = (await field.inputValue()).split('\n').filter(l => !l.includes('Anotar o que mudou')).concat(`- ${NEW_RULE}`).join('\n')
    await field.fill(edited)
    await sw.locator('.ab-act[data-id="issues.swf-save"]').click()
    await until(async () => (await sw.locator('.sw-rule').allInnerTexts()).includes(NEW_RULE), 15_000, 'the saved shared workflow to show the new rule')
    assert.equal(await sw.locator('.sw-rule').count(), 5, 'one out, one in: still 5')
    await activate(`issue:${made.issue}`)
    await sleep(800)
    assert.deepEqual(await rulesOnScreen(p), DEPLOY_RULES, 'the issue keeps the rules it copied')
    assert.deepEqual(await rulesOfRead(made.number), DEPLOY_RULES, 'and so does the owner\'s read')
    assert.equal(await originOf(p), origin1, 'the origin line is as it was')
    assert.equal(noticesToReread(), 0, 'a change of the shared model tells nobody')

    // ---- 3. the person edits the issue's rules: ONE notice, the owner reads the new rules, "Mudou aqui" ------------------------------
    await pressRow(p.locator('.wf'), 'issues.wf-edit')
    const issueField = p.locator('.wf textarea.is-wf-in')
    await issueField.waitFor()
    const ISSUE_RULES = [...DEPLOY_RULES.slice(0, 4), 'Avisar o time depois']
    await issueField.fill(ISSUE_RULES.join('\n'))
    await p.locator('.wf [data-wf="save"]').click()
    await until(async () => (await rulesOnScreen(p)).join('|') === ISSUE_RULES.join('|'), 15_000, 'the section to show the person\'s rules')
    await until(async () => (await rulesOfRead(made.number)).join('|') === ISSUE_RULES.join('|'), 20_000, 'the owner\'s read to bring the new rules')
    await until(() => noticesToReread() >= 1, 30_000, () => `the owner to be told to reread (echo tail: ${echoed().slice(-300)}; door lines: ${logs.filter(l => l.startsWith('door:')).slice(-4).join(' | ').slice(0, 900)})`)
    await sleep(2500)
    assert.equal(noticesToReread(), 1, `ONE notice to reread; the pane got: ${echoed().slice(-600)}`)
    const origin3 = await originOf(p)
    assert.match(origin3, /Mudou aqui: 1 regra a mais, 1 a menos/, `the origin line says what changed here: ${origin3}`)
    // The header's ⋯ writes the rules of an issue that has none.
    const bare = await asDona('create', { title: 'Sem regras ainda', plan: 'um passo' })
    await openIssue(bare.issue)
    const pb = pane('Sem regras ainda')
    assert.equal(await pb.locator('.wf:not([hidden])').count(), 0, 'no section while there are no rules')
    await pressRow(pb, 'issues.wf-write')
    const bareField = pb.locator('.wf textarea.is-wf-in')
    await bareField.waitFor()
    await bareField.fill('Primeira regra\nSegunda regra')
    await pb.locator('.wf [data-wf="save"]').click()
    await until(async () => (await rulesOnScreen(pb)).length === 2, 15_000, 'the written rules to show')
    await activate(`issue:${made.issue}`)

    // ---- 4. a second shared workflow: Trocar / Juntar --------------------------------------------------------------------------------
    const reviewId = await saveShared(sharedText('revisão', 'Antes de entregar.', REVIEW_RULES))
    await pressRow(p, 'issues.wf-apply')
    await pick('revis', 'revisão')
    await page.locator('.picker .pk-item', { hasText: 'Trocar' }).first().waitFor()
    assert.equal(await page.locator('.picker .pk-item', { hasText: 'Juntar' }).count(), 1, 'the question offers Juntar (one rule is missing)')
    await pick(undefined, 'Juntar')
    const MERGED = [...ISSUE_RULES, 'Pedir revisão de outra pessoa']
    await until(async () => (await rulesOnScreen(p)).join('|') === MERGED.join('|'), 15_000, 'Juntar to add only the missing rule')
    assert.deepEqual(await rulesOfRead(made.number), MERGED, 'the owner reads the merged rules')
    const origin4 = await originOf(p)
    assert.ok(/deploy e revisão/.test(origin4), `the origin names both models: ${origin4}`)

    // ---- 5. the owner records a deviation --------------------------------------------------------------------------------------------
    const firstRule = ((await asDona('read', { issue: made.number, all: true })).workflow as { id: string }[])[0]!.id
    await asDona('workflow', { op: 'deviate', issue: made.number, rule: firstRule, text: 'Publiquei sem rodar a suíte inteira', why: 'o hotfix era urgente' })
    const dev = p.locator('.wf .wf-it[data-k="dev"]')
    await dev.first().waitFor()
    const devText = (await dev.first().innerText()).replace(/\s+/g, ' ')
    assert.ok(devText.includes('fez diferente') && devText.includes('Porque: o hotfix era urgente') && devText.includes('Publiquei sem rodar'), `the deviation row: ${devText}`)

    // ---- 6. "Salvar como compartilhado" and "Ver todos" --------------------------------------------------------------------------------
    await pressRow(p.locator('.wf'), 'issues.wf-save')
    await pick(undefined, /Salvar como .Chamado de deploy./)
    await until(async () => ((await asDona('workflow', { op: 'list' })).workflows as { name: string }[]).some(w => w.name === 'Chamado de deploy'), 15_000, 'the new shared workflow to be listed')
    await pressRow(p.locator('.wf'), 'issues.wf-apply-shared')
    await pick(undefined, 'Ver todos')
    await until(async () => { const v = await padView(); return v?.mode === 'list' && v.side === 'workflows' }, 15_000, 'the pad to show its workflows side')
    assert.equal(await page.evaluate(() => window.__tether.panelIds().includes('workflow:all')), false, 'no list tab was opened')
    await page.locator('.ip-wi').first().waitFor()
    const listed = (await page.locator('.ip-wi .ip-wt').allInnerTexts()).map(t => t.trim())
    assert.ok(['deploy', 'revisão', 'Chamado de deploy'].every(n => listed.includes(n)), `"Ver todos" lists them all: ${listed.join(', ')}`)

    // ---- 7. the channel chip, the tab it opens, Apagar -------------------------------------------------------------------------------
    const second = await asDona('create', { title: 'Segundo chamado', plan: 'um passo', workflow: 'deploy' })
    const made7 = await ch.create(USER, { name: 'deploys' })
    assert.ok(made7.ok)
    const hz = made7.channel.id
    assert.ok((await ch.join(USER, hz, dona)).ok)
    assert.ok((await ch.say(dona, hz, { body: `siga o guia tether://workflow/${deployId} nesse chamado` })).ok)
    await page.evaluate(id => window.__tether.ext!.channels!.run('channels.open', { channel: id }), hz)
    const tabPane = page.locator(`.ch-pane[data-channel="${hz}"]:not(.is-pane *)`)
    await tabPane.waitFor()
    await activate(`channel:${hz}`)
    const chip = tabPane.locator(`.is-cit[data-workflow="${deployId}"]`)
    await chip.waitFor()
    const chipText = (await chip.innerText()).replace(/\s+/g, ' ')
    assert.ok(chipText.includes('workflow compartilhado') && chipText.includes('deploy') && chipText.includes('5 regras'), `the chip: ${chipText}`)
    if (process.env.WF_MEM_CONTROL === '1') {
      // Control: same time and same tabs, no workflow gesture.
      await sleep(1000); await deep('CONTROL A'); const a = await metrics()
      await sleep(14_000); await deep('CONTROL B'); const b = await metrics()
      console.log(`MEDIDA CONTROLE: app inteiro ${a.mb} -> ${b.mb} MB`)
      return
    }
    await chip.click()
    await openedInPad(deployId)
    await until(async () => (await wfPane(deployId).locator('.sw-rule').count()) === 5, 15_000, 'the pad detail to list the rules')
    await sleep(1000)
    await deep('WORKFLOW A (pad detail open)')
    const open = await metrics()
    await pressRow(wfPane(deployId), 'issues.swf-remove')
    await page.getByRole('button', { name: /^\s*Apagar/ }).first().click()
    await wfPane(deployId).locator('.sw-gone').waitFor()
    assert.match(await wfPane(deployId).locator('.sw-gone').innerText(), /Esse workflow não existe mais/)
    await activate(`channel:${hz}`)
    await tabPane.locator('.is-cit-gone').waitFor().catch(async (e: unknown) => {
      const seen = await tabPane.locator('[data-workflow], .is-cit-gone').evaluateAll(es => es.map(x => `${(x as any).className}|${(x as any).hidden}|${(x as any).innerText.replace(/\s+/g, ' ').slice(0, 80)}`)).catch(() => ['(unreadable)'])
      throw new Error(`no "workflow gone" chip in the channel tab after Apagar in the pad; chips seen: ${seen.join(' // ') || 'none'}; active ${await page.evaluate(() => window.__tether.activeId())}; ${String(e).slice(0, 80)}`)
    })
    assert.match(await tabPane.locator('.is-cit-gone').first().innerText(), /Esse workflow não existe mais/, 'the chip says the workflow is gone')
    await openIssue(second.issue)
    const p2 = pane('Segundo chamado')
    await ensureOpen(p2)
    await until(async () => (await originOf(p2)).includes('deploy, já apagado'), 15_000, 'the second issue to say its model is gone')
    assert.equal((await rulesOnScreen(p2)).length, 5, 'the issue keeps its copy of the rules')
    assert.deepEqual(await rulesOfRead(second.number), (await rulesOnScreen(p2)), 'and the owner reads the same')

    // ---- 8. memory line: the window with the workflow tab open and closed -----------------------------------------------------------
    /** Leaves the pad's detail the way the person does: the ‹ of the pad bar's trail, back to the list. */
    const leaveDetail = async (): Promise<void> => {
      await page.locator('.pad-crumb-back').first().click()
      await until(async () => (await padView())?.mode !== 'detail', 15_000, 'the ‹ to take the pad out of the detail')
    }
    await leaveDetail()
    await sleep(1500)
    await deep('WORKFLOW B (pad detail left)')
    const closedNow = await metrics()
    // Repeat: open and leave another workflow's detail 5 more times; if the renderer's heap/nodes/listeners climb, it is ours.
    for (let k = 0; k < 5; k++) {
      await follow(`tether://workflow/${reviewId}`)
      await openedInPad(reviewId)
      await until(async () => (await wfPane(reviewId).locator('.sw-rule').count()) > 0, 15_000, 'the review detail to list rules')
      await sleep(500)
      await leaveDetail()
    }
    await sleep(1500)
    await deep('WORKFLOW C (after 5 more open/leave)')
    console.log(`\nMEDIDA (o app escondido): janela com o detalhe do workflow aberto ${open.renderer} MB, depois de sair ${closedNow.renderer} MB; app inteiro ${open.mb} -> ${closedNow.mb} MB\n`)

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
