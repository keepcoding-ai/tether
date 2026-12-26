// The names and shapes both halves of "step 17 of 21" share (daemon/work-clock.ts counts, the window shows). Pure: it imports
// nothing, so the renderer bundle never pulls the daemon's code. Nothing here carries a path, a title, a mark or a line of an output.

/** Asked by the app, with no argument: subscribes the connection and answers a `WorkSteps` with all that is known now. */
export const WORK_WATCH_REQUEST = 'work-watch'
/** Asked by the app with a `WorkSignsAsk`: when each running command of the pane last wrote, answered as `WorkSigns`. */
export const WORK_SIGNS_REQUEST = 'work-signs'
/**
 * A `WorkSteps` with only what changed. The remote portal hears it too, and drops it: it relays to the devices what this
 * extension names `direct.*` (src/remoted/house.ts), so this name must never begin with that.
 */
export const WORK_STEPS_EVENT = 'work-steps'

/** `signAt`: the last write of the output (ISO), as of the count. */
export interface WorkStepItem { slotId: string; id: string; done: number; total: number; signAt: string }
export interface WorkSteps { items: WorkStepItem[] }

export interface WorkSignsAsk { slot: string }
/** A command whose output could not be read is not in the list. */
export interface WorkSigns { items: { id: string; signAt: string }[] }
