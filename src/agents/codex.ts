// OpenAI Codex CLI adapter: how to launch `codex` in a slot so that it reports its sessions to tether, and how to read
// what Codex keeps on disk (<CODEX_HOME>/sessions rollouts, the session_index.jsonl titles).
//
// Reporting goes through Codex's `notify` program (`-c notify=[...]`, this launch only, never ~/.codex/config.toml):
// Codex runs it with one JSON argument on agent-turn-complete (and on approval/question prompts), carrying `thread-id`
// (the session id) and `cwd`. Codex hooks would also report SessionStart, but hooks given on the command line stay
// "untrusted" until the person reviews them (hook trust is only read from the user's own config) and the only way past
// that is --dangerously-bypass-hook-trust, which would also run every other unreviewed hook: so notify, which needs no
// trust. Consequence: a brand-new session binds to the slot when its first turn ends (a session with no turn has
// nothing to resume). The user's own `notify` keeps working: the reporter chains to it (TETHER_CODEX_NOTIFY).
import { open, readdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { Binding } from '../core/event.ts'
import type { Executor } from '../exec/executor.ts'
import { agentExecutor, plainEnv } from './agent-exec.ts'
import { editedCommand } from './original-edits.ts'
import { perf } from '../core/perf.ts'
import { canonicalDir } from '../core/paths.ts'
import { cleanEnv } from './claude.ts'
import { McpNameCollisionError } from './mcp.ts'
import type { AgentSkills } from './skills.ts'
import { skillsFor, skillsPromptText } from './skills.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type LookupOptions, type PlanInput } from './types.ts'

/** The user's own notify program (a JSON array of argv), for the reporter to chain to. */
export const ENV_CODEX_NOTIFY = 'TETHER_CODEX_NOTIFY'

/** The reporter script (read on use: Electron main bundles this module as CommonJS, where import.meta.url is undefined). */
function defaultReporterPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'report', 'codex-hook.mjs')
}

/** <CODEX_HOME>: the slot's profile env wins, then ours, then ~/.codex. */
export function codexHome(opts?: LookupOptions): string {
  return opts?.env?.CODEX_HOME || process.env.CODEX_HOME || join(homedir(), '.codex')
}

// ---- TOML values for `-c key=value` (the value part is parsed as TOML) ----

/** A TOML basic string: JSON's string escapes are all valid TOML, and control characters come out escaped. */
export function tomlString(s: string): string {
  return JSON.stringify(s)
}

/** A bare TOML key when it can be one, else a quoted one. */
export function tomlKey(k: string): string {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k)
}

export function tomlStringArray(items: readonly string[]): string {
  return `[${items.map(tomlString).join(',')}]`
}

function tomlInlineTable(obj: Record<string, string>): string {
  return `{${Object.entries(obj).map(([k, v]) => `${tomlKey(k)}=${tomlString(v)}`).join(',')}}`
}

/**
 * The top-level `notify = [...]` of a config.toml (before the first table header), or undefined. Handles basic and
 * literal strings and arrays over several lines; anything it cannot read counts as none.
 */
export function parseTopLevelNotify(text: string): string[] | undefined {
  const top = text.split(/^\s*\[/m)[0] ?? ''
  const m = /^\s*notify\s*=\s*\[/m.exec(top)
  if (!m) return undefined
  const out: string[] = []
  let i = m.index + m[0].length
  while (i < top.length) {
    const c = top[i]!
    if (c === ']') return out.length ? out : undefined
    if (c === '#') { while (i < top.length && top[i] !== '\n') i++; continue }
    if (c === "'") {
      const end = top.indexOf("'", i + 1)
      if (end < 0) return undefined
      out.push(top.slice(i + 1, end))
      i = end + 1
      continue
    }
    if (c === '"') {
      let j = i + 1
      while (j < top.length && top[j] !== '"') j += top[j] === '\\' ? 2 : 1
      try { out.push(JSON.parse(top.slice(i, j + 1)) as string) } catch { return undefined }
      i = j + 1
      continue
    }
    if (/[\s,]/.test(c)) { i++; continue }
    return undefined
  }
  return undefined
}

/** The user's notify program from <CODEX_HOME>/config.toml, or undefined (read by the executor, parsed again only when the file changed). */
export function userNotify(home: string, exec: Executor = agentExecutor()): Promise<string[] | undefined> {
  return exec.run('userNotify', [home])
}

// ---- finding the executable ----

/** How to run codex: `command` plus leading args (the npm shim's script, run by node, so no .cmd sits in between). */
export interface CodexCommand {
  command: string
  prefix: string[]
}

/**
 * Finds codex so it can be spawned without a shell: the command the person set for Codex in the profile manager
 * (original-edits.ts), else the lookup (the npm `codex.cmd` shim becomes `node <codex.js>`; see ops-agents.ts).
 */
export function resolveCodexCommand(env: Record<string, string | undefined> = process.env, exec: Executor = agentExecutor()): Promise<CodexCommand> {
  const edited = editedCommand('codex')
  if (edited) return Promise.resolve({ command: edited, prefix: [] })
  return exec.run('resolveCodex', [plainEnv(env)])
}

// ---- launch ----

/** The `-c notify=[...]` value: the reporter, run by the plain `node` (same reasoning as the claude hook). */
export function notifyOverride(reporterPath: string = defaultReporterPath()): string {
  return `notify=${tomlStringArray(['node', reporterPath.replace(/\\/g, '/'), 'notify'])}`
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether (or the app); Codex does not need them.
  const env = withColorSupport(cleanEnv())
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = 'codex'
  env[ENV_HOME] = home
  const ex = input.exec ?? agentExecutor()
  const [chained, { command, prefix }] = await Promise.all([userNotify(codexHome({ env }), ex), resolveCodexCommand(env, ex)])
  if (chained) env[ENV_CODEX_NOTIFY] = JSON.stringify(chained)
  else delete env[ENV_CODEX_NOTIFY]
  const own = [...(profile?.args ?? []), ...slot.args, ...extraArgs]
  const args = [...prefix, ...(resume ? ['resume', resume.sessionId] : []), '-c', notifyOverride(), ...own]
  return { command, args, cwd, env }
}

// ---- reading Codex's files ----

/** Session ids are UUIDs (v7 today); anything else is never looked up on disk. */
const ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

/** The ms timestamp a UUIDv7 carries in its first 48 bits, or undefined for any other version. */
export function uuidV7Time(id: string): number | undefined {
  if (!ID_RE.test(id) || id[14] !== '7') return undefined
  return parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
}

function dayDir(sessions: string, t: number): string {
  const d = new Date(t)
  return join(sessions, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
}

async function findIn(dir: string, suffix: string): Promise<string | undefined> {
  let names: string[]
  try { names = await readdir(dir) } catch { return undefined }
  const hit = names.find((n) => n.startsWith('rollout-') && n.endsWith(suffix))
  return hit ? join(dir, hit) : undefined
}

/**
 * The session's rollout (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<local ts>-<id>.jsonl). A UUIDv7 says the day (local
 * time, as the folder names are; ±1 day for clocks and midnight), else every day folder is searched.
 */
export async function findRollout(sessionId: string, opts?: LookupOptions): Promise<string | undefined> {
  if (!ID_RE.test(sessionId)) return undefined
  const sessions = join(codexHome(opts), 'sessions')
  const suffix = `-${sessionId}.jsonl`
  const t = uuidV7Time(sessionId)
  if (t !== undefined) {
    for (const delta of [0, -86_400_000, 86_400_000]) {
      const hit = await findIn(dayDir(sessions, t + delta), suffix)
      if (hit) return hit
    }
  }
  const sub = async (d: string): Promise<string[]> => { try { return (await readdir(d)).sort().reverse() } catch { return [] } }
  for (const y of await sub(sessions)) for (const m of await sub(join(sessions, y))) for (const d of await sub(join(sessions, y, m))) {
    const hit = await findIn(join(sessions, y, m, d), suffix)
    if (hit) return hit
  }
  return undefined
}

async function sessionExists(binding: Binding, opts?: LookupOptions): Promise<boolean | 'unknown'> {
  return (await findRollout(binding.sessionId, opts)) !== undefined
}

const CHUNK = 64 * 1024

/** The `thread_name` of the LAST line of session_index.jsonl for `sessionId` (renames append), read backwards. */
export async function indexTitle(file: string, sessionId: string): Promise<string | undefined> {
  const needle = `"id":${JSON.stringify(sessionId)}`
  const fh = await open(file, 'r')
  try {
    let end = (await fh.stat()).size
    let carry = Buffer.alloc(0)
    while (end > 0) {
      const start = Math.max(0, end - CHUNK)
      const chunk = Buffer.alloc(end - start)
      await fh.read(chunk, 0, chunk.length, start)
      let data = Buffer.concat([chunk, carry])
      if (start > 0) {
        const nl = data.indexOf(0x0a)
        if (nl === -1) { carry = data; end = start; continue }
        carry = data.subarray(0, nl)
        data = data.subarray(nl + 1)
      }
      const lines = data.toString('utf8').split('\n')
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!
        if (!line.includes(needle)) continue
        try {
          const o = JSON.parse(line) as { id?: unknown; thread_name?: unknown }
          if (o.id === sessionId && typeof o.thread_name === 'string' && o.thread_name) return o.thread_name
        } catch { /* torn line */ }
      }
      end = start
    }
    return undefined
  } finally {
    await fh.close()
  }
}

function indexFile(opts?: LookupOptions): string {
  return join(codexHome(opts), 'session_index.jsonl')
}

async function title(binding: Binding, opts?: LookupOptions): Promise<string | undefined> {
  try { return await indexTitle(indexFile(opts), binding.sessionId) } catch { return undefined }
}

export const TITLE_POLL_MS = 5_000

/** Titles land in session_index.jsonl, not in the slot's jsonl: polled, re-read only when the file's size changed. */
function watchTitle(binding: Binding, onTitle: (title: string) => void, intervalMs = TITLE_POLL_MS, opts?: LookupOptions): () => void {
  let lastSize = -1
  let lastTitle: string | undefined
  let busy = false
  let stopped = false
  const tick = async (): Promise<void> => {
    if (busy || stopped) return // a slow disk must not pile ticks up
    busy = true
    try {
      const file = indexFile(opts)
      let size: number
      try { size = (await stat(file)).size } catch { return }
      if (size === lastSize) return
      lastSize = size
      let t: string | undefined
      try { t = await indexTitle(file, binding.sessionId) } catch { return }
      if (!stopped && t !== undefined && t !== lastTitle) {
        lastTitle = t
        onTitle(t)
      }
    } finally {
      busy = false
    }
  }
  const timer = setInterval(perf.wrap('title:codex', () => { void tick() }), intervalMs)
  timer.unref()
  void tick()
  return () => { stopped = true; clearInterval(timer) }
}

async function transcript(binding: Binding, opts?: LookupOptions): Promise<{ file: string; format: string } | undefined> {
  const file = await findRollout(binding.sessionId, opts)
  return file ? { file, format: 'codex' } : undefined
}

export const codexAdapter: AgentAdapter = { name: 'codex', resumes: true, plan, sessionExists, title, watchTitle, transcript }

// ---- MCP ----

interface McpFileServer {
  type?: unknown
  url?: unknown
  headers?: unknown
  command?: unknown
  args?: unknown
  env?: unknown
  cwd?: unknown
}

const ENV_REF = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/
const BEARER_REF = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/

/**
 * One `{ mcpServers }` server as `-c mcp_servers.<name>.*` overrides. HTTP: `url`; an `Authorization: Bearer ${VAR}` header
 * becomes `bearer_token_env_var` (Codex reads the token from its env, as Claude expands `${VAR}`), a header that is exactly
 * `${VAR}` becomes `env_http_headers`, any other header `http_headers`. Stdio: `command`, `args`, `env`, `cwd`.
 */
export function mcpServerOverrides(name: string, s: McpFileServer): string[] {
  const p = `mcp_servers.${tomlKey(name)}`
  const out: string[] = []
  if (typeof s.url === 'string') {
    out.push(`${p}.url=${tomlString(s.url)}`)
    const literal: Record<string, string> = {}
    const fromEnv: Record<string, string> = {}
    if (s.headers && typeof s.headers === 'object') {
      for (const [h, v] of Object.entries(s.headers as Record<string, unknown>)) {
        if (typeof v !== 'string') continue
        const bearer = h.toLowerCase() === 'authorization' ? BEARER_REF.exec(v) : null
        const ref = ENV_REF.exec(v)
        if (bearer) out.push(`${p}.bearer_token_env_var=${tomlString(bearer[1]!)}`)
        else if (ref) fromEnv[h] = ref[1]!
        else literal[h] = v
      }
    }
    if (Object.keys(literal).length) out.push(`${p}.http_headers=${tomlInlineTable(literal)}`)
    if (Object.keys(fromEnv).length) out.push(`${p}.env_http_headers=${tomlInlineTable(fromEnv)}`)
    return out
  }
  if (typeof s.command !== 'string') throw new Error(`servidor MCP "${name}" sem url nem command`)
  out.push(`${p}.command=${tomlString(s.command)}`)
  if (Array.isArray(s.args)) out.push(`${p}.args=${tomlStringArray(s.args.filter((a): a is string => typeof a === 'string'))}`)
  if (s.env && typeof s.env === 'object') {
    const env = Object.fromEntries(Object.entries(s.env as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
    if (Object.keys(env).length) out.push(`${p}.env=${tomlInlineTable(env)}`)
  }
  if (typeof s.cwd === 'string') out.push(`${p}.cwd=${tomlString(s.cwd)}`)
  return out
}

/**
 * AgentMcp.inject for Codex, which has no `--mcp-config <file>`: the file is read now (by the executor) and each server becomes `-c`
 * overrides appended to the plan (a copy). Same collision rule as withMcpConfigFlag, and Codex itself would let the last
 * override win silently, so every name of the file is checked, declared or not.
 */
export async function withCodexMcpOverrides(plan: LaunchPlan, configFile: string, servers?: readonly string[], read: (p: string) => string | Promise<string> = (p) => agentExecutor().run('readText', [p])): Promise<LaunchPlan> {
  const parsed = JSON.parse(await read(configFile)) as { mcpServers?: Record<string, McpFileServer> }
  const entries = Object.entries(parsed.mcpServers ?? {})
  const taken = plan.mcpServers ?? {}
  const names = servers ?? entries.map(([n]) => n)
  for (const n of names) if (taken[n] !== undefined && taken[n] !== configFile) throw new McpNameCollisionError(n, taken[n], configFile)
  const args = [...plan.args]
  for (const [name, s] of entries) for (const o of mcpServerOverrides(name, s)) args.push('-c', o)
  // The person who turns a tether extension on already gave its tools to the agent; without this, Codex refuses
  // MCP tool calls under `-a never` ("requires approval") for the servers the tether injects itself.
  if (servers) for (const n of servers) args.push('-c', `mcp_servers.${tomlKey(n)}.default_tools_approval_mode=${tomlString('approve')}`)
  return { ...plan, args, mcpServers: { ...taken, ...Object.fromEntries(names.map((n) => [n, configFile])) } }
}

// ---- skills ----

/**
 * Codex reads skills only from its own folders (<CODEX_HOME>/skills, the repo's .agents/skills, installed plugins, which
 * it copies into <CODEX_HOME>/plugins/cache): `skills.config` entries only toggle skills it already found. Nothing loads a
 * folder for one launch without touching the user's home, so the skills go in as text through `developer_instructions`
 * (the systemPromptSkills fallback). This replaces a `developer_instructions` of the user's config for these sessions.
 *
 * The skills' own agents (TetherSkill.subagents) become codex roles for this launch: a TOML file per agent under
 * <home>/skills/codex/agents/ (`name`, `description`, `developer_instructions`) and `-c agents.<name>.description=…` +
 * `-c agents.<name>.config_file=<file>`; the prompt stays in the file, off the command line. A role's
 * `developer_instructions` replaces the parent session's, where codex gets the skills' text, so the prompt ends with a line
 * naming where the skill that brought the agent lives.
 */
export const codexSkills: AgentSkills = {
  async inject(plan, bundle) {
    const skills = skillsFor('codex', bundle.skills)
    if (!skills.length) return plan
    const args = [...plan.args, '-c', `developer_instructions=${tomlString(skillsPromptText(skills))}`]
    for (const s of skills) {
      for (const a of s.subagents ?? []) {
        const file = join(bundle.home, 'skills', 'codex', 'agents', `${a.name}.toml`).replace(/\\/g, '/')
        const skillFile = join(s.dir, 'SKILL.md').replace(/\\/g, '/')
        const prompt = `${a.prompt}\n\nThe \`${s.name}\` skill is the file ${skillFile}; its other files are in that folder.\n`
        const toml = `name = ${tomlString(a.name)}\ndescription = ${tomlString(a.description)}\ndeveloper_instructions = ${tomlString(prompt)}\n`
        await bundle.exec.run('writeTextAtomicDir', [file, toml])
        const p = `agents.${tomlKey(a.name)}`
        args.push('-c', `${p}.description=${tomlString(a.description)}`, '-c', `${p}.config_file=${tomlString(file)}`)
      }
    }
    return { ...plan, args }
  },
}
