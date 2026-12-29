// The front door of the web client alone, by the real road and without the app: the page that pairs (remote/web/src/main.ts) and
// the one that opens (src/afar/entry.ts) bundled in memory, with a stub in place of the renderer (src/afar/screen.ts); the real
// relay; the portal's real House and RelayLink, all in this process; plain Chrome with a virtual authenticator. What it answers
// for: pairing, the lock, the proof of the person and the reconnection. Nothing of the desks is here (afar.relay.test.ts).
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { build, type Plugin } from 'esbuild'
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core'
import { ensureKeys } from '../../../extensions/remote/daemon/keys.ts'
import { startRelay, type RelayServer } from '../../../remote/relay/src/shell.ts'
import { buildHouseAuth, relyingParty } from '../../../src/remote/index.ts'
import { defaultWays } from '../../../src/remote/ways.ts'
import { AttentionView } from '../../../src/remoted/attention.ts'
import { DEFAULT_SCOPES, House } from '../../../src/remoted/house.ts'
import { issueTicket, useTicket, type PortalAsk, type PortalDevice, type PortalNote } from '../../../src/remoted/ipc.ts'
import { loadKeys } from '../../../src/remoted/keyfiles.ts'
import { audOf, RelayLink } from '../../../src/remoted/relay.ts'
import { until } from '../../unit/remoted.helpers.ts'

const root = join(import.meta.dirname, '..', '..', '..')

const SCREEN = `export async function openScreen() {
  window.said = []
  const say = (what) => () => { window.said.push(what) }
  return { up: say('up'), down: say('down'), idle: say('idle'), event() {}, go() {} }
}`

/** The renderer's stub in place of the app's. */
const seams: Plugin = {
  name: 'door-rig',
  setup(b) {
    b.onLoad({ filter: /afar[\\/]screen\.ts$/ }, () => ({ contents: SCREEN, loader: 'js' }))
  },
}

async function script(entry: string): Promise<string> {
  const r = await build({
    entryPoints: [join(root, 'remote', 'web', 'src', entry)], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022',
    charset: 'utf8', logLevel: 'error', loader: { '.svg': 'text' }, plugins: [seams], outdir: join(root, 'remote', 'web', 'dist'),
  })
  return r.outputFiles.find(f => f.path.endsWith('.js'))!.text
}

/** Seen from the page's own side: each ceremony, when it was called and how it ended. */
const WATCH = `(() => {
  window.ceremonies = []
  const c = navigator.credentials
  for (const kind of ['create', 'get']) {
    const real = c[kind].bind(c)
    c[kind] = (o) => {
      const one = { kind, at: Date.now(), signal: !!o.signal }
      window.ceremonies.push(one)
      const p = real(o)
      p.then(() => { one.end = 'ok'; one.ms = Date.now() - one.at }, (e) => { one.end = e.name; one.ms = Date.now() - one.at })
      return p
    }
  }
})()`

export interface Ceremony { kind: 'create' | 'get'; at: number; signal: boolean; end?: string; ms?: number }

export class DoorRig {
  relay!: RelayServer
  browser!: Browser
  url!: string
  readonly notes: { at: number; note: PortalNote }[] = []
  readonly #registry = new Map<string, PortalDevice>()
  #web!: Server
  #keys!: Awaited<ReturnType<typeof loadKeys>>
  #house: House | undefined
  #link: RelayLink | undefined
  #tick: NodeJS.Timeout | undefined

  static async start(): Promise<DoorRig> {
    const r = new DoorRig()
    const [app, entry] = await Promise.all([script('main.ts'), script('afar/entry.ts')])
    const page = (js: string, afar: boolean): string => `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="tether-relay" content="ws://localhost:${r.relay.port}"><meta name="tether-afar" content="1"><title>Tether</title><script type="module" src="${js}"></script></head><body>${afar ? '<dialog id="afar-cover"></dialog><p>a tela</p>' : '<main id="app" class="app" data-view="boot"></main>'}</body></html>`
    r.#web = createServer((q, a) => {
      const path = new URL(q.url!, 'http://localhost').pathname
      const js = path === '/app.js' ? app : path === '/entry.js' ? entry : undefined
      const text = js ?? (path === '/' ? page('entry.js', true) : path === '/pair.html' ? page('app.js', false) : undefined)
      a.writeHead(text === undefined ? 404 : 200, { 'content-type': js ? 'text/javascript' : 'text/html; charset=utf-8' }).end(text)
    })
    await new Promise<void>(go => r.#web.listen(0, 'localhost', go))
    r.url = `http://localhost:${(r.#web.address() as AddressInfo).port}/`
    r.relay = await startRelay({ port: 0, origins: [new URL(r.url).origin] })
    const texts = await ensureKeys({}, Math.floor(Date.now() / 1000))
    r.#keys = await loadKeys({ house: texts.house!, relay: texts.relay!, ticket: texts.ticket! })
    await r.up()
    r.browser = await chromium.launch({ channel: 'chrome', headless: true })
    return r
  }

  /** The registry as the extension answers for it: what pairing, the ticket and the presence credential need. */
  readonly #answer = async (a: PortalAsk): Promise<void> => {
    if (a.ask === 'paired') {
      this.#registry.set(a.device.deviceId, { deviceId: a.device.deviceId, pubD: a.device.pubD, state: 'pending', maxVerUsed: a.device.ver, scopes: [...DEFAULT_SCOPES], tickets: [a.ticket], usedKeyIds: [a.ticket.keyId], ways: defaultWays(a.device) })
      return
    }
    const d = 'deviceId' in a ? this.#registry.get(a.deviceId) : undefined
    if (!d) throw new Error('refused')
    const nowS = Math.floor(Date.now() / 1000)
    if (a.ask === 'renew') issueTicket(d, a.ticket, nowS)
    else if (a.ask === 'ticket-used') { if (!useTicket(d, a.ticketId, nowS)) throw new Error('refused') }
    else if (a.ask === 'credential') d.credential = { ...a.credential }
    else if (a.ask === 'sign-count') d.credential = { ...d.credential!, signCount: a.signCount }
  }

  /** The portal is born: a new House on the same keys, that knows only what the registry kept. */
  async up(): Promise<void> {
    const url = `ws://localhost:${this.relay.port}/v1/house`, aud = audOf(url), keys = this.#keys
    const house = this.#house = new House({
      keys, aud, houseName: 'Casa', attention: new AttentionView(), log: () => {}, now: Date.now, ask: this.#answer, rp: relyingParty(new URL(this.url).origin),
      send: f => this.#link?.send(f), buffered: () => this.#link?.buffered ?? 0, notice: () => {},
      note: (note) => {
        this.notes.push({ at: Date.now(), note })
        if (note.note === 'acked') { const d = this.#registry.get(note.deviceId); if (d) d.state = 'active' }
      },
    })
    await house.init([...this.#registry.values()].map(d => structuredClone(d)), [])
    const link = this.#link = new RelayLink({
      url, log: () => {},
      auth: r => buildHouseAuth({ r, aud, pubH: keys.kH.pub, certR: keys.certR, certsT: keys.certsT, kR: keys.kR, nowS: Math.floor(Date.now() / 1000) }),
      up: () => house.linkUp(), down: () => house.linkDown(), frame: b => house.onFrame(b),
    })
    link.start()
    this.#tick = setInterval(() => { void house.tick().catch(() => {}) }, 100)
    await until(() => link.up || undefined, 10_000, 'the house at the relay')
  }

  /** The portal dies as a killed process does: its socket goes, and no session hears a CLOSE. */
  kill(): void {
    clearInterval(this.#tick)
    this.#link?.stop()
    this.#link = undefined
    this.#house = undefined
  }

  /** A device paired and protected on the page that pairs, already on the front door and unlocked. */
  async device(o: { mobile?: boolean } = {}): Promise<Device> {
    const context = await this.browser.newContext({ viewport: { width: 390, height: 844 }, ...(o.mobile ? { isMobile: true, hasTouch: true } : {}) })
    await context.addInitScript(WATCH)
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    // The only CDP session of this page: when any other one of it is detached, Chrome takes the virtual authenticator away with it.
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable', { enableUI: false })
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
    const d = new Device(context, page, cdp, authenticatorId)
    await page.goto(this.url)
    await page.waitForSelector('#pair-code')
    const house = this.#house!
    const { code, pairId } = await house.pairBegin()
    await page.fill('#pair-code', code)
    await page.click('button[type="submit"]')
    const digits = (await (await page.waitForSelector('.sas')).textContent())!.replace(/\s/g, '')
    await until(() => house.pairState(pairId).state === 'waiting-sas' || undefined, 5_000, 'the machine to wait for the digits')
    await house.pairSas(pairId, digits)
    await page.click('#guard-protect')
    await d.mode('open')
    return d
  }

  async close(): Promise<void> {
    await this.browser?.close()
    this.kill()
    await this.relay.close()
    this.#web.closeAllConnections()
    await new Promise<void>(go => this.#web.close(() => go()))
  }
}

export class Device {
  readonly context: BrowserContext
  readonly page: Page
  readonly cdp: CDPSession
  readonly #authenticatorId: string
  constructor(context: BrowserContext, page: Page, cdp: CDPSession, authenticatorId: string) {
    this.context = context
    this.page = page
    this.cdp = cdp
    this.#authenticatorId = authenticatorId
  }

  /** Until the cover says `kind` ('open': nothing covers the screen); how long it took. */
  async mode(kind: string, ms = 20_000): Promise<number> {
    const at = Date.now()
    await this.page.waitForFunction(k => document.body.dataset.afar === k, kind, { timeout: ms, polling: 50 })
    return Date.now() - at
  }

  /** The button of the device's own lock, ready to be tapped. */
  async lockReady(): Promise<void> { await this.mode('locked'); await this.page.waitForSelector('#afar-cover [data-uv="lock"]:not([disabled])') }
  tapRetry(): Promise<void> { return this.page.click('#afar-cover [data-uv="retry"]') }
  tapLock(): Promise<void> { return this.page.click('#afar-cover [data-uv="lock"]') }
  ceremonies(): Promise<Ceremony[]> { return this.page.evaluate(() => (window as unknown as { ceremonies: Ceremony[] }).ceremonies) }
  /** Whether the person's finger is there: off, a prompt stays open with no answer. */
  async finger(there: boolean): Promise<void> { await this.cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: this.#authenticatorId, enabled: there }) }
}
