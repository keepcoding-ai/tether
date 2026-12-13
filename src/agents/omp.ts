// oh-my-pi adapter (`omp`, bun package `@oh-my-pi/pi-coding-agent`): an engine on the agent CLI kit (src/agents/cli-kit). The
// contribution is in extensions/omp/daemon.ts.
//
// What the CLI offers the tether (omp 19.6.0; source read in its installed package src/, and references/oh-my-pi 17.3.4):
//   - one extension PACKAGE per slot, loaded with `-e <dir>`: a folder given to `-e` is both an extension module (its
//     `index.js`, extensibility/extensions/loader.ts resolveExtensionEntries) and an extension root whose `.mcp.json` declares
//     MCP servers (discovery/omp-plugins.ts loadMCPServers, roots injected by main.ts injectOmpExtensionCliRoots). A single
//     `-e <file>` would carry the module only ("file entrypoints have no package sub-tree to scan"). The folder is the kit's
//     slot folder, <TETHER_HOME>/mcp/omp/<slot>/, rewritten at every launch: index.js + package.json here, .mcp.json by the MCP
//     injection (an empty one here, so a relaunch without MCP does not load the previous launch's servers);
//   - the turn: the extension reports it to the tether the way Claude's hook does (<home>/slots/<slot>.attention, and the last
//     answer in <slot>.answer.json). `session_stop` is the main session settling (never fired for task subagents, which rebind
//     the same extensions and would end the person's turn early through `agent_end`); `input` a turn the person started;
//     `tool_approval_requested` a tool waiting for the person;
//   - MCP: the project's `.omp/mcp.json` and the user's ~/.omp files are never written; `--profile` and PI_CODING_AGENT_DIR are
//     not used (they REPLACE the user's config). The extension package's servers load in addition to the user's;
//   - skills: `--skill <dir>` (repeatable, loads a folder of `<name>/SKILL.md`, extensibility/skills.ts loadSkillPath);
//   - first run: OMP_SKIP_SETUP=1 skips the setup wizard (modes/setup-wizard selectSetupScenes), which would take the pane over
//     with its login and theme scenes. Login stays `omp login` (or /login inside omp). Set only when the env does not have it;
//   - the update check runs in the background with a 5 s timeout and swallows its failure (main.ts checkForNewVersion): left on.
//
// Finding the executable: the kit's resolver (TETHER_OMP_CMD, then PATH, then ~/.bun/bin where `bun install -g` puts omp.exe).
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Binding } from '../core/event.ts'
import { canonicalDir } from '../core/paths.ts'
import { agentExecutor } from './agent-exec.ts'
import { cleanEnv } from './claude.ts'
import { slotConfigDir } from './cli-kit/mcp.ts'
import { resolveCliCommand, type CliResolveSpec } from './cli-kit/resolve.ts'
import { withColorSupport } from './termenv.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type PlanInput } from './types.ts'

export const OMP = 'omp'
export const ENV_OMP_CMD = 'TETHER_OMP_CMD'
/** The flag of the "omp-dev" profile: every tool call approved (alias `--yolo`). */
export const OMP_UNSAFE_ARG = '--auto-approve'
/** Skips the first-run setup wizard; any value but '', 0, false, no. */
export const ENV_OMP_SKIP_SETUP = 'OMP_SKIP_SETUP'
/** Names the slot's extension folder in the plan's env (set by the MCP injection; informative for whoever reads the env). */
export const ENV_OMP_EXTENSION = 'TETHER_OMP_EXTENSION'
/** The MCP file omp reads inside an extension package root. */
export const OMP_MCP_FILE = '.mcp.json'
export const OMP_INSTALL_HINT = 'bun install -g @oh-my-pi/pi-coding-agent'

export const ompResolveSpec: CliResolveSpec = { name: OMP, overrideVar: ENV_OMP_CMD, extraDirs: [join(homedir(), '.bun', 'bin')] }

/** The slot's extension folder, <TETHER_HOME>/mcp/omp/<slot> (the kit's slot folder). */
export const ompExtensionDir = (plan: LaunchPlan): string => slotConfigDir(plan, OMP)

/**
 * The extension module (index.js) the tether writes into the slot's folder. Plain ESM with node built-ins only (bun runs it in
 * omp; node runs it in the tests). It reads TETHER_HOME and TETHER_SLOT_ID from the env the tether gave omp, writes each report
 * whole (temp + rename) and swallows every error: a report never breaks the session. No secret is in it.
 */
export function ompExtensionSource(): string {
  return `// The tether's extension for this oh-my-pi pane. Written by the tether at every launch: changes here are lost.
// Reports the turn as Claude's hook does: <TETHER_HOME>/slots/<slot>.attention ({ ts, kind: start|done|waiting }) and the last
// answer in <slot>.answer.json ({ ts, sessionId?, text, from }).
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

function str(v) {
  return typeof v === 'string' && v !== '' ? v : undefined
}

function textOf(message) {
  const content = message && message.content
  if (typeof content === 'string') return str(content)
  if (!Array.isArray(content)) return undefined
  return str(content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\\n'))
}

function report(kind, sessionId, reason) {
  put('attention', { ts: new Date().toISOString(), kind, ...(sessionId ? { sessionId } : {}), ...(reason ? { reason } : {}) })
}

export default function tether(pi) {
  // The person (or the tether typing for them) sent a prompt: a turn starts.
  pi.on('input', (event) => {
    if (event && event.source === 'extension') return
    report('start')
  })
  // A tool waits for the person's approval.
  pi.on('tool_approval_requested', (event) => {
    report('waiting', str(event && event.sessionId), 'permission_prompt')
  })
  // The main session settles (never a task subagent's): the answer first, then 'done', so whoever reacts finds the answer.
  pi.on('session_stop', (event) => {
    const sessionId = str(event && event.session_id)
    const text = textOf(event && event.last_assistant_message)
    if (text) put('answer.json', { ts: new Date().toISOString(), ...(sessionId ? { sessionId } : {}), text, from: 'omp-stop' })
    report('done', sessionId)
  })
}
`
}

/** The package.json beside index.js: ESM for node, and no `omp` manifest (omp then loads index.js). */
export const OMP_PACKAGE_JSON = JSON.stringify({ name: 'tether-omp-slot', private: true, type: 'module' }, null, 2) + '\n'

/** The empty MCP file a launch starts from (the MCP injection rewrites it with the tether's servers). */
export const OMP_EMPTY_MCP = JSON.stringify({ mcpServers: {} }, null, 2) + '\n'

async function plan(input: PlanInput): Promise<LaunchPlan> {
  const { slot, home, resume, extraArgs, profile } = input
  const exec = input.exec ?? agentExecutor()
  const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
  // Inherited CLAUDE* vars belong to a Claude session that launched tether; omp does not need them.
  const env = withColorSupport(cleanEnv())
  if (env[ENV_OMP_SKIP_SETUP] === undefined) env[ENV_OMP_SKIP_SETUP] = '1'
  Object.assign(env, profile?.env ?? {})
  env[ENV_SLOT] = slot.slotId
  env[ENV_AGENT] = OMP
  env[ENV_HOME] = home
  const { command, prefix } = await resolveCliCommand(ompResolveSpec, env, {}, exec)
  const draft: LaunchPlan = { command, args: [], cwd, env }
  const dir = ompExtensionDir(draft)
  await Promise.all([
    exec.run('writeTextAtomicDir', [join(dir, 'index.js'), ompExtensionSource()]),
    exec.run('writeTextAtomicDir', [join(dir, 'package.json'), OMP_PACKAGE_JSON]),
    exec.run('writeTextAtomicDir', [join(dir, OMP_MCP_FILE), OMP_EMPTY_MCP]),
  ])
  // `-e <dir>` right after the executable: omp joins a Windows path value with the next non-flag words only while they end in
  // .js/.ts (cli/args.ts consumeBuiltInStringValue), so it is kept ahead of the slot's own words.
  const args = [...prefix, '-e', dir, ...(profile?.args ?? []), ...(resume ? ['--resume', resume.sessionId] : []), ...slot.args, ...extraArgs]
  return { ...draft, args }
}

async function sessionExists(_binding: Binding): Promise<boolean | 'unknown'> {
  return 'unknown'
}

async function title(binding: Binding): Promise<string | undefined> {
  return binding.title
}

export const ompAdapter: AgentAdapter = { name: OMP, resumes: false, plan, sessionExists, title }
