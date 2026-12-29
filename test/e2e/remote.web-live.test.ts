// The pocket app live, end to end in a browser: the REAL web client (remote/web, built by its own build.mjs with this bench's
// relay written in, served by bench/serve.ts) in a real Chromium (Electron of the bench, driven over CDP, with a virtual
// platform authenticator that answers by itself), against the REAL relay (remote/relay/, its own process) and a tetherd of
// the bench (home under TETHER_BENCH_DIR or the system temp, never the person's) with the `remote` and `channels` extensions
// and the real portal. The app is a pipe client `app` that makes the channels; an agent is a slot of the bench that speaks by
// the CLI's road (the pipe's `verb` request). The house opens on "Conversas" (remote/web/src/bolso.ts); a channel opens from
// its row in the list.
//
// In order: pair; "Agora não" on the offer to protect (the device only reads); unlock a protected device; a line to the
// person marks its channel's row; offline (only the notice); voting with a short reason; opening the channel that calls her
// marks it seen; at 390 px she speaks (with "@" for whom), reacts, opens a poll, attaches an image; the four sizes captured;
// paging the channel back; locked by the machine and by the device (what waited goes once unlocked); the notices of this
// device; a burst of lines; two windows of the device; a device without the channels' scope; and leaving the device.
// Captures go to REMOTE_SHOTS_DIR (else test/e2e/artifacts): rr3-live-*.png and rr4-*.png.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { after, before, describe, test } from 'node:test'
import { userInfo } from 'node:os'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { VerbResult } from '../../src/daemon/door/types.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { activateWith as activateRemote } from '../../extensions/remote/daemon.ts'
import { manifest as remoteManifest } from '../../extensions/remote/manifest.ts'
import { activate as activateChannels } from '../../extensions/channels/daemon.ts'
import { manifest as channelsManifest } from '../../extensions/channels/manifest.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { guardAppEnv } from './app-env.ts'
import { benchHome, until } from '../unit/remoted.helpers.ts'

const root = resolve(import.meta.dirname, '..', '..')
const shots = resolve(process.env.REMOTE_SHOTS_DIR ?? join(root, 'test', 'e2e', 'artifacts'))
/** Lines the channel holds before the device looks: more than one page (50), so paging back has something to find. */
const LINES = 55
const pad = (n: number): string => String(n).padStart(3, '0')

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>, extName = 'remote'): Promise<Record<string, unknown>> =>
  (await c.request({ t: 'ext-request', ext: extName, name, ...(args ? { args } : {}) })).result as Record<string, unknown>

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** A real PNG of one colour (a picture the browser decodes), made here: signature, IHDR, one IDAT, IEND. */
function pngOf(w: number, h: number, rgb: readonly [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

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
async function eventually<T>(f: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = await f()
    if (v !== undefined) return v
    if (Date.now() > end) throw new Error(`timeout (${ms} ms) waiting for ${what}`)
    await sleep(150)
  }
}

interface VirtualCredential { credentialId: string; signCount: number }
interface DeviceRow { id: string; state: string; biometrics: boolean }

describe('the pocket app live: the real PWA over the real relay, portal and tetherd of the bench', () => {
  const home = benchHome('tether-remote-web-live-')
  const pipe = uniquePipe(home)
  const out = join(home, 'web-dist')
  const profile = join(home, 'browser-profile')
  const logs: string[] = []
  const relayLines: string[] = []
  const webLines: string[] = []
  const env: NodeJS.ProcessEnv = {
    ...process.env, TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: join(home, 'notices.txt'), TETHER_TEST_REMOTE_TICK_MS: '200',
    TETHER_TEST_REMOTE_CHANNELS_GAP_MS: '500',
  }
  /** Web Push (RR4 4.4): on the bench the portal dials only this origin (set in before(); nothing listens there). */
  let pushOrigin = ''
  let door: DoorHost | undefined
  let extHost: DaemonExtensionHost | undefined
  let daemon: Daemon | undefined
  let app: DaemonClient
  let cli: DaemonClient
  let relay: ChildProcess | undefined
  let web: ChildProcess | undefined
  let electron: ChildProcess | undefined
  let browser: Browser | undefined
  let page: Page
  let cdp: CDPSession
  let authenticatorId = ''
  let pageUrl = ''
  let relayUrl = ''
  let channelId = ''
  let extraId = ''
  let memberId = ''
  let auditorId = ''
  /** The device's own speech of step 13, the one it reacts on. */
  let saidSeq = 0
  const pageErrors: string[] = []

  // ---- the house: tetherd of the bench, stopped and started again with the same home --------------------------------

  const startHouse = async (): Promise<void> => {
    const d = new DoorHost({ log: () => {} })
    door = d
    extHost = new DaemonExtensionHost({
      home, log: (m) => logs.push(m), door: d, enabled: [],
      extensions: [
        { manifest: remoteManifest, activate: (api) => activateRemote(api, { env }).disposables },
        { manifest: channelsManifest, activate: (api) => activateChannels(api) },
      ],
    })
    extHost.activate()
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door: d, log: (m) => logs.push(m), panelHost: false })
    extHost.emitStarted()
    app = await DaemonClient.open(pipe, 'app', { home })
    cli = await DaemonClient.open(pipe, 'cli', { home })
  }

  const stopHouse = async (): Promise<void> => {
    try { await ext(app, 'remote.off') } catch { /* already off */ }
    app?.close()
    cli?.close()
    extHost?.dispose()
    extHost = undefined
    await daemon?.close()
    daemon = undefined
    door?.delivery.dispose()
    await door?.mcp.close().catch(() => undefined)
    door = undefined
  }

  const remoteOn = (): Promise<Record<string, unknown>> => ext(app, 'remote.on', { relayUrl: `${relayUrl}/v1/house`, webUrl: pageUrl })

  const houseUp = async (): Promise<void> => {
    for (let i = 0; i < 100; i++) { if ((await ext(cli, 'remote.status')).link === 'up') return; await sleep(200) }
    throw new Error(`the house never came up at the relay:\n${relayLines.join('\n')}`)
  }

  /** An agent of the bench speaks or acts by the CLI's road (the pipe's `verb` request). */
  const agent = async (name: string, args: Record<string, unknown>): Promise<VerbResult> => {
    const r = (await cli.request({ t: 'verb', ns: 'channels', name, slotId: memberId, args })) as unknown as { verb: VerbResult }
    assert.notEqual(r.verb.isError, true, `${name}: ${r.verb.text}`)
    return r.verb
  }

  /** What the house holds of a channel (the app's own reading). */
  const historyOf = async (channel: string): Promise<Record<string, unknown>> => ext(app, 'history', { channel }, 'channels')

  // ---- the page ------------------------------------------------------------------------------------------------------

  const view = (v: string, ms = 20_000): Promise<unknown> => page.waitForSelector(`#app[data-view="${v}"]`, { timeout: ms })
  const shot = async (name: string): Promise<void> => { await page.screenshot({ path: join(shots, `rr3-live-${name}.png`) }) }
  const text = async (sel: string): Promise<string> => (await page.textContent(sel)) ?? ''
  /**
   * A tap on what was just seen on screen, which may go before it lands (the screen moves on its own): a short wait, never
   * the 30 s default that would outlast the check around it.
   */
  const tap = (sel: string): Promise<void> => page.click(sel, { timeout: 1_500 }).catch(() => undefined)
  const msgsHave = (needle: string): Promise<boolean> => page.evaluate((n) => (document.querySelector('.ch-msgs')?.textContent ?? '').includes(n), needle)
  const credentials = async (): Promise<VirtualCredential[]> =>
    ((await cdp.send('WebAuthn.getCredentials', { authenticatorId })) as { credentials: VirtualCredential[] }).credentials
  const devices = async (): Promise<DeviceRow[]> => (await ext(app, 'device.list')).devices as DeviceRow[]
  /** The row of a channel in "Conversas". */
  const roomRow = (id: string): string => `.bl-row[data-key="room:${id}"]`

  /** When the relay's window of meeting points began, and the pairings in it (pairHere). */
  let pairWindowAt = 0
  let pairsInWindow = 0
  /** The code typed on the device, the six digits typed on the machine; resolves on the screen after the pairing. */
  const pairHere = async (): Promise<void> => {
    await view('pair')
    // The relay counts every meeting point tried from one address (the house's listen and the device's D_PAIR, both from
    // localhost here): 5 a minute. A pairing a minute after the first of the window never meets that limit.
    const wait = pairWindowAt + 61_000 - Date.now()
    if (pairsInWindow >= 2 && wait > 0) await sleep(wait)
    if (Date.now() - pairWindowAt > 61_000) { pairWindowAt = Date.now(); pairsInWindow = 0 }
    pairsInWindow++
    const begun = await ext(app, 'pair.begin')
    await page.fill('#pair-code', String(begun.code))
    await page.click('button[type="submit"]')
    await page.waitForSelector('.sas', { timeout: 20_000 }).catch(async (e: Error) => {
      throw new Error(`${e.message}; the page: ${await text('#app')}; the machine: ${JSON.stringify(await ext(app, 'pair.state', { pairId: begun.pairId }))} ${JSON.stringify(await ext(cli, 'remote.status'))}; the relay: ${relayLines.filter((l) => /pair|limit/i.test(l)).slice(-12).join(' | ')}`)
    })
    const sas = (await text('.sas')).replace(/\s/g, '')
    let st: Record<string, unknown> = {}
    for (let i = 0; i < 100 && st.state !== 'waiting-sas'; i++) { st = await ext(app, 'pair.state', { pairId: begun.pairId }); await sleep(100) }
    await ext(app, 'pair.sas', { pairId: begun.pairId, digits: sas })
    await view('list')
  }

  /**
   * Until the house is on screen and live ("Conversas", with its rows): the person taps "Destrancar" when the machine asks
   * for it, and "Tentar agora" while the house is out of reach.
   */
  const toHome = async (ms = 45_000): Promise<void> => {
    await eventually(async () => {
      if (await page.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await tap('#unlock')
      else if (await page.isVisible('.bl-off .bl-btn')) await tap('.bl-off .bl-btn')
      return (await page.isVisible('#app[data-view="home"] .bl[data-link="live"] .bl-row')) || undefined
    }, ms, 'the house, live')
  }

  /**
   * The channel open from its row in "Conversas": on the phone what is open takes the screen, so the way back comes first;
   * from the tablet on, the list stays at the left and the channel opens at the right.
   */
  const openChannel = async (id: string): Promise<void> => {
    // What is open is marked in the list (aria-current), also while the conversation covers it on the phone.
    if ((await page.locator(`${roomRow(id)}[aria-current="true"]`).count()) > 0 && (await page.isVisible('.bl[data-pane="detail"] .bl-rr .ch-msgs'))) return
    await eventually(async () => {
      if (await page.isVisible(roomRow(id))) return true
      if (await page.isVisible('.bl-back')) await tap('.bl-back')
      if (await page.isVisible('.bl-tab[data-tab="chats"][aria-selected="false"]')) await tap('.bl-tab[data-tab="chats"]')
      return undefined
    }, 15_000, `the channel ${id} in "Conversas"`)
    if ((await page.getAttribute(roomRow(id), 'aria-current')) !== 'true') await page.click(roomRow(id))
    await page.waitForSelector('.bl[data-pane="detail"] .bl-rr .ch-msgs', { timeout: 20_000 })
  }

  before(async () => {
    mkdirSync(shots, { recursive: true })
    mkdirSync(profile, { recursive: true })
    // `--shell`: the service worker too (step 18 needs one to ask the browser for a subscription).
    const w = await spawnNode(['remote/web/bench/serve.ts', '--dir', out, '--port', '0', '--shell'], 'web.listening', webLines)
    web = w.proc
    pageUrl = `http://localhost:${Number(w.line.port)}/`
    const relayPort = await freePort()
    relayUrl = `ws://localhost:${relayPort}`
    // A port that was free when taken, so no notice leaves the machine. It must be one benchPushOrigin takes (2 to 5 digits):
    // any other is no bench origin, and the portal refuses the page's subscription as `push-service`.
    pushOrigin = `http://localhost:${await freePort()}`
    env.TETHER_TEST_REMOTE_PUSH_ORIGIN = pushOrigin
    // The relay of an origin is written into its page by the build (spec 3.2): the published bundle, with this bench's relay.
    const b = spawnSync(process.execPath, ['remote/web/build.mjs', '--relay', relayUrl, '--out', out], { cwd: root, encoding: 'utf8' })
    assert.equal(b.status, 0, `web build: ${b.stdout}${b.stderr}`)
    const r = await spawnNode(
      ['remote/relay/src/main.ts', 'serve', '--port', String(relayPort), '--aud', `localhost:${relayPort}`, '--origins', new URL(pageUrl).origin],
      'relay.listening', relayLines)
    relay = r.proc

    await startHouse()
    assert.deepEqual(await remoteOn(), { on: true })
    await houseUp()

    // What the app holds: a channel with a member (an agent's slot, not started) and LINES lines of the person.
    const made = await ext(app, 'create', { name: 'obra' }, 'channels')
    channelId = (made.channel as { id: string }).id
    const created = await cli.request({ t: 'create', kind: 'claude', cwd: home, name: 'conferente', start: false }) as { slot?: { slotId: string } }
    memberId = created.slot!.slotId
    await ext(app, 'join', { channel: channelId, agent: memberId }, 'channels')
    // A second member (a poll that calls it stays open after the person votes) and a second channel (it calls the person
    // while another one is on screen, so its marks are seen only when she opens it).
    const auditor = await cli.request({ t: 'create', kind: 'claude', cwd: home, name: 'auditor', start: false }) as { slot?: { slotId: string } }
    auditorId = auditor.slot!.slotId
    await ext(app, 'join', { channel: channelId, agent: auditorId }, 'channels')
    for (let i = 1; i <= LINES; i++) await ext(app, 'say', { channel: channelId, text: `linha ${pad(i)}` }, 'channels')
    const extra = await ext(app, 'create', { name: 'extra' }, 'channels')
    extraId = (extra.channel as { id: string }).id
    await ext(app, 'join', { channel: extraId, agent: memberId }, 'channels')

    const port = await freePort()
    const electronPath = createRequire(import.meta.url)('electron') as string
    const benv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(TETHER_|ELECTRON_|CHROME_)/.test(k)) benv[k] = v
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
    // A platform authenticator with user verification, as a phone with a fingerprint reader. It answers by itself.
    cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable', { enableUI: false })
    const added = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    })
    authenticatorId = (added as { authenticatorId: string }).authenticatorId
    // The window is hidden: the page is told it has the focus, as a phone's open app has (the focus ring follows it).
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    // The offer is decided once, right after pairing: the page must already see the authenticator (reload after its first load).
    await page.waitForLoadState('load')
    await page.reload()
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  after(async () => {
    await browser?.close().catch(() => undefined)
    killTree(electron)
    await stopHouse().catch(() => undefined)
    killTree(relay)
    killTree(web)
    await removeHome(home)
  })

  test('1. parear: o código digitado no aparelho, os seis dígitos confirmados na máquina', async () => {
    await pairHere()
    await page.waitForSelector('[data-panel="guard"] #guard-skip', { timeout: 10_000 })
    assert.match(await text('[data-panel="guard"]'), /Proteger com PIN, digital ou rosto/)
    const ds = await devices()
    assert.equal(ds.filter((d) => d.state !== 'revoked').length, 1, 'one device on the machine')
    await shot('1-oferta')
  })

  test('2. "Agora não" na oferta de proteger: o aparelho só lê e vai direto a Conversas, sem trancar', async () => {
    await page.click('#guard-skip')
    await view('home')
    await page.waitForSelector(`.bl[data-link="live"] ${roomRow(channelId)}`, { timeout: 20_000 })
    assert.equal(await page.isVisible('[data-panel="lock"]'), false, 'a device that only reads is never asked to unlock')
    assert.equal(await page.isVisible('.bl-top .bl-lock'), false, 'nothing to lock on a device that only reads')
    assert.match(await text('.bl'), /Só leitura: este aparelho não foi protegido ao parear/, 'a device that only reads says why, and what to do')
    await page.setViewportSize({ width: 390, height: 844 })
    await shot('2-so-leitura-390')
    await page.setViewportSize({ width: 1440, height: 900 })
    assert.equal((await credentials()).length, 0, 'no credential was made')
    const [d] = (await devices()).filter((x) => x.state !== 'revoked')
    assert.equal(d!.biometrics, false)
  })

  test('3. destrancar: um aparelho protegido destranca com a biometria (a máquina revoga o que só lia; o novo pareamento aceita a proteção)', async () => {
    const [old] = (await devices()).filter((x) => x.state !== 'revoked')
    await ext(app, 'device.revoke', { device: old!.id })
    await view('pair')
    assert.match(await text('#app'), /desconectado no computador/)
    await pairHere()
    await page.waitForSelector('[data-panel="guard"] #guard-protect', { timeout: 10_000 })
    await page.click('#guard-protect')
    await toHome()
    const creds = await credentials()
    assert.equal(creds.length, 1, 'one credential on the platform authenticator')
    // 1 for the registration, one more for each assertion: the unlock was a real proof.
    assert.ok(creds[0]!.signCount >= 2, `an assertion was made after the registration (signCount ${creds[0]!.signCount})`)
    const [d] = (await devices()).filter((x) => x.state !== 'revoked')
    assert.equal(d!.biometrics, true)
    // Both channels in "Conversas", live; the first opens at the right (1440 px: the list stays at the left).
    for (const [id, name] of [[channelId, '#obra'], [extraId, '#extra']] as const) assert.equal(await text(`${roomRow(id)} .bl-rt`), name)
    assert.match(await text('.bl-where'), /ao vivo/)
    await openChannel(channelId)
    await eventually(async () => (await msgsHave(`linha ${pad(LINES)}`)) || undefined, 15_000, "the channel's newest page at the right")
    await shot('3-conversas')
  })

  // The channel that calls her is not the one on screen: a device that converses marks seen what it shows (step 16).
  test('5. uma fala num canal faz a lista reler as marcas: "para você" e a conta de não lidas chegam sem recarregar', async () => {
    const row = roomRow(extraId)
    assert.equal(await page.locator(`${roomRow(channelId)}[data-calls]`).count(), 0, "the person's own lines call nobody")
    await agent('say', { canal: extraId, text: 'Qual das duas telas de filtro fica?', to: ['usuário'] })
    await page.waitForSelector(`${row}[data-calls]`, { timeout: 15_000 })
    assert.match(await text(`${row} .bl-rs`), /1 fala para você/)
    assert.equal(await text(`${row} .bl-cnt`), '1', 'one line unread')
    await agent('say', { canal: channelId, text: 'Deixei as duas telas no #extra.' })
    await eventually(async () => (await msgsHave('Deixei as duas telas no')) || undefined, 15_000, 'the new line in the open channel')
    await shot('5-marcas')
  })

  test('7. offline: com a máquina fora do alcance, só o aviso; nada da casa fica na tela; ela volta e Conversas também', async () => {
    await ext(app, 'remote.off')
    await page.waitForSelector('.bl[data-link="offline"] .bl-off:not([hidden])', { timeout: 20_000 })
    assert.match(await text('.bl-off'), /Seu tether está offline/)
    assert.equal(await page.isVisible('.bl-body'), false, 'the list and what was open are hidden')
    assert.equal(await page.locator('.bl-row, .ch-msgs').count(), 0, 'nothing of the house is kept on the screen')
    assert.doesNotMatch(await text('#app'), /conferente|linha 0|#obra|#extra/)
    await shot('7-offline')
    assert.deepEqual(await remoteOn(), { on: true })
    await houseUp()
    // The portal came back without its memory of the unlock: the device is asked for presence again.
    await toHome()
    // What was open opens again with the session.
    await openChannel(channelId)
  })

  test('9. votar numa enquete: "não ok" vota na hora e pede a razão curta; a razão vai com o voto', async () => {
    await agent('poll', { canal: channelId, question: 'Subo a ata hoje?', to: ['usuário', 'auditor'] })
    const card = page.locator('.ch-poll[data-state="open"]', { hasText: 'Subo a ata hoje?' })
    await card.waitFor({ timeout: 15_000 })
    assert.equal(await card.locator('button.ch-opt').count(), 2, 'each option votes')
    assert.equal(await card.locator('.ch-pmore').count(), 1)
    await card.locator('button.ch-opt[data-n="2"]').click()
    await page.waitForSelector('.ch-reason .ch-pr-in', { timeout: 10_000 })
    await page.fill('.ch-reason .ch-pr-in', 'falta a revisão')
    await page.press('.ch-reason .ch-pr-in', 'Enter')
    const vote = await eventually(async () => {
      const h = await historyOf(channelId)
      const p = (h.polls as { open?: { question: string; votes: Record<string, { option: number; reason?: string }> } }[]).find((x) => x.open?.question === 'Subo a ata hoje?')
      const v = p?.open?.votes.user
      return v?.reason ? v : undefined
    }, 15_000, 'the vote with its reason in the house')
    assert.deepEqual([vote.option, vote.reason], [2, 'falta a revisão'])
    await eventually(async () => (await card.locator('button.ch-opt.mine[data-n="2"]').count()) === 1 || undefined, 10_000, 'the card says her vote')
    // Closing a poll early is managing the channel: a device with the channels' scope has it from afar.
    await card.locator('.ch-pmore').click()
    await page.waitForSelector('#ctx-menu', { timeout: 5_000 })
    assert.match(await text('#ctx-menu'), /Encerrar agora…/, '"Encerrar agora…" from afar')
    await page.keyboard.press('Escape')
    await card.scrollIntoViewIfNeeded()
    await shot('9-enquete')
  })

  test('16. visto: abrir o canal que chama a pessoa marca o que ela viu, e as marcas mudam na casa e na lista', async () => {
    const row = roomRow(extraId)
    const last = Number((await historyOf(extraId)).last)
    const seenOf = async (): Promise<number> => ((await ext(app, 'list', {}, 'channels')).channels as { id: string; seenByUser: number }[]).find((c) => c.id === extraId)!.seenByUser
    assert.ok((await seenOf()) < last, 'not seen before she looks')
    await openChannel(extraId)
    await eventually(async () => (await msgsHave('Qual das duas telas de filtro fica?')) || undefined, 15_000, 'the channel on screen')
    await eventually(async () => ((await seenOf()) >= last) || undefined, 15_000, 'the house holds it seen')
    await eventually(async () => ((await page.locator(`${row}[data-calls]`).count()) === 0) || undefined, 15_000, 'the "para você" mark goes')
    assert.equal(await page.locator(`${row} .bl-cnt`).count(), 0, 'no unread count left')
    await shot('16-visto')
    await openChannel(channelId)
    await eventually(async () => (await msgsHave('Subo a ata hoje?')) || undefined, 15_000, 'back to the first channel')
  })

  test('13. falar pelo navegador a 390 px: "enviando" na hora, confirmada com o seq, e o canal a tem da moderadora, para quem o "@" disse', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForSelector('.bl[data-layout="phone"]', { timeout: 10_000 })
    // On the phone the list of channels comes first; the channel tapped opens its conversation on the whole screen.
    await openChannel(channelId)
    await page.waitForSelector('.ch-say textarea.ch-field', { timeout: 15_000 })
    // Every state the speech on its way goes through, as the page draws it.
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { __out: string[] }).__out = seen
      new MutationObserver(() => {
        for (const i of document.querySelectorAll<HTMLElement>('.rr-out-i')) { const s = i.dataset.state ?? ''; if (seen[seen.length - 1] !== s) seen.push(s) }
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] })
    })
    const before = Number((await historyOf(channelId)).last)
    await page.click('.ch-field')
    await page.keyboard.type('@conf')
    await page.waitForSelector('.ch-mention-list:not([hidden])', { timeout: 5_000 })
    await page.keyboard.press('Enter')
    await page.keyboard.type('Revisa a ata pelo celular?')
    await page.screenshot({ path: join(shots, 'rr4-13-caixa-390.png') })
    await page.click('.ch-send')
    const line = await eventually(async () => ((await historyOf(channelId)).lines as { seq: number; body: string; to?: string[]; from: { id: string; role: string } }[])
      .find((l) => l.seq > before && l.body.includes('Revisa a ata pelo celular?')), 15_000, 'the speech in the channel')
    saidSeq = line.seq
    assert.deepEqual([line.from.id, line.from.role, line.to, line.body], [userInfo().username, 'moderator', ['conferente'], '@conferente Revisa a ata pelo celular?'])
    await eventually(async () => ((await msgsHave('Revisa a ata pelo celular?')) && !(await page.isVisible('.rr-out-i'))) || undefined, 15_000, 'the line in the conversation, nothing on its way')
    const states = await page.evaluate(() => (window as unknown as { __out: string[] }).__out)
    assert.equal(states[0], 'sending', `shown at once as "enviando" (${states.join(' → ')})`)
    assert.equal(await page.inputValue('.ch-field'), '', 'the box emptied')
    assert.match((await page.textContent('.rr-out + .rr-sr')) ?? '', /Fala enviada/, 'said aloud once')
    await page.screenshot({ path: join(shots, 'rr4-13-enviada-390.png') })
  })

  test('14. reagir pelo "⋯" da fala (a folha do celular) e tirar a reação no próprio selo', async () => {
    const mine = page.locator(`.ch-msgs > .ch-msg[data-seq="${saidSeq}"]`)
    await mine.locator('.ch-msg-more').click()
    await page.waitForSelector('#ctx-menu[data-form="sheet"]', { timeout: 5_000 })
    assert.doesNotMatch(await text('#ctx-menu'), /Calar|Tirar|Encerrar/, 'nothing that manages')
    await page.screenshot({ path: join(shots, 'rr4-14-menu-390.png') })
    await page.locator('#ctx-menu .rr-mi', { hasText: '👍' }).click()
    const tallies = async (): Promise<{ emoji: string; by: { id: string }[] }[]> =>
      (((await historyOf(channelId)).reactions as { seq: number; tallies: { emoji: string; by: { id: string }[] }[] }[]).find((r) => r.seq === saidSeq)?.tallies) ?? []
    await eventually(async () => (await tallies()).some((t) => t.emoji === '👍' && t.by.some((b) => b.id === 'user')) || undefined, 15_000, 'the reaction in the house')
    await mine.locator('.ch-pill.mine').waitFor({ timeout: 10_000 })
    await mine.locator('.ch-pill.mine').click()
    await eventually(async () => ((await tallies()).length === 0) || undefined, 15_000, 'the reaction taken off')
  })

  test('15. abrir enquete pela caixa: o cartão aberto, da moderadora, chamando os membros', async () => {
    await page.click('.ch-pollbtn')
    await page.waitForSelector('.ch-pf:not([hidden]) .ch-pf-q', { timeout: 5_000 })
    await page.fill('.ch-pf-q', 'Subimos hoje à noite?')
    await page.click('.ch-pf-go')
    const line = await eventually(async () => ((await historyOf(channelId)).lines as { seq: number; kind: string; body: string; poll?: { question: string }; from: { role: string } }[])
      .find((l) => l.kind === 'poll' && (l.poll?.question ?? l.body).includes('Subimos hoje à noite?')), 15_000, 'the poll in the channel')
    assert.equal(line.from.role, 'moderator')
    const state = ((await historyOf(channelId)).polls as { seq: number; open?: { to: { id: string }[] } }[]).find((p) => p.seq === line.seq)
    assert.deepEqual(state?.open?.to.map((t) => t.id).sort(), [memberId, auditorId].sort())
    await page.locator('.ch-poll[data-state="open"]', { hasText: 'Subimos hoje à noite?' }).waitFor({ timeout: 15_000 })
  })

  test('17. anexos a 390 px: o clipe anexa uma imagem, a miniatura aparece, abre grande; e a imagem que um agente pôs no canal também', async () => {
    const errors = pageErrors.length
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForSelector('.bl[data-layout="phone"]', { timeout: 10_000 })
    await openChannel(channelId)
    await page.waitForSelector('.ch-say .ch-clip', { timeout: 15_000 })
    // The clip sits beside "Enquete" (the remote's box).
    assert.equal(await page.evaluate(() => document.querySelector('.ch-say .ch-clip')?.nextElementSibling?.classList.contains('ch-pollbtn')), true)
    const png = pngOf(96, 64, [40, 140, 220])
    const before = Number((await historyOf(channelId)).last)
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10_000 }), page.click('.ch-say .ch-clip')])
    await chooser.setFiles({ name: 'obra-celular.png', mimeType: 'image/png', buffer: png })
    await page.waitForSelector('.ch-fchip .ch-fchip-th img[src^="blob:"]', { timeout: 10_000 })
    assert.match(await text('.ch-roomnote'), /Todos os membros do canal poderão ler/)
    await page.fill('.ch-field', 'Foto da obra, do celular.')
    await page.screenshot({ path: join(shots, 'rr4-17-anexo-390.png') })
    await page.click('.ch-send')
    const line = await eventually(async () => ((await historyOf(channelId)).lines as { seq: number; body: string; files?: { name: string; path: string }[] }[])
      .find((l) => l.seq > before && l.body.includes('Foto da obra, do celular.') && l.files?.length), 30_000, 'the speech with its file in the channel')
    assert.equal(line.files![0]!.name, 'obra-celular.png')
    assert.deepEqual(readFileSync(line.files![0]!.path), png, 'the same bytes in the channel folder')
    const thumb = `.ch-msgs > .ch-msg[data-seq="${line.seq}"] .ch-shot`
    await page.waitForSelector(`${thumb} img[src^="blob:"]`, { timeout: 20_000 })
    assert.match((await page.getAttribute(thumb, 'aria-label')) ?? '', /^obra-celular\.png, Imagem · /, 'named by the file')
    await page.locator(thumb).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(shots, 'rr4-17-miniatura-390.png') })
    await page.click(thumb)
    await page.waitForSelector('.ch-viewer .ch-vimg[src^="blob:"]', { timeout: 10_000 })
    assert.equal(await page.getAttribute('.ch-viewer .ch-vimg', 'alt'), 'obra-celular.png')
    const box = (await page.locator('.ch-viewer').boundingBox())!
    assert.deepEqual([Math.round(box.width), Math.round(box.height)], [390, 844], 'the whole screen on a phone')
    const close = (await page.locator('.ch-viewer .ch-vclose').boundingBox())!
    assert.ok(close.width >= 44 && close.height >= 44, `close ${close.width}x${close.height}`)
    assert.equal(await page.isVisible('.ch-viewer .ch-vmenu'), false, 'no file menu from afar')
    await page.screenshot({ path: join(shots, 'rr4-17-grande-390.png') })
    await page.click('.ch-viewer .ch-vclose')
    await page.waitForSelector('.ch-viewer', { state: 'detached', timeout: 5_000 })
    // An image an agent put in the channel: it comes the same way, by its line.
    const agentPng = join(home, 'planta-do-agente.png')
    writeFileSync(agentPng, pngOf(80, 120, [220, 120, 40]))
    const put = await agent('say', { canal: channelId, text: 'A planta, do agente.', files: [agentPng] })
    const agentSeq = (put.data as { seq: number }).seq
    const theirs = `.ch-msgs > .ch-msg[data-seq="${agentSeq}"] .ch-shot`
    await page.waitForSelector(`${theirs} img[src^="blob:"]`, { timeout: 20_000 })
    await page.click(theirs)
    await page.waitForSelector('.ch-viewer .ch-vimg[src^="blob:"]', { timeout: 10_000 })
    assert.equal(await page.getAttribute('.ch-viewer .ch-vimg', 'alt'), 'planta-do-agente.png')
    await page.screenshot({ path: join(shots, 'rr4-17-agente-grande-390.png') })
    await page.keyboard.press('Escape')
    await page.waitForSelector('.ch-viewer', { state: 'detached', timeout: 5_000 })
    assert.deepEqual(pageErrors.slice(errors), [], 'no error on the page')
  })

  test('capturas: a caixa de fala e um cartão de enquete nos quatro tamanhos', async () => {
    // The phone has one thing on screen at a time; from the tablet on, the list at the left and the channel at the right.
    for (const [w, h, layout] of [[390, 844, 'phone'], [1024, 768, 'tablet'], [1440, 900, 'tablet'], [2560, 1440, 'tablet']] as const) {
      await page.setViewportSize({ width: w, height: h })
      await page.waitForSelector(`.bl[data-layout="${layout}"]`, { timeout: 10_000 })
      await openChannel(channelId)
      assert.equal(await page.isVisible('.bl-side'), layout === 'tablet', `the list beside the channel at ${w} px`)
      await page.waitForSelector('.ch-say textarea.ch-field', { timeout: 10_000 })
      await page.fill('.ch-field', 'Combinado: subimos às 21h.')
      // The view may redraw the card while the size changes: the scroll is asked again until a card that stays takes it.
      await eventually(() => page.locator('.ch-poll[data-state="open"]', { hasText: 'Subimos hoje à noite?' }).scrollIntoViewIfNeeded({ timeout: 2_000 }).then(() => true, () => undefined), 10_000, 'the poll card in view')
      await sleep(400)
      await page.screenshot({ path: join(shots, `rr4-${w}.png`) })
    }
    await page.fill('.ch-field', '')
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  test('10. paginar o histórico do canal: subindo, as páginas anteriores chegam até a primeira fala', async () => {
    assert.equal(await msgsHave('linha 001'), false, 'the first line is not on the newest page')
    await eventually(async () => {
      if (await msgsHave('linha 001')) return true
      await page.evaluate(() => {
        const m = document.querySelector<HTMLElement>('.ch-msgs')
        if (m) { m.scrollTop = 0; m.dispatchEvent(new Event('scroll')) }
      })
      if (await page.isVisible('.ch-older')) await tap('.ch-older')
      return undefined
    }, 30_000, 'the first line of the channel, by paging back').catch(async (e: Error) => {
      const state = await page.evaluate((n) => {
        const m = document.querySelector<HTMLElement>('.ch-msgs')
        const rows = [...document.querySelectorAll<HTMLElement>('.ch-msgs [data-seq]')]
        const seqs = rows.map((r) => Number(r.dataset.seq))
        const all = m?.textContent ?? ''
        const missing = Array.from({ length: n },(_, i) => `linha ${String(i + 1).padStart(3, '0')}`).filter((l) => !all.includes(l))
        return { firsts: rows.slice(0, 6).map((r) => `${r.className}#${r.dataset.seq}:${(r.textContent ?? '').slice(0, 50)}`), missing, rows: seqs.length, min: Math.min(...seqs), max: Math.max(...seqs), scrollTop: m?.scrollTop, scrollHeight: m?.scrollHeight, clientHeight: m?.clientHeight, older: document.querySelector('.ch-older') !== null, view: document.getElementById('app')?.dataset.view, link: document.querySelector<HTMLElement>('.bl')?.dataset.link }
      }, LINES)
      throw new Error(`${e.message}; the view: ${JSON.stringify(state)}; errors: ${JSON.stringify(pageErrors)}`)
    })
    const all = await page.evaluate(() => document.querySelector('.ch-msgs')?.textContent ?? '')
    const missing = Array.from({ length: LINES }, (_, i) => `linha ${pad(i + 1)}`).filter((l) => !all.includes(l))
    assert.deepEqual(missing, [], 'every line of the channel, no hole between the pages')
    await shot('10-paginas')
  })

  test('11. trancar: a máquina tranca o aparelho (o portal recomeça sem o destrancado); a tela vira "Trancado", sem nada da casa, e Destrancar devolve', async () => {
    const signs = (await credentials())[0]!.signCount
    await ext(app, 'remote.off')
    assert.deepEqual(await remoteOn(), { on: true })
    await houseUp()
    await eventually(async () => {
      if (await page.isVisible('.bl-off .bl-btn')) await tap('.bl-off .bl-btn')
      return (await page.isVisible('[data-panel="lock"] #unlock:not([disabled])')) || undefined
    }, 40_000, 'the unlock panel')
    assert.match(await text('[data-panel="lock"]'), /Liberar edição/)
    assert.equal(await page.locator('.bl, .bl-row, .ch-msgs').count(), 0, 'nothing of the house while locked')
    await shot('11-trancado')
    await page.click('#unlock')
    await toHome()
    assert.ok((await credentials())[0]!.signCount > signs, 'the unlock was a new proof')
  })

  test('11b. trancar pelo aparelho: "Trancar" na faixa tranca a sessão; destrancada, o que esperava para ser dito vai, uma vez', async () => {
    const signs = (await credentials())[0]!.signCount
    await page.click('.bl-top .bl-lock')
    await page.waitForSelector('[data-panel="lock"] #unlock:not([disabled])', { timeout: 15_000 })
    assert.match(await text('[data-panel="lock"]'), /Liberar edição/)
    assert.equal(await page.locator('.bl, .bl-row, .ch-msgs').count(), 0, 'nothing of the house while locked')
    await page.screenshot({ path: join(shots, 'rr4-11b-trancado.png') })
    // A speech that was waiting for the session (as one cut on its way is): the outbox of this origin holds it.
    const put = await page.evaluate((channel) => {
      const key = Object.keys(localStorage).find((k) => /^tether\.remote\.v1\.[0-9a-f]+\.outbox$/.test(k))
      if (!key) return false
      const box = JSON.parse(localStorage.getItem(key) ?? '{"v":1,"items":[]}') as { v: 1; items: unknown[] }
      const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
      box.items.push({ id, channel, text: 'Esperou o destrancar.', to: [], at: Date.now(), state: 'sending' })
      localStorage.setItem(key, JSON.stringify(box))
      return true
    }, channelId)
    assert.ok(put, 'the outbox of this device is in its storage')
    await page.click('#unlock')
    await toHome()
    assert.ok((await credentials())[0]!.signCount > signs, 'the unlock was a new proof')
    const said = async (): Promise<number> => ((await historyOf(channelId)).lines as { body: string }[]).filter((l) => l.body === 'Esperou o destrancar.').length
    await eventually(async () => ((await said()) === 1) || undefined, 15_000, 'what waited, said once unlocked')
    await sleep(1_500)
    assert.equal(await said(), 1, 'said once')
  })

  // What this step does NOT prove: a real push service (the bench's Electron has none), a notice delivered, the service
  // worker showing it on a locked screen, nor its tap. Those are the unit tests' (remote.webpush, remote.web-push) and
  // remote.talk's (the portal's POST, the cipher and VAPID against a fake push service).
  test('18. avisos neste aparelho, num navegador sem serviço de push: o item junto do "Trancar"; o toque pede a permissão (o diálogo do navegador simulado); o navegador não assina e a tela diz que não ligou; uma assinatura injetada vai da página ao portal e desligar a tira', async () => {
    await toHome()
    await page.waitForSelector('.bl-top .bl-push', { timeout: 10_000 })
    assert.ok(await page.evaluate(() => document.querySelector('.bl-top .bl-push')?.nextElementSibling?.classList.contains('bl-lock') === true), 'beside "Trancar"')
    const pushOf = (): { endpoint: string } | undefined => {
      const reg = JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: { state: string; push?: { endpoint: string } }[] }
      return reg.devices.find((d) => d.state === 'active' && d.push)?.push
    }
    const settled = async (): Promise<string> => eventually(async () => {
      const s = await page.getAttribute('.bl-top .bl-push', 'data-state')
      return s && s !== 'busy' ? s : undefined
    }, 20_000, 'the item settled')
    const card = async (): Promise<string> => {
      await page.click('.bl-top .bl-push')
      await page.waitForSelector('#ctx-menu', { timeout: 5_000 })
      return text('#ctx-menu')
    }
    // The card says what the notices are, where they are now, and offers the one gesture.
    const words = await card()
    assert.match(words, /Avisos neste aparelho/)
    assert.match(words, /Avisa quando um agente espera você ou quando falam com você num canal\./)
    assert.match(words, /Desligados\./)
    await page.screenshot({ path: join(shots, 'rr4-44-avisos-cartao.png') })
    // The bench's browser grants notifications by itself and never shows a dialog, so the page's ask is watched through a
    // stand-in for that dialog: the permission reads "default" until the page asks, and the ask grants it.
    await page.evaluate(() => {
      const w = window as unknown as { __asked: number }
      w.__asked = 0
      let perm: NotificationPermission = 'default'
      Object.defineProperty(Notification, 'permission', { configurable: true, get: () => perm })
      Notification.requestPermission = async () => { w.__asked++; perm = 'granted'; return perm }
    })
    // The tap: the permission is asked there, then the browser is asked to subscribe.
    await page.click('#ctx-menu button.rr-mi')
    const first = await settled()
    assert.deepEqual(await page.evaluate(() => [(window as unknown as { __asked: number }).__asked, Notification.permission]), [1, 'granted'], 'asked once, on the tap')
    if (first === 'on') {
      // A browser with a push service: its endpoint is one of the list (and on the bench no notice is ever sent to it).
      assert.match(pushOf()!.endpoint, /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w.-]+\.push\.apple\.com|[\w.-]+\.notify\.windows\.com)\//)
    } else {
      // Why it did not turn on, asked of the browser itself (the service worker is up; any key will do): it has no push
      // service. The item says it did not turn on and offers the tap again; nothing reached the house.
      const refusal = await page.evaluate(async () => {
        const within = <T,>(p: Promise<T>, what: string): Promise<T> => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error(`${what}: no answer in 8 s`)), 8_000))])
        try {
          const reg = await within(navigator.serviceWorker.ready, 'serviceWorker.ready')
          const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
          const raw = new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey))
          await within(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw }), 'pushManager.subscribe')
          return 'subscribed'
        } catch (e) { return `${(e as Error).name}: ${(e as Error).message}` }
      })
      // Electron answers "AbortError: Registration failed - push service not available". A timeout here would be a bench
      // with no service worker, which proves nothing about the browser.
      assert.notEqual(refusal, 'subscribed', 'the bench\'s browser has no push service')
      assert.doesNotMatch(refusal, /no answer in 8 s/, `the service worker is up and the browser itself refused: ${refusal}`)
      assert.equal(first, 'failed', `the item after the browser refused (${refusal}): ${first}`)
      const said = await card()
      assert.match(said, /Não consegui ligar agora\. Tente de novo\./, `the honest state (${refusal})`)
      assert.match(said, /Ligar avisos/)
      await page.screenshot({ path: join(shots, 'rr4-44-avisos-sem-servico.png') })
      await page.keyboard.press('Escape')
      assert.equal(pushOf(), undefined)
      // From here the page's own path to the portal, with a subscription the bench puts in the page in PushManager's
      // place, as a browser with a push service would give it.
      await page.evaluate(async (endpoint: string) => {
        const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
        const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
        const auth = crypto.getRandomValues(new Uint8Array(16))
        const b64 = (u: Uint8Array): string => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        let current: unknown = null
        const proto = PushManager.prototype as unknown as Record<string, unknown>
        proto.getSubscription = async () => current
        proto.subscribe = async (o: { applicationServerKey: Uint8Array }) => {
          const k = o.applicationServerKey
          current = {
            endpoint, options: { applicationServerKey: k.buffer.slice(k.byteOffset, k.byteOffset + k.byteLength) },
            toJSON: () => ({ endpoint, keys: { p256dh: b64(raw), auth: b64(auth) } }),
            unsubscribe: async () => { current = null; return true },
          }
          return current
        }
      }, `${pushOrigin}/push/web`)
      await card()
      await page.click('#ctx-menu button.rr-mi')
      const second = await settled()
      assert.equal(second, 'on', `the item with the injected subscription: ${second}, "${await text('.bl-top .bl-push')}"`)
      assert.equal(pushOf()?.endpoint, `${pushOrigin}/push/web`, 'the subscription reached the portal and the registry')
    }
    assert.match(await card(), /Ligados\./)
    await page.screenshot({ path: join(shots, 'rr4-44-avisos-ligados.png') })
    // Off: the house forgets it.
    await page.click('#ctx-menu button.rr-mi')
    assert.equal(await settled(), 'off')
    await eventually(async () => pushOf() === undefined || undefined, 10_000, 'the registry forgot the subscription')
    const audit = readFileSync(join(home, 'remote', 'audit.jsonl'), 'utf8')
    assert.match(audit, /"act":"attention\.push-on"[^\n]*"result":"ok"/)
    assert.match(audit, /"act":"attention\.push-off"[^\n]*"result":"ok"/)
    assert.equal(audit.includes('/push/web'), false, 'no endpoint in the audit')
    // The phone: the card is a sheet from the bottom.
    await page.setViewportSize({ width: 390, height: 844 })
    await sleep(300)
    await card()
    assert.equal(await page.getAttribute('#ctx-menu', 'data-form'), 'sheet')
    await page.screenshot({ path: join(shots, 'rr4-44-avisos-390.png') })
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 900 })
    await sleep(300)
  })

  test('12. rajada de eventos não quebra a tela: falas da pessoa e do agente em sequência rápida, e a tela chega ao último estado', async () => {
    await openChannel(channelId)
    const errors = pageErrors.length
    const N = 60
    const burst: Promise<unknown>[] = []
    for (let i = 1; i <= N; i++) {
      burst.push(i % 2 === 0
        ? agent('say', { canal: channelId, text: `rajada ${pad(i)}` })
        : ext(app, 'say', { channel: channelId, text: `rajada ${pad(i)}` }, 'channels'))
    }
    await Promise.all(burst)
    await eventually(async () => (await msgsHave(`rajada ${pad(N)}`)) || undefined, 60_000, 'the last line')
    assert.equal(await page.getAttribute('#app', 'data-view'), 'home')
    assert.equal(await page.getAttribute('.bl', 'data-link'), 'live', 'the session stood (no limit closed it)')
    assert.deepEqual(pageErrors.slice(errors), [], 'no error in the page')
    await shot('12-rajada')
    // More than a page came at once: the view holds the newest page (mergeNewest) and the rest is a scroll up away.
    await eventually(async () => {
      if (await msgsHave('rajada 001')) return true
      await page.evaluate(() => {
        const m = document.querySelector<HTMLElement>('.ch-msgs')
        if (m) { m.scrollTop = 0; m.dispatchEvent(new Event('scroll')) }
      })
      return undefined
    }, 30_000, 'the first line of the burst, by paging back')
    const all = await page.evaluate(() => document.querySelector('.ch-msgs')?.textContent ?? '')
    const missing = Array.from({ length: N }, (_, i) => `rajada ${pad(i + 1)}`).filter((l) => !all.includes(l))
    assert.deepEqual(missing, [], 'every line of the burst, no hole between the pages')
  })

  test('duas abas: a segunda diz que o Tether está aberto em outra janela, "Usar aqui" toma, fechar a dona faz a outra assumir', async () => {
    const ctx = page.context()
    const opened = ctx.waitForEvent('page', { timeout: 20_000 })
    await page.evaluate((u) => { window.open(u, '_blank') }, pageUrl)
    const page2 = await opened
    page2.on('pageerror', (e) => pageErrors.push(`[2] ${String(e)}`))
    // The second window's platform authenticator holds the same credential (one phone, one fingerprint).
    const cdp2 = await ctx.newCDPSession(page2)
    await cdp2.send('WebAuthn.enable', { enableUI: false })
    const a2 = ((await cdp2.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    })) as { authenticatorId: string }).authenticatorId
    for (const c of await credentials()) await cdp2.send('WebAuthn.addCredential', { authenticatorId: a2, credential: c as never })
    await cdp2.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page2.setViewportSize({ width: 1440, height: 900 })
    await page2.waitForSelector('#app[data-view="elsewhere"]', { timeout: 20_000 })
    assert.match((await page2.textContent('#app')) ?? '', /O Tether está aberto em outra janela/)
    assert.equal(await page.getAttribute('#app', 'data-view'), 'home', 'the first window keeps it meanwhile')
    await page2.screenshot({ path: join(shots, 'rr4-abas-outra-janela.png') })
    await page2.click('#app .btn')
    await page.waitForSelector('#app[data-view="elsewhere"]', { timeout: 20_000 })
    await eventually(async () => {
      if (await page2.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await page2.click('#unlock', { timeout: 1_500 }).catch(() => undefined)
      return (await page2.isVisible('#app[data-view="home"] .bl[data-link="live"] .bl-row')) || undefined
    }, 45_000, 'the house in the second window')
    // One authenticator per window, one credential: the first goes on from the count the second reached.
    const [c2] = ((await cdp2.send('WebAuthn.getCredentials', { authenticatorId: a2 })) as { credentials: VirtualCredential[] }).credentials
    await page2.close()
    const [c1] = await credentials()
    if (c1 && c2 && c2.signCount > c1.signCount) {
      await cdp.send('WebAuthn.removeCredential', { authenticatorId, credentialId: c1.credentialId })
      await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: { ...c1, signCount: c2.signCount } as never })
    }
    await toHome()
    assert.equal(await page.getAttribute('#app', 'data-view'), 'home', 'closing the owner gave it back')
  })

  // Last, because nothing after it could read: the device's scopes live in the machine's registry only, so the bench stops
  // tetherd, narrows them there and starts it again (the portal is born with the registry it is given).
  test('8. sem escopo: a tela diz que este aparelho não pode ver as conversas, e não mostra nada delas', async () => {
    await stopHouse()
    const file = join(home, 'remote', 'devices.json')
    const reg = JSON.parse(readFileSync(file, 'utf8')) as { devices: { state: string; scopes: string[] }[] }
    for (const d of reg.devices) if (d.state !== 'revoked') d.scopes = d.scopes.filter((s) => s !== 'chats' && s !== 'channels')
    writeFileSync(file, `${JSON.stringify(reg, null, 2)}\n`)
    await startHouse()
    assert.deepEqual(await remoteOn(), { on: true })
    await houseUp()
    await eventually(async () => {
      if (await page.isVisible('[data-panel="lock"] #unlock:not([disabled])')) await tap('#unlock')
      else if (await page.isVisible('.bl-off .bl-btn')) await tap('.bl-off .bl-btn')
      return (await page.isVisible('#app[data-view="home"] .bl-list .bl-note')) && /não tem permissão para ver as conversas/.test(await text('.bl-list')) || undefined
    }, 45_000, 'the line that says why')
    assert.match(await text('.bl-list'), /Este aparelho não tem permissão para ver as conversas\./)
    assert.equal(await page.locator('.bl-row[data-kind="room"], .bl-row[data-kind="direct"], .ch-msgs').count(), 0, 'no conversation, no page')
    assert.doesNotMatch(await text('.bl'), /conferente|auditor|#obra|#extra|linha 0|rajada/, 'nothing of the channels')
    await shot('8-sem-escopo')
  })

  // After the last reading: the device leaves by itself ("Sair deste aparelho"), and can pair again.
  test('19. sair deste aparelho: o menu da marca pede confirmação, a máquina revoga o aparelho, a chave sai daqui e a tela volta ao pareamento', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    // The phone shows the strip of the house with the list: what is open closes first.
    await eventually(async () => {
      if (await page.isVisible('.bl-back')) await tap('.bl-back')
      return (await page.isVisible('button.bl-brand')) || undefined
    }, 20_000, 'the mark of the house in its strip')
    assert.equal((await devices()).filter((d) => d.state !== 'revoked').length, 1, 'one device on the machine before')
    await page.click('button.bl-brand')
    await page.locator('#ctx-menu .rr-mi', { hasText: 'Sair deste aparelho' }).click()
    assert.match(await text('#ctx-menu'), /pareie de novo/, 'the confirmation says what leaving means')
    await shot('19-confirmar-saida')
    await page.locator('#ctx-menu .rr-mi', { hasText: /^Sair$/ }).click()
    await view('pair')
    assert.match(await text('#app'), /Você saiu deste aparelho/)
    await shot('19-saiu')
    const kept = await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const req = indexedDB.open('tether-remote', 1)
      req.onupgradeneeded = () => { req.result.createObjectStore('houses', { keyPath: 'id' }) }
      req.onsuccess = () => { const all = req.result.transaction('houses').objectStore('houses').getAll(); all.onsuccess = () => { resolve(all.result.length); req.result.close() } }
      req.onerror = () => reject(req.error)
    }))
    assert.equal(kept, 0, 'no house record (nor its keys) is left on the device')
    await eventually(async () => (await devices()).every((d) => d.state === 'revoked') || undefined, 10_000, 'the machine revoked the device')
    // A new pairing starts clean.
    await page.reload()
    await view('pair')
    await pairHere()
    await page.waitForSelector('[data-panel="guard"]', { timeout: 10_000 })
    assert.equal((await devices()).filter((d) => d.state !== 'revoked').length, 1, 'paired again')
  })
})
