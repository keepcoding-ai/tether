// The agent a panel pad belongs to, in its header: the whole identity (agent-identity.ts identityView, compact) as one
// button with the gestures of an identity. The header asks on every render, so it gets a key and builds only when it changed.
import { identityLabel } from './agent-identity-rules.ts'
import { identityOf, identityView, type IdentityInput } from './agent-identity.ts'

export interface PadAgent {
  /** Everything the button shows: kind, emblem or letter, name. Same key: nothing to redraw. */
  key: string
  build(): HTMLElement
}

export interface PadAgentGestures {
  /** Click, Enter, Space: the agent's tab. */
  open(): void
  /** Alt+click: the quick view. */
  peek(from: HTMLElement): void
  /** Right click and the menu key: the identity menu. */
  menu(x: number, y: number, opener: HTMLElement): void
}

export function padAgent(input: IdentityInput, gestures: PadAgentGestures): PadAgent {
  const id = identityOf(input)
  const m = id.mark
  return {
    key: [id.type, id.kind, id.name, ...(m.type === 'emblem' ? ['e', m.emblem.name, m.emblem.color, m.emblem.icon] : ['l', m.letter, m.hue])].join('|'),
    build: () => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'pad-who'
      button.title = identityLabel(id)
      button.setAttribute('aria-label', identityLabel(id))
      button.append(identityView(input, { compact: true }))
      // The gestures are the identity's own: the header's handlers never run for them.
      button.addEventListener('click', ev => {
        ev.stopPropagation()
        if (ev.altKey) gestures.peek(button); else gestures.open()
      })
      button.addEventListener('contextmenu', ev => {
        ev.preventDefault(); ev.stopPropagation()
        gestures.menu(ev.clientX, ev.clientY, button)
      })
      // Enter and Space click a button by themselves.
      button.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') ev.stopPropagation() })
      return button
    },
  }
}
