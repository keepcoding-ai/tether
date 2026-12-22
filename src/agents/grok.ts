// Grok Build adapter (`grok`, xAI): an engine on the agent CLI kit (src/agents/cli-kit). The contribution is in
// extensions/grok/daemon.ts.
//
// What the CLI offers the tether (grok 1.0.112; READ in its shipped user guide, docs 05/07/09/10/26, and in the binary's strings;
// the launch plumbing was seen without a login, a hook was never seen firing: that needs a model call, which was not made):
//   - one plugin folder per slot, <TETHER_HOME>/mcp/grok/<slot>/, rewritten at every launch and handed over with
//     `--plugin-dir <dir>` plus `--no-leader` (the flag is ignored when sessions run through Grok's background service). A plugin
//     dir ADDS a discovery source (scope=cli, trusted and enabled by the flag itself): the person's own hooks, MCP servers and
//     skills stay. So there is no layer of the person to respect and nothing to keep. A `--plugin-dir` of the person's own in the
//     slot args is a second plugin (the flag repeats): both load. GROK_HOME, GROK_CONFIG*, XAI_API_KEY and HOME are never set
//     (GROK_HOME would replace the whole home, login included). The docs name the flag for `grok agent ... stdio`; that the TUI path
//     of the top-level flag loads it the same is PROVEN only as far as the parser accepts it, not by a TUI run;
//   - the folder: plugin.json, hooks/hooks.json, hooks/report.mjs, .mcp.json; the tether's skills are a second plugin of the kit
//     (pluginDirSkills, <TETHER_HOME>/skills/grok/tether, `.claude-plugin/plugin.json` + skills/);
//   - the turn: command hooks run `node report.mjs <start|waiting|done>`, which writes the files Claude's hook writes
//     (<home>/slots/<slot>.attention, the last answer in <slot>.answer.json). A hook with `args` runs as a program, no shell, so
//     no quoting. Events: UserPromptSubmit = start; Notification (matcher `permission_prompt`, "fires only when a permission UI is
//     actually waiting") = waiting; Stop, StopFailure and StopCancelled = done, so an interrupted turn IS reported. A subagent has
//     its own events (SubagentStop) and a payload with `subagentType`, ignored for start/done;
//   - StopCancelled can arrive AFTER the next UserPromptSubmit (doc 10, "Track the newest promptId"). The script keeps the
//     promptId of the last start in hooks/last-prompt.txt (reset at every launch) and ignores a done whose promptId differs from it:
//     that is an older turn's report. A done without promptId (the session's own, as at session end) settles unconditionally;
//   - the hook's env: Grok gives a hook everything but its own credentials (doc 10, "Environment Variables"); the inheritance of
//     TETHER_* is not stated, so the hooks' `env` field carries TETHER_HOME and TETHER_SLOT_ID too (the folder is the slot's own;
//     neither is a secret). The script also reads them from the process env;
//   - events of a prompt typed by the person only: a bash-mode `!` command and the built-in slash commands fire no start/stop;
//   - folder trust: Grok asks the person about an untrusted folder, and the plugins' own hooks wait for that answer (doc 10, "Trusting a
//     project"; not for `--trust`, which the tether never passes). Until the person answers, no turn report arrives;
//   - MCP: the plugin's .mcp.json, `{ mcpServers: { <name>: { type: 'http', url, headers } } }`, the Bearer written
//     `${TETHER_MCP_KEY}`. UNKNOWN: whether Grok expands `${VAR}` in a PLUGIN's .mcp.json; the docs promise it for `[mcp_servers.*]`
//     of config.toml only, and a connection needs a login, so it was not settled. The documented form is shipped: if Grok does not
//     expand, the tether's server answers 401 and its tools are missing in that pane. The key itself is never in a file or argument;
//   - session: `--resume <id>` resumes, `-s/--session-id <uuid>` picks the id; both are reserved (the tether chooses the slot's
//     session; the kit passes no session id today, as for the other CLIs), with `-c` and `--fork-session`;
//   - skip approvals: `--always-approve` (the grok-dev profile; hooks and deny rules still apply);
//   - updates: left as the person has them (GROK_DISABLE_AUTOUPDATER is theirs; nothing shows that an update blocks the pane);
//   - Grok also reads the person's ~/.claude (hooks in settings.json, skills, MCP) by default. The tether's own Claude hook lives in a
//     file passed with `--settings` per launch, never in ~/.claude, so it does not reach Grok: no double report from it;
//   - .env: it was not confirmed that Grok loads one.
//
// Finding the executable: the kit's resolver (TETHER_GROK_CMD, then the native `grok` on PATH, then ~/.local/bin).
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { slotConfigDir, type McpServers, type McpServerSpec } from './cli-kit/mcp.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const GROK = 'grok'
export const ENV_GROK_CMD = 'TETHER_GROK_CMD'
/** The flag of the "grok-dev" profile: every tool call approved (hooks and deny rules still apply). */
export const GROK_UNSAFE_ARG = '--always-approve'
export const GROK_INSTALL_HINT = 'curl -fsSL https://x.ai/cli/install.sh | bash'
export const GROK_HOOK_FILE = join('hooks', 'report.mjs')
export const GROK_PROMPT_FILE = join('hooks', 'last-prompt.txt')

export const grokResolveSpec: CliResolveSpec = { name: GROK, overrideVar: ENV_GROK_CMD, extraDirs: [join(homedir(), '.local', 'bin')] }

/** The slot's plugin folder, <TETHER_HOME>/mcp/grok/<slot> (the kit's slot folder). */
export const grokSlotDir = (plan: LaunchPlan): string => slotConfigDir(plan, GROK)
export const grokMcpPath = (plan: LaunchPlan): string => join(grokSlotDir(plan), '.mcp.json')

/**
 * The hook program the tether writes into the slot's plugin. Plain ESM with node built-ins only. It reads TETHER_HOME and
 * TETHER_SLOT_ID from the env, the event's JSON from stdin, writes each report whole (temp + rename), prints nothing (a stdout
 * would be read as the hook's decision) and always exits 0: a report never breaks the session. No secret is in it.
 */
export function grokHookSource(): string {
  return `// The tether's turn hook for this Grok Build pane. Written by the tether at every launch: changes here are lost.
// Usage: node report.mjs <start|waiting|done>, the event's JSON on stdin. Reports the turn as Claude's hook does:
// <TETHER_HOME>/slots/<slot>.attention ({ ts, kind: start|done|waiting }) and the last answer in <slot>.answer.json.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const kind = process.argv[2]
const home = process.env.TETHER_HOME
const slot = process.env.TETHER_SLOT_ID
const promptFile = join(dirname(fileURLToPath(import.meta.url)), 'last-prompt.txt')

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

function str(v) {
  return typeof v === 'string' && v !== '' ? v : undefined
}

function lastPrompt() {
  try { return readFileSync(promptFile, 'utf8').trim() } catch { return '' }
}

function run(payload) {
  const sessionId = str(payload.sessionId) ?? str(payload.session_id)
  const promptId = str(payload.promptId)
  // A subagent's start and stop are not the person's turn (its permission prompt still waits for the person).
  if (payload.subagentType && kind !== 'waiting') return
  const at = { ts: new Date().toISOString(), ...(sessionId ? { sessionId } : {}) }
  if (kind === 'start') {
    // The newest turn: a cancelled turn's report can arrive after this one and must not end it.
    if (promptId) { try { writeFileSync(promptFile, promptId) } catch { /* the guard is best effort */ } }
    put('attention', { ...at, kind: 'start' })
  } else if (kind === 'waiting') {
    put('attention', { ...at, kind: 'waiting', reason: 'permission_prompt' })
  } else if (kind === 'done') {
    // A report of an older turn (StopCancelled after the next prompt). No promptId = the session's own report: settles.
    if (promptId) {
      const current = lastPrompt()
      if (current && current !== promptId) return
    }
    // Only a genuine end of turn carries the answer; the Stop fired at session end has another reason.
    const text = str(payload.lastAssistantMessage) ?? str(payload.last_assistant_message)
    const reason = str(payload.reason)
    if (text && (!reason || reason === 'end_turn')) put('answer.json', { ...at, text, from: 'grok-stop' })
    put('attention', { ...at, kind: 'done' })
  }
}

let raw = ''
let ran = false
function finish() {
  if (ran) return
  ran = true
  let payload = {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') payload = parsed
  } catch {
    // no payload: only what needs none
  }
  try { run(payload) } catch { /* a report never breaks the session */ }
  process.exit(0)
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (c) => { raw += c })
process.stdin.on('end', finish)
process.stdin.on('error', finish)
setTimeout(finish, 4000).unref()
`
}

/** The plugin's manifest. */
export const grokPluginJson = (): string => JSON.stringify({ name: 'tether-slot', version: '1.0.0', description: 'Reporte de turno e MCP do tether para este painel.' }, null, 2) + '\n'

/** One server of the tether's `{ mcpServers }` files in Grok's `.mcp.json` shape: HTTP as `type: http` + url + headers (`${VAR}` stays), stdio as command/args/env. */
export function grokMcpServer(s: McpServerSpec): Record<string, unknown> {
  if (s.url) return { type: 'http', url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
  return {
    command: s.command ?? '',
    ...(s.args ? { args: s.args } : {}),
    ...(s.env ? { env: s.env } : {}),
    ...(s.cwd ? { cwd: s.cwd } : {}),
  }
}

/** The plugin's hooks.json: `node <script> <kind>` as a program with args (no shell); TETHER_HOME and TETHER_SLOT_ID also in each hook's env. */
export function grokHooks(node: string, script: string, env: Record<string, string>): Record<string, unknown> {
  const hook = (kind: 'start' | 'waiting' | 'done') => ({ type: 'command', command: node, args: [script, kind], env, timeout: 10 })
  return {
    hooks: {
      UserPromptSubmit: [{ hooks: [hook('start')] }],
      Notification: [{ matcher: 'permission_prompt', hooks: [hook('waiting')] }],
      Stop: [{ hooks: [hook('done')] }],
      StopFailure: [{ hooks: [hook('done')] }],
      StopCancelled: [{ hooks: [hook('done')] }],
    },
  }
}

export const grokMcpText = (servers: McpServers = {}): string =>
  JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(servers).map(([n, s]) => [n, grokMcpServer(s)])) }, null, 2) + '\n'

export interface GrokMcpIo {
  read?: (file: string) => Promise<string>
  write?: (file: string, text: string) => Promise<void>
}

/** `plan` with `servers` added to the slot's .mcp.json (the servers already there stay), a copy. */
export async function withGrokServers(plan: LaunchPlan, servers: McpServers, io: GrokMcpIo = {}): Promise<LaunchPlan> {
  const file = grokMcpPath(plan)
  const read = io.read ?? ((f: string) => agentExecutor().run('readText', [f]))
  const write = io.write ?? (async (f: string, text: string) => { await agentExecutor().run('writeTextAtomicDir', [f, text]) })
  let had: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(await read(file)) as { mcpServers?: unknown }
    if (typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null && !Array.isArray(parsed.mcpServers)) had = parsed.mcpServers as Record<string, unknown>
  } catch {
    // an unreadable file is rewritten whole
  }
  const added = Object.fromEntries(Object.entries(servers).map(([n, s]) => [n, grokMcpServer(s)]))
  await write(file, JSON.stringify({ mcpServers: { ...had, ...added } }, null, 2) + '\n')
  return plan
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const exec = input.exec ?? agentExecutor()
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; grok does not need them.
  const env = withColorSupport(cleanEnv())
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = GROK
  env[ENV_HOME] = home
  const { command, prefix } = await resolveCliCommand(grokResolveSpec, env, {}, exec)
  const draft: LaunchPlan = { command, args: [], cwd, env }
  const dir = grokSlotDir(draft)
  const script = join(dir, GROK_HOOK_FILE)
  await Promise.all([
    exec.run('writeTextAtomicDir', [join(dir, 'plugin.json'), grokPluginJson()]),
    exec.run('writeTextAtomicDir', [script, grokHookSource()]),
    exec.run('writeTextAtomicDir', [join(dir, 'hooks', 'hooks.json'), JSON.stringify(grokHooks('node', script, { [ENV_HOME]: home, [ENV_SLOT]: slot.slotId }), null, 2) + '\n']),
    exec.run('writeTextAtomicDir', [join(dir, GROK_PROMPT_FILE), '']),
    exec.run('writeTextAtomicDir', [grokMcpPath(draft), grokMcpText()]),
  ])
  const args = [...prefix, '--no-leader', '--plugin-dir', dir, ...(profile?.args ?? []), ...(resume ? ['--resume', resume.sessionId] : []), ...slot.args, ...extraArgs]
  return { ...draft, args }
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const grokAdapter: AgentAdapter = { name: GROK, resumes: false, plan, sessionExists, title }
