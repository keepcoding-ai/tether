// Claude Code adapter: `claude` is the Claude-like factory (claude-like.ts) with Claude Code's own data: the `claude`
// executable (PATH, known install dirs, the login shell), CLAUDE_CONFIG_DIR or ~/.claude, every CLAUDE* variable stripped.
// The helpers keep their names here: tests, tools and the doctor read them from this module.
import type { Binding } from '../core/event.ts'
import type { Executor } from '../exec/executor.ts'
import { agentExecutor, plainEnv } from './agent-exec.ts'
import { editedCommand, editedConfigDir } from './original-edits.ts'
import {
  claudeLikeAdapter, configDirOf, ensureSettingsFileOf, findTranscriptIn, stripClaudeEnv, titleOfTranscript, transcriptSource, watchTitleFrom,
  type AsyncLookupDeps, type ClaudeLikeSpec, type WatchTitleDeps,
} from './claude-like.ts'
import type { AgentAdapter, LookupOptions } from './types.ts'

export {
  CHUNK, encodeProjectDir, FULL_SCAN_MS, hookSettings, lastCustomTitleAsync, TITLE_POLL_MS, titleOf, withCommandDirOnPath, withoutSessionChoice,
  type AsyncLookupDeps, type WatchTitleDeps,
} from './claude-like.ts'

/**
 * Finds the `claude` executable so it can be spawned without a shell: the command the person set for Claude in the profile
 * manager (original-edits.ts), else PATH, known install dirs, the user's login shell (a `bash -lic` that can take seconds, so
 * the executor runs it). Falls back to the bare name. See ops-agents.ts.
 */
export function resolveClaudeCommand(env: Record<string, string | undefined> = process.env, exec: Executor = agentExecutor()): Promise<string> {
  const edited = editedCommand('claude')
  if (edited) return Promise.resolve(edited)
  return exec.run('resolveClaude', [plainEnv(env)])
}

/** Claude Code's data for the Claude-like factory. */
export const CLAUDE: ClaudeLikeSpec = {
  name: 'claude',
  label: 'Claude',
  configDir: { env: 'CLAUDE_CONFIG_DIR', dir: '.claude', chosen: () => editedConfigDir('claude') },
  projectDirName: '.claude',
  resolve: async (env, exec) => ({ command: await resolveClaudeCommand(env, exec), prefix: [] }),
}

/**
 * Makes sure the injected settings file exists with the right content (the executor writes it, atomic: temp + rename) and
 * returns its path: <home>/claude-settings.json, always with our status line.
 */
export function ensureSettingsFile(home: string, exec: Executor = agentExecutor(), denyPermissionPrompts = true): Promise<string> {
  return ensureSettingsFileOf(CLAUDE, home, exec, denyPermissionPrompts)
}

/** process.env without any CLAUDE* variable (E0 finding 1: inherited ones make Claude skip the transcript). */
export function cleanEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return stripClaudeEnv(source)
}

/** The slot's CLAUDE_CONFIG_DIR (its profile env) wins over ours; the default is ~/.claude. */
export function claudeConfigDir(opts?: LookupOptions): string {
  return configDirOf(CLAUDE.configDir, opts)
}

/** Path of the session's transcript, or undefined when it is not on disk. Never stalls the event loop on the ~hundreds of project dirs. */
export function findTranscriptAsync(binding: Pick<Binding, 'sessionId' | 'cwd'>, opts?: LookupOptions, deps: AsyncLookupDeps = {}): Promise<string | undefined> {
  return findTranscriptIn(claudeConfigDir(opts), binding, deps)
}

/** The title watcher of a Claude session (claude-like.ts watchTitleFrom). */
export function watchTitleWith(binding: Binding, onTitle: (title: string) => void, intervalMs: number, opts: LookupOptions | undefined, deps: WatchTitleDeps = {}): () => void {
  return watchTitleFrom(transcriptSource(CLAUDE), binding, onTitle, intervalMs, opts, deps)
}

// The factory's own, spelled out here on findTranscriptAsync: both run on the daemon loop and must stay off the sync lookups.
async function sessionExists(binding: Binding, opts?: LookupOptions): Promise<boolean> {
  return (await findTranscriptAsync(binding, opts)) !== undefined
}

async function title(binding: Binding, opts?: LookupOptions): Promise<string | undefined> {
  return titleOfTranscript(await findTranscriptAsync(binding, opts))
}

export const claudeAdapter: AgentAdapter = { ...claudeLikeAdapter(CLAUDE), sessionExists, title }
