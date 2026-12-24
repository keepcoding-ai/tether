// The permanent mark that it was "Entrar" ("Seus agentes") that turned the hands extension on: <home>/hands/by-sign-in.json. With it,
// the chooser leaves out the profile the hands comes with, which says nothing to who only signed in. A file of its own, not
// account.json: that one is removed at every sign-out and written whole at every sign-in (hands-account-main.ts).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const fileOf = (home: string): string => join(home, 'hands', 'by-sign-in.json')

/** No file, or one that does not read as the mark: not marked. */
export async function readBySignIn(home: string): Promise<boolean> {
  try { return (JSON.parse(await readFile(fileOf(home), 'utf8')) as { turnedOnBySignIn?: unknown } | null)?.turnedOnBySignIn === true } catch { return false }
}

/** Writes it (temp + rename). Never throws: without the mark the profile is only shown. */
export async function markBySignIn(home: string, log: (msg: string) => void): Promise<boolean> {
  const file = fileOf(home)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    await mkdir(join(home, 'hands'), { recursive: true })
    await writeFile(tmp, `${JSON.stringify({ v: 1, turnedOnBySignIn: true }, null, 2)}\n`)
    await rename(tmp, file)
    return true
  } catch (e) {
    log(`hands: não gravei que a entrada na conta o ligou (${(e as NodeJS.ErrnoException).code ?? 'erro'})`)
    return false
  }
}
