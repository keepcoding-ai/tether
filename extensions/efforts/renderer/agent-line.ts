// How the Frentes draw an agent: the shared identity of the app (app/renderer/agent-identity.ts: engine, emblem or letter, in
// the hue the person chose) on the left, its state on the right where the screen manages it (app/shared/pane-state.ts, the
// words every list says). The efforts keep only an agent's id and name, so where the app knows the rest (engine, emblem) is
// bound once by renderer.ts; unbound (a test, a pane drawn alone) the agent is its letter in its automatic hue.
import { identityMark, markOf, rowSeals, stateSealOf, identityOf, type Identity } from '../../../app/renderer/agent-identity.ts'
import type { PaneStateView } from '../../../app/shared/pane-state.ts'
import { beingIdentity } from '../../for-agents/renderer/owner-name.ts'
import { el } from './dom.ts'

export type IdentitySource = (slotId: string, name: string) => Identity

const automatic: IdentitySource = (slotId, name) => identityOf({ kind: '', name, seed: slotId, type: beingIdentity(slotId)?.type })
let source: IdentitySource = automatic

/** Where the Frentes find an agent's identity (the app's slots and emblems); returns the way back to the automatic one. */
export function bindIdentity(from: IdentitySource): { dispose(): void } {
  source = from
  return { dispose: () => { if (source === from) source = automatic } }
}

export const identityFor = (slotId: string, name: string): Identity => source(slotId, name)

/** The mark alone (the square of an agent's emblem or letter, the circle of a soul or the person), for a place with no room for the engine. */
export const agentMark = (slotId: string, name: string): HTMLElement => markOf(identityFor(slotId, name))

/** The CSS colour of an agent's identity (a note's edge): its hue, or its emblem's. */
export function identityColor(slotId: string, name: string): string {
  const m = identityFor(slotId, name).mark
  return m.type === 'letter' ? `hsl(${m.hue} 60% 55%)` : `var(--x-${m.emblem.color})`
}

/** `{engine}{emblem|letter} {name} … {state}`: one line for an agent; with no `state` only the identity and the name. */
export function agentLine(slotId: string, name: string, state?: PaneStateView): HTMLElement {
  const id = identityFor(slotId, name)
  const root = el('span', 'ef-who arow')
  const nm = el('span', 'ef-who-nm aid-name', name)
  root.append(identityMark(id), nm)
  if (state) root.append(rowSeals([stateSealOf(state)]))
  return root
}
