// The name of an agent, wherever the issue draws it, leads to that agent's tab. One rule and one wiring, used by every badge.
// The person is never a link; an agent that is not open any more says so instead of pretending to be one.
import { USER } from '../rules.ts'

/** What the app tells about an agent's slot (a view of `ui.agents.get`). */
export interface AgentSeen { alive: boolean; placed?: false }

export interface AgentLinkDeps {
  /** The agent's pane (or live no-pane entry) as the app knows it now; undefined: no such agent. */
  get(slot: string): AgentSeen | undefined
  /** Brings the agent's tab to the front; false when there was nothing to bring. */
  focus(slot: string): boolean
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
  const go = (e: LinkEvent): void => { e.stopPropagation(); e.preventDefault(); deps.focus(slot) }
  box.addEventListener('click', go as (e: never) => void)
  box.addEventListener('keydown', ((e: LinkEvent) => { if (e.key === 'Enter' || e.key === ' ') go(e) }) as (e: never) => void)
  return kind
}
