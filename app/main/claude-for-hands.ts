// Whether the hands would find Claude Code here, before a pane that needs it is opened. It is the tether's own discovery of
// `claude` (src/exec/ops-agents.ts), which only looks and never runs it, held to where the hands looks (soul-cli
// src/commands/launch: child.ts findCommand, run.ts extraDirsOf): the PATH, then <home>/.local/bin, where the installer puts it.
// What the tether finds anywhere else (a known folder, the login shell, a command the person set for Claude) the hands does not see.
import path from 'node:path'
import { agentExecutor, plainEnv } from '../../src/agents/agent-exec.ts'
import type { Executor } from '../../src/exec/executor.ts'

const valueOf = (env: NodeJS.ProcessEnv, name: string): string | undefined =>
  env[process.platform === 'win32' ? Object.keys(env).find((k) => k.toUpperCase() === name) ?? name : name]

export async function claudeForHands(env: NodeJS.ProcessEnv = process.env, exec: Executor = agentExecutor()): Promise<boolean> {
  const home = valueOf(env, 'USERPROFILE') ?? valueOf(env, 'HOME')
  const dirs = [...(valueOf(env, 'PATH') ?? '').split(path.delimiter).filter(Boolean), ...(home ? [path.join(home, '.local', 'bin')] : [])]
  const rest = Object.fromEntries(Object.entries(plainEnv(env)).filter(([k]) => k.toUpperCase() !== 'PATH'))
  for (;;) {
    const found = await exec.run('resolveClaude', [{ ...rest, PATH: dirs.join(path.delimiter) }])
    const at = path.isAbsolute(found) ? dirs.findIndex((d) => path.relative(d, path.dirname(found)) === '') : -1
    if (at < 0) return false
    // On Windows a script with no extension is nothing the hands can start: the next folder may have the program.
    if (process.platform !== 'win32' || /\.(exe|cmd)$/i.test(found)) return true
    dirs.splice(at, 1)
  }
}
