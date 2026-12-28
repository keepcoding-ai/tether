// A speech's files into the channel's folder (slice A1): the daemon checks every file again by the pure rules (the app's check
// is not trusted) and copies each one into <home>/channels/<id>/files/ under a safe name that never covers another one.
// The copy is the system's (copyFile with COPYFILE_EXCL): nothing of the file passes through this process's memory, and the
// exclusive flag makes the unique name race-free. Nothing here opens a file to read its content.
// A being may hand over the bytes instead of a path (`parseUploads`): they are written straight into the channel's folder.
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ATTACH_MAX_BYTES, ATTACH_MAX_PER_SAY, baseName, fileRefusal, isReservedName, mimeOf, numberedName, safeFileName, type FileRefusal, type FileSource, type LineFile } from '../attachments.ts'

export type { FileSource }

/** Names tried before a copy gives up (`x (2).png` … `x (999).png`). */
export const NAME_TRIES = 999

export type FilesOutcome = { ok: true; files: LineFile[] } | { ok: false; error: FileRefusal; file: string }

/** The disk the copier uses; tests give a fake one. */
export interface FilesDisk {
  stat(path: string): Promise<{ size: number; isFile: boolean; isDirectory: boolean } | undefined>
  mkdirp(path: string): Promise<void>
  /** Copies only when `to` does not exist; false when it does. */
  copyNew(from: string, to: string): Promise<boolean>
  rm(path: string): Promise<void>
  /** Writes `bytes` only when `to` does not exist, leaving nothing when it fails; false when it does exist. */
  writeNew?(bytes: Uint8Array, to: string): Promise<boolean>
  /** Marks a copy as come from another computer (the Internet zone), where the disk can carry the mark; never fails. */
  markFromAfar?(path: string): Promise<void>
}

/** The mark of origin Windows reads (Attachment Manager, SmartScreen): zone 3, the Internet. */
export const ZONE_IDENTIFIER = '[ZoneTransfer]\r\nZoneId=3\r\n'

const code = (e: unknown): string | undefined => (e as { code?: string } | undefined)?.code

export const nodeDisk: FilesDisk = {
  stat: async (p) => {
    try {
      const s = await stat(p)
      return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory() }
    } catch (e) {
      if (code(e) === 'ENOENT' || code(e) === 'ENOTDIR') return undefined
      throw e
    }
  },
  mkdirp: async (p) => { await mkdir(p, { recursive: true }) },
  copyNew: async (from, to) => {
    try {
      await copyFile(from, to, constants.COPYFILE_EXCL)
      return true
    } catch (e) {
      if (code(e) === 'EEXIST') return false
      throw e
    }
  },
  rm: async (p) => { await rm(p, { force: true }) },
  writeNew: async (bytes, to) => {
    try {
      await writeFile(to, bytes, { flag: 'wx' })
      return true
    } catch (e) {
      if (code(e) === 'EEXIST') return false
      await rm(to, { force: true }).catch(() => undefined)
      throw e
    }
  },
  // An alternate data stream: only on Windows, and only a disk that has streams (NTFS) takes it; elsewhere nothing is marked.
  markFromAfar: async (p) => {
    if (process.platform !== 'win32') return
    await writeFile(`${p}:Zone.Identifier`, ZONE_IDENTIFIER, { flag: 'w' }).catch(() => undefined)
  },
}

/** The sources as the request carries them: a list of `{ path, name? }`, at most ATTACH_MAX_PER_SAY, every path absolute. */
export function parseSources(v: unknown): FileSource[] | 'bad-request' | 'too-many' {
  if (v === undefined) return []
  if (!Array.isArray(v)) return 'bad-request'
  if (v.length > ATTACH_MAX_PER_SAY) return 'too-many'
  const out: FileSource[] = []
  for (const x of v) {
    if (!x || typeof x !== 'object') return 'bad-request'
    const { path, name } = x as { path?: unknown; name?: unknown }
    if (typeof path !== 'string' || path === '' || !isAbsolute(path)) return 'bad-request'
    if (name !== undefined && (typeof name !== 'string' || name === '')) return 'bad-request'
    out.push({ path, ...(typeof name === 'string' ? { name } : {}) })
  }
  return out
}

export type UploadsOutcome =
  | { ok: true; files: FileSource[] }
  | { ok: false; error: 'bad-request'; why: string }
  | { ok: false; error: 'secret-file' | 'too-large'; file: string; size?: number }

/** A name and nothing more: no folder, not `.` or `..`, no control character, no device name of Windows. */
const isPlainName = (name: string): boolean => !/[\\/\p{Cc}]/u.test(name) && !/^[. ]*$/.test(name) && !isReservedName(name)

/**
 * The uploads as a being sends them, a list of `{ name, base64 }`, decoded. All of them are good or none goes; a refusal never
 * repeats the content. The size is told from the length of the text, before anything is decoded.
 */
export function parseUploads(v: unknown): UploadsOutcome {
  const bad = (why: string): UploadsOutcome => ({ ok: false, error: 'bad-request', why })
  if (!Array.isArray(v)) return bad('uploads: esperava uma lista de { name, base64 }')
  const files: FileSource[] = []
  for (const [i, x] of v.entries()) {
    const { name, base64 } = (x ?? {}) as { name?: unknown; base64?: unknown }
    if (typeof name !== 'string' || !isPlainName(name)) return bad(`uploads[${i}].name: só o nome de um arquivo, sem pasta, sem caracteres de controle e sem nome reservado do Windows`)
    // Also the name it will have on disk: a trailing dot or an invisible character does not hide a secret.
    if ([name, safeFileName(name)].some((n) => fileRefusal({ name: n, size: 0 }) === 'secret-file')) return { ok: false, error: 'secret-file', file: name }
    if (typeof base64 !== 'string' || base64.length % 4 !== 0) return bad(`uploads[${i}].base64: não é base64`)
    const size = (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
    if (size > ATTACH_MAX_BYTES) return { ok: false, error: 'too-large', file: name, size }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return bad(`uploads[${i}].base64: não é base64`)
    files.push({ path: name, name, bytes: Buffer.from(base64, 'base64') })
  }
  return { ok: true, files }
}

/** The portal's staging folder inside a channel's `files` (src/remoted/files.ts UPLOAD_DIR) and the name of a whole upload there. */
export const REMOTE_UPLOAD_DIR = '.remote-upload'
const REMOTE_READY_RE = /^[0-9a-f]{32}-[0-3]-[0-9a-f]{8}\.ready$/

/**
 * Whether every source is a whole upload the portal wrote for THIS channel (RR4 B-1): once every link is resolved, a regular
 * file with one link, directly inside `<files>/.remote-upload/`, named `<act>-<i>-<dev8>.ready`. The portal is not trusted
 * (RR3 B-8): a `remote` that names any other path (a key, another channel's file) gets nothing copied.
 */
export async function onlyRemoteUploads(filesDir: string, sources: readonly FileSource[]): Promise<boolean> {
  let staging: string
  try { staging = await realpath(join(filesDir, REMOTE_UPLOAD_DIR)) } catch { return sources.length === 0 }
  if (staging !== join(await realpath(filesDir).catch(() => ''), REMOTE_UPLOAD_DIR)) return false
  for (const s of sources) {
    try {
      const real = await realpath(s.path)
      if (dirname(real) !== staging || !REMOTE_READY_RE.test(basename(real))) return false
      const st = await lstat(real)
      if (!st.isFile() || st.nlink !== 1) return false
    } catch { return false }
  }
  return true
}

/**
 * The sources of a being without the person's power: each must be, links resolved, inside one of `folders`. The answer names the
 * resolved file, so what was checked is what is copied, by the name it was given with. The first that is not comes back alone:
 * `out-of-reach` when the path leads out of them, whether anything is there or not; `not-found` only when it stays inside.
 */
export async function sourcesInside(folders: readonly string[], sources: readonly FileSource[]): Promise<{ ok: true; files: FileSource[] } | { ok: false; error: 'out-of-reach' | 'not-found'; file: string }> {
  const roots = (await Promise.all([...new Set(folders)].map((f) => realpath(f).catch(() => undefined)))).filter((f) => f !== undefined)
  const under = (root: string, path: string): boolean => { const rel = relative(root, path); return !isAbsolute(rel) && rel.split(/[\\/]/)[0] !== '..' }
  const inside = (real: string): boolean => roots.some((root) => under(root, real))
  const files: FileSource[] = []
  for (const s of sources) {
    const name = s.name ?? baseName(s.path)
    const path = resolve(s.path)
    // A network path is asked of the disk only when it is written inside one of the folders: asking reaches another computer.
    const askable = !/^[\\/]{2}/.test(path) || [...folders, ...roots].some((root) => under(root, path))
    const real = askable ? await realpath(path).catch(() => undefined) : undefined
    if (real !== undefined && inside(real)) { files.push({ path: real, name }); continue }
    const gone = askable && real === undefined && await nearestFolder(path).then((f) => f !== undefined && inside(f))
    return { ok: false, error: gone ? 'not-found' : 'out-of-reach', file: name }
  }
  return { ok: true, files }
}

/**
 * The nearest thing that exists on the way up from a path that does not, links resolved. Undefined when what stops the path is a
 * link that leads nowhere: where it leads is not told.
 */
async function nearestFolder(path: string): Promise<string | undefined> {
  for (let at = path; ;) {
    const real = await realpath(at).catch(() => undefined)
    if (real !== undefined) return real
    const absent = await lstat(at).then(() => false, (e: unknown) => code(e) === 'ENOENT' || code(e) === 'ENOTDIR')
    if (!absent || dirname(at) === at) return undefined
    at = dirname(at)
  }
}

/** The sources with links resolved: the checks on a name also see the name of what a link points at. One that is not there stays as given. */
export const resolvedSources = (sources: readonly FileSource[]): Promise<FileSource[]> =>
  Promise.all(sources.map(async (s) => ({ path: await realpath(s.path).catch(() => s.path), name: s.name ?? baseName(s.path) })))

/**
 * Checks every source (gone, a folder, a secret's name by the source's name AND the name it goes by, too large) and only then
 * copies them all into `dir`; a copy that fails takes back the ones already made. The line gets each file's absolute path.
 * `fromAfar`: the files came from a device (the portal's uploads), so every copy gets the mark of origin.
 */
export async function storeFiles(dir: string, sources: readonly FileSource[], disk: FilesDisk = nodeDisk, opts: { fromAfar?: boolean } = {}): Promise<FilesOutcome> {
  if (sources.length > ATTACH_MAX_PER_SAY) return { ok: false, error: 'too-many', file: '' }
  const checked: Array<{ from: string; bytes?: Uint8Array; name: string; size: number }> = []
  for (const s of sources) {
    const shown = s.name ?? baseName(s.path)
    const facts = s.bytes ? { size: s.bytes.length, isFile: true } : await disk.stat(s.path).catch(() => undefined)
    const why = fileRefusal({ name: shown, size: facts?.size ?? 0, ...(facts ? { isDirectory: !facts.isFile } : { missing: true }) })
      ?? (fileRefusal({ name: baseName(s.path), size: 0 }) === 'secret-file' ? 'secret-file' : undefined)
    if (why) return { ok: false, error: why, file: shown }
    checked.push({ from: s.path, ...(s.bytes ? { bytes: s.bytes } : {}), name: safeFileName(shown), size: facts!.size })
  }
  if (checked.length === 0) return { ok: true, files: [] }
  const folder = resolve(dir)
  const made: LineFile[] = []
  try {
    await disk.mkdirp(folder)
    for (const c of checked) {
      let to: string | undefined
      for (let n = 1; n <= NAME_TRIES && to === undefined; n++) {
        const name = numberedName(c.name, n)
        const target = resolve(folder, name)
        if (c.bytes ? await disk.writeNew!(c.bytes, target) : await disk.copyNew(c.from, target)) { to = target; made.push({ name, path: target, size: c.size, type: mimeOf(name) }) }
      }
      if (to === undefined) throw new Error('no free name')
      if (opts.fromAfar) await disk.markFromAfar?.(to)
    }
  } catch {
    for (const f of made) await disk.rm(f.path).catch(() => undefined)
    return { ok: false, error: 'copy-failed', file: checked[made.length]?.name ?? '' }
  }
  return { ok: true, files: made }
}
