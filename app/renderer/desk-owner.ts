// The desk's owner on its pill: only the agent's emblem (or letter), the desk's state as a badge on its corner (the
// `.aid-seal` place of the compact identity), and ONE identity card for the whole window, built when the pointer or the
// focus reaches an emblem and thrown away when it leaves. Nothing here keeps a timer or a listener on the document.
import { identityMark, markOf, rowSeals, agentRowOf, type Identity, type AgentRowInput } from './agent-identity.ts'

/** What the app knows of an agent that owns a desk. `row` is absent when the agent has no slot any more. */
export interface DeskOwner { identity: Identity; row?: AgentRowInput | undefined }

/** What changes the drawn emblem (the paint key of the pill). */
export function ownerKey({ identity: { type, kind, name, mark } }: DeskOwner): string {
  return JSON.stringify([type, kind, name, mark])
}

/** The emblem with its state badge; `state` absent: no badge (the pill shows a count instead). */
export function ownerEmblem(owner: DeskOwner, state: 'busy' | 'idle' | undefined): Node[] {
  const mark = markOf(owner.identity)
  // The card says everything: no native tooltip inside the emblem.
  for (const el of mark.querySelectorAll('[title]')) el.removeAttribute('title')
  if (!state) return [mark]
  const badge = document.createElement('span')
  badge.className = 'aid-seal'
  badge.dataset.state = state
  if (state === 'busy') badge.setAttribute('aria-label', 'em andamento')
  return [mark, badge]
}

export interface OwnerCardFacts { desk: string; hint: string }

function content(owner: DeskOwner, facts: OwnerCardFacts): Node[] {
  const { identity } = owner
  const row = document.createElement('span')
  row.className = 'arow'
  const name = document.createElement('span')
  name.className = 'aid-name'
  name.textContent = identity.name
  const model = owner.row ? agentRowOf(owner.row, Date.now()) : undefined
  row.append(identityMark(identity, { ...(model?.badge ? { badge: model.badge } : {}) }), name, rowSeals(model?.tail ?? []))
  const list = document.createElement('dl')
  const line = (term: string, value: string): void => {
    const dt = document.createElement('dt'); dt.textContent = term
    const dd = document.createElement('dd'); dd.textContent = value
    list.append(dt, dd)
  }
  if (identity.type === 'agent') line('Motor', identity.engine.label)
  if (identity.mark.type === 'emblem') line('Emblema', identity.mark.emblem.name)
  line('Papel', `dono da mesa ${facts.desk}`)
  const hint = document.createElement('div')
  hint.className = 'owner-card-hint'
  hint.textContent = facts.hint
  return [row, list, hint]
}

export class OwnerCard {
  private el: HTMLElement | undefined
  /** The desk whose card is open. */
  desk: string | undefined

  show(desk: string, anchor: HTMLElement, owner: DeskOwner, facts: OwnerCardFacts): void {
    const at = anchor.getBoundingClientRect()
    if (!this.el) {
      this.el = document.createElement('div')
      this.el.id = 'owner-card'
      this.el.setAttribute('role', 'tooltip')
      document.body.append(this.el)
    }
    this.desk = desk
    this.el.replaceChildren(...content(owner, facts))
    this.el.style.left = `${at.left + at.width / 2}px`
    this.el.style.top = `${at.bottom + 8}px`
  }

  hide(): void {
    this.el?.remove()
    this.el = undefined
    this.desk = undefined
  }
}
