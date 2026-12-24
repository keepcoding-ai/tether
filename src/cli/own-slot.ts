// The CLI's own check for what it does without tetherd (the store on disk, `open --here`, the pause's report file): run inside
// an agent's pane, it acts on that pane only, and in a background process of an agent on none; a shell an agent created is that
// agent's. Who commands whom is known to tetherd alone, so here there is no commanded pane.
import type { SlotCreator } from '../core/event.ts'
import { readSlot } from '../core/store-sync.ts'
import { askerFrom, isPaneAsker } from '../daemon/asker.ts'
import { askerRefusalMessage, madeByAgent } from '../daemon/asker-guard.ts'
import type { Hello } from '../daemon/client.ts'

/**
 * Whether this environment is the person's: outside every pane and process of an agent of `home`, or a shell of her own.
 * `acts`: as whom tetherd takes this terminal, when it was asked (its hello): it knows of a shell an agent commands.
 */
export function actsAsPerson(home: string, env: NodeJS.ProcessEnv, acts?: Hello['acts']): boolean {
  const asker = askerFrom(env, home)
  if (!asker) return true
  if (!isPaneAsker(asker)) return false
  if (acts) return acts === 'person'
  let meta
  try { meta = readSlot(home, asker.slotId) } catch { return true } // not an id of this tether
  return !meta || (meta.agent === 'shell' && !madeByAgent(meta.creator) && !meta.usedByAgents?.length) // a pane of another home, or her own terminal
}

/**
 * Who creates a slot written here without tetherd: the agent of this environment (its pane, or a shell it created or used), or
 * undefined for the person. A shell more than one agent used names none, and so acts for nobody. Throws in a process of an agent.
 */
export function creatorHere(home: string, env: NodeJS.ProcessEnv): SlotCreator | undefined {
  if (actsAsPerson(home, env)) return undefined
  const asker = askerFrom(env, home)
  if (!isPaneAsker(asker)) throw new Error(`${askerRefusalMessage('agent-process', { who: 'unproven' })}.`)
  const meta = readSlot(home, asker.slotId)!
  const ids = new Set(meta.agent === 'shell' ? [...(madeByAgent(meta.creator) ? [meta.creator.slotId] : []), ...(meta.usedByAgents ?? [])] : [meta.slotId])
  const id = ids.size === 1 ? [...ids][0] : undefined
  const name = id === undefined ? undefined : id === meta.slotId ? meta.name : readSlot(home, id)?.name
  return { kind: 'agent', ext: 'cli', ...(id !== undefined ? { slotId: id } : {}), ...(name ? { name } : {}) }
}

/** Throws when this environment is of an agent's pane of `home` and `slotId` is another one. The person's terminal always passes. */
export function onlyOwnSlot(home: string, env: NodeJS.ProcessEnv, slotId: string, acts?: Hello['acts']): void {
  const asker = askerFrom(env, home)
  if (!asker) return
  if (!isPaneAsker(asker)) throw new Error(`${askerRefusalMessage('agent-process', { who: 'unproven' })}.`)
  const own = asker.slotId
  if (own === slotId || actsAsPerson(home, env, acts)) return
  throw new Error(`recusado: este terminal é do agente do slot ${own.slice(0, 8)}, e aqui ele só age na própria guia; nada foi feito no slot ${slotId}.\n`
    + '  Para agir numa guia que você comanda, use o comando com o tetherd rodando e sem --here; para as outras, peça à pessoa.')
}
