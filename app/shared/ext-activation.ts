// The extension activation every host shares (F9): activates a host index's extensions at startup, in order (`requires`
// first), following the states of app/shared/ext-state.ts: only the ones that are on (a choice takes effect at the next
// start, decision 3). One that is off is left out, also when a requirement that is off blocks it; one in error fails. A
// failing `activate` is logged and leaves that extension and the ones that require it out; the process never goes down
// for it. Pure: the renderer (app/renderer/main.ts) and Electron main (app/main/ext-host.ts) use all of it, the daemon
// host (src/daemon/ext-host.ts: tetherd, the CLI, main's agents) its order and its requirement check.
import type { ExtensionEntry } from '../../extensions/types.ts'
import { DisposableStore, toDisposable } from '../shared/vscode-lifecycle.ts'
import type { ExtensionStatus } from './ext-state.ts'

export interface ActivationResult {
  active: string[]
  /** This host's entries whose state is off. */
  disabled: string[]
  failed: { id: string; error: string }[]
}

export type ExtensionStates = ReadonlyMap<string, ExtensionStatus>

const inactive = (id: string): string => `requer ${id}, que não está ativa`

/** What a state in error (or an id the catalog does not have) says. */
function errorText(status: ExtensionStatus | undefined): string {
  if (!status) return 'fora do catálogo de extensões'
  if (status.error?.kind === 'cycle') return 'dependência circular'
  if (status.error?.kind === 'unknown') return status.error.ids.map(id => `requer ${id}, que não existe`).join('; ')
  return (status.error?.ids ?? []).map(inactive).join('; ')
}

/**
 * The host's entries by what their state asks: the ones to activate (topological by `requires`, stable by index position),
 * the ones that are off and the ones in error. A requirement with no entry here orders nothing: its state already counted
 * (and a state that is on has no cycle).
 */
export function activationOrder<A>(list: readonly ExtensionEntry<A>[], states: ExtensionStates): { ordered: ExtensionEntry<A>[]; disabled: string[]; failed: { id: string; error: string }[] } {
  const on = new Map<string, ExtensionEntry<A>>()
  const disabled: string[] = []
  const failed: { id: string; error: string }[] = []
  for (const e of list) {
    const id = e.manifest.id
    const status = states.get(id)
    if (status?.state === 'on') on.set(id, e)
    else if (status?.state === 'off') disabled.push(id)
    else failed.push({ id, error: errorText(status) })
  }
  const ordered: ExtensionEntry<A>[] = []
  const visited = new Set<string>()
  const visit = (e: ExtensionEntry<A>): void => {
    if (visited.has(e.manifest.id)) return
    visited.add(e.manifest.id)
    for (const r of e.manifest.requires ?? []) { const dep = on.get(r); if (dep) visit(dep) }
    ordered.push(e)
  }
  for (const e of on.values()) visit(e)
  return { ordered, disabled, failed }
}

/** Why an extension cannot activate now: a requirement that has an entry in this host failed; undefined when none did. */
export function failedRequirement(requires: readonly string[] = [], failed: readonly { id: string }[]): string | undefined {
  const r = requires.find(id => failed.some(f => f.id === id))
  return r === undefined ? undefined : inactive(r)
}

/**
 * Activates the entries of `list` that are on, with the api `apiFor` builds per extension; everything registered goes into
 * `store`, in a store per extension that `owned` (when given) keeps by id.
 */
export function activateExtensions<A>(list: readonly ExtensionEntry<A>[], apiFor: (id: string) => A, store: DisposableStore, states: ExtensionStates, owned?: Map<string, DisposableStore>, onError?: (id: string, error: unknown) => void): ActivationResult {
  const { ordered, disabled, failed } = activationOrder(list, states)
  const active: string[] = []
  for (const e of ordered) {
    const blocked = failedRequirement(e.manifest.requires, failed)
    if (blocked) { failed.push({ id: e.manifest.id, error: blocked }); continue }
    const own = new DisposableStore()
    try {
      for (const d of e.activate(apiFor(e.manifest.id)) ?? []) own.add(d)
      if (e.deactivate) { const deactivate = e.deactivate; own.add(toDisposable(() => deactivate())) }
      store.add(own)
      owned?.set(e.manifest.id, own)
      active.push(e.manifest.id)
    } catch (err) {
      own.dispose()
      const error = err instanceof Error ? err.message : String(err)
      console.error(`extensão ${e.manifest.id}: falha ao ativar: ${error}`)
      failed.push({ id: e.manifest.id, error })
      try { onError?.(e.manifest.id, err) } catch { /* reporting never changes the outcome */ }
    }
  }
  return { active, disabled, failed }
}
