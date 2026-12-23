// Reading a private file (a key, a token) from a loop: the check of the file's owner and permissions and the read itself run on
// the executor, over one open handle (src/exec/read-private-file.ts). Whatever cannot be checked is refused.
import { agentExecutor } from '../agents/agent-exec.ts'
import type { PrivateRead } from '../exec/protocol.ts'

export type { PrivateRead }

/** The text of `path`, `missing`, or `refused` with the reason in Portuguese (never the content). Does not throw. */
export async function readPrivateFile(path: string): Promise<PrivateRead> {
  try {
    return await agentExecutor().run('readPrivateFile', [path])
  } catch (e) {
    return { refused: `não consegui conferir as permissões do arquivo (${(e as Error).message})` }
  }
}
