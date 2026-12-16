// The agent desk in the app (tether for agents): a desk of its own given to an agent, that opens over the desk the person is
// on as the drawer does (the core's `ui.desks.agent`). Here: the row of an agent tab's ⋯ ("Dar uma mesa a X…", or "Abrir a mesa
// de X" once it has one), the dialog that gives it, and the button in the capsule after the drawers (the emblem of the agent
// desk used last, and the arrow with the list). The desk is born by `ui.desks.agent.create` and the owner is the same write
// as giving any desk (gestures.ts `writes`), so the daemon's notice of a desk received reaches the agent as it always does.
// The models are pure (`agentDeskTabRow`, `agentDeskButton`, `agentDeskList`); `agentDesk(ui)` is the thin part.
import type { ContextMenuRow, DeskView, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { identityOf, type Identity } from '../../../app/renderer/agent-identity-rules.ts'
import { ownerEmblem } from '../../../app/renderer/desk-owner.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { OBJECT_KEYS, agentDeskOf, type OwnerId, type Ownership } from '../rules.ts'
import { writes } from './gestures.ts'
import { readFacts, type MenuFacts } from './menus.ts'
import { AGENT_DESK, giveAgentDeskDialog } from './texts.ts'

// ---- the models, pure ----------------------------------------------------------------------------------------------------------

/** The row of an agent tab's ⋯: give it a desk, or open the one it has. Undefined: not an agent's tab. */
export type AgentDeskTabRow =
  | { do: 'give'; agent: OwnerId; label: string }
  | { do: 'open'; agent: OwnerId; deskId: string; label: string }

export function agentDeskTabRow(f: MenuFacts, paneId: string): AgentDeskTabRow | undefined {
  const p = f.panes.find(x => x.id === paneId)
  if (!p || p.type !== 'terminal' || !p.agent) return undefined
  const name = f.nameOf(paneId)
  const deskId = agentDeskOf(f.desks, id => f.deskOwner.get(id), paneId)
  return deskId !== undefined ? { do: 'open', agent: paneId, deskId, label: AGENT_DESK.open(name) } : { do: 'give', agent: paneId, label: AGENT_DESK.give(name) }
}

/** What the button reads: the desks, who owns each, the agent desk open now and the one used last (`ui.desks.agent`). */
export interface AgentDeskInput {
  desks: readonly Pick<DeskView, 'id' | 'name' | 'agent' | 'asleep' | 'panes'>[]
  ownerOf(deskId: string): Ownership | undefined
  openId: string | undefined
  lastId: string | undefined
}

/** The button: one for any number of agent desks, wearing the emblem of the one used last. Undefined: no agent desk, no button. */
export interface AgentDeskButton { deskId: string; owner?: OwnerId; open: boolean; title: string }

export function agentDeskButton(i: AgentDeskInput): AgentDeskButton | undefined {
  const all = i.desks.filter(d => d.agent === true)
  const d = all.find(x => x.id === i.lastId) ?? all[0]
  if (!d) return undefined
  const owner = i.ownerOf(d.id)?.owner
  return { deskId: d.id, ...(owner !== undefined ? { owner } : {}), open: i.openId === d.id, title: AGENT_DESK.button(d.name, d.panes.length, d.asleep) }
}

/** The arrow's list: one row per agent desk, the open one marked. The management of each desk (slice 2) goes in these rows. */
export interface AgentDeskListRow { deskId: string; label: string; owner?: OwnerId; open: boolean }

export function agentDeskList(i: AgentDeskInput): AgentDeskListRow[] {
  return i.desks.filter(d => d.agent === true).map(d => {
    const owner = i.ownerOf(d.id)?.owner
    return { deskId: d.id, label: d.name, ...(owner !== undefined ? { owner } : {}), open: i.openId === d.id }
  })
}

// ---- the app -------------------------------------------------------------------------------------------------------------------

/** What draws the button's pictures: the owner's emblem as the core draws it on a desk's owner (desk-owner.ts), and the arrow. */
export interface AgentDeskArt { emblem(owner: Identity | undefined): Node[]; caret(): Node }

const ART: AgentDeskArt = {
  // A desk with no owner shows the desk's icon.
  emblem: owner => (owner ? ownerEmblem({ identity: owner }, undefined) : [icon('cards')]),
  caret: () => icon('caret-down'),
}

export function agentDesk(ui: TetherUi, art: AgentDeskArt = ART): IDisposable[] {
  const w = writes(ui)
  const warn = (what: string) => (e: unknown): void => { console.error(`for-agents: ${what}: ${(e as Error).message}`) }
  const ownerOf = (deskId: string): Ownership | undefined => ui.objects.get<Ownership>('desk', deskId, OBJECT_KEYS.owner)
  const input = (): AgentDeskInput => ({ desks: ui.desks.list(), ownerOf, openId: ui.desks.agent.openId(), lastId: ui.desks.agent.lastId() })
  const identity = (agent: OwnerId) => {
    const name = ui.agents.nameOf(agent)
    return identityOf({ kind: ui.agents.get(agent)?.kind ?? 'shell', name, seed: agent, emblem: ui.panes.personEmblem(agent) })
  }
  const emblem = (owner: OwnerId | undefined): Node[] => art.emblem(owner !== undefined ? identity(owner) : undefined)
  const emblemKey = (owner: OwnerId | undefined): string => {
    if (owner === undefined) return ''
    const id = identity(owner)
    return JSON.stringify([id.kind, id.name, id.mark])
  }

  /** Opens agent desk `deskId` (already in front: it stays). */
  const open = (deskId: string): void => { if (ui.desks.agent.openId() !== deskId) ui.desks.agent.toggle(deskId) }

  /** "Dar uma mesa a X…": the dialog, then the desk (empty, closed: the person stays where she is) and its owner. */
  async function give(agent: OwnerId): Promise<void> {
    const f = readFacts(ui)
    const held = agentDeskOf(f.desks, id => f.deskOwner.get(id), agent)
    if (held !== undefined) { open(held); return }
    const who = identity(agent)
    const answer = await ui.dialogs.ask(giveAgentDeskDialog({ to: who.name, engine: { icon: who.engine.icon, mark: who.mark } }))
    if (answer.choice !== 'give') return
    // Given meanwhile (another window, a second click): one agent desk per agent.
    const now = readFacts(ui)
    if (agentDeskOf(now.desks, id => now.deskOwner.get(id), agent) !== undefined) return
    const deskId = ui.desks.agent.create({ agentName: who.name })
    await w.give({ kind: 'desk', id: deskId }, agent)
  }

  const tabRows = (paneId: string): ContextMenuRow[] => {
    const row = agentDeskTabRow(readFacts(ui), paneId)
    if (!row) return []
    if (row.do === 'open') return [{ id: 'for-agents.open-agent-desk', icon: 'cards', label: row.label, agent: row.agent, run: () => { open(row.deskId) } }]
    return [{ id: 'for-agents.give-agent-desk', icon: 'cards', label: row.label, run: () => { give(row.agent).catch(warn('give-agent-desk')) } }]
  }

  // The button, built once, the drawers' classes (styles.css .drawer-split) so it looks and behaves as theirs.
  const split = document.createElement('span')
  split.className = 'drawer-split agent-desk-split'
  const bolt = document.createElement('button')
  bolt.type = 'button'
  bolt.className = 'seg gav drawer-bolt agent-desk-bolt'
  const arrow = document.createElement('button')
  arrow.type = 'button'
  arrow.className = 'seg gav drawer-arrow'
  arrow.title = AGENT_DESK.arrow
  arrow.setAttribute('aria-label', AGENT_DESK.arrowLabel)
  arrow.setAttribute('aria-haspopup', 'menu')
  arrow.setAttribute('aria-expanded', 'false')
  arrow.append(art.caret())
  split.append(bolt, arrow)

  let shown: AgentDeskButton | undefined
  bolt.addEventListener('click', () => { if (shown) ui.desks.agent.toggle(shown.deskId) })
  arrow.addEventListener('click', () => {
    const r = split.getBoundingClientRect()
    const rows: ContextMenuRow[] = [{ heading: AGENT_DESK.listHead }, ...agentDeskList(input()).map(d => ({
      id: `for-agents.agent-desk:${d.deskId}`, dynamic: true, icon: 'cards', label: d.label, checked: d.open,
      ...(d.owner !== undefined ? { agent: d.owner } : {}),
      run: () => { ui.desks.agent.toggle(d.deskId) },
    }))]
    ui.menus.context(r.left, r.bottom + 6, rows, arrow, { menu: 'agent-desks', strip: false, label: AGENT_DESK.listHead })
  })

  let mounted: IDisposable | undefined
  let boltKey: string | undefined
  // The open popup's header icon: given when a desk comes forward, and again if its owner's emblem changes while it is open.
  let headDesk: string | undefined
  let headKey: string | undefined
  let disposed = false
  let queued = false

  // Each agent desk draws its own empty state ("A mesa de X ainda está vazia"), kept while the desk is an agent desk.
  const empties = new Map<string, IDisposable>()
  const drawEmpty = (deskId: string): HTMLElement => {
    const owner = ownerOf(deskId)
    const name = owner && !owner.ended ? identity(owner.owner).name : (ui.desks.list().find(d => d.id === deskId)?.name ?? 'o agente').replace(/^Mesa de /, '')
    const box = document.createElement('div')
    box.className = 'watermark empty-desk'
    const glyph = document.createElement('span')
    glyph.className = 'empty-desk-icon'
    glyph.append(icon('cards'))
    const title = document.createElement('p')
    title.className = 'empty-desk-title'
    title.textContent = AGENT_DESK.emptyTitle(name)
    const sub = document.createElement('p')
    sub.className = 'empty-desk-sub'
    sub.textContent = AGENT_DESK.emptySub(name)
    const hint = document.createElement('p')
    hint.className = 'empty-desk-hint'
    const kbd = document.createElement('kbd')
    kbd.textContent = 'Ctrl+N'
    hint.append(kbd)
    const action = document.createElement('button')
    action.type = 'button'
    action.className = 'empty-desk-action'
    action.textContent = 'Nova guia'
    action.addEventListener('click', () => { void ui.commands.run('pane.new-tab') })
    box.append(glyph, title, sub, hint, action)
    return box
  }
  const syncEmpties = (): void => {
    const now = new Set(ui.desks.list().filter(d => d.agent === true).map(d => d.id))
    for (const [id, d] of empties) if (!now.has(id)) { d.dispose(); empties.delete(id) }
    for (const id of now) if (!empties.has(id)) empties.set(id, ui.desks.agent.setEmptyState(id, () => drawEmpty(id)))
  }

  const apply = (): void => {
    if (disposed) return
    syncEmpties()
    const i = input()
    const b = agentDeskButton(i)
    shown = b
    if (!b) {
      mounted?.dispose(); mounted = undefined; boltKey = undefined
    } else {
      mounted ??= ui.desks.agent.mount(split)
      const key = `${b.owner ?? ''}|${emblemKey(b.owner)}`
      if (boltKey !== key) { boltKey = key; bolt.replaceChildren(...emblem(b.owner)) }
      bolt.setAttribute('aria-pressed', String(b.open))
      if (bolt.title !== b.title) { bolt.title = b.title; bolt.setAttribute('aria-label', b.title) }
    }
    const openId = i.openId
    if (openId === undefined) { headDesk = undefined; headKey = undefined; return }
    const owner = ownerOf(openId)?.owner
    const key = emblemKey(owner)
    if (headDesk === openId && headKey === key) return
    headDesk = openId; headKey = key
    const [mark] = emblem(owner)
    ui.desks.agent.setIcon(openId, mark)
  }

  const schedule = (): void => {
    if (queued || disposed) return
    queued = true
    queueMicrotask(() => { queued = false; try { apply() } catch (e) { warn('agent-desk')(e) } })
  }
  schedule()

  return [
    ui.panes.tabMenu(p => tabRows(p.id), { place: 'top' }),
    ui.desks.onDidChange(schedule),
    ui.objects.onDidChange(schedule),
    ui.agents.onDidChange(schedule),
    { dispose() { disposed = true; mounted?.dispose(); mounted = undefined; for (const d of empties.values()) d.dispose(); empties.clear() } },
  ]
}
