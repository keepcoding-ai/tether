// The rows of the "Extensões" screen (F9 decision 13): every extension any host knows, merged by id (the renderer's
// manifests and the ones Electron main reports), with the state it runs in now and the state the person asked for.
// The toggle writes the person's choices in settings.json (app/shared/ext-state.ts); a change takes effect at "Reiniciar o app" (decision 3), so
// a row whose wanted state differs from the running one says so. Pure, unit-tested.
import type { ExtensionSummary, Host } from '../../extensions/types.ts'
import type { ExtensionStates } from '../shared/ext-activation.ts'

export type ExtensionState = 'enabled' | 'disabled' | 'failed'

export interface ExtensionRow {
  id: string
  displayName: string
  version: string
  description: string
  hosts: Host[]
  /** Takes a choice of the person (it has a switch): its level is `default` or none. */
  choosable: boolean
  /** How it runs now (since the app started). */
  state: ExtensionState
  /** Activates at the next start, its requirements counted (one in error is still asked for). */
  wanted: boolean
  /** The next start changes it (a choice, its own or of one it depends on, changed since this one). */
  pending: boolean
  /** Why it failed to activate (the first host that said so). */
  error?: string
}

export const STATE_LABEL: Record<ExtensionState, string> = { enabled: 'Ligada', disabled: 'Desligada', failed: 'Falhou ao ativar' }

/**
 * `desired`: the states settings.json asks for now; `running`: the ones the window activated with (defaults to
 * `desired`, nothing pending). What failed to activate comes from each host.
 */
export function extensionRows(sources: { manifests: readonly ExtensionSummary[]; failed: readonly { id: string; error: string }[] }[], desired: ExtensionStates, running: ExtensionStates = desired): ExtensionRow[] {
  const byId = new Map<string, ExtensionRow>()
  for (const s of sources) for (const m of s.manifests) {
    const row = byId.get(m.id)
    if (row) { for (const h of m.hosts) if (!row.hosts.includes(h)) row.hosts.push(h); continue }
    const level = desired.get(m.id)?.level
    const wanted = desired.get(m.id)?.state !== 'off'
    const on = running.get(m.id)?.state !== 'off'
    byId.set(m.id, { id: m.id, displayName: m.displayName, version: m.version, description: m.description ?? '', hosts: [...m.hosts], choosable: level === 'default' || level === 'none', state: on ? 'enabled' : 'disabled', wanted, pending: wanted !== on })
  }
  for (const s of sources) for (const f of s.failed) {
    const row = byId.get(f.id)
    if (row && row.state === 'enabled') { row.state = 'failed'; row.error = f.error }
  }
  return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'))
}
