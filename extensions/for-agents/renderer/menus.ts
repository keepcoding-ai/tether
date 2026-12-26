// The menus of ownership (tether for agents): what the menu of a desk pill and the menu of a tab say, state by state, in the
// approved preview's words (section 3). `deskMenu` and `paneMenu` are pure: from the facts (the layout and the `objects` of this
// extension) they give the rows, with the action each one stands for; `menus(ui, run)` is the thin part that reads the app,
// turns the rows into the seams' rows (`ui.desks.menu`, `ui.panes.tabMenu` with `place: 'top'`) and hands an action to `run`.
// The state of a pane comes from `effective()` (rules.ts), the one place the rules live; nothing here decides who commands.
import type { ContextMenuItem, ContextMenuRow, MenuPin, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import {
  OBJECT_KEYS, effective, type DeskFacts, type Effective, type Frozen, type Hand, type OwnerId, type Ownership,
} from '../rules.ts'
import { EXT_ID } from '../manifest.ts'
import { beingName } from './owner-name.ts'
import { AWAY_TEXT, INFO, L, waitingWhat } from './texts.ts'
import { awayOf } from './away-rules.ts'
import { awayOwners } from './away-feed.ts'
import type { AwayState } from '../travel-rules.ts'
import { clockOf } from './view-model.ts'

/** What a gesture is done to: a pane (by id), or a desk. */
export interface Target { kind: 'pane' | 'desk'; id: string }

/** What a row stands for; `run` in gestures.ts does it. */
export type Action =
  | { do: 'go-owner'; owner: OwnerId }
  | { do: 'go'; target: Target }
  | { do: 'take'; target: Target }
  | { do: 'pause'; target: Target }
  | { do: 'resume'; target: Target }
  | { do: 'pause-all'; owner: OwnerId }
  | { do: 'resume-all'; owner: OwnerId }
  | { do: 'give'; target: Target }
  | { do: 'give-self'; target: Target }
  | { do: 'give-away'; target: Target }
  | { do: 'revoke'; target: Target }
  | { do: 'inventory'; target: Target }
  | { do: 'keep-desk'; deskId: string }
  | { do: 'close-opened'; deskId: string; owner: OwnerId }

export type Row =
  | { kind: 'info'; text: string }
  | { kind: 'sep' }
  | { kind: 'item'; id?: string; icon: string; label: string; act: Action; pin?: MenuPin; danger?: boolean; disabled?: boolean; agent?: OwnerId }
  | { kind: 'submenu'; id?: string; icon: string; label: string; children: Row[] }

/**
 * The stable id of the row that stands for an action ('for-agents.<verb>', the id of the command where the action is one). Pause and
 * resume are one toggle (one id in both states: the row that hands the pane back after the person took it is the command "return",
 * its own row); "go" is one row per desk or tab, so its id ends in the object's.
 */
export function rowIdOf(act: Action): string {
  switch (act.do) {
    case 'go-owner': return 'for-agents.go-to-owner'
    case 'go': return `for-agents.go:${act.target.kind}:${act.target.id}`
    case 'pause': case 'resume': return 'for-agents.pause'
    case 'pause-all': case 'resume-all': return 'for-agents.pause-all'
    default: return `for-agents.${act.do}`
  }
}
/** The id of the row that hands back what the person took: the command "return", not the pause toggle. */
const RETURN_ID = 'for-agents.return'

/** A request waiting on a pane, when the app can tell (the pane's attention, routed to its owner or the person's own). */
export interface Waiting { kind: 'waiting' | 'done'; at?: string }

/** Everything the models read: the layout and this extension's data, out of the mirror. */
export interface MenuFacts {
  panes: readonly { id: string; type: string; deskId?: string | undefined; title: string; agent: boolean }[]
  /** `agent`: an agent desk (`ui.desks.agent`), absent on a common one. */
  desks: readonly { id: string; name: string; agent?: boolean }[]
  paneOwner: ReadonlyMap<string, Ownership>
  paneHand: ReadonlyMap<string, Hand>
  deskOwner: ReadonlyMap<string, Ownership>
  deskHand: ReadonlyMap<string, Hand>
  frozen: ReadonlyMap<string, Frozen>
  nameOf(id: OwnerId): string
  /** Absent: the app does not say (no row or line depends on it then). */
  waiting?(paneId: string): Waiting | undefined
  /** How many panes of a desk the owner opened (SlotMeta.createdBy); absent: unknown, the row is not drawn. */
  openedBy?(owner: OwnerId, deskId: string): number
  clock?(iso: string): string
  /** What her other machines say of who commands: only shown (away-rules.ts). Absent: nothing. */
  away?: AwayState
  /** Whether the agent has a pane on this machine, running or not. */
  agentHere?(id: OwnerId): boolean
}

const clockOfFacts = (f: MenuFacts, iso: string): string => (f.clock ?? clockOf)(iso)

export function deskFactsOf(f: MenuFacts, deskId: string): DeskFacts {
  const owner = f.deskOwner.get(deskId)
  const hand = f.deskHand.get(deskId)
  return { id: deskId, ...(owner ? { owner } : {}), ...(hand ? { hand } : {}) }
}

/** The effective ownership of a pane, by the pure rule. */
export function effOf(f: MenuFacts, paneId: string): Effective {
  const p = f.panes.find(x => x.id === paneId)
  const owner = f.paneOwner.get(paneId)
  const hand = f.paneHand.get(paneId)
  return effective({ id: paneId, ...(owner ? { owner } : {}), ...(hand ? { hand } : {}) }, p?.deskId !== undefined ? deskFactsOf(f, p.deskId) : undefined, new Set(f.frozen.keys()))
}

const liveOwner = (o: Ownership | undefined): OwnerId | undefined => (o && !o.ended ? o.owner : undefined)
const item = (icon: string, label: string, act: Action, extra: { id?: string; pin?: MenuPin; danger?: boolean; agent?: OwnerId } = {}): Row => ({ kind: 'item', icon, label, act, ...extra })
const pane = (id: string): Target => ({ kind: 'pane', id })
const desk = (id: string): Target => ({ kind: 'desk', id })

/** Who commands the target on her other machine, in words, and the row that gives it here when that agent has a pane here. */
function awayRows(f: MenuFacts, t: Target): Row[] {
  const a = awayOf(f, t)
  if (!a) return []
  return [
    { kind: 'info', text: a.text },
    ...(a.repeated ? [{ kind: 'info', text: AWAY_TEXT.repeated(a.targetName) } as const] : []),
    ...(a.to !== undefined ? [item('robot', L.giveAway, { do: 'give-away', target: t }, { agent: a.to })] : []),
  ]
}

// ---- the pill's menu (section 3, "Menu da pílula") -------------------------------------------------------------------------------

export function deskMenu(f: MenuFacts, deskId: string): Row[] {
  if (!f.desks.some(d => d.id === deskId)) return []
  const o = f.deskOwner.get(deskId)
  const t = desk(deskId)
  if (!o) return [...awayRows(f, t), item('robot', L.giveDesk, { do: 'give', target: t })]

  if (o.ended) {
    const rows: Row[] = [{ kind: 'info', text: INFO.deskEnded(o.ended.name, clockOfFacts(f, o.ended.at)) }]
    const opened = f.openedBy?.(o.owner, deskId) ?? 0
    if (opened > 0) rows.push(item('broom', L.closeOpened(o.ended.name, opened), { do: 'close-opened', deskId, owner: o.owner }, { danger: true }))
    rows.push(...awayRows(f, t), item('robot', L.giveDesk, { do: 'give', target: t }), item('check', L.keepDesk, { do: 'keep-desk', deskId }))
    return rows
  }

  const n = f.nameOf(o.owner)
  const hand = f.deskHand.get(deskId)
  const frozen = f.frozen.get(o.owner)
  const goTo = item('arrow-square-out', L.goTo(n), { do: 'go-owner', owner: o.owner }, { agent: o.owner })
  const takeIt = item('hand-grabbing', L.takeDesk, { do: 'take', target: t })
  const inventory = item('sliders-horizontal', L.inventoryDesk(n), { do: 'inventory', target: t })
  const passIt = item('swap', L.giveDeskOther, { do: 'give', target: t })
  const revoke = item('link-break', L.revokeDesk(n),{ do: 'revoke', target: t }, { danger: true })

  if (hand?.why === 'taken') {
    return [{ kind: 'info', text: INFO.deskTaken(n) }, item('arrow-u-up-left', L.returnDesk(n), { do: 'resume', target: t }, { id: RETURN_ID }), inventory, revoke]
  }
  if (hand?.why === 'paused') {
    return [{ kind: 'info', text: INFO.deskPaused(n, clockOfFacts(f, hand.since)) }, item('play', L.resumeDesk(n), { do: 'resume', target: t }), goTo, takeIt, inventory, passIt, revoke]
  }
  if (frozen) {
    return [{ kind: 'info', text: INFO.deskPausedAll(n, clockOfFacts(f, frozen.since)) }, item('play', L.resumeAll(n), { do: 'resume-all', owner: o.owner }), goTo, takeIt, inventory, passIt, revoke]
  }
  let commands = 0
  let sees = 0
  for (const p of f.panes) {
    if (p.deskId !== deskId) continue
    const e = effOf(f, p.id)
    if (e.commander === o.owner) commands++
    else if (e.viewer === o.owner && p.id !== o.owner) sees++
  }
  return [
    { kind: 'info', text: INFO.deskLive(n, commands, sees) }, goTo,
    item('pause', L.pauseDesk(n), { do: 'pause', target: t }), takeIt, inventory, passIt, revoke,
  ]
}

// ---- the tab's menu (section 3, "Menu da aba") --------------------------------------------------------------------------------------

/** A tab's menu in its two places: the top block (the owner's own section) and the rows that go in the "Agente" group. */
export interface PaneMenuParts { top: Row[]; agent: Row[] }

/**
 * The owner's own section (the menu of the tab of the agent that owns): the title and "pausar em tudo" for the top, and what
 * is theirs ("O que é de X", one line per desk or tab) for the "Agente" group.
 */
function ownerSection(f: MenuFacts, paneId: string): PaneMenuParts {
  const none: PaneMenuParts = { top: [], agent: [] }
  const p = f.panes.find(x => x.id === paneId)
  if (!p?.agent) return none
  const n = f.nameOf(paneId)
  const frozen = f.frozen.get(paneId)
  const deskNameOf = (deskId: string | undefined): string => f.desks.find(d => d.id === deskId)?.name ?? 'Gaveta'
  const mesas = f.desks.filter(d => liveOwner(f.deskOwner.get(d.id)) === paneId)
  const guias = f.panes.filter(x => x.id !== paneId && liveOwner(f.paneOwner.get(x.id)) === paneId)
  if (frozen) {
    return { top: [{ kind: 'info', text: INFO.ownerPausedAll(clockOfFacts(f, frozen.since)) }, item('play', L.resumeAll(n), { do: 'resume-all', owner: paneId }, { pin: 'primary' })], agent: [] }
  }
  if (mesas.length === 0 && guias.length === 0) return none
  const places = [...new Set(guias.map(g => deskNameOf(g.deskId)))]
  const children: Row[] = [
    ...mesas.map(d => item('cards', L.deskChild(d.name), { do: 'go', target: desk(d.id) })),
    ...guias.map(g => item('terminal-window', L.paneChild(deskNameOf(g.deskId), g.title), { do: 'go', target: pane(g.id) })),
  ]
  return {
    top: [
      { kind: 'info', text: INFO.ownerOwns(mesas.map(d => d.name), guias.length, places) },
      item('pause', L.pauseAll(n), { do: 'pause-all', owner: paneId }, { pin: 'icon' }),
    ],
    agent: [{ kind: 'info', text: L.whatIsOf(n) }, ...children],
  }
}

/** Where the hand of a commanded pane is held: its own, its desk's, or the owner's pause everywhere. */
function handSource(f: MenuFacts, paneId: string, eff: Effective): { at: 'pane' | 'desk' | 'all'; hand?: Hand; since: string } | undefined {
  if (eff.hand !== 'user' || eff.commander === undefined) return undefined
  const own = f.paneHand.get(paneId)
  if (own) return { at: 'pane', hand: own, since: own.since }
  const p = f.panes.find(x => x.id === paneId)
  const dh = eff.via === 'desk' && p?.deskId !== undefined ? f.deskHand.get(p.deskId) : undefined
  if (dh) return { at: 'desk', hand: dh, since: dh.since }
  return { at: 'all', since: f.frozen.get(eff.commander)?.since ?? '' }
}

/** The whole menu of a tab as one column (the top block, a separator, the "Agente" rows); the seams use `paneMenuParts`. */
export function paneMenu(f: MenuFacts, paneId: string): Row[] {
  const { top, agent } = paneMenuParts(f, paneId)
  return top.length > 0 && agent.length > 0 ? [...top, { kind: 'sep' }, ...agent] : [...top, ...agent]
}

export function paneMenuParts(f: MenuFacts, paneId: string): PaneMenuParts {
  const p = f.panes.find(x => x.id === paneId)
  // Ownership is about terminal tabs (they have a slot); a note, preview, browser or channel tab is never given.
  if (!p || p.type !== 'terminal') return { top: [], agent: [] }
  const own = ownerSection(f, paneId)
  const rows: Row[] = [...own.agent]
  if (own.top.length > 0 && f.frozen.has(paneId)) return own // paused everywhere: the preview shows only the way back

  const eff = effOf(f, paneId)
  const t = pane(paneId)
  const pane1: Row[] = []
  const cmd = eff.commander
  // An agent's own tab can be given to itself ("de si") in one click, without the picker.
  const selfRow: Row[] = p.agent && eff.via !== 'self' ? [item('robot', L.givePaneSelf, { do: 'give-self', target: t })] : []

  if (cmd === undefined) {
    if (eff.ended?.on === 'pane') {
      const w = f.waiting?.(paneId)
      pane1.push({ kind: 'info', text: INFO.paneEnded(eff.ended.name, w?.kind === 'waiting') })
      if (w?.kind === 'waiting') pane1.push({ kind: 'info', text: INFO.answerInPane })
      pane1.push(...awayRows(f, t), item('robot', L.givePane, { do: 'give', target: t }), ...selfRow)
      const deskOwner = p.deskId !== undefined ? liveOwner(f.deskOwner.get(p.deskId)) : undefined
      pane1.push(deskOwner !== undefined
        ? item('arrow-u-up-left', L.returnToDesk(f.nameOf(deskOwner)), { do: 'revoke', target: t })
        : item('check', L.keepPane, { do: 'revoke', target: t }))
    } else {
      pane1.push(...awayRows(f, t), item('robot', L.givePane, { do: 'give', target: t }), ...selfRow)
    }
  } else {
    const n = f.nameOf(cmd)
    const inventory = item('sliders-horizontal', eff.via === 'self' ? L.inventorySelf(n) : L.inventoryPane(n), { do: 'inventory', target: t })
    const src = handSource(f, paneId, eff)
    if (src) {
      const what = src.hand?.why ?? 'paused'
      const target = src.at === 'desk' && p.deskId !== undefined ? desk(p.deskId) : t
      const before = eff.via === 'desk' ? `${n}, pela mesa` : eff.via === 'self' ? `${n}, de si` : n
      if (what === 'taken') {
        pane1.push({ kind: 'info', text: INFO.paneTaken(before) })
        pane1.push(src.at === 'desk'
          ? item('arrow-u-up-left', L.returnDesk(n), { do: 'resume', target }, { pin: 'highlight', id: RETURN_ID })
          : item('arrow-u-up-left', L.returnPane(n), { do: 'resume', target }, { pin: 'highlight', id: RETURN_ID }))
      } else {
        pane1.push({ kind: 'info', text: src.at === 'all' ? INFO.ownerPausedAll(clockOfFacts(f, src.since)) : INFO.panePaused(n, clockOfFacts(f, src.since)) })
        pane1.push(src.at === 'all'
          ? item('play', L.resumeAll(n), { do: 'resume-all', owner: cmd }, { pin: 'primary' })
          : src.at === 'desk'
            ? item('play', L.resumeDesk(n), { do: 'resume', target }, { pin: 'primary' })
            : item('play', eff.via === 'self' ? L.resumeSelf(n) : L.resumePane(n), { do: 'resume', target }, { pin: 'primary' }))
      }
      if (eff.via !== 'self') pane1.push(item('swap', L.givePaneOtherShort, { do: 'give', target: t }))
      pane1.push(inventory)
    } else {
      const w = f.waiting?.(paneId)
      const goTo = item('arrow-square-out', L.goTo(n), { do: 'go-owner', owner: cmd }, { pin: 'icon', agent: cmd })
      const pause = item('pause', eff.via === 'self' ? L.pauseSelf(n) : L.pausePane(n), { do: 'pause', target: t }, eff.via === 'self' ? {} : { pin: 'icon' })
      if (eff.via === 'desk') {
        const take = item('hand-grabbing', w ? L.takeAndAnswer : L.take, { do: 'take', target: t }, { pin: 'icon' })
        if (w) pane1.push({ kind: 'info', text: INFO.paneWaits(n, waitingWhat(w.kind), w.at ? clockOfFacts(f, w.at) : '') }, goTo, take)
        else pane1.push({ kind: 'info', text: INFO.paneByDesk(n) }, take)
        pane1.push(pause, item('robot', L.givePaneOther, { do: 'give', target: t }), ...selfRow, inventory)
      } else if (eff.via === 'pane') {
        const take = item('hand-grabbing', w ? L.takeAndAnswer : L.take, { do: 'take', target: t }, { pin: 'icon' })
        const tail = [item('swap', L.givePaneOtherShort, { do: 'give', target: t }), ...selfRow, item('arrow-u-up-left', L.backToDesk(n), { do: 'revoke', target: t }), inventory]
        if (w) pane1.push({ kind: 'info', text: INFO.paneWaits(n, waitingWhat(w.kind), w.at ? clockOfFacts(f, w.at) : '') }, goTo, take, pause, ...tail)
        else pane1.push({ kind: 'info', text: INFO.paneGiven(n, eff.viewer !== undefined ? f.nameOf(eff.viewer) : undefined) }, take, pause, goTo, ...tail)
      } else {
        pane1.push({ kind: 'info', text: INFO.paneSelf(n) }, pause, inventory, item('arrow-u-up-left', L.revokeSelf(n), { do: 'revoke', target: t }))
      }
    }
  }
  if (rows.length > 0 && pane1.length > 0) rows.push({ kind: 'sep' })
  rows.push(...pane1)
  return { top: own.top, agent: rows }
}

// ---- the seams ---------------------------------------------------------------------------------------------------------------------

/**
 * The app's rows for a model: an info line is a heading, an item runs its action, a submenu has its items as children.
 * `group` is the tab-menu group every item asks for (the headings and separators follow the item after them).
 */
export function toRows(rows: readonly Row[], run: (act: Action) => void, group?: ContextMenuItem['group']): ContextMenuRow[] {
  const out: ContextMenuRow[] = []
  for (const r of rows) {
    if (r.kind === 'info') out.push({ heading: r.text })
    else if (r.kind === 'sep') out.push('sep')
    else if (r.kind === 'item') {
      out.push({ id: r.id ?? rowIdOf(r.act), icon: r.icon, label: r.label, run: () => run(r.act), ...(r.pin ? { pin: r.pin } : {}), ...(r.danger ? { danger: true } : {}), ...(r.disabled ? { disabled: true } : {}), ...(r.agent ? { agent: r.agent } : {}), ...(group ? { group } : {}) })
    } else {
      out.push({ ...(r.id ? { id: r.id } : {}), icon: r.icon, label: r.label, run: () => {}, children: toRows(r.children, run) })
    }
  }
  return out
}

export const titleOf = (ui: TetherUi, p: { id: string; file?: string; cwd?: string; type: string }): string => {
  const a = ui.agents.get(p.id)
  if (a) return a.name
  const path = p.file ?? p.cwd
  return path ? (path.split(/[\\/]/).filter(Boolean).pop() ?? p.type) : p.type
}

/** The facts as the app has them now. */
export function readFacts(ui: TetherUi): MenuFacts {
  const desks = ui.desks.list()
  const deskOf = new Map<string, string>()
  for (const d of desks) for (const id of d.panes) deskOf.set(id, d.id)
  const map = <T>(kind: 'desk' | 'pane', key: string): Map<string, T> => new Map(ui.objects.entries<T>(kind, key))
  const facts: MenuFacts = {
    panes: ui.panes.all().map(p => ({ id: p.id, type: p.type, deskId: deskOf.get(p.id), title: titleOf(ui, p), agent: p.agent !== undefined })),
    desks: desks.map(d => ({ id: d.id, name: d.name, ...(d.agent ? { agent: true } : {}) })),
    paneOwner: map<Ownership>('pane', OBJECT_KEYS.owner),
    paneHand: map<Hand>('pane', OBJECT_KEYS.hand),
    deskOwner: map<Ownership>('desk', OBJECT_KEYS.owner),
    deskHand: map<Hand>('desk', OBJECT_KEYS.hand),
    frozen: map<Frozen>('pane', OBJECT_KEYS.frozen),
    nameOf: id => beingName(ui, id) ?? ui.agents.nameOf(id),
    waiting: id => waitingOf(ui, facts, id),
    openedBy: (owner, deskId) => openedPanes(ui, facts, owner, deskId).length,
    away: awayOwners.state(),
    agentHere: id => ui.agents.get(id) !== undefined,
  }
  return facts
}

/**
 * What a pane waits for, as the menus say it. A pane commanded by someone waits for that owner when the daemon sent the attention
 * to it (the diamond); a pane nobody commands (its owner ended) waits for the person, and says so in its own words.
 */
function waitingOf(ui: TetherUi, f: MenuFacts, paneId: string): Waiting | undefined {
  const s = ui.panes.slotFacts(paneId)
  if (!s) return undefined
  if (s.routed) return { kind: s.routed.value, ...(s.routed.since ? { at: s.routed.since } : {}) }
  if (s.attention && effOf(f, paneId).commander === undefined) return { kind: s.attention.value, ...(s.attention.since ? { at: s.attention.since } : {}) }
  return undefined
}

/** The panes of a desk the owner's agent opened (SlotMeta.createdBy: this extension, acting for that slot). */
export function openedPanes(ui: TetherUi, f: MenuFacts, owner: OwnerId, deskId: string): string[] {
  return f.panes.filter(p => p.deskId === deskId && p.id !== owner).filter(p => {
    const c = ui.panes.slotFacts(p.id)?.createdBy
    return c?.ext === EXT_ID && c.slotId === owner
  }).map(p => p.id)
}

/** Puts the menus of ownership in the pill and in every tab; `run` does the action of a picked row. */
export function menus(ui: TetherUi, run: (act: Action) => void): IDisposable[] {
  return [
    ui.desks.menu(deskId => toRows(deskMenu(readFacts(ui), deskId), run)),
    // The owner's title and "pausar em tudo" stay on top; the rest of the tab's ownership goes in "Agente".
    ui.panes.tabMenu(p => toRows(paneMenuParts(readFacts(ui), p.id).top, run), { place: 'top' }),
    ui.panes.tabMenu(p => toRows(paneMenuParts(readFacts(ui), p.id).agent, run, 'agent')),
  ]
}
