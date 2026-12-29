// An owner on a board is the agent's whole identity, as a channel names who speaks: [engine] [emblem or letter] name. One piece and
// one target; the marks are the core's (agent-identity.ts), never drawn here.
import { identityLabel, letterOf, whoIs } from '../../../app/renderer/agent-identity-rules.ts'
import { bareMark, engineSeal, identityOf, type Identity } from '../../../app/renderer/agent-identity.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { AGENT_NAME_TEXT, agentNameRows } from '../../../app/renderer/agent-name-menu.ts'
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { tabUrl } from '../../../app/shared/tether-url.ts'
import { beingIdentity } from '../../for-agents/renderer/owner-name.ts'
import { AGENT_GONE_TITLE, agentLinkDeps, agentLinkKind, goToAgent, linkAgent,type AgentLinkDeps, type AgentLinkKind } from '../../issues/renderer/agent-link.ts'
import { el } from './dom.ts'

export interface OwnerLinks extends AgentLinkDeps {
  /** Who the agent is now; undefined: the app knows nothing of it. */
  identity?(slot: string): Identity | undefined
  /** Told of each agent's piece as it is computed, with what it shows: the pane repaints only when that changes. */
  drew?(slot: string, key: string): void
}

/** What the piece shows of an agent. It goes in the signature of a card, so a change redraws only that agent's cards. */
export interface OwnerFace { name: string; hue: number; noDesk: boolean; identity: Identity | undefined }

/** What a card, a row or a line of "Quem dirige" says of an owner; `face` for an agent, open or gone, and for a being. */
export interface Who {
  owner: string
  /** The owner's id, when it has one; with `ownerLink`, what the piece leads to. */
  ownerId: string | undefined
  /** What the owner is (link, gone, being, person); undefined: drawn as plain text. */
  ownerLink: AgentLinkKind | undefined
  face?: OwnerFace
}

/** The part of a face the app's events can change (the fallback name comes from the issue, so it stays out). */
export const faceKey = (link: AgentLinkKind, f: OwnerFace): string => JSON.stringify([link, f.hue, f.noDesk, f.identity])

/** `name` is the issue's own word for the owner, shown when the app knows nothing of the agent. */
export function whoOf(slot: string | undefined, name: string, links: Pick<OwnerLinks, 'get' | 'being' | 'identity' | 'drew'> | undefined): Who {
  const ownerLink = links && slot ? agentLinkKind(slot, links) : undefined
  const who: Who = { owner: name, ownerId: slot || undefined, ownerLink }
  if (!links || !slot || !ownerLink || ownerLink === 'person') return who
  const identity = links.identity?.(slot)
  const face: OwnerFace = { name: identity?.name ?? name, hue: hueOf(slot), noDesk: links.get(slot)?.placed === false, identity }
  links.drew?.(slot, faceKey(ownerLink, face))
  return { ...who, owner: face.name, face }
}

/** What each agent's piece shows on screen, to tell a real change from an agent merely changing state. */
export class DrawnOwners {
  private readonly keys = new Map<string, string>()

  note(slot: string, key: string): void { this.keys.set(slot, key) }
  has(slot: string): boolean { return this.keys.has(slot) }

  /**
   * True when a piece of this agent (undefined: of any) would read differently now. Those are forgotten: the repaint notes
   * again the ones still drawn. `links` without `drew`, so asking records nothing.
   */
  stale(slot: string | undefined, links: Pick<OwnerLinks, 'get' | 'being' | 'identity'> | undefined): boolean {
    let any = false
    for (const s of slot === undefined ? [...this.keys.keys()] : [slot]) {
      const who = whoOf(s, '', links)
      if (who.face && who.ownerLink && faceKey(who.ownerLink, who.face) === this.keys.get(s)) continue
      any = this.keys.delete(s) || any
    }
    return any
  }
}

/** The engine's cell (`.ch-em`) with the core's engine seal in it; the cell speaks for the seal. */
function engineCell(id: Identity): HTMLElement {
  const cell = el('span', 'ch-em')
  const seal = engineSeal(id)
  for (const a of ['title', 'role', 'aria-label', 'data-engine']) seal.removeAttribute(a)
  cell.dataset.engine = id.kind
  cell.title = id.engine.label
  cell.setAttribute('aria-hidden', 'true')
  cell.append(seal)
  return cell
}

/** The emblem's chip or the letter's square, a circle for a soul; silent, the piece's own label says who it is. */
function markCell(slot: string, face: OwnerFace): HTMLElement {
  const mark = face.identity?.mark ?? { type: 'letter' as const, letter: letterOf(face.name), hue: face.hue }
  const m = bareMark(mark, face.identity?.type ?? whoIs(slot))
  if (mark.type === 'emblem') m.title = mark.emblem.name
  m.removeAttribute('role')
  m.removeAttribute('aria-label')
  m.setAttribute('aria-hidden', 'true')
  return m
}

/** An open agent is a button (its tab, peek, menu); a gone one is the same composition with nothing to click; a being is its mark and name. */
export function agentPiece(slot: string, face: OwnerFace, link: 'link' | 'gone' | 'being', links: AgentLinkDeps): HTMLElement {
  const gone = link === 'gone'
  const who = el(link === 'link' ? 'button' : 'span', gone ? 'bd-who ag gone' : 'bd-who ag')
  who.style.setProperty('--oh', String(face.hue))
  if (face.identity?.type === 'agent' && link !== 'being') who.append(engineCell(face.identity))
  who.append(markCell(slot, face), el('span', 'ch-agent', face.name))
  who.setAttribute('aria-label', face.identity && link !== 'being' ? identityLabel(face.identity) : face.name)
  if (link !== 'link') {
    who.setAttribute('role', 'img')
    who.title = gone ? AGENT_GONE_TITLE : face.name
    return who
  }
  (who as HTMLButtonElement).type = 'button'
  linkAgent(who, slot, face.name, links)
  // Over the link's own words: the whole name (it may be cut) and both gestures.
  who.title = `${face.name}\n${face.noDesk ? AGENT_NAME_TEXT.nameTipNoDesk : AGENT_NAME_TEXT.nameTip}`
  return who
}

const MENU_IDS = { go: 'boards.agent-go', peek: 'boards.agent-peek', copy: 'boards.agent-copy' } as const

/** The boards' side of an owner: the app's link deps plus peek, the menu of the name and who the agent is. */
export function ownerLinks(ui: Pick<TetherUi, 'agents' | 'desks' | 'panes' | 'menus' | 'shell' | 'toast'>): OwnerLinks {
  const deps: OwnerLinks = {
    ...agentLinkDeps(ui),
    peek: (slot) => { ui.panes.peek(slot) },
    identity: (slot) => {
      const pane = ui.agents.get(slot)
      const being = pane ? undefined : beingIdentity(slot)
      if (!pane && !being) return undefined
      return identityOf({ kind: pane?.kind ?? '', name: pane ? ui.agents.nameOf(slot) : being?.name ?? slot, seed: slot, emblem: ui.panes.personEmblem(slot), type: being?.type })
    },
    menu: (slot, name, x, y, opener) => {
      const pane = ui.agents.get(slot)
      ui.menus.context(x, y, agentNameRows({
        name,
        noDesk: pane?.placed === false,
        ids: MENU_IDS,
        run: {
          go: () => { void goToAgent(slot, deps) },
          peek: () => { ui.panes.peek(slot) },
          copy: () => {
            ui.shell.writeClipboard(tabUrl(slot))
            ui.toast.show({ text: 'Link copiado', ms: 2500 })
          },
        },
        identity: () => ui.panes.identityMenu(pane?.paneId ?? slot, { at: { x, y } }),
      }), opener)
    },
  }
  return deps
}
