// The pocket app end to end, in a browser (tether de bolso, M5 5a): the REAL web client (remote/web, built with this
// bench's relay written in, served by bench/serve.ts) in a real Chromium (Electron of the bench over CDP, with a virtual
// platform authenticator that answers by itself), against the REAL relay (its own process) and a tetherd of the bench in
// this process (own home and pipe, the extensions on as the app has them, the remote's bench switches). An agent is the
// fake `claude` of test/fixtures/for-agents/direct-claude.cjs (no LLM) in a real pane, its transcript a fixture; a channel
// holds a line of the person.
//
// At 390 px: pair, protect and unlock; the house opens on "Conversas" with the agent's Direto and the channel, and nothing
// of the Regency; the Direto opens with its events, follows the transcript live, takes what the person writes (the agent
// receives it, and the agent's own terminal, the one the PC shows, takes the same turns), shows the question card and
// answers it with one tap; the way back closes the Direto at tetherd; a line in the channel repaints one row of the list and
// reads the list once; "Itens" lists what the catalog declares, a feature of the bench the web app has never heard of
// included (pronto 7), and a row with no screen of its own (Aparelhos, the bench's feature) opens the generic screen; the
// channel opens in the web's own conversation. At 1024 px: the list and what is open side by side, and the Direto written
// and its card answered there too.
// Captures go to REMOTE_SHOTS_DIR (else test/e2e/artifacts) as bolso-*.png.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/remote.web-bolso.test.ts
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { encodeProjectDir } from '../../src/agents/claude-like.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { VerbResult } from '../../src/daemon/door/types.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome, until } from '../unit/remoted.helpers.ts'
import { guardAppEnv } from './app-env.ts'
import { Screen } from './harness.ts'
import { keyedAgent, slotKeyOf } from './slot-key.ts'

const root = resolve(import.meta.dirname, '..', '..')
const shots = resolve(process.env.REMOTE_SHOTS_DIR ?? join(root, 'test', 'e2e', 'artifacts'))
const FAKE = resolve(import.meta.dirname, '../fixtures/for-agents/direct-claude.cjs')
const FIXTURE = resolve(import.meta.dirname, '../fixtures/direct-log/claude.jsonl')
const SESSION = '0d1ec7a0-0000-4000-8000-000000000005'
/** The daemon's extensions that only add noise here. */
const OFF = ['web-bridge', 'browser']
/**
 * A feature the web app has never heard of (pronto 7): it declares, in its manifest only, that it goes to the app as an
 * item, with its title and icon. It runs nowhere: the bench's catalog carries it, as the product's would.
 */
const SHEETS = {
  id: 'time-sheets', name: 'Planilhas', version: '0.0.0',
  contributes: { paneTypes: [{ id: 'time-sheet', idPrefix: 'sheet:', component: 'sheet', tabComponent: 'sheet-tab', remote: 'item', remoteTitle: 'Planilhas', remoteIcon: 'chart-bar' }] },
} as unknown as ExtensionManifest

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, any>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, any>

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Spawns `node <args>` from the repository root and resolves with the first stdout JSON line that has `event`. */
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

/** Our own bench process and its tree, by PID only. */
function killTree(p: ChildProcess | undefined): void {
  if (!p?.pid || p.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' })
  else p.kill('SIGKILL')
}

/** `until` for a check that awaits: polls every 150 ms until it gives a value. */
async function eventually<T>(f: () => Promise<T | undefined | false>, ms: number, what: string | (() => string)): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${typeof what === 'string' ? what : what()}`)
    await sleep(150)
  }
}

describe('the pocket app in a browser: Conversas, the Direto, Itens, at 390 and at 1024 px', () => {
  const home = benchHome('tether-remote-web-bolso-')
  const pipe = uniquePipe(home)
  const hostPipe = uniquePipe(home)
  const procHome = join(home, 'procd')
  const shim = join(home, 'shim')
  const cfg = join(home, 'claude-cfg')
  const work = join(home, 'obra')
  const out = join(home, 'web-dist')
  const profile = join(home, 'browser-profile')
  const transcript = join(cfg, 'projects', encodeProjectDir(work), `${SESSION}.jsonl`)
  const logs: string[] = []
  const relayLines: string[] = []
  const webLines: string[] = []
  const pageErrors: string[] = []
  const cspErrors: string[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let procHost: ProcHost | undefined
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
  let slotId = ''
  let channelId = ''

  const shot = async (name: string): Promise<void> => { await page.screenshot({ path: join(shots, `bolso-${name}.png`) }) }
  const text = async (sel: string): Promise<string> => (await page.textContent(sel)) ?? ''
  const directRow = (): string => `.bl-row[data-key="direct:${slotId}"]`
  const roomRow = (): string => `.bl-row[data-key="room:${channelId}"]`
  /** What the conversation of the Direto shows now, row by row. */
  const bubbles = (): Promise<{ kind: string; text: string }[]> => page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.bl-direct .fa-dr-row, .bl-direct .fa-dr-act')].map((r) => ({ kind: r.className.replace('fa-dr-row ', ''), text: r.textContent ?? '' })))
  /** The readers of the slot's Direto at tetherd, as the app's own open counts them (its open and close leave the count as it was). */
  const readersAtTetherd = async (): Promise<number> => {
    const opened = await ext(app, 'direct.open', { slot: slotId }, 'for-agents')
    await ext(app, 'direct.close', { slot: slotId }, 'for-agents')
    return (opened.readers as number) - 1
  }
  /** What the agent's own terminal shows now: the screen the PC draws for its pane. */
  const terminal = async (): Promise<string> => {
    const r = (await app.request({ t: 'read-screen', slotId })).screen
    if (!r) return ''
    const sc = new Screen(r.cols, r.rows)
    sc.write(r.data)
    return sc.text()
  }
  /** The turns the agent's terminal counts (the fake draws one `● …` line per turn it took). */
  const turnsOnTerminal = async (): Promise<number> => ((await terminal()).match(/● /g) ?? []).length
  const appendAgent = (uuid: string, said: string): void =>
    appendFileSync(transcript, JSON.stringify({ type: 'assistant', uuid, timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: said }] } }) + '\n')
  /** The agent of the bench speaks in a channel by the CLI's road (the pipe's `verb` request, with the key of its own pane). */
  const agentSays = async (args: Record<string, unknown>): Promise<void> => {
    const r = (await cli.request({ t: 'verb', ns: 'channels', name: 'say', slotId, args, key: slotKeyOf(shim, slotId) })) as unknown as { verb: VerbResult }
    assert.notEqual(r.verb.isError, true, `say: ${r.verb.text}`)
  }
  /** Writes in the Direto's box and sends, again while the agent's pane is still taking the last message in ("busy"). */
  const sendDirect = async (said: string): Promise<void> => {
    await page.fill('.bl-direct .fa-dr-box', said)
    for (const end = Date.now() + 20_000; ; ) {
      await page.click('.bl-direct .fa-dr-send')
      const done = await eventually(async () => {
        if ((await page.inputValue('.bl-direct .fa-dr-box')) === '') return 'sent'
        if (await page.isVisible('.bl-direct .fa-dr-note')) return 'refused'
        return undefined
      }, 15_000, `an answer to the send of "${said}"`)
      if (done === 'sent') return
      // A refusal keeps the text in the box, with the reason under it.
      assert.equal(await page.inputValue('.bl-direct .fa-dr-box'), said, 'the text stays on a refusal')
      assert.ok((await text('.bl-direct .fa-dr-note')).length > 0)
      if (Date.now() > end) throw new Error(`never sent: ${await text('.bl-direct .fa-dr-note')}\n${logs.slice(-20).join('\n')}`)
      await sleep(500)
    }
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

    // This process IS the bench's tetherd: nothing of the person's tether reaches it; the remote's bench switches come in.
    for (const k of Object.keys(process.env)) if (/^(TETHER_|CLAUDE)/i.test(k) || k === 'NODE_TEST_CONTEXT') { saved[k] = process.env[k]; delete process.env[k] }
    Object.assign(process.env, { TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200', TETHER_TEST_REMOTE_CHANNELS_GAP_MS: '500' })
    mkdirSync(shim, { recursive: true })
    mkdirSync(work, { recursive: true })
    mkdirSync(join(cfg, 'projects', encodeProjectDir(work)), { recursive: true })
    copyFileSync(FIXTURE, transcript)
    const agentPath = keyedAgent(shim, FAKE)
    if (process.platform === 'win32') writeFileSync(join(shim, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${agentPath}" %*\r\n`)
    else writeFileSync(join(shim, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${agentPath}" "$@"\n`, { mode: 0o755 })
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    saved[pathKey] = process.env[pathKey]
    process.env[pathKey] = `${shim}${process.platform === 'win32' ? ';' : ':'}${process.env[pathKey] ?? ''}`
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: cfg, DIRECTFAKE_TRANSCRIPT: transcript, DIRECTFAKE_SESSION: SESSION })

    mkdirSync(procHome, { recursive: true })
    procHost = new ProcHost({ home: procHome, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    door = new DoorHost({ log: (m) => logs.push(m) })
    // Issues and boards are on, as a person who uses them has them; efforts stay off: what is off declares nothing.
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF, enabled: ['issues', 'boards', SHEETS.id], catalog: [...manifests, SHEETS] })
    extHost.activate()
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false,
      transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot, connectProcHost: () => HostClient.open(hostPipe, 5_000, { home: procHome }),
    })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `${relayUrl}/v1/house`, webUrl: pageUrl }), { on: true })
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') break; await sleep(200) }
    assert.equal((await ext(cli, 'remote.status')).link, 'up', `the house at the relay:\n${relayLines.join('\n')}`)

    // The agent: the fake claude, running, with its session; and a channel it is in, with a line of the person.
    slotId = (await cli.request({ t: 'create', kind: 'claude', cwd: work, name: 'conferente', start: true })).slot!.slotId
    await app.request({ t: 'attach', slotId, cols: 100, rows: 30 })
    await eventually(async () => {
      const st = ((await cli.request({ t: 'list' })).slots ?? []).find((x) => x.slotId === slotId)
      return st?.status === 'running' && st.binding?.sessionId === SESSION
    }, 45_000, () => `the fake claude running with its session\n${logs.slice(-30).join('\n')}`)
    channelId = ((await ext(app, 'create', { name: 'obra' }, 'channels')).channel as { id: string }).id
    await ext(app, 'join', { channel: channelId, agent: slotId }, 'channels')
    await ext(app, 'say', { channel: channelId, text: 'Bom dia, pessoal da obra.' }, 'channels')

    const port = await freePort()
    const electronPath = createRequire(import.meta.url)('electron') as string
    const benv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TETHER_|ELECTRON_|CHROME_|CLAUDE|DIRECTFAKE_)/.test(k)) benv[k] = v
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
    // A platform authenticator with user verification, as a phone with a fingerprint reader. It answers by itself.
    cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable', { enableUI: false })
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    })
    // The window is hidden: the page is told it has the focus, as a phone's open app has.
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    // The offer to protect is decided right after pairing: the page must already see the authenticator.
    await page.waitForLoadState('load')
    await page.reload()
    await page.setViewportSize({ width: 390, height: 844 })
  })

  after(async () => {
    await browser?.close().catch(() => undefined)
    killTree(electron)
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    try {
      const slots = (await cli.request({ t: 'list' })).slots ?? []
      await Promise.all(slots.filter((x) => x.pid).map((x) => cli.request({ t: 'stop', slotId: x.slotId }).catch(() => undefined)))
      for (const end = Date.now() + 20_000; Date.now() < end; await sleep(250))
        if (((await cli.request({ t: 'list' }).catch(() => ({ slots: [] }))).slots ?? []).every((x) => !x.pid)) break
    } catch { /* tetherd gone */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    await procHost?.close()
    killTree(relay)
    killTree(web)
    for (const k of ['CLAUDE_CONFIG_DIR', 'DIRECTFAKE_TRANSCRIPT', 'DIRECTFAKE_SESSION', 'TETHER_TEST_REMOTE', 'TETHER_TEST_REMOTE_NOTICE', 'TETHER_TEST_REMOTE_TICK_MS', 'TETHER_TEST_REMOTE_CHANNELS_GAP_MS']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  })

  test('390 px: parear, proteger e destrancar; a casa abre em Conversas, com o Direto do agente e o canal, sem nada da Regência', async () => {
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
    await eventually(async () => {
      if (await page.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await page.click('#unlock', { timeout: 1_500 }).catch(() => undefined)
      return page.isVisible('#app[data-view="home"] .bl[data-link="live"]')
    }, 45_000, 'the house, unlocked and live')

    await page.waitForSelector(directRow(), { timeout: 15_000 })
    await page.waitForSelector(roomRow(), { timeout: 15_000 })
    assert.equal(await page.getAttribute('.bl', 'data-layout'), 'phone')
    assert.equal(await page.getAttribute('.bl', 'data-pane'), 'list')
    // Every name is a title: the agent by its name and its engine's title, the channel by its name.
    assert.match(await text(`${directRow()} .bl-rt`), /^conferente$/)
    assert.match(await text(`${directRow()} .bl-rs`), /Claude/)
    assert.equal(await text(`${roomRow()} .bl-rt`), '#obra')
    assert.equal(await text('.bl-tab[aria-selected="true"]'), 'Conversas')
    assert.match(await text('.bl-where'), /ao vivo/)
    // Nothing of the Regency: neither its casing nor its pane, and no word of it or of a closed app.
    assert.equal(await page.locator('.rr-top, .rg-tree, .rg-tabbar, .rr-snap').count(), 0)
    assert.doesNotMatch(await text('#app'), /Regência|app fechado|quando o app abrir/i)
    assert.equal(await page.title(), 'Conversas · Tether')
    await shot('390-1-conversas')
  })

  test('390 px: o Direto abre na tela inteira com os eventos da conversa, e uma fala nova do agente chega sozinha', async () => {
    await page.click(directRow())
    await page.waitForSelector('.bl[data-pane="detail"] .bl-direct .fa-dr-row', { timeout: 20_000 })
    assert.equal(await page.isVisible('.bl-side'), false, 'one thing on screen at a time')
    assert.equal(await page.isVisible('.bl-top'), false)
    assert.equal(await text('.bl-dt'), 'conferente')
    const first = await bubbles()
    assert.ok(first.some((b) => b.kind === 'me') && first.some((b) => b.kind === 'agent'), `the person's and the agent's lines: ${JSON.stringify(first.slice(0, 4))}`)
    assert.equal(await readersAtTetherd(), 1, 'the Direto is open at tetherd for this device')
    // The newest is at the foot, on screen.
    const last = page.locator('.bl-direct .fa-dr-list > :is(.fa-dr-row, .fa-dr-act)').last()
    await eventually(async () => {
      const box = await last.boundingBox()
      return box !== null && box.y + box.height <= 844
    }, 5_000, 'the newest event on screen')

    appendAgent('bolso-r1', 'Terminei a conferência da laje.')
    await eventually(async () => (await bubbles()).some((b) => b.kind === 'agent' && b.text.includes('Terminei a conferência da laje.')), 15_000, 'the appended line, live')
    await shot('390-2-direto')
  })

  test('390 px: escrever no Direto chega ao agente e ao terminal dele no PC; a pergunta dele vira um cartão e um toque responde', async () => {
    const turns = await turnsOnTerminal()
    await sendDirect('olá do celular')
    await eventually(async () => readFileSync(transcript, 'utf8').includes('"content":"olá do celular"'), 15_000, 'the agent received the text (its transcript has it)')
    // The same conversation on the PC: the agent's pane took the line as typed there (its terminal counts one more turn).
    await eventually(async () => (await turnsOnTerminal()) === turns + 1, 15_000, 'one more turn on the terminal')
    await eventually(async () => (await terminal()).includes('olá do celular'), 15_000, 'the literal text on the PC terminal')
    await eventually(async () => (await bubbles()).some((b) => b.kind === 'me' && b.text.includes('olá do celular')), 15_000, 'the text in the conversation, as the person\'s')

    await sendDirect('pergunta: qual cor?')
    await page.waitForSelector('.bl-direct .fa-dr-card:not([hidden]) .fa-dr-opt', { timeout: 20_000 })
    assert.match(await text('.bl-direct .fa-dr-card-title'), /Qual cor/)
    const opts = await page.locator('.bl-direct .fa-dr-opt').allTextContents()
    assert.ok(opts.some((o) => /Azul/.test(o)) && opts.some((o) => /Verde/.test(o)), opts.join(' | '))
    // "pensando…" never covers a question: the card is what the person sees.
    assert.equal(await page.isVisible('.bl-think'), false)
    // A finger's target: 44 px.
    const box = await page.locator('.bl-direct .fa-dr-opt').first().boundingBox()
    assert.ok(box !== null && box.height >= 44, `the option is ${box?.height} px tall`)
    await shot('390-3-cartao')
    await page.locator('.bl-direct .fa-dr-opt', { hasText: 'Verde' }).click()
    await eventually(async () => (await bubbles()).some((b) => b.kind === 'agent' && b.text.includes('Verde')), 20_000, 'the choice, said by the agent')
    await eventually(async () => !(await page.isVisible('.bl-direct .fa-dr-card')), 10_000, 'the card gone')
    // The tap answered the card on the agent's own screen: the PC's terminal shows the choice, and the card is gone there too.
    await eventually(async () => /escolheu Verde/.test(await terminal()), 10_000, 'the choice on the terminal')
    assert.doesNotMatch(await terminal(), /Enter to select/)
    await shot('390-4-respondido')
  })

  test('390 px: voltar fecha o Direto na casa; uma fala no canal refaz só a linha dele, com uma leitura da lista', async () => {
    await page.click('.bl-back')
    await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
    assert.equal(await page.isVisible('.bl-side'), true)
    await eventually(async () => (await readersAtTetherd()) === 0, 10_000, 'the Direto closed at tetherd')
    await page.waitForSelector(roomRow(), { timeout: 10_000 })
    // The system's back gesture does the same as the arrow.
    await page.click(directRow())
    await page.waitForSelector('.bl[data-pane="detail"] .bl-direct', { timeout: 10_000 })
    await page.evaluate(() => history.back())
    await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
    await eventually(async () => (await readersAtTetherd()) === 0, 10_000, 'closed again')

    // The count per gesture: the rows drawn now are marked; one line in the channel may build one row, never the list.
    await page.waitForSelector(`${roomRow()}`, { timeout: 5_000 })
    await sleep(1_500) // the list at rest (the last notices of the Direto's turn are in)
    await page.evaluate(() => { for (const r of document.querySelectorAll('.bl-list > *')) (r as unknown as { __kept: boolean }).__kept = true })
    const rowsBefore = await page.locator('.bl-list > *').count()
    await agentSays({ canal: channelId, text: 'Laje conferida.', to: ['usuário'] })
    await page.waitForSelector(`${roomRow()}[data-calls]`, { timeout: 15_000 })
    assert.match(await text(`${roomRow()} .bl-rs`), /1 fala para você/)
    assert.equal(await text(`${roomRow()} .bl-cnt`), '1')
    assert.equal(await text('.bl-tab[data-tab="chats"] .bl-cnt'), '1', 'who calls, counted on the tab')
    const built = await page.evaluate(() => [...document.querySelectorAll('.bl-list > *')].filter((r) => !(r as unknown as { __kept?: boolean }).__kept).length)
    assert.equal(await page.locator('.bl-list > *').count(), rowsBefore)
    assert.equal(built, 1, 'one row built for one channel that changed')
    await shot('390-5-chamado')
  })

  test('390 px: Itens lista o que o catálogo declara, até uma feature que o app web não conhece; o que não tem tela abre a tela genérica', async () => {
    await page.click('.bl-tab[data-tab="items"]')
    await page.waitForSelector('.bl-row[data-kind="item"]', { timeout: 10_000 })
    const items = await page.locator('.bl-row[data-kind="item"] .bl-rt').allTextContents()
    // What the product's extensions declare as items today; the list is the catalog's, not the app's.
    for (const name of ['Issues', 'Quadros', 'Notas', 'Prévias', 'Processos', 'Aparelhos', 'Planilhas']) assert.ok(items.includes(name), `Itens shows ${name}: ${items.join(' | ')}`)
    assert.ok(!items.includes('Frentes'), `an extension that is off on the machine declares nothing, and nothing of it shows: ${items.join(' | ')}`)
    assert.ok(!items.some((n) => /^(note|channel|web|terminal)$/i.test(n)), `no raw type as a name: ${items.join(' | ')}`)
    assert.equal(new Set(items).size, items.length, 'each once')
    await shot('390-6-itens')
    // Issues, boards, efforts, notes, previews and processes open their own screens (remote.web-items, remote.web-notes);
    // any other row opens the generic screen: its name as declared, and that it opens on the PC.
    for (const [name, png] of [['Planilhas', '390-7-generica-planilhas'], ['Aparelhos', '390-7-generica-aparelhos']] as const) {
      await page.locator('.bl-row[data-kind="item"]', { hasText: name }).click()
      await page.waitForSelector('.bl[data-pane="detail"] .bl-gen', { timeout: 5_000 })
      assert.equal(await text('.bl-dt'), name)
      assert.equal(await text('.bl-gen h1'), name)
      assert.match(await text('.bl-gen p'), /tether do computador/)
      assert.equal(await page.locator('.bl-gen svg').count(), 1, 'its icon')
      await shot(png)
      await page.click('.bl-back')
      await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
    }
    await page.click('.bl-tab[data-tab="chats"]')
    await page.waitForSelector(directRow(), { timeout: 5_000 })
  })

  test('390 px: o canal abre na conversa de canal do app web, com a caixa de fala', async () => {
    await page.click(roomRow())
    await page.waitForSelector('.bl[data-pane="detail"] .bl-rr .ch-msgs', { timeout: 20_000 })
    await eventually(async () => {
      const said = await text('.bl-rr .ch-msgs')
      return said.includes('Bom dia, pessoal da obra.') && said.includes('Laje conferida.')
    }, 15_000, 'the lines of the channel')
    assert.equal(await text('.bl-dt'), '#obra')
    await page.waitForSelector('.bl-rr .ch-say textarea.ch-field', { timeout: 10_000 })
    await shot('390-8-canal')
    await page.click('.bl-back')
    await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
  })

  test('390 px: o canal aberto fica lido: a marca "para você" e a conta somem da lista e da aba', async () => {
    // The channel was opened at its end in the step before: the house holds it seen, and the list says so.
    const seenOf = async (): Promise<number> => ((await ext(app, 'list', {}, 'channels')).channels as { id: string; seenByUser: number }[]).find((c) => c.id === channelId)!.seenByUser
    const last = Number((await ext(app, 'history', { channel: channelId }, 'channels')).last)
    await eventually(async () => (await seenOf()) >= last, 15_000, `the house holds the channel seen (up to ${last})`)
    await eventually(async () => (await page.locator(`${roomRow()}[data-calls]`).count()) === 0, 15_000, 'the "para você" mark gone from the row')
    assert.doesNotMatch(await text(roomRow()), /para você/)
    assert.equal(await page.locator(`${roomRow()} .bl-cnt`).count(), 0, 'no unread count on the row')
    assert.equal(await page.isVisible('.bl-tab[data-tab="chats"] .bl-cnt'), false, 'nobody calls: no count on the tab')
    await shot('390-9-lido')
  })

  test('1024 px: duas colunas, a lista à esquerda e o Direto, o item ou o canal aberto à direita', async () => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.waitForSelector('.bl[data-layout="tablet"]', { timeout: 10_000 })
    assert.equal(await page.isVisible('.bl-side'), true)
    assert.equal(await page.isVisible('.bl-main'), true)
    assert.match(await text('.bl-pick'), /Escolha/)
    await shot('1024-1-conversas')

    await page.click(directRow())
    await page.waitForSelector('.bl-direct .fa-dr-row', { timeout: 20_000 })
    const side = await page.locator('.bl-side').boundingBox()
    const main = await page.locator('.bl-main').boundingBox()
    assert.ok(side && main && side.width >= 280 && side.x + side.width <= main.x + 1 && main.x + main.width <= 1024, `side ${JSON.stringify(side)} main ${JSON.stringify(main)}`)
    assert.equal(await page.getAttribute(directRow(), 'aria-current'), 'true', 'the open conversation is marked in the list')
    assert.equal(await page.isVisible('.bl-back'), false, 'no way back needed: the list is there')
    assert.equal(await page.isVisible('.bl-top'), true)
    await eventually(async () => (await bubbles()).some((b) => b.text.includes('Verde')), 15_000, 'the same conversation')
    await shot('1024-2-direto')

    // Another conversation takes the right column; the Direto closes at tetherd.
    await page.click(roomRow())
    await page.waitForSelector('.bl-rr[data-tier="tablet"] .ch-msgs', { timeout: 20_000 })
    await eventually(async () => (await text('.bl-rr .ch-msgs')).includes('Laje conferida.'), 15_000, 'the channel at the right')
    await eventually(async () => (await readersAtTetherd()) === 0, 10_000, 'the Direto closed when the channel took its place')
    assert.equal(await page.isVisible('.bl-side'), true)
    await shot('1024-3-canal')

    await page.click('.bl-tab[data-tab="items"]')
    await page.waitForSelector('.bl-row[data-kind="item"]', { timeout: 10_000 })
    const items = await page.locator('.bl-row[data-kind="item"] .bl-rt').allTextContents()
    for (const name of ['Issues', 'Quadros', 'Notas', 'Prévias', 'Processos', 'Aparelhos', 'Planilhas']) assert.ok(items.includes(name), `Itens shows ${name} at 1024: ${items.join(' | ')}`)
    await page.locator('.bl-row[data-kind="item"]', { hasText: 'Planilhas' }).click()
    await page.waitForSelector('.bl-main .bl-gen', { timeout: 5_000 })
    assert.equal(await text('.bl-gen h1'), 'Planilhas')
    assert.match(await text('.bl-gen p'), /tether do computador/)
    assert.equal(await page.isVisible('.bl-side'), true, 'the list stays at the left')
    await shot('1024-4-generica-planilhas')
    await page.locator('.bl-row[data-kind="item"]', { hasText: 'Aparelhos' }).click()
    await eventually(async () => (await text('.bl-gen h1')) === 'Aparelhos' || undefined, 5_000, 'Aparelhos on the generic screen')
    await shot('1024-4-generica-aparelhos')

    // Back to the phone with something open: it takes the whole screen, with its way back.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForSelector('.bl[data-layout="phone"][data-pane="detail"]', { timeout: 10_000 })
    assert.equal(await page.isVisible('.bl-side'), false)
    assert.equal(await page.isVisible('.bl-back'), true)
  })

  test('1024 px: escrever no Direto ao lado da lista chega ao agente e ao terminal dele; o cartão responde com um toque', async () => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.waitForSelector('.bl[data-layout="tablet"]', { timeout: 10_000 })
    await page.click('.bl-tab[data-tab="chats"]')
    await page.click(directRow())
    await page.waitForSelector('.bl-main .bl-direct .fa-dr-row', { timeout: 20_000 })
    assert.equal(await page.isVisible('.bl-side'), true, 'the list stays at the left')
    const turns = await turnsOnTerminal()
    await sendDirect('agora do tablet')
    await eventually(async () => readFileSync(transcript, 'utf8').includes('"content":"agora do tablet"'), 15_000, 'the agent received the text')
    await eventually(async () => (await turnsOnTerminal()) === turns + 1, 15_000, 'one more turn on the terminal')
    await eventually(async () => (await terminal()).includes('agora do tablet'), 15_000, 'the literal text on the PC terminal')
    await eventually(async () => (await bubbles()).some((b) => b.kind === 'me' && b.text.includes('agora do tablet')), 15_000, 'the text in the conversation')

    await sendDirect('pergunta: e no tablet?')
    await page.waitForSelector('.bl-main .bl-direct .fa-dr-card:not([hidden]) .fa-dr-opt', { timeout: 20_000 })
    const box = await page.locator('.bl-direct .fa-dr-opt').first().boundingBox()
    assert.ok(box !== null && box.height >= 44, `the option is ${box?.height} px tall`)
    await shot('1024-5-cartao')
    await page.locator('.bl-direct .fa-dr-opt', { hasText: 'Azul' }).click()
    await eventually(async () => (await bubbles()).some((b) => b.kind === 'agent' && b.text.includes('Azul')), 20_000, 'the choice, said by the agent')
    await eventually(async () => /escolheu Azul/.test(await terminal()), 10_000, 'the choice on the terminal')
    await eventually(async () => !(await page.isVisible('.bl-direct .fa-dr-card')), 10_000, 'the card gone')
    await shot('1024-6-respondido')
  })

  test('nenhum erro de página nem recusa da CSP no caminho todo', () => {
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(cspErrors, [])
  })
})
