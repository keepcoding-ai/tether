// The rows of the "Extensões" screen (F9 decision 13), one per extension of the catalog, whatever its hosts; a builtin or
// a companion has one only when it failed. The switch shows what the person wants (a choice in settings.json, or the
// default; app/shared/ext-state.ts); what runs now is said only when it differs (stateText). A change takes effect at "Reiniciar o app"
// (decision 3), so a row whose next start differs from what runs says so. One from outside that could not even join the catalog
// has a row of its own, with no switch; one installed since the app started has one too, and one taken out keeps its row only
// while it still runs, as does a retired one (ExtensionManifest.retired) that was turned off, which cannot be turned on again. Pure (rows and texts), unit-tested.
import type { ExtensionManifest, ExtensionSummary, Host } from '../../extensions/types.ts'
import { NOTHING_OUTSIDE, NOWHERE_ELSE, PATH_MAX, plainName, plainText, REASON_MAX, TEXT_MAX, VERSION_MAX, type Elsewhere, type ElsewhereItem, type OutsideList, type OutsideView } from '../shared/extension-install.ts'
import { isExternalId } from '../shared/installed-extensions.ts'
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
  /** From outside the product: what can be done with it. */
  outside?: OutsideActs
}

export interface OutsideActs {
  /** The folder it was installed from; absent: the registry does not say it in a way that holds. */
  source?: string
  update: boolean
  /** As far as the tether knows, its code is on this computer alone. */
  onlyHere?: true
  /** The same, and the folder it came from is gone: where the installed copy is, as it is on the disk. */
  onlyCopy?: string
  /** The version "Voltar à versão anterior" goes back to. */
  previous?: string
  remove: boolean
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

const union = (a: readonly Host[], b: readonly Host[]): Host[] => [...new Set([...a, ...b])]

/** The extensions the next start will have: `catalog` (this start's) with what the person installed, updated and took out since. */
export function nextCatalog<M extends ExtensionSummary & Pick<ExtensionManifest, 'requires'>>(catalog: readonly M[], outside: OutsideList): (M | ExtensionSummary & Pick<ExtensionManifest, 'requires'>)[] {
  const swapped = outside.installed.filter(o => o.run !== 'same')
  const out = new Set([...outside.removed, ...swapped.map(o => o.id)])
  return [...catalog.filter(m => !out.has(m.id)), ...swapped.map(summaryOfView)]
}

const summaryOfView = (o: OutsideView): ExtensionSummary & Pick<ExtensionManifest, 'requires'> => ({
  id: o.id, version: o.version, displayName: o.displayName, hosts: [...o.hosts], ...(o.description ? { description: o.description } : {}), ...(o.requires ? { requires: o.requires } : {}),
})

export const ONLY_HERE = 'O código desta extensão só existe neste computador. Guarde a pasta em um repositório seu.'
export const ONLY_COPY = 'A pasta de origem não está mais aqui: a cópia instalada é a única que o tether conhece. Guarde-a em um repositório seu.'

/** Only when her other machines are known, none of them has it, and its folder is in no other place the disk tells of. */
const isOnlyHere = (o: OutsideView, elsewhere: Elsewhere): boolean => elsewhere.known && !o.mayBeElsewhere && !elsewhere.items.some(x => x.id === o.id)

const actsOf = (o: OutsideView, elsewhere: Elsewhere): OutsideActs => ({ source: o.source, update: true, remove: true, ...(!isOnlyHere(o, elsewhere) ? {} : o.onlyCopy !== undefined ? { onlyCopy: o.onlyCopy } : { onlyHere: true }), ...(o.previous !== undefined ? { previous: o.previous } : {}) })

/** The author's texts of one from outside, as they are shown everywhere in this screen. */
const plainSummary = <T extends Pick<ExtensionSummary, 'id' | 'displayName' | 'version' | 'description'>>(m: T): T => ({
  ...m, displayName: plainName(m.displayName, m.id), version: plainText(m.version, VERSION_MAX), ...(m.description ? { description: plainText(m.description, TEXT_MAX) } : {}),
})
const plainView = (o: OutsideView): OutsideView => ({
  ...plainSummary(o), source: plainText(o.source, PATH_MAX), ...(o.previous !== undefined ? { previous: plainText(o.previous, VERSION_MAX) } : {}),
})
const reasonText = (error: string): string => `Motivo: ${plainText(error, REASON_MAX)}`

/**
 * The row of one whose build changed since the app started. What the old one did wrong says nothing of the new one: while the
 * old one runs, the row says which version waits; with nothing of it running, the row is already the new one's.
 */
function swappedRow(row: ExtensionRow, o: OutsideView, then: ExtensionStatus, runs: boolean, names: (ids: readonly string[]) => string): ExtensionRow {
  const hosts = union(row.hosts, o.hosts)
  const { pending: _pending, reason: _reason, ...rest } = row
  const next: ExtensionRow = { ...rest, state: runs ? 'enabled' : 'disabled' }
  if (!runs) Object.assign(next, { version: o.version, displayName: o.displayName, hosts: [...o.hosts], ...(o.description ? { description: o.description } : {}) })
  if (runs && then.state === 'on') next.pending = `A versão ${o.version} entra no lugar desta depois de ${restartsOf(hosts)}.`
  else if (runs || then.state !== 'off') next.pending = pendingLabel(then.state, hosts)
  if (then.error) next.reason = errorReason(then.error, names(then.error.ids))
  return next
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
 * `outside`: the ones from outside as they are installed now; with one that changed, `next` is of `nextCatalog`.
 * `elsewhere`: what the lists of her other machines say.
 * The texts of the ones from outside are their author's: here they become plain, for the rows, the reasons and what is made of them.
 */
export function extensionRows(all: readonly ExtensionSummary[], failed: readonly { id: string; error: string }[], next: ExtensionStates, inWindow: ExtensionStates = next, inMain: ExtensionStates = inWindow, external?: ExternalReport, outside: OutsideList = NOTHING_OUTSIDE, elsewhere: Elsewhere = NOWHERE_ELSE): ExtensionRow[] {
  const theirs = new Set([...external?.ids ?? [], ...outside.installed.map(o => o.id), ...outside.removed])
  const catalog = all.map(m => (theirs.has(m.id) ? plainSummary(m) : m))
  const installed = outside.installed.map(plainView)
  const views = new Map(installed.map(o => [o.id, o]))
  const fresh = installed.filter(o => o.run === 'new').map(summaryOfView)
  const names = new Map([...catalog, ...fresh].map(m => [m.id, m.displayName]))
  const namesOf = (ids: readonly string[]): string => listFormat.format(ids.map(id => names.get(id) ?? plainName(id, id)))
  const rows = new Map<string, ExtensionRow>()
  const leaving: ExtensionRow[] = []
  for (const m of [...catalog.filter(m => !fresh.some(f => f.id === m.id)), ...fresh]) {
    const view = views.get(m.id)
    const ranIn = [
      ...(m.hosts.includes('renderer') ? [inWindow.get(m.id)] : []),
      ...(m.hosts.some(h => h !== 'renderer') ? [inMain.get(m.id)] : []),
    ].filter(s => s !== undefined)
    if (outside.removed.includes(m.id)) {
      if (ranIn.some(s => s.state === 'on') && !external?.blocked.some(b => b.id === m.id)) {
        leaving.push({
          key: m.id, id: m.id, displayName: m.displayName, version: m.version, description: m.description ?? '', hosts: [...m.hosts],
          choosable: false, state: 'enabled', wanted: false, pending: `Tirada. O que resta dela para depois de ${restartsOf(m.hosts)}.`,
        })
      }
      continue
    }
    const then = next.get(m.id)
    if (!then) continue
    if (m.retired && !then.wanted) {
      // It cannot be turned on again: no switch, and no row once it stopped.
      if (ranIn.some(s => s.state === 'on')) {
        leaving.push({
          key: m.id, id: m.id, displayName: m.displayName, version: m.version, description: m.description ?? '', hosts: [...m.hosts],
          choosable: false, state: 'enabled', wanted: false, pending: pendingLabel('off', m.hosts),
        })
      }
      continue
    }
    // One installed since the app started runs nowhere, whatever this window's states say of an id it did not know.
    const running: ExtensionStatus[] = view?.run === 'new' ? [{ level: then.level, wanted: false, state: 'off' }] : ranIn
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
    else if (failure) row.reason = theirs.has(m.id) ? reasonText(failure.error) : `Motivo: ${failure.error}`
    const blocked = external?.blocked.find(b => b.id === m.id)
    const fault = external?.faults.find(f => f.id === m.id)
    if (blocked) {
      if (row.state !== 'disabled') row.state = 'unloaded'
      row.reason = reasonText(blocked.error)
    } else if (fault && !row.wanted) {
      row.state = 'fault'
      row.reason = reasonText(fault.error)
      if (row.pending) {
        if (m.hosts.length > 1) row.pending = `O que resta dela para depois de ${restartsOf(m.hosts)}.`
        else delete row.pending
      }
    } else if (failure && then.state === 'on' && external?.ids.includes(m.id)) row.pending = pendingLabel('on', m.hosts) // she turned it on again
    if (view) row.outside = actsOf(view, elsewhere)
    rows.set(m.id, view?.run === 'changed' ? swappedRow(row, view, then, running.some(s => s.state === 'on') && !failure && !blocked, namesOf) : row)
  }
  for (const row of rows.values()) {
    const missing = next.get(row.id)?.blockedBy
    if (!missing) continue
    const stopped = (r: ExtensionRow | undefined): boolean => r?.state === 'disabled' || (r?.state === 'fault' && !r.pending)
    const later = [row.id, ...missing].some(id => !stopped(rows.get(id)))
    const blocked = blockedReason(namesOf(missing), missing.length > 1, later)
    row.reason = row.reason ? `${row.reason.replace(/\.?$/, '.')} ${blocked}` : blocked
  }
  // Told at the start of the app: one that was taken out or put right since has nothing more to say.
  const apart = (external?.apart ?? []).filter(a => outside === NOTHING_OUTSIDE || outside.apart.includes(a.id)).map((a, i): ExtensionRow => ({
    key: `apart-${i}`, id: plainName(a.id, a.id), displayName: plainName(a.displayName ?? a.id, a.id), version: '', description: '', hosts: [], choosable: false, state: 'unloaded', wanted: true, reason: reasonText(a.error),
    ...(isExternalId(a.id) && !views.has(a.id) ? { outside: { update: false, remove: true } } : {}),
  }))
  return [...[...rows.values()].filter(r => r.choosable || r.state === 'failed'), ...leaving, ...apart].sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'))
}

/** What she has on another machine and not here: shown, with the way to today's installation. */
export interface MissingList {
  title: string
  rows: readonly MissingRow[]
  /** How many more there are. */
  more: number
}
export interface MissingRow {
  id: string
  name: string
  /** "1.2.0, ligada". */
  says: string
  versions: readonly string[]
}

const MISSING_MAX = 50
const VERSIONS_MAX = 3
const ON_TEXT: Readonly<Record<ElsewhereItem['on'], string>> = { on: 'ligada', off: 'desligada', some: 'ligada em uma delas' }
const eitherFormat = new Intl.ListFormat('pt-BR', { type: 'disjunction' })
export const versionsText = (versions: readonly string[]): string => eitherFormat.format(versions.slice(0, VERSIONS_MAX).map(v => plainText(v, VERSION_MAX)))

/** `here`: the ids this computer has, whatever state they are in. Undefined: nothing to say. */
export function missingOf(elsewhere: Elsewhere, here: ReadonlySet<string>): MissingList | undefined {
  const all = elsewhere.items.filter(x => isExternalId(x.id) && !here.has(x.id)).map((x): MissingRow => ({
    id: x.id, name: plainName(x.name, x.id), versions: x.versions, says: [versionsText(x.versions), ON_TEXT[x.on]].filter(Boolean).join(', '),
  })).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
  if (!all.length) return undefined
  return { title: elsewhere.machines > 1 ? 'Nas suas outras máquinas você também tem:' : 'Na outra máquina você também tem:', rows: all.slice(0, MISSING_MAX), more: Math.max(0, all.length - MISSING_MAX) }
}

/** The ids this computer has: the tether's own, and the ones from outside on disk, usable or not. One taken out is not here. */
export const hereOf = (catalog: readonly Pick<ExtensionSummary, 'id'>[], outside: OutsideList): Set<string> =>
  new Set([...catalog.map(m => m.id).filter(id => !outside.removed.includes(id)), ...outside.installed.map(o => o.id), ...outside.apart])
