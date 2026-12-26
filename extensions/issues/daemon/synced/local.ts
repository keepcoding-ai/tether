// What this machine alone knows of an issue, in `<home>/issues-local/issues/<id>.json`: how many acts its items had here (`rev`),
// where the things it uses are, the calls of the clock, which desk of this machine the name in the issue means, and the mark the
// ids and the order keys made here end with. It never travels. Lost, the issue is whole all the same: only these are gone.
import { join } from 'node:path'
import { z } from 'zod'
import type { DaemonIo } from '../../../../src/daemon/ext-api.ts'
import { emptyLocal } from '../../parts-rules.ts'
import { Woke } from '../../schema.ts'

/** Who and when of an act that wrote no part (a line in the channel, a call of the clock): the parts cannot date it. */
const Dated = z.object({ updated: z.string(), updatedBy: z.string().optional(), updatedByName: z.string().optional() })
export type Dated = z.infer<typeof Dated>

export const IssueLocal = z.object({
  v: z.literal(1), rev: z.number().int().nonnegative(),
  used: z.record(z.string(), z.object({ where: z.string(), undo: z.string().optional() })),
  woke: z.record(z.string(), z.object({ hold: z.string(), woke: Woke })),
  stopped: Woke.optional(),
  /** Good while the issue still names this desk: another machine may have moved it. */
  desk: z.object({ id: z.string(), name: z.string() }).optional(),
  mark: z.string().optional(),
  /** See `LocalState.floor`. */
  floor: z.number().int().optional(),
  issueStamp: Dated.optional(), docStamp: Dated.optional(),
})
export type IssueLocal = z.infer<typeof IssueLocal>

export interface LocalArea {
  /** The folder of the extension that never travels. */
  readonly root: string
  read(id: string): Promise<IssueLocal>
  write(id: string, local: IssueLocal): Promise<void>
  /** The size and the date of its file, in one text; '' when there is none. */
  stampOf(id: string): Promise<string>
}

export function openLocalArea(o: { io: DaemonIo; home: string; now: () => Date; log: (m: string) => void }): LocalArea {
  const root = join(o.home, 'issues-local')
  const pathOf = (id: string): string => join(root, 'issues', `${id}.json`)
  /** For an issue this machine knows nothing of: a `rev` no window that is open can be ahead of, the same one while this store is open. */
  let first: number | undefined
  const unknown = (): IssueLocal => ({ v: 1, ...emptyLocal(), rev: first ??= Math.floor(o.now().getTime() / 1000) })
  return {
    root,
    async read(id) {
      const text = await o.io.tryReadText(pathOf(id))
      if (text === undefined) return unknown()
      try { return IssueLocal.parse(JSON.parse(text)) } catch (e) {
        // Kept aside, never written over: where a thing is may still be read there by a person.
        const aside = `${pathOf(id)}.${o.now().getTime()}.ilegivel`
        o.log(`issues: ${pathOf(id)} não pôde ser lido (${(e as Error).message}); ficou guardado em ${aside}, e a issue segue sem o que só esta máquina sabia dela`)
        await o.io.rename(pathOf(id), aside)
        return unknown()
      }
    },
    write: (id, local) => o.io.writeTextAtomic(pathOf(id), `${JSON.stringify(local, null, 1)}\n`),
    stampOf: (id) => o.io.stat(pathOf(id)).then((s) => `${s.size}:${s.mtimeMs}`, (e: unknown) => {
      if ((e as { code?: string } | null)?.code === 'ENOENT') return ''
      throw e
    }),
  }
}
