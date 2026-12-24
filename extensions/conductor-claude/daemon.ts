// The claude conductors (Claude Code, OpenClaude and Claude Code by the hands) in tetherd: registers itself in conductorRegistry (../for-agents/conductor-api.ts); the acts live in conductor.ts.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { conductorRegistry } from '../for-agents/conductor-api.ts'
import { claudeConductor, claudeSoulConductor, openclaudeConductor } from './conductor.ts'

export { manifest } from './manifest.ts'

export function activate(_api: TetherDaemon): IDisposable[] {
  // One registry per process, and a process may activate the daemon extensions twice (see conductor-terminal): the second finds it there.
  // OpenClaude's conductor rides here, on Claude Code's screen reading (unproven on OpenClaude: see claudeLikeConductor).
  return [claudeConductor, openclaudeConductor, claudeSoulConductor]
    .filter((c) => conductorRegistry.get(c.id) !== c)
    .map((c) => conductorRegistry.register(c))
}
