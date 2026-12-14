// The rows of the "Extensões" screen (F9 decision 13), one per extension of the catalog, whatever its hosts; a builtin or
// a companion has one only when it failed. The switch shows what the person wants (a choice in settings.json, or the
// default; app/shared/ext-state.ts); what runs now is said only when it differs (stateText). A change takes effect at "Reiniciar o app"
// (decision 3), so a row whose next start differs from what runs says so. One from outside that could not even join the catalog
// has a row of its own, with no switch. Pure (rows and texts), unit-tested.
import type { ExtensionSummary, Host } from '../../extensions/types.ts'
import type { ExtensionStates } from '../shared/ext-activation.ts'
import type { ExtensionStatus } from '../shared/ext-state.ts'
import type { ExternalReport } from '../shared/external-faults.ts'

/** `unloaded`: from outside, it is on and cannot run as it is installed. `fault`: from outside, the tether turned it off for what it did. */
export type ExtensionState = 'enabled' | 'disabled' | 'failed' | 'unloaded' | 'fault'

export interface ExtensionRow {
  /** Unique in the screen. */
  key: string
  id: string
  displayName: string
  version: string
  description: string
  hosts: Host[]
  /** Takes a choice of the person (it has a switch): its level is `default` or none. */
  choosable: boolean
  /** How it runs now (since the app started). */
  state: ExtensionState
  /** What the switch shows: the person's choice or the default, before the requirements. */
  wanted: boolean
  /** What the next start changes in how it runs (its own choice, or one of an extension it depends on); absent when nothing. */
  pending?: string
  /** Why it failed, or what it lacks to be on. */
  reason?: string
}

/** How it runs now, only when the switch does not already say it: it failed, or it runs otherwise than it is wanted. */
export function stateText({ state, wanted }: Pick<ExtensionRow, 'state' | 'wanted'>): string | undefined {
  if (state === 'failed') return 'Falhou ao ativar'
  if (state === 'unloaded') return 'Não carregou'
  if (state === 'fault') return 'Desligada por falha'
  if (wanted === (state === 'enabled')) return undefined
  return wanted ? 'Parada' : 'Ainda em execução'
}

const PENDING_VERB: Record<ExtensionStatus['state'], string> = {
  on: 'Liga',
  off: 'Desliga',
  error: 'Vai falhar ao ligar',
}

const restartsOf = (hosts: readonly Host[]): string => (hosts.includes('daemon') ? '"Reiniciar o tetherd…" e "Reiniciar o app"' : '"Reiniciar o app"')

/** What the next start changes, and what it takes: an extension with a daemon part also needs the tetherd restarted. */
export function pendingLabel(state: ExtensionStatus['state'], hosts: readonly Host[]): string {
  return `${PENDING_VERB[state]} depois de ${restartsOf(hosts)}.`
}

const listFormat = new Intl.ListFormat('pt-BR', { type: 'conjunction' })

/** Why a state is in error. */
function errorReason(error: NonNullable<ExtensionStatus['error']>, names: string): string {
  const many = error.ids.length > 1
  if (error.kind === 'cycle') return 'Motivo: depende de si mesma.'
  if (error.kind === 'unknown') return `Motivo: precisa de ${names}, que não ${many ? 'existem' : 'existe'}.`
  return `Motivo: precisa de ${names}, que ${many ? 'falharam' : 'falhou'}.`
}

/** What a blocked extension lacks; `later`: it is so only from the next start on. */
function blockedReason(names: string, many: boolean, later: boolean): string {
  if (later) return `Depois de reiniciar, ${names} ${many ? 'estarão desligadas' : 'estará desligada'}, e esta extensão precisa ${many ? 'delas' : 'dela'}.`
  return `Precisa de ${names}, que ${many ? 'estão desligadas' : 'está desligada'}.`
}

/**
 * `failed`: what each process said failed to activate (the first error is shown). `next`: the states settings.json asks
 * for now. `inWindow` and `inMain`: the ones each process activated with; main outlives the window, so they may differ.
 * An extension is compared only with the processes it runs in (main also runs the daemon side of the agents).
 * `external`: what main says of the ones from outside; its cause is the one to show, before what each process said.
 */
export function extensionRows(catalog: readonly ExtensionSummary[], failed: readonly { id: string; error: string }[], next: ExtensionStates, inWindow: ExtensionStates = next, inMain: ExtensionStates = inWindow, external?: ExternalReport): ExtensionRow[] {
  const names = new Map(catalog.map(m => [m.id, m.displayName]))
  const namesOf = (ids: readonly string[]): string => listFormat.format(ids.map(id => names.get(id) ?? id))
  const rows = new Map<string, ExtensionRow>()
  for (const m of catalog) {
    const then = next.get(m.id)
    if (!then) continue
    const running = [
      ...(m.hosts.includes('renderer') ? [inWindow.get(m.id)] : []),
      ...(m.hosts.some(h => h !== 'renderer') ? [inMain.get(m.id)] : []),
    ].filter(s => s !== undefined)
    // When the processes differ, the one the next start changes says how it runs.
    const changed = running.find(s => s.state !== then.state)
    const broken = running.find(s => s.state === 'error')
    const failure = running.some(s => s.state === 'on') ? failed.find(f => f.id === m.id) : undefined
    const row: ExtensionRow = {
      key: m.id, id: m.id, displayName: m.displayName, version: m.version, description: m.description ?? '', hosts: [...m.hosts],
      choosable: then.level === 'default' || then.level === 'none',
      state: broken || failure ? 'failed' : (changed ?? then).state === 'on' ? 'enabled' : 'disabled',
      wanted: then.wanted,
    }
    if (changed) row.pending = pendingLabel(then.state, m.hosts)
    const error = broken?.error ?? (failure ? undefined : then.error)
    if (error) row.reason = errorReason(error, namesOf(error.ids))
    else if (failure) row.reason = `Motivo: ${failure.error}`
    const blocked = external?.blocked.find(b => b.id === m.id)
    const fault = external?.faults.find(f => f.id === m.id)
    if (blocked) {
      if (row.state !== 'disabled') row.state = 'unloaded'
      row.reason = `Motivo: ${blocked.error}`
    } else if (fault && !row.wanted) {
      row.state = 'fault'
      row.reason = `Motivo: ${fault.error}`
      if (row.pending) {
        if (m.hosts.length > 1) row.pending = `O que resta dela para depois de ${restartsOf(m.hosts)}.`
        else delete row.pending
      }
    } else if (failure && then.state === 'on' && external?.ids.includes(m.id)) row.pending = pendingLabel('on', m.hosts) // she turned it on again
    rows.set(m.id, row)
  }
  for (const row of rows.values()) {
    const missing = next.get(row.id)?.blockedBy
    if (!missing) continue
    const stopped = (r: ExtensionRow | undefined): boolean => r?.state === 'disabled' || (r?.state === 'fault' && !r.pending)
    const later = [row.id, ...missing].some(id => !stopped(rows.get(id)))
    const blocked = blockedReason(namesOf(missing), missing.length > 1, later)
    row.reason = row.reason ? `${row.reason.replace(/\.?$/, '.')} ${blocked}` : blocked
  }
  const apart = (external?.apart ?? []).map((a, i): ExtensionRow => ({
    key: `apart-${i}`, id: a.id, displayName: a.displayName ?? a.id, version: '', description: '', hosts: [], choosable: false, state: 'unloaded', wanted: true, reason: `Motivo: ${a.error}`,
  }))
  return [...[...rows.values()].filter(r => r.choosable || r.state === 'failed'), ...apart].sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'))
}
