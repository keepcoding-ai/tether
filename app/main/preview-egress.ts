// The HTML previews' egress proxies (Temper T1, T2, T4 of 01/12): every preview session sends every TCP connection — fetch,
// script, frame, the workers' WebSockets, WebRTC's TURN over TCP — through an EgressProxy of its own, the same code the
// browser's tabs use (extensions/browser/egress/, a copy of the package's; extensions/browser/egress-session.ts wires it the
// same way). webRequest judges the name and tells the strip why; the proxy judges the address the name really resolves to, at
// connection time:
//   - the policy allows nothing local: no `allow` entry, so loopback, private, link-local, ULA… are refused whatever name
//     leads there, and no ticket is ever granted (`grant` is never called). Public destinations on the package's default
//     ports only (80, 443, 8080, 8443): webRequest already refuses plain http and ws;
//   - the proxy resolves the name once and dials the validated IP (no second lookup: DNS rebinding is closed);
//   - each session points at its proxy with `<-loopback>` (Chromium's built-in bypass for loopback and link-local is removed);
//   - one proxy per preview, each with its own port, credential and connection cap: a preview that holds every connection it
//     can (WebSockets from a public frame) runs out only its own;
//   - each proxy's credential is answered on the `login` event only for its own host:port, so no other process of the machine
//     can use it, and the page never sees it. Chromium raises no `login` for an image, so an image asked before anything else
//     went through the proxy failed: the session is authenticated before the preview loads (`warmUp`), by a request of the
//     main process that the proxy answers itself;
//   - a proxy starts with its preview and closes with it (and all with the app). If it cannot start, the preview does not open.
// The same Egress also judges where an external link would take the system browser (`externalProblem`).
import { app, net, type Session } from 'electron'
import { lookup } from 'node:dns/promises'
import { Egress, type EgressPolicy, type Verdict } from '../../extensions/browser/egress/egress.ts'
import { EgressProxy } from '../../extensions/browser/egress/egress-proxy.ts'

export type Resolve = (host: string) => Promise<string[]>

/**
 * Tests only: names resolved from `hosts` instead of the system (a name not listed fails: no lookup leaves the machine), and
 * `publicStandIns`, names judged as public sites whatever address they map to (a local test server playing a CDN).
 */
export interface PreviewTestNet {
  hosts: Record<string, readonly string[]>
  publicStandIns?: readonly string[]
}

/** Nothing local, ever. */
export const PREVIEW_EGRESS_POLICY: EgressPolicy = {}

/** Connections one preview's proxy takes at once (a page loads through a few dozen; the rest of the machine is not its to take). */
export const PREVIEW_PROXY_MAX_CONNECTIONS = 128

/**
 * What the warm-up asks the proxy for: a reserved name (RFC 6761) that the proxy answers itself with 502, once the
 * credential is accepted. Never resolved, never dialled, never recorded as a refusal.
 */
export const WARM_UP_HOST = 'tether-preview-warm-up.invalid'
const WARM_UP_MS = 4000

const systemResolve: Resolve = async host => (await lookup(host, { all: true, verbatim: true })).map(a => a.address)

const normal = (host: string): string => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')

/** Where the tests' map is kept: the resolver is handed to the Egress before the Egress exists. */
interface TestSlot { test: PreviewTestNet | undefined }

async function resolveName(slot: TestSlot, host: string): Promise<string[]> {
  const test = slot.test
  if (!test) return systemResolve(host)
  const key = normal(host)
  if (Object.hasOwn(test.hosts, key)) return [...test.hosts[key]!]
  throw new Error('unknown test host')
}

/** The package's Egress, plus the warm-up's name and the tests' stand-ins. Production never sets any stand-in. */
class PreviewEgressPolicy extends Egress {
  private readonly slot: TestSlot

  constructor(slot: TestSlot) {
    super(PREVIEW_EGRESS_POLICY, host => resolveName(slot, host))
    this.slot = slot
  }

  set test(net: PreviewTestNet | undefined) { this.slot.test = net }

  override async inspect(rawHost: string, port: number): Promise<Verdict> {
    // Released with no address: the proxy has nothing to dial and answers 502 (egress-proxy.ts, `dial`).
    if (normal(rawHost) === WARM_UP_HOST) return { reason: null, ips: [], private: false }
    const test = this.slot.test
    if (test?.publicStandIns?.includes(normal(rawHost)) && Object.hasOwn(test.hosts, normal(rawHost))) {
      return { reason: null, ips: [...test.hosts[normal(rawHost)]!], private: false }
    }
    return super.inspect(rawHost, port)
  }
}

/** One preview's proxy: closing it leaves the session pointing at a closed port (nothing goes out: fail closed). */
export interface PreviewProxy {
  close(): Promise<void>
}

type LoginCallback = (user?: string, pass?: string) => void

export class PreviewEgress {
  private readonly egress = new PreviewEgressPolicy({ test: undefined })
  /** The live proxies, by `host:port`: whose credential the `login` event answers. */
  private readonly proxies = new Map<string, EgressProxy>()
  private listening = false
  private closed = false

  private readonly onLogin = (e: Electron.Event, _wc: unknown, _details: unknown, info: Electron.AuthInfo, callback: LoginCallback): void => {
    const proxy = info.isProxy ? this.proxies.get(`${info.host}:${info.port}`) : undefined
    if (!proxy) return
    e.preventDefault()
    callback(proxy.username, proxy.password)
  }

  /** Tests only (see PreviewTestNet). */
  setTestNet(net: PreviewTestNet | undefined): void {
    this.egress.test = net && { hosts: Object.fromEntries(Object.entries(net.hosts).map(([k, v]) => [normal(k), [...v]])), publicStandIns: (net.publicStandIns ?? []).map(normal) }
  }

  /**
   * Starts a proxy for `ses`, points the session at it and authenticates the session there. Throws when the proxy cannot
   * start or the session refuses it (the proxy is closed then).
   */
  async attach(ses: Session): Promise<PreviewProxy> {
    if (this.closed) throw new Error('the app is closing')
    const proxy = await EgressProxy.start(this.egress, { maxConnections: PREVIEW_PROXY_MAX_CONNECTIONS })
    const { hostname: host, port } = new URL(proxy.server)
    const key = `${host}:${port}`
    this.proxies.set(key, proxy)
    if (!this.listening) {
      app.on('login', this.onLogin as never)
      this.listening = true
    }
    let done = false
    const close = async (): Promise<void> => {
      if (done) return
      done = true
      this.proxies.delete(key)
      await proxy.close()
    }
    try {
      if (this.closed) throw new Error('the app is closing')
      await ses.setProxy({ mode: 'fixed_servers', proxyRules: key, proxyBypassRules: '<-loopback>' })
      await ses.closeAllConnections()
      await warmUp(ses, key, proxy)
    } catch (err) {
      await close()
      throw err
    }
    return { close }
  }

  /**
   * Why the system browser must not be sent to `url`: undefined when it may. The address is judged, never the port (the
   * system browser goes where the person clicks): this machine, the local network, or a name that cannot be resolved here.
   */
  async externalProblem(url: string): Promise<string | undefined> {
    let parsed: URL
    try { parsed = new URL(url) } catch { return 'URL inválida' }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `protocolo ${parsed.protocol} não permitido`
    if (this.egress.isPrivateHost(parsed.hostname) || normal(parsed.hostname) === WARM_UP_HOST) return EXTERNAL_LOCAL
    const verdict = await this.egress.inspect(parsed.hostname, 443).catch(() => undefined)
    return verdict && verdict.reason === null && !verdict.private ? undefined : EXTERNAL_LOCAL
  }

  /** How many connections the proxies refused (tests read it; the reasons stay in the Egress). */
  blockedCount(): number {
    const { blocks } = this.egress
    return blocks.length === 0 ? 0 : blocks[blocks.length - 1]!.seq
  }

  /** Tests only: how many proxies are open. */
  get openProxies(): number { return this.proxies.size }

  async close(): Promise<void> {
    this.closed = true
    const all = [...this.proxies.values()]
    this.proxies.clear()
    if (this.listening) app.removeListener('login', this.onLogin as never)
    this.listening = false
    await Promise.all(all.map(p => p.close()))
  }
}

/**
 * Has the session send its proxy the credential before the page asks anything: a request of the main process, in the
 * preview's session, to the warm-up name. The proxy asks for the credential (407), this request alone answers it, Chromium
 * keeps it for the session, and the proxy answers the tunnel itself (502). Whatever the outcome, it ends within WARM_UP_MS:
 * a preview whose warm-up fails still opens, only its first images may fail as before.
 */
function warmUp(ses: Session, key: string, proxy: EgressProxy): Promise<void> {
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = (): void => { if (timer) clearTimeout(timer); timer = undefined; resolve() }
    let request: Electron.ClientRequest
    try {
      request = net.request({ session: ses, url: `https://${WARM_UP_HOST}/`, method: 'HEAD', redirect: 'error', useSessionCookies: false, cache: 'no-store' })
    } catch {
      resolve()
      return
    }
    timer = setTimeout(() => { request.abort(); done() }, WARM_UP_MS)
    request.on('login', (info, callback) => {
      if (info.isProxy && `${info.host}:${info.port}` === key) callback(proxy.username, proxy.password)
      else callback()
    })
    request.on('response', response => {
      response.on('data', () => {})
      response.on('end', done)
      response.on('error', done)
    })
    request.on('error', done)
    request.on('abort', done)
    request.on('close', done)
    request.end()
  })
}

/** What the strip says of an external link that was not opened because of where it leads. */
export const EXTERNAL_LOCAL = 'endereço da máquina ou da rede local (ou que não foi possível conferir)'
