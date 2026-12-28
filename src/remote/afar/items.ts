// The family `items` of the screen afar: the issues, the boards and the efforts. ./kinds.ts says what a family is, ./house.ts is the one to read as a
// model; the portal's half is src/remoted/afar/items.ts, the device's remote/web/src/afar/items.ts. The lines this family already
// has in ../scopes.ts serve it as they are; a line made for it is added here, named `items.…`, its codes from 0x0b00 on (RANGE_SCOPES).
import type { EvtLine, OpRule } from '../scopes.ts'
import { all, never, pending, type Asks } from './kinds.ts'

/** The scopes a line of this family may ask. */
export const ITEMS_SCOPES = ['items', 'items:write'] as const

export const ITEMS_CODES = {} as const
export const ITEMS_LINES = {} as const satisfies { readonly [K in keyof typeof ITEMS_CODES]: OpRule }
export const ITEMS_EVT = {} as const satisfies Record<string, EvtLine>
/** What the portal may send tetherd for these lines (src/remoted/reach.ts): the types of the pipe, their fields, the extension pairs. */
export const ITEMS_PIPE = {} as const
export const ITEMS_ARGS = {} as const
export const ITEMS_READS = {} as const
export const ITEMS_WRITES = {} as const
export const ITEMS_RESULTS = {} as const satisfies { readonly [K in keyof typeof ITEMS_CODES]: (src: never) => unknown }
export const ITEMS_EVENTS = {} as const

export const ITEMS_ASKS: Asks = {
  ...all('ext', 'issues/list issues/read issues/desk-owners issues/activity issues/link issues/workflow-list issues/workflow-uses', pending),
  ...all('ext', 'issues/resolve issues/approve issues/return issues/set issues/close issues/reopen issues/channel issues/item issues/ask issues/block issues/discuss issues/seen issues/vision-seen issues/vision-restore issues/desk issues/create issues/workflow issues/suspend issues/hibernate issues/resume issues/attach issues/detach', pending),
  ...all('ext-event', 'issues/issue issues/workflow issues/desk-owners', pending),
  ...all('ext', 'boards/list boards/read boards/issues boards/watch boards/unwatch boards/more boards/peek boards/handstate boards/set boards/act boards/choice boards/create boards/remove boards/hand boards/hands', pending),
  ...all('ext-event', 'boards/board boards/board-issue', pending),
  ...all('ext', 'efforts/list efforts/read efforts/labels efforts/code_many efforts/code efforts/activity', pending),
  ...all('ext', 'efforts/answer efforts/ask efforts/note efforts/set efforts/close efforts/create efforts/write efforts/reopen efforts/owner efforts/tag efforts/label efforts/unlabel efforts/edit_decision efforts/unanswer efforts/check efforts/rename_attachment efforts/attach', pending),
  ...all('ext-event', 'efforts/effort efforts/labels', pending),
  ...all('ext', 'efforts/path efforts/code_add efforts/code_set efforts/code_remove efforts/code_probe', never('a file or a folder of the machine')),
}
