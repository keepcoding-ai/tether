// The short numbers (`#16`) of the issues that travel: given once, never again, by blocks of a hundred that one machine alone holds.
//
//   numeros/0001.json              travels: who holds the numbers 1 to 100, `{ "machine", "v" }`; one file per block, so two claims of one collide
//   <home>/issues-local/numeros.json   this machine's: the last number it gave
//
// A block is ours while its file says so and, with the sync connected, the remote has that file (`isSent`). Both are asked each time a
// number is given, and nothing about a block is remembered: the person may have connected, or connected to another repository, a moment
// ago, and nobody tells. With the sync connected and no block confirmed there is no number for now.
//
// The number is written down before it is given, so a crash leaves a gap and never a repeat. It never goes back either: it is always
// above every number of our blocks that an issue already has, which is also how it is found again when the local file is lost.
import { join } from 'node:path'
import { z } from 'zod'
import { createKeyedQueue } from '../../../../app/shared/records/keyed-queue.ts'
import type { DaemonIo, DaemonSynced } from '../../../../src/daemon/ext-api.ts'

export const NUMBERS = 'numeros'
const BLOCK = 100
/** How many numbers are left when the next block is claimed. */
const AHEAD = 20
const CLAIM = new RegExp(`^${NUMBERS}/(\\d{4,})\\.json$`)
const Last = z.object({ v: z.literal(1), last: z.number().int().nonnegative() })

/** Whether an issue already has this number. */
export type InUse = (number: number) => boolean

/** Who gives the numbers. */
export interface IssueNumbers {
  /** The next one, given once and never again; undefined: there is none for now, and the issue is born without. */
  next(inUse: InUse): number | undefined | Promise<number | undefined>
  /** Looks at the claims again: at start, after a sync that sent everything, and when a claim arrived. */
  check?(inUse: InUse): Promise<void>
}

export interface BlockNumbers extends IssueNumbers {
  check(inUse: InUse): Promise<void>
  /**
   * For the issues that come from the record that did not travel: claims every block their numbers are in and goes on after the last
   * one given (`last`, or the highest of them). Asked again, it changes nothing. Answers the blocks another machine already holds:
   * the numbers in them stay, and new ones come from another block.
   */
  adopt(numbers: Iterable<number>, last?: number): Promise<{ taken: number[] }>
}

const blockOf = (number: number): number => Math.floor((number - 1) / BLOCK) + 1
const endOf = (block: number): number => block * BLOCK
const pathOf = (block: number): string => `${NUMBERS}/${String(block).padStart(4, '0')}.json`
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const isChanged = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'changed'

export function openBlockNumbers(o: { io: DaemonIo; synced: DaemonSynced; home: string; log?: (m: string) => void }): BlockNumbers {
  const { io, synced } = o
  const log = o.log ?? ((): void => {})
  const lastPath = join(o.home, 'issues-local', 'numeros.json')
  const queue = createKeyedQueue()
  /** One at a time: two numbers asked together are two numbers. */
  const alone = <T>(run: () => Promise<T>): Promise<T> => queue('numbers', run)
  /** The last number given by this store, whatever the file says. */
  let given = 0

  /** Every block with a claim, and whether it is ours. One that cannot be read is somebody's. */
  async function claims(): Promise<Map<number, boolean>> {
    const machine = await synced.machine()
    const files = (await synced.list(NUMBERS)).flatMap(({ path }) => { const n = CLAIM.exec(path)?.[1]; return n === undefined ? [] : [{ path, block: Number(n) }] })
    const ours = await Promise.all(files.map(async ({ path }) => {
      try { return (JSON.parse(await synced.tryReadText(path) ?? 'null') as { machine?: unknown } | null)?.machine === machine } catch { return false }
    }))
    return new Map(files.map(({ block }, i): [number, boolean] => [block, ours[i]!]).sort(([a], [b]) => a - b))
  }

  async function lastGiven(blocks: readonly number[], inUse: InUse): Promise<number> {
    let last = given
    const text = await io.tryReadText(lastPath)
    if (text !== undefined) {
      try { last = Math.max(last, Last.parse(JSON.parse(text)).last) } catch (e) { log(`issues: ${lastPath} não pôde ser lido (${reasonOf(e)}); o último número dado é o maior que as issues têm nos blocos desta máquina`) }
    }
    for (const block of blocks) for (let n = endOf(block); n > Math.max(last, endOf(block - 1)); n--) if (inUse(n)) last = n
    return last
  }

  async function keep(last: number): Promise<void> {
    await io.writeTextAtomic(lastPath, `${JSON.stringify({ v: 1, last } satisfies z.input<typeof Last>)}\n`)
    given = last
  }

  /** True when the block was free and is now claimed by this machine. */
  async function claim(block: number): Promise<boolean> {
    const machine = await synced.machine()
    try {
      await synced.write(pathOf(block), `${JSON.stringify({ machine, v: 1 }, null, 2)}\n`, { was: null })
      return true
    } catch (e) {
      if (isChanged(e)) return false
      throw e
    }
  }

  /** The first free block that still has numbers above `last`. */
  async function claimNext(last: number, taken: ReadonlySet<number>): Promise<number> {
    for (let block = blockOf(last + 1); ; block++) if (!taken.has(block) && await claim(block)) return block
  }

  const oursOf = (all: ReadonlyMap<number, boolean>): number[] => [...all].filter(([, ours]) => ours).map(([block]) => block)
  const leftIn = (blocks: readonly number[], last: number): number => blocks.reduce((sum, b) => sum + Math.max(0, endOf(b) - Math.max(last, endOf(b - 1))), 0)

  /** A claim still waiting to be confirmed counts: another one would not come sooner. */
  async function claimAhead(all: ReadonlyMap<number, boolean>, ours: readonly number[], last: number): Promise<void> {
    if (leftIn(ours, last) > AHEAD) return
    await claimNext(last, new Set(all.keys())).catch((e: unknown) => log(`issues: o próximo bloco de números não foi reservado: ${reasonOf(e)}; o próximo número pedido tenta de novo`))
  }

  return {
    next: (inUse) => alone(async () => {
      try {
        const all = await claims()
        const ours = oursOf(all)
        const last = await lastGiven(ours, inUse)
        if (leftIn(ours, last) === 0) {
          const block = await claimNext(last, new Set(all.keys()))
          all.set(block, true)
          ours.push(block)
        }
        const connected = await synced.connected()
        for (const block of ours) {
          if (endOf(block) <= last || (connected && !await synced.isSent(pathOf(block)))) continue
          const number = Math.max(last, endOf(block - 1)) + 1
          await keep(number)
          await claimAhead(all, ours, number)
          return number
        }
      } catch (e) { log(`issues: nenhum número pôde ser dado agora: ${reasonOf(e)}; a issue fica sem número e recebe o dela depois`) }
      return undefined
    }),

    check: (inUse) => alone(async () => {
      // A claim that lost has nothing to ask the person: the file says who holds the block.
      for (const { id, path } of await synced.conflicts()) if (path.startsWith(`${NUMBERS}/`)) await synced.settle(id)
      const all = await claims()
      const ours = oursOf(all)
      await claimAhead(all, ours, await lastGiven(ours, inUse))
    }),

    adopt: (numbers, last) => alone(async () => {
      const used = [...new Set(numbers)].filter((n) => Number.isSafeInteger(n) && n > 0)
      const top = used.reduce((a, b) => Math.max(a, b), last ?? 0)
      // Before any claim: stopped in between, no number that is in use can be given.
      if (top > await lastGiven([], () => false)) await keep(top)
      const all = await claims()
      const taken: number[] = []
      for (const block of [...new Set(used.map(blockOf))].sort((a, b) => a - b)) {
        const ours = all.get(block) ?? (await claim(block) || (await claims()).get(block) === true)
        if (!ours) taken.push(block)
      }
      return { taken }
    }),
  }
}
