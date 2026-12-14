// The pocket app's notes, previews and processes end to end, in a browser (tether de bolso, M5 5b2): the REAL web client
// (remote/web, built with this bench's relay written in, served by bench/serve.ts) in a real Chromium (Electron of the bench
// over CDP, a virtual platform authenticator), against the REAL relay (its own process), a tetherd of the bench in this
// process (own home and pipe, the note and processes extensions on) and tether-procd's host on a pipe of the bench. The app's
// desk map names a note, a markdown and an HTML preview and an image preview; a process of the bench listens on a port.
//
// At 390 px: "Itens" shows Notas, Prévias and Processos (and never Substituições); a note opens, is edited and saved (the file
// changes), the PC's own write reaches the open screen, and a save over a file that changed meets the conflict (nothing
// written, what was typed kept, the reload offered); the previews draw markdown, HTML in a frame sandboxed with no script
// and an image from its bytes; a process shows its state, its port and its history, and stops and starts from afar. At 1024
// px: the list at the left and the thing at the right. Without items:write the note only reads.
// Captures go to REMOTE_SHOTS_DIR (else test/e2e/artifacts) as notes-*.png.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/remote.web-notes.test.ts
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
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

/** A PNG of w x h pixels in one colour (zlib's deflate and crc32: a real image the browser decodes). */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: w }, () => Buffer.from(rgb)))])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

describe('the pocket app\'s notes, previews and processes in a browser (5b2), at 390 and at 1024 px', () => {
  const home = benchHome('tether-remote-web-notes-')
  const pipe = uniquePipe(home)
  const hostPipe = uniquePipe(home)
  const procHome = join(home, 'procd')
  const out = join(home, 'web-dist')
  const profile = join(home, 'browser-profile')
  const folder = join(home, 'obra')
  const notePath = join(folder, 'plano.md')
  const htmlPath = join(folder, 'pagina.html')
  const imgPath = join(folder, 'foto.png')
  const PROC = 'bench-api'
  const logs: string[] = []
  const relayLines: string[] = []
  const webLines: string[] = []
  const pageErrors: string[] = []
  const cspErrors: string[] = []
  const saved: Record<string, string | undefined> = {}
  let daemon: Daemon | undefined
  let extHost: DaemonExtensionHost | undefined
  let door: DoorHost | undefined
  let procHost: ProcHost | undefined
  let relay: ChildProcess | undefined
  let web: ChildProcess | undefined
  let electron: ChildProcess | undefined
  let browser: Browser | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let page: Page
  let cdp: CDPSession
  let pageUrl = ''
  let procPort = 0

  const shot = async (name: string): Promise<void> => { await page.screenshot({ path: join(shots, `notes-${name}.png`) }) }
  const text = async (sel: string): Promise<string> => (await page.textContent(sel)) ?? ''
  const procNow = async (): Promise<string | undefined> => ((await cli.request({ t: 'proc-info', name: PROC })) as unknown as { proc?: { status: string } }).proc?.status
  const unlocked = async (): Promise<void> => {
    await eventually(async () => {
      if (await page.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await page.click('#unlock', { timeout: 1_500 }).catch(() => undefined)
      return page.isVisible('#app[data-view="home"] .bl[data-link="live"]')
    }, 45_000, 'the house, unlocked and live')
  }
  /** "Itens" › one row's list (`note`, `note.previews`, `processes`). */
  const enter = async (row: string): Promise<void> => {
    if (await page.isVisible('[data-act="up"]')) await page.click('[data-act="up"]')
    await page.click('.bl-tab[data-tab="items"]')
    await page.click(`.bl-row[data-key="item:${row}"]`)
    await page.waitForSelector('.bl-up', { timeout: 10_000 })
  }
  const back = async (): Promise<void> => {
    await page.click('.bl-back')
    await page.waitForSelector('.bl[data-pane="list"]', { timeout: 5_000 })
  }

  before(async () => {
    mkdirSync(shots, { recursive: true })
    mkdirSync(profile, { recursive: true })
    mkdirSync(folder, { recursive: true })
    writeFileSync(notePath, '# Plano\n\nprimeira versão\n')
    writeFileSync(htmlPath, [
      '<!doctype html><html><head><title>Página</title></head><body>',
      '<h1 id="t">Relatório da obra</h1><p id="x">tudo <b>certo</b></p>',
      // Would mark the frame and the app if it ran: the sandbox has no allow-scripts.
      '<script>document.body.dataset.ran = "1"; try { parent.document.body.dataset.pwned = "1" } catch (e) {}</script>',
      '</body></html>',
    ].join('\n'))
    writeFileSync(imgPath, png(48, 32, [220, 80, 40]))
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
    mkdirSync(procHome, { recursive: true })
    procHost = new ProcHost({ home: procHome, pipe: hostPipe, store: hostStore })
    await procHost.listen()
    door = new DoorHost({ log: (m) => logs.push(m) })
    extHost = new DaemonExtensionHost({ home, log: (m) => logs.push(m), door, disabled: OFF, enabled: ['note', 'processes', 'search', 'remote'] })
    extHost.activate()
    daemon = await startDaemon({
      home, pipe, memoryIntervalMs: 0, door, log: (m) => logs.push(m), panelHost: false, transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot,
      connectProcHost: () => HostClient.open(hostPipe, 5_000, { home: procHome }),
    })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
    // The app's desk map: a note and its markdown preview in a desk, an HTML preview, and an image preview in the drawer.
    const map: DeskMap = {
      desks: [{ id: 'd1', name: 'Obra', kind: 'queue', panes: [
        { id: 'note:n1', type: 'note', title: 'plano.md', file: notePath },
        { id: 'preview:p1', type: 'md-preview', title: 'Prévia: plano.md', file: notePath },
        { id: 'preview:h1', type: 'html-preview', title: 'Prévia: pagina.html', file: htmlPath },
      ] }],
      drawer: [{ id: 'preview:i1', type: 'image-preview', title: 'Prévia: foto.png', file: imgPath }],
    }
    await app.request({ t: 'desk-map', map })
    assert.deepEqual(await ext(app, 'remote.on', { relayUrl: `${relayUrl}/v1/house`, webUrl: pageUrl }), { on: true })
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') break; await sleep(200) }
    assert.equal((await ext(cli, 'remote.status')).link, 'up', `the house at the relay:\n${relayLines.join('\n')}`)

    // A process of the bench that listens on a port.
    procPort = await freePort()
    const recipe = { command: process.execPath, args: ['-e', `require('http').createServer((q, s) => s.end('ok')).listen(${procPort}, 'localhost')`], cwd: home, ports: [procPort], description: 'a API da obra' }
    assert.equal((await cli.request({ t: 'proc-start', name: PROC, recipe })).proc!.status, 'running')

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
    page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Trusted Type|style-src/i.test(m.text())) cspErrors.push(`${m.location().url}: ${m.text()}`) })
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
    try { await cli.request({ t: 'proc-stop', name: PROC, force: 'fim da bancada' }) } catch { /* gone */ }
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    await door?.mcp.close().catch(() => {})
    await daemon?.close()
    await procHost?.close()
    killTree(relay)
    killTree(web)
    for (const k of ['TETHER_TEST_REMOTE', 'TETHER_TEST_REMOTE_NOTICE', 'TETHER_TEST_REMOTE_TICK_MS']) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
    await removeHome(home)
  })

  test('390 px: parear e destrancar; Itens tem Notas, Prévias e Processos, e Substituições não', async () => {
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

    await page.click('.bl-tab[data-tab="items"]')
    await page.waitForSelector('.bl-row[data-kind="item"]', { timeout: 10_000 })
    const items = await page.locator('.bl-row[data-kind="item"] .bl-rt').allTextContents()
    for (const name of ['Notas', 'Prévias', 'Processos']) assert.ok(items.includes(name), `Itens shows ${name}: ${items.join(' | ')}`)
    assert.ok(!items.includes('Substituições'), `the search's replace preview stays on the PC: ${items.join(' | ')}`)
    assert.equal(new Set(items).size, items.length, 'each once')
    await shot('390-1-itens')
  })

  test('390 px: uma nota abre, é editada e salva; a mudança do PC chega sozinha; o conflito aparece e nada é gravado por cima', async () => {
    await enter('note')
    await page.waitForSelector('.bl-row[data-key="note:note:n1"]', { timeout: 15_000 })
    assert.equal(await text('.bl-row[data-key="note:note:n1"] .bl-rt'), 'plano.md')
    assert.match(await text('.bl-row[data-key="note:note:n1"] .bl-rs'), /Nota · mesa Obra/)
    assert.equal(await page.locator('.bl-row[data-kind="preview"]').count(), 0, 'the previews are in their own list')
    await shot('390-2-notas')
    await page.click('.bl-row[data-key="note:note:n1"]')
    await page.waitForSelector('.bl[data-pane="detail"] .it-note-s .it-note-in', { timeout: 15_000 })
    assert.equal(await page.inputValue('.it-note-in'), '# Plano\n\nprimeira versão\n')
    await eventually(async () => (await text('.bl-dt')) === 'plano.md', 5_000, 'the note named in the head')
    assert.equal(await page.isVisible('.it-note-s .it-ro'), false, 'the device may write')

    // Edit and save: the file on the machine changes.
    await page.fill('.it-note-in', '# Plano\n\nsegunda versão, do celular\n')
    await page.waitForSelector('.it-dirty:not([hidden])')
    await shot('390-3-nota-editada')
    await page.click('.it-save')
    await eventually(async () => readFileSync(notePath, 'utf8') === '# Plano\n\nsegunda versão, do celular\n', 15_000, 'the file written')
    await page.waitForSelector('.it-dirty[hidden]', { state: 'attached', timeout: 10_000 })
    assert.match(await text('.it-note-s .it-note'), /Salvo/)

    // The PC writes the note (the app's own write): the open screen, with no edits, reads it again by itself.
    const r = await ext(app, 'read', { paneId: 'note:n1' }, 'note')
    await ext(app, 'write', { paneId: 'note:n1', text: '# Plano\n\nterceira versão, do PC\n', base: r.base }, 'note')
    await eventually(async () => (await page.inputValue('.it-note-in')) === '# Plano\n\nterceira versão, do PC\n', 15_000, 'the PC\'s change, live')

    // With edits: the PC's change keeps the box as typed and says so.
    await page.fill('.it-note-in', '# Plano\n\nminha versão\n')
    const r2 = await ext(app, 'read', { paneId: 'note:n1' }, 'note')
    await ext(app, 'write', { paneId: 'note:n1', text: '# Plano\n\nquarta versão, do PC\n', base: r2.base }, 'note')
    await page.waitForSelector('.it-away:not([hidden])', { timeout: 15_000 })
    assert.equal(await page.inputValue('.it-note-in'), '# Plano\n\nminha versão\n', 'what she typed stays')

    // Saving meets the conflict: nothing written, the box kept, the reload offered.
    await page.click('.it-save')
    await page.waitForSelector('.it-conflict:not([hidden])', { timeout: 15_000 })
    assert.match(await text('.it-conflict'), /mudou no computador/)
    assert.equal(readFileSync(notePath, 'utf8'), '# Plano\n\nquarta versão, do PC\n', 'nothing written over the PC\'s change')
    assert.equal(await page.inputValue('.it-note-in'), '# Plano\n\nminha versão\n')
    await shot('390-4-conflito')

    // The file changed on disk with no notice at all (another editor): the save meets the conflict the same way.
    await page.click('.it-reload')
    await eventually(async () => (await page.inputValue('.it-note-in')) === '# Plano\n\nquarta versão, do PC\n', 15_000, 'the PC\'s version reloaded')
    assert.equal(await page.isVisible('.it-conflict'), false)
    writeFileSync(notePath, '# Plano\n\nde outro editor\n')
    await page.fill('.it-note-in', '# Plano\n\nde novo eu\n')
    await page.click('.it-save')
    await page.waitForSelector('.it-conflict:not([hidden])', { timeout: 15_000 })
    assert.equal(readFileSync(notePath, 'utf8'), '# Plano\n\nde outro editor\n')
    await back()
  })

  test('390 px: as prévias: markdown renderizado, HTML numa moldura sem scripts, imagem pelos bytes', async () => {
    await enter('note.previews')
    await page.waitForSelector('.bl-row[data-key="preview:preview:h1"]', { timeout: 15_000 })
    assert.equal(await page.locator('.bl-row[data-kind="note"]').count(), 0, 'the notes are in their own list')
    assert.equal(await page.locator('.bl-row[data-kind="preview"]').count(), 3)

    await page.click('.bl-row[data-key="preview:preview:p1"]')
    await page.waitForSelector('.it-preview-s .it-preview .it-md .ch-md-h1', { timeout: 15_000 })
    assert.equal(await text('.it-preview .it-md .ch-md-h1'), 'Plano', 'markdown, never raw markup')
    assert.equal(await page.locator('.it-preview-s :is(textarea, .it-save)').count(), 0, 'a preview only reads')
    await shot('390-5-previa-md')
    await back()

    await page.click('.bl-row[data-key="preview:preview:h1"]')
    await page.waitForSelector('.it-preview iframe.it-frame', { timeout: 15_000 })
    const frameEl = page.locator('.it-preview iframe.it-frame')
    assert.equal(await frameEl.getAttribute('sandbox'), '', 'sandboxed with every permission off: no allow-scripts, no allow-same-origin')
    assert.match((await frameEl.getAttribute('src')) ?? '', /^blob:/)
    const frame = await until(async () => (await frameEl.elementHandle())?.contentFrame(), 10_000, 'the preview\'s frame')
    await eventually(async () => (await frame!.locator('#t').textContent().catch(() => null)) === 'Relatório da obra', 10_000, 'the HTML drawn in the frame')
    await sleep(300)
    assert.equal(await frame!.evaluate(() => document.body.dataset.ran ?? null), null, 'its script never ran')
    assert.equal(await page.evaluate(() => document.body.dataset.pwned ?? null), null, 'nothing reached the app')
    assert.equal(await frame!.evaluate(() => origin), 'null', 'an opaque origin')
    await shot('390-6-previa-html')
    await back()

    await page.click('.bl-row[data-key="preview:preview:i1"]')
    await page.waitForSelector('.it-preview img.it-img', { timeout: 15_000 })
    await eventually(async () => (await page.locator('.it-img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)) === 48, 10_000, 'the image decoded')
    assert.match((await page.getAttribute('.it-img', 'src')) ?? '', /^blob:/)
    await shot('390-7-previa-imagem')
    await back()
  })

  test('390 px: Processos lista o processo; a ficha diz estado, porta e histórico; parar e iniciar chegam à máquina', async () => {
    await enter('processes')
    await page.waitForSelector(`.bl-row[data-key="proc:${PROC}"]`, { timeout: 15_000 })
    assert.match(await text(`.bl-row[data-key="proc:${PROC}"] .bl-rs`), /rodando/)
    await shot('390-8-processos')
    await page.click(`.bl-row[data-key="proc:${PROC}"]`)
    await page.waitForSelector('.it-proc .it-title', { timeout: 15_000 })
    assert.equal(await text('.it-proc .it-title'), PROC)
    const facts = await text('.it-proc .it-fields')
    assert.match(facts, /rodando/)
    assert.match(facts, new RegExp(`:${procPort}`))
    assert.match(facts, /a API da obra/)
    assert.match(await text('.it-proc .it-activity'), /iniciou/)
    assert.equal(await page.isVisible('.it-proc .it-ro'), false, 'the device may manage processes')
    await shot('390-9-processo')

    await page.click('.it-proc-stop')
    await eventually(async () => (await procNow()) !== 'running', 20_000, 'the process stopped at the machine')
    await page.waitForSelector('.it-proc-start', { timeout: 20_000 })
    assert.match(await text('.it-proc .it-chips'), /parado|encerrou/)
    await page.click('.it-proc-start')
    await eventually(async () => (await procNow()) === 'running', 20_000, 'the process running again')
    await page.waitForSelector('.it-proc-stop', { timeout: 20_000 })
    await shot('390-10-processo-reiniciado')
    await back()
  })

  test('1024 px: a lista à esquerda e a nota, a prévia e o processo à direita', async () => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.waitForSelector('.bl[data-layout="tablet"]', { timeout: 10_000 })
    await enter('note')
    await page.click('.bl-row[data-key="note:note:n1"]')
    await page.waitForSelector('.bl-main .it-note-s .it-note-in', { timeout: 15_000 })
    const side = await page.locator('.bl-side').boundingBox()
    const main = await page.locator('.bl-main').boundingBox()
    assert.ok(side && main && side.width >= 280 && side.x + side.width <= main.x + 1, `side ${JSON.stringify(side)} main ${JSON.stringify(main)}`)
    await page.fill('.it-note-in', '# Plano\n\nda mesa larga\n')
    await page.click('.it-save')
    // A fresh screen read the file as it is now: the save goes.
    await eventually(async () => readFileSync(notePath, 'utf8') === '# Plano\n\nda mesa larga\n', 15_000, 'saved at the tablet')
    await shot('1024-1-nota')

    await enter('note.previews')
    await page.click('.bl-row[data-key="preview:preview:h1"]')
    await page.waitForSelector('.bl-main iframe.it-frame[sandbox=""]', { timeout: 15_000 })
    await sleep(500)
    await shot('1024-2-previa-html')
    await page.click('.bl-row[data-key="preview:preview:p1"]')
    await page.waitForSelector('.bl-main .it-preview .it-md .ch-md-h1', { timeout: 15_000 })
    await shot('1024-3-previa-md')
    await page.click('.bl-row[data-key="preview:preview:i1"]')
    await page.waitForSelector('.bl-main .it-preview img.it-img', { timeout: 15_000 })
    await shot('1024-4-previa-imagem')

    await enter('processes')
    await page.click(`.bl-row[data-key="proc:${PROC}"]`)
    await page.waitForSelector('.bl-main .it-proc .it-fields', { timeout: 15_000 })
    await shot('1024-5-processo')
  })

  test('sem items:write a nota só lê e diz isso na tela', async () => {
    const devices = ((await ext(app, 'device.list')).devices as { id: string; state: string; scopes: string[] }[]).filter((d) => d.state !== 'revoked')
    assert.equal(devices.length, 1, JSON.stringify(devices))
    const dev = devices[0]!
    await ext(app, 'device.scopes', { device: dev.id, scopes: dev.scopes.filter((s) => s !== 'items:write') })
    await page.reload()
    await unlocked()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForSelector('.bl[data-layout="phone"]', { timeout: 10_000 })
    await enter('note')
    await page.click('.bl-row[data-key="note:note:n1"]')
    await page.waitForSelector('.it-note-s .it-ro', { state: 'visible', timeout: 15_000 })
    assert.match(await text('.it-note-s .it-ro'), /Só leitura/)
    assert.equal(await page.locator('.it-note-in').evaluate((t: HTMLTextAreaElement) => t.readOnly), true)
    assert.equal(await page.isVisible('.it-save'), false)
    await shot('390-11-nota-so-leitura')
    await back()
  })

  test('nenhum erro de página nem recusa da CSP no caminho todo', () => {
    assert.deepEqual(pageErrors, [])
    assert.deepEqual(cspErrors, [])
  })
})
