// The Browser pad's actions in view on its rows, through the mold's itemExtra and groupExtra (app/renderer/resource-pad.ts):
// "Reabrir" on a closed tab, "✕" and "⋯" on an open one, "⋯" on an agent's group. They are plain buttons with no listener of
// their own: the mold's one click listener per list hands the clicked button to the pad (onActivate / onGroupActivate), which
// reads its `data-act`. A row's "⋯" opens that row's menu through the base (ui.panes.showTabMenu, ui.menus.context); an action
// bar per row would put a ResizeObserver on each row in view of a virtual list that rebinds rows as it scrolls.
import { icon, type IconName } from '../../app/renderer/icons.ts'
import type { ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import { PAD_REOPEN } from './closed-rules.ts'
import { padAgentActions, PAD_TAB_ACTIONS } from './pad-rules.ts'
import { CLOSE_TAB } from './tab-actions.ts'
import { isPersonOwned } from './tab-rules.ts'

export type PadRowAct = 'reopen' | 'close' | 'menu' | 'group-menu'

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

/** A record row's actions: "Reabrir" on a closed tab; "✕" and "⋯" (the tab's menu) on an open one. */
export const padRowActions = {
  create(): HTMLElement {
    const box = document.createElement('span')
    box.className = 'br-rpad-acts'
    box.append(rowButton('reopen', PAD_REOPEN), rowButton('close', CLOSE_TAB, 'x'), rowButton('menu', PAD_TAB_ACTIONS, 'dots-three'))
    return box
  },
  bind(box: HTMLElement, r: ResourceRecord): void {
    const open = r.state === 'active'
    const [reopen, close, tabMenu] = box.children as unknown as HTMLButtonElement[]
    reopen!.hidden = open
    close!.hidden = !open
    tabMenu!.hidden = !open
  },
}

/**
 * A group header's actions: an agent's "⋯" (brake, see, close) while it has open tabs. `known`: the agent is in the tether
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
