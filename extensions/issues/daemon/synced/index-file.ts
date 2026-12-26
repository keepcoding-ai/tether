// The index this machine keeps of the issues between two starts, `<home>/issues-local/indice.json` (the open ones) and
// `fechadas.json` (the closed ones, whose summaries are only read when a list asks for them). A cache: gone, broken or of another
// version, the folder is read and it is made again. Written whole and atomically, the closed ones first.
//
//   { v, shape, machine, issues: [{ mark, own, print, summary, watch? }] }
//
// A row is only good while its issue is as it was when the row was made, and that is what `mark` and `own` tell: a short hash of what
// `list` says of every file of the issue (path, size, mtimeMs), and the size and date of what this machine keeps of it (local.ts).
// They are taken before the files are read, so a file that changes meanwhile makes the row old, never the other way round. One hash
// and not one date for each file: any part that changed needs all the parts of its issue read, to make its summary again.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { DaemonIo, SyncedFile } from '../../../../src/daemon/ext-api.ts'
import { readStoredJson, Summary, Watch } from '../../schema.ts'
import { SUMMARY_SHAPE } from '../store.ts'

/** What an issue was when it was read. */
export interface Stamps { mark: string; own: string }

const Row = z.object({ mark: z.string(), own: z.string(), print: z.string(), summary: Summary, watch: Watch.optional() })
export type Row = z.infer<typeof Row>
const IndexOfIssues = z.object({ /** 2: the summaries say the machines of who is away (`awayOn`), which only this record knows. */ v: z.literal(2), /** Raised when the same files give another summary. */ shape: z.literal(SUMMARY_SHAPE), machine: z.string(), issues: z.array(Row) })

/** The hash of a listing of one issue. The activity of this machine is not in it: only this store writes it, and no summary comes from it. */
export function markOf(files: readonly SyncedFile[], machine: string): string {
  const mine = `/atividade/${machine}.jsonl`
  const lines = files.filter((f) => !f.path.endsWith(mine)).map((f) => `${f.path}\0${f.size}\0${f.mtimeMs}\0`).sort()
  return createHash('sha1').update(lines.join('')).digest('base64url').slice(0, 16)
}

export type Which = 'open' | 'closed'
export interface IndexFiles {
  /** What is there; nothing when it cannot be used, and why is logged. */
  read(which: Which): Promise<Row[]>
  write(which: Which, rows: readonly Row[]): Promise<void>
}

export function openIndexFiles(o: { io: DaemonIo; root: string; machine: string; log: (m: string) => void }): IndexFiles {
  const pathOf = (which: Which): string => join(o.root, which === 'open' ? 'indice.json' : 'fechadas.json')
  return {
    async read(which) {
      try {
        const text = await o.io.tryReadText(pathOf(which))
        if (text === undefined) return []
        const index = readStoredJson(IndexOfIssues, text, pathOf(which))
        return index.machine === o.machine ? index.issues : []
      } catch (e) {
        o.log(`issues: o índice ${pathOf(which)} não serve (${(e as Error).message}); as issues dele são lidas da pasta, e ele é refeito`)
        return []
      }
    },
    write: (which, issues) => o.io.writeTextAtomic(pathOf(which), `${JSON.stringify({ v: 2, shape: SUMMARY_SHAPE, machine: o.machine, issues: [...issues] } satisfies z.input<typeof IndexOfIssues>)}\n`),
  }
}
