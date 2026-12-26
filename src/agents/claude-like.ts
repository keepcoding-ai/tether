// The Claude Code engine and its forks (OpenClaude), from one declaration: how to launch the CLI in a slot so that it reports
// its sessions to tether (hooks injected via --settings, never the user's global settings), how to read what it keeps on disk
// (transcript exists? current title?), and the agent contribution the extension registers. `claude` is `claudeLike(CLAUDE)`
// (src/agents/claude.ts); a fork changes only the data of its ClaudeLikeSpec: the binary, the config folder and its
// variable, the CLAUDE* variables it reads. The agent contribution lives apart, in claude-like-agent.ts: it reads
// core/profile.ts, which loads the extensions, and claude.ts must not reach it.
import { access, open, readdir, stat } from 'node:fs/promises'
import path, { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { withColorSupport } from './termenv.ts'
import type { Binding } from '../core/event.ts'
import type { Executor } from '../exec/executor.ts'
import { agentExecutor } from './agent-exec.ts'
import { perf } from '../core/perf.ts'
import { canonicalDir } from '../core/paths.ts'
import type { ChannelConfirm } from './registry.ts'
import { ENV_AGENT, ENV_HOME, ENV_SLOT, type AgentAdapter, type LaunchPlan, type LookupOptions, type PlanInput } from './types.ts'

/** The data that tells one Claude-like CLI from another. */
export interface ClaudeLikeSpec {
  /** SlotMeta.agent, TETHER_AGENT (the hook reports it), the settings file `<home>/<name>-settings.json`, the profiles' ids. */
  name: string
  /** Shown in the profiles' names (`Claude`, `Claude modo dev`). */
  label: string
  /**
   * The config folder: `env` when set (the slot's profile env first), else `dir` under the home folder. `path`, when given, is
   * a fixed folder that wins over both for the tether's own lookups (transcripts, title): a derived agent whose command sets
   * the CLI's config folder itself (src/agents/derived.ts). It never reaches the launched process. `chosen` is the folder the
   * person set for an original agent in the profile manager (src/agents/original-edits.ts): the launch puts it in `env` when
   * the profile does not set that variable, and the lookups read it after the slot's own variable.
   */
  configDir: { env: string; dir: string; path?: string; chosen?: () => string | undefined }
  /** The project's own settings folder (`.claude`): the status line chains the user's own command from there. */
  projectDirName: string
  /** CLAUDE* variables that survive the strip (a fork's provider settings); absent = every CLAUDE* goes. */
  envKeep?: RegExp
  /** The executable, plus the args it must start with (an npm shim's script run by node). */
  resolve(env: Record<string, string>, exec: Executor): Promise<{ command: string; prefix: string[] }>
}

/** The settings a slot's status line takes from the script's defaults (src/report/claude-statusline.mjs): Claude Code's own. */
const STATUSLINE_DEFAULTS = { env: 'CLAUDE_CONFIG_DIR', dir: '.claude', project: '.claude' }

/**
 * The reporter script, next to this module. Read on use, never at load: Electron main bundles this module as CommonJS
 * (through the agent registry that core/profile.ts imports), where `import.meta.url` is undefined and resolving it at
 * load threw before the app could start. Only tetherd (plain ESM) ever writes the hook settings.
 */
function defaultHookPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'report', 'claude-hook.mjs')
}

/** The status line script, next to the reporter (same read-on-use rule as defaultHookPath). */
function defaultStatusLinePath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'report', 'claude-statusline.mjs')
}

/** The status line's args: none for Claude Code's folders (the script's defaults), else `<config env> <config dir> <project dir>` (an absolute dir quoted, with forward slashes: the command runs under bash). */
export function statusLineArgs(spec: Pick<ClaudeLikeSpec, 'configDir' | 'projectDirName'>): string[] {
  const { env, dir } = spec.configDir
  if (env === STATUSLINE_DEFAULTS.env && dir === STATUSLINE_DEFAULTS.dir && spec.projectDirName === STATUSLINE_DEFAULTS.project) return []
  return [env, isAbsolute(dir) ? `"${dir.replace(/\\/g, '/')}"` : dir, spec.projectDirName]
}

/** The tools whose dialog the chat may answer (claude-hook.mjs `Ask`). */
const ASKING_TOOLS = 'AskUserQuestion|ExitPlanMode'

/**
 * Settings injected with `--settings`: every hook runs the reporter. Forward slashes: the hook runs under Git Bash on Windows.
 * The hook stays on the plain `node` (not on <home>/bin/tetherd.exe like the daemon): it lives ~150 ms per session
 * switch, so a "killall node" in that window loses at most one event (the next SessionStart/SessionEnd reports the
 * session again), while an absolute path into <home>/bin would make every Claude launched by tether depend on that
 * copy being present and current, and on bash quoting of a Windows path, for a failure mode that is worse (every
 * event lost) than the one it avoids. The reporter reads the agent's name from TETHER_AGENT (the plan sets it).
 */
export function hookSettings(hookPath: string = defaultHookPath(), statusLinePath: string | null = defaultStatusLinePath(), denyPermissionPrompts = true, statusArgs: readonly string[] = []): object {
  const script = hookPath.replace(/\\/g, '/')
  const hook = (event: 'SessionStart' | 'SessionEnd' | 'Stop' | 'Notification' | 'UserPromptSubmit' | 'SubagentStart' | 'SubagentStop') => [
    { hooks: [{ type: 'command', command: `node "${script}" ${event}` }] },
  ]
  // PostToolUse fires per tool call: a shell guard keeps Node from spawning unless a polite-pause request, a notice or a wait of
  // the chat (a plan or questions, claude-hook.mjs) is pending for this slot.
  const postToolUse = [
    {
      matcher: '*',
      hooks: [{ type: 'command', command: `{ test -e "$TETHER_HOME/slots/$TETHER_SLOT_ID.pause-request.json" || test -e "$TETHER_HOME/slots/$TETHER_SLOT_ID.notices.jsonl" || { set -- "$TETHER_HOME/slots/$TETHER_SLOT_ID".ask.*.json; test -e "$1"; }; } && node "${script}" PostToolUse || true` }],
    },
    // A command sent to the background leaves a marker (claude-hook.mjs workStep). The shell reads the result and only
    // calls Node when it names a background task.
    { matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `i=$(cat); case "$i" in *'"backgroundTaskId"'*) printf %s "$i" | node "${script}" WorkStart;; esac` }] },
    // A background subagent stopped by TaskStop gets no SubagentStop: this removes its marker (claude-hook.mjs backgroundStep);
    // a background command stopped by it has its marker ended (workStep).
    { matcher: 'TaskStop', hooks: [{ type: 'command', command: `node "${script}" SubagentKill` }] },
    // A question or a plan answered in the terminal ends the hook that waited for its answer (claude-hook.mjs askStep).
    { matcher: ASKING_TOOLS, hooks: [{ type: 'command', command: `node "${script}" AskDone` }] },
  ]
  // The dialogs of AskUserQuestion and ExitPlanMode: the hook waits beside them for an answer from the chat (12 h; the dialog stays usable).
  const permissionRequest: object[] = [{ matcher: ASKING_TOOLS, hooks: [{ type: 'command', command: `node "${script}" Ask`, timeout: 43200 }] }]
  // Stop / Notification feed the attention badge (turn finished / waiting for the user); UserPromptSubmit marks the turn start.
  const settings: Record<string, unknown> = {
    hooks: {
      SessionStart: hook('SessionStart'),
      SessionEnd: hook('SessionEnd'),
      Stop: hook('Stop'),
      Notification: hook('Notification'),
      UserPromptSubmit: hook('UserPromptSubmit'),
      PostToolUse: postToolUse,
      PermissionRequest: permissionRequest,
      // A subagent's life (background ones keep the agent "working" after its Stop; see claude-hook.mjs backgroundStep).
      SubagentStart: hook('SubagentStart'),
      SubagentStop: hook('SubagentStop'),
    },
  }
  // Setting `agents.claude.denyPermissionPrompts` (default on): in bypass mode, tether answers every permission card with a refusal, so no pane waits on a person.
  if (denyPermissionPrompts) permissionRequest.push({ matcher: '*', hooks: [{ type: 'command', command: `node "${script}" PermissionRequest` }] })
  // Model (loud when it is Fable), effort and cwd. Left out (null) only by callers that want hooks alone.
  if (statusLinePath !== null) settings.statusLine = { type: 'command', command: [`node "${statusLinePath.replace(/\\/g, '/')}"`, ...statusArgs].join(' ') }
  return settings
}

/** Contents of the injected settings files, per path: a pure function of this module's location, built once. */
const settingsContent = new Map<string, string>()

/**
 * Makes sure the injected settings file exists with the right content (the executor writes it, atomic: temp + rename) and
 * returns its path: <home>/<name>-settings.json, always with our status line. `--settings` wins over the user's own
 * statusLine, so claude-statusline.mjs chains the user's command after ours (see there).
 */
export async function ensureSettingsFileOf(spec: Pick<ClaudeLikeSpec, 'name' | 'configDir' | 'projectDirName'>, home: string, exec: Executor = agentExecutor(), denyPermissionPrompts = true): Promise<string> {
  const file = join(home, `${spec.name}-settings.json`)
  const key = `${file}|${denyPermissionPrompts}`
  let content = settingsContent.get(key)
  if (content === undefined) {
    content = JSON.stringify(hookSettings(defaultHookPath(), defaultStatusLinePath(), denyPermissionPrompts, statusLineArgs(spec)), null, 2) + '\n'
    settingsContent.set(key, content)
  }
  return exec.run('ensureSettingsFile', [file, content])
}

/** `env` with the directory of an absolute `command` prepended to PATH (when missing), keeping every other entry. */
export function withCommandDirOnPath(env: Record<string, string>, command: string, platform: NodeJS.Platform = process.platform): void {
  const P = platform === 'win32' ? path.win32 : path.posix
  if (!P.isAbsolute(command)) return
  const dir = P.dirname(command)
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  const entries = (env[key] ?? '').split(P.delimiter).filter(Boolean)
  if (entries.includes(dir)) return
  env[key] = [dir, ...entries].join(P.delimiter)
}

/** process.env without any CLAUDE* variable but the `keep` ones (E0 finding 1: inherited ones make Claude skip the transcript). */
export function stripClaudeEnv(source: NodeJS.ProcessEnv = process.env, keep?: RegExp): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue
    if (/^claude/i.test(k) && !keep?.test(k)) continue
    out[k] = v
  }
  return out
}

/** Args that make Claude pick the session itself; `--session-id` is refused next to them (unless forking). */
const PICKS_SESSION = new Set(['-c', '--continue', '-r', '--resume'])

/**
 * Claude's options that REQUIRE a value: the next arg is that value whatever it looks like. An option with an optional value
 * needs no entry (Claude never takes an arg that starts with '-' for it), nor do the later values of a variadic one.
 * An option missing here counts as one without a value.
 */
const TAKES_VALUE = new Set([
  '--add-dir', '--advisor', '--agent', '--agent-color', '--agent-id', '--agent-name', '--agent-type', '--agents',
  '--allowedTools', '--allowed-tools', '--append-subagent-system-prompt', '--append-subagent-system-prompt-file',
  '--append-system-prompt', '--append-system-prompt-file', '--autocompact', '--betas', '--channels',
  '--dangerously-load-development-channels', '--debug-file', '--disallowedTools', '--disallowed-tools', '--effort',
  '--environment', '--fallback-model', '--file', '--input-format', '--json-schema', '--managed-settings',
  '--max-budget-usd', '--max-thinking-tokens', '--max-turns', '--mcp-config', '--model', '--name', '--output-format',
  '--parent-session-id', '--permission-mode', '--permission-prompt-tool', '--permission-prompts',
  '--plan-mode-instructions', '--plugin-dir', '--plugin-dir-no-mcp', '--plugin-url', '--prefill',
  '--remote-control-session-name-prefix', '--resume-drops-turn', '--resume-session-at', '--rewind-files', '--sdk-url',
  '--session-began-as-copy', '--setting-sources', '--settings', '--system-prompt', '--system-prompt-file',
  '--system-prompt-snapshot', '--task-budget', '--team-name', '--teammate-mode', '--thinking', '--thinking-display',
  '--tools', '--workload',
])

/**
 * `args` without the options that choose a session, nor their values. On a resume tether chooses it: a repeated `--resume`
 * takes its last value, so the `--resume <base> --fork-session` a slot was created with would fork the base again at every
 * resume and leave the slot's conversation behind. The args are read as Claude reads them (commander): the value of
 * another option, and everything from `--` on, stay as they are.
 */
export function withoutSessionChoice(args: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') return [...out, ...args.slice(i)]
    const next = args[i + 1]
    const optionalValue = next !== undefined && !next.startsWith('-')
    if (a === '--resume') {
      if (optionalValue) i++
    } else if (a === '--session-id') {
      i++
    } else if (a === '--continue' || a === '--fork-session' || /^--(resume|continue|session-id|fork-session)=/.test(a)) {
      continue
    } else if (/^-[^-]/.test(a)) {
      // Short options: the ones without a value may come together (`-pc`), and a value may be glued to its option (`-r<id>`).
      let kept = '-'
      let j = 1
      for (; j < a.length && 'cphv'.includes(a[j]!); j++) if (a[j] !== 'c') kept += a[j]
      if (a[j] !== 'r') kept += a.slice(j)
      if (kept !== '-') out.push(kept)
      if (j !== a.length - 1) continue // nothing left, or a glued value
      if (a[j] === 'r' && optionalValue) i++
      else if (a[j] === 'n' && next !== undefined) { out.push(next); i++ } // -n, --name <name>
    } else {
      out.push(a)
      if (TAKES_VALUE.has(a) && next !== undefined) { out.push(next); i++ }
    }
  }
  return out
}

/** The first arg of a Claude-like plan after the command's own prefix: everything the plan adds starts here. */
export const SETTINGS_FLAG = '--settings'

function planOf(spec: ClaudeLikeSpec): (input: PlanInput) => Promise<LaunchPlan> {
  return async (input) => {
    const { slot, home, resume, extraArgs, profile } = input
    const cwd = await canonicalDir(resume ? resume.cwd : slot.cwd)
    const ex = input.exec ?? agentExecutor()
    const settings = await ensureSettingsFileOf(spec, home, ex, input.denyPermissionPrompts !== false)
    const args = [SETTINGS_FLAG, settings]
    // The agent's own args (ProfileLaunch.lead) go right after the command, before everything else: a wrapper command
    // (`hands launch claude ... --`) must see them first. Then the profile args (the baseline), the slot's own args, then
    // this launch's: a repeated option takes its last value.
    const leadCount = profile?.lead ?? 0
    const lead = (profile?.args ?? []).slice(0, leadCount)
    const own = [...(profile?.args ?? []).slice(leadCount), ...slot.args, ...extraArgs]
    if (resume) args.push('--resume', resume.sessionId)
    else if (!own.some((a) => PICKS_SESSION.has(a))) args.push('--session-id', randomUUID())
    // Over the whole list, as Claude reads it; the slot's stored args stay, and a first open still uses them all.
    args.push(...(resume ? withoutSessionChoice(own) : own))
    const env = withColorSupport(stripClaudeEnv(process.env, spec.envKeep))
    // Every Bash call starts back in the pane's folder: an agent's `cd` never moves the pane's origin (tether keys on it).
    // Before the profile's env, so a profile can still turn it off.
    env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR = '1' // a variable name, not a secret: secret-guard:allow
    // The profile's env goes on AFTER the CLAUDE* strip: an explicit config dir (a second account) must reach the CLI.
    Object.assign(env, profile?.env ?? {})
    const chosen = spec.configDir.chosen?.()
    if (chosen && !env[spec.configDir.env]) env[spec.configDir.env] = chosen
    env[ENV_SLOT] = slot.slotId
    env[ENV_AGENT] = spec.name
    env[ENV_HOME] = home
    const { command, prefix } = await spec.resolve(env, ex)
    withCommandDirOnPath(env, command)
    const head = [...prefix, ...lead]
    return {
      command,
      args: head.length ? [...head, ...args] : args,
      // Only with the agent's own args: the tether's leading flags then go after them (and after the resolved prefix).
      ...(lead.length ? { lead: head.length } : {}),
      // Canonical even for slots/bindings recorded before the fix (a lower-case drive letter would hide
      // the project's sessions from Claude's /resume picker).
      cwd,
      env,
    }
  }
}

// ---- reading the CLI's files ----

/** A fixed `path` first; then the slot's config variable (its profile env), the folder the person chose, ours; the default is `<home>/<dir>` (`dir` itself when absolute). */
export function configDirOf(dir: ClaudeLikeSpec['configDir'], opts?: LookupOptions): string {
  return dir.path || opts?.env?.[dir.env] || dir.chosen?.() || process.env[dir.env] || (isAbsolute(dir.dir) ? dir.dir : join(homedir(), dir.dir))
}

/** Claude's project folder name for a cwd: every non-alphanumeric character becomes '-'. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Test seams for the async lookup. */
export interface AsyncLookupDeps {
  /** false = only the direct path (the projects-dir scan is skipped). Default true. */
  scan?: boolean
  readdir?: (dir: string) => Promise<string[]>
}

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false)

/** Path of the session's transcript under `configDir`, or undefined when it is not on disk. Never stalls the event loop on the ~hundreds of project dirs. */
export async function findTranscriptIn(configDir: string, binding: Pick<Binding, 'sessionId' | 'cwd'>, deps: AsyncLookupDeps = {}): Promise<string | undefined> {
  if (!/^[A-Za-z0-9-]+$/.test(binding.sessionId)) return undefined
  const projects = join(configDir, 'projects')
  const file = `${binding.sessionId}.jsonl`
  const direct = join(projects, encodeProjectDir(binding.cwd), file)
  if (await exists(direct)) return direct
  if (deps.scan === false) return undefined
  let dirs: string[]
  try { dirs = await (deps.readdir ?? readdir)(projects) } catch { return undefined }
  for (const d of dirs) {
    const candidate = join(projects, d, file)
    if (await exists(candidate)) return candidate
  }
  return undefined
}

export function titleOf(line: string): string | undefined {
  if (!line.includes('"custom-title"')) return undefined
  try {
    const obj: unknown = JSON.parse(line)
    if (obj && typeof obj === 'object' && (obj as { type?: unknown }).type === 'custom-title') {
      const t = (obj as { customTitle?: unknown }).customTitle
      if (typeof t === 'string') return t
    }
  } catch { /* partial or foreign line */ }
  return undefined
}

export const CHUNK = 64 * 1024

/** The last {"type":"custom-title"} line of a transcript, read backwards in chunks (transcripts can be MBs). */
export async function lastCustomTitleAsync(file: string): Promise<string | undefined> {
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
        const t = titleOf(lines[i]!.trimEnd())
        if (t !== undefined) return t
      }
      end = start
    }
    return undefined
  } finally {
    await fh.close()
  }
}

export const TITLE_POLL_MS = 5_000
/** While the transcript is not found, the full projects-dir scan runs at most this often per watcher. */
export const FULL_SCAN_MS = 60_000

export interface WatchTitleDeps extends AsyncLookupDeps {
  now?: () => number
  fullScanMs?: number
}

/** How a title watcher finds the transcript, and the perf label of its timer. */
export interface TitleSource {
  find(binding: Binding, opts: LookupOptions | undefined, deps: AsyncLookupDeps): Promise<string | undefined>
  label: string
}

/**
 * A `/rename` lands in the transcript, not in the slot's jsonl, so the title is polled: one stat per tick,
 * and the transcript is only re-read when its size changed (a session without a title would otherwise be
 * read back to its first line every tick). The transcript may not exist yet at the first ticks.
 * Everything is async (the daemon shares its loop with terminal echo): the resolved path is cached, a miss
 * re-checks only the direct path each tick and does the full scan at most once per FULL_SCAN_MS, and a tick
 * is skipped while the previous one is still running.
 */
export function watchTitleFrom(source: TitleSource, binding: Binding, onTitle: (title: string) => void, intervalMs: number, opts: LookupOptions | undefined, deps: WatchTitleDeps = {}): () => void {
  const now = deps.now ?? Date.now
  const fullScanMs = deps.fullScanMs ?? FULL_SCAN_MS
  let lastSize = -1
  let lastTitle: string | undefined
  let cached: string | undefined
  let lastScanAt = -Infinity
  let running = false
  let stopped = false
  const tick = async (): Promise<void> => {
    if (running || stopped) return
    running = true
    try {
      let file = cached
      let size: number | undefined
      if (file) {
        try { size = (await stat(file)).size } catch { cached = undefined; file = undefined }
      }
      if (!file) {
        const scan = now() - lastScanAt >= fullScanMs
        file = await source.find(binding, opts, { scan, readdir: deps.readdir })
        if (scan) lastScanAt = now()
        if (!file) return
        try { size = (await stat(file)).size } catch { return }
        cached = file
        lastSize = -1 // a new file: never compare against the old one's size
      }
      if (size === lastSize) return
      lastSize = size!
      let t: string | undefined
      try { t = await lastCustomTitleAsync(file) } catch { return }
      if (!stopped && t !== undefined && t !== lastTitle) {
        lastTitle = t
        onTitle(t)
      }
    } finally {
      running = false
    }
  }
  const timer = setInterval(perf.wrap(source.label, () => { void tick() }), intervalMs)
  timer.unref()
  void tick()
  return () => { stopped = true; clearInterval(timer) }
}

/** The transcript lookup of one Claude-like CLI (its config folder). */
export function transcriptSource(spec: Pick<ClaudeLikeSpec, 'name' | 'configDir'>): TitleSource {
  return { find: (binding, opts, deps) => findTranscriptIn(configDirOf(spec.configDir, opts), binding, deps), label: `title:${spec.name}` }
}

/** The current title in a transcript (undefined without one, or when it cannot be read). */
export async function titleOfTranscript(file: string | undefined): Promise<string | undefined> {
  if (!file) return undefined
  try { return await lastCustomTitleAsync(file) } catch { return undefined }
}

/** The adapter of one Claude-like CLI. */
export function claudeLikeAdapter(spec: ClaudeLikeSpec): AgentAdapter {
  const source = transcriptSource(spec)
  return {
    name: spec.name,
    resumes: true,
    plan: planOf(spec),
    async sessionExists(binding, opts) {
      return (await source.find(binding, opts, {})) !== undefined
    },
    async title(binding, opts) {
      return titleOfTranscript(await source.find(binding, opts, {}))
    },
    watchTitle(binding, onTitle, intervalMs = TITLE_POLL_MS, opts) {
      return watchTitleFrom(source, binding, onTitle, intervalMs, opts)
    },
    // Every Claude-like CLI writes Claude Code's projects jsonl: one format, one reader.
    async transcript(binding, opts) {
      const file = await source.find(binding, opts, {})
      return file ? { file, format: 'claude' } : undefined
    },
  }
}

// ---- the data of the agent contribution (claude-like-agent.ts) ----

const RESUME_REASON = 'o tether escolhe a sessão que o slot retoma'
const FORK_REASON = 'bifurcar é uma ação por retomada, não uma propriedade do perfil (o slot perderia a sessão a cada reinício)'

/** The args every Claude-like CLI leaves to the tether. */
export const CLAUDE_RESERVED_ARGS: Readonly<Record<string, string>> = {
  '--resume': RESUME_REASON,
  '-r': RESUME_REASON,
  '--continue': RESUME_REASON,
  '-c': RESUME_REASON,
  '--session-id': 'o tether gera o id de cada sessão nova',
  '--settings': 'o tether injeta as configurações com os hooks que registram a sessão',
  '--fork-session': FORK_REASON,
}

/** The development channels' flag, as `channel` and `channelPlan` put it. */
export const DEV_CHANNELS_FLAG = '--dangerously-load-development-channels'

/** The start dialog of that flag (Claude Code 2.1.322), option 1 already selected. */
export const DEV_CHANNELS_CONFIRM: ChannelConfirm = {
  screen: [
    'WARNING: Loading development channels',
    '--dangerously-load-development-channels is for local channel development only.',
    '❯ 1. I am using this for local development',
    '2. Exit',
    'Enter to confirm',
  ],
  keys: '\r',
}
