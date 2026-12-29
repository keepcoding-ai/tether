// The name of an agent, wherever the issue draws it, leads to that agent's tab. One rule and one wiring, used by every badge.
// The person is never a link; an agent that is not open any more says so instead of pretending to be one.
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { isPeekModifier } from '../../../app/renderer/link-open.ts'
import { beingIdentity } from '../../for-agents/renderer/owner-name.ts'
import { USER } from '../rules.ts'

/** What the app tells about an agent's slot (a view of `ui.agents.get`). */
export interface AgentSeen { alive: boolean; placed?: false }

export interface AgentLinkDeps {
  /** The agent's pane (or live no-pane entry) as the app knows it now; undefined: no such agent. */
  get(slot: string): AgentSeen | undefined
  /** Whether this is a registered being: it is there, with no tab to go to. */
  being?(slot: string): boolean
  /** Brings the agent's tab to the front; false when there was nothing to bring. */
  focus(slot: string): boolean
  /** The desk to wake first when the agent's pane is asleep (its own, or its desk's); undefined: nothing sleeps. */
  sleepingDesk?(slot: string): string | undefined
  /** Wakes a desk (`ui.desks.wake`); resolves once it is awake. */
  wake?(deskId: string): Promise<unknown>
  /** Looks at the agent without leaving (`ui.panes.peek`): Alt+click, and the plain click of an agent with no pane. */
  peek?(slot: string): void
  /** The menu of the agent's name, at the pointer; `opener` reads aria-expanded while it is up. */
  menu?(slot: string, name: string, x: number, y: number, opener: HTMLElement): void
}

/** What `go` does: wakes a sleeping pane's desk, waits, and only then brings the tab forward. */
export async function goToAgent(slot: string, deps: AgentLinkDeps): Promise<void> {
  const desk = deps.sleepingDesk?.(slot)
  if (desk !== undefined && deps.wake) { try { await deps.wake(desk) } catch { /* the focus below still tries */ } }
  deps.focus(slot)
}

export type AgentLinkKind = 'link' | 'person' | 'being' | 'gone'

/** The person and a being are no link; an agent with no pane that is not alive (or unknown) is gone; the rest can be brought forward. */
export function agentLinkKind(slot: string, deps: Pick<AgentLinkDeps, 'get' | 'being'>): AgentLinkKind {
  if (slot === USER) return 'person'
  const seen = deps.get(slot)
  if (!seen && deps.being?.(slot)) return 'being'
  if (!seen || (!seen.alive && seen.placed === false)) return 'gone'
  return 'link'
}

export const agentLinkTitle = (name: string): string => `Ir para a guia de ${name}`
export const AGENT_GONE_TITLE = 'não está mais aberto'

/** The slice of an element the wiring needs (a real element, or the tests' fake cast to one). */
type LinkBox = Pick<HTMLElement, 'title' | 'classList' | 'setAttribute' | 'addEventListener'>
  & { tagName?: string; getBoundingClientRect?(): { left: number; bottom: number } }

/** Turns a badge into a link to the agent's tab, or marks it as gone; the person's badge and a being's are left as they are. Returns what was done. */
export function linkAgent(box: LinkBox, slot: string, name: string, deps: AgentLinkDeps): AgentLinkKind {
  const kind = agentLinkKind(slot, deps)
  if (kind === 'person' || kind === 'being') return kind
  if (kind === 'gone') { box.title = AGENT_GONE_TITLE; return kind }
  box.title = agentLinkTitle(name)
  box.classList.add('is-agent-link')
  // A real button has its role, its tab stop and the click of Enter and Space by itself.
  const native = box.tagName === 'BUTTON'
  if (!native) { box.setAttribute('role', 'link'); box.setAttribute('tabindex', '0') }
  const go = (e: Event): void => {
    e.stopPropagation()
    e.preventDefault()
    // An agent with no pane has no tab to go to.
    if (deps.peek && (isPeekModifier(e as MouseEvent) || deps.get(slot)?.placed === false)) deps.peek(slot)
    else void goToAgent(slot, deps)
  }
  box.addEventListener('click', go)
  box.addEventListener('keydown', (e) => {
    const key = (e as KeyboardEvent).key
    if (key !== 'Enter' && key !== ' ') return
    // The button's own click follows; the key stays here, so a row around does not take Space too.
    if (native) e.stopPropagation()
    else go(e)
  })
  if (deps.menu) box.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const m = e as MouseEvent
    // The keyboard's menu key gives no pointer: the menu opens under the badge.
    const r = m.clientX || m.clientY ? undefined : box.getBoundingClientRect?.()
    deps.menu!(slot, name, r ? r.left : m.clientX, r ? r.bottom : m.clientY, box as HTMLElement)
  })
  return kind
}

/** The app's side of the deps: the pane's state, the desk to wake (the pane's own, or its hibernated desk) and the focus. */
export function agentLinkDeps(ui: Pick<TetherUi, 'agents' | 'desks'>): AgentLinkDeps {
  return {
    get: (slot) => ui.agents.get(slot),
    being: (slot) => beingIdentity(slot) !== undefined,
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
