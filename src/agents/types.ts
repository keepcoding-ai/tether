import type { AgentName, Binding, SlotMeta } from '../core/event.ts'
import type { ProfileLaunch } from '../core/profile.ts'
import type { Executor } from '../exec/executor.ts'

/** Where to look for the agent's own files (claude: the slot's CLAUDE_CONFIG_DIR comes from its profile env). */
export interface LookupOptions {
  env?: Record<string, string>
}

/** What the launcher runs: the full command, already decided by the adapter. */
export interface LaunchPlan {
  command: string
  args: string[]
  cwd: string
  /** The COMPLETE environment for the child (the adapter starts from process.env and cleans what it must). */
  env: Record<string, string>
  /** MCP server names already injected into this plan, name -> config file (bookkeeping for collision checks; absent until a declared injection). */
  mcpServers?: Record<string, string>
  /**
   * How many of `args`, from the first, belong to the command itself (the agent's own args, a wrapper's subcommand): the
   * tether's leading flags (channels, skills) go after them, never between the command and them. Absent = 0.
   */
  lead?: number
}

export interface PlanInput {
  slot: SlotMeta
  /** TETHER_HOME in use (goes to the child so the reporter writes to the same place). */
  home: string
  /** Resume this session; absent = start a new one. */
  resume?: Binding
  /** Args typed by the user for this launch only. */
  extraArgs: string[]
  /** The slot's launch profile (args before the slot's own, env on top of the adapter's cleaned env). */
  profile?: ProfileLaunch
  /** Setting `agents.claude.denyPermissionPrompts` (Claude only; it acts only in bypass mode); absent = on. */
  denyPermissionPrompts?: boolean
  /** Does the adapter's disk and process work (tetherd passes its own; absent = the process-wide one, see agent-exec.ts). */
  exec?: Executor
}

export interface AgentAdapter {
  name: AgentName
  /** The agent resumes a session by its id (`plan` honours `resume`): the slot may be restarted in place. Absent = false. */
  resumes?: boolean
  /** May be a promise (disk or process work off the loop); tetherd holds the slot's 'starting' seat while it waits. */
  plan(input: PlanInput): LaunchPlan | Promise<LaunchPlan>
  /** Does the agent still have this session? 'unknown' when it cannot be told locally (e.g. soul over -H). */
  sessionExists(binding: Binding, opts?: LookupOptions): Promise<boolean | 'unknown'>
  /** The session's current title, if the agent keeps one where we can read it. */
  title(binding: Binding, opts?: LookupOptions): Promise<string | undefined>
  /**
   * Follows the title while the session runs, for agents whose renames do not reach the slot's jsonl
   * (Claude writes them to the transcript). `onTitle` fires on every change; the returned function stops it.
   */
  watchTitle?(binding: Binding, onTitle: (title: string) => void, intervalMs?: number, opts?: LookupOptions): () => void
  /**
   * Where the session's conversation is on disk and in which format (the Direto's reader, direct-log.ts, picks its parser by
   * `format`: 'claude' for every Claude-like CLI, 'codex'). Undefined when it is not on disk (yet). Absent = not known.
   */
  transcript?(binding: Binding, opts?: LookupOptions): Promise<TranscriptRef | undefined>
}

/** A session's transcript file and its format (a key of direct-log.ts DIRECT_LOG_PARSERS when the Direto reads it). */
export interface TranscriptRef {
  file: string
  format: string
}

/** Env vars the launcher sets for every slot (adapters add their own). */
export const ENV_SLOT = 'TETHER_SLOT_ID'
export const ENV_HOME = 'TETHER_HOME'
/** The kind of agent in the pane (`claude`, `soul`…): each adapter sets its own name, so skills can tell their platform. */
export const ENV_AGENT = 'TETHER_AGENT'
