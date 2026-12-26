// The computer use extension in tetherd: the agents launched with a profile that has the option "Computer use"
// (`profile.extensions.computer.serve`) get the MCP server `tether-computer` (agents.ts: a key of their own, an MCP file of
// their own), served by an HTTP host of this extension with the slot's server inside the daemon (server.ts). The executor
// that touches the screen is ONE process for the daemon (executor-launcher.ts), made at the first tool call and closed with
// the extension. The side effects wait for `onStarted`: only the tetherd that owns the pipe listens and sweeps (the CLI and
// Electron main activate this entry too, and never get there). Nothing runs at import time (the app bundles this as CJS).
// The manifest first: src/core/profile.ts loads the extension indexes (src/agents/load.ts), which read this module's
// `manifest` while it is still being evaluated when this module is the first one imported.
import { EXT_ID, manifest } from './manifest.ts'
import { resolve } from 'node:path'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { McpHttpHost, type McpSlotRoutes } from '../../src/daemon/mcp-http.ts'
import { findNodeAsync } from '../web-bridge/warmup.ts'
import { createComputerLaunchMiddleware, releaseSlot, sweepStale } from './agents.ts'
import { ComputerControl, USE_QUESTION } from './control.ts'
import type { ExecutorHost } from './executor-host.ts'
import { createExecutorHost } from './executor-launcher.ts'
import { ComputerJournal, type LineFilter } from './journal.ts'
import { ComputerSessions } from './sessions.ts'
import { LEASE_SWEEP_MS, nudgeText } from '../../app/shared/resource-lease.ts'
import { slotNoticesPath } from '../../src/core/paths.ts'
import { noticeLine } from '../../src/daemon/notices.ts'
import { PURGE_EVERY_MS, RETENTION_KEY, retentionDaysOf, retentionMsOf } from '../../app/shared/resource-life.ts'
import { computerOn, PROFILE_OPTION } from './rules.ts'
import { parseSetServe } from './serve-toggle.ts'
import { ComputerMcp, MCP_SERVER_NAME } from './server.ts'

export { manifest } from './manifest.ts'

// What the app (the renderer, which relays main) gets of the control, under ext 'computer': the events and requests named in
// wire.ts (pure, shared with the renderer).
import { EVENT_ACTION, EVENT_RESOURCES, EVENT_STATE, REQUEST_CLOSE, REQUEST_EMPTY, REQUEST_EXPORT, REQUEST_LOG, REQUEST_PAUSE, REQUEST_RELEASE, REQUEST_REOPEN, REQUEST_RESOURCES, REQUEST_RESTORE, REQUEST_RESUME, REQUEST_SESSIONS, REQUEST_SET_SERVE, REQUEST_SHOT, REQUEST_STATUS, REQUEST_STOP_TURN } from './wire.ts'
export { EVENT_ACTION, EVENT_RESOURCES, EVENT_STATE, REQUEST_CLOSE, REQUEST_EMPTY, REQUEST_EXPORT, REQUEST_LOG, REQUEST_PAUSE, REQUEST_RELEASE, REQUEST_REOPEN, REQUEST_RESOURCES, REQUEST_RESTORE, REQUEST_RESUME, REQUEST_SESSIONS, REQUEST_SET_SERVE, REQUEST_SHOT, REQUEST_STATUS, REQUEST_STOP_TURN } from './wire.ts'

const asRecord = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})
const slotIdArg = (a: Record<string, unknown>): string => {
  if (typeof a.slotId !== 'string' || !a.slotId) throw new Error('slotId é obrigatório')
  return a.slotId
}
const numArg = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** The person ends the slot's active session (if any) and its turn goes back: what the pad's "Fechar" does to a live one. */
function closeActive(sessions: ComputerSessions | undefined, control: ComputerControl | undefined, slotId: string, ids?: string[]): number {
  const list = ids ?? ((): string[] => { const cur = sessions?.current(slotId); return cur === undefined ? [] : [cur] })()
  const r = sessions?.closeByPerson(slotId, list) ?? { closed: 0, live: true }
  if (r.live) control?.yieldTurn(slotId)
  return r.closed
}

/** The pipe side of the control and the journal: the events and requests above. */
export function wireControl(api: Pick<TetherDaemon, 'events' | 'requests' | 'slots'> & Partial<Pick<TetherDaemon, 'log'>>, control: ComputerControl, journal: ComputerJournal, sessions?: ComputerSessions): IDisposable[] {
  // One session's lines: by its id, or by time for an earlier one (sessions.ts legacy).
  const only = (a: Record<string, unknown>): LineFilter => (typeof a.session !== 'string' ? {} : sessions ? sessions.sessionFilter(a.session) : { session: a.session })
  return [
    control.onState(s => api.events.emit(EVENT_STATE, s)),
    control.onAction(a => api.events.emit(EVENT_ACTION, a)),
    api.requests.handle(REQUEST_STATUS, () => control.status()),
    api.requests.handle(REQUEST_PAUSE, args => {
      const via = asRecord(args).via
      const origin = via === 'pad' ? 'pelo pad' : via === 'shortcut' ? 'pelo atalho global' : 'de origem desconhecida'
      const paused = control.pause()
      api.log?.(`computer: pausa pedida ${origin}${paused ? '' : ' (já estava pausado)'}`)
      return control.state()
    }),
    api.requests.handle(REQUEST_STOP_TURN, args => {
      // The frame names the agent it shows: that one stops even if its turn lapsed or passed to another meanwhile
      // (yieldTurn only releases a turn that is still its own). Without a slot, the current holder stops.
      const named = asRecord(args).slotId
      const target = typeof named === 'string' && named !== '' ? named : control.state().turn?.slotId
      if (target !== undefined) {
        closeActive(sessions, control, target)
        control.markRefused(target)
      }
      return control.state()
    }),
    api.requests.handle(REQUEST_RESUME, () => { control.resume(); return control.state() }),
    api.requests.handle(REQUEST_SET_SERVE, async args => {
      const { slotId, on } = parseSetServe(args)
      const kind = api.slots.get(slotId)?.kind
      if (!kind) throw new Error('guia desconhecida')
      if (kind === 'shell') throw new Error('só uma guia de agente tem uso do computador')
      await api.slots.setExt(slotId, { [EXT_ID]: { [PROFILE_OPTION]: on } })
      return { on }
    }),
    api.requests.handle(REQUEST_LOG, args => {
      const a = asRecord(args)
      return journal.read(slotIdArg(a), { offset: numArg(a.offset), limit: numArg(a.limit), ...only(a) })
    }),
    api.requests.handle(REQUEST_EXPORT, args => {
      const a = asRecord(args)
      const id = slotIdArg(a)
      return journal.exportSession(id, typeof a.name === 'string' && a.name ? a.name : control.name(id), undefined, only(a))
    }),
    api.requests.handle(REQUEST_SHOT, async args => {
      const a = asRecord(args)
      const name = typeof a.name === 'string' ? a.name : ''
      if (a.original === true) {
        const o = await journal.original(slotIdArg(a), name)
        return o === undefined ? null : { mime: 'image/png', base64: o.base64, path: o.path }
      }
      const base64 = await journal.shot(slotIdArg(a), name)
      return base64 === undefined ? null : { mime: 'image/jpeg', base64 }
    }),
  ]
}

/** The pipe side of the sessions' lifecycle (sessions.ts): the person's counts, lists, restore and empty-now. */
export function wireSessions(api: Pick<TetherDaemon, 'events' | 'requests'>, sessions: ComputerSessions, control?: ComputerControl): IDisposable[] {
  const idsOf = (a: Record<string, unknown>): string[] => (Array.isArray(a.ids) ? a.ids.filter((x): x is string => typeof x === 'string') : [])
  return [
    api.requests.handle(REQUEST_RESOURCES, () => sessions.counts()),
    api.requests.handle(REQUEST_SESSIONS, args => {
      const a = asRecord(args)
      if (a.reserved === true) return sessions.reserved()
      return a.slotId === undefined ? sessions.visible() : sessions.visibleOf(slotIdArg(a))
    }),
    api.requests.handle(REQUEST_RELEASE, args => {
      const a = asRecord(args)
      const ids = Array.isArray(a.ids) ? a.ids.filter((x): x is string => typeof x === 'string') : []
      return { released: sessions.release(slotIdArg(a), ids) }
    }),
    api.requests.handle(REQUEST_CLOSE, args => {
      const a = asRecord(args)
      const slotId = slotIdArg(a)
      return { closed: closeActive(sessions, control, slotId, idsOf(a)) }
    }),
    api.requests.handle(REQUEST_REOPEN, args => {
      const a = asRecord(args)
      return { reopened: sessions.reopen(slotIdArg(a), idsOf(a)) }
    }),
    api.requests.handle(REQUEST_RESTORE, args => {
      const a = asRecord(args)
      return { restored: typeof a.id === 'string' && sessions.restore(a.id) }
    }),
    api.requests.handle(REQUEST_EMPTY, async args => {
      const a = asRecord(args)
      const ids = Array.isArray(a.ids) ? a.ids.filter((x): x is string => typeof x === 'string') : undefined
      return { emptied: await sessions.emptyReserved(ids) }
    }),
  ]
}

/** The shared retention of agent resources, read from settings.json now (the daemon has no change event). */
export function retentionOf(api: { settings: Pick<TetherDaemon['settings'], 'get'> }): number {
  return retentionMsOf(retentionDaysOf(api.settings.get<unknown>(RETENTION_KEY)))
}

/**
 * Whether the launch gets computer use (rules.ts computerOn): the slot's own `ext.computer.serve` wins, a `false` too; without
 * it, the launch's profile (a slot without a profile, or whose profile is gone, does not).
 */
export function serveFor(api: Pick<TetherDaemon, 'profiles'>, slot: Pick<SlotMeta, 'profileId' | 'ext'>): boolean {
  const profile = slot.profileId ? api.profiles.get(slot.profileId) : undefined
  return computerOn(slot.ext, profile?.extensions)
}

/** The host's routes with the local address the agents are given (`localhost`; the host binds 127.0.0.1). */
export function localRoutes(http: McpHttpHost): McpSlotRoutes {
  return {
    urlOf: slotId => (http.port === undefined ? undefined : `http://localhost:${http.port}/mcp/${encodeURIComponent(slotId)}`),
    grant: (slotId, key, spec) => http.grant(slotId, key, spec),
    revoke: slotId => http.revoke(slotId),
  }
}

/** The idle window the journal's session-less lines were grouped by when sessions began (kept: those groups are fixed once read). */
const LEGACY_IDLE_MS = 15 * 60_000

export function activate(api: TetherDaemon): IDisposable[] {
  const log = (msg: string): void => api.log(`computer: ${msg}`)
  const http = new McpHttpHost({
    name: MCP_SERVER_NAME, log,
    persist: {
      home: () => api.home,
      restore: slotId => ({ create: () => mcp.backendFor(slotId) }),
      // The key file of the stdio relay too: it is the same key the old port may have been sent.
      onDiscard: slotId => { void releaseSlot(api.home, slotId, api.io) },
      onLost: (slotId, lost) => api.mcpSwap.lost(slotId, MCP_SERVER_NAME, lost),
    },
  })
  let executor: ExecutorHost | undefined
  // The person's hands ask her leave through the core's corner card; a use window ends with the session it was used in.
  const control = new ComputerControl({
    nameOf: slotId => api.slots.get(slotId)?.name,
    ask: (slotId, question) => api.person.ask(slotId, question),
    tell: (slotId, text, askId) => {
      api.delivery.deliver(slotId, { kind: 'notice', from: { name: 'tether', id: 'tether', role: 'system' }, body: `Your question "${USE_QUESTION.title}": ${text}`, about: { kind: 'ask', id: askId } })
        .catch((e: unknown) => log(`resposta da pessoa não entregue a ${slotId} (${e instanceof Error ? e.message : String(e)})`))
    },
    sessionOf: slotId => sessions.current(slotId),
    deciding: () => api.person.deciding(),
  })
  const journal = new ComputerJournal({ home: api.home, io: api.io, log })
  // The sessions' counts reach the interface coalesced: one event per tick of the loop, whatever changed in it.
  let countsQueued = false
  const sessions: ComputerSessions = new ComputerSessions({
    home: api.home, io: api.io, log,
    retentionMs: () => retentionOf(api),
    drop: (slotId, ids, ranges) => journal.dropSessions(slotId, ids, ranges),
    onChange: () => {
      if (countsQueued) return
      countsQueued = true
      queueMicrotask(() => { countsQueued = false; api.events.emit(EVENT_RESOURCES, sessions.counts()) })
    },
  })
  let purgeTimer: NodeJS.Timeout | undefined
  let leaseTimer: NodeJS.Timeout | undefined
  const mcp = new ComputerMcp({ executor: () => (executor ??= createExecutorHost({ log })), log, control, journal, sessions })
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
      // First, the adopted agents' way back: they try to reconnect for about 30 s.
      const adopted = api.mcpSwap.adopted()
      listening = http.start(adopted)
      void sweepStale(api.home, api.io, adopted).then(
        n => { if (n) log(`${n} arquivo(s) de chave/MCP de um tetherd anterior removidos`) },
        e => log(`limpeza de chaves falhou: ${e instanceof Error ? e.message : String(e)}`),
      )
      // The sessions: read once, expired ones purged now and then on a coarse timer (the queue: only the expired cost).
      // The lines written before sessions existed become earlier sessions, once per home (then they live as any other).
      void sessions.load().then(async () => {
        if (sessions.needsLegacyScan()) {
          for (const [slotId, runs] of await journal.legacyRuns(LEGACY_IDLE_MS)) sessions.adoptLegacy(slotId, runs, api.slots.get(slotId)?.name)
          sessions.markLegacyDone()
        }
        return sessions.purge()
      }).catch(e => log(`sessões: leitura falhou (${e instanceof Error ? e.message : String(e)})`))
      purgeTimer = setInterval(() => { void sessions.purge().catch(() => {}) }, PURGE_EVERY_MS)
      purgeTimer.unref()
      // The leases: ONE sweep for every session (the active ones only). A nudge goes to the owner agent's notices (delivered on
      // its next step, never typed, never to the person).
      leaseTimer = setInterval(() => {
        for (const n of sessions.sweepLeases()) {
          void api.io.appendText(slotNoticesPath(api.home, n.slotId), noticeLine(nudgeText(`a sua sessão do computador (${n.sessionId})`, n.deadline, 'ComputerSession action "lease" com minutes e reason'))).catch(e => log(`aviso de prazo não gravado (${e instanceof Error ? e.message : String(e)})`))
        }
      }, LEASE_SWEEP_MS)
      leaseTimer.unref()
      listening.then(
        port => log(`servido aos agentes por HTTP em localhost:${port}`),
        e => log(`servidor HTTP não subiu (${e instanceof Error ? e.message : String(e)}); agentes lançados sem o computer use`),
      )
    }),
    api.launch.use(middleware),
    api.person.onDeciding(() => control.settled()),
    ...wireControl(api, control, journal, sessions),
    ...wireSessions(api, sessions, control),
    api.onSlot(ev => {
      if (ev.kind !== 'exited' || ev.slot.kind === 'shell') return
      const id = ev.slot.slotId
      http.revoke(id); mcp.forget(id); control.forget(id); journal.forget(id); sessions.slotEnded(id)
      void releaseSlot(api.home, id, api.io)
    }),
    { dispose: () => { if (purgeTimer) clearInterval(purgeTimer); if (leaseTimer) clearInterval(leaseTimer); sessions.dispose(); void http.close(); executor?.close() } },
  ]
}
