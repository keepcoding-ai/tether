// The gestures of ownership in the app (tether for agents): giving a pane or a desk (the picker, then the dialog, with "Voltar"),
// revoking, taking and giving back, pausing and resuming in the three scopes (pane, desk, everything of one owner), going to the
// owner. Each gesture is one write to `objects` (this extension's space), the very value `store.*` of the daemon writes
// (daemon/ownership.ts): the daemon's reconciler is what acts on the door, from the change event, so a gesture made with the
// daemon busy is not lost and both sides never decide differently. Nothing here activates a pane or switches a desk, but
// "Ir para", which is a request to go. What an agent that runs a command does is no write of the app, whose writes are the
// person's: the daemon is asked for it, with the call that says who acts (daemon/give-by-command.ts). The commands (`for-agents.give`, `.take`...) take `{ kind, id }`: with it they act
// there, with no picker for a given `to`; without it they act on the active pane.
import { isAfar } from '../../../app/renderer/afar.ts'
import type { AgentPane } from '../../../app/renderer/agent-panes.ts'
import type { RunContext } from '../../../app/renderer/commands.ts'
import type { PaneEmblem, PickItem, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { identityOf } from '../../../app/renderer/agent-identity-rules.ts'
import { OBJECT_KEYS, refusesAgentDesk, type Frozen, type Hand, type OwnerId, type Ownership } from '../rules.ts'
import { effOf, menus, openedPanes, readFacts, type Action, type MenuFacts, type Target } from './menus.ts'
import { optionalText, textOf, withInput, type AgentInput } from '../../command-input.ts'
import { GESTURE_REQUEST, GIVE_REQUEST, type Gesture, type GestureArgs, type GiveArgs } from '../sleep-names.ts'
import { ownsCount } from './holds.ts'
import { PICK, closeOpenedDialog, giveDeskDialog, givePaneDialog, revokeDeskDialog, waitingWhat } from './texts.ts'
import { clockOf, initialOf } from './view-model.ts'

const MAX_RECENT = 3

// ---- the picker's rows (step 1), pure ----------------------------------------------------------------------------------------

export interface PickContext {
  /** The desk the target is in ("Nesta mesa"). */
  deskId?: string | undefined
  /** The owner the target has now: it is not offered again. */
  exclude?: OwnerId | undefined
  /** The agents given most recently, newest first. */
  recent: readonly OwnerId[]
  /** How many desks and panes each agent owns, for the line under its name. */
  owns(id: OwnerId): { mesas: number; guias: number }
  /** The pane being given: its own agent reads "ela mesma: de si". */
  paneId?: string | undefined
  /** Reads the emblem of a guia (its slot id); rows with none stay bare. */
  emblemOf?: ((id: string) => PaneEmblem | undefined) | undefined
}

/** Only live agents (F8); "Recentes", then "Nesta mesa", then "Outras mesas", then "Sem mesa" (no tab at all), each by name. */
export function pickItems(agents: readonly AgentPane[], c: PickContext): PickItem<OwnerId>[] {
  const live = agents.filter(a => a.alive && a.slotId !== c.exclude)
  const byName = (a: AgentPane, b: AgentPane): number => a.name.localeCompare(b.name)
  const recent = c.recent.map(id => live.find(a => a.slotId === id)).filter((a): a is AgentPane => a !== undefined)
  const rest = live.filter(a => !recent.includes(a))
  const here = rest.filter(a => c.deskId !== undefined && a.deskId === c.deskId).sort(byName)
  const loose = rest.filter(a => a.placed === false).sort(byName)
  const elsewhere = rest.filter(a => !here.includes(a) && !loose.includes(a)).sort(byName)
  const row = (a: AgentPane, group: string): PickItem<OwnerId> => {
    const o = c.owns(a.slotId)
    const place = a.inDrawer ? 'a Gaveta' : (a.deskTitle ?? '')
    const where = a.placed === false ? PICK.noDesk : place ? PICK.livesIn(place) : ''
    const detail = [a.slotId === c.paneId ? PICK.itself : where,o.mesas + o.guias > 0 ? PICK.owns(o.mesas, o.guias) : ''].filter(Boolean).join(' · ')
    const emblem = c.emblemOf?.(a.slotId)
    return { value: a.slotId, label: a.name, engine: a.kind, letter: initialOf(a.name), hue: hueOf(a.slotId), ...(detail ? { detail } : {}), ...(emblem ? { emblem } : {}), group }
  }
  return [...recent.map(a => row(a, PICK.groupRecent)), ...here.map(a => row(a, PICK.groupHere)), ...elsewhere.map(a => row(a, PICK.groupElsewhere)), ...loose.map(a => row(a, PICK.groupNoDesk))]
}

// ---- the writes: the same values as OwnershipStore ----------------------------------------------------------------------------

/** The gestures of ownership, written here or asked of the PC from afar. */
interface OwnerWrites {
  give(t: Target, to: OwnerId): Promise<void>
  revoke(t: Target): Promise<void>
  hand(t: Target, why: Hand['why']): Promise<void>
  handBack(t: Target): Promise<void>
  freeze(owner: OwnerId): Promise<void>
  unfreeze(owner: OwnerId): Promise<void>
}

export function writes(ui: TetherUi, now: () => string = () => new Date().toISOString()): OwnerWrites {
  if (isAfar()) return writesAfar(ui)
  const set = (kind: 'pane' | 'desk', id: string, key: string, value: unknown): Promise<void> => ui.objects.set(kind, id, key, value)
  return {
    give(t: Target, to: OwnerId): Promise<void> {
      const value: Ownership = { owner: to, since: now(), givenBy: 'user' }
      return set(t.kind, t.id, OBJECT_KEYS.owner, value)
    },
    revoke: (t: Target): Promise<void> => set(t.kind, t.id, OBJECT_KEYS.owner, undefined),
    hand(t: Target, why: Hand['why']): Promise<void> {
      const value: Hand = { with: 'user', why, by: 'gesture', since: now() }
      return set(t.kind, t.id, OBJECT_KEYS.hand, value)
    },
    handBack: (t: Target): Promise<void> => set(t.kind, t.id, OBJECT_KEYS.hand, undefined),
    freeze(owner: OwnerId): Promise<void> {
      const value: Frozen = { since: now() }
      return set('pane', owner, OBJECT_KEYS.frozen, value)
    },
    unfreeze: (owner: OwnerId): Promise<void> => set('pane', owner, OBJECT_KEYS.frozen, undefined),
  }
}

/** From afar the owners are the PC's to write: each gesture is asked of it, and a refusal is said here with its reason. */
function writesAfar(ui: TetherUi): OwnerWrites {
  const said = async (asked: Promise<unknown>): Promise<void> => {
    try { await asked } catch (e) { ui.toast.show({ text: (e as Error).message }); throw e }
  }
  const gesture = (what: Gesture, t: Target, all?: true): Promise<void> => said(ui.daemon.request(GESTURE_REQUEST, { do: what, kind: t.kind, id: t.id, ...(all ? { all } : {}) } satisfies GestureArgs))
  return {
    give: (t, to) => said(ui.daemon.request(GIVE_REQUEST, { kind: t.kind, id: t.id, to } satisfies GiveArgs)),
    revoke: t => gesture('revoke', t),
    hand: (t, why) => gesture(why === 'paused' ? 'pause' : 'take', t),
    handBack: t => gesture('return', t),
    freeze: owner => gesture('pause', { kind: 'pane', id: owner }),
    unfreeze: owner => gesture('resume', { kind: 'pane', id: owner }, true),
  }
}
/** A gesture of an agent, by a command it ran: the daemon does it and signs it. `all`: of the owner `t` everywhere. */
export const askGesture = (ui: TetherUi, gesture: Gesture, t: Target, ctx: RunContext, all = false): Promise<unknown> =>
  ui.daemon.request(GESTURE_REQUEST, { do: gesture, kind: t.kind, id: t.id, ...(all ? { all: true } : {}) } satisfies GestureArgs, { call: ctx.call })

const isTarget = (v: unknown): v is Target => {
  const o = v as Partial<Target> | null
  return typeof o === 'object' && o !== null && (o.kind === 'pane' || o.kind === 'desk') && typeof o.id === 'string' && o.id.length > 0
}

/** The argument of a command: a target, with an owner for the scope "all" and the agent to give to. */
interface CommandArg extends Partial<Target> { scope?: 'all'; to?: string }

export function gestures(ui: TetherUi): IDisposable[] {
  const w = writes(ui)
  const recent: OwnerId[] = []
  const warn = (what: string) => (e: unknown): void => { console.error(`for-agents: ${what}: ${(e as Error).message}`) }

  const remember = (to: OwnerId): void => {
    const at = recent.indexOf(to)
    if (at >= 0) recent.splice(at, 1)
    recent.unshift(to)
    recent.length = Math.min(recent.length, MAX_RECENT)
  }

  /** The one write of a gift; an agent desk to an agent that already owns another is refused here (one agent desk per agent). `ctx`: an agent gives. */
  const give = async (t: Target, to: OwnerId, ctx?: RunContext): Promise<void> => {
    const f = readFacts(ui)
    if (t.kind === 'desk' && refusesAgentDesk(f.desks, id => f.deskOwner.get(id), t.id, to)) throw new Error(`${f.nameOf(to)} já tem uma mesa de agente`)
    if (ctx) await ui.daemon.request(GIVE_REQUEST, { kind: t.kind, id: t.id, to } satisfies GiveArgs, { call: ctx.call })
    else await w.give(t, to)
  }

  const deskName = (f: MenuFacts, id: string): string => f.desks.find(d => d.id === id)?.name ?? id
  const paneTitle = (f: MenuFacts, id: string): string => f.panes.find(p => p.id === id)?.title ?? id
  const ownsOf = (f: MenuFacts) => (id: OwnerId): { mesas: number; guias: number } => ownsCount(f, id)
  const deskOf = (f: MenuFacts, t: Target): string | undefined => (t.kind === 'desk' ? t.id : f.panes.find(p => p.id === t.id)?.deskId)

  /** The owner a target has now (live), whatever the way: its own, its desk's. */
  const ownerOfTarget = (f: MenuFacts, t: Target): OwnerId | undefined => {
    if (t.kind === 'desk') { const o = f.deskOwner.get(t.id); return o && !o.ended ? o.owner : undefined }
    return effOf(f, t.id).commander
  }

  /** The dialog of step 2 for `to` on the target, from the facts of now. */
  const dialogFor = (f: MenuFacts, t: Target, to: OwnerId) => {
    const name = f.nameOf(to)
    const who = identityOf({ kind: ui.agents.get(to)?.kind ?? 'shell', name, seed: to, emblem: ui.panes.personEmblem(to) })
    const engine = { icon: who.engine.icon, mark: who.mark }
    if (t.kind === 'desk') {
      const from = f.deskOwner.get(t.id)
      const members = f.panes.filter(p => p.deskId === t.id && p.id !== to)
      const kept = members.filter(p => { const o = f.paneOwner.get(p.id); return o && !o.ended && o.owner !== to })
      const toPane = f.panes.find(p => p.id === to)
      const away = toPane && toPane.deskId !== t.id ? (toPane.deskId !== undefined ? deskName(f, toPane.deskId) : 'a Gaveta') : undefined
      return giveDeskDialog({
        desk: deskName(f, t.id), to: name,
        ...(from && !from.ended ? { from: f.nameOf(from.owner) } : {}),
        commands: members.filter(p => { const o = f.paneOwner.get(p.id); return !o || o.owner === to }).length,
        keptByOthers: kept.map(p => ({ title: p.title, owner: f.nameOf(f.paneOwner.get(p.id)!.owner) })),
        livesIn: away,
        engine,
      })
    }
    const eff = effOf(f, t.id)
    const w = f.waiting?.(t.id)
    const p = f.panes.find(x => x.id === t.id)
    const deskOwner = p?.deskId !== undefined ? f.deskOwner.get(p.deskId) : undefined
    return givePaneDialog({
      pane: paneTitle(f, t.id), to: name, itself: to === t.id,
      from: eff.commander !== undefined ? { name: f.nameOf(eff.commander), byDesk: eff.via === 'desk' } : undefined,
      viewer: deskOwner && !deskOwner.ended && deskOwner.owner !== to ? f.nameOf(deskOwner.owner) : undefined,
      pending: w ? `${waitingWhat(w.kind)}${w.at ? `, ${clockOf(w.at)}` : ''}` : undefined,
      engine,
    })
  }

  /** Step 1 (the picker) and step 2 (the dialog); "Voltar" goes back to step 1; the write is the last thing. */
  async function giveFlow(t: Target, ctx?: RunContext): Promise<void> {
    for (;;) {
      const f = readFacts(ui)
      const current = ownerOfTarget(f, t)
      const passing = t.kind === 'desk' && current !== undefined
      const to = await ui.pick.list<OwnerId>({
        title: t.kind === 'desk' ? (passing ? PICK.titleDeskPass : PICK.titleDesk)(deskName(f, t.id)) : PICK.titlePane(paneTitle(f, t.id)),
        placeholder: PICK.placeholder,
        emptyText: PICK.empty,
        items: pickItems(ui.agents.list(), { deskId: deskOf(f, t), exclude: current, recent, owns: ownsOf(f), emblemOf: id => ui.panes.personEmblem(id), ...(t.kind === 'pane' ? { paneId: t.id } : {}) }),
      })
      if (to === undefined) return
      const answer = await ui.dialogs.ask(dialogFor(readFacts(ui), t, to))
      if (answer.choice === 'back') continue
      if (answer.choice !== 'give') return
      remember(to)
      await give(t, to, ctx)
      return
    }
  }

  /** The gift with everything named (an agent's): the picker never opens; the dialog of step 2 does, unless `confirmed`. */
  async function giveNamed(input: AgentInput, ctx?: RunContext): Promise<{ given: boolean; to: OwnerId } & Target> {
    const pane = optionalText(input, 'pane')
    const desk = optionalText(input, 'desk')
    if ((pane === undefined) === (desk === undefined)) throw new Error('give either "pane" or "desk"')
    const t: Target = pane !== undefined ? { kind: 'pane', id: pane } : { kind: 'desk', id: desk! }
    const to = textOf(input, 'to')
    const f = readFacts(ui)
    if (!(t.kind === 'pane' ? f.panes : f.desks).some(x => x.id === t.id)) throw new Error(`there is no ${t.kind} "${t.id}"`)
    if (ui.agents.get(to)?.alive !== true) throw new Error(`there is no live agent "${to}"`)
    if (input.confirmed !== true) {
      const answer = await ui.dialogs.ask(dialogFor(f, t, to))
      if (answer.choice !== 'give') return { given: false, ...t, to }
    }
    await give(t, to, ctx)
    return { given: true, ...t, to }
  }

  /** "Dar esta guia ao próprio agente…": step 2 only, with the pane itself as the owner ("de si"); "Voltar" opens the picker. */
  async function giveSelf(t: Target): Promise<void> {
    const answer = await ui.dialogs.ask(dialogFor(readFacts(ui), t, t.id))
    if (answer.choice === 'back') return giveFlow(t)
    if (answer.choice !== 'give') return
    remember(t.id)
    await w.give(t, t.id)
  }

  async function revokeDesk(t: Target): Promise<void> {
    const f = readFacts(ui)
    const o = f.deskOwner.get(t.id)
    if (!o) return
    if (o.ended) { await w.revoke(t); return }
    const members = f.panes.filter(p => p.deskId === t.id)
    const answer = await ui.dialogs.ask(revokeDeskDialog({
      desk: deskName(f, t.id), owner: f.nameOf(o.owner),
      commands: members.filter(p => effOf(f, p.id).commander === o.owner && effOf(f, p.id).via === 'desk').length,
      keptByOthers: members.filter(p => { const po = f.paneOwner.get(p.id); return po && !po.ended && po.owner !== o.owner }).map(p => ({ owner: f.nameOf(f.paneOwner.get(p.id)!.owner) })),
    }))
    if (answer.choice === 'revoke') await w.revoke(t)
  }

  /** "Fechar as guias que <dono> abriu (N)…": the dialog says what happens to the agents; the panes close one by one, none activated. */
  async function closeOpened(deskId: string, owner: OwnerId): Promise<void> {
    const f = readFacts(ui)
    const ids = openedPanes(ui, f, owner, deskId)
    if (ids.length === 0) return
    const name = f.deskOwner.get(deskId)?.ended?.name ?? f.nameOf(owner)
    const answer = await ui.dialogs.ask(closeOpenedDialog({ owner: name, guias: ids.length, desk: deskName(f, deskId) }))
    if (answer.choice !== 'close' && answer.choice !== 'stop') return
    for (const id of ids) await ui.panes.closeGuide(id, { process: answer.choice === 'stop' ? 'stop' : 'keep' })
  }

  const goTo = (f: MenuFacts, t: Target): void => {
    if (t.kind === 'pane') { ui.panes.reveal(t.id); return }
    const first = f.panes.find(p => p.deskId === t.id)
    if (first) ui.panes.reveal(first.id)
  }

  /** What a row of a menu does. */
  function run(act: Action): void {
    const f = readFacts(ui)
    const done = (p: Promise<void>): void => { p.catch(warn(act.do)) }
    switch (act.do) {
      case 'go-owner': ui.agents.focus(act.owner); return
      case 'go': goTo(f, act.target); return
      case 'take': done(w.hand(act.target, 'taken')); return
      case 'pause': done(w.hand(act.target, 'paused')); return
      case 'resume': done(w.handBack(act.target)); return
      case 'pause-all': done(w.freeze(act.owner)); return
      case 'resume-all': done(w.unfreeze(act.owner)); return
      case 'give': done(giveFlow(act.target)); return
      case 'give-self': done(giveSelf(act.target)); return
      case 'revoke': done(act.target.kind === 'desk' ? revokeDesk(act.target) : w.revoke(act.target)); return
      case 'keep-desk': done(w.revoke({ kind: 'desk', id: act.deskId })); return
      case 'inventory': void ui.commands.run('for-agents.inventory', act.target); return
      case 'close-opened': done(closeOpened(act.deskId, act.owner)); return
    }
  }

  // ---- the commands ----------------------------------------------------------------------------------------------------------------

  const targetOf = (arg: unknown): Target | undefined => {
    if (arg !== undefined) return isTarget(arg) ? arg : undefined
    const id = ui.panes.activeId()
    return id ? { kind: 'pane', id } : undefined
  }
  const command = (id: string, body: (t: Target, arg: CommandArg, ctx?: RunContext) => unknown): IDisposable =>
    ui.commands.registerCommand(id, (_source, arg, ctx) => {
      const t = targetOf(arg)
      return t && body(t, (arg ?? {}) as CommandArg, ctx)
    })
  /** `hers`: the person's own write. */
  const gesture = (name: Gesture, hers: (t: Target, all: boolean) => Promise<void>): IDisposable =>
    command(`for-agents.${name}`, (t, { scope }, ctx) => (ctx ? askGesture(ui, name, t, ctx, scope === 'all') : hers(t, scope === 'all')))

  /** An agent's "go to the owner" of the pane it names. */
  function showOwnerNamed(input: AgentInput): { shown: true; pane: string } {
    const pane = textOf(input, 'pane')
    const f = readFacts(ui)
    if (!f.panes.some(p => p.id === pane)) throw new Error(`there is no pane "${pane}"`)
    const owner = ownerOfTarget(f, { kind: 'pane', id: pane })
    if (owner === undefined) throw new Error(`the pane "${pane}" has no owner`)
    ui.agents.focus(owner)
    return { shown: true, pane }
  }

  const commands: IDisposable[] = [
    ui.commands.registerCommand('for-agents.give', withInput(giveNamed, async (_source, arg, ctx) => {
      const t = targetOf(arg)
      if (!t) return
      const to = (arg as CommandArg | undefined)?.to
      if (typeof to === 'string' && to) { remember(to); await give(t, to, ctx); return }
      await giveFlow(t, ctx)
    })),
    gesture('take', t => w.hand(t, 'taken')),
    gesture('return', t => w.handBack(t)),
    gesture('revoke', t => w.revoke(t)),
    gesture('pause', (t, all) => (all ? w.freeze(t.id) : w.hand(t, 'paused'))),
    gesture('resume', (t, all) => (all ? w.unfreeze(t.id) : w.handBack(t))),
    ui.commands.registerCommand('for-agents.go-to-owner', withInput(showOwnerNamed, (_source, arg) => {
      const t = targetOf(arg)
      const owner = t && ownerOfTarget(readFacts(ui), t)
      if (owner !== undefined) ui.agents.focus(owner)
    })),
  ]
  // The e2e drives the commands with an argument (a palette run has none); the same entry the menus' `ui.commands.run` has.
  ui.test.expose('forAgentsRun', (id: string, arg?: unknown) => ui.commands.run(id, arg))
  return [...commands, ...menus(ui, run)]
}
