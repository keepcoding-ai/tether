// Whether the Codex CLI exists on this machine, as the daemon would find it. The e2e that drive a real Codex skip (with a
// notice that says what was searched) instead of failing with `spawn-failed` when it does not.
import { existsSync } from 'node:fs'
import { resolveCodexCommand } from '../../src/exec/ops-agents.ts'

/** undefined when Codex is there; else the reason, to pass as the `skip` of a test. */
export function codexMissing(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const { command, prefix } = resolveCodexCommand(env)
  const files = [command, ...prefix]
  const absent = files.filter((f) => /[\\/]/.test(f) && !existsSync(f))
  const bare = !/[\\/]/.test(command)
  if (!bare && absent.length === 0) return undefined
  const why = bare ? `"${command}" não está no PATH` : `não existe: ${absent.join(', ')}`
  const reason = `Codex ausente (${why}); instale o Codex e ponha a pasta dele no PATH do usuário`
  console.warn(`# AVISO: e2e do Codex pulado: ${reason}`)
  return reason
}
