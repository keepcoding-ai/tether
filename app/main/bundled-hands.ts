// The installer carries the hands (resources/hands/hands.exe and its VERSION, from scripts/fetch-hands.mjs): the tether runs
// its own hands, never one of the machine. Main hands its path to every child (tetherd, the executor) in TETHER_HANDS_BUNDLED,
// where the hands resolution (src/exec/ops-hands.ts) copies it into <TETHER_HOME>/hands/bin/<version>/ and runs it from there.
// Outside a packaged build, or without the file, the variable is cleared: an inherited one would name another tether's hands.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ENV_HANDS_BUNDLED, HANDS_EXE } from '../../src/agents/hands.ts'

/** Sets or clears TETHER_HANDS_BUNDLED in `env`; `resourcesPath` undefined: not a packaged build. Must run before any child. */
export function useBundledHands(resourcesPath: string | undefined, env: NodeJS.ProcessEnv, log: (msg: string) => void): void {
  const exe = resourcesPath ? join(resourcesPath, 'hands', HANDS_EXE) : undefined
  if (exe && existsSync(exe)) {
    env[ENV_HANDS_BUNDLED] = exe
    log(`hands embutido: ${exe}`)
  } else delete env[ENV_HANDS_BUNDLED]
}
