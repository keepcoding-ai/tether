// Where what an AGENT opens in the app is born: the decision of each path, pure. The daemon answers "which desk" (`place-for-agent`,
// the affinity rule); what each path does with the answer is here. No DOM, no daemon: a table of cases the unit tests walk.

/** What the daemon answers: the desk and why (`PlacementWhy` of core/desk-affinity). */
export interface AgentPlacement { deskId: string; why: string }

/**
 * A link (`tether focus <file>` / `tether://channel/<id>`) followed in the app.
 * `as-today`: the pane is born where the person is looking, as before (and the app takes the front as before); `onScreen` is set
 * when the daemon named that very desk, so what is born there can be remembered as the agent's last desk used.
 * `background`: the pane is born in `deskId`, behind, with the visible desk and the keyboard left alone.
 */
export type LinkBirth = { at: 'as-today'; onScreen?: string } | { at: 'background'; deskId: string }

/**
 * `slot`: the agent the link names (none when the person ran it from her own shell); `answer`: what the daemon said (none when it
 * did not answer); `visible`: the desk on the screen; `known`: the queue desks the app has. Everything that is not a clear answer
 * for another desk is "as today": no agent, no answer, the desk on the screen, a desk the app does not have.
 */
export function linkBirth(slot: string | undefined, answer: AgentPlacement | undefined, visible: string | undefined, known: readonly string[]): LinkBirth {
  if (!slot || !answer) return { at: 'as-today' }
  if (answer.deskId === visible) return { at: 'as-today', onScreen: answer.deskId }
  if (!known.includes(answer.deskId)) return { at: 'as-today' }
  return { at: 'background', deskId: answer.deskId }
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
