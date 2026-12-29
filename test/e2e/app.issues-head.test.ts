// E2E of the header of an issue's tab and of its Propriedades, in the REAL app: the "com você" line and where its click lands, the bar
// folded by default with no table in the document, the open table and what a press on each live value does, the open state that comes back
// with the tab, and the short words of a narrow tab. It also saves captures (header and first section) to lay beside the drawing.
//
// A tetherd in this process on a private home and pipe, with the real for-agents, channels and issues daemon sides, a fake `claude` agent
// named tether-god (no LLM), hidden window. Nothing touches the person's tether. The temporary home is left where it is (named at the end).
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issues-head.test.ts   (the build is made here; TETHER_* cleared)
// SHOTS=<dir> changes where the PNGs go (default .tmp/issue-header/shots of the house).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
import { tempHome, uniquePipe, waitUntil } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

declare const window: { __tether: any; tether: { request(r: unknown): Promise<any>; setTheme(s: string): void } }
declare const document: any

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const BIN = join(root, 'bin', 'tether.mjs')
const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const SHOTS = process.env.SHOTS ?? 'C:/atrium/.tmp/issue-header/shots'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

type Theme = 'dark' | 'light'
type Width = 'wide' | 'narrow'
const THEME_WORD: Record<Theme, string> = { dark: 'escuro', light: 'claro' }
const WIDTH_WORD: Record<Width, string> = { wide: 'larga', narrow: 'estreita' }

test('the issue header: what waits, Propriedades folded and open, its live values, the narrow words', { timeout: 600_000 }, async () => {
  mkdirSync(SHOTS, { recursive: true })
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
    const god = (await api.slots.create({ kind: 'claude', cwd: home, name: 'tether-god', desk: 'desk-1' })).slotId
    await waitUntil(() => api.slots.get(god)?.status === 'running' && api.slots.readScreen(god).data.includes('READY'), 30_000, 'tether-god running')
    const ch = await channels.channelsReady()!
    assert.ok(ch, 'the channels of this process are open')

    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    delete env.NODE_TEST_CONTEXT
    const errors: string[] = []
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page: Page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => { errors.push(`pageerror: ${e.stack}`) })
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.waitForSelector('#conn.on', { timeout: 90_000 }) // a busy machine is slow here; nothing of this test is measured by it
    await page.waitForFunction(() => typeof window.__tether.ext?.channels?.run === 'function' && typeof window.__tether.ext?.issues?.issue === 'function')
    await page.waitForFunction(p => window.__tether.panelIds().includes(p), god)

    // ---- helpers -------------------------------------------------------------------------------------------------------------------
    const until = async (cond: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> => {
      const end = Date.now() + ms
      while (!(await cond())) { if (Date.now() > end) throw new Error(`timed out after ${ms} ms waiting for ${what}`); await sleep(100) }
    }
    /** The person's request (the screen's own way). */
    const req = async (name: string, args: unknown): Promise<any> => {
      const r = await page.evaluate(([n, a]) => window.tether.request({ t: 'ext-request', ext: 'issues', name: n, args: a }), [name, args] as const)
      if (r?.result === undefined || r.result?.error !== undefined) throw new Error(`issues ${name} (pessoa): ${JSON.stringify(r).slice(0, 400)}`)
      return r.result
    }
    /** tether-god's verb, through the CLI with its slot's key. */
    const asGod = async (name: string, args: Record<string, unknown>): Promise<any> => {
      const file = join(home, `who-${god}.json`)
      await until(() => existsSync(file), 20_000, 'the stand-in to write who it is')
      const me = JSON.parse(readFileSync(file, 'utf8')) as { id: string; key: string }
      const e: NodeJS.ProcessEnv = { ...process.env }
      for (const k of Object.keys(e)) if (k.startsWith('TETHER_')) delete e[k]
      delete e.NODE_TEST_CONTEXT
      Object.assign(e, { TETHER_HOME: home, TETHER_PIPE: pipe, TETHER_SLOT_ID: me.id, TETHER_SLOT_KEY: me.key })
      return new Promise((res, rej) => {
        execFile(process.execPath, [BIN, 'issues', name, '--json', JSON.stringify(args), '--json'], { env: e, encoding: 'utf8', timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 99) : 0
          const text = (code === 0 ? stdout : stderr).trim()
          let data: any
          try { data = JSON.parse(text) } catch { rej(new Error(`issues ${name} (tether-god): exit ${code}, not JSON: ${text.slice(0, 400)}`)); return }
          if (code !== 0 || data.error !== undefined) rej(new Error(`issues ${name} (tether-god) refused: ${JSON.stringify(data).slice(0, 400)}`))
          else res(data)
        })
      })
    }
    const follow = async (url: string): Promise<void> => { await app!.evaluate(({ app }, u) => { app.emit('second-instance', {}, [process.execPath, u], process.cwd()) }, url) }
    const read = (issue: string): Promise<any> => req('read', { issue })
    const idOf = (r: any): string => r?.issue ?? r?.summary?.id ?? r?.data?.issue ?? r?.data?.summary?.id ?? r?.id
    const theme = async (t: Theme): Promise<void> => {
      await page.evaluate(sc => window.tether.setTheme(sc), t)
      await page.waitForFunction(sc => document.documentElement.dataset.theme === sc, t)
      await page.mouse.move(2, 2)
      await sleep(400)
    }
    const size = async (w: Width): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, wide) => { const win = BrowserWindow.getAllWindows()[0]; win?.unmaximize(); win?.setContentSize(wide ? 1600 : 420, 900) }, w === 'wide')
      await sleep(700)
    }
    /** The issue's header and its first section (what E1 draws), cut from the window. */
    const shot = async (form: string, t: Theme, w: Width, state: 'fechada' | 'aberta', pane: Locator, untilEl: string): Promise<void> => {
      const name = `${form}-${THEME_WORD[t]}-${WIDTH_WORD[w]}-${state}`
      const clip = await pane.evaluate((p: any, sel: string) => {
        const a = p.getBoundingClientRect(), b = p.querySelector(sel)?.getBoundingClientRect()
        return { x: a.left, y: a.top, width: a.width, height: Math.min(a.height, (b ? b.bottom : a.bottom) - a.top) }
      }, untilEl)
      await page.screenshot({ path: join(SHOTS, `${name}.png`), clip })
      if (form === 'guia') await page.screenshot({ path: join(SHOTS, `${name}-janela.png`) })
    }

    // ---- 0. the issue of the drawing --------------------------------------------------------------------------------------------------
    const made = await ch.create(USER, { name: 'seletor-de-guia' })
    assert.ok(made.ok)
    const room = made.channel.id
    assert.ok((await ch.join(USER, room, god)).ok)
    for (const body of ['gostei da barra. C é muito prático pra quem usa teclado, B é organizado pra quem usa mouse. quero os dois', 'Confere a barra no tema claro?']) assert.ok((await ch.say(USER, room, { body })).ok)

    const wfGuide = await asGod('workflow', { op: 'save', text: '# Guia nova\nComo fazer uma guia do tether\n- Faz a barra antes da paleta: a paleta usa a lista que a barra monta.\n- Só passa para o marco seguinte depois que eu usar o anterior por um dia.\n- Se mexer no foco do teclado, confere de novo a busca e a paleta.' })
    const wfGuideId = /tether:\/\/workflow\/(w_[^"\s\\]+)/.exec(JSON.stringify(wfGuide))?.[1]
    assert.ok(wfGuideId, `the workflow was saved: ${JSON.stringify(wfGuide).slice(0, 300)}`)

    const PLAN = [
      'Barra lateral com os tipos',
      '  Clicar no tipo escreve o prefixo',
      '  Sete tipos com ícone e nome',
      '  Trilho de ícones na guia estreita',
      'Paleta com prefixos',
      '  Digitar o prefixo marca o tipo',
      '  Setas trocam de tipo',
      '  Esc volta para todos',
      'Sugestões pelo uso',
      '  Contar o que você mais abre',
      '  Três sugestões no alto',
    ].join('\n')
    const created = await req('create', {
      title: 'Seletor de nova guia', owner: god, tags: ['tether', 'guias'], channel: room, workflow: wfGuideId,
      description: 'O **+** da faixa de guias abre um seletor: os sete tipos de guia numa barra, uma paleta que aceita prefixos e sugestões pelo que você mais abre.\n\n- Barra: clicar escreve o prefixo\n- Paleta: o prefixo marca o tipo',
    })
    const SEL = idOf(created)
    assert.ok(SEL, `the issue was created: ${JSON.stringify(created).slice(0, 300)}`)
    await asGod('plan', { issue: SEL, outline: PLAN })
    let doc = await read(SEL)
    const pid = (text: string): string => doc.plan.find((p: any) => p.text === text)?.id
    // States: the first milestone blocked (two tasks done, one blocked), the second planned, the third doing.
    await asGod('item', { issue: SEL, ids: [pid('Clicar no tipo escreve o prefixo'), pid('Sete tipos com ícone e nome')], state: 'done' })
    await asGod('item', { issue: SEL, ids: [pid('Trilho de ícones na guia estreita')], state: 'blocked', why: 'espera a sua resposta sobre a guia estreita', hold: { reason: 'espera a sua resposta sobre a guia estreita', plan: 'sigo com o que você disser', wait: { date: true }, review: '1d' } })
    await asGod('item', { issue: SEL, ids: [pid('Contar o que você mais abre')], state: 'doing' })
    // Deliverables: one waiting for approval, one approved, two coming with their milestones.
    for (const [text, ms, check] of [
      ['A barra lateral com os sete tipos', 'Barra lateral com os tipos', 'Abra o + e passe o mouse nos tipos.'],
      ['O trilho de ícones na guia estreita', 'Barra lateral com os tipos', 'Estreite a guia até 300 px.'],
      ['A paleta com prefixos', 'Paleta com prefixos', 'Digite > no campo.'],
      ['As sugestões pelo uso', 'Sugestões pelo uso', 'Abra o + depois de usar um dia.'],
    ] as const) await asGod('item', { issue: SEL, add: { section: 'deliverables', text, passlist: [check], milestone: pid(ms) } })
    doc = await read(SEL)
    const did = (text: string): string => doc.deliverables.find((d: any) => d.text === text)?.id
    /** The agent runs each check of the passlist, then delivers. */
    const deliver = async (item: string): Promise<void> => {
      for (const c of doc.deliverables.find((d: any) => d.id === item).passlist) await asGod('pass', { issue: SEL, check: c.id })
      await asGod('deliver', { issue: SEL, item })
    }
    await deliver(did('O trilho de ícones na guia estreita'))
    await req('approve', { issue: SEL, items: [did('O trilho de ícones na guia estreita')] })
    await deliver(did('A barra lateral com os sete tipos'))
    // "Precisa de você" (needs): three answered, two open.
    for (const [q, opts] of [
      ['Ícones da barra: os do tether ou os do Phosphor?', ['os do tether', 'Phosphor']],
      ['A paleta abre com Ctrl+K ou com Ctrl+P?', ['Ctrl+K', 'Ctrl+P']],
      ['Sugestões: as 3 mais abertas ou as 3 mais recentes?', ['mais abertas', 'mais recentes']],
      ['Na guia estreita: barra inteira ou só ícones?', ['barra inteira', 'só ícones']],
      ['Posso guardar o que você abre, só nesta máquina?', ['pode', 'não']],
    ] as const) {
      await asGod('ask', { issue: SEL, question: q, options: [...opts], ...(q.startsWith('Na guia') ? { suggestion: 'só ícones', detail: 'Abaixo de 300 px a barra não cabe.' } : {}) })
    }
    doc = await read(SEL)
    for (const q of doc.questions.slice(0, 3)) await req('resolve', { issue: SEL, item: q.id, answer: q.options?.[0] ?? 'sim' })
    // yours: two of the person's own.
    for (const text of ['Reiniciar o tether para pegar a barra nova', 'Mostrar a paleta para a equipe na quinta']) await req('item', { issue: SEL, add: { section: 'yours', text } })
    // A deviation from the workflow.
    doc = await read(SEL)
    const rule = doc.workflow?.[1]?.id
    assert.ok(rule, 'the issue was born with the rules of the workflow')
    await asGod('workflow', { op: 'deviate', issue: SEL, rule, text: 'Comecei a paleta antes de você usar a barra um dia', why: 'a paleta não depende do uso da barra' })

    // ---- open the issue as a tab ---------------------------------------------------------------------------------------------------
    await follow(`tether://issue/${SEL}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), SEL)
    const pane = page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: 'Seletor de nova guia' }) }).first()
    await pane.locator('.is-head').waitFor()
    await sleep(800)

    const head = pane.locator('.is-head')
    const snap = (): Promise<any> => page.evaluate(i => window.__tether.ext.issues.issue(i), SEL)
    const secHead = (key: string): Locator => pane.locator(`.is-sh[data-sec="${key}"]`)
    const inView = (l: Locator): Promise<boolean> => l.evaluate((e: any) => { const p = e.closest('.is-pane').getBoundingClientRect(), r = e.getBoundingClientRect(); return r.height > 0 && r.top >= p.top - 1 && r.top < p.bottom })
    const top = (): Promise<void> => pane.evaluate((e: any) => { e.scrollTop = 0 })
    const tableParts = (): Promise<number> => pane.evaluate((e: any) => e.querySelectorAll('.is-prt *').length)
    const menuIds = async (): Promise<string[]> => { await page.waitForSelector('#ctx-menu li'); return page.locator('#ctx-menu li[data-row-id]').evaluateAll((l: any[]) => l.map(e => e.dataset.rowId).filter((x: string) => x.startsWith('issues.'))) }
    const closeMenu = async (): Promise<void> => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('ctx-menu')) }

    // ---- 1. "com você" and where the click lands ----------------------------------------------------------------------------------------
    assert.equal((await head.locator('.is-wy .is-wide').innerText()).trim(), 'com você: 2 perguntas, 1 entrega')
    assert.equal(await head.locator('.is-wy .is-short').isVisible(), false, 'wide: the words, not the count alone')
    assert.match((await head.locator('.is-doing').innerText()).replace(/\s+/g, ' '), /tether-god.*faz: Contar o que você mais abre/)
    await secHead('needs').click()
    await until(async () => (await secHead('needs').getAttribute('aria-expanded')) === 'false', 5_000, 'the questions to fold')
    await head.locator('.is-wy').click()
    await until(async () => (await secHead('needs').getAttribute('aria-expanded')) === 'true', 5_000, 'the click to open the questions')
    const open1 = doc.questions.length // ids are the daemon's: the first open question is read again, with the answers given
    assert.equal(open1, 5)
    const waiting = (await read(SEL)).questions.find((q: any) => q.state === 'open').id as string
    assert.equal(await inView(pane.locator(`.is-it[data-id="${waiting}"]`)), true, 'the first open question is in view')
    await top()

    assert.deepEqual(await head.locator('.action-bar button:visible').evaluateAll((l: any[]) => l.map(b => b.dataset.id ?? 'more')), ['more'], 'beside the flip, the ⋯ alone')

    // ---- 2. Propriedades folded by default: the values, no table ------------------------------------------------------------------------
    assert.equal((await snap()).props.open, false)
    assert.equal(await tableParts(), 0, 'folded: the table does not exist')
    // An agent's badge carries its mark too (a letter, when it has no emblem): its name is what is read.
    assert.deepEqual(await head.locator('.is-pv:visible').evaluateAll((l: any[]) => l.map(e => (e.querySelector('.aid-name') ?? e).innerText.trim())), ['andando', 'tether-god', 'você', '#seletor-de-guia'])

    // ---- 3. open: every property with its live value ------------------------------------------------------------------------------------
    await head.locator('.is-pb-x').click()
    const rows = await head.locator('.is-prr').evaluateAll((l: any[]) => l.map(e => [e.dataset.pr, (e.querySelector('dd .aid-name') ?? e.querySelector('dd')).innerText.replace(/\s+/g, ' ').trim()]))
    assert.deepEqual(rows.map(r => r[0]), ['state', 'owner', 'to', 'channel', 'openedBy', 'tags', 'opened', 'changed', 'workflow'])
    // the names the person reads (found by the row's data-pr, said in Portuguese)
    assert.deepEqual(await head.locator('.is-prr dt').evaluateAll((l: any[]) => l.map(e => e.textContent)), ['momento', 'dono', 'para', 'canal', 'aberta por', 'etiquetas', 'aberta em', 'mudou em', 'workflow'])
    const value = Object.fromEntries(rows) as Record<string, string>
    assert.deepEqual([value.state, value.owner, value.to, value.channel, value.openedBy, value.tags, value.workflow], ['andando', 'tether-god', 'você', '#seletor-de-guia', 'você', 'tether guias', '3 regras, 1 desvio'])
    assert.equal((await head.locator('.is-pb').innerText()).replace(/\s+/g, ' ').trim(), '▾ Propriedades 9')

    // ---- 4. the live values -------------------------------------------------------------------------------------------------------------
    const row = (k: string): Locator => head.locator(`.is-prr[data-pr="${k}"]`)
    await secHead('plan').click()
    await until(async () => (await secHead('plan').getAttribute('aria-expanded')) === 'false', 5_000, 'the plan to fold')
    await row('state').locator('.is-pv-b').click()
    await until(async () => (await secHead('plan').getAttribute('aria-expanded')) === 'true' && await inView(secHead('plan')), 5_000, 'the state to bring the plan, opened')
    await top()
    await row('workflow').locator('.is-wfp').click()
    await until(() => inView(pane.locator('[data-wf="head"]').first()), 5_000, 'the workflow section to come into view')
    await top()
    await row('channel').locator('.is-pv-menu').click()
    assert.deepEqual(await menuIds(), ['issues.channel-go', 'issues.channel-beside', 'issues.channel-swap', 'issues.channel-unlink'], 'the channel\'s menu')
    await closeMenu()
    await row('channel').locator('.is-chan').click({ button: 'right' })
    assert.equal((await menuIds())[0], 'issues.channel-go', 'the right button opens the same menu')
    await closeMenu()
    await row('channel').locator('.is-chan').click()
    await until(async () => (await snap()).flip.view === 'channel', 10_000, 'the channel\'s name to bring the channel')
    assert.equal((await snap()).props.open, false, 'over the channel the bar has its own memory: folded')
    await pane.locator('.is-flip-b[data-flip="issue"]').click()
    await until(async () => (await snap()).props.open === true, 5_000, 'the issue to come back with its table open')

    // ---- 5. the open state comes back with a new tab ------------------------------------------------------------------------------------
    await page.evaluate(i => window.__tether.closePanel(`issue:${i}`), SEL)
    await page.waitForFunction(i => !window.__tether.panelIds().includes(`issue:${i}`), SEL)
    await follow(`tether://issue/${SEL}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), SEL)
    await head.locator('.is-prr').first().waitFor()
    await head.locator('.is-pb-x').click()
    assert.equal(await tableParts(), 0, 'folded again: the table is gone')

    // ---- 6. the tab in the four looks ---------------------------------------------------------------------------------------------------
    const fold = async (scope: Locator, open: boolean): Promise<void> => {
      if ((await scope.locator('.is-pb-x').getAttribute('aria-expanded')) !== String(open)) await scope.locator('.is-pb-x').click()
      await page.mouse.move(2, 2)
      await sleep(400)
    }
    const FIRST = '.is-sec[data-sec="needs"]'
    for (const t of ['dark', 'light'] as const) {
      await theme(t)
      for (const w of ['wide', 'narrow'] as const) {
        await size(w)
        await top()
        if (w === 'narrow') {
          assert.equal(await head.locator('.is-wy .is-wide').isVisible(), false)
          assert.equal((await head.locator('.is-wy .is-short').innerText()).trim(), 'com você: 3', 'narrow: the count alone')
          assert.equal(await head.locator('.is-flip-w:visible').count(), 0, 'narrow: the flip without words')
        }
        const over = await head.evaluate((e: any) => e.scrollWidth - e.clientWidth)
        assert.ok(over <= 0, `nothing of the header leaves the tab (${w}: ${over}px)`)
        for (const open of [false, true]) { await fold(pane, open); await shot('guia', t, w, open ? 'aberta' : 'fechada', pane, FIRST) }
        await fold(pane, false)
      }
    }
    await theme('dark')
    await size('wide')

    // ---- 7. over the channel: the table opens over the speeches -------------------------------------------------------------------------
    await pane.locator('.is-flip-b[data-flip="channel"]').click()
    await until(async () => (await snap()).flip.view === 'channel', 10_000, 'the channel\'s view')
    await sleep(900)
    assert.equal(await pane.locator('.is-fs:visible, .is-secs:visible').count(), 0, 'no section of the issue is left over the channel')
    const speeches = (): Promise<number> => pane.locator('.is-chost').evaluate((e: any) => e.getBoundingClientRect().top)
    const before = await speeches()
    for (const open of [false, true]) { await fold(pane, open); await shot('canal', 'dark', 'wide', open ? 'aberta' : 'fechada', pane, '.is-chost') }
    assert.ok(Math.abs(await speeches() - before) <= 1, 'the open table does not push the speeches')
    await fold(pane, false)
    await pane.locator('.is-flip-b[data-flip="issue"]').click()

    // ---- 8. inside the pad, and a tag that filters it -----------------------------------------------------------------------------------
    await req('create', { title: 'Outro assunto', owner: god })
    await fold(pane, true)
    await row('tags').locator('.is-tag', { hasText: 'guias' }).click()
    await page.waitForSelector('.ip-pad .ip-row')
    await until(async () => (await page.locator('.ip-list .ip-row:visible').count()) === 1, 10_000, 'the pad to show only the issue with the tag')
    assert.match(await page.locator('.ip-pad').innerText(), /guias/)
    await page.locator('.ip-list .ip-row', { hasText: 'Seletor de nova guia' }).first().locator('.ip-rt').click()
    const inPad = page.locator('.ip-detail .is-pane').first()
    await inPad.locator('.is-pb').waitFor()
    await sleep(600)
    assert.equal(await inPad.locator('.is-wy .is-short').isVisible(), true, 'the pad has the short words')
    assert.equal(await inPad.locator('.is-you .aid-person').first().evaluate((e: any) => e.getBoundingClientRect().width), 16, 'the person\'s mark keeps its size under the pad\'s own icon rule')
    assert.equal(await inPad.locator('.is-notice').isVisible(), false, 'no empty notice box over the header')
    for (const open of [false, true]) { await fold(inPad, open); await shot('prancheta', 'dark', 'wide', open ? 'aberta' : 'fechada', inPad, FIRST) }
    console.log(`capturas em ${SHOTS}`)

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
    console.log(`casa de teste deixada em ${home} (o agente não apaga arquivos)`)
  }
})
