// Where what an AGENT opens in the app is born: the decision of each path, pure. The daemon answers "which desk" (`place-for-agent`,
// the affinity rule); what each path does with the answer is here. No DOM, no daemon: a table of cases the unit tests walk.

/** What the daemon answers: the desk and why (`PlacementWhy` of core/desk-affinity). */
export interface AgentPlacement { deskId: string; why: string }

/**
 * A link (`tether focus <file>` / `tether://channel/<id>`) followed in the app.
 * `as-today`: the pane is born where the person is looking and takes the front (the person's own link, or no desk to be quiet in);
 * `onScreen` is set when the daemon named that very desk, so what is born there can be remembered as the agent's last desk used.
 * `background`: the pane is born in `deskId` (which may be the desk on the screen), behind: the visible desk, the active tab and the
 * keyboard are left alone. `front` (the agent asked `--front`): after it is born there, the app brings it forward as today.
 */
export type LinkBirth = { at: 'as-today'; onScreen?: string } | { at: 'background'; deskId: string; front: boolean }

/**
 * `slot`: the agent the link names (none when the person ran it from her own shell); `answer`: what the daemon said (none when it
 * did not answer); `visible`: the desk on the screen; `known`: the queue desks the app has; `front`: the link asked for the front.
 *
 * Nothing comes to the front unasked: an agent's link without `front` is born behind in the desk the service names, also when that is
 * the desk on the screen; when the answer is missing or names a desk the app lacks, in the desk on the screen if it is a queue desk.
 * With `front` it is as M4b left it (another desk: born there, then brought forward; the desk on the screen: as today). Without a
 * slot (her own shell), or with no queue desk to be quiet in, it is as today.
 */
export function linkBirth(slot: string | undefined, answer: AgentPlacement | undefined, visible: string | undefined, known: readonly string[], front = false): LinkBirth {
  if (!slot) return { at: 'as-today' }
  const named = answer && known.includes(answer.deskId) ? answer.deskId : undefined
  if (front) {
    if (answer && answer.deskId === visible) return { at: 'as-today', onScreen: answer.deskId }
    return named ? { at: 'background', deskId: named, front: true } : { at: 'as-today' }
  }
  const quietIn = named ?? (visible && known.includes(visible) ? visible : undefined)
  return quietIn ? { at: 'background', deskId: quietIn, front: false } : { at: 'as-today' }
}


/**
 * A new tab of an agent's browser: in the desk the daemon names, behind, or `undefined` for the Browser desk (as before).
 * `on-screen` says the agent commands no desk and has no pane in one; `system-fallback` that the rule had only a system desk to
 * offer (the person looking at the Browser desk, say): neither is a desk of the agent's, so the tab stays in the Browser desk.
 */
export function browserTabDesk(answer: AgentPlacement | undefined, known: readonly string[]): string | undefined {
  if (!answer || answer.why === 'on-screen' || answer.why === 'system-fallback') return undefined
  return known.includes(answer.deskId) ? answer.deskId : undefined
}
