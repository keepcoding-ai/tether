// "Guardar as duas" (#84): the text that does not stay in the note becomes a file of its own beside it, never over another.
import { dirname, join } from 'node:path'
import { mainExecutor } from '../../app/main/main-executor.ts'
import { writeNote } from '../../app/main/note-files.ts'
import { numberedName } from '../../app/shared/records/names.ts'
import { baseOf, nameKey, otherVersionOf } from './travel-rules.ts'

export type NoteBeside = { ok: true; path: string } | { ok: false; message: string }

export async function writeBeside(path: string, text: string, now = new Date()): Promise<NoteBeside> {
  try {
    const dir = dirname(path)
    const taken = new Set((await mainExecutor().run('readdir', [dir])).map((e) => nameKey(e.name)))
    const name = otherVersionOf(baseOf(path.replaceAll('\\', '/')), now)
    let n = 1
    while (taken.has(nameKey(numberedName(name, n)))) n++
    const to = join(dir, numberedName(name, n))
    const r = await writeNote(to, text)
    return r.ok ? { ok: true, path: to } : r
  } catch (e) { return { ok: false, message: (e as Error).message } }
}
