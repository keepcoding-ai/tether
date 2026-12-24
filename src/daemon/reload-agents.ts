// What tetherd does on `agents-reload` (protocol.ts): the agent registry follows what is on disk now. First the extensions the
// person turned on while it runs (the ones marked `live`: ext-host.ts activateLive), then the derived agents, whose base may be
// one of them, the order of the start.
import { choicesIn } from '../agents/load.ts'
import type { DerivedAgentStore } from '../agents/derived-store.ts'
import type { ProfileStore } from '../core/profile.ts'
import type { UserSettings } from '../core/user-settings.ts'
import type { DaemonExtensionHost } from './ext-host.ts'

export interface AgentsReloaderDeps {
  settings: Pick<UserSettings, 'fresh'>
  extensions: Pick<DaemonExtensionHost, 'activateLive' | 'activated'>
  profiles: Pick<ProfileStore, 'agentsChanged'>
  derived: Pick<DerivedAgentStore, 'fresh'>
}

/** Resolves with the extensions active after it. */
export function agentsReloader({ settings, extensions, profiles, derived }: AgentsReloaderDeps): () => Promise<readonly string[]> {
  return async () => {
    const added = extensions.activateLive(choicesIn(await settings.fresh()))
    if (added.length) await profiles.agentsChanged()
    await derived.fresh()
    return [...extensions.activated]
  }
}
