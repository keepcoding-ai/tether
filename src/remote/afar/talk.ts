// The family `talk` of the screen afar: the channels and the Direto. ./kinds.ts says what a family is, ./house.ts is the one to read as a
// model; the portal's half is src/remoted/afar/talk.ts, the device's remote/web/src/afar/talk.ts. The lines this family already
// has in ../scopes.ts serve it as they are; a line made for it is added here, named `talk.…`, its codes from 0x0a00 on (RANGE_SCOPES).
import type { EvtLine, OpRule } from '../scopes.ts'
import { all, pending, type Asks } from './kinds.ts'

/** The scopes a line of this family may ask. */
export const TALK_SCOPES = ['channels', 'direct', 'direct:write', 'manage:destructive'] as const

export const TALK_CODES = {} as const
export const TALK_LINES = {} as const satisfies { readonly [K in keyof typeof TALK_CODES]: OpRule }
export const TALK_EVT = {} as const satisfies Record<string, EvtLine>
/** What the portal may send tetherd for these lines (src/remoted/reach.ts): the types of the pipe, their fields, the extension pairs. */
export const TALK_PIPE = {} as const
export const TALK_ARGS = {} as const
export const TALK_READS = {} as const
export const TALK_WRITES = {} as const
export const TALK_RESULTS = {} as const satisfies { readonly [K in keyof typeof TALK_CODES]: (src: never) => unknown }
export const TALK_EVENTS = {} as const

export const TALK_ASKS: Asks = {
  ...all('ext', 'channels/list channels/history channels/members channels/asks channels/marks channels/pins', pending),
  ...all('ext', 'channels/say channels/seen channels/react channels/create channels/mute channels/unmute channels/vote channels/poll channels/poll-close channels/star channels/join channels/remove channels/rename channels/reopen channels/give channels/close', pending),
  ...all('ext', 'channels/round channels/quiet channels/deafen channels/undeafen channels/reserve channels/unreserve channels/share channels/edit channels/pin channels/unpin channels/interrupt channels/delete', pending),
  ...all('ext-event', 'channels/channel channels/line channels/reaction channels/read channels/seen channels/round channels/poll', pending),
  ...all('ext-event', 'channels/doing channels/reset channels/stale', pending),
  // The soul's own conversation, a Direto by another door.
  ...all('ext', 'soul/chat.open soul/chat.read soul/chat.resume soul/chat.close', pending),
  ...all('ext-event', 'soul/chat.lines soul/chat.view soul/chat.reset', pending),
  ...all('ext', 'for-agents/direct.open for-agents/direct.close for-agents/direct.read for-agents/direct.card for-agents/direct.controls for-agents/direct.send for-agents/direct.answer for-agents/direct.interrupt for-agents/direct.keys for-agents/direct.reply for-agents/direct.control', pending),
  ...all('ext-event', 'for-agents/direct.events for-agents/direct.card for-agents/direct.reset for-agents/direct.control', pending),
}
