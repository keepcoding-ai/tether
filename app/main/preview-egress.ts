// The HTML previews' egress proxy (Temper T1, T2, T4 of 01/12): every preview session sends every TCP connection — fetch,
// script, frame, the workers' WebSockets, WebRTC's TURN over TCP — through ONE EgressProxy, the same code the browser's tabs
// use (extensions/browser/egress/, a copy of the package's; extensions/browser/egress-session.ts wires it the same way).
// webRequest judges the name and tells the strip why; this judges the address the name really resolves to, at connection time:
//   - the policy allows nothing local: no `allow` entry, so loopback, private, link-local, ULA… are refused whatever name
//     leads there, and no ticket is ever granted (`grant` is never called). Public destinations on the package's default
//     ports only (80, 443, 8080, 8443): webRequest already refuses plain http and ws;
//   - the proxy resolves the name once and dials the validated IP (no second lookup: DNS rebinding is closed);
//   - each session points at it with `<-loopback>` (Chromium's built-in bypass for loopback and link-local is removed);
//   - the proxy's credential is answered on the `login` event only for its own host:port. It starts on the first preview and
//     closes with the app (`close`). If it cannot start, the preview does not open.
// The same Egress also judges where an external link would take the system browser (`externalProblem`).
import { app, type Session } from 'electron'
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

/** The package's Egress, plus the tests' stand-ins. Production never sets any. */
class PreviewEgressPolicy extends Egress {
  private readonly slot: TestSlot

  constructor(slot: TestSlot) {
    super(PREVIEW_EGRESS_POLICY, host => resolveName(slot, host))
    this.slot = slot
  }

  set test(net: PreviewTestNet | undefined) { this.slot.test = net }

  override async inspect(rawHost: string, port: number): Promise<Verdict> {
    const test = this.slot.test
    if (test?.publicStandIns?.includes(normal(rawHost)) && Object.hasOwn(test.hosts, normal(rawHost))) {
      return { reason: null, ips: [...test.hosts[normal(rawHost)]!], private: false }
    }
    return super.inspect(rawHost, port)
  }
}

interface Running { proxy: EgressProxy; host: string; port: string; onLogin: (...args: never[]) => void }

export class PreviewEgress {
  private readonly egress = new PreviewEgressPolicy({ test: undefined })
  private running: Promise<Running> | undefined
  private closed = false

  /** Tests only (see PreviewTestNet). */
  setTestNet(net: PreviewTestNet | undefined): void {
    this.egress.test = net && { hosts: Object.fromEntries(Object.entries(net.hosts).map(([k, v]) => [normal(k), [...v]])), publicStandIns: (net.publicStandIns ?? []).map(normal) }
  }

  /** Points `ses` at the proxy (started on the first call). Throws when the proxy cannot start or the session refuses it. */
  async attach(ses: Session): Promise<void> {
    if (this.closed) throw new Error('the app is closing')
    const { host, port } = await this.start()
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: `${host}:${port}`, proxyBypassRules: '<-loopback>' })
    await ses.closeAllConnections()
  }

  /**
   * Why the system browser must not be sent to `url`: undefined when it may. The address is judged, never the port (the
   * system browser goes where the person clicks): this machine, the local network, or a name that cannot be resolved here.
   */
  async externalProblem(url: string): Promise<string | undefined> {
    let parsed: URL
    try { parsed = new URL(url) } catch { return 'URL inválida' }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `protocolo ${parsed.protocol} não permitido`
    if (this.egress.isPrivateHost(parsed.hostname)) return EXTERNAL_LOCAL
    const verdict = await this.egress.inspect(parsed.hostname, 443).catch(() => undefined)
    return verdict && verdict.reason === null && !verdict.private ? undefined : EXTERNAL_LOCAL
  }

  /** How many connections the proxy refused (tests read it; the reasons stay in the Egress). */
  blockedCount(): number {
    const { blocks } = this.egress
    return blocks.length === 0 ? 0 : blocks[blocks.length - 1]!.seq
  }

  async close(): Promise<void> {
    this.closed = true
    const running = this.running
    this.running = undefined
    if (!running) return
    const r = await running.catch(() => undefined)
    if (!r) return
    app.removeListener('login', r.onLogin as never)
    await r.proxy.close()
  }

  private start(): Promise<Running> {
    this.running ??= this.launch().catch(err => {
      this.running = undefined // the next preview tries again
      throw err
    })
    return this.running
  }

  private async launch(): Promise<Running> {
    const proxy = await EgressProxy.start(this.egress)
    const { hostname: host, port } = new URL(proxy.server)
    const onLogin = (e: Electron.Event, _wc: unknown, _details: unknown, info: Electron.AuthInfo, callback: (user?: string, pass?: string) => void): void => {
      if (!info.isProxy || info.host !== host || String(info.port) !== port) return
      e.preventDefault()
      callback(proxy.username, proxy.password)
    }
    app.on('login', onLogin as never)
    if (this.closed) {
      app.removeListener('login', onLogin as never)
      await proxy.close()
      throw new Error('the app is closing')
    }
    return { proxy, host, port, onLogin: onLogin as never }
  }
}

/** What the strip says of an external link that was not opened because of where it leads. */
export const EXTERNAL_LOCAL = 'endereço da máquina ou da rede local (ou que não foi possível conferir)'
