// The computer use handed to the agents of the panes, as rules the daemon entry wires and the unit test drives. At every
// launch of an AI agent (never a plain shell) whose profile has `extensions.computer.serve === true`:
//   - a NEW key of 192 bits (base64url) is granted to the daemon's HTTP host for the slot (src/daemon/mcp-http.ts): the
//     route `/mcp/<slotId>` runs the slot's `tether-computer` server INSIDE the daemon (server.ts); revoked when the agent exits;
//   - `<home>/computer/mcp/<slotId>.json` declares the server, and the agent's own `mcp.inject` adds it (a repeated server
//     name is refused, never overwritten):
//       HTTP (the agent's `mcp.http` takes this plan): `{ type: "http", url, headers: { Authorization: "Bearer
//       ${TETHER_COMPUTER_MCP_KEY}" } }`, the key in the plan's env under that name (the CLI expands it): no file holds it;
//       stdio (the reserve, e.g. a remote soul): `node mcp-stdio.mjs <url> <key file>`, a relay of the stdio to the same
//       route; the key lives only in `<home>/computer/keys/<slotId>.key`, in a folder that is the owner's alone.
// Not served, an agent without MCP support, the host not listening, no node or relay for the stdio path, a name collision or
// a failed write: the plan is returned untouched (the same object) and nothing is left on disk or granted.
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { httpMcpConfigOf, McpNameCollisionError, mcpHttpFor } from '../../src/agents/mcp.ts'
import type { AgentContribution } from '../../src/agents/registry.ts'
import type { LaunchPlan } from '../../src/agents/types.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { slotMetaPath } from '../../src/core/paths.ts'
import { SLOT_ID_RE } from '../../src/core/store-model.ts'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { McpBackend, McpSlotRoutes } from '../../src/daemon/mcp-http.ts'
import { ensurePrivateDirAsync } from '../../src/core/private-dir-core.ts'
import { MCP_SERVER_NAME } from './server.ts'

/** The env var of the agent's CLI that carries the slot's key to the HTTP server's bearer. */
export const ENV_COMPUTER_MCP_KEY = 'TETHER_COMPUTER_MCP_KEY'

export const computerDirOf = (home: string): string => join(home, 'computer')
export const keysDirOf = (home: string): string => join(computerDirOf(home), 'keys')
export const mcpDirOf = (home: string): string => join(computerDirOf(home), 'mcp')
export const keyFileOf = (home: string, slotId: string): string => join(keysDirOf(home), `${slotId}.key`)
export const mcpFileOf = (home: string, slotId: string): string => join(mcpDirOf(home), `${slotId}.json`)

/** 192 bits of the system's random source, base64url (32 characters). */
export const newKey = (): string => randomBytes(24).toString('base64url')

/** The stdio MCP file of the reserve path: paths only, never the key's text. */
export function stdioMcpConfigOf(o: { node: string; relay: string; url: string; keyFile: string }): { mcpServers: Record<string, { command: string; args: string[] }> } {
  return { mcpServers: { [MCP_SERVER_NAME]: { command: o.node, args: [o.relay, o.url, o.keyFile] } } }
}

/** Removes the key and the MCP file of a slot. Never throws. */
export async function releaseSlot(home: string, slotId: string, io: DaemonIo = fsIo): Promise<void> {
  if (!SLOT_ID_RE.test(slotId)) return
  await Promise.all([keyFileOf(home, slotId), mcpFileOf(home, slotId)].map(f => io.rm(f).catch(() => undefined)))
}

/**
 * At the start of the tetherd that owns the pipe the only agents alive are the ones it adopted (`adopted`): the key and MCP
 * files of any other slot of this home are left over from a daemon that was killed (their keys died with it). A file written since the sweep began is a live agent's.
 */
export async function sweepStale(home: string, io: DaemonIo = fsIo, adopted: readonly string[] = []): Promise<number> {
  const spared = new Set(adopted)
  const since = Date.now()
  let n = 0
  for (const [dir, ext] of [[keysDirOf(home), '.key'], [mcpDirOf(home), '.json']] as const) {
    let names: string[] = []
    try { names = (await io.readdir(dir)).map(d => d.name) } catch { /* no folder */ }
    for (const f of names) {
      const slotId = f.endsWith(ext) ? f.slice(0, -ext.length) : undefined
      if (slotId !== undefined && spared.has(slotId)) continue
      const ours = f.endsWith('.tmp') || (slotId !== undefined && SLOT_ID_RE.test(slotId) && await io.exists(slotMetaPath(home, slotId)).catch(() => false))
      if (!ours) continue
      if (await io.stat(join(dir, f)).then(st => st.mtimeMs >= since, () => false)) continue
      await io.rm(join(dir, f)); n++
    }
  }
  return n
}

export interface ComputerInjectDeps {
  home: string
  /** The agent contribution of a launch (TetherDaemon.agents.get); undefined = unknown agent, plan untouched. */
  agent(name: string): AgentContribution | undefined
  /** Whether this launch gets computer use (the slot's profile has the option), read at every launch. */
  serve(slot: SlotMeta): boolean
  /** The daemon's HTTP host of `tether-computer`; `urlOf` is undefined while it does not listen. */
  http: McpSlotRoutes
  /** Resolves once the host has tried to listen (the first launches may race the daemon's start). */
  ready?(): Promise<unknown>
  /** Makes the slot's server (ComputerMcp.backendFor). */
  backend(slotId: string): McpBackend
  /** The stdio relay (mcp-stdio.mjs), for agents whose CLI takes no HTTP server for this plan. */
  relay: string
  /** The node that runs the relay (an absolute path), or undefined when there is none. */
  node(): string | undefined | Promise<string | undefined>
  log(msg: string): void
  /** The disk (`api.io`). Default: node's async file API. */
  io?: DaemonIo
  /** Injected in the unit test. */
  exists?(path: string): boolean | Promise<boolean>
  key?(): string
  /** Makes a folder the owner's alone before a key lands in it. Default: ensurePrivateDirAsync. */
  privateDir?(dir: string): Promise<unknown>
}

/** The launch middleware (TetherDaemon.launch.use). Returns the plan given (same object) whenever nothing applies. */
export function createComputerLaunchMiddleware(deps: ComputerInjectDeps): (plan: LaunchPlan, slot: SlotMeta) => Promise<LaunchPlan> {
  const io = deps.io ?? fsIo
  const exists = deps.exists ?? ((p: string) => io.exists(p))
  const privateDir = deps.privateDir ?? ensurePrivateDirAsync
  const warned = new Set<string>()
  const warnOnce = (id: string, msg: string): void => { if (!warned.has(id)) { warned.add(id); deps.log(msg) } }
  return async (plan, slot) => {
    if (slot.agent === 'shell' || !deps.serve(slot)) return plan
    const agent = deps.agent(slot.agent)
    if (!agent?.mcp) return plan
    if (!SLOT_ID_RE.test(slot.slotId)) return plan
    await deps.ready?.().catch(() => undefined)
    const url = deps.http.urlOf(slot.slotId)
    if (!url) { warnOnce('http', 'servidor do computer use não está ouvindo: agentes lançados sem o computer use'); return plan }
    const http = mcpHttpFor(agent.mcp, plan)
    let node: string | undefined
    if (!http) {
      if (!await exists(deps.relay)) { warnOnce('relay', `${deps.relay} ausente: agentes sem MCP por HTTP lançados sem o computer use`); return plan }
      node = await deps.node()
      if (!node) { warnOnce('node', 'node não encontrado: agentes sem MCP por HTTP lançados sem o computer use'); return plan }
    }
    const keyFile = keyFileOf(deps.home, slot.slotId)
    const mcpFile = mcpFileOf(deps.home, slot.slotId)
    try {
      const key = (deps.key ?? newKey)()
      if (!/^[A-Za-z0-9_-]{32,}$/.test(key)) throw new Error('chave gerada com formato inválido')
      // The config file must exist before inject: some agents (Codex) read it at once to build their launch flags.
      if (http) {
        await io.writeTextAtomic(mcpFile, JSON.stringify(httpMcpConfigOf(MCP_SERVER_NAME, url, ENV_COMPUTER_MCP_KEY), null, 2) + '\n')
      } else {
        // The key file's folders are the owner's alone before the key lands (a home outside the profile inherits an open ACL).
        await privateDir(computerDirOf(deps.home))
        await privateDir(keysDirOf(deps.home))
        await io.writeTextAtomic(keyFile, `${key}\n`)
        await io.writeTextAtomic(mcpFile, JSON.stringify(stdioMcpConfigOf({ node: node!, relay: deps.relay, url, keyFile }), null, 2) + '\n')
      }
      let out: LaunchPlan
      try { out = await agent.mcp.inject(plan, mcpFile, [MCP_SERVER_NAME]) } catch (e) {
        await releaseSlot(deps.home, slot.slotId, io)
        if (e instanceof McpNameCollisionError) { deps.log(`slot ${slot.slotId}: ${e.message}; lançado sem o computer use`); return plan }
        throw e
      }
      deps.http.grant(slot.slotId, key, { create: () => deps.backend(slot.slotId) })
      return http ? { ...out, env: { ...out.env, [ENV_COMPUTER_MCP_KEY]: key } } : out
    } catch (e) {
      deps.http.revoke(slot.slotId)
      await releaseSlot(deps.home, slot.slotId, io)
      deps.log(`slot ${slot.slotId}: não consegui preparar o computer use (${e instanceof Error ? e.message : String(e)}); lançado sem ele`)
      return plan
    }
  }
}
