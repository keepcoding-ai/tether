// The agent desk in the app (tether for agents): a desk of its own given to an agent, that opens over the desk the person is
// on as the drawer does (the core's `ui.desks.agent`). Here: the row of an agent tab's ⋯ ("Dar uma mesa a X…", or "Abrir a mesa
// de X" once it has one), the dialog that gives it, and the button in the capsule after the drawers (the emblem of the agent
// desk used last, and the arrow with the list). The desk is born by `ui.desks.agent.create` and the owner is the same write
// as giving any desk (gestures.ts `writes`), so the daemon's notice of a desk received reaches the agent as it always does.
// The arrow's menu (slice 2) manages each desk without opening it: a submenu per awake desk, the hibernated ones under
// "Hibernadas · N" (`agentDeskMenu`, `agentDeskManage`). The models are pure (`agentDeskTabRow`, `agentDeskButton`,
// `agentDeskList`, `agentDeskMenu`); `agentDesk(ui)` is the thin part.
import type { ContextMenuItem, ContextMenuRow, DeskView, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { identityOf, type Identity } from '../../../app/renderer/agent-identity-rules.ts'
import { ownerEmblem } from '../../../app/renderer/desk-owner.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { OBJECT_KEYS, agentDeskOf, type Hand, type OwnerId, type Ownership } from '../rules.ts'
import { isBeingId } from '../../../src/daemon/beings/id.ts'
import { RESUME_PANES_REQUEST, type ResumePanesArgs } from '../sleep-names.ts'
import { writes } from './gestures.ts'
import { readFacts, type MenuFacts } from './menus.ts'
import { beingIdentity, beingName } from './owner-name.ts'
import { AGENT_DESK, L, giveAgentDeskDialog, removeAgentDeskDialog } from './texts.ts'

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

/** What the button and the arrow's menu read: the desks, who owns each, the agent desk open now and the one used last (`ui.desks.agent`). */
export interface AgentDeskInput {
  desks: readonly Pick<DeskView, 'id' | 'name' | 'agent' | 'asleep' | 'panes'>[]
  ownerOf(deskId: string): Ownership | undefined
  openId: string | undefined
  lastId: string | undefined
  /** The agent's name; absent: the desk's name without "Mesa de ". */
  nameOf?(owner: OwnerId): string
  /** Whether a pane is an agent's and whether it is suspended (`ui.desks.tree()`); absent: neither. */
  paneOf?(paneId: string): { agent: boolean; suspended: boolean } | undefined
  /** The person's hand on the desk ("Pausar X nesta mesa", "Assumir o comando da mesa"). */
  handOf?(deskId: string): Hand | undefined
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

/** What a row of a desk's management stands for; `agentDesk` does it. */
export type AgentDeskAct =
  | { do: 'toggle' | 'wake-open' | 'wake' | 'suspend' | 'resume' | 'hibernate' | 'pause' | 'unpause' | 'take' | 'return' | 'inventory' | 'remove'; deskId: string }
  | { do: 'go-owner'; owner: OwnerId }

export interface AgentDeskItem { id: string; icon: string; label: string; act: AgentDeskAct; danger?: true }
export type AgentDeskEntry = AgentDeskItem | 'sep'

/** A row of the arrow's list: one agent desk, and the submenu that manages it. */
export interface AgentDeskListRow {
  deskId: string
  /** The agent's name ("knot-mesa"). */
  agent: string
  owner?: OwnerId
  /** "knot-mesa · 4 guias". */
  label: string
  /** The name shown as the row label, and the dimmed " · N guias" that follows it in the trail. */
  name: string
  count: string
  open: boolean
  /** Every agent pane of the desk is suspended (and it has one at least). */
  suspended: boolean
  asleep: boolean
  /** The desk's management, in the design's order. */
  manage: AgentDeskEntry[]
}

/** The arrow's menu: the awake agent desks, then the hibernated ones (in "Hibernadas · N"). */
export interface AgentDeskMenu { awake: AgentDeskListRow[]; asleep: AgentDeskListRow[] }

const item = (verb: string, deskId: string, icon: string, label: string, act: AgentDeskAct, danger = false): AgentDeskItem =>
  ({ id: `for-agents.agent-desk.${verb}:${deskId}`, icon, label, act, ...(danger ? { danger: true as const } : {}) })

/** A desk's management (the design's `manage`): "Ver a mesa" first, "Tirar a mesa de X…" last. */
export function agentDeskManage(r: Pick<AgentDeskListRow, 'deskId' | 'agent' | 'owner' | 'open' | 'suspended' | 'asleep'>, hand?: Hand): AgentDeskEntry[] {
  const id = r.deskId
  // A being has no pane to go to.
  const goTo = r.owner !== undefined && !isBeingId(r.owner) ? [item('go-owner', id, 'arrow-square-out', L.goTo(r.agent), { do: 'go-owner', owner: r.owner })] : []
  const take = item('remove', id, 'link-break', AGENT_DESK.remove(r.agent), { do: 'remove', deskId: id }, true)
  if (r.asleep) {
    return [
      item('see', id, 'eye', AGENT_DESK.see, { do: 'wake-open', deskId: id }),
      item('wake', id, 'sun', AGENT_DESK.wake, { do: 'wake', deskId: id }),
      'sep', ...goTo, ...(goTo.length ? ['sep' as const] : []), take,
    ]
  }
  const owned: AgentDeskEntry[] = r.owner === undefined ? [] : [
    'sep',
    hand?.why === 'paused'
      ? item('pause', id, 'play', L.resumeDesk(r.agent), { do: 'unpause', deskId: id })
      : item('pause', id, 'pause', L.pauseDesk(r.agent), { do: 'pause', deskId: id }),
    hand?.why === 'taken'
      ? item('take', id, 'arrow-u-up-left', L.returnDesk(r.agent), { do: 'return', deskId: id })
      : item('take', id, 'hand-grabbing', L.takeDesk, { do: 'take', deskId: id }),
    item('inventory', id, 'sliders-horizontal', L.inventoryDesk(r.agent), { do: 'inventory', deskId: id }),
  ]
  return [
    item('see', id, 'eye', r.open ? AGENT_DESK.close : AGENT_DESK.see, { do: 'toggle', deskId: id }), ...goTo, 'sep',
    r.suspended
      ? item('suspend', id, 'play', AGENT_DESK.resume, { do: 'resume', deskId: id })
      : item('suspend', id, 'leaf', AGENT_DESK.suspend, { do: 'suspend', deskId: id }),
    item('hibernate', id, 'moon', AGENT_DESK.hibernate, { do: 'hibernate', deskId: id }),
    ...owned, 'sep', take,
  ]
}

/** The agent panes of a desk, as the menu counts them for "suspensa". */
export function agentPanesOf(i: Pick<AgentDeskInput, 'paneOf'>, panes: readonly string[]): { agents: string[]; suspended: string[] } {
  const agents = panes.filter(p => i.paneOf?.(p)?.agent === true)
  return { agents, suspended: agents.filter(p => i.paneOf?.(p)?.suspended === true) }
}

/** One row per agent desk, the open one marked; each with its management. */
export function agentDeskList(i: AgentDeskInput): AgentDeskListRow[] {
  return i.desks.filter(d => d.agent === true).map(d => {
    const o = i.ownerOf(d.id)
    const owner = o && !o.ended ? o.owner : undefined
    const agent = owner !== undefined && i.nameOf ? i.nameOf(owner) : (o?.ended?.name ?? d.name.replace(/^Mesa de /, ''))
    // A being may own several desks: the row says the desk's name, not the owner's.
    const name = owner !== undefined && isBeingId(owner) ? d.name : agent
    const { agents, suspended } = agentPanesOf(i, d.panes)
    const r = { deskId: d.id, agent, ...(owner !== undefined ? { owner } : {}), name, count: ` · ${AGENT_DESK.count(d.panes.length)}`, label: AGENT_DESK.row(name, d.panes.length), open: i.openId === d.id, suspended: agents.length > 0 && suspended.length === agents.length, asleep: d.asleep }
    return { ...r, manage: agentDeskManage(r, i.handOf?.(d.id)) }
  })
}

/** The arrow's menu: the awake desks in the list, the hibernated ones only under "Hibernadas · N". */
export function agentDeskMenu(i: AgentDeskInput): AgentDeskMenu {
  const all = agentDeskList(i)
  return { awake: all.filter(r => !r.asleep), asleep: all.filter(r => r.asleep) }
}

// ---- the app -------------------------------------------------------------------------------------------------------------------

/** What draws the button's pictures: the owner's emblem as the core draws it on a desk's owner (desk-owner.ts), and the arrow. */
export interface AgentDeskArt { emblem(owner: Identity | undefined): Node[]; caret(): Node; /** The mark of a suspended desk. */ leaf(): Node }

const ART: AgentDeskArt = {
  // A desk with no owner shows the desk's icon.
  emblem: owner => (owner ? ownerEmblem({ identity: owner }, undefined) : [icon('cards')]),
  caret: () => icon('caret-down'),
  leaf: () => icon('leaf'),
}

export function agentDesk(ui: TetherUi, art: AgentDeskArt = ART): IDisposable[] {
  const w = writes(ui)
  const warn = (what: string) => (e: unknown): void => { console.error(`for-agents: ${what}: ${(e as Error).message}`) }
  const ownerOf = (deskId: string): Ownership | undefined => ui.objects.get<Ownership>('desk', deskId, OBJECT_KEYS.owner)
  /** Each pane's state as the tree has it (read once per menu): an agent's, suspended. */
  const paneOf = (): AgentDeskInput['paneOf'] => {
    const agents = new Set(ui.panes.all().filter(p => p.agent !== undefined).map(p => p.id))
    const suspended = new Set(ui.desks.tree().desks.flatMap(d => d.panes.filter(p => p.suspended).map(p => p.id)))
    return id => ({ agent: agents.has(id), suspended: suspended.has(id) })
  }
  // The button reads the desks alone on every change; the menu (one gesture) reads the panes and the hands too.
  const input = (menu = false): AgentDeskInput => ({
    desks: ui.desks.list(), ownerOf, openId: ui.desks.agent.openId(), lastId: ui.desks.agent.lastId(),
    ...(menu ? { nameOf: (id: OwnerId) => beingName(ui, id) ?? ui.agents.nameOf(id), paneOf: paneOf(), handOf: (id: string) => ui.objects.get<Hand>('desk', id, OBJECT_KEYS.hand) } : {}),
  })
  const identity = (agent: OwnerId) => {
    const name = beingName(ui, agent) ?? ui.agents.nameOf(agent)
    return identityOf({ kind: ui.agents.get(agent)?.kind ?? 'shell', name, seed: agent, emblem: ui.panes.personEmblem(agent), type: beingIdentity(agent)?.type })
  }
  const emblem = (owner: OwnerId | undefined): Node[] => art.emblem(owner !== undefined ? identity(owner) : undefined)
  const emblemKey = (owner: OwnerId | undefined): string => {
    if (owner === undefined) return ''
    const id = identity(owner)
    return JSON.stringify([id.type, id.kind, id.name, id.mark])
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

  /** The agent panes of a desk now, and which of them are suspended (the tree has both). */
  const panesNow = (deskId: string): { agents: string[]; suspended: string[] } => {
    const d = ui.desks.list().find(x => x.id === deskId)
    return d ? agentPanesOf({ paneOf: paneOf() }, d.panes) : { agents: [], suspended: [] }
  }

  /** "Tirar a mesa de X…": the confirmation, then the owner goes and the mark goes: a common desk of hers, nothing closed. */
  async function remove(deskId: string): Promise<void> {
    const row = agentDeskList(input(true)).find(x => x.deskId === deskId)
    if (!row) return
    const answer = await ui.dialogs.ask(removeAgentDeskDialog({ agent: row.agent, panes: ui.desks.list().find(d => d.id === deskId)?.panes.length ?? 0 }))
    if (answer.choice !== 'remove') return
    if (ui.desks.agent.openId() === deskId) ui.desks.agent.toggle(deskId)
    if (ownerOf(deskId)) await w.revoke({ kind: 'desk', id: deskId })
    ui.desks.agent.setMarked(deskId, false)
  }

  /** What a row of a desk's management does. */
  function act(a: AgentDeskAct): void {
    const done = (p: Promise<unknown>): void => { p.catch(warn(`agent-desk ${a.do}`)) }
    if (a.do === 'go-owner') { ui.agents.focus(a.owner); return }
    const id = a.deskId
    const desk = { kind: 'desk' as const, id }
    switch (a.do) {
      case 'toggle': ui.desks.agent.toggle(id); return
      case 'wake-open': done(ui.desks.wake(id).then(() => { open(id) })); return
      case 'wake': done(ui.desks.wake(id)); return
      // Every agent pane of the desk at once; the ones that cannot (a shell, one hibernated alone) stay as they are.
      case 'suspend': done(Promise.all(panesNow(id).agents.map(p => ui.panes.suspend(p)))); return
      case 'resume': done(ui.daemon.request(RESUME_PANES_REQUEST, { panes: panesNow(id).suspended } satisfies ResumePanesArgs)); return
      // A desk in view does not sleep: the open popup closes first, as the person would.
      case 'hibernate': if (ui.desks.agent.openId() === id) ui.desks.agent.toggle(id); done(ui.desks.hibernate(id)); return
      case 'pause': done(w.hand(desk, 'paused')); return
      case 'unpause': case 'return': done(w.handBack(desk)); return
      case 'take': done(w.hand(desk, 'taken')); return
      case 'inventory': void ui.commands.run('for-agents.inventory', desk); return
      case 'remove': done(remove(id)); return
    }
  }

  /** What follows a desk's name: the dimmed " · N guias" beside it, then on the right "aberta" in a pill, the leaf and "suspensa". The menu draws a label as one text, so the dim part lives in the trail. */
  const trailOf = (r: AgentDeskListRow, count: string): HTMLElement => {
    const trail = document.createElement('span')
    trail.className = 'agent-desk-trail'
    const dim = document.createElement('span')
    dim.className = 'agent-desk-count'
    dim.textContent = count
    const end = document.createElement('span')
    end.className = 'agent-desk-end'
    if (r.open) {
      const pill = document.createElement('span')
      pill.className = 'agent-desk-open'
      pill.textContent = AGENT_DESK.openMark
      end.append(pill)
    }
    if (r.suspended) end.append(art.leaf(), AGENT_DESK.suspendedMark)
    trail.append(dim, end)
    return trail
  }

  const manageRows = (entries: readonly AgentDeskEntry[]): ContextMenuRow[] => entries.map(e => (e === 'sep' ? 'sep' : {
    id: e.id, dynamic: true, icon: e.icon, label: e.label, ...(e.danger ? { danger: true } : {}), run: () => act(e.act),
  }))
  /** A desk's row: its emblem, "X · N guias", its marks, and its management as a submenu. */
  const deskRow = (r: AgentDeskListRow): ContextMenuItem => {
    return {
      id: `for-agents.agent-desk:${r.deskId}`, dynamic: true, icon: r.owner !== undefined ? '' : 'cards', label: r.name,
      ...(r.owner !== undefined ? { agent: r.owner } : {}), trail: trailOf(r, r.count),
      run: () => {}, children: manageRows(r.manage),
    }
  }
  const menuRows = (m: AgentDeskMenu): ContextMenuRow[] => [
    { heading: AGENT_DESK.listHead },
    ...m.awake.map(deskRow),
    ...(m.asleep.length > 0 ? [
      ...(m.awake.length > 0 ? ['sep' as const] : []),
      { id: 'for-agents.agent-desk.asleep', dynamic: true, icon: 'moon', label: AGENT_DESK.asleep(m.asleep.length), run: () => {}, children: m.asleep.map(deskRow) },
    ] : []),
  ]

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
    ui.menus.context(r.left, r.bottom + 6, menuRows(agentDeskMenu(input(true))), arrow, { menu: 'agent-desks', strip: false, label: AGENT_DESK.listHead })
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
