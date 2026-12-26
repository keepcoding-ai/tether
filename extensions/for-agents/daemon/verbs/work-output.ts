// The output of a background command as a file to read: the one door to it, for every reader (`agents work` and the clock of the
// steps). The path was written by an agent. It is read only when it has the shape of an output of the agent's
// (`…/tasks/<id>.output` on a local disk), checked before the first access (touching a network path already sends the machine's
// credentials) and again on what it resolves to; only then is the file looked at. The order is the protection: keep it.
import type { VerbApi } from './common.ts'

/** The only refusal that never changes with time. */
export const BAD_PATH = 'o caminho não é de uma saída do agente'
const GONE = 'a saída não existe mais'
const UNREADABLE = 'não consegui ler a saída'

/** `path` is what the checks approved, the only one to read from. `why` is for the person, with nothing of the raw error. */
export type OpenedOutput = { path: string; size: number; lastSign: string; why?: undefined } | { path?: undefined; why: string }

/** Whether `path` is the output of command `id` on a local disk, by its text alone. */
function isOutputPath(path: string, id: string): boolean {
  const win = process.platform === 'win32'
  // With a drive at the start there is no server and no device namespace; a second colon would name a stream of the file.
  if (win ? !/^[A-Za-z]:[\\/][^:]*$/.test(path) : !/^\/(?![\\/])/.test(path)) return false
  const parts = path.split(win ? /[\\/]+/ : /\/+/)
  return !parts.includes('..') && parts.at(-1) === `${id}.output` && parts.at(-2) === 'tasks'
}

export const whyUnread = (e: unknown): string => ((e as { code?: string } | null)?.code === 'ENOENT' ? GONE : UNREADABLE)

/** Checks where the output of command `id` is and takes its size and last sign, or says why it is not to be read. Never rejects. */
export async function openOutput(io: Pick<VerbApi['io'], 'realpath' | 'stat'>, output: string | undefined, id: string): Promise<OpenedOutput> {
  if (output === undefined) return { why: 'o agente não disse onde a saída está' }
  if (!isOutputPath(output, id)) return { why: BAD_PATH }
  try {
    const path = await io.realpath(output)
    if (!isOutputPath(path, id)) return { why: BAD_PATH }
    const st = await io.stat(path)
    if (!st.isFile) return { why: UNREADABLE }
    return { path, size: st.size, lastSign: new Date(st.mtimeMs).toISOString() }
  } catch (e) { return { why: whyUnread(e) } }
}

/** At most `free` operations at once; the others wait in order. */
export class Lanes {
  private free: number
  private readonly waiting: (() => void)[] = []
  constructor(free: number) { this.free = free }

  async run<T>(op: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--
    else await new Promise<void>((go) => { this.waiting.push(go) })
    try { return await op() } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.free++
    }
  }
}
