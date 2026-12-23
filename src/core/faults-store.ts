// The fault registry on disk, asynchronous (safe for the daemon and main loops). Append-only, so several processes may
// write the same folder without a lock: `faults.jsonl`, and `faults.1.jsonl`, the one previous generation kept when the
// first fills up. Counts and first/last seen are computed on read. Local only: nothing here sends anything anywhere.
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { faultLine, foldFaults, parseFaultLines, StormGuard, type Fault, type FaultInput, type FaultLine } from './faults.ts'
import { looksSecretName } from './redact-args.ts'

export const MAX_FILE_BYTES = 2 * 1024 * 1024

export interface FaultStoreOptions {
  dir: string
  now?: () => number
  maxBytes?: number
  /** Exact values to redact besides those of the secret-named environment variables. */
  secrets?: () => readonly string[]
  env?: NodeJS.ProcessEnv
  home?: string
}

export interface FaultStore {
  /** Never rejects: a fault reporter that fails its host is worse than the fault. */
  record(input: FaultInput): Promise<void>
  /** Writes what the storm guard is holding back (call before exiting). */
  flush(): Promise<void>
  list(): Promise<Fault[]>
  /** The stored lines of one signature, oldest first: every text `list` may have shown for it that did not rotate out. */
  lines(sig: string): Promise<FaultLine[]>
}

export function createFaultStore(opts: FaultStoreOptions): FaultStore {
  const { dir, now = Date.now, maxBytes = MAX_FILE_BYTES, env = process.env, home = homedir() } = opts
  const current = join(dir, 'faults.jsonl')
  const previous = join(dir, 'faults.1.jsonl')
  const guard = new StormGuard()
  let queue: Promise<void> = Promise.resolve()

  const secretValues = (): string[] => [
    ...Object.entries(env).flatMap(([name, value]) => (value && looksSecretName(name) ? [value] : [])),
    ...(opts.secrets?.() ?? []),
  ]

  async function append(line: FaultLine): Promise<void> {
    const row = `${JSON.stringify(line)}\n`
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const size = await stat(current).then(s => s.size, () => 0)
    if (size > 0 && size + Buffer.byteLength(row) > maxBytes) await rename(current, previous)
    await appendFile(current, row, { mode: 0o600 })
  }

  /** Writes go one at a time; a failed one does not stop the next. */
  const write = (line: FaultLine): Promise<void> => (queue = queue.then(() => append(line)).catch(() => {}))

  async function read(): Promise<FaultLine[]> {
    await queue
    const texts = await Promise.all([previous, current].map(file => readFile(file, 'utf8').catch(() => '')))
    return parseFaultLines(texts.join('\n'))
  }

  return {
    record(input) {
      try {
        const at = now()
        const line = guard.admit(faultLine(input, at, { secrets: secretValues(), home }), at)
        return line ? write(line) : queue
      } catch {
        return queue
      }
    },
    flush() {
      for (const line of guard.drain()) void write(line)
      return queue
    },
    list: async () => foldFaults(await read()),
    lines: async sig => (await read()).filter(l => l.sig === sig),
  }
}
