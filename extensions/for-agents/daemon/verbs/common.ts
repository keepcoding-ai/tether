// What every verb of `agents` shares: the dependencies the verbs read, the pane's resolution by id or name, the checks in the
// order the contract's table lists them (ownership, inventory, conductor), and the error shape. An error is a `ConductError`
// thrown anywhere below a verb; `verbs.ts` turns it into the verb's error result (`isError`, `data.error` = the code), the
// same for the CLI and the MCP tool because both read the same `VerbResult`.
import { isBeingId } from '../../../../src/daemon/beings/id.ts'
import type { TetherDaemon, VerbCaller, VerbResult } from '../../../../src/daemon/ext-api.ts'
import type { DeskMap, DeskMapPane } from '../../../../src/daemon/protocol.ts'
import { ConductError, conductorRegistry, type Conductor, type ConductorAct, type ConductorTarget } from '../../conductor-api.ts'
import { capabilityOn, OBJECT_KEYS, relationOf, type CapabilityId, type Effective, type Inventory, type OwnerId } from '../../rules.ts'
import type { ScreenReaders } from '../../screen/index.ts'
import type { DirectService } from '../direct.ts'
import type { WriteGate } from '../guard.ts'
import { ownerName } from '../owner.ts'
import type { OwnershipStore } from '../ownership.ts'
import type { PendingCommands } from './command.ts'
import type { SleepBridge } from './hibernate.ts'
import type { Openings } from '../opening.ts'
import type { WithYou } from '../with-you.ts'

export type VerbApi = Pick<TetherDaemon, 'slots' | 'desks' | 'delivery' | 'attention' | 'objects' | 'agents' | 'profiles' | 'io' | 'home' | 'log' | 'events' | 'requests' | 'context'> & Partial<Pick<TetherDaemon, 'reach'>>

export interface VerbDeps {
  api: VerbApi
  store: OwnershipStore
  gate: WriteGate
  readers: ScreenReaders
  pending: PendingCommands
  /** The bridge to the app's sleep of panes (hibernate). */
  sleep: SleepBridge
  /** The panes whose prompt was not seen yet (`agents open`); absent in tests that do not build it. */
  openings?: Openings
  /** The pane that stays with the person (`agents request`); absent in tests that do not build it. */
  withYou?: WithYou
  /** The controls of the agents (`agents controls`); absent in tests that do not build it. */
  direct?: Pick<DirectService, 'controls' | 'control'>
}

/** One verb of the `agents` namespace, before it is registered (verbs.ts adds the namespace and the shared handling). */
export interface VerbDef {
  name: string
  description: string
  help: string
  input: Record<string, unknown>
  positional?: readonly string[]
  /**
   * Whether the call needs the caller's proof of identity: anyone may name another's slot, so only a pure read runs without it
   * (verbs.ts refuses the rest). Required, so a new verb has to say it; a function decides by the raw arguments.
   */
  needsProof: boolean | ((args: Record<string, unknown>) => boolean)
  run(deps: VerbDeps, caller: VerbCaller, args: Record<string, unknown>): Promise<VerbResult>
}

export const GUIA_PROP = { type: 'string', description: "The pane: its slot id, or its name when it is unique among the panes of yours." }

// ---- results ----------------------------------------------------------------------------------

const NOT_PROVEN = 'não provado pela sonda'

/** A success: the text the agent reads and the structured data. `proven: false` marks an act no probe proved on its engine. */
export function ok(text: string, data: Record<string, unknown>, proven = true): VerbResult {
  return proven ? { text, data } : { text: `${text} (${NOT_PROVEN})`, data: { ...data, proven: false } }
}

export function fail(code: string, message: string, extra: Record<string, unknown> = {}): VerbResult {
  return { text: `${code}: ${message}`, data: { error: code, ...(code === 'spawn-failed' ? { reason: message } : {}), ...extra }, isError: true }
}

/** Any error becomes the verb's error result: one with a `code` keeps it, anything else is a bug and answers `internal`. */
export function failOf(e: unknown): VerbResult {
  const code = (e as { code?: unknown } | null)?.code
  const message = (e as Error | null)?.message ?? String(e)
  const extra = (e as { extra?: Record<string, unknown> } | null)?.extra
  return typeof code === 'string' && code ? fail(code, message, extra ?? {}) : fail('internal', message)
}

export function refuse(code: string, message: string, extra?: Record<string, unknown>): never {
  throw Object.assign(new ConductError(code, message), extra ? { extra } : {})
}

// ---- arguments --------------------------------------------------------------------------------

export function wantString(args: Record<string, unknown>, key: string): string {
  const v = args[key]
  if (typeof v !== 'string' || v === '') refuse('bad-request', `${key}: texto obrigatório`)
  return v
}

export function optString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key]
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string') refuse('bad-request', `${key}: esperava texto`)
  return v
}

export function optFlag(args: Record<string, unknown>, key: string): boolean {
  const v = args[key]
  if (v === undefined || v === null) return false
  if (typeof v !== 'boolean') refuse('bad-request', `${key}: esperava true ou false`)
  return v
}

export function optNumber(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key]
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'number' || !Number.isFinite(v)) refuse('bad-request', `${key}: esperava um número`)
  return v
}

// ---- panes ------------------------------------------------------------------------------------

/** Every pane of the map outside the desks: `drawer` is only the first of the drawers. */
export function drawerPanes(map: DeskMap | undefined): DeskMapPane[] {
  return [...new Map([...(map?.drawer ?? []), ...(map?.drawers ?? []).flatMap((d) => d.panes)].map((p) => [p.id, p])).values()]
}

/** The pane's type in the desk map (a slot's pane: 'terminal'); a slot with no pane yet reads as 'terminal'. */
export function paneTypeOf(deps: VerbDeps, paneId: string): string | undefined {
  const map = deps.api.desks.map()
  const hit = map?.desks.flatMap((d) => d.panes).find((p) => p.id === paneId) ?? drawerPanes(map).find((p) => p.id === paneId)
  return hit?.type ?? (deps.api.slots.get(paneId) ? 'terminal' : undefined)
}

/** A fresh target: the slot is read now, never kept from an earlier call. */
export function targetOf(deps: VerbDeps, paneId: string): ConductorTarget {
  const slot = deps.api.slots.get(paneId)
  return { paneId, type: paneTypeOf(deps, paneId) ?? 'unknown', ...(slot ? { slot } : {}) }
}

/** The name of a pane, or of a being. */
export function paneName(deps: VerbDeps, paneId: string): string { return ownerName(deps.api, paneId) }

/** Runs `fn` with the whole tether in sight when the caller is a being (reach.ts): for the tether's own work, not the being's sight. */
export function outside<T>(deps: Pick<VerbDeps, 'api'>, fn: () => T): T { return deps.api.reach ? deps.api.reach.outside(fn) : fn() }

/** The caller's own pane, for a verb called with no `guia`. A being has none. */
export function ownPaneOf(caller: VerbCaller): string {
  if (caller.being) refuse('bad-request', 'diga a guia (guia): você vive fora do tether e não tem uma guia própria')
  return caller.slotId
}

/** Resolves `guia` (an id, else a name unique in `pool`). Undefined when nothing matches; `ambiguous` when a name repeats. */
export function resolveIn(deps: VerbDeps, pool: Iterable<string>, guia: string): string | undefined {
  const ids = [...pool]
  if (ids.includes(guia)) return guia
  const named = ids.filter((id) => paneName(deps, id) === guia)
  if (named.length > 1) refuse('ambiguous', `mais de uma guia se chama ${JSON.stringify(guia)}`, { options: named.map((id) => ({ id, name: paneName(deps, id) })) })
  return named[0]
}

/**
 * The panes an owner has to do with: given to it, in its desks, or its own; for a being that reaches every desk, all there are.
 * A superset; `relationOf` says what it may do.
 */
export function poolOf(deps: VerbDeps, owner: OwnerId): Set<string> {
  if (deps.store.commandsAll(owner)) {
    const map = deps.api.desks.map()
    return new Set([...(map?.desks.flatMap((d) => d.panes) ?? []), ...drawerPanes(map)].map((p) => p.id).concat(deps.api.slots.list().map((s) => s.slotId)))
  }
  const pool = deps.store.panesOf(owner)
  if (isBeingId(owner)) pool.delete(owner) // a being is no pane
  return pool
}

export function relation(deps: VerbDeps, owner: OwnerId, paneId: string): { eff: Effective; rel: 'command' | 'view' | undefined } {
  const eff = deps.store.effectiveFor(owner, paneId)
  return { eff, rel: relationOf(eff, owner) }
}

/** Whether `who` may do `cap` on a pane. The inventory says what an owner may do; the person's power is not bound by it. */
export function capOn(deps: Pick<VerbDeps, 'store'>, who: OwnerId, cap: CapabilityId, paneId: string): boolean {
  const inv = deps.store.inventoryOf(paneId)
  return capabilityOn(cap, inv.desk, inv.pane, deps.store.effectiveOf(paneId).via) || deps.store.asPerson(who)
}

/** The same for a desk's own line. */
export function deskCapOn(deps: VerbDeps, who: OwnerId, cap: CapabilityId, deskId: string): boolean {
  return capabilityOn(cap, deps.api.objects.get<Inventory>('desk', deskId, OBJECT_KEYS.inventory)) || deps.store.asPerson(who)
}

/** The capabilities that are off for `who` on a pane, among those a conductor or the desk offers it. */
export function offOf(deps: VerbDeps, who: OwnerId, paneId: string): CapabilityId[] {
  const ids = new Set<CapabilityId>(['open-close', 'give-revoke'])
  for (const c of conductorRegistry.capabilitiesOf(targetOf(deps, paneId))) ids.add(c.id)
  return [...ids].filter((id) => !capOn(deps, who, id, paneId))
}

/**
 * The checks of a verb that acts on a pane, in the table's order: the pane is one the caller commands (`not-commanded`), its
 * inventory has the capability on (`off`). Returns what the verb needs next.
 */
export function commanded(deps: VerbDeps, caller: VerbCaller, guia: string, cap: CapabilityId | undefined): { paneId: string; eff: Effective; target: ConductorTarget } {
  const paneId = resolveIn(deps, poolOf(deps, caller.slotId), guia)
  if (paneId === undefined) refuse('not-commanded', `nenhuma guia sua se chama ${JSON.stringify(guia)}`)
  const { eff, rel } = relation(deps, caller.slotId, paneId)
  if (rel !== 'command') refuse('not-commanded', rel === 'view' ? `a guia ${paneName(deps, paneId)} só pode ser vista por você` : `a guia ${paneName(deps, paneId)} não é sua`)
  if (cap !== undefined && !capOn(deps, caller.slotId, cap, paneId)) refuse('off', `${cap} está desligado nesta guia`)
  return { paneId, eff, target: targetOf(deps, paneId) }
}

/**
 * Before acting on a pane: a pane the app suspended to save resources is resumed first and the act waits for its agent to be
 * up, so nothing an owner sends is lost. Returns a fresh target (the slot as it is after the wait). A resume the person must
 * decide (a session never confirmed) refuses with `unconfirmed`, like `agents wake`.
 */
export async function awakeTarget(deps: VerbDeps, paneId: string, verb: string): Promise<ConductorTarget> {
  const state = await deps.api.slots.awake(paneId, `agents ${verb}`)
  if (state?.status === 'unconfirmed') refuse('unconfirmed', `a guia ${paneName(deps, paneId)} estava suspensa e a sessão dela não foi confirmada, então ela não volta sem uma escolha da pessoa`)
  return targetOf(deps, paneId)
}

/** What a pane with no agent and no terminal is, by its type in the desk map, and what a being runs on it. */
const OTHER_PANES: Readonly<Record<string, { is: string; use: (pane: string) => string }>> = {
  note: { is: 'ela é uma nota', use: (pane) => `leia com command.note.read e escreva com command.note.write, com ${pane}` },
  web: { is: 'ela é uma guia do navegador', use: (pane) => `command.browser.page-state, com ${pane}, diz o título, o endereço e se a página carregou` },
}

/**
 * The `no-conductor` refusal, for a pane already known to be within the caller's reach: `why`, what the pane is, and, for a
 * being, which function serves it. Only a being has `find` and `run`; an agent in a pane has the verbs alone, so it is told
 * no function. A terminal, or a pane the map does not show, gets `why` alone.
 */
export function refuseNoConductor(target: ConductorTarget, caller: Pick<VerbCaller, 'being'> | undefined, why = 'nenhum condutor sabe comandar esta guia'): never {
  if (target.type === 'terminal' || target.type === 'unknown') refuse('no-conductor', why)
  const known = Object.hasOwn(OTHER_PANES, target.type) ? OTHER_PANES[target.type] : undefined
  const is = known?.is ?? `ela não é de agente nem de terminal, é do tipo ${JSON.stringify(target.type)}`
  const use = known?.use(`pane: ${JSON.stringify(target.paneId)}`) ?? 'procure com find a função que faz o que você quer'
  refuse('no-conductor', `${why}; ${is}${caller?.being ? `: ${use}` : ''}`)
}

/** The conductor that does `act` on the target: none in the chain = `no-conductor`; the chain lacks the act = `unsupported`. */
export function conductorFor(target: ConductorTarget, act: ConductorAct, caller?: VerbCaller): Conductor {
  const chain = conductorRegistry.chain(target)
  if (chain.length === 0) refuseNoConductor(target, caller)
  const c = conductorRegistry.pick(target, act)
  if (!c) refuse('unsupported', `o condutor desta guia não faz ${act}`)
  return c
}

/** Before typing a text and its Enter into a pane: one whose prompt was not seen yet would take them as the answer to a question of its agent. */
export function refuseWhileOpening(deps: VerbDeps, paneId: string): void {
  if (deps.openings?.has(paneId)) refuse('busy', `a guia ${paneName(deps, paneId)} ainda está abrindo e o prompt do agente não apareceu; nada foi digitado. Veja a tela com agents_read_screen; se for uma pergunta, responda com agents_keys`)
}

/** Records the last act on the pane (the pad's line); a failure of the record never fails the verb. */
export function touch(deps: VerbDeps, paneId: string, owner: OwnerId, verb: string): void {
  deps.store.recordLast(paneId, owner, verb).catch((e: unknown) => deps.api.log(`registrar o último ato de ${paneId} falhou: ${(e as Error).message}`))
}

export function me(deps: VerbDeps, caller: VerbCaller): { id: string; name: string } {
  return { id: caller.slotId, name: paneName(deps, caller.slotId) }
}

/** close and restart act on a slot's process, and never on the caller's own pane (that would end the very call). */
export function mustBeSlot(deps: VerbDeps, paneId: string, caller: VerbCaller): void {
  if (!deps.api.slots.get(paneId)) refuseNoConductor(targetOf(deps, paneId), caller, 'só guias de agente ou de terminal têm processo para parar')
  if (paneId === caller.slotId) refuse('bad-request', 'você não fecha nem reinicia a sua própria guia')
}
