// Fills the process-wide agent registry from the daemon extensions (extensions/index.daemon.ts) in every process that
// is not tetherd: the CLI (`tether here` plans a launch, `tether profiles` validates), Electron main (it saves
// profiles.json) and the doctor (it runs the extensions' checks). Lazy: the registry calls the loader on its first read,
// so importing this module costs nothing until an agent is needed. tetherd activates its own host (src/daemon/main.ts),
// which marks the registry loaded first. Which extensions are on follows
// the same rule (app/shared/ext-state.ts) over the same choices as in tetherd and the app.
import type { ExtensionChoices } from '../../app/shared/ext-state.ts'
import { readExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { tetherHome } from '../core/paths.ts'
import type { Profile } from '../core/profile.ts'
import { DaemonExtensionHost } from '../daemon/ext-host.ts'
import type { DaemonCheck, TraceSource } from '../daemon/ext-api.ts'
import { DerivedAgentSet, type DerivedAgent, type DerivedAgentsRead } from './derived.ts'
import { setOriginalEdits } from './original-edits.ts'
import { agentRegistry } from './registry.ts'

/** What a process that is not tetherd reads from disk synchronously for its extensions: the settings tree and the profiles. */
export interface HostSources {
  settings(home: string): Record<string, unknown>
  profiles(home: string): Profile[]
}
let sources: HostSources | undefined

/**
 * Set by the entry of such a process (load-sync.ts, imported by the CLI and Electron main). tetherd never sets it: its own
 * snapshots go to its host, and this module (reached by tetherd only for the registry's loader) holds no synchronous disk code.
 */
export function setHostSources(s: HostSources | undefined): void { sources = s }

/** The person's choices in a settings tree, read as the app reads them (none when absent or malformed). */
export function choicesIn(tree: Record<string, unknown>): ExtensionChoices {
  const { enabled, disabled } = readExtensionsSettings(tree.extensions)
  return { enabled, disabled }
}

let host: DaemonExtensionHost | undefined

/** This process's host of the daemon extensions, activated on first use (not in tetherd, which has its own). */
export function agentExtensionHost(): DaemonExtensionHost {
  if (!host) {
    const home = tetherHome()
    host = new DaemonExtensionHost({
      home, log: () => {}, ...choicesIn(sources?.settings(home) ?? {}), agents: agentRegistry,
      settings: { get: () => sources?.settings(home) ?? {} }, profileStore: { profiles: () => sources?.profiles(home) ?? [] },
    })
    host.activate()
  }
  return host
}

/** The doctor checks the active daemon extensions contribute, in activation order. */
export function contributedChecks(): ReadonlyArray<() => Promise<DaemonCheck>> {
  agentRegistry.names() // the lazy load, when nothing read the registry yet
  return host?.checks ?? []
}

/** The logs the active daemon extensions contribute to `tether trace`, in activation order. */
export function contributedTraceSources(): ReadonlyArray<TraceSource> {
  agentRegistry.names() // the lazy load, when nothing read the registry yet
  return host?.traceSources ?? []
}

let derived: DerivedAgentSet | undefined
let derivedSource: ((home: string) => DerivedAgentsRead) | undefined

/** Where the lazy load reads the derived agents (the CLI: derived-load-sync.ts); none = they come only through syncDerivedAgents. */
export function setDerivedAgentsSource(source: ((home: string) => DerivedAgentsRead) | undefined): void { derivedSource = source }

/**
 * Registers the derived agents of the home (after the extensions' agents: the lists keep that order) and keeps them in step
 * with `agents`, when given (Electron main, right after it wrote the file); else they are read again from disk. The original
 * agents' edits (`originals`, same file) go with them: this process finds each CLI by them (original-edits.ts).
 */
export function syncDerivedAgents(agents?: readonly DerivedAgent[], originals?: DerivedAgentsRead['originals']): void {
  // A list given before the first read: the lazy load (which reads the file) runs first, so it cannot undo this list after.
  if (agents) agentRegistry.names()
  derived ??= new DerivedAgentSet(agentRegistry)
  if (agents) { derived.apply(agents); setOriginalEdits(originals) }
  else if (derivedSource) {
    const read = derivedSource(tetherHome())
    derived.apply(read.agents)
    setOriginalEdits(read.originals)
  }
}

agentRegistry.setLoader(() => {
  agentExtensionHost()
  syncDerivedAgents()
})
