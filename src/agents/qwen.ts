// Qwen Code adapter (`qwen`, npm package `@qwen-code/qwen-code`): an engine on the agent CLI kit (src/agents/cli-kit). The
// contribution is in extensions/qwen/daemon.ts.
//
// What the CLI offers the tether (Qwen Code 0.30.0; source read in its installed package, minified chunks/*.js; nothing was
// run with a model, so every payload below is READ, not seen live):
//   - one settings layer per launch: QWEN_CODE_SYSTEM_SETTINGS_PATH names a settings file read as the "system" scope, which
//     ADDS to the person's own settings: `hooks.*` arrays concatenate and `mcpServers` merge shallowly, so the person's hooks
//     and servers stay. Its scalars would WIN over the person's, so the tether's file holds `hooks` and `mcpServers` only (no
//     model, auth, telemetry or update scalar). The file is the slot's own, <TETHER_HOME>/mcp/qwen/<slot>/settings.json,
//     rewritten at every launch (a relaunch without MCP keeps no old server);
//   - that variable HIDES the machine-wide file (C:\ProgramData\qwen-code\settings.json, /Library/Application
//     Support/QwenCode/settings.json, /etc/qwen-code/settings.json) and moves the system-defaults file to
//     `<folder of the variable>/system-defaults.json` (getSystemDefaultsPath, chunk-ERGT5BD3). So when the person's env already
//     has the variable, or a machine-wide settings/defaults file exists (existence check only, never read), the tether keeps
//     theirs: the pane opens WITHOUT the tether's layer, hence with no hooks and no MCP (qwenLayerKept; the doctor says so).
//     The kit chooses the turn mode per agent, not per launch, so such a pane also has no turn report: the tether does not
//     hear the end of its turns (the screen heuristics are off for qwen);
//   - the turn: command hooks in that file run `hook.mjs <start|waiting|done>` (same folder), which writes the files Claude's
//     hook writes (<home>/slots/<slot>.attention, and the last answer in <slot>.answer.json). A hook with `args` runs as an
//     executable, no shell (hook runner `commandInvocation`, chunk-6DVLEOUS): no quoting of paths with spaces. Events:
//     UserPromptSubmit = start; Notification (matcher `permission_prompt`) = waiting, PermissionRequest is NOT used so one
//     approval is not reported twice; Stop and StopFailure = done. The payload comes as JSON on stdin; a subagent's payload
//     carries `agent_id` and is ignored for start/done (the main chat loop fires Stop; a subagent has SubagentStop);
//   - INTERRUPT (Esc): Stop is fired only when the turn's signal was not aborted (client loop: `signal&&!signal.aborted`), and
//     no other event fires on a cancel. A turn the person interrupts is therefore never reported done: the pane stays "busy"
//     until the next prompt or a Stop. Not worked around: the kit has no screen fallback beside a report;
//   - MCP: the same file's `mcpServers`: HTTP servers as `httpUrl` + `headers`, the Bearer written `${TETHER_MCP_KEY}`, which
//     Qwen expands from the process env (resolveEnvVarsInString), so the key never goes in a file; stdio as command/args/env;
//   - skills: no per-launch folder exists (`~/.qwen/skills`, `<cwd>/.qwen/skills`, extensions). `--append-system-prompt <text>`
//     (a global option, chunk-BCCD67OY) carries the skills meant for qwen as system prompt text (kit promptSkills);
//   - session: `--resume <id>` resumes, `--session-id <id>` picks the id (both reserved: the tether chooses the slot's session);
//   - skip approvals: `--yolo` (the qwen-dev profile);
//   - updates: left as the person has them (`general.enableAutoUpdate` is a scalar, so it is not in the tether's file);
//   - .env: Qwen itself loads one by climbing from the pane's folder through every parent, at each `<dir>/.qwen/.env` then
//     `<dir>/.env`, stopping at the first found (only in a folder it trusts), then ~/.qwen/.env and ~/.env.
//
// Finding the executable: the kit's resolver (TETHER_QWEN_CMD, then PATH: the npm shim `qwen.cmd` becomes `node cli-entry.js`).
import { join, posix, win32 } from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { slotConfigDir, type McpServers, type McpServerSpec } from './cli-kit/mcp.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const QWEN = 'qwen'
export const ENV_QWEN_CMD = 'TETHER_QWEN_CMD'
/** The flag of the "qwen-dev" profile: every tool call approved. */
export const QWEN_UNSAFE_ARG = '--yolo'
/** The settings file Qwen reads as its "system" scope; its presence in the env hides the machine-wide one. */
export const ENV_QWEN_SYSTEM_SETTINGS = 'QWEN_CODE_SYSTEM_SETTINGS_PATH'
export const QWEN_INSTALL_HINT = 'npm i -g @qwen-code/qwen-code@latest'
/** The flag that appends text to the main session's system prompt (the skills, kit promptSkills). */
export const QWEN_PROMPT_FLAG = '--append-system-prompt'
export const QWEN_SETTINGS_FILE = 'settings.json'
export const QWEN_HOOK_FILE = 'hook.mjs'

export const qwenResolveSpec: CliResolveSpec = { name: QWEN, overrideVar: ENV_QWEN_CMD }

/** The slot's folder, <TETHER_HOME>/mcp/qwen/<slot> (the kit's slot folder). */
export const qwenSlotDir = (plan: LaunchPlan): string => slotConfigDir(plan, QWEN)
export const qwenSettingsPath = (plan: LaunchPlan): string => join(qwenSlotDir(plan), QWEN_SETTINGS_FILE)

/**
 * The hook program (hook.mjs) the tether writes into the slot's folder. Plain ESM with node built-ins only. It reads TETHER_HOME
 * and TETHER_SLOT_ID from the env Qwen gives its hooks (the pane's env), the event's JSON from stdin, writes each report whole
 * (temp + rename), prints nothing (a stdout would be read as the hook's decision) and always exits 0: a report never breaks
 * the session. No secret is in it.
 */
export function qwenHookSource(): string {
  return `// The tether's turn hook for this Qwen Code pane. Written by the tether at every launch: changes here are lost.
// Usage: node hook.mjs <start|waiting|done>, the event's JSON on stdin. Reports the turn as Claude's hook does:
// <TETHER_HOME>/slots/<slot>.attention ({ ts, kind: start|done|waiting }) and the last answer in <slot>.answer.json.
// A turn the person interrupts (Esc) fires no event, so it is never reported done.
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
  // A subagent's events carry agent_id: they are not the person's turn.
  if (payload.agent_id && kind !== 'waiting') return
  const at = { ts: new Date().toISOString(), ...(sessionId ? { sessionId } : {}) }
  if (kind === 'done') {
    // Qwen's stand-in when the model said nothing is not an answer.
    const text = str(payload.last_assistant_message)
    if (text && text !== '[no response text]') put('answer.json', { ...at, text, from: 'qwen-stop' })
    put('attention', { ...at, kind: 'done' })
  } else if (kind === 'waiting') {
    put('attention', { ...at, kind: 'waiting', reason: 'permission_prompt' })
  } else if (kind === 'start') {
    put('attention', { ...at, kind: 'start' })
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

/** One server of the tether's `{ mcpServers }` files in Qwen's shape: HTTP as `httpUrl` + `headers` (`\${VAR}` stays, Qwen expands it), stdio as command/args/env. */
export function qwenMcpServer(s: McpServerSpec): Record<string, unknown> {
  if (s.url) return { httpUrl: s.url, ...(s.headers ? { headers: s.headers } : {}) }
  return {
    command: s.command ?? '',
    ...(s.args ? { args: s.args } : {}),
    ...(s.env ? { env: s.env } : {}),
    ...(s.cwd ? { cwd: s.cwd } : {}),
  }
}

/**
 * The tether's settings layer: `hooks` and `mcpServers` ONLY. A scalar here would override the person's own settings. `node` is
 * the program that runs `script` (a hook with `args` runs without a shell).
 */
export function qwenSettings(node: string, script: string, servers: McpServers = {}): Record<string, unknown> {
  const hook = (kind: 'start' | 'waiting' | 'done') => ({ type: 'command', command: node, args: [script, kind], name: `tether-turn-${kind}` })
  return {
    hooks: {
      UserPromptSubmit: [{ hooks: [hook('start')] }],
      Notification: [{ matcher: 'permission_prompt', hooks: [hook('waiting')] }],
      Stop: [{ hooks: [hook('done')] }],
      StopFailure: [{ hooks: [hook('done')] }],
    },
    mcpServers: Object.fromEntries(Object.entries(servers).map(([n, s]) => [n, qwenMcpServer(s)])),
  }
}

const settingsText = (settings: Record<string, unknown>): string => JSON.stringify(settings, null, 2) + '\n'

/** Whether `file` is a slot settings file of the tether (`<TETHER_HOME>/mcp/qwen/<slot>/settings.json`, the shape of qwenSettingsPath), from any tether. */
export const isTetherSlotSettings = (file: string): boolean => /[\\/]mcp[\\/]qwen[\\/][^\\/]+[\\/]settings\.json$/i.test(file.trim())

export interface QwenLayerKept {
  /** `env`: the person's environment has the variable; `machine`: a machine-wide file of Qwen exists. */
  by: 'env' | 'machine'
  /** The variable name (env) or the file found (machine). */
  what: string
}

/** The folder and files Qwen reads machine-wide on `platform` (getSystemSettingsPath / getSystemDefaultsPath). */
export function qwenMachineFiles(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') return [win32.join('C:\\ProgramData\\qwen-code', 'settings.json'), win32.join('C:\\ProgramData\\qwen-code', 'system-defaults.json')]
  if (platform === 'darwin') return ['/Library/Application Support/QwenCode/settings.json', '/Library/Application Support/QwenCode/system-defaults.json']
  return [posix.join('/etc/qwen-code', 'settings.json'), posix.join('/etc/qwen-code', 'system-defaults.json')]
}

/**
 * Whether the person already has what the tether's layer would hide or replace: the variable in the env (unless it names a slot
 * file of a tether, which a launch overwrites), or a machine-wide settings (or system-defaults) file. Existence only, nothing is read. Then the tether keeps theirs and goes without its layer.
 */
export async function qwenLayerKept(env: Record<string, string | undefined>, exists: (path: string) => Promise<boolean>, platform: NodeJS.Platform = process.platform): Promise<QwenLayerKept | undefined> {
  const own = (env[ENV_QWEN_SYSTEM_SETTINGS] ?? '').trim()
  // A tether started from inside a tether's Qwen pane inherits that pane's variable: a slot file of ours is not the person's.
  if (own !== '' && !isTetherSlotSettings(own)) return { by: 'env', what: ENV_QWEN_SYSTEM_SETTINGS }
  for (const file of qwenMachineFiles(platform)) if (await exists(file)) return { by: 'machine', what: file }
  return undefined
}

export interface QwenSettingsIo {
  read?: (file: string) => Promise<string>
  write?: (file: string, text: string) => Promise<void>
}

/**
 * `plan` with `servers` added to the slot's settings file `mcpServers` (the hooks stay), a copy. Only when the plan's variable
 * names the tether's own file: when the person's layer was kept, nothing is written and the plan comes back as it is.
 */
export async function withQwenServers(plan: LaunchPlan, servers: McpServers, io: QwenSettingsIo = {}): Promise<LaunchPlan> {
  const file = qwenSettingsPath(plan)
  if (plan.env[ENV_QWEN_SYSTEM_SETTINGS] !== file) return plan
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
  const had = typeof current.mcpServers === 'object' && current.mcpServers !== null ? (current.mcpServers as Record<string, unknown>) : {}
  const added = Object.fromEntries(Object.entries(servers).map(([n, s]) => [n, qwenMcpServer(s)]))
  await write(file, settingsText({ ...current, mcpServers: { ...had, ...added } }))
  return plan
}

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const exec = input.exec ?? agentExecutor()
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; qwen does not need them.
  const env = withColorSupport(cleanEnv())
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = QWEN
  env[ENV_HOME] = home
  const { command, prefix, via } = await resolveCliCommand(qwenResolveSpec, env, {}, exec)
  const draft: LaunchPlan = { command, args: [], cwd, env }
  const kept = await qwenLayerKept(env, (p) => exec.run('exists', [p]))
  if (!kept) {
    const dir = qwenSlotDir(draft)
    const script = join(dir, QWEN_HOOK_FILE)
    // The node that runs Qwen (beside the npm shim) runs the hook; otherwise whatever `node` the PATH has.
    const node = via === 'npm-shim' ? command : 'node'
    const file = qwenSettingsPath(draft)
    await Promise.all([
      exec.run('writeTextAtomicDir', [script, qwenHookSource()]),
      exec.run('writeTextAtomicDir', [file, settingsText(qwenSettings(node, script))]),
    ])
    env[ENV_QWEN_SYSTEM_SETTINGS] = file
  } else if (isTetherSlotSettings(env[ENV_QWEN_SYSTEM_SETTINGS] ?? '')) {
    // The layer is kept for another reason (a machine-wide file): the inherited value points to ANOTHER pane's file, not the person's.
    delete env[ENV_QWEN_SYSTEM_SETTINGS]
  }
  const args = [...prefix, ...(profile?.args ?? []), ...(resume ? ['--resume', resume.sessionId] : []), ...slot.args, ...extraArgs]
  return { ...draft, args }
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const qwenAdapter: AgentAdapter = { name: QWEN, resumes: false, plan, sessionExists, title }
