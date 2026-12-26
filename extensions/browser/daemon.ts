// The browser extension in tetherd. E8: at every launch of an AI agent the browser can be handed to it (agents.ts: a key of
// its own, an MCP file of its own, one more `--mcp-config`), by default only to the agents launched with a profile that
// marks it (`extensions.browser.serveToAgents`: perProfile | all | off; the mark is `profile.extensions.browser.serve`). The key dies with the agent's run. The side effects wait for
// `onStarted`: only the tetherd that owns the pipe sweeps what a killed one left (the CLI and Electron main, which activate
// this entry for the doctor checks, never get there).
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeSetting, readExtensionsSettings, type SettingReader, settingReaderOf } from '../../app/shared/vscode-configuration-registry.ts'
import type { DaemonCheck } from '../../src/daemon/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { ActAuthor } from '../../src/daemon/door/types.ts'
import { FILE_REACH_REQUEST, type FileReach } from './agent-acts.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { profileOption } from '../../src/core/profile.ts'
import { findNodeAsync } from '../web-bridge/warmup.ts'
import { McpHttpHost, type McpBackend } from '../../src/daemon/mcp-http.ts'
import { type BrowserBackendInput, browserDirOf, createBrowserLaunchMiddleware, endpointFileOf, keysDirOf, MCP_SERVER_NAME, releaseSlot, restoreBrowser, sweepStale } from './agents.ts'
import { warmPrivateDirs } from '../../src/core/private-dir-core.ts'
import { debugStateOf, debugSummary } from './debug-file.ts'
import { browserChecks } from './doctor.ts'
import { browserTraceSource } from './trace-source.ts'
import { auditVendor } from './vendor-rules.ts'
import { manifest } from './manifest.ts'
import { scrubLogLine } from './log-scrub.ts'
import { toolCallGate, requestWake, wakePipeUp } from './wake.ts'
import { answerResourceCall, resourceCallOf } from './agent-resources.ts'
import { PROFILE_OPTION, serveModeOf, servesAgent, type ServeMode } from './rules.ts'

export { manifest } from './manifest.ts'

/** A boolean setting of this extension as the app stores it (settings.json `extensions` object), normalized by the manifest's schema. */
export function browserFlag(api: Pick<TetherDaemon, 'settings'>, key: 'evaluate'): boolean {
  const schema = manifest.contributes!.settings![key]!
  const values = readExtensionsSettings(api.settings.get<unknown>('extensions')).values[manifest.id]
  return normalizeSetting(schema, values?.[key]) === true
}

/** This extension's settings as settings.json holds them, read now (the daemon has no change event). */
export function browserSettings(api: Pick<TetherDaemon, 'settings'>): SettingReader {
  return settingReaderOf(manifest.contributes!.settings!, readExtensionsSettings(api.settings.get<unknown>('extensions')).values[manifest.id])
}

/** The doctor's line of the debug mode: OK while off, AVISO while on (it should not stay on by accident). */
export function debugCheck(settings: SettingReader): DaemonCheck {
  const state = debugStateOf(settings)
  const name = 'depuração do navegador do tether'
  if (!state.enabled) return { level: 'OK', name, detail: debugSummary(state) }
  return { level: 'AVISO', name, detail: debugSummary(state), hint: 'desligue em Configurações > Navegador > Depuração quando terminar de investigar' }
}

/** `extensions.browser.serveToAgents` as the person set it (the old boolean included: see serveModeOf). */
export function serveMode(api: Pick<TetherDaemon, 'settings'>): ServeMode {
  return serveModeOf(readExtensionsSettings(api.settings.get<unknown>('extensions')).values[manifest.id]?.serveToAgents)
}

/** Whether the launch's profile carries the browser option (a slot without a profile, or whose profile is gone, does not). */
export function profileMarked(api: Pick<TetherDaemon, 'profiles'>, slot: Pick<SlotMeta, 'profileId'>): boolean {
  return !!slot.profileId && profileOption(api.profiles.get(slot.profileId), manifest.id, PROFILE_OPTION) === true
}

/** The launch decision: the global mode and the slot's profile. */
export function serveFor(api: Pick<TetherDaemon, 'settings' | 'profiles'>, slot: Pick<SlotMeta, 'profileId'>): boolean {
  return servesAgent(serveMode(api), profileMarked(api, slot))
}

/** What the daemon uses of the vendored bundle as a module (packages/browser src/tether-server.ts). */
interface BrowserBundle {
  createTetherBrowserServer(opts: {
    endpointFile: string; keyFile: string; allowEvaluate?: boolean; env?: Record<string, string | undefined>
    log?: (line: string) => void; sessionIdleMs?: number
    /** The call trace's file (JSON lines); without it, a server given `log` traces into `log`. A server older than the trace ignores it. */
    traceFile?: string
  }): McpBackend
}

/**
 * The slots' servers inside the daemon: the vendored bundle is checked against its manifests and imported ONCE, at the first
 * agent that initializes (never at startup: a daemon whose agents do not use the browser never loads it); each slot then gets
 * its own server object. A bundle that is not whole is never loaded into the daemon: the error reaches the agent's CLI.
 */
export function createBrowserBackends(vendorDir: string, server: string, log: (msg: string) => void, importBundle: (path: string) => Promise<unknown> = p => import(pathToFileURL(p).href), readText?: (path: string) => Promise<string | undefined>): (input: BrowserBackendInput) => Promise<McpBackend> {
  let bundle: Promise<BrowserBundle> | undefined
  const load = async (): Promise<BrowserBundle> => {
    const problems = await auditVendor(vendorDir)
    if (problems.length) throw new Error(`servidor do navegador não confere com o manifesto (${problems[0]}${problems.length > 1 ? `, +${problems.length - 1}` : ''})`)
    const m = await importBundle(server) as Partial<BrowserBundle>
    if (typeof m.createTetherBrowserServer !== 'function') throw new Error('o servidor vendorizado do navegador não tem a entrada de biblioteca (createTetherBrowserServer): revendorize')
    return m as BrowserBundle
  }
  return async input => {
    bundle ??= load()
    // A failed load is tried again by the next agent (the folder may have been repaired).
    bundle.catch(() => { bundle = undefined })
    const lib = await bundle
    const server = lib.createTetherBrowserServer({
      endpointFile: input.endpointFile,
      keyFile: input.keyFile,
      ...(input.evaluate ? { allowEvaluate: true } : {}),
      env: input.env,
      // The server lives as long as the agent's run: its session is not released for being idle.
      sessionIdleMs: Infinity,
      // The call trace (one JSON line per call, with its id) in <home>/browser/mcp.log, next to endpoint.json, where
      // `tether trace` and the doctor read it; the `log` below keeps only the connection line for tetherd.log.
      traceFile: join(dirname(input.endpointFile), 'mcp.log'),
      // Only the connection's own line; tool failures name addresses and stay out of the log.
      log: line => { if (line.startsWith('connected')) log(line) },
    })
    // The tabs' lifecycle tools (agent-resources.ts) are answered here, never by the server.
    const own = readText ? (call: ResourceCall) => answerResourceCall(call, { readText, endpointFile: input.endpointFile, keyFile: input.keyFile }) : undefined
    return wakeBeforeCalls(server, () => requestWake(input.endpointFile), own)
  }
}

type ResourceCall = NonNullable<ReturnType<typeof resourceCallOf>>

/**
 * The browser process runs only while something needs it: an agent's tool call, over HTTP, first asks the app to have it up
 * (wake.ts). The server's transport is wrapped so its incoming tool calls wait for that; everything else passes in order.
 */
export function wakeBeforeCalls(backend: McpBackend, wake: () => Promise<unknown>, own?: (call: ResourceCall) => Promise<Record<string, unknown>>): McpBackend {
  return {
    close: () => backend.close(),
    connect: transport => {
      const gate = toolCallGate(wake)
      let handler: ((message: unknown, extra?: unknown) => void) | undefined
      // A call of the tether's own tools is answered on the transport (the client hears it as the server's answer).
      const deliver = (m: unknown, e: unknown): void => {
        const call = own ? resourceCallOf(m) : undefined
        if (!call || !own) { handler?.(m, e); return }
        void own(call).then(reply => transport.send(reply as Parameters<typeof transport.send>[0])).catch(() => {})
      }
      const wrapped = new Proxy(transport, {
        get: (t, prop) => (prop === 'onmessage' ? handler : bound(t, prop)),
        set: (t, prop, value) => {
          if (prop !== 'onmessage') { (t as unknown as Record<PropertyKey, unknown>)[prop] = value; return true }
          handler = value as typeof handler
          t.onmessage = value ? (message, extra) => gate.push(message, extra, deliver) : undefined
          return true
        },
      })
      return backend.connect(wrapped)
    },
  }
}

function bound(target: object, prop: PropertyKey): unknown {
  const v = (target as Record<PropertyKey, unknown>)[prop]
  return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
}

/**
 * How far the being that is acting goes among the files of this computer (being-files.ts): all of them with total reach, else the
 * folders its own panes were created in, fixed for the life of each pane. null for whoever is not a being: an agent of a pane
 * opens a file with its browser tools, which ask the person.
 */
export function fileReachOf(api: Pick<TetherDaemon, 'reach' | 'slots'>, by: ActAuthor | undefined): FileReach | null {
  if (!by?.being) return null
  const { id, name } = by
  if (api.reach.sees(id, { kind: 'person', id: 'person' })) return { id, name, reach: { total: true } }
  const own = api.slots.list().filter(s => api.reach.sees(id, { kind: 'pane', id: s.slotId }))
  return { id, name, reach: { folders: [...new Set(own.map(s => s.folder ?? s.cwd))] } }
}

export function activate(api: TetherDaemon): IDisposable[] {
  // The server over HTTP for agents with `mcp.http` (agents.ts). It listens only in the tetherd that owns the pipe (onStarted):
  // elsewhere urlOf is undefined and the stdio path applies.
  const log = (msg: string): void => api.log(scrubLogLine(msg))
  const vendorDir = resolve(import.meta.dirname ?? '.', 'vendor')
  const backend = createBrowserBackends(vendorDir, resolve(vendorDir, 'tether-browser', 'server.mjs'), log, undefined, path => api.io.tryReadText(path).catch(() => undefined))
  const http = new McpHttpHost({
    name: MCP_SERVER_NAME, log,
    persist: {
      home: () => api.home,
      restore: (slotId, data) => restoreBrowser(api, backend, slotId, data),
      // The key file too: it is the same key the old port may have been sent.
      onDiscard: slotId => { void releaseSlot(api.home, slotId, api.io) },
      onLost: (slotId, lost) => api.mcpSwap.lost(slotId, MCP_SERVER_NAME, lost),
    },
  })
  let listening: Promise<number> | undefined
  // The system node, looked up through the executor once (a miss is asked again); the daemon's own binary is the last resort.
  let nodeFound: Promise<string | undefined> | undefined
  const nodeOf = (): Promise<string | undefined> => {
    nodeFound ??= (async () => (await findNodeAsync(api.io)) ?? ((await api.io.exists(process.execPath)) ? process.execPath : undefined))().catch(() => undefined).then(n => { if (!n) nodeFound = undefined; return n })
    return nodeFound
  }
  const middleware = createBrowserLaunchMiddleware({
    io: api.io,
    http,
    ready: () => listening ?? Promise.resolve(),
    backend,
    home: api.home,
    agent: name => api.agents.get(name),
    serve: slot => serveFor(api, slot),
    evaluate: () => browserFlag(api, 'evaluate'),
    // Read on use: Electron main bundles this module as CommonJS (import.meta.dirname is undefined there), and never runs it.
    server: resolve(import.meta.dirname ?? '.', 'vendor', 'tether-browser', 'server.mjs'),
    proxy: resolve(import.meta.dirname ?? '.', 'mcp-proxy.mjs'),
    // The system node, like the bridge's MCP shell and tetherd itself; the daemon's own binary (a renamed node) is the last resort.
    node: nodeOf,
    log: msg => api.log(scrubLogLine(msg)),
  })
  return [
    api.requests.handle(FILE_REACH_REQUEST, (_args, { by }) => fileReachOf(api, by)),
    api.onStarted(() => {
      // First, the adopted agents' way back: they try to reconnect for about 30 s.
      const adopted = api.mcpSwap.adopted()
      listening = http.start(adopted)
      // The owner-only check of the key folders (whoami + icacls) off the loop, so the first launch does not spawn them synchronously.
      void warmPrivateDirs([browserDirOf(api.home), keysDirOf(api.home)], log)
      void sweepStale(api.home, api.io, adopted).then(
        n => { if (n) api.log(`${n} arquivo(s) de chave/MCP do navegador de um tetherd anterior removidos`) },
        e => api.log(`limpeza de chaves do navegador falhou: ${e instanceof Error ? e.message : String(e)}`),
      )
      listening.then(
        port => api.log(`navegador servido aos agentes por HTTP em 127.0.0.1:${port}`),
        e => api.log(`servidor HTTP do navegador não subiu (${e instanceof Error ? e.message : String(e)}); agentes recebem o navegador por stdio`),
      )
    }),
    api.launch.use(middleware),
    api.onSlot(ev => { if (ev.kind === 'exited' && ev.slot.kind !== 'shell') { http.revoke(ev.slot.slotId); void releaseSlot(api.home, ev.slot.slotId, api.io) } }),
    { dispose: () => { void http.close() } },
    ...browserChecks({ home: api.home, appUp: () => wakePipeUp(endpointFileOf(api.home)) }).map(check => api.doctor.register(check)),
    api.doctor.register(async () => debugCheck(browserSettings(api))),
    api.traces.register(browserTraceSource(api.home)),
  ]
}
