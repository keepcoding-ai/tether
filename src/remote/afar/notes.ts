// The family `notes` of the screen afar: the notes, the bell, the drawers and the Bancada. ./kinds.ts says what a family is, ./house.ts is the one to read as a
// model; the portal's half is src/remoted/afar/notes.ts, the device's remote/web/src/afar/notes.ts. The lines this family already
// has in ../scopes.ts serve it as they are; a line made for it is added here, named `notes.…`, its codes from 0x0c00 on (RANGE_SCOPES).
import type { EvtLine, OpRule } from '../scopes.ts'
import { all, never, op, type Asks } from './kinds.ts'

/** The scopes a line of this family may ask. */
export const NOTES_SCOPES = ['items', 'items:write', 'attention'] as const

export const NOTES_CODES = {} as const
export const NOTES_LINES = {} as const satisfies { readonly [K in keyof typeof NOTES_CODES]: OpRule }
export const NOTES_EVT = {} as const satisfies Record<string, EvtLine>
/** What the portal may send tetherd for these lines (src/remoted/reach.ts): the types of the pipe, their fields, the extension pairs. */
export const NOTES_PIPE = {} as const
export const NOTES_ARGS = {} as const
export const NOTES_READS = {} as const
export const NOTES_WRITES = {} as const
export const NOTES_RESULTS = {} as const satisfies { readonly [K in keyof typeof NOTES_CODES]: (src: never) => unknown }
export const NOTES_EVENTS = {} as const

export const NOTES_ASKS: Asks = {
  // The note's present lines (../scopes.ts), by the pane's id; their change is the thin `items.changed`.
  'ext note/list': op('notes.list'),
  'ext note/read': op('notes.read'),
  'ext note/write': op('notes.write'),
  'ext note/saved': never('only the app on the PC says it saved a file'),
  'ext-event note/note': op('notes.read'),
  ...all('ipc', 'note:htmlGone note:htmlKey note:htmlLoaded note:htmlReport', never('the HTML preview is the machine\'s')),
  'ipc quick-open:end': never('a file or a folder of the machine'),
}
