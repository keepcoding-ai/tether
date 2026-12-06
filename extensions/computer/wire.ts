// The names of the control's events and requests on the pipe (daemon.ts serves them; the renderer hears and asks them).
// Pure, so the renderer's bundle takes them without the daemon's modules.
//   events  `state`  ComputerState (control.ts): the switch, the person's hands, who holds the turn; at every change;
//           `action` ComputerLastAction: the last action of one slot, at every tool call;
//   requests `status` → ComputerStatus (the state plus the last action of each slot); `pause` / `resume` → ComputerState;
//           `log` { slotId, offset?, limit? } → LogPage (journal.ts), most recent first;
//           `export` { slotId, name? } → ExportAnswer: writes the slot's session as one HTML page (journal.ts exportSession);
//           `setServe` { slotId, on } → { on }: writes the slot's own `ext.computer.serve` (the person's switch of the tab menu; holds from the next start);
//           `shot` { slotId, name } → { mime: 'image/jpeg', base64 } | null: a thumbnail named in a log entry's `shots`.
// The lifecycle of the sessions (sessions.ts, app/shared/resource-life.ts), for the person's interface:
//   event   `resources` ResourceCounts: active, closed and reserved sessions, when they change;
//   requests `resources` → ResourceCounts; `sessions` { slotId?, reserved? } → ComputerSession[] (one slot's visible ones, or
//           the reserve); `restore` { id } → { restored: boolean }; `empty` { ids? } → { emptied: string[] } (for good).

export const EVENT_STATE = 'state'
export const EVENT_ACTION = 'action'
export const REQUEST_STATUS = 'status'
export const REQUEST_PAUSE = 'pause'
export const REQUEST_RESUME = 'resume'
export const REQUEST_LOG = 'log'
export const REQUEST_SHOT = 'shot'
export const REQUEST_EXPORT = 'export'
export const REQUEST_SET_SERVE = 'setServe'
export const EVENT_RESOURCES = 'resources'
export const REQUEST_RESOURCES = 'resources'
export const REQUEST_SESSIONS = 'sessions'
export const REQUEST_RESTORE = 'restore'
export const REQUEST_EMPTY = 'empty'

/** The answer of `shot`. */
export interface ShotAnswer { mime: 'image/jpeg'; base64: string }

/** The answer of `export`: where the page was written. */
export interface ExportAnswer { path: string; entries: number; shots: number }
