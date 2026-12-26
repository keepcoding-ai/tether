// The names both halves of `agents hibernate`, `agents suspend`, `agents wake`, `agents close` (a pane with no process) and `agents move` share (daemon/verbs/hibernate.ts asks, renderer/sleep.ts
// answers). Pure: it imports nothing, so the renderer bundle never pulls the daemon's code.

/** The events the daemon emits to every client (ext `for-agents`): hibernate a pane, hibernate a desk, wake a desk. */
export const HIBERNATE_EVENT = 'hibernate'
export const HIBERNATE_DESK_EVENT = 'hibernate-desk'
export const WAKE_DESK_EVENT = 'wake-desk'
/** Suspend a pane (the same suspension the sweep does: it comes back on use). */
export const SUSPEND_EVENT = 'suspend'
/** Close a pane with no process (a note, a preview, a channel's tab). */
export const CLOSE_PANE_EVENT = 'close-pane'
/** Move a pane to another desk. */
export const MOVE_PANE_EVENT = 'move-pane'
/**
 * Create an agent desk for an agent (`agents give-desk`): the app makes it as the person's "Dar uma mesa" does (empty, closed,
 * "Mesa de <agent>", marked agent) and answers `created` with its id in `desk`. The daemon writes the owner.
 */
export const CREATE_AGENT_DESK_EVENT = 'create-agent-desk'
/** Rename a desk (`desks rename`): answered `renamed` or `no-desk`. */
export const RENAME_DESK_EVENT = 'rename-desk'
/** Close a desk with its panes (`desks close`): answered as the app's quiet close says (`closed`, `in-view`, `last-desk`, `unsaved`, `refused`, `no-desk`). */
export const CLOSE_DESK_EVENT = 'close-desk'
/** Change the labels of a pane (`agents label`): the catalog lives in layout.json, which only the app writes. */
export const LABEL_PANE_EVENT = 'label-pane'
/** The request the app answers every one of them with. */
export const HIBERNATED_REQUEST = 'hibernated'
/** The request by which the app's half says it hears the events above, on each connection; with `away`, that it stopped (what it was asked already it still answers). */
export const READY_REQUEST = 'sleep-ready'
/** `page`: names the page it runs in, so that a reloaded one is told from the one before. */
export interface ReadyArgs { page: string; away?: true }
/** The state of an act that broke off in the app: whether any of it was done is not known. */
export const FAILED_STATE = 'failed'
/**
 * The person's "Retomar" of an agent desk (renderer/agent-desk.ts asks, daemon/agent-desks.ts does it): the suspended panes
 * `{ panes }` start again, each resuming its session. The renderer cannot start a slot; the daemon's `slots.awake` does.
 */
export const RESUME_PANES_REQUEST = 'resume-panes'
export interface ResumePanesArgs { panes: string[] }
/** A pane or a desk given by an agent that ran the app's command (renderer/gestures.ts asks, daemon/give-by-command.ts does it): only with a call under way. */
export const GIVE_REQUEST = 'give'
export interface GiveArgs { kind: 'pane' | 'desk'; id: string; to: string }
/** The other gestures of an agent that ran the app's command, asked and done in the same places. `all`: pause and resume, of the owner `id` everywhere. */
export const GESTURE_REQUEST = 'gesture'
export const GESTURES = ['take', 'return', 'revoke', 'keep', 'pause', 'resume'] as const
export type Gesture = (typeof GESTURES)[number]
/** The gestures on the hand: all but taking the pane or the desk from its owner. */
export type HandGesture = Exclude<Gesture, 'revoke'>
export interface GestureArgs { do: Gesture; kind: 'pane' | 'desk'; id: string; all?: true }

/** A pane: put to sleep, asleep already, or no pane of that slot in the window. */
export type SleepAnswer = 'asleep' | 'already' | 'no-pane'
/** Suspending a pane: suspended, suspended already, no pane of that slot in the window, or `cannot` (a shell, a hibernated pane, an agent that cannot resume in place). */
export type SuspendAnswer = 'suspended' | 'already' | 'no-pane' | 'cannot'
/** Closing a pane with no process: closed, no such pane in the window, or `unsaved` (what is typed in it could not be saved: it stays open). */
export type CloseAnswer = 'closed' | 'no-pane' | 'unsaved'
/**
 * Moving a pane: moved, already in the desk, not in the desk it should leave, no such desk, the desk sleeps, the pane lives in
 * another pane's pad, what is typed in it could not be saved, or the move failed (in these it stays where it was).
 */
export type MoveAnswer = 'moved' | 'already' | 'no-pane' | 'no-desk' | 'desk-asleep' | 'in-pad' | 'unsaved' | 'cannot'
/** Labelling a pane: done, no such pane in the window, an icon the library lacks, too many labels, or `cannot` (the arrangement is not loaded yet, or the write failed). */
export type LabelAnswer = 'labeled' | 'no-pane' | 'bad-icon' | 'too-many' | 'cannot'
/**
 * A desk: `asleep` (the desk and its panes sleep), `partial` (the panes slept, the desk stays awake because some were
 * spared), `already`, `last-desk` (the last awake desk never sleeps), `in-view` (the person is looking at it), `no-desk`.
 */
export type DeskSleepAnswer = 'asleep' | 'partial' | 'already' | 'last-desk' | 'in-view' | 'no-desk'
/** Waking a desk: `woke` (the panes its sleep put down start again), `already` (none to wake), `no-desk`. */
export type DeskWakeAnswer = 'woke' | 'already' | 'no-desk'

export const SLEEP_STATES: readonly string[] = ['asleep', 'already', 'no-pane', 'partial', 'last-desk', 'in-view', 'no-desk', 'woke', 'suspended', 'cannot', 'closed', 'unsaved', 'moved', 'desk-asleep', 'in-pad', 'created', 'labeled', 'bad-icon', 'too-many', 'renamed', 'refused', FAILED_STATE]

export interface HibernateEvent { ask: string; pane: string }
export type SuspendEvent = HibernateEvent
export type ClosePaneEvent = HibernateEvent
/** `from`: the desk whose ownership was checked; the app refuses when the pane is elsewhere by now. */
export interface MovePaneEvent { ask: string; pane: string; from: string; desk: string }
export interface LabelPaneEvent { ask: string; pane: string; add: string[]; remove: string[]; color?: string; icon?: string }
/** `spare`: panes of the desk the app leaves as they are (the owner's own, the ones with the person, the ones not the owner's). */
export interface DeskSleepEvent { ask: string; desk: string; spare: string[] }
/**
 * `agent`: the slot id of the agent the new desk is for (the app names the desk after it). `agentName`: its name, for a being,
 * which the app does not know. `name`: the desk's own name.
 */
export interface CreateAgentDeskEvent { ask: string; agent: string; agentName?: string; name?: string }
export interface RenameDeskEvent { ask: string; desk: string; name: string }
export interface CloseDeskEvent { ask: string; desk: string }
/** `desk`: the id of the desk the app created (`create-agent-desk`). */
export interface HibernatedArgs { ask: string; state: string; panes?: string[]; desk?: string }
