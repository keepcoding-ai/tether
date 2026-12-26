// What `agents hand` and `agents inventory` are about: a pane (`guia`) or a desk (`desk`), exactly one. One that is not there is
// answered by `missing`, and so is one the store says the caller does not reach: same code, same words.
import { OBJECT_KEYS, type OwnerId } from '../../rules.ts'
import type { ActTarget, OwnershipRefusal } from '../ownership.ts'
import { GUIA_PROP, optString, outside, paneName, poolOf, refuse, resolveIn, type VerbDeps } from './common.ts'

export const TARGET_PROPS = { guia: GUIA_PROP, desk: { type: 'string', description: 'A desk (id or name), instead of a pane.' } }

/** `ref`: as the caller wrote it; `id`: absent when nothing it could mean is there. */
export interface Named { kind: ActTarget['kind']; ref: string; id?: string }

/** `beings`: a being goes by its id or name too, for one with the person's power. */
export function namedTarget(deps: VerbDeps, who: OwnerId, args: Record<string, unknown>, beings = false): Named {
  const guia = optString(args, 'guia')
  const desk = optString(args, 'desk')
  if ((guia === undefined) === (desk === undefined)) refuse('bad-request', 'diga a guia (guia) ou a mesa (desk), uma só')
  if (desk !== undefined) {
    let id: string | undefined
    try { id = deps.api.desks.pointed(desk).id } catch { /* `missing` answers it */ }
    return { kind: 'desk', ref: desk, ...(id === undefined ? {} : { id }) }
  }
  const marked = beings && deps.store.asPerson(who) ? outside(deps, () => deps.api.objects.entries<unknown>('pane', OBJECT_KEYS.being).map(([id]) => id)) : []
  const id = resolveIn(deps, new Set([...poolOf(deps, who), ...marked]), guia!)
  return { kind: 'pane', ref: guia!, ...(id === undefined ? {} : { id }) }
}

export function missing(t: Named): never {
  if (t.kind === 'desk') refuse('unknown-desk', `a mesa ${t.ref} não existe`)
  refuse('not-commanded', `nenhuma guia sua se chama ${JSON.stringify(t.ref)}`)
}

/** Refuses as the store says, before anything else is told of the target; then the target is there. */
export function allowed(t: Named, why: OwnershipRefusal | undefined): ActTarget {
  if (why && why.code !== 'not-reached') throw why
  if (why || t.id === undefined) missing(t)
  return { kind: t.kind, id: t.id }
}

export function targetName(deps: VerbDeps, t: ActTarget): string {
  if (t.kind === 'pane') return outside(deps, () => paneName(deps, t.id))
  return deps.api.desks.map()?.desks.find((d) => d.id === t.id)?.name ?? t.id
}
