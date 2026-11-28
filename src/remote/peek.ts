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
  return typeof slotId === 'string' && SLOT_ID_RE.test(slotId) ? { slotId } : 'bad-request'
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

/**
 * `peek.terminal.input { stream, seq, data }`: the keys as the terminal takes them (text and control characters alike: the
 * person's Enter, Ctrl+C and arrows are keys), 1 to PEEK_INPUT_MAX_BYTES of UTF-8, numbered from 1 in the terminal session.
 * `bytes` is what the audit counts; the keys themselves go nowhere but the pipe.
 */
export function peekInputArgs(body: Readonly<Record<string, unknown>>): { stream: number; seq: number; data: string; bytes: number } | PeekRefusal {
  const { stream, seq, data } = body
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
