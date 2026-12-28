// E2E of "Aparelhos" (proposal v3): a tetherd of the bench in this process (home under TETHER_BENCH_DIR or the system temp,
// never the person's) with the `remote` extension and its REAL portal (src/remoted/main.ts), a fake relay in this process
// that checks the house for real (test/unit/remoted.helpers.ts), test devices made of DevicePairing / DeviceHandshake, and the
// real app on the same pipe, hidden window. Played in order:
//   1. the top bar's state icon says "off"; a click brings the Regency's "Sistema › Aparelhos" forward: the first time;
//   2. the server: one the transport rules refuse says why in words; the bench relay typed, "Testar e ligar" switches it on and
//      "Adicionar aparelho" opens by itself (closed here with ✕); the state is green, "Desligar" is its one button, and
//      "Avançado" names the server and the code to check this tether;
//   3. adding at 1440 px without the phone page: the code and the 2-minute clock, the QR, browser and link ways saying why they
//      are not there; the steps of an arrived device only once it arrives; the device's declared name, what it may do and the
//      field; wrong digits count (the portal refuses), the right ones pair it; the sheet closes by itself and the list shows
//      the device highlighted with "✓ … adicionado.", "conectado agora", and the icon counts it;
//   3b. "Trocar servidor…" starts from the address in force; another server with a device paired asks first ("Trocar de
//      servidor?"); "Cancelar" changes nothing (the device still active and connected, the server still served);
//   4. adding at 390 px (phone tier), with the phone page configured: the QR and the link carry `<webUrl>#pair=…`; 44 px
//      targets, no horizontal scroll, the "Aparelhos" tab whole; the icon counts DEVICES (one has 2 sessions);
//   5. ✕ on a code begun closes the sheet;
//   6. "⋯ › Encerrar sessão" asks first; then only that device falls (CLOSE 0x01), it is not revoked and connects again;
//   6b. "⋯ › O que ele pode fazer": one switch per scope, the dependent follows its mother;
//   7. "⋯ › Desconectar…" asks first (Esc closes the question); then the device's session falls and its row goes;
//   8. "Desligar" asks first; then every session falls and the icon says off; "Ligar de novo" (nothing to type) brings it
//      back, the pairings kept.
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
import { PAIR_SCOPES, scopeWords } from '../../extensions/remote/rules.ts'
import { removeHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { benchHome, FakeRelay, TestDevice, until as untilSync, type DeviceSession } from '../unit/remoted.helpers.ts'
import { killElectron } from './electron.ts'

type Snap = {
  kind: string; head: string; text: string; acts: string[]; count: string; paints: number
  server: { open: boolean; url: string; web: string; text: string; acts: string[] }
  keep?: { text: string; acts: string[] }
  adv?: string
  dialog?: { title: string; text: string }
  toast?: string
  rows: { id: string; text: string; state?: string; fresh: boolean; acts: string[] }[]
  pair?: { phase: string; title: string; code: string; clock: string; qr: boolean; qrText?: string; link?: string; ways: string[]; text: string; typing: boolean }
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
/**
 * The scopes a fresh pairing may hold ON, as a person reviewed them (not derived: a derived list would bless any new scope
 * that is born on). Two checks use it in step 6b. (1) What the screen lists must equal PAIR_SCOPES, the source of truth: a
 * scope that vanishes from the screen, or shows without being in the source, fails. (2) What a new pairing holds on must
 * equal THIS list: a scope that is born on without anyone listing it here fails. When it does, decide whether the new power
 * should be on by default (items:write and direct:write act on agents and issues from afar) and only then add it here.
 */
const REVIEWED_ON_AT_PAIRING = [
  'attention', 'channels', 'regency:read', 'manage:agents', 'manage:desks', 'manage:procs', 'manage:destructive',
  'peek:terminal:read', 'peek:terminal:write', 'peek:browser', 'peek:browser:person', 'chats', 'direct', 'direct:write', 'items', 'items:write',
]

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
    const sheet = page.locator('.rr-sheet')
    const shot = async (name: string): Promise<void> => { await page.waitForTimeout(250); await page.screenshot({ path: join(SHOTS, `rr22b-${name}.png`) }) }
    const row = async (id: string): Promise<Snap['rows'][number] | undefined> => (await snap()).rows.find(r => r.id === id)
    const btn = (id: string) => page.locator(`.rr-dev button[data-rr="${id}"]`)
    const more = (id: string) => page.locator(`.rr-device[data-device="${id}"] button[data-rr="device-more"]`)
    const rowAct = (id: string, act: string) => page.locator(`.rr-device[data-device="${id}"] .rr-device-more button[data-rr="${act}"]`)
    const regDevices = (): { deviceId: string; state: string; name: string }[] =>
      (JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: { deviceId: string; state: string; name: string }[] }).devices
    const openMore = async (id: string): Promise<void> => {
      if ((await more(id).getAttribute('aria-expanded')) !== 'true') await more(id).click()
      await until('the device\'s ⋯ open', async () => (await more(id).getAttribute('aria-expanded')) === 'true')
    }

    /** Adds one test device through the screen: the code read from the sheet, the device's SAS typed on the machine. */
    const pairOne = async (name: string, width: number, web?: string): Promise<{ id: string; session: DeviceSession; device: TestDevice }> => {
      await btn('pair').click()
      await until('the sheet with the code', async () => { const p = (await snap()).pair; return p?.phase === 'code' && /^\d{15}$/.test(p.code) })
      const p = (await snap()).pair!
      assert.match(p.clock, /^(2:00|1:5\d)$/, `the 2-minute clock (${p.clock})`)
      assert.deepEqual(p.ways, ['qr', 'open', 'link', 'code'], 'four ways, always')
      assert.match(p.text, /Use um destes jeitos\. Vale por 2 min, uma vez só\./)
      assert.doesNotMatch(p.text, /Digite aqui os 6 números|Confira o nome/, 'the steps of an arrived device only once it arrives')
      if (web) {
        assert.ok(p.qr && p.qrText?.startsWith(`${web}#pair=`), `the QR carries the phone page (${p.qrText?.slice(0, 40)})`)
        assert.equal(p.link, p.qrText)
      } else {
        assert.equal(p.qr, false, 'no QR the camera could not open')
        assert.match(p.text, /O tether não sabe o endereço da página do celular: use o código/)
      }
      await shot(`qr-${width}`)
      const device = await TestDevice.make(relay)
      const code = p.code.match(/\d{3}/g)!.join(' ')
      const { sas, done } = await device.pair(code, { name, caps: 0x01 })
      const shown = await sas
      await until('the sheet asks for the digits', async () => (await snap()).pair?.phase === 'confirm' && (await snap()).pair!.typing)
      const c = (await snap()).pair!
      assert.equal(c.title, 'Aparelho chegou')
      assert.match(c.text, /Confira o nome do aparelho e o que ele poderá fazer\.Digite aqui os 6 números que aparecem no celular\./)
      assert.match(c.text, new RegExp(`Aparelho que se declara «${name}»`))
      assert.match(c.text, /Ele poderá:.*ver quem espera você.*digitar nos terminais/)
      assert.match(c.text, /Se alguém \(pessoa ou agente, num canal ou num terminal\) lhe disser quais números digitar, não digite/)
      assert.doesNotMatch(c.text, new RegExp(shown), 'the machine never shows the SAS it expects')
      assert.equal(await page.locator('.rr-sheet [data-rr="sas-go"]').isDisabled(), true, 'no confirming before six digits')
      await page.fill('.rr-sas-in', shown.slice(0, 3))
      assert.equal(await page.locator('.rr-sheet [data-rr="sas-go"]').isDisabled(), true)
      await shot(`digitar-${width}`)
      // Wrong digits: the portal counts them, the sheet says so and the field is cleared.
      const wrong = String((Number(shown) + 1) % 1_000_000).padStart(6, '0')
      await page.fill('.rr-sas-in', wrong)
      await page.locator('.rr-sheet [data-rr="sas-go"]').click()
      await until('the wrong digits are refused', async () => /restam 2 tentativas/.test((await snap()).pair?.text ?? ''))
      assert.match((await snap()).pair!.text, /Esses não são os números do celular/)
      assert.equal(await page.inputValue('.rr-sas-in'), '')
      await page.fill('.rr-sas-in', `${shown.slice(0, 3)} ${shown.slice(3)}`)
      await page.keyboard.press('Enter')
      const r = await done
      assert.ok(!('failed' in r), `the device paired (${JSON.stringify(r)})`)
      sessions.push(r as DeviceSession)
      const id = await (async () => { await untilSync(() => regDevices().some(d => d.name === name && d.state === 'active'), 20_000, 'the device active'); return regDevices().find(d => d.name === name)!.deviceId })()
      await until('the sheet closed by itself, the device listed and highlighted', async () => { const s = await snap(); return s.pair === undefined && s.rows.some(x => x.id === id && x.fresh) && s.toast === `✓ ${name} adicionado.` }, 20_000)
      await shot(`novo-${width}`)
      return { id, session: r as DeviceSession, device }
    }

    // ---- 1. the icon says off; a click brings "Aparelhos": the first time ----
    console.log('step 1')
    await until('the icon has news of the daemon', async () => (await icon()).kind === 'off')
    assert.match((await icon()).title, /desligado/)
    const status = page.locator('.status-wrap[data-status="remote.status"] .status-btn')
    assert.match((await status.getAttribute('title')) ?? (await status.getAttribute('aria-label')) ?? '', /Acesso remoto desligado/)
    await status.click()
    await until('the Regency shows Sistema › Aparelhos', async () => { const s = await sys(); return (await page.evaluate(() => window.__tether.activeDesk())) === DESK && s?.column === 'system' && s.section === 'devices' })
    await until('the devices view drawn', async () => (await snap()).head !== '')
    assert.deepEqual([(await snap()).kind, (await snap()).head], ['first', 'Use este tether pelo celular'])
    assert.deepEqual((await snap()).acts, [], 'the first time, the Keep\'s relay is the way')
    assert.deepEqual((await snap()).keep?.acts, ['keep-go', 'server-edit'])
    assert.equal(await page.locator('.rg-sys-tab[data-section="devices"]').isVisible(), true)
    assert.match((await page.locator('.rg-sys-tab[data-section="devices"]').getAttribute('title')) ?? '', /^Aparelhos/)
    await shot('primeira-1440')

    // ---- 2. the server: a refused one says why; the bench relay, "Testar e ligar"; the sheet opens by itself ----
    console.log('step 2')
    await btn('server-edit').click() // "Usar servidor próprio…": the Keep's real relay is never reached from a test
    await until('the own server\'s form', async () => (await snap()).server.open)
    await btn('server-go').click()
    await until('why it cannot go, in words', async () => /Digite o endereço do servidor/.test((await snap()).server.text))
    await page.fill('.rr-dev input[data-field="server-url"]', 'ws://relay.exemplo/v1/house')
    await until('the refusal in words', async () => /Endereço do servidor inválido: wss:\/\/, ou ws:\/\/ só para localhost/.test((await snap()).server.text))
    assert.equal((await ext(cli, 'remote.status')).on, false, 'nothing switched on')
    await page.fill('.rr-dev input[data-field="server-url"]', relay.url) // the relay of the test (ws:// to localhost)
    await until('no sentence of refusal', async () => !/inválido/.test((await snap()).server.text))
    const goBox = await btn('server-go').boundingBox()
    assert.ok(goBox && goBox.width < 220, `"Testar e ligar" of its own size, not stretched (${JSON.stringify(goBox)})`)
    await btn('server-go').click()
    await untilSync(() => relay.linkUp, 20_000, 'the house at the relay')
    assert.equal((await ext(cli, 'remote.status')).mode, 'own')
    await until('"Adicionar aparelho" opened by itself', async () => (await snap()).pair?.phase === 'code', 20_000)
    await btn('pair-cancel').click()
    await until('the sheet closed', async () => (await snap()).pair === undefined)
    await until('on, nobody connected', async () => (await icon()).kind === 'idle')
    assert.deepEqual([(await snap()).kind, (await snap()).head, (await snap()).text], ['on', 'Seu tether está acessível de fora', 'Nenhum aparelho conectado agora.'])
    assert.deepEqual((await snap()).acts, ['off'])
    assert.equal((await snap()).count, 'Seus aparelhos · 0 de até 32')
    assert.equal(await page.locator('.rr-head [data-role="web-url"]').count(), 0, 'no phone page, no address line')
    assert.match((await snap()).adv ?? '', /Avançado: servidor localhost:\d+/)
    await page.locator('.rr-adv summary').click()
    assert.match(await page.locator('.rr-adv [data-role="fingerprint"]').innerText(), /^[a-z2-7]{4}( [a-z2-7]{4}){4}$/)
    await shot('ligada-1440')

    // ---- 3. adding at 1440, without the phone page ----
    console.log('step 3')
    const one = await pairOne('Telefone do teste', 1440)
    assert.match(readFileSync(noticeFile, 'utf8'), /pareamento de aparelho foi iniciado/, 'the native notice of pair.begin')
    await until('the icon counts the live session', async () => (await icon()).badge === 1)
    assert.match((await icon()).title, /1 aparelho conectado agora/)
    await until('the row of the device says it is connected', async () => /conectado agora/.test((await row(one.id))?.text ?? ''))
    const row1 = (await row(one.id))!
    assert.match(row1.text, /Telefone do teste/)
    assert.match(row1.text, /pode tudo/)
    assert.equal(row1.state, 'ok')
    assert.equal((await snap()).text, 'Telefone do teste conectado agora.')
    assert.equal((await snap()).count, 'Seus aparelhos · 1 de até 32')
    assert.equal(await page.locator('.status-wrap[data-status="remote.status"] .status-badge').innerText(), '1')

    // ---- 3b. "Trocar servidor…": filled with the address in force; another one with a device paired asks first ----
    console.log('step 3b')
    await page.locator('.rr-adv button[data-rr="server-edit"]').click()
    await until('the form with the address in force', async () => { const s = (await snap()).server; return s.open && s.url === relay.url })
    const other = `ws://localhost:${Number(new URL(relay.url).port) + 1}/v1/house`
    await page.fill('.rr-dev input[data-field="server-url"]', other)
    assert.match(await btn('server-go').innerText(), /Salvar/)
    await btn('server-go').click()
    await until('the question before the change', async () => (await snap()).dialog?.title === 'Trocar de servidor?')
    assert.match((await snap()).dialog!.text, /os aparelhos pareados deixam de entrar/)
    await shot('servidor-troca-1440')
    await btn('ask-cancel').click()
    await until('the question closed', async () => (await snap()).dialog === undefined)
    const still = await ext(cli, 'remote.status')
    assert.deepEqual([still.mode, still.relay], ['own', new URL(relay.url).host], 'the server still served')
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'active', 'the device still paired')
    assert.equal(one.session.closed, undefined, 'and still connected')
    await btn('server-cancel').click()
    await until('the form closed', async () => !(await snap()).server.open)

    // ---- 4. adding at 390 (the phone tier), with the phone page configured ----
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
    await until('Aparelhos on the phone', async () => btn('pair').isVisible())
    const two = await pairOne('Tablet da sala', 390, WEB)
    const box = await more(two.id).boundingBox()
    assert.ok(box && box.height >= 44 && box.width >= 44, `a 44 px "⋯" on the phone (${JSON.stringify(box)})`)
    const pairBox = await btn('pair').boundingBox()
    assert.ok(pairBox && pairBox.height >= 44, '"+ Adicionar aparelho" is 44 px on the phone')
    const offBox = await page.locator('.rr-head button[data-rr="off"]').boundingBox()
    assert.ok(offBox && offBox.height >= 44 && offBox.width < 200, `"Desligar" 44 px tall, of its own width (${JSON.stringify(offBox)})`)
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

    // ---- 5. ✕ on a code begun ----
    console.log('step 5')
    await btn('pair').click()
    await until('a new sheet', async () => (await snap()).pair?.phase === 'code')
    await btn('pair-cancel').click()
    await until('the sheet closed', async () => (await snap()).pair === undefined)
    assert.equal(await sheet.isHidden(), true)

    // ---- 6. end the session of one device, with the question first; it is not revoked and comes back ----
    console.log('step 6')
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1440, 900) })
    await until('the desktop tier', async () => (await page.evaluate(() => window.__tether.ext.regency.tier())) !== 'mobile')
    await page.evaluate(() => window.__tether.ext.regency.openSystem('devices'))
    await until('both devices listed and on', async () => { const s = await snap(); return s.rows.length === 2 && s.rows.every(r => /conectado agora/.test(r.text)) })
    await shot('lista-1440')
    await openMore(one.id)
    assert.deepEqual((await row(one.id))!.acts, ['device-more', 'scopes-toggle', 'end', 'revoke'])
    await shot('mais-1440')
    await rowAct(one.id, 'end').click()
    await until('the question', async () => (await snap()).dialog?.title === 'Encerrar a sessão de Telefone do teste?')
    assert.equal(one.session.closed, undefined, 'nothing happens before the answer')
    await shot('encerrar-1440')
    await btn('ask-go').click()
    await untilSync(() => one.session.closed, 5_000, 'the session of that device falls')
    assert.deepEqual(one.session.closed, { by: 'peer', code: 0x01 })
    assert.equal(two.session.closed, undefined, 'the other device stays')
    await until('its row says not connected, without "Encerrar sessão"', async () => { const r = await row(one.id); return r !== undefined && !/conectado agora/.test(r.text) && !r.acts.includes('end') })
    assert.match((await row(two.id))!.text, /conectado agora/)
    await until('the icon counts the one left', async () => (await icon()).badge === 1)
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'active', 'ending a session revokes nothing')
    await until('the audit line says who ended it', async () => readFileSync(join(home, 'remote', 'audit.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map(l => JSON.parse(l) as { act: string; result: string; device?: string })
      .some(l => l.act === 'session.end' && l.result === 'by:app' && l.device === one.id))
    const back = await one.device.connect()
    assert.ok(!('failed' in back), `the device comes back (${JSON.stringify(back)})`)
    one.session = back as DeviceSession
    sessions.push(one.session)
    await until('its row says connected again', async () => { await refresh(); return /conectado agora/.test((await row(one.id))?.text ?? '') })

    // ---- 6b. "O que ele pode fazer": one switch per scope, the dependent follows its mother ----
    console.log('step 6b')
    const heldScopes = (id: string): string[] =>
      (JSON.parse(readFileSync(join(home, 'remote', 'devices.json'), 'utf8')) as { devices: { deviceId: string; scopes: string[] }[] }).devices.find(d => d.deviceId === id)!.scopes
    await openMore(two.id)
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
    // Every scope of the source is on the screen, in its order and words; nothing else is.
    const lines = can.locator('button[data-rr="scope"]')
    const seen: { id: string | null; words: string | null; on: string | null }[] = []
    for (let i = 0; i < await lines.count(); i++) {
      const l = lines.nth(i)
      seen.push({ id: await l.getAttribute('data-scope'), words: await l.getAttribute('aria-label'), on: await l.getAttribute('aria-checked') })
    }
    assert.deepEqual(seen.map(l => l.id), [...PAIR_SCOPES], 'the screen lists exactly the scopes of PAIR_SCOPES, in order')
    assert.deepEqual(seen.map(l => l.words), scopeWords(PAIR_SCOPES), 'each switch says its scope in the person\'s words')
    // What a new pairing holds on, on the screen and in the registry, is the reviewed list: a new scope born on fails here.
    assert.deepEqual(seen.filter(l => l.on === 'true').map(l => l.id), REVIEWED_ON_AT_PAIRING, 'on at pairing, on screen: only what was reviewed')
    assert.deepEqual([...heldScopes(two.id)].sort(), [...REVIEWED_ON_AT_PAIRING].sort(), 'on at pairing, in the registry: only what was reviewed')
    await shot('escopos-1440')
    await sw(PERSON).click()
    await until('the switch is off', async () => (await sw(PERSON).getAttribute('aria-checked')) === 'false')
    await until('the registry follows the switch', async () => !heldScopes(two.id).includes('peek:browser:person'))
    assert.ok(heldScopes(two.id).includes('peek:browser'), 'the mother stays')
    await until('the row says it may not do everything any more', async () => /pode \d+ de \d+ coisas/.test((await row(two.id))?.text ?? ''))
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

    // ---- 7. "Desconectar", with the question first ----
    console.log('step 7')
    await rowAct(one.id, 'revoke').click()
    await until('the question', async () => (await snap()).dialog?.title === 'Desconectar Telefone do teste?')
    assert.equal((await snap()).dialog!.text, 'Ele perde o acesso na hora. Para voltar, será preciso adicioná-lo de novo.')
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'active', 'nothing happens before the answer')
    await shot('desconectar-1440')
    await page.keyboard.press('Escape')
    await until('Esc closes the question', async () => (await snap()).dialog === undefined)
    await rowAct(one.id, 'revoke').click()
    await btn('ask-go').click()
    await untilSync(() => one.session.closed, 5_000, 'the disconnected device\'s session falls')
    await until('its row goes', async () => !(await snap()).rows.some(r => r.id === one.id))
    assert.equal(regDevices().find(d => d.deviceId === one.id)!.state, 'revoked')
    assert.match(await page.locator('.rr-foot').innerText(), /1 aparelho desconectado/)
    assert.equal(two.session.closed, undefined, 'the other device stays')

    // ---- 8. off, with the question first; "Ligar de novo" ----
    console.log('step 8')
    await page.locator('.rr-head button[data-rr="off"]').click()
    await until('the question', async () => (await snap()).dialog?.title === 'Desligar o acesso pelo celular?')
    await btn('ask-go').click()
    await untilSync(() => two.session.closed, 10_000, 'every session falls when the remote goes off')
    await until('the icon says off', async () => (await icon()).kind === 'off')
    assert.deepEqual([(await snap()).kind, (await snap()).head, (await snap()).text], ['off', 'Acesso pelo celular desligado', 'Seu aparelho continua pareado e volta sozinho quando você ligar.'])
    assert.equal((await ext(cli, 'remote.status')).on, false)
    // The buttons stay disabled until the status is read again after "off", and `acts` lists only the enabled ones.
    await until('the buttons of the off state', async () => (await snap()).acts.join() === 'on-again,server-edit')
    assert.deepEqual((await snap()).acts, ['on-again', 'server-edit'])
    await shot('desligada-1440')
    await btn('on-again').click()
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
