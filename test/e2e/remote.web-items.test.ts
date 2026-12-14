// The pocket app's items end to end, in a browser (tether de bolso, M5 5b1): the REAL web client (remote/web, built with
// this bench's relay written in, served by bench/serve.ts) in a real Chromium (Electron of the bench over CDP, with a
// virtual platform authenticator that answers by itself), against the REAL relay (its own process) and a tetherd of the
// bench in this process (own home and pipe, issues, boards and efforts on). The person's issue, board and effort are made
// on the machine; no agent runs.
//
// At 390 px: "Itens" › Issues lists the issue; it opens on its own screen, the person answers its question, edits its
// title, closes and reopens it (each act reaches the machine, and the screen reads it back by `items.changed`); a board
// shows its columns, a card's act closes the issue (the card moves to "Fechada") and the card opens its issue, with the way
// back to the board; an effort answers its decision with one tap. At 1024 px: the items' list at the left, the opened thing at
// the right. Then the device loses `items:write`: the same screens say they only read and draw no act.
// Captures go to REMOTE_SHOTS_DIR (else test/e2e/artifacts) as items-*.png.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/remote.web-items.test.ts
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome, until } from '../unit/remoted.helpers.ts'
import { guardAppEnv } from './app-env.ts'

const root = resolve(import.meta.dirname, '..', '..')
const shots = resolve(process.env.REMOTE_SHOTS_DIR ?? join(root, 'test', 'e2e', 'artifacts'))
const OFF = ['web-bridge', 'browser']

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, any>

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function spawnNode(args: string[], event: string, lines: string[]): Promise<{ proc: ChildProcess; line: Record<string, unknown> }> {
  return new Promise((resolveP, reject) => {
    const proc = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } })
    let pending = ''
    let done = false
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error(`${args[0]}: no ${event} in 15 s`)) } }, 15_000)
    proc.stdout!.on('data', (c: Buffer) => {
      pending += c.toString('utf8')
      let i
      while ((i = pending.indexOf('\n')) >= 0) {
        const l = pending.slice(0, i)
        pending = pending.slice(i + 1)
        lines.push(l)
        try {
          const j = JSON.parse(l) as Record<string, unknown>
          if (!done && j.event === event) { done = true; clearTimeout(timer); resolveP({ proc, line: j }) }
        } catch { /* not JSON */ }
      }
    })
    proc.stderr!.on('data', (c: Buffer) => lines.push(`[stderr] ${c.toString('utf8')}`))
    proc.on('exit', (code) => { if (!done) { done = true; clearTimeout(timer); reject(new Error(`${args[0]} exited ${code}: ${lines.join('\n')}`)) } })
  })
}

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, 'localhost', r))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

function killTree(p: ChildProcess | undefined): void {
  if (!p?.pid || p.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
  else p.kill('SIGKILL')
}

async function eventually<T>(f: () => Promise<T | undefined | false>, ms: number, what: string | (() => string)): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${typeof what === 'string' ? what : what()}`)
    await sleep(150)
  }
}

describe('the pocket app\'s items in a browser: issues, boards and efforts, at 390 and at 1024 px', () => {
  const home = benchHome('tether-remote-web-items-')
  const pipe = uniquePipe(home)
  const out = join(home, 'web-dist')
  const profile = join(home, 'browser-profile')
  const logs: string[] = []
  const relayLines: string[] = []
  const webLines: string[] = []
  const pageErrors: string[] = []
  const cspErrors: string[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let door: DoorHost | undefined
  let relay: ChildProcess | undefined
  let web: ChildProcess | undefined
  let electron: ChildProcess | undefined
  let browser: Browser | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let page: Page
  let cdp: CDPSession
  let pageUrl = ''
  let issueId = ''
  let question = ''
  let boardId = ''
  let effortId = ''
  let decisionId = ''

  const shot = async (name: string): Promise<void> => { await page.screenshot({ path: join(shots, `items-${name}.png`) }) }
  const text = async (sel: string): Promise<string> => (await page.textContent(sel)) ?? ''
  const issueDoc = async (): Promise<Record<string, any>> => ext(app, 'read', { issue: issueId }, 'issues')
  /** The house, unlocked and live (after pairing, or after a reload). */
  const unlocked = async (): Promise<void> => {
    await eventually(async () => {
      if (await page.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await page.click('#unlock', { timeout: 1_500 }).catch(() => undefined)
      return page.isVisible('#app[data-view="home"] .bl[data-link="live"]')
    }, 45_000, 'the house, unlocked and live')
  }
  /** "Itens" › one kind's list. */
  const enter = async (kind: 'issues' | 'boards' | 'efforts'): Promise<void> => {
    if (await page.isVisible('[data-act="up"]')) await page.click('[data-act="up"]')
    await page.click('.bl-tab[data-tab="items"]')
    await page.click(`.bl-row[data-key="item:${kind}"]`)
    await page.waitForSelector('.bl-up', { timeout: 10_000 })
  }

  before(async () => {
    mkdirSync(shots, { recursive: true })
    mkdirSync(profile, { recursive: true })
    const w = await spawnNode(['remote/web/bench/serve.ts', '--dir', out, '--port', '0', '--shell'], 'web.listening', webLines)
    web = w.proc
    pageUrl = `http://localhost:${Number(w.line.port)}/`
    const relayPort = await freePort()
    const relayUrl = `ws://localhost:${relayPort}`
    const b = spawnSync(process.execPath, ['remote/web/build.mjs', '--relay', relayUrl, '--out', out], { cwd: root, encoding: 'utf8' })
    assert.equal(b.status, 0, `web build: ${b.stdout}${b.stderr}`)
    relay = (await spawnNode(
      ['remote/relay/src/main.ts', 'serve', '--port', String(relayPort), '--aud', `localhost:${relayPort}`, '--origins', new URL(pageUrl).origin],
      'relay.listening', relayLines)).proc

    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200' })
    door = new DoorHost({ log: (m) => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF, enabled: ['issues', 'boards', 'efforts'] })
    extHost.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false, transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `${relayUrl}/v1/house`, webUrl: pageUrl }), { on: true })
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') break; await sleep(200) }
    assert.equal((await ext(cli, 'remote.status')).link, 'up', `the house at the relay:\n${relayLines.join('\n')}`)

    // The person's own issue (a question waits for her), a board of the open issues, an effort with a decision.
    const made = await ext(app, 'create', { title: 'Laje do bloco B', description: 'Conferir a **armadura** antes da concretagem.\n\n- ferro\n- forma', deliverables: [{ text: 'o laudo' }] }, 'issues')
    issueId = made.issue?.id ?? made.summary?.id
    assert.ok(issueId, JSON.stringify(made))
    const asked = await ext(app, 'ask', { issue: issueId, question: 'Qual o traço do concreto?' }, 'issues')
    question = (asked.items as { id: string }[]).find((x) => x.id.startsWith('q'))!.id
    boardId = (await ext(app, 'create', { name: 'Obra' }, 'boards')).board.id
    const owner = (await cli.request({ t: 'create', kind: 'claude', cwd: home, name: 'dono', start: false })).slot!.slotId
    effortId = (await ext(app, 'create', { title: 'Fundação', owner }, 'efforts')).id
    decisionId = (await ext(app, 'ask', { effort: effortId, question: 'Estaca ou sapata?', options: ['estaca', 'sapata'] }, 'efforts')).id

    const port = await freePort()
    const electronPath = createRequire(import.meta.url)('electron') as string
    const benv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TETHER_|ELECTRON_|CHROME_|CLAUDE)/.test(k)) benv[k] = v
    benv.REMOTE_WEB_URL = pageUrl
    benv.REMOTE_WEB_PROFILE = profile
    benv.TETHER_HOME = join(home, 'browser-home')
    benv.TETHER_PIPE = `${pipe}-browser`
    electron = spawn(electronPath, [`--remote-debugging-port=${port}`, join(root, 'remote', 'web', 'bench', 'browser-main.cjs')], { env: guardAppEnv(benv), stdio: 'ignore' })
    for (let i = 0; ; i++) {
      try { browser = await chromium.connectOverCDP(`http://localhost:${port}`); break } catch (e) { if (i > 60) throw e; await sleep(250) }
    }
    page = await until(() => browser!.contexts()[0]?.pages().find((p) => p.url().startsWith(pageUrl)), 20_000, 'the page in the browser window')
    page.on('pageerror', (e) => pageErrors.push(String(e)))
    page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Trusted Type|style-src/i.test(m.text())) cspErrors.push(m.text()) })
    cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable', { enableUI: false })
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    })
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.waitForLoadState('load')
    await page.reload()
    await page.setViewportSize({ width: 390, height: 844 })
  })

  after(async () => {
    await browser?.close().catch(() => undefined)
    killTree(electron)
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    killTree(relay)
    killTree(web)
    for (const k of ['TETHER_TEST_REMOTE', 'TETHER_TEST_REMOTE_NOTICE', 'TETHER_TEST_REMOTE_TICK_MS']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  })

  test('390 px: parear e destrancar; Itens › Issues lista a issue da máquina', async () => {
    await page.waitForSelector('#app[data-view="pair"]', { timeout: 20_000 })
    const begun = await ext(app, 'pair.begin')
    await page.fill('#pair-code', String(begun.code))
    await page.click('button[type="submit"]')
    await page.waitForSelector('.sas', { timeout: 20_000 })
    const sas = (await text('.sas')).replace(/\s/g, '')
    for (let i = 0; i < 100 && (await ext(app, 'pair.state', { pairId: begun.pairId })).state !== 'waiting-sas'; i++) await sleep(100)
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits: sas })
    await page.waitForSelector('[data-panel="guard"] #guard-protect', { timeout: 20_000 })
    await page.click('#guard-protect')
    await unlocked()

    await enter('issues')
    await page.waitForSelector(`.bl-row[data-key="issue:${issueId}"]`, { timeout: 15_000 })
    assert.equal(await text(`.bl-row[data-key="issue:${issueId}"] .bl-rt`), 'Laje do bloco B')
    assert.match(await text(`.bl-row[data-key="issue:${issueId}"] .bl-rs`), /Planejando|Fazendo/)
    assert.equal(await page.getAttribute('.bl-chip[aria-checked="true"]', 'data-act'), 'filter:open')
    assert.equal(await page.getAttribute('.bl', 'data-pane'), 'list')
    await shot('390-1-issues')
  })

  test('390 px: a issue abre sozinha na tela; responder a pergunta, editar o título, fechar e reabrir chegam à máquina', async () => {
    await page.click(`.bl-row[data-key="issue:${issueId}"]`)
    await page.waitForSelector('.bl[data-pane="detail"] .it-issue .it-title', { timeout: 15_000 })
    assert.equal(await page.isVisible('.bl-side'), false, 'one thing on screen at a time')
    assert.equal(await text('.it-title'), 'Laje do bloco B')
    await eventually(async () => (await text('.bl-dt')) === 'Laje do bloco B', 5_000, 'the issue named in the head')
    // The description goes through the markdown renderer: bold and a list, never raw markup.
    assert.equal(await text('.it-desc .it-md strong'), 'armadura')
    assert.equal(await page.locator('.it-desc .it-md li').count(), 2)
    assert.equal(await page.isVisible('.it-ro'), false, 'the device may act')
    await shot('390-2-issue')

    // The answer.
    const q = `.it-q[data-item="${question}"]`
    await page.fill(`${q} .it-box`, 'Traço 1:2:3, fck 30.')
    await page.click(`${q} .it-answer`)
    await page.waitForSelector(`${q}:not(.open) .it-ans`, { timeout: 15_000 })
    assert.match(await text(`${q} .it-ans`), /Traço 1:2:3/)
    const answered = (await issueDoc()).questions.find((x: { id: string }) => x.id === question)
    assert.equal(answered.state, 'resolved', 'the machine holds the answer')
    await shot('390-3-respondida')

    // The edit: title and tags.
    await page.click('.it-edit')
    await page.waitForSelector('.it-form:not([hidden])')
    await page.fill('.it-form input[aria-label="Título"]', 'Laje do bloco B (revisada)')
    await page.fill('.it-form input[aria-label^="Etiquetas"]', 'obra, estrutura')
    await shot('390-4-editar')
    await page.click('.it-save')
    await eventually(async () => (await text('.it-title')) === 'Laje do bloco B (revisada)', 15_000, 'the new title on screen')
    assert.equal(await page.isVisible('.it-form'), false)
    const edited = await issueDoc()
    assert.equal(edited.summary.title, 'Laje do bloco B (revisada)')
    assert.deepEqual(edited.summary.tags, ['obra', 'estrutura'])
    assert.ok((await page.locator('.it-chip.tag').allTextContents()).includes('estrutura'))

    // Close and reopen.
    await page.click('.it-close')
    await page.waitForSelector('.it-reopen', { timeout: 15_000 })
    assert.equal((await issueDoc()).summary.stage, 'closed')
    assert.match(await text('.it-chips'), /Fechada/)
    await shot('390-5-fechada')
    await page.click('.it-reopen')
    await page.waitForSelector('.it-close', { timeout: 15_000 })
    assert.notEqual((await issueDoc()).summary.stage, 'closed')

    // A change on the machine reaches the open screen by itself (items.changed).
    await ext(app, 'set', { issue: issueId, title: 'Laje do bloco B (da máquina)' }, 'issues')
    await eventually(async () => (await text('.it-title')) === 'Laje do bloco B (da máquina)', 15_000, 'the machine\'s change, live')

    // Back to the list, which was out of sight: it reads the change when it shows.
    await page.click('.bl-back')
    await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
    await eventually(async () => (await text(`.bl-row[data-key="issue:${issueId}"] .bl-rt`)) === 'Laje do bloco B (da máquina)', 15_000, 'the list, read again')
  })

  test('390 px: um quadro mostra as colunas; o ato num cartão fecha a issue, e o cartão abre a issue com volta ao quadro', async () => {
    await enter('boards')
    await page.click(`.bl-row[data-key="board:${boardId}"]`)
    const card = `.it-card[data-issue="${issueId}"]`
    await page.waitForSelector(`.it-board ${card}`, { timeout: 15_000 })
    // The head is painted on the next frame after the read.
    await eventually(async () => (await text('.bl-dt')) === 'Obra', 5_000, 'the board named in the head')
    assert.ok((await page.locator('.it-col').count()) >= 1)
    await page.click(card)
    await page.waitForSelector(`.it-card-acts[data-issue="${issueId}"] .it-close`, { timeout: 10_000 })
    await shot('390-6-quadro')
    await page.click(`.it-card-acts[data-issue="${issueId}"] .it-close`)
    await eventually(async () => (await issueDoc()).summary.stage === 'closed', 15_000, 'the card\'s act closed the issue')
    // The card leaves its open column (a board of the open issues shows it under "Fechada", or not at all).
    await eventually(async () => {
      const where = await page.locator(card).evaluateAll((els) => els.map((e) => e.closest<HTMLElement>('.it-col')?.dataset.stage))
      return where.every((s) => s === 'closed')
    }, 15_000, 'the card out of its open column')
    await shot('390-7-cartao-fechado')

    // Back in: reopen from the machine, then the card opens its issue, and the way back returns to the board.
    await ext(app, 'reopen', { issue: issueId }, 'issues')
    await page.waitForSelector(`.it-col:not([data-stage="closed"]) ${card}`, { timeout: 15_000 })
    if (!(await page.isVisible(`.it-card-acts[data-issue="${issueId}"]`))) await page.click(card)
    await page.click(`.it-card-acts[data-issue="${issueId}"] .it-open`)
    await page.waitForSelector('.it-issue .it-title', { timeout: 15_000 })
    await page.click('.bl-back')
    await page.waitForSelector(`.it-board ${card}`, { timeout: 15_000 })
    await page.click('.bl-back')
    await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
  })

  test('390 px: uma frente responde a decisão com um toque', async () => {
    await enter('efforts')
    await page.waitForSelector(`.bl-row[data-key="effort:${effortId}"][data-calls]`, { timeout: 15_000 })
    await page.click(`.bl-row[data-key="effort:${effortId}"]`)
    const dec = `.it-effort .it-q[data-item="${decisionId}"]`
    await page.waitForSelector(`${dec}.open .it-opt`, { timeout: 15_000 })
    assert.equal(await text('.it-title'), 'Fundação')
    const opts = await page.locator(`${dec} .it-opt`).allTextContents()
    assert.deepEqual(opts, ['estaca', 'sapata'])
    const box = await page.locator(`${dec} .it-opt`).first().boundingBox()
    assert.ok(box !== null && box.height >= 44, `the option is ${box?.height} px tall`)
    await shot('390-8-frente')
    await page.locator(`${dec} .it-opt`, { hasText: 'sapata' }).click()
    await page.waitForSelector(`${dec}:not(.open) .it-ans`, { timeout: 15_000 })
    assert.match(await text(`${dec} .it-ans`), /sapata/)
    const read = await ext(app, 'read', { effort: effortId }, 'efforts')
    const d = (read.decisions as { id: string; choice?: number; answer?: string }[]).find((x) => x.id === decisionId)!
    assert.ok(d.choice === 1 || d.answer === 'sapata', JSON.stringify(d))
    await shot('390-9-decidida')
    await page.click('.bl-back')
    await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
  })

  test('1024 px: a lista do item à esquerda e a coisa aberta à direita', async () => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.waitForSelector('.bl[data-layout="tablet"]', { timeout: 10_000 })
    await enter('issues')
    await page.click(`.bl-row[data-key="issue:${issueId}"]`)
    await page.waitForSelector('.bl-main .it-issue .it-title', { timeout: 15_000 })
    const side = await page.locator('.bl-side').boundingBox()
    const main = await page.locator('.bl-main').boundingBox()
    assert.ok(side && main && side.width >= 280 && side.x + side.width <= main.x + 1, `side ${JSON.stringify(side)} main ${JSON.stringify(main)}`)
    assert.equal(await page.getAttribute(`.bl-row[data-key="issue:${issueId}"]`, 'aria-current'), 'true')
    assert.equal(await page.isVisible('.bl-back'), false, 'the list is there: no way back')
    await shot('1024-1-issue')
    // An act at the tablet too: close, then reopen.
    await page.click('.it-close')
    await page.waitForSelector('.it-reopen', { timeout: 15_000 })
    await page.click('.it-reopen')
    await page.waitForSelector('.it-close', { timeout: 15_000 })

    await enter('boards')
    await page.click(`.bl-row[data-key="board:${boardId}"]`)
    await page.waitForSelector(`.bl-main .it-card[data-issue="${issueId}"]`, { timeout: 15_000 })
    await page.click(`.it-card[data-issue="${issueId}"]`)
    await page.waitForSelector(`.it-card-acts[data-issue="${issueId}"] .it-tags`, { timeout: 10_000 })
    await page.fill(`.it-card-acts[data-issue="${issueId}"] .it-tags`, 'obra, laje')
    await page.click(`.it-card-acts[data-issue="${issueId}"] .it-tags-save`)
    await eventually(async () => JSON.stringify((await issueDoc()).summary.tags) === JSON.stringify(['obra', 'laje']), 15_000, 'the tags from the card')
    await shot('1024-2-quadro')
    // The card opens its issue: now a way back to the board shows on the tablet too.
    await page.click(`.it-card-acts[data-issue="${issueId}"] .it-open`)
    await page.waitForSelector('.bl-main .it-issue .it-title', { timeout: 15_000 })
    assert.equal(await page.isVisible('.bl-back'), true, 'back to the board')
    await page.click('.bl-back')
    await page.waitForSelector('.bl-main .it-board', { timeout: 15_000 })

    await enter('efforts')
    await page.click(`.bl-row[data-key="effort:${effortId}"]`)
    await page.waitForSelector('.bl-main .it-effort .it-title', { timeout: 15_000 })
    await shot('1024-3-frente')
  })

  test('sem items:write: as telas dizem que só leem e não desenham ato nenhum', async () => {
    const devices = ((await ext(app, 'device.list')).devices as { id: string; state: string; scopes: string[] }[]).filter((d) => d.state !== 'revoked')
    assert.equal(devices.length, 1, JSON.stringify(devices))
    const dev = devices[0]!
    await ext(app, 'device.scopes', { device: dev.id, scopes: dev.scopes.filter((s) => s !== 'items:write') })
    await page.reload()
    await unlocked()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForSelector('.bl[data-layout="phone"]', { timeout: 10_000 })
    await enter('issues')
    await page.click(`.bl-row[data-key="issue:${issueId}"]`)
    await page.waitForSelector('.it-issue .it-title', { timeout: 15_000 })
    await page.waitForSelector('.it-issue .it-ro', { state: 'visible', timeout: 10_000 })
    assert.match(await text('.it-issue .it-ro'), /Só leitura/)
    assert.equal(await page.locator('.it-issue :is(.it-edit, .it-close, .it-reopen, .it-answer, .it-approve, .it-return, .it-opt)').count(), 0)
    await shot('390-10-so-leitura')
    await page.click('.bl-back')

    await enter('boards')
    await page.click(`.bl-row[data-key="board:${boardId}"]`)
    await page.waitForSelector(`.it-card[data-issue="${issueId}"]`, { timeout: 15_000 })
    await page.click(`.it-card[data-issue="${issueId}"]`)
    await page.waitForSelector(`.it-card-acts[data-issue="${issueId}"] .it-open`, { timeout: 10_000 })
    assert.equal(await page.locator('.it-card-acts :is(.it-close, .it-reopen, .it-tags, .it-answer)').count(), 0)
    await page.click('.bl-back')

    await enter('efforts')
    await page.click(`.bl-row[data-key="effort:${effortId}"]`)
    await page.waitForSelector('.it-effort .it-ro', { state: 'visible', timeout: 15_000 })
    assert.equal(await page.locator('.it-effort :is(.it-opt, .it-answer)').count(), 0)
  })

  test('nenhum erro de página nem recusa da CSP no caminho todo', () => {
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(cspErrors, [])
  })
})
