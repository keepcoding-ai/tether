// The name of an agent, wherever the issue draws it, leads to that agent's tab. One rule and one wiring, used by every badge.
// The person is never a link; an agent that is not open any more says so instead of pretending to be one.
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { USER } from '../rules.ts'

/** What the app tells about an agent's slot (a view of `ui.agents.get`). */
export interface AgentSeen { alive: boolean; placed?: false }

export interface AgentLinkDeps {
  /** The agent's pane (or live no-pane entry) as the app knows it now; undefined: no such agent. */
  get(slot: string): AgentSeen | undefined
  /** Brings the agent's tab to the front; false when there was nothing to bring. */
  focus(slot: string): boolean
  /** The desk to wake first when the agent's pane is asleep (its own, or its desk's); undefined: nothing sleeps. */
  sleepingDesk?(slot: string): string | undefined
  /** Wakes a desk (`ui.desks.wake`); resolves once it is awake. */
  wake?(deskId: string): Promise<unknown>
}

/** What `go` does: wakes a sleeping pane's desk, waits, and only then brings the tab forward. */
export async function goToAgent(slot: string, deps: AgentLinkDeps): Promise<void> {
  const desk = deps.sleepingDesk?.(slot)
  if (desk !== undefined && deps.wake) { try { await deps.wake(desk) } catch { /* the focus below still tries */ } }
  deps.focus(slot)
}

export type AgentLinkKind = 'link' | 'person' | 'gone'

/** The person is no link; an agent with no pane that is not alive (or unknown) is gone; the rest can be brought forward. */
export function agentLinkKind(slot: string, deps: Pick<AgentLinkDeps, 'get'>): AgentLinkKind {
  if (slot === USER) return 'person'
  const seen = deps.get(slot)
  if (!seen || (!seen.alive && seen.placed === false)) return 'gone'
  return 'link'
}

export const agentLinkTitle = (name: string): string => `Ir para a guia de ${name}`
export const AGENT_GONE_TITLE = 'não está mais aberto'

/** Minimal slice of an element the wiring needs (a real element or the tests' fake). */
interface LinkBox {
  title: string
  classList: { add(c: string): void }
  setAttribute(k: string, v: string): void
  addEventListener(type: string, fn: (e: never) => void): void
}
interface LinkEvent { key?: string; preventDefault(): void; stopPropagation(): void }

/** Turns a badge into a link to the agent's tab, or marks it as gone; the person's badge is left as it is. Returns what was done. */
export function linkAgent(box: LinkBox, slot: string, name: string, deps: AgentLinkDeps): AgentLinkKind {
  const kind = agentLinkKind(slot, deps)
  if (kind === 'person') return kind
  if (kind === 'gone') { box.title = AGENT_GONE_TITLE; return kind }
  box.title = agentLinkTitle(name)
  box.classList.add('is-agent-link')
  box.setAttribute('role', 'link')
  box.setAttribute('tabindex', '0')
  const go = (e: LinkEvent): void => { e.stopPropagation(); e.preventDefault(); void goToAgent(slot, deps) }
  box.addEventListener('click', go as (e: never) => void)
  box.addEventListener('keydown', ((e: LinkEvent) => { if (e.key === 'Enter' || e.key === ' ') go(e) }) as (e: never) => void)
  return kind
}

/** The app's side of the deps: the pane's state, the desk to wake (the pane's own, or its hibernated desk) and the focus. */
export function agentLinkDeps(ui: Pick<TetherUi, 'agents' | 'desks'>): AgentLinkDeps {
  return {
    get: (slot) => ui.agents.get(slot),
    focus: (slot) => ui.agents.focus(slot),
    sleepingDesk: (slot) => {
      const pane = ui.agents.get(slot)
      if (!pane || pane.placed === false) return undefined
      const desk = ui.desks.tree().desks.find((d) => d.panes.some((p) => p.id === pane.paneId))
      return desk && (desk.asleep || desk.panes.some((p) => p.id === pane.paneId && p.asleep)) ? desk.id : undefined
    },
    wake: (deskId) => ui.desks.wake(deskId),
  }
}
