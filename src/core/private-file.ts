// Reading a private file (a key, a token) from a loop: the check of the file's owner and permissions and the read itself run on
// the executor, over one open handle (src/exec/read-private-file.ts). Whatever cannot be checked is refused.
import { agentExecutor } from '../agents/agent-exec.ts'
import type { Executor } from '../exec/executor.ts'
import type { PrivateRead } from '../exec/protocol.ts'

export type { PrivateRead }

type Runner = Pick<Executor, 'run'>

/** The text of `path` (`max` bytes at most), `missing`, or `refused` with the reason in Portuguese (never the content). Does not throw. */
export async function readPrivateFile(path: string, o: { max?: number; executor?: Runner } = {}): Promise<PrivateRead> {
  try {
    return await (o.executor ?? agentExecutor()).run('readPrivateFile', o.max === undefined ? [path] : [path, o.max])
  } catch (e) {
    return { refused: `não consegui conferir as permissões do arquivo (${(e as Error).message})` }
  }
}

/** The same for a caller with nothing to do without the file: undefined when missing, a refusal is thrown and names the file. */
export async function requirePrivate(path: string, o: { max?: number; executor?: Runner } = {}): Promise<string | undefined> {
  const r = await readPrivateFile(path, o)
  if ('refused' in r) throw new Error(`recusei ${path}: ${r.refused}`)
  return 'text' in r ? r.text : undefined
}
