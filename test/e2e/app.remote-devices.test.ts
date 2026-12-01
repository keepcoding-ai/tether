// E2E of "Aparelhos" (RR2.2): a tetherd of the bench in this process (home under TETHER_BENCH_DIR or the system temp, never
// the person's) with the `remote` extension and its REAL portal (src/remoted/main.ts), a fake relay in this process that
// checks the house for real (test/unit/remoted.helpers.ts), test devices made of DevicePairing / DeviceHandshake, and the real
// app on the same pipe, hidden window. Played in order:
//   1. the top bar's state icon says "off"; a click brings the Regency's "Sistema › Aparelhos" forward;
//   2. the relay section (RR8): "Relay próprio" without a relay, or with one the transport rules refuse, says why in words and
//      cannot go; with the bench relay typed, "Ligar" switches it on and the icon says nobody is connected;
//   3. pairing at 1440 px: QR and the 12-digit code with the 2-minute clock; without the phone app's address the card says
//      the code has to be typed and the QR carries the fragment alone; the device arrives, the card shows its declared
//      name, what it may do and the field; wrong digits count (the portal refuses), the right ones pair it; its row says
//      "Ligado agora há…" with "Encerrar sessão", and the icon counts it;
//   3b. "Relay da Keep" is not up yet: its option disabled with "Ainda não disponível.", no text to accept, no button. With a
//      device paired, another own relay (another localhost port) opens the warning that the paired devices will not get in
//      any more, with "Trocar de relay"; "Cancelar" changes nothing (the device still active and connected, the own relay
//      still served). No other relay is ever reached;
//   4. pairing at 390 px (phone tier), with the phone app's address configured: the QR carries `<webUrl>#pair=…`; the same
//      card, 44 px targets, no horizontal scroll, the "Aparelhos" tab whole; the icon counts DEVICES (one has 2 sessions);
//   5. cancel: a code begun and cancelled closes the card;
//   6. "Encerrar sessão" asks first; then only that device falls (CLOSE 0x01), its row says "Desligado", it is not revoked
//      and it connects again;
//   7. "Revogar aparelho" asks first; then the device's session falls and its row goes;
//   8. "Desligar a remota" asks first; then every session falls and the icon says off; "Relay próprio" (its relay remembered,
//      nothing to type) and "Ligar" bring it back, the pairings kept.
// Captures: C:/atrium/.tmp/tether-agents/onda-3/regencia-remota/capturas/rr22b-*.png.
// Run: npm run app:build && env -u TETHER_USER_DIR node --test --test-force-exit --test-concurrency=1 test/e2e/app.remote-devices.test.ts
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { activateWith } from '../../extensions/remote/daemon.ts'
import { manifest } from '../../extensions/remote/manifest.ts'
import { KEEP_RELAY, RELAY_CHANGE_WARNING } from '../../extensions/remote/rules.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome, FakeRelay, TestDevice, until as untilSync, type DeviceSession } from '../unit/remoted.helpers.ts'
import { killElectron } from './electron.ts'

type Snap = {
  head: string; acts: string[]; ask?: string; paints: number
  relay: { choice: string; current: string; text: string; acts: string[]; fields: boolean }
  rows:{ id: string; text: string; state?: string; acts: string[]; panel?: string }[]
  pair?: { phase: string; title: string; code: string; clock: string; qr: boolean; qrText?: string; text: string; typing: boolean }
}
const WEB = 'https://remota.exemplo/app/'
type Icon = { kind: string; state: string; badge?: number; title: string }
type Hooks = {
  activeDesk(): string
  runCommand(id: string): Promise<string>
  ext: {
    remote: { devices(): Snap | undefined; icon(): Icon; refresh(): Promise<void>; reveal(): boolean }
    regency: { system(): { column: string; section: string } | undefined; openSystem(section?: string | false): void; tier(): string | undefined }
  }
}
declare const window: { __tether: Hooks }
declare const document: { documentElement: { scrollWidth: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const SHOTS = 'C:/atrium/.tmp/tether-agents/onda-3/regencia-remota/capturas'
const DESK = 'regency.main'

const ext = async (c: DaemonClient, name: string, args?: Record<string, unknown>): Promise<Record<string, unknown>> =>
  (await c.request({ t: 'ext-request', ext: 'remote', name, ...(args ? { args } : {}) })).result as Record<string, unknown>

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER_')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await page.waitForFunction(() => typeof window.__tether.ext?.remote?.devices === 'function' && typeof window.__tether.ext?.regency?.system === 'function')
  return { app, page }
}

test('remote devices: icon, Aparelhos, pairing with the six digits typed, revoke, off, on', { timeout: 600_000 }, async () => {
  mkdirSync(SHOTS, { recursive: true })
  assert.ok(existsSync(mainPath), 'npm run app:build first')
  const home = benchHome('tether-remote-app-')
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['regency', 'efforts'] } })) // both are off until the settings turn them on (the test reads the Regency's Sistema > Aparelhos)
  const pipe = uniquePipe(home)
  const noticeFile = join(home, 'notices.txt')
  const logs: string[] = []
  const env: NodeJS.ProcessEnv = { ...process.env, TETHER_TEST_REMOTE: '1', TETHER_TEST_REMOTE_NOTICE: noticeFile, TETHER_TEST_REMOTE_TICK_MS: '200' }
  delete env.NODE_TEST_CONTEXT
  const door = new DoorHost({ log: () => {} })
  const relay = await FakeRelay.start()
  const extHost = new DaemonExtensionHost({ home, log: m => logs.push(m), door, extensions: [{ manifest, activate: api => activateWith(api, { env }).disposables }] })
  extHost.activate()
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, door, log: m => logs.push(m) })
  extHost.emitStarted()
  const cli = await DaemonClient.open(pipe, 'cli', { home })
  let app: ElectronApplication | undefined
  const sessions: DeviceSession[] = []
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    const until = async (what: string, fn: () => Promise<unknown>, ms = 15_000): Promise<void> => {
      const end = Date.now() + ms
      let last: unknown
      while (Date.now() < end) { try { if (await fn()) return } catch (e) { last = e } await page.waitForTimeout(120) }
      throw new Error(`timeout: ${what}${last ? ` (${(last as Error).message})` : ''}\n${logs.slice(-15).join('\n')}`)
    }
    const snap = async (): Promise<Snap> => (await page.evaluate(() => window.__tether.ext.remote.devices()))!
    const icon = (): Promise<Icon> => page.evaluate(() => window.__tether.ext.remote.icon())
    const refresh = (): Promise<void> => page.evaluate(() => window.__tether.ext.remote.refresh())
    const sys = (): Promise<{ column: string; section: string } | undefined> => page.evaluate(() => window.__tether.ext.regency.system())
    const card = page.locator('.rr-pair')
    const shot = async (name: string): Promise<void> => { await page.waitForTimeout(250); await page.screenshot({ path: join(SHOTS, `rr22b-${name}.png`) }) }
    const row = async (id: string): Promise<Snap['rows'][number] | undefined> => (await snap()).rows.find(r => r.id === id)
    const head = (id: string) => page.locator(`.rr-head button[data-rr="${id}"]`)
    const rowAct = (id: string, act: string) => page.locator(`.rg-sr.device[data-device="${id}"] .rg-sr-h button[data-rr="${act}"]`)
    const askGo = (act: string) => page.locator(`.rg-sr-x button[data-rr="${act}-go"]`)
    const relayOpt = (id: 'off' | 'keep' | 'own') => page.locator(`.rr-relay input[value="${id}"]`)
    const relayBtn = (id: string) => page.locator(`.rr-relay button[data-rr="${id}"]`)
    const regDevices = (): { deviceId: string; state: string; name: string }[] =>
      (JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: { deviceId: string; state: string; name: string }[] }).devices

    /** Pairs one test device through the screen: the code read from the card, the device's SAS typed on the machine. */
    const pairOne = async (name: string, width: number, web?: string): Promise<{ id: string; session: DeviceSession; device: TestDevice }> => {
      await head('pair').click()
      await until('the card with the QR and the code', async () => { const p = (await snap()).pair; return p?.phase === 'code' && p.qr && /^\d{15}$/.test(p.code) })
      const p = (await snap()).pair!
      assert.match(p.clock, /^(2:00|1:5\d)$/, `the 2-minute clock (${p.clock})`)
      if (web) {
        assert.ok(p.qrText?.startsWith(`${web}#pair=`), `the QR carries the app's address (${p.qrText?.slice(0, 40)})`)
        assert.match(p.text, /aponte a câmera para o QR \(ele abre o tether remoto\), ou abra o tether remoto e digite o código/)
      } else {
        assert.match(p.qrText ?? '', /^#pair=/, 'without the address the QR carries the fragment alone')
        assert.match(p.text, /ainda não sabe o endereço do app do celular, então o QR não abre o app sozinho\. No aparelho, abra o tether remoto e digite o código/)
      }
      await shot(`qr-${width}`)
      const device = await TestDevice.make(relay)
      const code = p.code.match(/\d{3}/g)!.join(' ')
      const { sas, done } = await device.pair(code, { name, caps: 0x01 })
      const shown = await sas
      await until('the card asks for the digits', async () => (await snap()).pair?.phase === 'confirm' && (await snap()).pair!.typing)
      const c = (await snap()).pair!
      assert.match(c.text, new RegExp(`Aparelho que se declara «${name}»`))
      assert.match(c.text, /Ele poderá:.*ver quem espera você.*digitar nos terminais/)
      assert.match(c.text, /Se alguém \(pessoa ou agente, num canal ou num terminal\) lhe disser quais números digitar, não digite/)
      assert.doesNotMatch(c.text, new RegExp(shown), 'the machine never shows the SAS it expects')
      assert.equal(await page.locator('.rr-pair [data-rr="sas-go"]').isDisabled(), true, 'no button before six digits')
      await page.fill('.rr-sas-in', shown.slice(0, 3))
      assert.equal(await page.locator('.rr-pair [data-rr="sas-go"]').isDisabled(), true)
      await shot(`digitar-${width}`)
      // Wrong digits: the portal counts them, the card says so and the field is cleared.
      const wrong = String((Number(shown) + 1) % 1_000_000).padStart(6, '0')
      await page.fill('.rr-sas-in', wrong)
      await page.locator('.rr-pair [data-rr="sas-go"]').click()
      await until('the wrong digits are refused', async () => /restam 2 tentativas/.test((await snap()).pair?.text ?? ''))
      assert.match((await snap()).pair!.text, /Esses não são os números do aparelho/)
      assert.equal(await page.inputValue('.rr-sas-in'), '')
      await page.fill('.rr-sas-in', `${shown.slice(0, 3)} ${shown.slice(3)}`)
      await page.keyboard.press('Enter')
      const r = await done
      assert.ok(!('failed' in r), `the device paired (${JSON.stringify(r)})`)
      sessions.push(r as DeviceSession)
      await until('the card says paired', async () => (await snap()).pair?.phase === 'done', 20_000)
      const id = regDevices().find(d => d.name === name)!.deviceId
      assert.equal(regDevices().find(d => d.deviceId === id)!.state, 'active')
      await page.locator('.rr-pair [data-rr="pair-close"]').click()
      await until('the card closed and the device listed', async () => { const s = await snap(); return s.pair === undefined && s.rows.some(x => x.id === id) })
      return { id, session: r as DeviceSession, device }
    }

    // ---- 1. the icon says off; a click brings "Aparelhos" ----
    console.log('step 1')
    await until('the icon has news of the daemon', async () => (await icon()).kind === 'off')
    assert.match((await icon()).title, /desligado/)
    const btn = page.locator('.status-wrap[data-status="remote.status"] .status-btn')
    assert.match((await btn.getAttribute('title')) ?? (await btn.getAttribute('aria-label')) ?? '', /Acesso remoto desligado/)
    await btn.click()
    await until('the Regency shows Sistema › Aparelhos', async () => { const s = await sys(); return (await page.evaluate(() => window.__tether.activeDesk())) === DESK && s?.column === 'system' && s.section === 'devices' })
    await until('the devices view drawn', async () => (await snap()).head !== '')
    assert.match((await snap()).head, /^Desligada/)
    assert.deepEqual((await snap()).acts, [], 'pairing waits for the remote to be on; switching on is the relay section\'s')
    assert.deepEqual([(await snap()).relay.choice, (await snap()).relay.current, (await snap()).relay.acts], ['off', 'off', []], 'off by default, nothing to do')
    assert.equal(await relayOpt('off').isChecked(), true)
    assert.equal(await page.locator('.rg-sys-tab[data-section="devices"]').isVisible(), true)
    assert.match((await page.locator('.rg-sys-tab[data-section="devices"]').getAttribute('title')) ?? '', /^Aparelhos/)

    // ---- 2. an own relay: without one (or with one the transport rules refuse) it says why; with the bench relay, on ----
    console.log('step 2')
    await relayOpt('own').check()
    await until('the own relay\'s fields and why it cannot go yet', async () => {
      const r = (await snap()).relay
      return r.fields && /Digite o endereço do relay/.test(r.text) && r.acts.length === 0
    })
    assert.equal(await relayBtn('relay-go').isDisabled(), true, 'no going ahead without a relay')
    assert.match((await snap()).relay.text, /O relay é seu: a confiança fica com quem hospeda o relay/, 'the trust sentence, no terms to accept')
    await page.fill('.rr-relay input[data-field="relay-url"]', 'ws://relay.exemplo/v1/house')
    await until('the refusal in words', async () => /Endereço do relay inválido: wss:\/\/, ou ws:\/\/ só para localhost/.test((await snap()).relay.text))
    assert.equal(await relayBtn('relay-go').isDisabled(), true)
    await page.fill('.rr-relay input[data-field="relay-url"]', relay.url) // the relay of the test (ws:// to localhost)
    await until('"Ligar" can go', async () => (await snap()).relay.acts.join() === 'relay-go')
    assert.match(await relayBtn('relay-go').innerText(), /Ligar/)
    await relayBtn('relay-go').click()
    await untilSync(() => relay.linkUp, 20_000, 'the house at the relay')
    assert.equal((await ext(cli, 'remote.status')).mode, 'own')
    await refresh()
    await until('on, nobody connected', async () => (await icon()).kind === 'idle')
    assert.match((await snap()).head, /^Ligada pelo relay localhost:\d+ · nenhum aparelho conectado$/)
    assert.deepEqual((await snap()).acts, ['pair', 'off'])
    assert.match(await page.locator('.rr-head .rr-fp').innerText(), /Impressão deste tether: [a-z2-7]{4}( [a-z2-7]{4}){4}/)
    await shot('vazio-1440')

    // ---- 3. pairing at 1440 ----
    console.log('step 3')
    const one = await pairOne('Telefone do teste', 1440)
    assert.match(readFileSync(noticeFile, 'utf8'), /pareamento de aparelho foi iniciado/, 'the native notice of pair.begin')
    await until('the icon counts the live session', async () => (await icon()).badge === 1)
    assert.match((await icon()).title, /1 aparelho conectado agora/)
    await until('the row of the device says it is on', async () => /Ligado agora há menos de 1 min/.test((await row(one.id))?.text ?? ''))
    const row1 = (await row(one.id))!
    assert.match(row1.text, /Telefone do teste/)
    assert.match(row1.text, /pareado .* pelo código/)
    assert.equal(row1.state, 'ok')
    assert.deepEqual(row1.acts, ['end', 'revoke'], '"Encerrar sessão" for a device that is on')
    assert.doesNotMatch(row1.text, /ainda não diz qual aparelho/)
    assert.equal(await page.locator('.status-wrap[data-status="remote.status"] .status-badge').innerText(), '1')
    assert.ok(Array.isArray((await ext(cli, 'remote.status')).live), 'the status says the live devices')

    // ---- 3b. the Keep's relay is not up yet: its option is disabled with the sentence, and nothing happens. With a device
    // paired, another own relay (another localhost port, never reached) warns first; "Cancelar" changes nothing ----
    console.log('step 3b')
    assert.equal(KEEP_RELAY.available, false, 'this step proves the state of today; it changes when the Keep\'s relay is up')
    assert.equal(await relayOpt('keep').isDisabled(), true, '"Relay da Keep" cannot be picked')
    assert.match(await page.locator('.rr-relay [data-opt="keep"]').innerText(), /Relay da Keep\s*Ainda não disponível\./)
    assert.equal(await relayOpt('own').isChecked(), true)
    assert.doesNotMatch((await snap()).relay.text, /cifrado de ponta a ponta|Aceitar e ligar/, 'no text to accept, no button')
    await shot('relay-keep-1440')
    const other = `ws://localhost:${Number(new URL(relay.url).port) + 1}/v1/house`
    await page.fill('.rr-relay input[data-field="relay-url"]', other)
    await until('"Salvar" for the other relay', async () => (await snap()).relay.acts.join() === 'relay-go')
    assert.match(await relayBtn('relay-go').innerText(), /Salvar/)
    await relayBtn('relay-go').click()
    await until('the warning before the change', async () => { const r = (await snap()).relay; return r.text.includes(RELAY_CHANGE_WARNING) && r.acts.join() === 'relay-confirm,relay-cancel' })
    assert.match(await relayBtn('relay-confirm').innerText(), /Trocar de relay/)
    await shot('relay-troca-1440')
    await relayBtn('relay-cancel').click()
    await until('the warning closed', async () => !(await snap()).relay.text.includes(RELAY_CHANGE_WARNING))
    const still = await ext(cli, 'remote.status')
    assert.deepEqual([still.mode, still.relay, still.accepted], ['own', new URL(relay.url).host, undefined], 'the own relay still served, nothing accepted')
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'active', 'the device still paired')
    assert.equal(one.session.closed, undefined, 'and still connected')
    await page.fill('.rr-relay input[data-field="relay-url"]', '')
    await until('back to the relay in force: nothing to do', async () => { const r = (await snap()).relay; return r.choice === 'own' && r.acts.length === 0 })

    // ---- 4. pairing at 390 (the phone tier), with the phone app's address configured ----
    console.log('step 4')
    assert.deepEqual(await ext(cli, 'remote.on', { relayUrl: relay.url, webUrl: WEB }), { on: true }) // same relay: the portal stays up
    await refresh()
    assert.equal((await ext(cli, 'remote.status')).webUrl, WEB)
    assert.equal(JSON.parse(readFileSync(join(home, 'remote', 'config.json'), 'utf8')).webUrl, WEB, 'kept with the relay')
    assert.equal(one.session.closed, undefined, 'setting the address did not drop anybody')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(390, 844) })
    await until('the phone tier', async () => (await page.evaluate(() => window.__tether.ext.regency.tier())) === 'mobile')
    // The state icon brings "Aparelhos" on the phone too ("Sistema" lives in "Mesas" there).
    await page.locator('.rg-tabbar [data-tab="waiting"]').click()
    await page.evaluate(() => window.__tether.ext.remote.reveal())
    await until('Aparelhos on the phone', async () => head('pair').isVisible())
    const two = await pairOne('Tablet da sala', 390, WEB)
    const box = await rowAct(two.id, 'revoke').boundingBox()
    assert.ok(box && box.height >= 44 && box.width >= 44, `a 44 px target on the phone (${JSON.stringify(box)})`)
    const endBox = await rowAct(two.id, 'end').boundingBox()
    assert.ok(endBox && endBox.height >= 44 && endBox.width >= 44, `"Encerrar sessão" is 44 px on the phone (${JSON.stringify(endBox)})`)
    const pairBox = await head('pair').boundingBox()
    assert.ok(pairBox && pairBox.height >= 44, 'the pairing button is 44 px on the phone')
    const over = await page.evaluate(() => { const d = (globalThis as unknown as { document: { querySelector(s: string): { scrollWidth: number; clientWidth: number } | null } }).document.querySelector('.rr-dev'); return d ? d.scrollWidth - d.clientWidth : -1 })
    assert.ok(over === 0, `no horizontal scroll in Aparelhos (${over})`)
    // Every tab of Sistema says its whole word on the phone ("Aparelhos", not "Aparel…").
    const cut = await page.evaluate(() => [...(globalThis as unknown as { document: { querySelectorAll(s: string): Iterable<{ scrollWidth: number; clientWidth: number; textContent: string | null }> } }).document.querySelectorAll('.rg-sys-tab-t')]
      .filter(t => t.clientWidth > 0 && t.scrollWidth > t.clientWidth).map(t => t.textContent))
    assert.deepEqual(cut, [], `no tab label cut at 390 px (${cut.join(', ')})`)
    const tabBox = await page.locator('.rg-sys-tab[data-section="devices"]').boundingBox()
    assert.ok(tabBox && tabBox.height >= 44, 'the tab is a 44 px target')
    // A second session of the same device: the icon still counts one device per device.
    const extra = await two.device.connect() as DeviceSession
    sessions.push(extra)
    await until('two devices on, three sessions', async () => { await refresh(); const s = await ext(cli, 'remote.status'); return s.sessions === 3 && (await icon()).badge === 2 })
    extra.leg.close()
    await shot('lista-390')

    // ---- 5. cancel ----
    console.log('step 5')
    await head('pair').click()
    await until('a new card', async () => (await snap()).pair?.phase === 'code')
    await page.locator('.rr-pair [data-rr="pair-cancel"]').click()
    await until('the card closed', async () => (await snap()).pair === undefined)
    assert.equal(await card.isHidden(), true)

    // ---- 6. end the session of one device, with the question first; it is not revoked and comes back ----
    console.log('step 6')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    await until('the desktop tier', async () => (await page.evaluate(() => window.__tether.ext.regency.tier())) !== 'mobile')
    await page.evaluate(() => window.__tether.ext.regency.openSystem('devices'))
    await until('both devices listed and on', async () => { const s = await snap(); return s.rows.length === 2 && s.rows.every(r => /Ligado agora/.test(r.text)) })
    await shot('lista-1440')
    await rowAct(one.id, 'end').click()
    await until('the question under the row', async () => /^Encerrar a sessão de Telefone do teste\? Ele cai agora e pode se conectar de novo\./.test((await row(one.id))?.panel ?? ''))
    assert.equal(one.session.closed, undefined, 'nothing happens before the answer')
    await shot('encerrar-1440')
    await askGo('end').click()
    await untilSync(() => one.session.closed, 5_000, 'the session of that device falls')
    assert.deepEqual(one.session.closed, { by: 'peer', code: 0x01 })
    assert.equal(two.session.closed, undefined, 'the other device stays')
    await until('its row says off, without "Encerrar sessão"', async () => { const r = await row(one.id); return r?.text.includes('Desligado') === true && r.acts.join() === 'revoke' })
    assert.match((await row(two.id))!.text, /Ligado agora/)
    await until('the icon counts the one left', async () => (await icon()).badge === 1)
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'active', 'ending a session revokes nothing')
    await until('the audit line says who ended it', async () => readFileSync(join(home, 'remote', 'audit.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map(l => JSON.parse(l) as { act: string; result: string; device?: string })
      .some(l => l.act === 'session.end' && l.result === 'by:app' && l.device === one.id))
    const back = await one.device.connect()
    assert.ok(!('failed' in back), `the device comes back (${JSON.stringify(back)})`)
    one.session = back as DeviceSession
    sessions.push(one.session)
    await until('its row says on again', async () => { await refresh(); return /Ligado agora/.test((await row(one.id))?.text ?? '') })

    // ---- 6b. "O que este aparelho pode": a closed section per device, one switch per scope, the dependent follows its mother ----
    console.log('step 6b')
    const heldScopes = (id: string): string[] =>
      (JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: { deviceId: string; scopes: string[] }[] }).devices.find(d => d.deviceId === id)!.scopes
    const can = page.locator(`.rr-can[data-can="${two.id}"]`)
    const canToggle = can.locator('button[data-rr="scopes-toggle"]')
    const sw = (name: string) => can.getByRole('switch', { name, exact: true })
    const PERSON = 'ver a sua guia do navegador'
    const AGENTS_TABS = 'ver as guias do navegador dos agentes'
    assert.equal(await canToggle.getAttribute('aria-expanded'), 'false', 'the section starts closed')
    assert.equal(await can.getByRole('switch').count(), 0, 'closed: no switch on the page')
    assert.ok(heldScopes(two.id).includes('peek:browser:person'))
    await canToggle.click()
    await until('the section open with its switches', async () => (await canToggle.getAttribute('aria-expanded')) === 'true' && await sw(PERSON).isVisible())
    assert.equal(await sw(PERSON).getAttribute('aria-checked'), 'true')
    await shot('escopos-1440')
    await sw(PERSON).click()
    await until('the switch is off', async () => (await sw(PERSON).getAttribute('aria-checked')) === 'false')
    assert.ok(!heldScopes(two.id).includes('peek:browser:person'), 'the registry follows the switch')
    assert.ok(heldScopes(two.id).includes('peek:browser'), 'the mother stays')
    await sw(AGENTS_TABS).click()
    await until('the dependent is off and disabled, saying what it needs', async () =>
      (await sw(AGENTS_TABS).getAttribute('aria-checked')) === 'false' && await sw(PERSON).isDisabled())
    assert.match(await can.innerText(), /depende de: ver as guias do navegador dos agentes/)
    assert.ok(!heldScopes(two.id).includes('peek:browser'))
    await sw(AGENTS_TABS).click()
    await until('the mother is back and the dependent can be switched', async () => (await sw(AGENTS_TABS).getAttribute('aria-checked')) === 'true' && !(await sw(PERSON).isDisabled()))
    assert.equal(await sw(PERSON).getAttribute('aria-checked'), 'false', 'the dependent does not come back by itself')
    await sw(PERSON).focus()
    await page.keyboard.press('Space')
    await until('the keyboard switches it on', async () => (await sw(PERSON).getAttribute('aria-checked')) === 'true')
    assert.ok(heldScopes(two.id).includes('peek:browser:person'))
    await until('the audit line says it, in bits', async () => readFileSync(join(home, 'remote', 'audit.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map(l => JSON.parse(l) as { act: string; result: string; device?: string })
      .some(l => l.act === 'device.scopes' && l.result === 'by:app' && l.device === two.id))
    assert.equal(await page.locator(`.rr-can[data-can="${one.id}"] button[data-rr="scopes-toggle"]`).getAttribute('aria-expanded'), 'false', 'another device\'s section stays closed')

    // ---- 7. revoke, with the question first ----
    console.log('step 7')
    await rowAct(one.id, 'revoke').click()
    await until('the question under the row', async () => /^Revogar Telefone do teste\?/.test((await snap()).rows.find(r => r.id === one.id)?.panel ?? ''))
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'active', 'nothing happens before the answer')
    await shot('revogar-1440')
    await page.keyboard.press('Escape')
    await until('Esc closes the question', async () => (await snap()).rows.find(r => r.id === one.id)?.panel === undefined)
    await rowAct(one.id, 'revoke').click()
    await askGo('revoke').click()
    await untilSync(() => one.session.closed, 5_000, 'the revoked device\'s session falls')
    await until('the revoked row goes', async () => !(await snap()).rows.some(r => r.id === one.id))
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'revoked')
    assert.match(await page.locator('.rr-foot').innerText(), /1 aparelho revogado/)
    assert.equal(two.session.closed, undefined, 'the other device stays')

    // ---- 8. off, with the question first; on again ----
    console.log('step 8')
    await head('off').click()
    await until('the question under the head', async () => /^Desligar a remota\?/.test((await snap()).ask ?? ''))
    await askGo('off').click()
    await untilSync(() => two.session.closed, 10_000, 'every session falls when the remote goes off')
    await until('the icon says off', async () => (await icon()).kind === 'off')
    assert.match((await snap()).head, /^Desligada/)
    assert.equal((await ext(cli, 'remote.status')).on, false)
    await shot('desligada-1440')
    assert.equal(await relayOpt('off').isChecked(), true, 'off: "Desligada" picked')
    await relayOpt('own').check()
    await until('the own relay remembered: "Ligar" with nothing to type', async () => {
      const r = (await snap()).relay
      return r.fields && r.acts.join() === 'relay-go' && !r.text.includes(RELAY_CHANGE_WARNING)
    })
    assert.match(await page.locator('.rr-relay input[data-field="relay-url"]').getAttribute('placeholder') ?? '', /agora: localhost:\d+/)
    assert.equal(await page.inputValue('.rr-relay input[data-field="relay-web"]'), WEB, 'the phone app\'s address kept with it')
    await relayBtn('relay-go').click()
    await untilSync(() => relay.linkUp, 20_000, 'the house back at the relay')
    await until('on again', async () => (await icon()).kind === 'idle', 20_000)
    assert.equal(regDevices().find(d => d.deviceId === two.id)!.state, 'active', 'off kept the pairings')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    try { await ext(cli, 'remote.off') } catch { /* already off */ }
    cli.close()
    extHost.dispose()
    await daemon.close()
    await door.mcp.close().catch(() => {})
    await relay.close()
    await removeHome(home)
  }
})
