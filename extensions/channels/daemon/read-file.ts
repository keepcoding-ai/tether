// The content of one file of a speech, for who cannot open the channel's folder (`channels attachment`). The path comes from the
// record and is not trusted: only a regular file directly inside that channel's own `files` folder is opened, with every link
// resolved, and what was checked is what is read. What a file is comes from its bytes, never from its name.
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { baseName, isSecretName, mimeOf, type LineFile } from '../attachments.ts'

/**
 * The largest image handed over. The way to the client has no limit of its own below 20 MB, but the base64 and the message
 * around it are built as whole strings in tetherd's loop, which serves every pane meanwhile.
 */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024
/** The most bytes of one page of raw bytes: in base64 the answer carries it twice (the structured result and its text). */
export const BYTES_PAGE_MAX = 1024 * 1024
/** The most characters (UTF-16 units) of one page of text. */
export const TEXT_PAGE_CHARS = 50_000
/** What a page of text can take in UTF-8, with a byte order mark and the start of one character more. */
const PAGE_BYTES = TEXT_PAGE_CHARS * 3 + 6

export type FileContent =
  | { kind: 'image'; size: number; type: string; bytes: Buffer }
  | { kind: 'image-too-large'; size: number; type: string }
  /** `from` and `next` are places in the file, in bytes, always at the start of a character. */
  | { kind: 'text'; size: number; type: string; text: string; from: number; next?: number }
  | { kind: 'other'; size: number; type: string }
  /** A page of the file as it is, whatever it holds. */
  | { kind: 'bytes'; size: number; type: string; bytes: Buffer; from: number; next?: number }
export type ReadRefusal = 'outside' | 'secret-file' | 'not-found' | 'bad-from' | 'changed'
export type ReadOutcome = { ok: true; content: FileContent } | { ok: false; error: ReadRefusal }

/** The type of an image by its first bytes: the four that a model reads. */
export function imageTypeOf(head: Buffer): string | undefined {
  const ascii = (from: number, to: number): string => head.toString('latin1', from, to)
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  return undefined
}

const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** The file with its links resolved, when it is one of the channel's own. */
async function ownFile(filesDir: string, path: string): Promise<{ ok: true; real: string; ino: number } | { ok: false; error: ReadRefusal }> {
  const dir = resolve(filesDir)
  // By the text first: a path of another machine is never asked of the disk.
  if (!samePath(dirname(resolve(path)), dir)) return { ok: false, error: 'outside' }
  try {
    // `<channels>/<id>/files`: neither of the last two may be a link to somewhere else.
    const channels = await realpath(dirname(dirname(dir)))
    const own = join(channels, basename(dirname(dir)), basename(dir))
    const real = await realpath(path)
    if (!samePath(await realpath(dir), own) || !samePath(dirname(real), own)) return { ok: false, error: 'outside' }
    if (isSecretName(basename(real))) return { ok: false, error: 'secret-file' }
    const st = await lstat(real)
    if (!st.isFile() || st.nlink !== 1) return { ok: false, error: 'outside' }
    return { ok: true, real, ino: st.ino }
  } catch { return { ok: false, error: 'not-found' } }
}

/** `length` bytes from `at`, or fewer where the file ends. */
async function bytesAt(file: FileHandle, at: number, length: number): Promise<Buffer> {
  const out = Buffer.alloc(length)
  let n = 0
  while (n < length) {
    const { bytesRead } = await file.read(out, n, length - n, at + n)
    if (bytesRead === 0) break
    n += bytesRead
  }
  return out.subarray(0, n)
}

/** The page of text that starts at `from`; undefined when what is there is not text. */
async function textPage(file: FileHandle, size: number, from: number): Promise<{ text: string; from: number; next?: number } | undefined> {
  let bytes = await bytesAt(file, from, Math.min(PAGE_BYTES, size - from))
  // A `from` in the middle of a character goes on at the next one.
  let skip = 0
  while (from > 0 && skip < 3 && skip < bytes.length && (bytes[skip]! & 0xc0) === 0x80) skip++
  bytes = bytes.subarray(skip)
  const start = from + skip
  const toEnd = start + bytes.length >= size
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: !toEnd }) } catch { return undefined }
  if (text.includes('\0')) return undefined
  if (text.length > TEXT_PAGE_CHARS) {
    const last = text.charCodeAt(TEXT_PAGE_CHARS - 1)
    text = text.slice(0, last >= 0xd800 && last <= 0xdbff ? TEXT_PAGE_CHARS - 1 : TEXT_PAGE_CHARS)
  }
  const next = start + Buffer.byteLength(text)
  return { text: start === 0 ? text.replace(/^\ufeff/, '') : text, from: start, ...(next < size ? { next } : {}) }
}

/** The content of `file`, a file recorded in a line of the channel whose folder of files is `filesDir`. With `raw`, a page of its bytes. */
export async function readLineFile(filesDir: string, file: LineFile, from = 0, raw = false): Promise<ReadOutcome> {
  if (isSecretName(file.name) || isSecretName(baseName(file.path))) return { ok: false, error: 'secret-file' }
  const own = await ownFile(filesDir, file.path)
  if (!own.ok) return own
  let handle: FileHandle
  try { handle = await open(own.real, 'r') } catch { return { ok: false, error: 'not-found' } }
  try {
    const st = await handle.stat()
    if (!st.isFile() || st.ino !== own.ino) return { ok: false, error: 'changed' }
    const { size } = st
    const head = await bytesAt(handle, 0, Math.min(16, size))
    const image = imageTypeOf(head)
    const named = mimeOf(file.name)
    const pdf = head.toString('latin1', 0, 5) === '%PDF-'
    if (raw) {
      if (from > size) return { ok: false, error: 'bad-from' }
      // The name may promise an image the bytes are not.
      const type = image ?? (pdf ? 'application/pdf' : named.startsWith('image/') ? 'application/octet-stream' : named)
      const bytes = await bytesAt(handle, from, Math.min(BYTES_PAGE_MAX, size - from))
      const next = from + bytes.length
      return { ok: true, content: { kind: 'bytes', size, type, bytes, from, ...(next < size ? { next } : {}) } }
    }
    if (image) {
      if (size > IMAGE_MAX_BYTES) return { ok: true, content: { kind: 'image-too-large', size, type: image } }
      return { ok: true, content: { kind: 'image', size, type: image, bytes: await bytesAt(handle, 0, size) } }
    }
    // A PDF may be plain ASCII from end to end, and is no text to read.
    if (pdf) return { ok: true, content: { kind: 'other', size, type: 'application/pdf' } }
    if (from > size) return { ok: false, error: 'bad-from' }
    const page = await textPage(handle, size, from)
    // The name may promise an image the bytes are not.
    if (!page) return { ok: true, content: { kind: 'other', size, type: /^(image|text)\//.test(named) ? 'application/octet-stream' : named } }
    return { ok: true, content: { kind: 'text', size, type: /^(text\/|application\/json$|image\/svg)/.test(named) ? named : 'text/plain', ...page } }
  } catch { return { ok: false, error: 'not-found' } } finally { await handle.close().catch(() => undefined) }
}
