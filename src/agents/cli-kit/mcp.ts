// Agent CLI kit, piece 2: the ways a CLI takes the `{ "mcpServers": {...} }` files the daemon extensions hand out, as
// AgentMcp values (AgentContribution.mcp). Each extension injects one file into the plan; every strategy keeps the plan's
// `mcpServers` bookkeeping and refuses a server name another file already took (McpNameCollisionError), like
// withMcpConfigFlag (src/agents/mcp.ts) and withCodexMcpOverrides (src/agents/codex.ts), which stay as they are.
//   - mcpConfigFlag(flag):   one `<flag> <file>` per file at the end of the command line (Claude, soul, openclaude);
//   - mcpOverrides(render):  the file read now and each server turned into override args (Codex's `-c mcp_servers.*`);
//   - mcpSlotConfig(...):    ONE config file of the slot's own, rewritten with every server injected so far and handed to the
//                            CLI by a flag (`--config <file>`) or an env var: for CLIs that read a single config (code-whale,
//                            opencode). It lives under <TETHER_HOME>/mcp/<agent>/<slot>.<ext>, never in the user's config.
//                            A CLI that takes a config FOLDER (hermes' HERMES_MANAGED_DIR) gets `deliver: { envDir, file }`:
//                            the file is <TETHER_HOME>/mcp/<agent>/<slot>/<file> and the env var names that folder.
import { dirname, join } from 'node:path'
import type { Executor } from '../../exec/executor.ts'
import { agentExecutor } from '../agent-exec.ts'
import { mcpServerOverrides, tomlKey, tomlString } from '../codex.ts'
import { MCP_CONFIG_FLAG, McpNameCollisionError, withMcpConfigFlag } from '../mcp.ts'
import type { AgentMcp } from '../registry.ts'
import { ENV_HOME, ENV_SLOT, type LaunchPlan } from '../types.ts'

/** One server of a `{ mcpServers }` file, as the extensions write it (stdio or HTTP). */
export interface McpServerSpec {
  type?: string
  url?: string
  headers?: Record<string, string>
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
}

export type McpServers = Record<string, McpServerSpec>

/** Options every strategy shares. */
export interface McpStrategyOptions {
  /** The CLI loads `{ type: 'http' }` servers and expands `${VAR}` in their headers (AgentMcp.http). */
  http?: boolean
  /** Reads a config file (default: the executor's `readText`). */
  read?: (file: string) => Promise<string>
}

const readWith = (opts: McpStrategyOptions | undefined): ((file: string) => Promise<string>) =>
  opts?.read ?? ((file) => agentExecutor().run('readText', [file]))

/** The servers of a `{ mcpServers }` file's text (an empty object when it has none). */
export function parseMcpServers(text: string): McpServers {
  const parsed = JSON.parse(text) as { mcpServers?: McpServers }
  return parsed.mcpServers ?? {}
}

/**
 * `taken` with `names` claimed for `configFile` (a copy), or McpNameCollisionError when another file holds one of them.
 * The same rule as withMcpConfigFlag, for strategies that do not go through it.
 */
export function claimServers(taken: Record<string, string> | undefined, configFile: string, names: readonly string[]): Record<string, string> {
  const now = taken ?? {}
  for (const n of names) if (now[n] !== undefined && now[n] !== configFile) throw new McpNameCollisionError(n, now[n], configFile)
  return { ...now, ...Object.fromEntries(names.map((n) => [n, configFile])) }
}

const withHttp = (mcp: AgentMcp, opts: McpStrategyOptions | undefined): AgentMcp => (opts?.http ? { ...mcp, http: true } : mcp)

/** `<flag> <file>` appended per file (the flag repeated), as withMcpConfigFlag does for `--mcp-config`. */
export function mcpConfigFlag(flag: string = MCP_CONFIG_FLAG, opts?: McpStrategyOptions): AgentMcp {
  return withHttp({
    inject(plan, configFile, servers) {
      const next = withMcpConfigFlag(plan, configFile, servers)
      if (flag !== MCP_CONFIG_FLAG) next.args[next.args.length - 2] = flag
      return next
    },
  }, opts)
}

/** Codex's rendering of one server: `-c mcp_servers.<name>.*` pairs (src/agents/codex.ts mcpServerOverrides). */
export function codexStyleOverrides(name: string, server: McpServerSpec): string[] {
  return mcpServerOverrides(name, server).flatMap((o) => ['-c', o])
}

/** Codex's auto-approval of the tools of a server the tether injects (`-a never` refuses them otherwise). */
export function codexStyleApproval(name: string): string[] {
  return ['-c', `mcp_servers.${tomlKey(name)}.default_tools_approval_mode=${tomlString('approve')}`]
}

export interface McpOverridesOptions extends McpStrategyOptions {
  /** The args one server becomes (default: Codex's `-c mcp_servers.<name>.*`). */
  render?: (name: string, server: McpServerSpec) => string[]
  /** Args added for each DECLARED server (Codex: auto-approval of its tools); absent = none. */
  declared?: (name: string) => string[]
}

/**
 * The file read at injection and each server turned into override args appended to the plan. Every name of the file is
 * checked, declared or not: an override CLI lets the last value win silently.
 */
export function mcpOverrides(opts: McpOverridesOptions = {}): AgentMcp {
  const render = opts.render ?? codexStyleOverrides
  const read = readWith(opts)
  return withHttp({
    async inject(plan, configFile, servers) {
      const entries = Object.entries(parseMcpServers(await read(configFile)))
      const mcpServers = claimServers(plan.mcpServers, configFile, servers ?? entries.map(([n]) => n))
      const args = [...plan.args]
      for (const [name, s] of entries) args.push(...render(name, s))
      if (servers && opts.declared) for (const n of servers) args.push(...opts.declared(n))
      return { ...plan, args, mcpServers }
    },
  }, opts)
}

export interface McpSlotConfigOptions extends McpStrategyOptions {
  /** The agent's name: the file goes to <TETHER_HOME>/mcp/<agent>/<slot>.<ext>. */
  agent: string
  /**
   * How the CLI is told the file: a flag before it (`--config`), an env var holding its path, or an env var holding the slot's
   * own folder with the file named `file` inside it (`ext` is then ignored).
   */
  deliver: { flag: string } | { env: string } | { envDir: string; file: string }
  /** The file's text from every server injected so far (default: `{ "mcpServers": ... }` as JSON). */
  render?: (servers: McpServers) => string
  /** The file's extension (default `json`). */
  ext?: string
  /** Writes the file (default: the executor's `writeTextAtomicDir`, which makes the folder). */
  write?: (file: string, text: string) => Promise<void>
  /** Executor for the defaults. */
  exec?: Executor
}

function slotParts(plan: LaunchPlan, agent: string): { home: string; slot: string } {
  const home = plan.env[ENV_HOME]
  const slot = plan.env[ENV_SLOT]
  if (!home || !slot) throw new Error(`plano do ${agent} sem ${ENV_HOME}/${ENV_SLOT}: não há onde gravar a configuração MCP do slot`)
  return { home, slot }
}

/** The slot's config file for `agent`: needs TETHER_HOME and TETHER_SLOT_ID in the plan's env (every adapter sets them). */
export function slotConfigPath(plan: LaunchPlan, agent: string, ext = 'json'): string {
  const { home, slot } = slotParts(plan, agent)
  return join(home, 'mcp', agent, `${slot}.${ext}`)
}

/** The slot's own config folder for `agent`, <TETHER_HOME>/mcp/<agent>/<slot> (same needs as slotConfigPath). */
export function slotConfigDir(plan: LaunchPlan, agent: string): string {
  const { home, slot } = slotParts(plan, agent)
  return join(home, 'mcp', agent, slot)
}

export const jsonMcpConfig = (servers: McpServers): string => JSON.stringify({ mcpServers: servers }, null, 2) + '\n'

/**
 * One config file per slot, holding every server injected into this plan: each injection reads its file, merges it with the
 * files already claimed (plan.mcpServers says which), rewrites the slot's file and makes sure the plan names it once.
 */
export function mcpSlotConfig(opts: McpSlotConfigOptions): AgentMcp {
  const render = opts.render ?? jsonMcpConfig
  const ext = opts.ext ?? 'json'
  const read = opts.read ?? ((file: string) => (opts.exec ?? agentExecutor()).run('readText', [file]))
  const write = opts.write ?? (async (file: string, text: string) => { await (opts.exec ?? agentExecutor()).run('writeTextAtomicDir', [file, text]) })
  return withHttp({
    async inject(plan, configFile, servers) {
      if (servers) claimServers(plan.mcpServers, configFile, servers) // a declared collision is refused before any read or write
      const own = parseMcpServers(await read(configFile))
      const mcpServers = claimServers(plan.mcpServers, configFile, servers ?? Object.keys(own))
      const earlier = [...new Set(Object.values(plan.mcpServers ?? {}))].filter((f) => f !== configFile)
      const merged: McpServers = {}
      for (const f of earlier) Object.assign(merged, parseMcpServers(await read(f)))
      Object.assign(merged, own)
      const deliver = opts.deliver
      const file = 'envDir' in deliver ? join(slotConfigDir(plan, opts.agent), deliver.file) : slotConfigPath(plan, opts.agent, ext)
      await write(file, render(merged))
      const next: LaunchPlan = { ...plan, mcpServers }
      if ('flag' in deliver) {
        const { flag } = deliver
        const named = plan.args.some((a, i) => a === flag && plan.args[i + 1] === file)
        if (!named) next.args = [...plan.args, flag, file]
      } else if ('envDir' in deliver) next.env = { ...plan.env, [deliver.envDir]: dirname(file) }
      else next.env = { ...plan.env, [deliver.env]: file }
      return next
    },
  }, opts)
}
