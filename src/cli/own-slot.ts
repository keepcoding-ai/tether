// The CLI's own check for what it does without tetherd (the store on disk, `open --here`, the pause's report file): run inside
// an agent's pane, it acts on that pane only, and in a background process of an agent on none; a shell an agent created is that agent's. Who commands whom is known to tetherd alone, so here there is no commanded pane.
import { readSlot } from '../core/store-sync.ts'
import { askerFrom, isPaneAsker } from '../daemon/asker.ts'
import { askerRefusalMessage } from '../daemon/asker-guard.ts'
import type { Hello } from '../daemon/client.ts'

/**
 * Throws when this environment is of an agent's pane of `home` and `slotId` is another one. The person's terminal always passes.
 * `acts`: as whom tetherd takes this terminal, when it was asked (its hello): it knows of a shell an agent commands.
 */
export function onlyOwnSlot(home: string, env: NodeJS.ProcessEnv, slotId: string, acts?: Hello['acts']): void {
  const asker = askerFrom(env, home)
  if (!asker) return
  if (!isPaneAsker(asker)) throw new Error(`${askerRefusalMessage('agent-process', { who: 'unproven' })}.`)
  const own = asker.slotId
  if (own === slotId) return
  let meta
  try { meta = readSlot(home, own) } catch { return } // not an id of this tether
  if (!meta) return // a pane of another home
  if (meta.agent === 'shell' && meta.creator?.kind !== 'agent' && (acts ?? 'person') === 'person') return // the person's own terminal
  throw new Error(`recusado: este terminal é do agente do slot ${own.slice(0, 8)}, e aqui ele só age na própria guia; nada foi feito no slot ${slotId}.\n`
    + '  Para agir numa guia que você comanda, use o comando com o tetherd rodando e sem --here; para as outras, peça à pessoa.')
}
