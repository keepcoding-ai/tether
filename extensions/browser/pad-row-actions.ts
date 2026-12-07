// The Browser pad's own action on a group's header, through the mold's groupExtra (app/renderer/resource-pad.ts): the agent's "⋯"
// (brake, see, and the mold's "Fechar tudo"). The rows' bar (✕ fechar, 👁 espiar, ⋯) is the mold's own (manage.actions in renderer.ts).
// The button has no listener of its own: the mold's one click listener per list hands it to the pad (onGroupActivate), which reads
// its `data-act`; the menu opens through ui.menus.context.
import { icon, type IconName } from '../../app/renderer/icons.ts'
import { padAgentActions } from './pad-rules.ts'
import { isPersonOwned } from './tab-rules.ts'

export type PadRowAct = 'group-menu'

/** The row button a click landed on (its action and the element, for a menu under it), if any. */
export function padRowAct(target: EventTarget | null): { act: PadRowAct; el: HTMLElement } | undefined {
  const b = (target as Element | null)?.closest?.<HTMLElement>('[data-act]')
  return b ? { act: b.dataset.act as PadRowAct, el: b } : undefined
}

function rowButton(act: PadRowAct, label: string, glyph?: IconName): HTMLButtonElement {
  const b = document.createElement('button')
  b.className = glyph ? 'rpad-btn br-rpad-icon' : 'rpad-btn'
  b.type = 'button'
  b.dataset.act = act
  if (glyph) { b.append(icon(glyph)); b.title = label; b.setAttribute('aria-label', label) } else b.textContent = label
  return b
}

/**
 * A group header's actions: an agent's "⋯" (brake, see, "Fechar tudo") while it has open tabs. `known`: the agent is in the tether
 * (its pane can be focused), so its name is a link to it (the header wears `is-agent`).
 */
export function padGroupActions(o: { agentName(owner: string): string; known(owner: string): boolean }): {
  create(): HTMLElement
  bind(box: HTMLElement, g: { owner: string; active: number }): void
} {
  return {
    create(): HTMLElement {
      const box = document.createElement('span')
      box.className = 'br-rpad-gacts'
      box.append(rowButton('group-menu', padAgentActions('agente'), 'dots-three'))
      return box
    },
    bind(box: HTMLElement, g: { owner: string; active: number }): void {
      const agent = !isPersonOwned(g.owner)
      const groupMenu = box.firstElementChild as HTMLButtonElement
      groupMenu.hidden = !agent || g.active === 0
      if (agent) { const label = padAgentActions(o.agentName(g.owner)); groupMenu.title = label; groupMenu.setAttribute('aria-label', label) }
      box.parentElement?.classList.toggle('is-agent', agent && o.known(g.owner))
    },
  }
}
