// `agents inventory`: what the owner of a pane or of a desk may do there, as the pad "O que o agente pode" shows and writes it. The
// worth of each line is `capabilityOn` / `paneCapabilityState` (rules.ts), the stored shape is inventory-lines.ts, and who may write
// a line is the store's `inventoryRefusal`.
import { conductorRegistry } from '../../conductor-api.ts'
import { paneCapabilities } from '../../inventory-lines.ts'
import { capabilityOn, DESK_CAPABILITIES, OBJECT_KEYS, paneCapabilityState, relationOf, type CapabilityId, type Inventory } from '../../rules.ts'
import type { ActTarget } from '../ownership.ts'
import { ok, refuse, targetOf, touch, type VerbDef, type VerbDeps } from './common.ts'
import { allowed, missing, namedTarget, TARGET_PROPS, targetName } from './target.ts'

interface Line { id: CapabilityId; label: string; on: boolean; state?: 'desk' | 'on' | 'off' }

function linesOf(deps: VerbDeps, t: ActTarget): Line[] {
  if (t.kind === 'desk') {
    const inv = deps.api.objects.get<Inventory>('desk', t.id, OBJECT_KEYS.inventory)
    return [...paneCapabilities([inv]), ...DESK_CAPABILITIES].map((c) => ({ ...c, on: capabilityOn(c.id, inv) }))
  }
  const { desk, pane } = deps.store.inventoryOf(t.id)
  const { via } = deps.store.effectiveOf(t.id)
  const known = paneCapabilities([desk, pane])
  const more = conductorRegistry.capabilitiesOf(targetOf(deps, t.id)).filter((c) => !known.some((k) => k.id === c.id))
  return [...known, ...more].map((c) => ({ ...c, on: capabilityOn(c.id, desk, pane, via), state: paneCapabilityState(c.id, pane) }))
}

const STATE = { desk: 'como a mesa', on: 'aqui', off: 'aqui' } as const
const lineText = (l: Line): string => `- ${l.id} (${l.label}): ${l.on ? 'ligado' : 'desligado'}${l.state ? `, ${STATE[l.state]}` : ''}`

/** The lines to write, checked against what the target has: all of them good, or none is written. */
function wanted(deps: VerbDeps, t: ActTarget, set: Record<string, unknown>): Record<CapabilityId, boolean | null> {
  const ids = linesOf(deps, t).map((l) => l.id)
  for (const [id, v] of Object.entries(set)) {
    if (!ids.includes(id)) refuse('bad-request', `set: ${JSON.stringify(id)} não é uma linha daqui; as que há: ${ids.join(', ')}`)
    if (v !== null && typeof v !== 'boolean') refuse('bad-request', `set.${id}: esperava true, false ou null`)
  }
  return set as Record<CapabilityId, boolean | null>
}

/** The `set` of a verb that has one: an object with something in it. */
export function optSet(args: Record<string, unknown>): Record<string, unknown> | undefined {
  const { set } = args
  if (set === undefined || set === null) return undefined
  if (typeof set !== 'object' || Array.isArray(set) || Object.keys(set).length === 0) refuse('bad-request', 'set: esperava um objeto com ao menos um campo')
  return set as Record<string, unknown>
}

export const inventoryVerb: VerbDef = {
  name: 'inventory',
  needsProof: true,
  description: "Read what an agent may do on a pane or a desk it commands (its limits, its permissions), or change it with `set`: each line true, false, or null for as it was born (a pane follows its desk). Only the person changes it, and an agent outside the tether: with total reach, any; without, only what limits another agent on what is its own.",
  help: 'Mostra ou muda o que um agente pode numa guia ou numa mesa.',
  input: { type: 'object', properties: { ...TARGET_PROPS, set: { type: 'object', additionalProperties: { type: ['boolean', 'null'] }, description: 'For example { "send": false }.' } } },
  positional: ['guia'],
  async run(deps, caller, args) {
    const who = caller.slotId
    const set = optSet(args)
    const named = namedTarget(deps, who, args)
    let t: ActTarget
    if (set) {
      t = allowed(named, deps.store.inventoryRefusal(who, { kind: named.kind, id: named.id ?? named.ref }, Object.keys(set)))
      await deps.store.setInventory(t, wanted(deps, t, set), who)
      if (t.kind === 'pane') touch(deps, t.id, who, 'inventory')
    } else {
      t = allowed(named, undefined)
      const reads = t.kind === 'desk' ? deps.store.commandsDesk(who, t.id) : t.id === who || relationOf(deps.store.effectiveFor(who, t.id), who) !== undefined
      if (!reads) missing(named)
    }
    const lines = linesOf(deps, t)
    const name = targetName(deps, t)
    return ok([`${t.kind === 'desk' ? 'Mesa' : 'Guia'} ${name}${set ? ', como ficou' : ''}:`, ...lines.map(lineText)].join('\n'), { [t.kind]: { id: t.id, name }, lines })
  },
}
