// The names of the control's events and requests on the pipe (daemon.ts serves them; the renderer hears and asks them).
// Pure, so the renderer's bundle takes them without the daemon's modules.
//   events  `state`  ComputerState (control.ts): the switch, the person's hands, who holds the turn; at every change;
//           `action` ComputerLastAction: the last action of one slot, at every tool call;
//   requests `status` → ComputerStatus (the state plus the last action of each slot); `pause` / `resume` → ComputerState;
//           `log` { slotId, offset?, limit? } → LogPage (journal.ts), most recent first;
//           `export` { slotId, name? } → ExportAnswer: writes the slot's session as one HTML page (journal.ts exportSession);
//           `shot` { slotId, name } → { mime: 'image/jpeg', base64 } | null: a thumbnail named in a log entry's `shots`.
export const EVENT_STATE = 'state'
export const EVENT_ACTION = 'action'
export const REQUEST_STATUS = 'status'
export const REQUEST_PAUSE = 'pause'
export const REQUEST_RESUME = 'resume'
export const REQUEST_LOG = 'log'
export const REQUEST_SHOT = 'shot'
export const REQUEST_EXPORT = 'export'

/** The answer of `shot`. */
export interface ShotAnswer { mime: 'image/jpeg'; base64: string }

/** The answer of `export`: where the page was written. */
export interface ExportAnswer { path: string; entries: number; shots: number }
