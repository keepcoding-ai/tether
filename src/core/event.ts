// Contracts shared by the core, the agent adapters and the CLI.
// One event = one JSON line in <home>/slots/<slotId>.jsonl (append-only).

/** An agent in the registry (src/agents/registry.ts): 'claude', 'soul' or an extension's. Never 'shell'. */
export type AgentName = string

/**
 * What happened to the slot's session:
 * - start:  a session became the active one of the slot (new, resume, continue, clear, compact, fork, branch, new...)
 * - rename: the active session got a title (id unchanged)
 * - end:    the agent said the session ended (unreliable on kill; liveness comes from the PID, not from this)
 */
export type EventKind = 'start' | 'rename' | 'end'

/** Exactly how to reopen a session: run `<agent> ...args` in `cwd`, with `env` added. */
export interface ResumeRecipe {
  cwd: string
  args: string[]
  env?: Record<string, string>
}

export interface TetherEvent {
  v: 1
  /** ISO timestamp. */
  ts: string
  slotId: string
  agent: AgentName
  kind: EventKind
  /** The agent's own word for why (claude: startup|resume|clear|compact|fork, reason on end; soul: startup|resume|continue|new|clear|branch|fork|rename|end). */
  source: string
  sessionId: string
  title?: string
  cwd?: string
  /** Present on `start`: how to resume this session later. */
  resume?: ResumeRecipe
  /** The agent's raw payload, kept for debugging. */
  raw?: unknown
}

/** Who created a slot. `person`: the user (the app, the CLI, the portal). `agent`: through the agent door, by a command it ran in the app, or a CLI call that names a known agent slot. */
export interface SlotCreator {
  kind: 'person' | 'agent'
  /** Agent: the extension that created it (door), 'cli', or 'app' (a command of the app). */
  ext?: string
  /** Agent: the slot the agent runs in, when known; a being's id. */
  slotId?: string
  /** Agent: its name when it was created. */
  name?: string
}

/** The slot's identity, written once at creation: <home>/slots/<slotId>.json */
export interface SlotMeta {
  v: 1
  slotId: string
  name?: string
  /** 'shell' = plain shell slot (no session, never emits events). */
  agent: AgentName | 'shell'
  /** Folder the slot was created in. The binding's cwd wins once there is one. */
  cwd: string
  /** Extra agent args given at creation (e.g. soul's -a/-H). Kept for new sessions of this slot. */
  args: string[]
  createdAt: string
  /** The launch profile (core/profile.ts) applied, as it is now, on every start. Absent on slots created without one. */
  profileId?: string
  /** Snapshot of the profile's launch args/env from its last run: used when the profile no longer exists. */
  profileArgs?: string[]
  profileEnv?: Record<string, string>
  /**
   * This slot's own args in place of the profile's (the chooser's "só desta vez"): they REPLACE the profile's launch args
   * (for a shell, the executable included); the profile's env and engine still apply. Never written to the profile.
   */
  launchArgs?: string[]
  /**
   * The installed version the current (or last) run was launched from, written by tetherd at launch: its folder stays
   * while the pane lives (update/cleanup.ts). Absent: not a versioned install, or a run from before the field existed.
   */
  bornVersion?: string
  /** ISO time the last run ended (written by tetherd on exit, cleared on launch). */
  endedAt?: string
  /** Agent door: the extension that created the slot and the agent slot it acted for (mirrored in SlotState). */
  createdBy?: { ext: string; slotId?: string }
  /** Who made this slot: the person, or an agent (its extension, slot and name when known). Absent on slots from before the field existed: never backfilled. */
  creator?: SlotCreator
  /**
   * A shell: the agents that typed in it or started it since the person last did (their slot ids), so what one left running there
   * keeps acting as that agent (daemon/server.ts actorOf). Kept by tetherd. Absent: none.
   */
  usedByAgents?: string[]
  /** ISO time the person last typed into this slot (keys from a person's client; never agent sends nor output). Written at most once a minute. Absent: never recorded. */
  lastPersonInputAt?: string
  /** The first thing submitted to the slot (Enter), as one trimmed line of at most 120 characters. Never set on shell slots (what is typed there may be a secret). Absent: nothing submitted yet, a shell, or the slot predates the field. */
  conversationStart?: string
  /** Whether anything was ever submitted to the slot: false at creation, true at the first submission. Absent on slots from before the field existed. */
  hadConversation?: boolean
  /**
   * The slot came by sync from a machine where it had a conversation, which did not travel. Set at import, gone at the
   * first submission here. It travels on as `hadConversation` when this machine exports the slot.
   */
  conversationElsewhere?: true
  /** Agent door: a terminal pane is asked for in this desk; written before `create` answers, cleared by a desk map that shows the slot. */
  paneRequest?: { deskId: string }
  /** The desk the slot was born on (id and name then): set at creation when the request names a desk, else at the first desk map that shows the slot. Never changed; absent on older slots (never backfilled). */
  originDesk?: { id: string; name: string }
  /** Born with no desk named: the first desk map that shows the slot records `originDesk` and clears this. Absent on older slots. */
  originPending?: true
  /** Agent door: the pane is in an agent's hands (`ext` says so, `by` is the holder's slotId). Absent: with the user. */
  held?: { ext: string; by: string }
  /** Agent door: the slotId this slot's attention is rerouted to. */
  attentionTo?: string
  /**
   * The slot's lifecycle intent, kept by tetherd (see SlotWant). Absent: a slot from before the field existed, never
   * relaunched at boot.
   */
  want?: SlotWant
  /** Boot relaunches in a row that did not prove healthy (crash-loop guard); cleared by a healthy run or a manual start. */
  bootTries?: number
  /** The extensions' options for this slot, given at creation (core/slot-ext.ts), e.g. `{ computer: { serve: true } }`. */
  ext?: Record<string, Record<string, unknown>>
  /** The emblem the person put on the agent: an id of the app's emblem library (layout.json `emblems`). Absent: none. */
  emblem?: string
  /** The hue the person chose for the agent (HSL, integer 0..359). Absent: the one derived from the slot id (agentHue). */
  hue?: number
  /** Ids of the labels on the pane (catalog: layout.json `labels`; unknown ids are ignored). `[]`: cleared, so sync clears it elsewhere too. Absent: never set. */
  labels?: string[]
}

/**
 * What the slot should be doing, whatever process runs it now:
 * - run:       running; tetherd relaunches it at boot when it is not up
 * - asleep:    hibernated; only an explicit start wakes it
 * - suspended: stopped to save resources; comes back when used
 * - ended:     the user (or the owner, through the door) ended it
 */
export type SlotWant = 'run' | 'asleep' | 'suspended' | 'ended'

/** Who is running the slot right now: <home>/slots/<slotId>.run.json (written by the launcher). */
export interface RunInfo {
  /** The tether launcher process. */
  pid: number
  /** The agent process (child of the launcher). */
  agentPid?: number
  /** Process start time as reported by the OS, to tell a reused PID apart. */
  startedAt: string
  /** The agent's own start time (tetherd records it so a later tetherd can prove an orphan is this very process). */
  agentStartedAt?: string
  /** Who wrote it: tetherd (pid = the daemon) or absent = a CLI `--here` launcher. Only tetherd's own runs are ever reaped. */
  by?: 'tetherd'
}

/** The slot's current session, derived from its events. */
export interface Binding {
  slotId: string
  agent: AgentName
  sessionId: string
  cwd: string
  resume?: ResumeRecipe
  title?: string
  /** ts of the `start` event that made this the active session. */
  since: string
  /** true when it came from an agent event; false when inferred (never resume an unconfirmed binding silently). */
  confirmed: boolean
  /** The last event seen for this session was `end`. */
  ended: boolean
}
