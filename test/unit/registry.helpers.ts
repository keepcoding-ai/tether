// The process-wide agent registry for a unit test, filled by the real daemon extensions over choices the test states (never the
// real TETHER_HOME: no settings or profiles are read, the host gets none). Since the product leaves only claude and codex on by
// default, a test of "every agent CLI" turns them on the way the person does (`extensions.enabled`); a test of a fresh install
// turns on nothing. The registry's lazy loader never runs (markLoaded), so the choice made here is the only one.
import { agentRegistry } from '../../src/agents/registry.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { extensions } from '../../extensions/index.daemon.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Every daemon extension the product leaves off: the agent CLIs besides claude and codex, the hands and claude-soul (retired: on because the choice is written). */
export const AGENT_EXTENSIONS: readonly string[] = extensions.map((e) => e.manifest.id).filter((id) =>
  ['soul', 'hands', 'codewhale', 'hermes', 'omp', 'opencode', 'openclaude', 'qwen', 'grok', 'crush', 'aider', 'claude-soul'].includes(id))

export interface RegistryOn { dispose(): void }

/** The process-wide registry filled with the extensions the person turned on (`enabled`); `dispose` empties it again. */
export function agentsOn(enabled: readonly string[]): RegistryOn {
  agentRegistry.markLoaded()
  const home = mkdtempSync(join(tmpdir(), 'tether-registry-'))
  const host = new DaemonExtensionHost({
    home, log: () => {}, agents: agentRegistry, enabled, disabled: [], product: PRODUCT_EXTENSIONS,
    settings: { get: () => ({}) }, profileStore: { profiles: () => [] },
  })
  host.activate()
  return { dispose() { host.dispose(); rmSync(home, { recursive: true, force: true }) } }
}
