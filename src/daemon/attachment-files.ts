// The files of an `attachments/` folder, shared by the records that keep them (efforts, issues): a copy or a write that never
// overwrites (a repeated name is numbered), a removal that moves the file to `.removed/` (nothing is deleted) and the listing.
// All of it goes through the daemon's `io`, except the exclusive copy and write, which only node's own calls do.
import { constants } from 'node:fs'
import { copyFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { numberedName, REMOVED_DIR, safeAttachmentName } from '../../app/shared/records/names.ts'
import type { DaemonIo } from './ext-api.ts'

/** Names tried before a copy or a move gives up (`x (2).png` … `x (999).png`). */
export const NAME_TRIES = 999

type FileIo = Pick<DaemonIo, 'stat' | 'mkdirp' | 'exists' | 'rename' | 'readdir'>
/** The record's own error for a refusal: `bad-name`, `no-source`, `no-attachment`. */
type Fail = (code: 'bad-name' | 'no-source' | 'no-attachment') => Error

export interface AttachmentFile { name: string; size: number; modified: string }

/** Puts a file of this machine (`sourcePath`) or held bytes into `dir` under a free name, and answers the name it got. */
export async function putAttachment(io: FileIo, dir: string, o: { name?: string; sourcePath?: string; bytes?: Uint8Array }, fail: Fail): Promise<string> {
  const wanted = safeAttachmentName(o.name ?? o.sourcePath ?? '')
  if (!wanted) throw fail('bad-name')
  if (o.bytes === undefined) {
    const src = o.sourcePath === undefined ? undefined : await io.stat(o.sourcePath).catch(() => undefined)
    if (!src || !src.isFile) throw fail('no-source')
  }
  await io.mkdirp(dir)
  for (let n = 1; n <= NAME_TRIES; n++) {
    const cand = numberedName(wanted, n)
    try {
      if (o.bytes !== undefined) await writeFile(join(dir, cand), o.bytes, { flag: 'wx' })
      else await copyFile(o.sourcePath!, join(dir, cand), constants.COPYFILE_EXCL)
      return cand
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') throw e
    }
  }
  throw new Error(`${NAME_TRIES} nomes tentados em ${dir} e todos já existem; renomeie o arquivo e repita`)
}

/** Moves `name` out of `dir` into `dir/.removed/` (a numbered name when taken). Answers the name it has there. */
export async function removeAttachment(io: FileIo, dir: string, name: string, fail: Fail): Promise<string> {
  const source = safeAttachmentName(name)
  if (!source || source !== name) throw fail('bad-name')
  if (!(await io.exists(join(dir, source)))) throw fail('no-attachment')
  return moveToRemoved(io, dir, source)
}

/** The move itself: `dir/<name>` to `dir/.removed/<free name>`. Never deletes. */
export async function moveToRemoved(io: FileIo, dir: string, name: string): Promise<string> {
  await io.mkdirp(join(dir, REMOVED_DIR))
  for (let n = 1; n <= NAME_TRIES; n++) {
    const cand = numberedName(name, n)
    if (await io.exists(join(dir, REMOVED_DIR, cand))) continue
    await io.rename(join(dir, name), join(dir, REMOVED_DIR, cand))
    return cand
  }
  throw new Error(`${NAME_TRIES} nomes tentados em ${join(dir, REMOVED_DIR)} e todos já existem; esvazie essa pasta e repita`)
}

/** The files of `dir` (not the folders, not the hidden ones), by name; a missing folder has none. */
export async function listAttachmentFiles(io: FileIo, dir: string): Promise<AttachmentFile[]> {
  let entries: Array<{ name: string; isFile: boolean }>
  try { entries = await io.readdir(dir) } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return []
    throw e
  }
  const out: AttachmentFile[] = []
  for (const e of entries.filter((x) => x.isFile && !x.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    try {
      const s = await io.stat(join(dir, e.name))
      out.push({ name: e.name, size: s.size, modified: new Date(s.mtimeMs).toISOString() })
    } catch { /* gone meanwhile */ }
  }
  return out
}
