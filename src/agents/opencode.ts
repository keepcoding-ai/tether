// OpenCode adapter (`opencode`, npm package `@opencode/cli`, the v2 line): an engine on the agent CLI kit (src/agents/cli-kit).
// The contribution is in extensions/opencode/daemon.ts.
//
// What the CLI offers the tether (opencode 2.5.1; source read in a clone of anomalyco/opencode at e388cf49, notes in
// .tmp/cli-rest/opencode-install.md):
//   - a background server: bare `opencode` talks to a SHARED background service (packages/cli/src/services/server-connection.ts),
//     which read its config and env when it first started, so a second pane's env would be ignored. `--standalone` starts a
//     private server child instead (services/standalone.ts: `<self> serve --stdio`, `extendEnv: true`, cwd = the launch's cwd),
//     which dies with the TUI. The tether always passes it;
//   - one config layer per launch: the server reads OPENCODE_CONFIG_CONTENT (server-process.ts config.content) and merges it on
//     top of the user's global and project configs (packages/core/src/config.ts load: `above = [content, managed]`), with
//     `{env:VAR}` substituted from the server's env. Arrays (`skills`, `plugins`) add up across layers; an `mcp.servers.<name>`
//     replaces a lower layer's server of that name. Everything of the tether goes there: its MCP servers (v2 shape
//     `mcp.servers.<name>`), its skills folder (`skills: [dir]`) and the slot's plugin folder (`plugins: [dir]`). An
//     OPENCODE_CONFIG_CONTENT the user already has is the base: the tether only adds to it and never replaces a value of theirs
//     (the doctor says what of theirs prevails). Never written: an opencode.json in the project or in ~/.config/opencode;
//     never used: OPENCODE_CONFIG_DIR (it replaces the user's global config folder);
//   - the turn: a server plugin per slot (<TETHER_HOME>/mcp/opencode/<slot>/server.js, a local plugin folder needs no npm) that
//     subscribes to `session.status` (busy/idle/retry; `session.idle`, deprecated, only as a fallback) and reports start/done
//     the way Claude's hook does (<home>/slots/<slot>.attention), only for ROOT sessions: subagents run in child sessions
//     (`parentID`), whose idle would end the person's turn early. `permission.asked` is "waiting for you";
//   - first run: the update check runs at start and every 10 minutes and may install (services/updater.ts);
//     OPENCODE_DISABLE_AUTOUPDATE=1 unless the env already has it;
//   - flags: `--auto` approves what is not denied (the opencode-dev profile); `-s <id>` continues (or creates) a session;
//     the positional argument is a DIRECTORY, so no cwd flag: the process cwd is the working folder.
//
// Finding the executable: the kit's resolver (TETHER_OPENCODE_CMD, then PATH: the npm shim becomes `node bin/opencode.cjs`).
import { join } from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { slotConfigDir, type McpServers, type McpServerSpec } from './cli-kit/mcp.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import type { TetherSkill } from './skills.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const OPENCODE = 'opencode'
export const ENV_OPENCODE_CMD = 'TETHER_OPENCODE_CMD'
/** Always first: a private server per pane, which inherits the pane's env (never the shared background service). */
export const OPENCODE_STANDALONE_ARG = '--standalone'
/** The flag of the "opencode-dev" profile: every permission not explicitly denied is approved. */
export const OPENCODE_UNSAFE_ARG = '--auto'
/** The config layer opencode merges on top of the user's configs (a JSON text). */
export const ENV_OPENCODE_CONFIG_CONTENT = 'OPENCODE_CONFIG_CONTENT'
/** Turns off the update check that may install at start; set only when the env does not have it. */
export const ENV_OPENCODE_NO_AUTOUPDATE = 'OPENCODE_DISABLE_AUTOUPDATE'
export const OPENCODE_INSTALL_HINT = 'npm i -g @opencode/cli@latest'
/** The plugin's entry file in its folder (a local plugin folder without package `exports` loads `server.js`). */
export const OPENCODE_PLUGIN_FILE = 'server.js'

export const opencodeResolveSpec: CliResolveSpec = { name: OPENCODE, overrideVar: ENV_OPENCODE_CMD }

/** The slot's plugin folder, <TETHER_HOME>/mcp/opencode/<slot> (the kit's slot folder). */
export const opencodePluginDir = (plan: LaunchPlan): string => slotConfigDir(plan, OPENCODE)

/**
 * The server plugin (server.js) the tether writes into the slot's folder. Plain ESM with node built-ins only (opencode's bun
 * runs it; node runs it in the tests). It reads TETHER_HOME and TETHER_SLOT_ID from the env the standalone server inherited,
 * writes each report whole (temp + rename) and swallows every error: a report never breaks the session. No secret is in it.
 */
export function opencodePluginSource(): string {
  return `// The tether's plugin for this OpenCode pane. Written by the tether at every launch: changes here are lost.
// Reports the turn as Claude's hook does: <TETHER_HOME>/slots/<slot>.attention ({ ts, kind: start|done|waiting }), only for
// the person's root sessions: a subagent runs in a child session (parentID), whose idle must not end the person's turn.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.TETHER_HOME
const slot = process.env.TETHER_SLOT_ID

function put(name, value) {
  if (!home || !slot) return
  try {
    const dir = join(home, 'slots')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, slot + '.' + name)
    const tmp = path + '.' + process.pid + '.tmp'
    writeFileSync(tmp, JSON.stringify(value))
    renameSync(tmp, path)
  } catch {
    // a report never breaks the session
  }
}

function report(kind, sessionId, reason) {
  put('attention', { ts: new Date().toISOString(), kind, ...(sessionId ? { sessionId } : {}), ...(reason ? { reason } : {}) })
}

export default {
  id: 'tether.turn',
  setup(ctx) {
    // sessionID -> true (root) | false (child), learnt from session.created or asked once from the server.
    const roots = new Map()
    // sessionID -> 'busy' | 'idle': a start on the way to busy, a done on the way back to idle.
    const states = new Map()

    async function isRoot(sessionID) {
      if (roots.has(sessionID)) return roots.get(sessionID)
      let root = true
      try {
        const info = await ctx.session.get({ sessionID })
        root = !(info && info.parentID)
      } catch {
        // unknown: counted as the person's, so a turn is never left open
      }
      roots.set(sessionID, root)
      return root
    }

    async function settle(sessionID, next) {
      if (!sessionID || !(await isRoot(sessionID))) return
      const prev = states.get(sessionID)
      states.set(sessionID, next)
      if (next === 'busy' && prev !== 'busy') report('start', sessionID)
      else if (next === 'idle' && prev === 'busy') report('done', sessionID)
    }

    async function handle(event) {
      const data = (event && event.data) || {}
      switch (event && event.type) {
        case 'session.created':
          if (data.sessionID) roots.set(data.sessionID, !data.parentID)
          return
        case 'session.status': {
          const type = data.status && data.status.type
          // 'retry' waits to try the same turn again: still busy.
          return settle(data.sessionID, type === 'idle' ? 'idle' : 'busy')
        }
        case 'session.idle':
          // Deprecated, still emitted: closes a turn whose idle status was missed.
          return settle(data.sessionID, 'idle')
        case 'permission.asked':
          // Any session's request waits for the person, a subagent's too.
          return report('waiting', data.sessionID, 'permission_prompt')
      }
    }

    const controller = new AbortController()
    void (async () => {
      try {
        const types = ['session.created', 'session.status', 'session.idle', 'permission.asked']
        for await (const event of ctx.event.subscribe({ types, signal: controller.signal })) {
          try { await handle(event) } catch { /* a report never breaks the session */ }
        }
      } catch {
        // the stream ends with the server
      }
    })()
    return () => controller.abort()
  },
}
`
}

/** The package.json beside server.js: ESM, and no `name`/`exports` (opencode then loads the root `server.js`). */
export const OPENCODE_PACKAGE_JSON = JSON.stringify({ private: true, type: 'module' }, null, 2) + '\n'

/**
 * One server of the tether's `{ mcpServers }` files in opencode's v2 shape: stdio as `local` (`command` is the whole argv,
 * `environment` its env), HTTP as `remote` with the header's `${VAR}` written `{env:VAR}` (opencode substitutes it from the
 * server's env, so the key stays out of the text) and its own OAuth off (the tether's bearer is the auth).
 */
export function opencodeMcpServer(s: McpServerSpec): Record<string, unknown> {
  if (s.url) {
    const headers = s.headers ? Object.fromEntries(Object.entries(s.headers).map(([k, v]) => [k, v.replace(/\$\{(\w+)\}/g, '{env:$1}')])) : undefined
    return { type: 'remote', url: s.url, ...(headers ? { headers } : {}), oauth: false }
  }
  return {
    type: 'local',
    command: [s.command ?? '', ...(s.args ?? [])],
    ...(s.env ? { environment: s.env } : {}),
    ...(s.cwd ? { cwd: s.cwd } : {}),
  }
}

/** What the tether adds to OPENCODE_CONFIG_CONTENT. */
export interface OpencodeContentAdd {
  /** `agents.<name>`: an agent of the tether's skills (v2 shape: `description`, `mode`, `system`). */
  agents?: Record<string, { description: string; mode: 'all'; system: string }>
  servers?: McpServers
  skills?: string[]
  plugins?: string[]
}

export interface OpencodeContentMerge {
  /** The variable's new value (the current one, untouched, when it cannot be merged). */
  text: string
  /** What of the current value prevailed over the tether's (`mcp.servers.<name>`, `skills`, the whole variable). */
  kept: string[]
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * `current` (the variable's value: the user's, plus what earlier injections added) with `add` merged in, never replacing a
 * value already there: a server name already in `mcp.servers` keeps its object, a `skills`/`plugins` entry is appended once,
 * and a key holding something else than the expected shape (or a value that is not a JSON object) is left as it is. Each
 * thing of the tether left out is named in `kept`.
 */
export function mergeOpencodeContent(current: string | undefined, add: OpencodeContentAdd): OpencodeContentMerge {
  const kept: string[] = []
  let base: Json = {}
  if (current !== undefined && current.trim() !== '') {
    let parsed: unknown
    try { parsed = JSON.parse(current) } catch { parsed = undefined }
    if (!isObject(parsed)) return { text: current, kept: [ENV_OPENCODE_CONFIG_CONTENT] }
    base = parsed
  }
  const out: Json = { ...base }
  if (add.servers && Object.keys(add.servers).length) {
    const mcp = out.mcp === undefined ? {} : out.mcp
    if (!isObject(mcp)) kept.push('mcp')
    else {
      const servers = mcp.servers === undefined ? {} : mcp.servers
      if (!isObject(servers)) kept.push('mcp.servers')
      else {
        const next: Json = { ...servers }
        for (const [name, s] of Object.entries(add.servers)) {
          if (name in next) kept.push(`mcp.servers.${name}`)
          else next[name] = opencodeMcpServer(s)
        }
        out.mcp = { ...mcp, servers: next }
      }
    }
  }
  if (add.agents && Object.keys(add.agents).length) {
    const agents = out.agents === undefined ? {} : out.agents
    if (!isObject(agents)) kept.push('agents')
    else {
      const next: Json = { ...agents }
      for (const [name, a] of Object.entries(add.agents)) {
        if (name in next) kept.push(`agents.${name}`)
        else next[name] = a
      }
      out.agents = next
    }
  }
  for (const key of ['skills', 'plugins'] as const) {
    const items = add[key]
    if (!items?.length) continue
    const list = out[key] === undefined ? [] : out[key]
    if (!Array.isArray(list)) { kept.push(key); continue }
    out[key] = [...list, ...items.filter((i) => !list.includes(i))]
  }
  return { text: JSON.stringify(out), kept }
}

/** The agents the skills for opencode bring, as `agents.<name>` entries (usable by the main agent and as subagents). */
export function opencodeSkillAgents(skills: readonly TetherSkill[]): NonNullable<OpencodeContentAdd['agents']> {
  const out: NonNullable<OpencodeContentAdd['agents']> = {}
  for (const s of skills) for (const a of s.subagents ?? []) out[a.name] = { description: a.description, mode: 'all', system: a.prompt }
  return out
}

/** `plan` with `add` merged into its OPENCODE_CONFIG_CONTENT (a copy). */
export function withOpencodeContent(plan: LaunchPlan, add: OpencodeContentAdd): LaunchPlan {
  const { text } = mergeOpencodeContent(plan.env[ENV_OPENCODE_CONFIG_CONTENT], add)
  return { ...plan, env: { ...plan.env, [ENV_OPENCODE_CONFIG_CONTENT]: text } }
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const exec = input.exec ?? agentExecutor()
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; opencode does not need them.
  const env = withColorSupport(cleanEnv())
  if (env[ENV_OPENCODE_NO_AUTOUPDATE] === undefined) env[ENV_OPENCODE_NO_AUTOUPDATE] = '1'
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = OPENCODE
  env[ENV_HOME] = home
  const { command, prefix } = await resolveCliCommand(opencodeResolveSpec, env, {}, exec)
  const draft: LaunchPlan = { command, args: [], cwd, env }
  const dir = opencodePluginDir(draft)
  await Promise.all([
    exec.run('writeTextAtomicDir', [join(dir, OPENCODE_PLUGIN_FILE), opencodePluginSource()]),
    exec.run('writeTextAtomicDir', [join(dir, 'package.json'), OPENCODE_PACKAGE_JSON]),
  ])
  const args = [...prefix, OPENCODE_STANDALONE_ARG, ...(profile?.args ?? []), ...(resume ? ['--session', resume.sessionId] : []), ...slot.args, ...extraArgs]
  return withOpencodeContent({ ...draft, args }, { plugins: [dir] })
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const opencodeAdapter: AgentAdapter = { name: OPENCODE, resumes: false, plan, sessionExists, title }
