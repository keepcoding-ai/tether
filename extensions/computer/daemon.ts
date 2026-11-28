// The computer use extension in tetherd: the agents launched with a profile that has the option "Computer use"
// (`profile.extensions.computer.serve`) get the MCP server `tether-computer` (agents.ts: a key of their own, an MCP file of
// their own), served by an HTTP host of this extension with the slot's server inside the daemon (server.ts). The executor
// that touches the screen is ONE process for the daemon (executor-launcher.ts), made at the first tool call and closed with
// the extension. The side effects wait for `onStarted`: only the tetherd that owns the pipe listens and sweeps (the CLI and
// Electron main activate this entry too, and never get there). Nothing runs at import time (the app bundles this as CJS).
// The manifest first: src/core/profile.ts loads the extension indexes (src/agents/load.ts), which read this module's
// `manifest` while it is still being evaluated when this module is the first one imported.
import { manifest } from './manifest.ts'
import { resolve } from 'node:path'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { profileOption } from '../../src/core/profile.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { McpHttpHost, type McpSlotRoutes } from '../../src/daemon/mcp-http.ts'
import { findNodeAsync } from '../web-bridge/warmup.ts'
import { createComputerLaunchMiddleware, releaseSlot, sweepStale } from './agents.ts'
import { ComputerControl } from './control.ts'
import type { ExecutorHost } from './executor-host.ts'
import { createExecutorHost } from './executor-launcher.ts'
import { ComputerJournal } from './journal.ts'
import { PROFILE_OPTION } from './rules.ts'
import { ComputerMcp, MCP_SERVER_NAME } from './server.ts'

export { manifest } from './manifest.ts'

// What the app (the renderer and main, through the pipe) gets of the control, under ext 'computer':
//   events  `state`  ComputerState (control.ts): the switch, the person's hands, who holds the turn; at every change;
//           `action` ComputerLastAction: the last action of one slot, at every tool call;
//   requests `status` → ComputerStatus (the state plus the last action of each slot); `pause` / `resume` → ComputerState;
//           `log` { slotId, offset?, limit? } → LogPage (journal.ts), most recent first;
//           `shot` { slotId, name } → { mime: 'image/jpeg', base64 } | null: a thumbnail named in a log entry's `shots`.
export const EVENT_STATE = 'state'
export const EVENT_ACTION = 'action'
export const REQUEST_STATUS = 'status'
export const REQUEST_PAUSE = 'pause'
export const REQUEST_RESUME = 'resume'
export const REQUEST_LOG = 'log'
export const REQUEST_SHOT = 'shot'

const asRecord = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})
const slotIdArg = (a: Record<string, unknown>): string => {
  if (typeof a.slotId !== 'string' || !a.slotId) throw new Error('slotId é obrigatório')
  return a.slotId
}
const numArg = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** The pipe side of the control and the journal: the events and requests above. */
export function wireControl(api: Pick<TetherDaemon, 'events' | 'requests'>, control: ComputerControl, journal: ComputerJournal): IDisposable[] {
  return [
    control.onState(s => api.events.emit(EVENT_STATE, s)),
    control.onAction(a => api.events.emit(EVENT_ACTION, a)),
    api.requests.handle(REQUEST_STATUS, () => control.status()),
    api.requests.handle(REQUEST_PAUSE, () => { control.pause(); return control.state() }),
    api.requests.handle(REQUEST_RESUME, () => { control.resume(); return control.state() }),
    api.requests.handle(REQUEST_LOG, args => {
      const a = asRecord(args)
      return journal.read(slotIdArg(a), { offset: numArg(a.offset), limit: numArg(a.limit) })
    }),
    api.requests.handle(REQUEST_SHOT, async args => {
      const a = asRecord(args)
      const base64 = await journal.shot(slotIdArg(a), typeof a.name === 'string' ? a.name : '')
      return base64 === undefined ? null : { mime: 'image/jpeg', base64 }
    }),
  ]
}

/** Whether the launch's profile carries the option (a slot without a profile, or whose profile is gone, does not). */
export function serveFor(api: Pick<TetherDaemon, 'profiles'>, slot: Pick<SlotMeta, 'profileId'>): boolean {
  return !!slot.profileId && profileOption(api.profiles.get(slot.profileId), manifest.id, PROFILE_OPTION) === true
}

/** The host's routes with the local address the agents are given (`localhost`; the host binds 127.0.0.1). */
export function localRoutes(http: McpHttpHost): McpSlotRoutes {
  return {
    urlOf: slotId => (http.port === undefined ? undefined : `http://localhost:${http.port}/mcp/${encodeURIComponent(slotId)}`),
    grant: (slotId, key, spec) => http.grant(slotId, key, spec),
    revoke: slotId => http.revoke(slotId),
  }
}

export function activate(api: TetherDaemon): IDisposable[] {
  const log = (msg: string): void => api.log(`computer: ${msg}`)
  const http = new McpHttpHost({ name: MCP_SERVER_NAME, log })
  let executor: ExecutorHost | undefined
  const control = new ComputerControl({ nameOf: slotId => api.slots.get(slotId)?.name })
  const journal = new ComputerJournal({ home: api.home, io: api.io, log })
  const mcp = new ComputerMcp({ executor: () => (executor ??= createExecutorHost({ log })), log, control, journal })
  let listening: Promise<number> | undefined
  // The system node for the stdio relay, looked up once (a miss is asked again); the daemon's own binary is the last resort.
  let nodeFound: Promise<string | undefined> | undefined
  const nodeOf = (): Promise<string | undefined> => {
    nodeFound ??= (async () => (await findNodeAsync(api.io)) ?? ((await api.io.exists(process.execPath)) ? process.execPath : undefined))().catch(() => undefined).then(n => { if (!n) nodeFound = undefined; return n })
    return nodeFound
  }
  const middleware = createComputerLaunchMiddleware({
    io: api.io,
    home: api.home,
    http: localRoutes(http),
    ready: () => listening ?? Promise.resolve(),
    backend: slotId => mcp.backendFor(slotId),
    agent: name => api.agents.get(name),
    serve: slot => serveFor(api, slot),
    // Read on use: Electron main bundles this module as CommonJS (import.meta.dirname is undefined there), and never runs it.
    relay: resolve(import.meta.dirname ?? '.', 'mcp-stdio.mjs'),
    node: nodeOf,
    log,
  })
  return [
    api.onStarted(() => {
      void sweepStale(api.home, api.io).then(
        n => { if (n) log(`${n} arquivo(s) de chave/MCP de um tetherd anterior removidos`) },
        e => log(`limpeza de chaves falhou: ${e instanceof Error ? e.message : String(e)}`),
      )
      listening = http.listen()
      listening.then(
        port => log(`servido aos agentes por HTTP em localhost:${port}`),
        e => log(`servidor HTTP não subiu (${e instanceof Error ? e.message : String(e)}); agentes lançados sem o computer use`),
      )
    }),
    api.launch.use(middleware),
    ...wireControl(api, control, journal),
    api.onSlot(ev => {
      if (ev.kind !== 'exited' || ev.slot.kind === 'shell') return
      const id = ev.slot.slotId
      http.revoke(id); mcp.forget(id); control.forget(id); journal.forget(id)
      void releaseSlot(api.home, id, api.io)
    }),
    { dispose: () => { void http.close(); executor?.close() } },
  ]
}
