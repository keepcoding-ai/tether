// The Tether Bridge offered to the agents of the panes (F7 C3, design §1.1-d, §1.4, §2.2), as pure rules the daemon
// entry wires and the unit test drives:
//   - the launch middleware: every AI agent launch (never a plain shell) gets the --mcp-config file C2 wrote
//     (<TETHER_HOME>/mcp/tether-bridge.json) through the agent's own AgentContribution.mcp.inject, plus its identity for
//     the bridge in the env: ATRIUM_BRIDGE_CLIENT_ID=tether:<slotId> and ATRIUM_BRIDGE_CLIENT_NAME = the text of the pane's
//     tab (slot name, else session title, else folder; app/shared/agent-info.ts slotTitle), unique among the agents the
//     bridge serves ("atrium", "atrium 2"). The MCP shell turns them into the X-Bridge-Client headers (bridge A5); an older
//     shell ignores them. The name is a label for the person to read at the browser and authorizes nothing (the tabs are
//     owned by the id). Over HTTP the shell reads the env at every request, so a renamed tab renames the agent at its next
//     call (BridgeIdentities.follow); over stdio (soul) the name is the one of the launch.
//     The switch `extensions.web-bridge.serveToAgents` (D8, default on) leaves the plan untouched when off, and so does a
//     missing MCP file (the setup failed: no half-wired agent) or an agent without `mcp` (it would not know the flag);
//   - the release: when an agent slot exits, POST /clients/<id>/release on the bridge daemon (bearer = the home's api.key,
//     read at that moment and never logged), so the extension lets the agent's tabs go and folds its group (§1.4). Best
//     effort: a daemon that is down, slow or older than A6 (404) is a log line, never an error and never a wait of the slot.
//   - HTTP (an agent whose contribution says `mcp.http`, while the daemon's host listens): the agent gets a per-slot file
//     <TETHER_HOME>/mcp/tether-bridge/<slotId>.json, `{ type: "http", url: /mcp/<slotId>, Bearer ${TETHER_BRIDGE_MCP_KEY} }`,
//     and a fresh key in its env under that name (the CLI expands it; the key exists only in memory and in that env). The
//     host runs the slot's MCP shell INSIDE the daemon (the vendored bundle as a library, with the env of the stdio file and
//     the slot's identity) for as long as the agent's run lives: no process for the bridge, in the agent or in the daemon.
//     The upload authorizations are kept with the slot (grant-store.ts), not in the shell's memory.
//     An agent adopted from the previous tetherd gets its shell back (restoreBridge): the stdio file's env is read again, the
//     identity is made again from the slot, and only BRIDGE_ENV of its launch env is kept on disk; the rest never is.
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { folderNameOf, slotTitle } from '../../app/shared/agent-info.ts'
import { httpMcpConfigOf, mcpHttpFor } from '../../src/agents/mcp.ts'
import type { AgentContribution } from '../../src/agents/registry.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { SLOT_ID_RE } from '../../src/core/store-model.ts'
import type { McpBackend, McpBackendSpec, McpSlotRoutes } from '../../src/daemon/mcp-http.ts'
import { pickEnv } from '../../src/daemon/mcp-state.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { MCP_SERVER_NAME } from './paths.ts'

export const ENV_CLIENT_ID = 'ATRIUM_BRIDGE_CLIENT_ID'
export const ENV_CLIENT_NAME = 'ATRIUM_BRIDGE_CLIENT_NAME'
/** The env var of the agent's CLI that carries the slot's bearer for the bridge over HTTP. */
export const ENV_BRIDGE_MCP_KEY = 'TETHER_BRIDGE_MCP_KEY'
/**
 * What the vendored shell reads of the agent's launch env, besides what the tether itself sets (the stdio file's
 * ATRIUM_BRIDGE_HOME, _PORT and _SERVER_NAME; the identity's _CLIENT_ID and _CLIENT_NAME): folders and the PATH of a key file,
 * no secret. A new one there must be added here (test/unit/ext.web-bridge-http.test.ts holds the list).
 */
export const BRIDGE_ENV = ['ATRIUM_BRIDGE_UPLOAD_DIRS', 'ATRIUM_BRIDGE_UPLOAD_DIRS_TRUSTED', 'ATRIUM_BRIDGE_KEY_FILE'] as const // secret-guard:allow (variable names)
/** The one variable it reads that IS a secret: an API key given by value, used only without a key file. It never goes to disk. */
export const ENV_BRIDGE_API_KEY = 'ATRIUM_BRIDGE_KEY'
/** What a slot's bridge shell inside the daemon is made of (the vendored bundle's `createBridgeMcp`). */
export interface BridgeBackendInput {
  slotId: string
  /** The environment the shell reads instead of the daemon's own: the stdio file's env, the agent's launch env and the slot's identity. */
  env: Record<string, string>
  /** The node that starts the bridge daemon when it does not answer. */
  node: string
}

/** The stdio entry of the bridge's --mcp-config (bridge-home.ts mcpConfigOf): its server name, args and env. */
export async function readStdioEntry(configFile: string, io: DaemonIo = fsIo): Promise<{ name: string; args: string[]; env: Record<string, string> } | undefined> {
  try {
    const cfg = JSON.parse(await io.readText(configFile)) as { mcpServers?: Record<string, { args?: unknown; env?: unknown }> }
    const [name, e] = Object.entries(cfg.mcpServers ?? {})[0] ?? []
    if (!name || !e || !Array.isArray(e.args) || !e.args.every(a => typeof a === 'string')) return undefined
    const env = typeof e.env === 'object' && e.env !== null ? Object.fromEntries(Object.entries(e.env).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {}
    return { name, args: e.args as string[], env }
  } catch { return undefined }
}

/** The bridge's own rules for a client (chrome-extensions/bridge/shared/protocol.ts: CLIENT_ID_PATTERN, CLIENT_NAME_MAX). */
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/
export const CLIENT_NAME_MAX = 80

/** `tether:<slotId>`: the agent's identity at the bridge, one per slot, stable across the slot's restarts. */
export const clientIdOf = (slotId: string): string => `tether:${slotId}`

/**
 * A name as the bridge keeps it (its cleanClientName): control characters become spaces, the invisible format ones (bidi
 * overrides, zero-width) go, spaces collapse. Done here too, so two tabs that differ only by what the bridge strips are
 * told apart before they reach the browser.
 */
export function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim()
}

/** The text of the pane's tab, clean: the slot's name, else its session title, else its folder. */
export function clientNameOf(slot: Pick<SlotState, 'name' | 'title' | 'cwd'>): string {
  return cleanName(slotTitle(slot)) || cleanName(folderNameOf(slot.cwd)) || cleanName(slot.cwd) || 'agent'
}

/** `base` and then `suffix` (" 2"), `base` cut with "…" so the whole fits the bridge's limit, never splitting a character. */
function fitName(base: string, suffix: string): string {
  const chars = [...base]
  const room = CLIENT_NAME_MAX - suffix.length
  return (chars.length > room ? `${chars.slice(0, room - 1).join('')}…` : base) + suffix
}

/** What a launch without the slot's state (an older host) knows of the tab: the slot's name, else its folder. */
const tabOfMeta = (meta: SlotMeta): Pick<SlotState, 'name' | 'cwd'> => ({ ...(meta.name ? { name: meta.name } : {}), cwd: meta.cwd })

/**
 * Who each agent is at the bridge while it runs: its name (the tab's text, numbered when another running agent already has
 * that text; the first keeps it plain) and, for an agent served over HTTP, the env its shell reads at every request. A name
 * stays while the tab's text stays: another agent starting or ending never renumbers it.
 */
export class BridgeIdentities {
  private readonly names = new Map<string, { base: string; name: string }>()
  private readonly envs = new Map<string, Record<string, string>>()

  /** The slot's name for the tab text `base`: the one it has while the text is the same, else the first free one. */
  nameFor(slotId: string, base: string): string {
    const had = this.names.get(slotId)
    if (had?.base === base) return had.name
    const taken = new Set([...this.names].filter(([id]) => id !== slotId).map(([, n]) => n.name.toLowerCase()))
    let name = fitName(base, '')
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = fitName(base, ` ${n}`)
    this.names.set(slotId, { base, name })
    return name
  }

  /** The env object of the slot's HTTP shell (read at every request): a new name is written into it. */
  attach(slotId: string, env: Record<string, string>): void {
    this.envs.set(slotId, env)
  }

  /** The slot's tab (or binding) changed: an agent served over HTTP takes the new name at its next call. */
  follow(slot: SlotState): void {
    const env = this.envs.get(slot.slotId)
    if (!env) return
    env[ENV_CLIENT_NAME] = this.nameFor(slot.slotId, clientNameOf(slot))
  }

  /** The agent ended: its name is free again and its shell's env is let go. */
  drop(slotId: string): void {
    this.names.delete(slotId)
    this.envs.delete(slotId)
  }

  /** The name a running agent has now. */
  nameOf(slotId: string): string | undefined {
    return this.names.get(slotId)?.name
  }
}

export interface InjectDeps {
  /** The agent contribution of a launch (TetherDaemon.agents.get); undefined = unknown agent, plan untouched. */
  agent(name: string): AgentContribution | undefined
  /** `extensions.web-bridge.serveToAgents`, read at every launch (a setting changed in the app applies to the next start). */
  serve(): boolean
  /** <TETHER_HOME>/mcp/tether-bridge.json. */
  configFile: string
  /** Whether that file is there now (the setup writes it at start; a failed setup leaves none). */
  exists(path: string): boolean | Promise<boolean>
  /** The disk (`api.io`); default node's async file API (unit tests, CLI). */
  io?: DaemonIo
  log(msg: string): void
  /** The daemon's HTTP host, for agents with `mcp.http`; with it, `httpConfigFile` and `node`. */
  http?: McpSlotRoutes
  /** Resolves once the host has tried to listen (a launch may race the daemon's start). */
  ready?(): Promise<unknown>
  /** <TETHER_HOME>/mcp/tether-bridge/<slotId>.json (paths.ts httpMcpConfigPathOf). */
  httpConfigFile?(slotId: string): string
  /** The node that starts the bridge daemon (an absolute path), or undefined: then the stdio path. */
  node?(): string | undefined | Promise<string | undefined>
  /** Makes the slot's shell inside the daemon (daemon.ts: the vendored bundle, imported once). Absent: the stdio path. */
  backend?(input: BridgeBackendInput): McpBackend | Promise<McpBackend>
  /** Injected in the unit test. */
  key?(): string
  /** The names of the running agents and the env of their HTTP shells (daemon.ts shares it with the slot events). */
  identities?: BridgeIdentities
}

/** The slot's bridge over HTTP ends: the key stops working, the slot's shell is closed, the per-slot file goes. Never throws. */
export async function releaseHttp(deps: Pick<InjectDeps, 'http' | 'httpConfigFile' | 'io'>, slotId: string): Promise<void> {
  deps.http?.revoke(slotId)
  if (deps.httpConfigFile && SLOT_ID_RE.test(slotId)) await (deps.io ?? fsIo).rm(deps.httpConfigFile(slotId)).catch(() => undefined)
}

/**
 * The launch middleware (TetherDaemon.launch.use). Returns the plan given (same object) whenever nothing applies, so a
 * test and a reader can tell "untouched" from "rewritten".
 */
export function createLaunchMiddleware(deps: InjectDeps): (plan: LaunchPlan, slot: SlotMeta, state?: SlotState) => Promise<LaunchPlan> {
  let warnedMissing = false
  const identities = deps.identities ?? new BridgeIdentities()
  return async (plan, slot, state) => {
    if (slot.agent === 'shell') return plan
    if (!deps.serve()) return plan
    const agent = deps.agent(slot.agent)
    if (!agent?.mcp) return plan
    if (!await deps.exists(deps.configFile)) {
      if (!warnedMissing) { warnedMissing = true; deps.log(`${deps.configFile} ausente: agentes lançados sem o bridge até o próximo início do tetherd`) }
      return plan
    }
    warnedMissing = false
    const id = clientIdOf(slot.slotId)
    if (!CLIENT_ID_PATTERN.test(id)) { deps.log(`slot ${slot.slotId}: id de cliente inválido para o bridge; lançado sem identidade`); return await agent.mcp.inject(plan, deps.configFile, [MCP_SERVER_NAME]) }
    const identity = { [ENV_CLIENT_ID]: id, [ENV_CLIENT_NAME]: identities.nameFor(slot.slotId, clientNameOf(state ?? tabOfMeta(slot))) }
    const viaHttp = mcpHttpFor(agent.mcp, plan) ? await injectHttp(deps, agent, plan, slot, identity, identities) : undefined
    if (viaHttp) return viaHttp
    const out = await agent.mcp.inject(plan, deps.configFile, [MCP_SERVER_NAME])
    return { ...out, env: { ...out.env, ...identity } }
  }
}

/** The HTTP injection, or undefined when it does not apply (no host listening, no node, an unreadable stdio file, a failed write). */
async function injectHttp(deps: InjectDeps, agent: AgentContribution, plan: LaunchPlan, slot: SlotMeta, identity: Record<string, string>, identities: BridgeIdentities): Promise<LaunchPlan | undefined> {
  await deps.ready?.().catch(() => undefined)
  const url = deps.http?.urlOf(slot.slotId)
  const backend = deps.backend
  if (!url || !deps.http || !backend || !deps.httpConfigFile || !SLOT_ID_RE.test(slot.slotId)) return undefined
  const io = deps.io ?? fsIo
  const node = await deps.node?.()
  const entry = await readStdioEntry(deps.configFile, io)
  if (!node || !entry) return undefined
  const file = deps.httpConfigFile(slot.slotId)
  // A name collision throws here, before anything is written or granted (the launch host logs it, as for the stdio file).
  const out = await agent.mcp!.inject(plan, file, [MCP_SERVER_NAME])
  const key = (deps.key ?? (() => randomBytes(24).toString('base64url')))()
  try {
    await io.writeTextAtomic(file, JSON.stringify(httpMcpConfigOf(entry.name, url, ENV_BRIDGE_MCP_KEY), null, 2) + '\n')
  } catch (e) {
    deps.log(`slot ${slot.slotId}: não consegui gravar o MCP HTTP do bridge (${e instanceof Error ? e.message : String(e)}); vai por stdio`)
    return undefined
  }
  const { [ENV_BRIDGE_MCP_KEY]: _, ...env } = { ...out.env, ...entry.env, ...identity }
  // The one object every shell of this run gets: a renamed tab writes the new name into it (BridgeIdentities.follow).
  identities.attach(slot.slotId, env)
  // An agent launched with its own API key by value cannot be served again after a swap of tetherd: the key is not kept.
  const ownKey = !!env[ENV_BRIDGE_API_KEY]?.trim() && !env.ATRIUM_BRIDGE_KEY_FILE
  deps.http.grant(slot.slotId, key, { create: () => backend({ slotId: slot.slotId, env, node }), data: ownKey ? { ownKey } : { env: pickEnv(env, BRIDGE_ENV) } })
  return { ...out, env: { ...out.env, ...identity, [ENV_BRIDGE_MCP_KEY]: key } }
}

/** The shell of an agent adopted from the previous tetherd (McpPersist.restore); undefined when its launch env held what is not kept. */
export function restoreBridge(deps: Pick<InjectDeps, 'configFile' | 'io' | 'node'> & { backend: NonNullable<InjectDeps['backend']>; identities: BridgeIdentities }, slot: SlotState | undefined, data: Record<string, unknown>): McpBackendSpec | undefined {
  if (!slot || data.ownKey === true) return undefined
  const { slotId } = slot
  const env: Record<string, string> = { ...pickEnv(data.env, BRIDGE_ENV), [ENV_CLIENT_ID]: clientIdOf(slotId), [ENV_CLIENT_NAME]: deps.identities.nameFor(slotId, clientNameOf(slot)) }
  deps.identities.attach(slotId, env)
  return {
    create: async () => {
      const [node, entry] = await Promise.all([deps.node?.(), readStdioEntry(deps.configFile, deps.io)])
      if (!node || !entry) throw new Error(node ? `${deps.configFile} ilegível` : 'node não encontrado')
      Object.assign(env, entry.env)
      return deps.backend({ slotId, env, node })
    },
  }
}

export interface ReleaseDeps {
  port: number
  /** <TETHER_HOME>/bridge: api.key is read from here at each call (the key may have been rotated). */
  bridgeHome: string
  log(msg: string): void
  /** The disk (`api.io`); default node's async file API. */
  io?: DaemonIo
  /** Injected in the unit test. */
  fetch?: typeof fetch
  timeoutMs?: number
}

export type ReleaseOutcome = 'released' | 'rejected' | 'unreachable' | 'no-key'

/** POST /clients/<id>/release, best effort: never throws, never logs the key. */
export async function releaseClient(deps: ReleaseDeps, clientId: string): Promise<ReleaseOutcome> {
  let key: string
  try { key = (await (deps.io ?? fsIo).readText(join(deps.bridgeHome, 'api.key'))).trim() } catch { deps.log(`release de ${clientId} pulado: api.key ausente em ${deps.bridgeHome}`); return 'no-key' }
  if (!key) { deps.log(`release de ${clientId} pulado: api.key vazia`); return 'no-key' }
  const doFetch = deps.fetch ?? fetch
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), deps.timeoutMs ?? 5_000)
  try {
    const r = await doFetch(`http://127.0.0.1:${deps.port}/clients/${encodeURIComponent(clientId)}/release`, {
      method: 'POST', signal: ctl.signal, headers: { authorization: `Bearer ${key}`, connection: 'close' },
    })
    await r.arrayBuffer().catch(() => undefined)
    if (r.ok) { deps.log(`release de ${clientId}: abas soltas no bridge`); return 'released' }
    // 404: a daemon older than the release route (the vendored bundle predates bridge A6); 401: a key out of step. Both are the daemon's to fix.
    deps.log(`release de ${clientId}: o daemon do bridge respondeu ${r.status}`)
    return 'rejected'
  } catch {
    deps.log(`release de ${clientId}: daemon do bridge sem resposta na porta ${deps.port}`)
    return 'unreachable'
  } finally { clearTimeout(t) }
}
