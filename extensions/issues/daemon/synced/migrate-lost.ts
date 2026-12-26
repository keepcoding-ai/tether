// What an older tether wrote in the original after the migration, as versions that lost to the ones of the folder: the same thing a
// conflict of the sync is, from another place. `withOriginal` puts them among the conflicts of `api.synced`, so the rules, the count
// and the screen of the two versions (conflicts.ts) take them with no change.
//
//   <home>/issues-local/migracao/perdidas/<key>.json      { v, path, at, text, settled? }   one version of one file; never deleted
//
// The key comes from what the version is: found again after a cut it is the same one, and settled it stays settled.
import { join } from 'node:path'
import { z } from 'zod'
import type { DaemonIo, DaemonSynced, SyncedConflict } from '../../../../src/daemon/ext-api.ts'
import { sha256 } from './migrate-read.ts'

const Version = z.object({ v: z.literal(1), path: z.string(), at: z.string(), text: z.string(), settled: z.literal(true).optional() })
const PREFIX = 'original/'
const KEY = /^[0-9a-f]{32}$/
const dirOf = (home: string): string => join(home, 'issues-local', 'migracao', 'perdidas')

/** Keeps `text` as a version of `path` that lost; `base`: the text both came from, when it is known. True when it was not there yet. */
export async function keepLost(io: DaemonIo, home: string, v: { path: string; text: string; base?: string | undefined; at: string }): Promise<boolean> {
  const file = join(dirOf(home), `${sha256([v.path, v.base ?? '', v.text].join('\0')).slice(0, 32)}.json`)
  if (await io.exists(file)) return false
  await io.writeTextAtomic(file, `${JSON.stringify({ v: 1, path: v.path, at: v.at, text: v.text } satisfies z.input<typeof Version>)}\n`)
  return true
}

/** `synced` whose `conflicts`, `readLost` and `settle` also know of the versions of the original. */
export function withOriginal(synced: DaemonSynced, o: { io: DaemonIo; home: string }): DaemonSynced {
  const { io } = o
  const dir = dirOf(o.home)
  const fileOf = (id: string): string | undefined => { const key = id.startsWith(PREFIX) ? id.slice(PREFIX.length) : ''; return KEY.test(key) ? join(dir, `${key}.json`) : undefined }
  const read = async (file: string): Promise<z.infer<typeof Version> | undefined> => {
    const text = await io.tryReadText(file)
    return text === undefined ? undefined : Version.parse(JSON.parse(text))
  }
  return {
    ...synced,
    async conflicts() {
      const own = await io.readdir(dir).catch((e: unknown) => { if ((e as { code?: string } | null)?.code === 'ENOENT') return []; throw e })
      const lost: SyncedConflict[] = []
      for (const f of own) {
        const key = f.name.slice(0, -'.json'.length)
        if (!f.isFile || !KEY.test(key)) continue
        const v = await read(join(dir, f.name))
        if (v && !v.settled && (await synced.tryReadText(v.path)) !== v.text) lost.push({ id: PREFIX + key, path: v.path, at: v.at })
      }
      const others = await synced.conflicts()
      return lost.length === 0 ? others : [...lost, ...others].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    },
    async readLost(id) {
      const file = fileOf(id)
      if (file === undefined) return synced.readLost(id)
      const v = await read(file)
      if (!v) throw Object.assign(new Error(`versão perdida desconhecida: ${JSON.stringify(id)}`), { code: 'ENOENT' })
      return Buffer.from(v.text)
    },
    async settle(id) {
      const file = fileOf(id)
      if (file === undefined) return synced.settle(id)
      const v = await read(file)
      if (v && !v.settled) await io.writeTextAtomic(file, `${JSON.stringify({ ...v, settled: true })}\n`)
    },
  }
}
