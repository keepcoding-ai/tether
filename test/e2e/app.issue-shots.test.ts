// Captures of how the issue looks TODAY in the real app, to compare part by part with the approved drawing
// (workspace/guga/tether-issue-concept/index.html, scenes 1 and 3). Nothing is asserted about the look: the test seeds an issue close to
// the drawing's "Seletor de nova guia" and a list around it, opens every part in the forms the person meets (tab, pad, channel), in
// dark and light, wide (1600x900) and narrow (the window at ~420 px, the pane at ~330 px; the pad is narrow by itself), and saves PNGs.
// It fails only when the app cannot be driven (a part that cannot be seeded is written down in INDEX.md, not failed).
//
// The real app on a private home and pipe: a tetherd in this process with the real for-agents, channels and issues daemon sides, a fake
// `claude` agent named tether-god (no LLM), hidden window. Nothing touches the person's tether.
// Run alone: node --import ./test/svg-hook.mjs --test test/e2e/app.issue-shots.test.ts   (the build is made here; TETHER_* cleared)
// SHOTS=<dir> changes where the PNGs go (default C:/atrium/.tmp/tether-issue/real).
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
const SHOTS = process.env.SHOTS ?? 'C:/atrium/.tmp/tether-issue/real'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

type Theme = 'dark' | 'light'
type Width = 'wide' | 'narrow'
const THEME_WORD: Record<Theme, string> = { dark: 'escuro', light: 'claro' }
const WIDTH_WORD: Record<Width, string> = { wide: 'larga', narrow: 'estreita' }

test('issue shots: the issue as it looks today, part by part, in tab, pad and channel, dark and light, wide and narrow', { timeout: 1_500_000 }, async () => {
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

  const index: string[] = []
  const missed: string[] = []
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
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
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
      if (r?.error !== undefined || r?.result?.error !== undefined) throw new Error(`issues ${name} (pessoa): ${JSON.stringify(r).slice(0, 400)}`)
      return r?.result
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
    /** A seeding step that may be refused: written down and the capture goes on. */
    const soft = async <T>(what: string, run: () => Promise<T>): Promise<T | undefined> => {
      try { return await run() } catch (e) { missed.push(`${what}: ${e instanceof Error ? e.message : String(e)}`); console.log(`NÃO SEMEADO: ${what}: ${e instanceof Error ? e.message : String(e)}`); return undefined }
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
    const shot = async (part: string, t: Theme, w: Width, target: Locator | 'page', what: string): Promise<void> => {
      const file = `${part}-${THEME_WORD[t]}-${WIDTH_WORD[w]}.png`
      try {
        if (target === 'page') await page.screenshot({ path: join(SHOTS, file) })
        else await target.screenshot({ path: join(SHOTS, file) })
        index.push(`| ${file} | ${what} |`)
      } catch (e) { missed.push(`${file} (${what}): ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`) }
    }

    // ---- seed: the channel, the workflows, the issue of the drawing, and the list around it -------------------------------------------
    const made = await ch.create(USER, { name: 'seletor-de-guia' })
    assert.ok(made.ok)
    const room = made.channel.id
    assert.ok((await ch.join(USER, room, god)).ok)
    await soft('falas no canal', async () => {
      for (const body of ['gostei da barra. C é muito prático pra quem usa teclado, B é organizado pra quem usa mouse. quero os dois', 'Confere a barra no tema claro?']) {
        const r = await ch.say(USER, room, { body }); if (!r.ok) throw new Error(JSON.stringify(r))
      }
    })

    const wfGuide = await soft('workflow "Guia nova"', () => req('workflow', { op: 'save', text: '# Guia nova\nComo fazer uma guia do tether\n- Faz a barra antes da paleta: a paleta usa a lista que a barra monta.\n- Só passa para o marco seguinte depois que eu usar o anterior por um dia.\n- Se mexer no foco do teclado, confere de novo a busca e a paleta.' }))
    await soft('workflow "Deploy seguro"', () => req('workflow', { op: 'save', text: '# Deploy seguro\nPara publicar sem susto\n- Rodar os testes antes\n- Avisar no canal\n- Conferir o log depois' }))
    await soft('workflow "Revisão"', () => req('workflow', { op: 'save', text: '# Revisão\n- Pedir revisão de um par' }))
    const wfGuideId: string | undefined = wfGuide?.data?.workflow?.id ?? wfGuide?.workflow?.id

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
      title: 'Seletor de nova guia', owner: god, tags: ['tether', 'guias'], plan: PLAN, channel: room,
      description: 'O **+** da faixa de guias abre um seletor: os sete tipos de guia numa barra, uma paleta que aceita prefixos e sugestões pelo que você mais abre.\n\n- Barra: clicar escreve o prefixo\n- Paleta: o prefixo marca o tipo',
      ...(wfGuideId ? { workflow: wfGuideId } : {}),
    })
    const SEL = idOf(created)
    assert.ok(SEL, `the issue was created: ${JSON.stringify(created).slice(0, 300)}`)
    let doc = await read(SEL)
    const pid = (text: string): string => doc.plan.find((p: any) => p.text === text)?.id
    // States: the first milestone blocked (two tasks done, one blocked), the second planned, the third doing.
    await soft('plano: tarefas feitas', () => asGod('item', { issue: SEL, ids: [pid('Clicar no tipo escreve o prefixo'), pid('Sete tipos com ícone e nome')], state: 'done' }))
    await soft('plano: tarefa blocked', () => asGod('item', { issue: SEL, ids: [pid('Trilho de ícones na guia estreita')], state: 'blocked', why: 'espera a sua resposta sobre a guia estreita' }))
    await soft('plano: tarefa doing', () => asGod('item', { issue: SEL, ids: [pid('Contar o que você mais abre')], state: 'doing' }))
    // Deliverables: one waiting for approval, one approved, two coming with their milestones.
    for (const [text, ms, how] of [
      ['A barra lateral com os sete tipos', 'Barra lateral com os tipos', 'Abra o + e passe o mouse nos tipos.'],
      ['O trilho de ícones na guia estreita', 'Barra lateral com os tipos', 'Estreite a guia até 300 px.'],
      ['A paleta com prefixos', 'Paleta com prefixos', 'Digite > no campo.'],
      ['As sugestões pelo uso', 'Sugestões pelo uso', 'Abra o + depois de usar um dia.'],
    ] as const) await soft(`entregável "${text}"`, () => asGod('item', { issue: SEL, add: { section: 'deliverables', text, how, milestone: pid(ms) } }))
    doc = await read(SEL)
    const did = (text: string): string => doc.deliverables.find((d: any) => d.text === text)?.id
    await soft('entrega aprovada', async () => { await asGod('deliver', { issue: SEL, item: did('O trilho de ícones na guia estreita') }); await req('approve', { issue: SEL, items: [did('O trilho de ícones na guia estreita')] }) })
    await soft('entrega esperando aprovação', () => asGod('deliver', { issue: SEL, item: did('A barra lateral com os sete tipos') }))
    // needs-you: three answered, two open.
    const asked: string[] = []
    for (const [q, opts] of [
      ['Ícones da barra: os do tether ou os do Phosphor?', ['os do tether', 'Phosphor']],
      ['A paleta abre com Ctrl+K ou com Ctrl+P?', ['Ctrl+K', 'Ctrl+P']],
      ['Sugestões: as 3 mais abertas ou as 3 mais recentes?', ['mais abertas', 'mais recentes']],
      ['Na guia estreita: barra inteira ou só ícones?', ['barra inteira', 'só ícones']],
      ['Posso guardar o que você abre, só nesta máquina?', ['pode', 'não']],
    ] as const) {
      const r = await soft(`pergunta "${q}"`, () => asGod('ask', { issue: SEL, question: q, options: [...opts], ...(q.startsWith('Na guia') ? { suggestion: 'só ícones', detail: 'Abaixo de 300 px a barra não cabe.' } : {}) }))
      if (r) asked.push(q)
    }
    doc = await read(SEL)
    for (const q of doc.questions.slice(0, 3)) await soft(`resposta a "${q.text}"`, () => req('resolve', { issue: SEL, item: q.id, answer: q.options?.[0] ?? 'sim' }))
    // yours: two of the person's own.
    for (const text of ['Reiniciar o tether para pegar a barra nova', 'Mostrar a paleta para a equipe na quinta']) await soft(`tarefa sua "${text}"`, () => req('item', { issue: SEL, add: { section: 'yours', text } }))
    // A deviation from the workflow.
    doc = await read(SEL)
    const rule = doc.workflow?.[1]?.id
    if (rule) await soft('desvio do workflow', () => asGod('workflow', { op: 'deviate', issue: SEL, rule, text: 'Comecei a paleta antes de você usar a barra um dia', why: 'a paleta não depende do uso da barra' }))
    else missed.push('workflow da issue: a issue nasceu sem regras (o workflow "Guia nova" não foi aplicado)')

    // The list around it.
    const other = async (title: string, extra: Record<string, unknown> = {}): Promise<string | undefined> => {
      const r = await soft(`issue "${title}"`, () => req('create', { title, owner: god, tags: ['tether'], ...extra }))
      return r ? idOf(r) : undefined
    }
    const menu = await other('O menu ⋯ abre devagar', { plan: 'Medir o menu\nCortar o que trava' })
    if (menu) await soft('pergunta da issue "menu"', () => asGod('ask', { issue: menu, question: 'Posso tirar o atalho antigo?' }))
    const sync = await other('Sincronizar os atalhos', { plan: 'Ler os atalhos do sistema\nGravar no arquivo' })
    if (sync) { const d = await read(sync); await soft('issue em andamento', () => asGod('item', { issue: sync, ids: [d.plan[0].id], state: 'doing' })) }
    const som = await other('Som de aviso das perguntas')
    if (som) await soft('issue suspensa', () => asGod('suspend', { issue: som, reason: 'espera o contrato' }))
    const icone = await other('Ícone novo do app')
    if (icone) await soft('issue hibernada', () => req('hibernate', { issue: icone, reason: 'depois do lançamento' }))
    const pdf = await other('Exportar a conversa em PDF')
    if (pdf) await soft('issue fechada', () => req('close', { issue: pdf, note: 'entregue e aprovada' }))
    await soft('workflow aplicado a outra issue', async () => { if (sync && wfGuideId) await req('workflow', { op: 'apply', issue: sync, shared: wfGuideId }) })

    // ---- open the issue as a tab ---------------------------------------------------------------------------------------------------
    await follow(`tether://issue/${SEL}`)
    await page.waitForFunction(i => window.__tether.panelIds().includes(`issue:${i}`), SEL)
    const pane = page.locator('.is-pane').filter({ has: page.locator('.is-t', { hasText: 'Seletor de nova guia' }) }).first()
    await pane.locator('.is-head').waitFor()
    await sleep(800)
    /** Opens every section, the workflow and the plan's milestones of a pane. */
    const openAll = async (scope: Locator): Promise<void> => {
      for (let round = 0; round < 3; round++) {
        await scope.evaluate((root: any) => {
          for (const h of root.querySelectorAll('.is-sh[aria-expanded="false"], [data-wf="head"][aria-expanded="false"]')) h.click()
          for (const m of root.querySelectorAll('.pa-m:not(.open)')) m.querySelector('.pa-hd')?.click()
        })
        await sleep(400)
      }
    }
    const section = (scope: Locator, key: string): Locator => scope.locator(`[data-sec="${key}"]`).filter({ has: scope.page().locator('*') }).first()
    await openAll(pane)

    const tabParts = async (t: Theme, w: Width): Promise<void> => {
      const form = w === 'wide' ? 'guia larga (1600x900)' : 'guia estreita (janela de 420 px)'
      await pane.evaluate((e: any) => { e.scrollTop = 0 })
      await sleep(200)
      await shot('janela', t, w, 'page', `a janela inteira com a issue numa guia; ${form}`)
      await shot('cabecalho', t, w, pane.locator('.is-head'), `o cabeçalho da issue (título, linha "com você", barra de propriedades); ${form}`)
      await shot('propriedades', t, w, pane.locator('.is-props'), `a barra de propriedades (hoje uma caixa só, sem "Propriedades" que dobra); ${form}`)
      // the description open
      if (await pane.locator('.is-dsc:not([hidden])').count()) {
        await pane.locator('.is-dsc').click(); await sleep(600)
        await shot('descricao', t, w, pane.locator('.is-desc'), `a descrição aberta pelo sinal ao lado do título; ${form}`)
        await pane.locator('.is-dsc').click(); await sleep(300)
      } else missed.push(`descricao-${THEME_WORD[t]}-${WIDTH_WORD[w]}: o sinal da descrição não apareceu`)
      for (const [key, part, what] of [
        ['needs', 'needs-you', 'a seção needs-you aberta (2 abertas, 3 respondidas)'],
        ['deliv', 'deliverables', 'a seção deliverables aberta (1 esperando, 1 aprovada, 2 por vir)'],
        ['plan', 'plan', 'a seção plan com os três marcos abertos'],
        ['yours', 'yours', 'a seção yours (2 tarefas da pessoa)'],
        ['workflow', 'workflow', 'a seção workflow aberta (regras e desvio)'],
      ] as const) {
        const s = section(pane, key)
        if (await s.count()) { await s.scrollIntoViewIfNeeded(); await sleep(250); await shot(part, t, w, s, `${what}; ${form}`) }
        else missed.push(`${part}-${THEME_WORD[t]}-${WIDTH_WORD[w]}: a seção ${key} não existe na guia`)
      }
      await pane.evaluate((e: any) => { e.scrollTop = 0 })
    }

    // ---- the left rail, the pad (list, issue inside, workflows), the channel ---------------------------------------------------------
    const railShot = async (t: Theme, w: Width): Promise<void> => {
      const icon = page.locator('button.sb-icon[data-pad="issues.list"]').first()
      if (!(await icon.count())) { missed.push('trilho: o ícone das issues não está no trilho'); return }
      const b = await icon.boundingBox()
      if (!b) return
      const file = `trilho-${THEME_WORD[t]}-${WIDTH_WORD[w]}.png`
      await page.screenshot({ path: join(SHOTS, file), clip: { x: 0, y: Math.max(0, b.y - 120), width: Math.max(60, b.x + b.width + 12), height: 280 } })
      index.push(`| ${file} | o trilho da esquerda com o ícone das issues e o selo do que espera a pessoa |`)
    }
    const padParts = async (t: Theme): Promise<void> => {
      const w: Width = 'narrow'
      const form = 'prancheta Issues (estreita por natureza), janela de 1600x900'
      await page.click('button.sb-icon[data-pad="issues.list"]')
      await page.waitForSelector('.ip-pad .ip-row', { timeout: 20_000 })
      await sleep(600)
      const pad = page.locator('.ip-pad').first()
      await shot('lista-issues', t, w, pad, `a lista de issues da prancheta (esperam você, andando, suspensa, hibernada); ${form}`)
      await shot('lista-issues-janela', t, w, 'page', `a janela com a prancheta das issues aberta; ${form}`)
      // the issue inside the pad
      const row = page.locator('.ip-list .ip-row', { hasText: 'Seletor de nova guia' }).first()
      if (await row.count()) {
        await row.locator('.ip-rt').click()
        await page.waitForSelector('.ip-detail .is-pane .is-t')
        await sleep(800)
        const inPad = page.locator('.ip-detail .is-pane').first()
        await shot('prancheta-cabecalho', t, w, inPad.locator('.is-head'), `o cabeçalho da issue aberta dentro da prancheta; ${form}`)
        await openAll(inPad)
        await shot('prancheta-issue', t, w, page.locator('.ip-detail').first(), `a issue aberta dentro da prancheta, seções abertas; ${form}`)
        await page.keyboard.press('Escape')
        await sleep(500)
      } else missed.push(`prancheta-issue-${THEME_WORD[t]}: a linha da issue não apareceu na lista`)
      // the workflows side
      if (await page.locator('.ip-flip [data-v="workflows"]').count()) {
        await page.click('.ip-flip [data-v="workflows"]')
        await page.waitForSelector('.ip-wi', { timeout: 10_000 }).catch(() => {})
        await sleep(500)
        await shot('lista-workflows', t, w, pad, `a lista de workflows da prancheta; ${form}`)
        const wi = page.locator('.ip-wi', { hasText: 'Guia nova' }).first()
        if (await wi.count()) {
          await wi.locator('.ip-wt').click()
          await page.waitForSelector('.ip-wdet', { timeout: 10_000 }).catch(() => {})
          await sleep(600)
          await shot('workflow-aberto', t, w, pad, `o workflow "Guia nova" aberto na prancheta (regras e usos); ${form}`)
          await page.keyboard.press('Escape')
          await sleep(400)
        } else missed.push(`workflow-aberto-${THEME_WORD[t]}: o workflow "Guia nova" não está na lista`)
        await page.click('.ip-flip [data-v="issues"]').catch(() => {})
        await sleep(300)
      } else missed.push('lista-workflows: a prancheta não tem o lado dos workflows')
      // close the pad: the same icon
      await page.click('button.sb-icon[data-pad="issues.list"]')
      await sleep(500)
    }
    const channelParts = async (t: Theme, w: Width): Promise<void> => {
      const form = w === 'wide' ? 'guia larga (1600x900)' : 'guia estreita (janela de 420 px)'
      await page.evaluate(i => window.__tether.activatePanel(`issue:${i}`), SEL)
      await sleep(300)
      const toChannel = pane.locator('.is-flip-b[data-flip="channel"]')
      if (await toChannel.count()) {
        await toChannel.click()
        await page.waitForFunction(i => window.__tether.ext.issues.issue(i)?.flip.view === 'channel', SEL).catch(() => {})
        await sleep(900)
        await shot('issue-no-canal', t, w, pane, `a guia da issue virada para o canal (o cabeçalho da issue em cima da conversa); ${form}`)
        await pane.locator('.is-flip-b[data-flip="issue"]').click()
        await sleep(500)
      } else missed.push(`issue-no-canal-${THEME_WORD[t]}-${WIDTH_WORD[w]}: a guia não oferece virar para o canal`)
      // the channel's own tab, with the issue's strip in its header
      await page.evaluate(id => window.__tether.ext.channels.run('channels.open', { channel: id }), room)
      await sleep(1200)
      const chPane = page.locator('.ch-pane, .channel-pane, [data-channel]').filter({ hasText: 'seletor-de-guia' }).first()
      await shot('canal-com-issue', t, w, 'page', `a guia do canal #seletor-de-guia, com a faixa da issue no cabeçalho; ${form}`)
      if (await chPane.count()) await shot('canal-faixa', t, w, chPane, `o painel do canal com a faixa da issue; ${form}`)
      await page.evaluate(i => window.__tether.activatePanel(`issue:${i}`), SEL)
      await sleep(400)
    }

    for (const t of ['dark', 'light'] as const) {
      await theme(t)
      for (const w of ['wide', 'narrow'] as const) {
        await size(w)
        await page.evaluate(i => window.__tether.activatePanel(`issue:${i}`), SEL)
        await sleep(500)
        console.log(`${t}/${w}: pane width ${await pane.evaluate((e: any) => e.clientWidth)}`)
        await tabParts(t, w)
        await railShot(t, w)
        await channelParts(t, w)
      }
      await size('wide')
      await padParts(t)
    }

    // ---- INDEX.md ------------------------------------------------------------------------------------------------------------------
    const lines = [
      '# A issue no tether de hoje (captura)',
      '',
      `Gerado por \`test/e2e/app.issue-shots.test.ts\` (branch agent/issue-shots) em ${new Date().toISOString()}. Janela escondida, casa e pipe próprios, agente falso tether-god.`,
      'Nome: `<parte>-<escuro|claro>-<larga|estreita>.png`. Larga = janela 1600x900; estreita = janela com 420 px de largura (a guia fica com ~330 px); a prancheta é estreita por natureza e foi tirada com a janela larga.',
      '',
      '| arquivo | o que mostra, em que forma |',
      '|---|---|',
      ...index,
      '',
      '## O que não deu para semear ou mostrar',
      '',
      ...(missed.length ? missed.map(m => `- ${m}`) : ['- nada']),
      '',
    ]
    writeFileSync(join(SHOTS, 'INDEX.md'), lines.join('\n'))
    console.log(`\nSHOTS: ${index.length} PNGs em ${SHOTS}; faltas: ${missed.length}\n${missed.join('\n')}`)
    const bad = errors.filter(e => !/ResizeObserver loop/.test(e))
    if (bad.length) console.log(`erros da página (não falham a captura):\n${bad.join('\n')}`)
    assert.ok(index.length >= 20, `at least 20 PNGs were saved (got ${index.length})`)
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
