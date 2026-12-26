// The bytes of an attachment: into the synced folder when it is attached, and out of it as a copy in the local area, under the name
// the person gave, for a program to open. One that is too big to travel stays on this machine, whole, and its part says so; so does one
// she said is a secret when the issues were carried here (migrate.ts).
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { safeAttachmentName } from '../../../../app/shared/records/names.ts'
import { SYNCED_FILE_MAX } from '../../../../src/core/storage/areas.ts'
import { moveToRemoved, putAttachment } from '../../../../src/daemon/attachment-files.ts'
import type { DaemonIo, DaemonSynced } from '../../../../src/daemon/ext-api.ts'
import { IssueError } from '../../rules.ts'
import { attachFail } from '../list-query.ts'
import { diskName } from '../../../../app/shared/records/names.ts'
import type { FilePart } from './files.ts'

export interface NewFile { name?: string; sourcePath?: string; bytes?: Uint8Array; mark?: string }
/** What the part of a new attachment says of its bytes. */
export interface Put { file: string; size: number; sha256?: string; only?: string }

export interface AttachmentBytes {
  /** The name a file asks for, and its size; refuses a name that does not serve and a source that is not there. */
  look(o: NewFile): Promise<{ wanted: string; size: number }>
  put(issue: string, id: string, name: string, o: NewFile, size: number): Promise<Put>
  /** Where a copy of the attachment is, made now if there is none as it is. */
  copy(issue: string, f: FilePart): Promise<string>
  /** A file of this machine with the very bytes of an attachment that are not in the synced folder: a copy made to open it, also one put aside. Undefined when there is none. `only`: whether the one too big to travel is still here. */
  spare(issue: string, f: { disk: string; size?: number; sha256?: string; only?: string }): Promise<string | undefined>
  /** The folder of the copies. */
  folder(issue: string): string
  /** The copy of one taken out of the issue leaves the folder too; nothing is deleted. */
  dropCopy(issue: string, name: string): Promise<void>
}

/** The folder where one too big to travel stays, alone in it. `root`: the local area. */
export const heavyFolder = (root: string, issue: string, disk: string): string => join(root, 'grandes', issue, disk)

const isMissing = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'ENOENT'

export function openBytes(o: { io: DaemonIo; synced: DaemonSynced; root: string; machine: string; path: (id: string, inside: string) => string }): AttachmentBytes {
  const { io, synced } = o
  const folder = (issue: string): string => join(o.root, 'abertos', issue)
  const heavy = (issue: string, disk: string): string => heavyFolder(o.root, issue, disk)
  return {
    folder,
    async look(file) {
      const wanted = safeAttachmentName(file.name ?? file.sourcePath ?? '')
      if (!wanted) throw attachFail('bad-name')
      if (file.bytes !== undefined) return { wanted, size: file.bytes.byteLength }
      const src = file.sourcePath === undefined ? undefined : await io.stat(file.sourcePath).catch(() => undefined)
      if (!src?.isFile) throw attachFail('no-source')
      return { wanted, size: src.size }
    },
    async put(issue, id, name, file, size) {
      const disk = diskName(id, name)
      if (size <= SYNCED_FILE_MAX) {
        const bytes = file.bytes ?? await readFile(file.sourcePath!)
        try {
          await synced.write(o.path(issue, `anexos/${disk}`), bytes, { was: null })
          return { file: disk, size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }
        } catch (e) { if ((e as { code?: string }).code !== 'too-big') throw e }
      }
      const to = join(heavy(issue, disk), name)
      await mkdir(dirname(to), { recursive: true })
      if (file.bytes !== undefined) await writeFile(to, file.bytes, { flag: 'wx' })
      else await copyFile(file.sourcePath!, to, constants.COPYFILE_EXCL)
      return { file: disk, size, only: o.machine }
    },
    async copy(issue, f) {
      if (f.only !== undefined) {
        const [here] = f.only === o.machine ? await io.readdir(heavy(issue, f.disk)).catch(() => []) : []
        if (here) return join(heavy(issue, f.disk), here.name)
        // Its name was hidden with it and says nothing.
        if (f.hidden) throw new IssueError('no-attachment', f.only === o.machine ? 'este anexo ficou guardado só nesta máquina, porque parecia ter um segredo, e o arquivo não está mais aqui' : 'este anexo está guardado só na outra máquina, porque parecia ter um segredo')
        throw new IssueError('no-attachment', `o anexo ${f.name} é grande demais para viajar entre máquinas e ficou só na máquina onde foi anexado`)
      }
      const bytes = await synced.readBytes(o.path(issue, `anexos/${f.disk}`)).catch((e: unknown) => {
        throw isMissing(e) ? new IssueError('no-attachment', `o arquivo do anexo ${f.name} não está nesta máquina: ele ainda não chegou, ou foi apagado da pasta`) : e
      })
      const dir = folder(issue)
      const there = await readFile(join(dir, f.name)).catch((e: unknown) => { if (isMissing(e)) return undefined; throw e })
      if (there?.equals(bytes)) return join(dir, f.name)
      // Somebody wrote in the copy: it is theirs, and it goes aside whole. One a program holds stays, and the new copy gets another name.
      if (there) await moveToRemoved(io, dir, f.name).catch(() => undefined)
      return join(dir, await putAttachment(io, dir, { name: f.name, bytes }, attachFail))
    },
    async spare(issue, f) {
      if (f.only !== undefined) {
        const [here] = await io.readdir(heavy(issue, f.disk)).catch((e: unknown) => { if (isMissing(e)) return []; throw e })
        return here && join(heavy(issue, f.disk), here.name)
      }
      if (f.sha256 === undefined) return undefined
      for (const dir of [folder(issue), join(folder(issue), '.removed')]) {
        for (const e of await io.readdir(dir).catch((x: unknown) => { if (isMissing(x)) return []; throw x })) {
          const file = join(dir, e.name)
          if (e.isFile && (await io.stat(file)).size === f.size && createHash('sha256').update(await readFile(file)).digest('hex') === f.sha256) return file
        }
      }
      return undefined
    },
    async dropCopy(issue, name) {
      if (await io.exists(join(folder(issue), name))) await moveToRemoved(io, folder(issue), name)
    },
  }
}
