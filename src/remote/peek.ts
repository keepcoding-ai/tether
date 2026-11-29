// Peeking at a terminal from afar (RR6 6.2, fio-spec 19): the numbers of the flow the two ends agree on, the strict bodies
// of the three ops, the frame a device acknowledges with, and the cut of the first screen. The portal
// (src/remoted/terminal.ts) and the PWA read the same file. Pure: no node:*, no DOM.
//
// The flow, in one paragraph. `peek.terminal.open` gives a stream; the house then writes, on that stream and in this order,
// the event `peek.terminal.screen` with `reset` (forget what you drew: a new screen follows), the tail of the pane's ring and
// the live output, as BIN frames of raw UTF-8 (a character may be split between two frames: decode as a stream). The house
// never has more than PEEK_WINDOW_BYTES written and not acknowledged; the device acknowledges what it DREW with a BIN on the
// same stream whose payload is the total of bytes drawn since the open (`encodePeekAck`). A device that does not draw
// gets no more bytes; what piles up at the house past its ceiling is dropped, and once the device draws again the house
// sends a new `screen` with `reset` and the ring as it is then. Keys go by `peek.terminal.input`, a REQ, numbered.
import { fail, u32, type Bytes } from './bytes.ts'

/** Bytes of terminal output the house may have written on one stream and not yet acknowledged by the device. */
export const PEEK_WINDOW_BYTES = 128 * 1024
/** The most terminal output one BIN frame carries. */
export const PEEK_FRAME_MAX_BYTES = 16 * 1024
/** A device acknowledges at least every this many bytes drawn, and within PEEK_ACK_AFTER_MS of drawing any it did not acknowledge. */
export const PEEK_ACK_EVERY_BYTES = 32 * 1024
export const PEEK_ACK_AFTER_MS = 250
/** The tail of the pane's ring a screen starts from, in bytes of UTF-8. */
export const PEEK_RING_MAX_BYTES = 128 * 1024
/** The most one `peek.terminal.input` carries, in bytes of UTF-8 (a longer paste goes as several, in order). */
export const PEEK_INPUT_MAX_BYTES = 4096
/** The numbers of the keys of one terminal session start at 1 and never pass this. */
export const PEEK_SEQ_MAX = 0x7fff_ffff

/** Why the house closed a stream (the event `peek.terminal.closed`). */
export const PEEK_CLOSED_WHY = [
  'locked', // the session locked (by the person or by idleness): unlock and open again
  'scope', // the device lost the scope of peeking
  'ended', // the pane's process ended, or the pane was forgotten
  'stalled', // the device stopped drawing for too long with output waiting for it
  'replaced', // the same terminal session was opened again (another tab, a reconnection)
  'gone', // tetherd no longer answers for the pane
  'protocol', // an acknowledgement that cannot be true
] as const
export type PeekClosedWhy = (typeof PEEK_CLOSED_WHY)[number]

/** A slot's id as tetherd makes them (the same form src/remote/manage.ts takes). */
const SLOT_ID_RE = /^[\w.:-]{1,64}$/
const isStream = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 0xffff_ffff

export type PeekRefusal = 'bad-request' | 'too-long'

/** `peek.terminal.open { slotId }`. The terminal session's id is the request's own actId (see src/remoted/terminal.ts). */
export function peekOpenArgs(body: Readonly<Record<string, unknown>>): { slotId: string } | PeekRefusal {
  const slotId = body.slotId
  // A process's key is never a slot's: that stream is opened by `peek.proc.open` only.
  return typeof slotId === 'string' && SLOT_ID_RE.test(slotId) && procNameOf(slotId) === undefined ? { slotId } : 'bad-request'
}

// ---- a process's record, read only (RR6 6.4, fio-spec 20) ----------------------------------------------------------------
// The record of a background process (tetherd's `proc-attach`: the run's scrollback, then its output as it comes) travels as
// a stream of the very same flow: same window, same acknowledgements, same ceilings, same closings. The portal tells the two
// sources apart by the key a stream watches: a slot's id (eight hex digits) or `proc:<name>`. A process has no keys to take:
// `peek.terminal.input` on such a stream is refused, and no op of the process's source types.

/** A process's name as tetherd makes them (src/daemon/procs.ts PROC_NAME_RE; test/unit/remote.peek.test.ts keeps the two equal). */
export const PEEK_PROC_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const PROC_KEY_PREFIX = 'proc:'
/** The key a process's stream watches (never a slot's id: those are hex). */
export const procKey = (name: string): string => `${PROC_KEY_PREFIX}${name}`
/** The name inside a process's key, or undefined for a slot's id. */
export const procNameOf = (key: string): string | undefined => (key.startsWith(PROC_KEY_PREFIX) ? key.slice(PROC_KEY_PREFIX.length) : undefined)

/** `peek.proc.open { name }`. The terminal session's id is the request's own actId, as in `peek.terminal.open`. */
export function peekProcOpenArgs(body: Readonly<Record<string, unknown>>): { name: string } | PeekRefusal {
  const name = body.name
  return typeof name === 'string' && PEEK_PROC_NAME_RE.test(name) ? { name } : 'bad-request'
}

// ---- an agent's last answer, read only (RR6 6.4) ---------------------------------------------------------------------

/** The request of the `for-agents` extension this read is (extensions/for-agents/daemon/verbs.ts), and the pair the portal sends. */
export const LAST_ANSWER_REQUEST = 'last-answer'
/** The most characters of an answer a device is given; past it the body says `cut`. */
export const LAST_ANSWER_MAX_CHARS = 8000

/** `peek.agent.last-answer { slotId }`. */
export function peekLastAnswerArgs(body: Readonly<Record<string, unknown>>): { slotId: string } | PeekRefusal {
  return peekOpenArgs(body)
}

/** `peek.terminal.close { stream }`. */
export function peekCloseArgs(body: Readonly<Record<string, unknown>>): { stream: number } | PeekRefusal {
  return isStream(body.stream) ? { stream: body.stream } : 'bad-request'
}

const utf8Length = (s: string): number => new TextEncoder().encode(s).length
/** A string with a surrogate that has no pair: it has no UTF-8 of its own (an encoder would write U+FFFD in its place). */
function loneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0xd800 || c > 0xdfff) continue
    const next = s.charCodeAt(i + 1)
    if (c > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) return true
    i++
  }
  return false
}

// ---- the size the relay sees of the keys -----------------------------------------------------------------------------
// The record pads every plaintext to a step (content.ts paddedSize: 64, 128, 256, ...), so the relay sees the step of each
// `peek.terminal.input`, never its exact size. Below 128 that step would still tell one key from a short batch (a password
// sent at once by the device's "Senha" button): the device fills the body with `pad` so that every message whose keys fit
// lands on the step of PEEK_INPUT_FLOOR_BYTES; past it, the steps of the record hold. The house checks `pad` for its type
// and ceiling and drops it: it reaches neither the pipe, the log, the audit, the ceiling of `data` nor the keys' byte bucket.
// Residue, written: the relay still sees how many messages of keys go and when, so keys typed one by one on a keyboard
// still show their count.

/** The step every `peek.terminal.input` whose keys fit is padded to, in bytes of the record's plaintext. */
export const PEEK_INPUT_FLOOR_BYTES = 128
/** The longest `pad` the house takes (enough to reach the floor from the smallest body). */
export const PEEK_INPUT_PAD_MAX = 64
/** The one character a device pads with. */
const PAD_CHAR = '.'
/**
 * What the plaintext of a `peek.terminal.input` holds besides its JSON body: the record's header (type and length, 5), the
 * REQ's header (reqId, op, flags: 7) and the actId (16) every message of keys carries (content.ts padPlaintext, encodeReq).
 */
const INPUT_PLAINTEXT_OVERHEAD = 5 + 7 + 16
/** `,"pad":""`: what the field adds to the JSON besides its characters. */
const PAD_FIELD_BYTES = 9

/**
 * The body of `peek.terminal.input` as a device sends it (JSON): `pad` makes its record's plaintext exactly
 * PEEK_INPUT_FLOOR_BYTES when the keys fit; a body that already fills the floor, or passes it, goes without `pad`.
 */
export function peekInputBody(stream: number, seq: number, data: string): { stream: number; seq: number; data: string; pad?: string } {
  const body = { stream, seq, data }
  const fill = PEEK_INPUT_FLOOR_BYTES - INPUT_PLAINTEXT_OVERHEAD - utf8Length(JSON.stringify(body)) - PAD_FIELD_BYTES
  return fill >= 0 && fill <= PEEK_INPUT_PAD_MAX ? { ...body, pad: PAD_CHAR.repeat(fill) } : body
}

/**
 * `peek.terminal.input { stream, seq, data, pad? }`: the keys as the terminal takes them (text and control characters alike:
 * the person's Enter, Ctrl+C and arrows are keys), 1 to PEEK_INPUT_MAX_BYTES of UTF-8, numbered from 1 in the terminal
 * session. `bytes` is what the audit counts; the keys themselves go nowhere but the pipe. `pad` (peekInputBody) is checked
 * and dropped: it is not returned.
 */
export function peekInputArgs(body: Readonly<Record<string, unknown>>): { stream: number; seq: number; data: string; bytes: number } | PeekRefusal {
  const { stream, seq, data, pad } = body
  if (pad !== undefined && (typeof pad !== 'string' || pad.length > PEEK_INPUT_PAD_MAX)) return 'bad-request'
  if (!isStream(stream) || typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1 || seq > PEEK_SEQ_MAX) return 'bad-request'
  if (typeof data !== 'string' || data === '' || loneSurrogate(data)) return 'bad-request'
  if (data.length > PEEK_INPUT_MAX_BYTES) return 'too-long'
  const bytes = utf8Length(data)
  return bytes > PEEK_INPUT_MAX_BYTES ? 'too-long' : { stream, seq, data, bytes }
}

/** The payload of a device's BIN on a stream: the total of bytes it drew since the open, modulo 2^32. */
export const encodePeekAck = (drawn: number): Bytes => u32(drawn >>> 0)

/** The total an acknowledgement carries, or undefined when the payload is not one (exactly four bytes). */
export function decodePeekAck(payload: Uint8Array): number | undefined {
  if (payload.length !== 4) return undefined
  return ((payload[0]! << 24) | (payload[1]! << 16) | (payload[2]! << 8) | payload[3]!) >>> 0
}

/** How far into a cut tail the start of a line or of an escape sequence is looked for. */
const ALIGN_SCAN_BYTES = 4096

/**
 * The tail of a pane's ring as a screen starts from it: at most `max` bytes of UTF-8, cut from the END. When something was
 * cut, the tail starts on a character (never in the middle of one) and, as far as the first ALIGN_SCAN_BYTES allow, right
 * after a line feed or on an ESC, so the terminal that draws it does not begin inside an escape sequence and print its
 * rest as text. With neither in reach it starts on the character: a best effort, as the ring's own cut is.
 */
export function ringTail(ring: string, max: number = PEEK_RING_MAX_BYTES): Bytes {
  if (max <= 0) fail('malformed', 'ring tail of no bytes')
  // A tail of `max` units has at least `max` bytes, so nothing the byte cut would keep is lost here.
  let text = ring.length > max ? ring.slice(-max) : ring
  let cut = text.length < ring.length
  // The unit cut may leave the second half of a pair at the start: it would encode as U+FFFD.
  const first = text.charCodeAt(0)
  if (cut && first >= 0xdc00 && first <= 0xdfff) text = text.slice(1)
  let bytes: Uint8Array = new TextEncoder().encode(text)
  if (bytes.length > max) {
    let i = bytes.length - max
    while (i < bytes.length && (bytes[i]! & 0xc0) === 0x80) i++
    bytes = bytes.subarray(i)
    cut = true
  }
  if (cut) {
    const scan = Math.min(bytes.length, ALIGN_SCAN_BYTES)
    for (let i = 0; i < scan; i++) {
      if (bytes[i] === 0x0a) { bytes = bytes.subarray(i + 1); break }
      if (bytes[i] === 0x1b) { bytes = bytes.subarray(i); break }
    }
  }
  return new Uint8Array(bytes) as Bytes
}
