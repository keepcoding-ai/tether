// Crush adapter (`crush`, Charm; npm package `@charmland/crush`): an engine on the agent CLI kit (src/agents/cli-kit). The
// contribution is in extensions/crush/daemon.ts.
//
// What the CLI offers the tether (Crush v1.0.0; READ in its source, C:/atrium/.tmp/more-clis/crush/src, paths below are inside it;
// crush was never run with a model: a hook was never SEEN firing, a config was seen loaded and validated by `crush models`):
//   - one config folder per launch: CRUSH_GLOBAL_CONFIG=<dir> makes <dir>/crush.json the "global" config file
//     (internal/config/load.go:1629-1634). It is merged with the data config (login and model choices, CRUSH_GLOBAL_DATA, which the
//     tether never touches) and the project's own files (load.go:1272-1296, jsons.Merge at :1482), so the person's login, model,
//     sessions and project config stay. The folder is the slot's own, <TETHER_HOME>/mcp/crush/<slot>/, rewritten at every launch
//     (a relaunch without MCP keeps no old server); crush.json holds `hooks`, `mcp` and `options.skills_paths` ONLY (no model,
//     key, provider, metrics or update option);
//   - that variable REPLACES the person's global folder (~/.config/crush, or <XDG_CONFIG_HOME>/crush: internal/home/home.go:48-53).
//     Everything Crush reads from or beside the folder of GlobalConfig() is therefore hidden: crush.json (load.go:1283), crushrc,
//     executed as a script (shellConfigSibling, load.go:1639-1641, :1284), plugins/ (plugins/plugins.go:146-148, load.go:1329),
//     themes/ (ui/styles/theme_file.go:96-100), CRUSH.md and the AGENTS.md of the folder ABOVE it (default global context paths,
//     load.go:927-931). NOT hidden, because they use home.Config() directly: custom commands (commands/commands.go:127), the
//     default global skills folders (load.go:1783-1786), the ignore file (fsext/ls.go:114), nor the data config. So when the
//     person's env already has CRUSH_GLOBAL_CONFIG, or any of those six exists in their folder (existence check only, never
//     read), the tether keeps theirs: the pane opens WITHOUT the tether's layer, hence with no MCP, no skills of the tether and no
//     turn report (crushLayerKept; the doctor says so). The kit picks the turn mode per agent, not per launch, so such a pane
//     also has no report of its turns: the screen heuristics are off for crush. A value inherited from a tether's own pane
//     (a slot folder) is not the person's (isTetherSlotConfig);
//   - writes into the folder of GlobalConfig() during a session: the theme editor saves a theme as <folder>/themes/<name>.json
//     (ui/model/ui.go:3118-3125 and :3201-3212, ThemePath = theme_file.go:103-116), while the choice of the theme goes to the
//     data config (ScopeGlobal, config/scope.go, store.go:445-453): in a tether pane the saved theme file lands in the slot folder
//     and is gone at the next launch, the active theme then falls back. Nothing else writes there: model, login and every
//     UI setting go to the data config; `crush plugin install` (not a session) writes plugins/ there (cmd/plugin.go:403);
//     migrateDisableNotifications only deletes two deprecated keys the tether's file never has (load.go:1545-1600). The
//     data and per-project state (sessions, logs) are the person's, and untouched;
//   - no layer that adds without hiding exists: CRUSH_DATA_DIR/--data-dir would add the data folder's crush.json
//     (load.go:265-286) but move the sessions and write into the project; CRUSH_CLEAN replaces; CRUSH_SKILLS_DIR replaces the
//     global skills folders (load.go:1775-1778); a project's crush.json is the person's project. So the global folder is the one way;
//   - CRUSH_CLIENT_SERVER: unset means in-process in v1.0.0 (cmd/root.go:372-384, config/experimental.go:23-25: only the env var
//     or options.experimental.client_server turn the client/server mode on). With it on, every crush of the same user
//     talks to ONE server (server/server.go:100-113: a pipe per user), which loaded ONE global config and ran every hook with ITS
//     env: panes would mix their hooks and TETHER_SLOT_ID. The person's own config or env could turn it on, so a pane with our
//     layer sets CRUSH_CLIENT_SERVER=0 (a pane with theirs is left as it is);
//   - the turn: command hooks (config `hooks`, hooks/config.go) run `node hook.mjs <start|waiting|resume|done>`, which writes the
//     files Claude's hook writes (<home>/slots/<slot>.attention, the last answer in <slot>.answer.json). Events:
//     TurnStart = start; PermissionRequest = waiting; PermissionResult = back to busy ('start' clears the wait and says busy,
//     daemon/attention.ts hook()), unless the outcome is `cancelled`; TurnEnd, StopFailure and Interrupt = done (exactly one of the
//     three ends a turn: agent/turn_hooks.go:34-47). Subagent turns fire none of them (turn_hooks.go:21-26, NonInteractive).
//     The payload is JSON on stdin: `hook_event_name`, `session_id`, `cwd`, `last_assistant_message` (TurnEnd only), `error`,
//     `decision` (hooks/input.go:21-37). There is NO turn id. Hooks run in parallel, in the TURN's goroutine: the turn waits for
//     them (runner.go:107), up to `timeout` (default 30 s, hooks/config.go; we set 10), and an exit code 2 or 49 would block or
//     halt (runner.go:277-285): the script prints nothing and always exits 0. The hook env is the pane's whole env plus CRUSH_*
//     (input.go:73-82), so TETHER_HOME and TETHER_SLOT_ID reach it. A late end after a new TurnStart: the normal end fires
//     before the next queued prompt starts (agent.go:1520-1558), but the cancel/error end fires from a defer (agent.go:1409) and
//     the permission outcome from its own goroutine (permission/permission.go:450-461): a prompt typed at once after Esc
//     could report its start first. Not guardable (no turn id); a `cancelled` outcome is ignored for that reason. In yolo
//     mode no prompt shows, so no waiting. The hook command is a string run by Crush's embedded POSIX shell (hooks/runner.go:226,
//     also on Windows): the program and the script go single-quoted with forward slashes (crushHookCommand);
//   - MCP: the same file's `mcp`: HTTP as `type: http` + url + headers, the Bearer written `Bearer ${TETHER_MCP_KEY}`, which
//     Crush expands from the process env when it connects (config.go:882-905, shell expansion, resolve.go:68-120): the key
//     is never in a file. A variable that is missing expands to nothing: the header is "Bearer " (the server answers 401, Crush does
//     not fail). EVERY string of a server (command, args, env values, url, header values: config.go:792-840, mcp/init.go:1271) is
//     run through `$VAR`, `${VAR}`, `$(cmd)` and backticks, parsed as a here-doc word (shell/expand.go:81), so crushLiteral
//     writes `\\`, `\$` and a backtick escape for every one of them: only the `${TETHER_MCP_KEY}` of the tether's own header
//     stays live. A server of stdio has no cwd in Crush (MCPConfig, config.go:232-241): it is dropped;
//   - skills: `options.skills_paths`, which ADDS to the default global folders (load.go:986-991, agent/prompt/prompt.go:250-256); a
//     path starting with `$` is expanded, one with `~` too, so only an absolute one is written. The kit's skillsDirSkills puts
//     the tether's folder there (not CRUSH_SKILLS_DIR, which replaces);
//   - session: `-s/--session <id>` resumes, `-C/--continue` takes the last (cmd/root.go:84-85); both are reserved (the tether
//     chooses the slot's session). The TUI has no prompt flag and no flag to pick the id (`crush run` is non-interactive and never used);
//   - skip approvals: `--yolo` (the crush-dev profile; `-yy` would allow the dangerous commands too and is not ours);
//   - updates, metrics and the provider list: left as the person has them (an update check of GitHub on every start has no switch);
//   - .env: Crush loads one by itself, from the pane's folder only, no walk up (main.go:12, godotenv's autoload: its behavior is
//     the library's documented one, its code is not in the clone).
//
// Finding the executable: the kit's resolver (TETHER_CRUSH_CMD, then PATH: the npm shim `crush.cmd` becomes `node run-crush.js`,
// which starts the package's bin/crush.exe). The kit cannot name the package's own crush.exe, and no mechanism is added for it.
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { slotConfigDir, type McpServers, type McpServerSpec } from './cli-kit/mcp.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const CRUSH = 'crush'
export const ENV_CRUSH_CMD = 'TETHER_CRUSH_CMD'
/** The flag of the "crush-dev" profile: permission prompts skipped (dangerous commands stay blocked). */
export const CRUSH_UNSAFE_ARG = '--yolo'
/** The variable that names the folder of Crush's global config; the person's own value hides nothing of ours and is kept. */
export const ENV_CRUSH_GLOBAL_CONFIG = 'CRUSH_GLOBAL_CONFIG'
/** `0` keeps the agent in-process, so no pane shares a server (and its hooks and env) with another. */
export const ENV_CRUSH_CLIENT_SERVER = 'CRUSH_CLIENT_SERVER'
export const CRUSH_INSTALL_HINT = 'npm i -g @charmland/crush'
export const CRUSH_CONFIG_FILE = 'crush.json'
export const CRUSH_HOOK_FILE = 'hook.mjs'
/** The one reference of ours a written value keeps live. */
export const CRUSH_KEY_REF = '${TETHER_MCP_KEY}'

export const crushResolveSpec: CliResolveSpec = { name: CRUSH, overrideVar: ENV_CRUSH_CMD }

/** The slot's folder, <TETHER_HOME>/mcp/crush/<slot> (the kit's slot folder), the value of CRUSH_GLOBAL_CONFIG. */
export const crushSlotDir = (plan: LaunchPlan): string => slotConfigDir(plan, CRUSH)
export const crushConfigPath = (plan: LaunchPlan): string => join(crushSlotDir(plan), CRUSH_CONFIG_FILE)

/**
 * The hook program (hook.mjs) the tether writes into the slot's folder. Plain ESM with node built-ins only. It reads TETHER_HOME
 * and TETHER_SLOT_ID from the env Crush gives its hooks (the pane's env), the event's JSON from stdin, writes each report whole
 * (temp + rename), prints nothing and always exits 0: a report never breaks the session (and exit 2 or 49 would block or halt
 * the turn). No secret is in it.
 */
export function crushHookSource(): string {
  return `// The tether's turn hook for this Crush pane. Written by the tether at every launch: changes here are lost.
// Usage: node hook.mjs <start|waiting|resume|done>, the event's JSON on stdin. Reports the turn as Claude's hook does:
// <TETHER_HOME>/slots/<slot>.attention ({ ts, kind: start|done|waiting }) and the last answer in <slot>.answer.json.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const kind = process.argv[2]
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

function str(v) {
  return typeof v === 'string' && v !== '' ? v : undefined
}

function run(payload) {
  const sessionId = str(payload.session_id)
  const at = { ts: new Date().toISOString(), ...(sessionId ? { sessionId } : {}) }
  if (kind === 'start') {
    put('attention', { ...at, kind: 'start' })
  } else if (kind === 'waiting') {
    put('attention', { ...at, kind: 'waiting', reason: 'permission_prompt' })
  } else if (kind === 'resume') {
    // The prompt was answered: the turn goes on. A cancelled prompt is the turn being interrupted, whose own event ends it.
    if (payload.decision !== 'cancelled') put('attention', { ...at, kind: 'start' })
  } else if (kind === 'done') {
    // Only TurnEnd carries the answer (an interrupt or a provider error has none).
    const text = str(payload.last_assistant_message)
    if (text) put('answer.json', { ...at, text, from: 'crush-turn-end' })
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

/**
 * `text` as one word of Crush's POSIX shell, literal: single-quoted (a quote inside becomes `'\''`). On Windows the backslashes of a
 * path become slashes first: both work there, and a path with spaces, `$` or a quote stays one word.
 */
export function crushShellWord(text: string, platform: NodeJS.Platform = process.platform): string {
  const t = platform === 'win32' ? text.replace(/\\/g, '/') : text
  return `'${t.replace(/'/g, `'\\''`)}'`
}

/** The command line of one hook: `'<node>' '<script>' <kind>`, run by Crush's embedded shell. */
export const crushHookCommand = (node: string, script: string, kind: 'start' | 'waiting' | 'resume' | 'done', platform: NodeJS.Platform = process.platform): string =>
  `${crushShellWord(node, platform)} ${crushShellWord(script, platform)} ${kind}`

/**
 * `value` written so Crush's value expansion (`$VAR`, `${VAR}`, `$(cmd)`, backticks; here-doc rules) gives back exactly `value`:
 * `\`, `$` and the backtick escaped. The one live reference is `${TETHER_MCP_KEY}`, the tether's own, kept as it is.
 */
export function crushLiteral(value: string): string {
  return value.split(CRUSH_KEY_REF).map((part) => part.replace(/[\\$`]/g, (c) => `\\${c}`)).join(CRUSH_KEY_REF)
}

/** One server of the tether's `{ mcpServers }` files in Crush's `mcp` shape (every string through crushLiteral): HTTP as `type: http`, stdio as command/args/env. */
export function crushMcpServer(s: McpServerSpec): Record<string, unknown> {
  const lit = (r: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, crushLiteral(v)]))
  if (s.url) return { type: 'http', url: crushLiteral(s.url), ...(s.headers ? { headers: lit(s.headers) } : {}) }
  return {
    type: 'stdio',
    command: crushLiteral(s.command ?? ''),
    ...(s.args ? { args: s.args.map(crushLiteral) } : {}),
    ...(s.env ? { env: lit(s.env) } : {}),
  }
}

/** The tether's config file: `hooks` (and `mcp`, empty) ONLY. A scalar here would override the person's own config. */
export function crushConfig(node: string, script: string, servers: McpServers = {}, platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  const hook = (kind: 'start' | 'waiting' | 'resume' | 'done') => ({ name: `tether-turn-${kind}`, command: crushHookCommand(node, script, kind, platform), timeout: 10 })
  return {
    hooks: {
      TurnStart: [hook('start')],
      PermissionRequest: [hook('waiting')],
      PermissionResult: [hook('resume')],
      TurnEnd: [hook('done')],
      StopFailure: [hook('done')],
      Interrupt: [hook('done')],
    },
    mcp: Object.fromEntries(Object.entries(servers).map(([n, s]) => [n, crushMcpServer(s)])),
  }
}

const configText = (config: Record<string, unknown>): string => JSON.stringify(config, null, 2) + '\n'

/** Whether `dir` is a slot folder of the tether (`<TETHER_HOME>/mcp/crush/<slot>`, the shape of crushSlotDir), from any tether. */
export const isTetherSlotConfig = (dir: string): boolean => /[\\/]mcp[\\/]crush[\\/][^\\/]+[\\/]*$/i.test(dir.trim())

export interface CrushLayerKept {
  /** `env`: the person's environment has the variable; `folder`: their global folder holds something Crush reads from it. */
  by: 'env' | 'folder'
  /** The variable name (env) or the entry found (folder). */
  what: string
}

type Env = Record<string, string | undefined>

/** The person's global folder: `<XDG_CONFIG_HOME or ~/.config>/crush` (Crush's home.Config(), on every platform). */
export function crushUserDir(env: Env, home: string = homedir(), platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? win32 : posix
  return p.join(env.XDG_CONFIG_HOME?.trim() || p.join(home, '.config'), CRUSH)
}

/** What Crush reads in or beside the folder of GlobalConfig(): the six the tether's variable would hide. */
export function crushUserEntries(env: Env, home: string = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  const p = platform === 'win32' ? win32 : posix
  const dir = crushUserDir(env, home, platform)
  return [
    p.join(dir, 'crush.json'),
    p.join(dir, 'crushrc'),
    p.join(dir, 'plugins'),
    p.join(dir, 'themes'),
    p.join(dir, 'CRUSH.md'),
    p.join(p.dirname(dir), 'AGENTS.md'),
  ]
}

/**
 * Whether the person already has what the tether's variable would hide: the variable in the env (unless it names a slot folder of
 * a tether, which a launch overwrites), or one of crushUserEntries. Existence only, nothing is read. Then the tether keeps theirs
 * and goes without its layer.
 */
export async function crushLayerKept(env: Env, exists: (path: string) => Promise<boolean>, home: string = homedir(), platform: NodeJS.Platform = process.platform): Promise<CrushLayerKept | undefined> {
  const own = (env[ENV_CRUSH_GLOBAL_CONFIG] ?? '').trim()
  // A tether started from inside a tether's Crush pane inherits that pane's variable: a slot folder of ours is not the person's.
  if (own !== '' && !isTetherSlotConfig(own)) return { by: 'env', what: ENV_CRUSH_GLOBAL_CONFIG }
  for (const entry of crushUserEntries(env, home, platform)) if (await exists(entry)) return { by: 'folder', what: entry }
  return undefined
}

export interface CrushConfigIo {
  read?: (file: string) => Promise<string>
  write?: (file: string, text: string) => Promise<void>
}

/**
 * `plan` with `change` applied to the slot's crush.json (a copy of the plan). Only when the plan's variable names the tether's own
 * folder: when the person's layer was kept, nothing is written and the plan comes back as it is.
 */
export async function withCrushConfig(plan: LaunchPlan, change: (current: Record<string, unknown>) => Record<string, unknown>, io: CrushConfigIo = {}): Promise<LaunchPlan> {
  const file = crushConfigPath(plan)
  if (plan.env[ENV_CRUSH_GLOBAL_CONFIG] !== crushSlotDir(plan)) return plan
  const read = io.read ?? ((f: string) => agentExecutor().run('readText', [f]))
  const write = io.write ?? (async (f: string, text: string) => { await agentExecutor().run('writeTextAtomicDir', [f, text]) })
  let current: Record<string, unknown>
  try {
    const parsed = JSON.parse(await read(file)) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return plan
    current = parsed as Record<string, unknown>
  } catch {
    return plan
  }
  await write(file, configText(change(current)))
  return plan
}

const objectOf = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** `plan` with `servers` added to the slot's `mcp` (the hooks stay). */
export const withCrushServers = (plan: LaunchPlan, servers: McpServers, io: CrushConfigIo = {}): Promise<LaunchPlan> =>
  withCrushConfig(plan, (c) => ({ ...c, mcp: { ...objectOf(c.mcp), ...Object.fromEntries(Object.entries(servers).map(([n, s]) => [n, crushMcpServer(s)])) } }), io)

/** `plan` with the skills folder `dir` added to the slot's `options.skills_paths`. Only an absolute path that Crush does not expand. */
export function withCrushSkillsDir(plan: LaunchPlan, dir: string, io: CrushConfigIo = {}): Promise<LaunchPlan> {
  if (/^[$~]/.test(dir) || !(win32.isAbsolute(dir) || posix.isAbsolute(dir))) return Promise.resolve(plan)
  return withCrushConfig(plan, (c) => {
    const options = objectOf(c.options)
    const had = Array.isArray(options.skills_paths) ? (options.skills_paths as unknown[]).filter((p): p is string => typeof p === 'string') : []
    return { ...c, options: { ...options, skills_paths: [...had.filter((p) => p !== dir), dir] } }
  }, io)
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const exec = input.exec ?? agentExecutor()
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; crush does not need them.
  const env = withColorSupport(cleanEnv())
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = CRUSH
  env[ENV_HOME] = home
  const { command, prefix, via } = await resolveCliCommand(crushResolveSpec, env, {}, exec)
  const draft: LaunchPlan = { command, args: [], cwd, env }
  const kept = await crushLayerKept(env, (p) => exec.run('exists', [p]))
  if (!kept) {
    const dir = crushSlotDir(draft)
    const script = join(dir, CRUSH_HOOK_FILE)
    // The node that runs Crush (beside the npm shim) runs the hook; otherwise whatever `node` the PATH has.
    const node = via === 'npm-shim' ? command : 'node'
    await Promise.all([
      exec.run('writeTextAtomicDir', [script, crushHookSource()]),
      exec.run('writeTextAtomicDir', [crushConfigPath(draft), configText(crushConfig(node, script))]),
    ])
    env[ENV_CRUSH_GLOBAL_CONFIG] = dir
    env[ENV_CRUSH_CLIENT_SERVER] = '0'
  } else if (isTetherSlotConfig(env[ENV_CRUSH_GLOBAL_CONFIG] ?? '')) {
    // The layer is kept for another reason (an entry in their global folder): the inherited folder is ANOTHER pane's, not the
    // person's, and the CLIENT_SERVER=0 that came with it goes too.
    delete env[ENV_CRUSH_GLOBAL_CONFIG]
    if (env[ENV_CRUSH_CLIENT_SERVER] === '0') delete env[ENV_CRUSH_CLIENT_SERVER]
  }
  const args = [...prefix, ...(profile?.args ?? []), ...(resume ? ['--session', resume.sessionId] : []), ...slot.args, ...extraArgs]
  return { ...draft, args }
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const crushAdapter: AgentAdapter = { name: CRUSH, resumes: false, plan, sessionExists, title }
