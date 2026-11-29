// A photo of a browser tab, seen from afar (RR6, fio-spec 21): the numbers the four ends agree on (the PWA, the portal,
// tetherd and the app), the strict bodies of the two ops, the shape of the app's answer, and the few facts of a JPEG the
// portal checks on the bytes themselves. Pure: no node:*, no DOM.
//
// The path, in one paragraph. The device asks `peek.browser.shot {deskId, paneId}` (a read of the scope `peek:browser`).
// The portal sends tetherd the ONE pair `regency/shot` with those two ids and `person` (ShotRequest); tetherd confers the pane on its own map (a browser
// tab of that desk, awake) and hands it to the app over the Regency's bridge of acts (the same claim and answer, `act.take` and
// `act.done`); the app's browser captures the page as it is drawn, only if it is live (it never wakes a tab to capture it),
// as a JPEG of at most SHOT_LONG_SIDE_PX on its longer side and SHOT_MAX_BYTES; the answer carries the image and nothing
// else of the page. The portal keeps the image in memory only, for SHOT_KEEP_MS, and gives it to the device in chunks of
// SHOT_CHUNK_BYTES: the first with the answer, the rest by `peek.browser.part {shot, offset}`.
import { fromB64url, type Bytes } from './bytes.ts'
import { FILE_CHUNK_BYTES } from './files.ts'

/** The Regency's request the portal sends (ext `regency`) and the event tetherd emits to the app. */
export const SHOT_REQUEST = 'shot'
export const SHOT_EVENT = 'shot'

/** The longer side of the photo, in pixels: a page is never sent larger than this. */
export const SHOT_LONG_SIDE_PX = 1280
/** The JPEG quality of the first try (0..100). */
export const SHOT_QUALITY = 60
/** The hard ceiling of one photo, in bytes: over it the app tries smaller, and past its last try refuses (`too-large`). */
export const SHOT_MAX_BYTES = 400 * 1024
/**
 * The tries of the app, in order: the first that fits SHOT_MAX_BYTES goes. A page of text lands at 60-120 KB on the first;
 * a page full of photos may need the smaller ones.
 */
export const SHOT_TRIES: readonly { readonly long: number; readonly quality: number }[] = [
  { long: SHOT_LONG_SIDE_PX, quality: SHOT_QUALITY },
  { long: SHOT_LONG_SIDE_PX, quality: 45 },
  { long: 960, quality: 45 },
  { long: 720, quality: 40 },
]
/** Characters of the base64url of the largest photo (unpadded): a longer string is refused before it is decoded. */
export const SHOT_B64_MAX = Math.ceil((SHOT_MAX_BYTES * 4) / 3)
/** Bytes of one chunk to the device: the files' own (one frame always, src/remote/files.ts). */
export const SHOT_CHUNK_BYTES = FILE_CHUNK_BYTES

/** One device asks a photo at most this often, and at most SHOTS_PER_MIN in a sliding minute. */
export const SHOT_GAP_MS = 2_000
export const SHOTS_PER_MIN = 30
/** The PWA asks a new photo by itself this often while the screen is open and visible. */
export const SHOT_REFRESH_MS = 3_000
/** The portal keeps a device's last photo this long for its chunks (memory only), then lets it go. */
export const SHOT_KEEP_MS = 30_000
/** How long tetherd waits for the app's answer once the app claimed the photo (shorter than the portal's read, 10 s). */
export const SHOT_BRIDGE_MS = 6_000

/** A browser tab's pane id (extensions/browser/manifest.ts WEB_PANE_PREFIX; test/unit/remote.peek-browser.test.ts keeps them equal). */
export const BROWSER_PANE_PREFIX = 'web:'
export const isBrowserPane = (paneId: string): boolean => paneId.startsWith(BROWSER_PANE_PREFIX) && paneId.length > BROWSER_PANE_PREFIX.length

/** An id as the app and tetherd make them (the same form src/remote/app-acts.ts takes). */
const ID_RE = /^[\w.:-]{1,64}$/
/** The id of a photo the portal keeps: 16 hex digits, random. */
export const SHOT_ID_RE = /^[0-9a-f]{16}$/
const B64URL_RE = /^[A-Za-z0-9_-]+$/

export type ShotRefusal = 'bad-request'

/** `peek.browser.shot {deskId, paneId}`: the tab with the desk the device saw it in. */
export function peekShotArgs(body: Readonly<Record<string, unknown>>): { deskId: string; paneId: string } | ShotRefusal {
  const { deskId, paneId } = body
  if (typeof deskId !== 'string' || !ID_RE.test(deskId) || typeof paneId !== 'string' || !ID_RE.test(paneId)) return 'bad-request'
  return isBrowserPane(paneId) ? { deskId, paneId } : 'bad-request'
}

/**
 * What the portal sends tetherd (`regency/shot`): the tab, and `person` = the device holds the scope `peek:browser:person`.
 * The device never says it: the portal sets it from the device's scopes. Only the app knows whether the tab is the person's
 * own (the "Você" tab); it refuses that one with `no-scope` unless `person` is exactly `true` (absent is a refusal).
 */
export interface ShotRequest { deskId: string; paneId: string; person: boolean }

/** The portal's request as tetherd takes it: exactly `deskId`, `paneId` and a boolean `person`, nothing else. */
export function shotRequestArgs(v: unknown): ShotRequest | ShotRefusal {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  if (Object.keys(o).some((k) => k !== 'deskId' && k !== 'paneId' && k !== 'person') || typeof o.person !== 'boolean') return 'bad-request'
  const a = peekShotArgs(o)
  return typeof a === 'string' ? a : { ...a, person: o.person }
}

/** `peek.browser.part {shot, offset}`: one chunk of the photo `shot`, from `offset` (a multiple of the chunk, never 0: that one came with the answer). */
export function peekPartArgs(body: Readonly<Record<string, unknown>>): { shot: string; offset: number } | ShotRefusal {
  const { shot, offset } = body
  if (typeof shot !== 'string' || !SHOT_ID_RE.test(shot)) return 'bad-request'
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < SHOT_CHUNK_BYTES || offset >= SHOT_MAX_BYTES || offset % SHOT_CHUNK_BYTES !== 0) return 'bad-request'
  return { shot, offset }
}

/**
 * The refusals of a photo, by code. `no-app`: the app is not open on the machine. `unknown-desk`/`unknown-pane`: that tab is
 * not in that desk now. `not-shown`: the tab is not live on the machine (hibernated, never opened since the app started, its
 * desk asleep, the browser stopped): capturing it would mean waking it, and a photo never does. `cannot`: not a browser tab.
 * `busy`: a photo of that tab is already on its way. `slow-down`: the device's rate. `too-large`: no try fit the ceiling.
 * `no-answer`: the app claimed it and did not answer in time. `unknown-shot`: the photo of a chunk is gone (a newer one came,
 * or it was kept too long). `no-scope`: the person's own tab, and the device lacks `peek:browser:person` (ShotRequest).
 */
export const SHOT_CODES = ['no-app', 'unknown-desk', 'unknown-pane', 'not-shown', 'cannot', 'busy', 'slow-down', 'too-large', 'no-answer', 'refused', 'unknown-shot', 'no-scope'] as const
export type ShotCode = (typeof SHOT_CODES)[number]
export const isShotCode = (v: unknown): v is ShotCode => typeof v === 'string' && (SHOT_CODES as readonly string[]).includes(v)
/** The codes the app may answer with; any other is `refused`. */
export const SHOT_APP_CODES: readonly ShotCode[] = ['unknown-pane', 'not-shown', 'cannot', 'too-large', 'refused', 'no-scope']

// ---- the image itself ----------------------------------------------------------------------------------------------

/** A JPEG starts with SOI and a marker. */
export const isJpeg = (b: Uint8Array): boolean => b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff

/**
 * The size a JPEG says it is, from its frame header (SOF0..SOF15 but DHT, JPG and DAC), walking the markers; undefined for
 * bytes that are not a JPEG one can read so. The portal takes the size from here, never from what the app said.
 */
export function jpegSize(b: Uint8Array): { width: number; height: number } | undefined {
  if (!isJpeg(b)) return undefined
  let i = 2
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return undefined
    const m = b[i + 1]!
    // Fill bytes, and the markers that stand alone (RSTn, TEM).
    if (m === 0xff) { i++; continue }
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue }
    if (m === 0xd9 || m === 0xda) return undefined
    const len = (b[i + 2]! << 8) | b[i + 3]!
    if (len < 2) return undefined
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 9 > b.length) return undefined
      const height = (b[i + 5]! << 8) | b[i + 6]!
      const width = (b[i + 7]! << 8) | b[i + 8]!
      return width > 0 && height > 0 ? { width, height } : undefined
    }
    i += 2 + len
  }
  return undefined
}

/** The size of a page of `width`×`height` fitted inside `long` on its longer side (never enlarged). */
export function fitLong(width: number, height: number, long: number): { width: number; height: number } {
  const big = Math.max(width, height)
  if (big <= long) return { width, height }
  const k = long / big
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) }
}

/** A photo as tetherd and the portal take it from the app: a JPEG within the ceiling and the size it says of itself. */
export interface Shot { jpeg: Bytes; width: number; height: number }

/**
 * The app's answer (`act.done` of a photo), by the allow list: `jpeg` is base64url, decoded strictly, a JPEG by its bytes,
 * within SHOT_MAX_BYTES, whose own header says a size within SHOT_LONG_SIDE_PX. Anything else of the answer is dropped;
 * an answer that fails any of it is `refused`, a photo over the ceiling `too-large`.
 */
export function shotOf(v: unknown): Shot | 'refused' | 'too-large' {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const s = o.jpeg
  if (typeof s !== 'string' || s === '' || !B64URL_RE.test(s)) return 'refused'
  if (s.length > SHOT_B64_MAX) return 'too-large'
  let jpeg: Bytes
  try { jpeg = fromB64url(s) } catch { return 'refused' }
  if (jpeg.length > SHOT_MAX_BYTES) return 'too-large'
  const size = jpegSize(jpeg)
  if (!size || size.width > SHOT_LONG_SIDE_PX || size.height > SHOT_LONG_SIDE_PX) return 'refused'
  return { jpeg, ...size }
}

/** The event tetherd emits to the app: one ask, the tab, and until when it may be claimed (epoch ms). */
// `person` is optional here only until tetherd hands it on (ShotRequest); the app treats it absent as false.
export interface ShotEvent { ask: string; shot: { deskId: string; paneId: string; person?: boolean }; until: number }
/** The app's answer: the photo, or a code. */
export type ShotDoneArgs = { ask: string; ok: true; jpeg: string } | { ask: string; ok: false; code: string }
