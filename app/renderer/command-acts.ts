// What the commands that open a box do when the caller already gave the answer (an agent, through window-functions.ts): the act
// alone, by id, with nothing brought forward and nothing asked. app-commands.ts declares each input and calls one of these;
// main.ts gives the port, whose steps are the ones the boxes run once the person has chosen.
//
// Every act checks what it was given before it changes anything, and throws when a pane or a desk does not exist. An act that
// opens or closes panes AROUND a pane takes the desk too: a caller may reach a pane that sits in a desk it does not reach, and
// the desk is what tetherd checks (`targets`).
//
// Pure: no DOM, no dockview.
import type { TerminalAppearance } from '../shared/terminal-theme.ts'
import type { Direction, Target } from './create.ts'
import type { DeskHue } from './desks.ts'
import type { GroupView } from './group-view-rules.ts'
import type { Side } from './sidebar-rules.ts'

export interface PaneFacts {
  /** The desk whose area holds it (a drawer is one); undefined in a pad. */
  desk: string | undefined
  /** What runs in it ('shell', or the agent); undefined for a pane with no process. */
  kind: string | undefined
  asleep: boolean
  suspended: boolean
  /** Its slot is on another machine: closing it is always asked. */
  waiting: boolean
  /** The panes of its group, itself included, in the tabs' order. */
  group: readonly string[]
}

export interface DeskFacts {
  kind: 'queue' | 'agent' | 'system' | 'drawer'
  asleep: boolean
}

/** `call`: of the command an agent ran (RunContext): the new pane is recorded as that agent's. */
export interface OpenSpec { deskId: string; cwd: string; profileId?: string; engine?: string; name?: string; reference?: string; target?: Target; call?: string }
export type Placed = { paneId: string; deskId: string } | { error: string }
export type DeskPlace = 'left' | 'right' | 'first' | 'last'
export interface FoundPane { pane: string; title: string; place?: string; ended?: true }

/** How the board (the card of a pane's group) shows itself. */
export interface BoardFacts { collapsed: boolean; maximized: boolean }
export interface PadFacts { id: string; title: string; side: Side; defaultSide: Side }

export interface CommandActsPort {
  pane(id: string): PaneFacts | undefined
  desk(id: string): DeskFacts | undefined
  activeDesk(): string
  /** The person sees that desk now: it is the one in front, or the one behind an open popup. */
  inView(deskId: string): boolean
  /** The active pane of a desk, whichever desk is in front. */
  activePane(deskId: string): string | undefined
  /** Makes a pane the active one of its desk; the desk in front and the keyboard stay. */
  activate(deskId: string, paneId: string): void
  /** The pane shown next to another in the same desk, on that side. */
  neighbour(deskId: string, paneId: string, side: Direction): string | undefined
  /** Undefined for a pane in no board (a pad). */
  board(paneId: string): BoardFacts | undefined
  setBoard(paneId: string, what: 'collapsed' | 'maximized', on: boolean): void
  setGroupView(paneId: string, view: GroupView): void
  setNoSuspend(paneId: string, on: boolean): void
  detailsShown(paneId: string): boolean
  showDetails(paneId: string, on: boolean): void
  pads(): readonly PadFacts[]
  /** A pad that is closed stays closed, and the keyboard stays. */
  placePad(padId: string, side: Side): void
  /** The project of the window at that folder, with the path it has there. */
  project(folder: string): { path: string; pinned: boolean } | undefined
  toggleProjectPin(path: string): void
  /** How many desks of the queue there are, agent desks aside. */
  commonDesks(): number
  open(spec: OpenSpec): Promise<Placed>
  duplicate(paneId: string, deskId: string, target: Target, call?: string): Promise<Placed>
  /** Whether what is typed in the pane is safe now. */
  settled(paneId: string): Promise<boolean>
  /** Closes with no question. */
  close(paneId: string, process: 'keep' | 'stop'): Promise<void>
  /** Closes as the person does, asking what has to be asked. */
  closeAsking(paneId: string): Promise<void>
  suspend(paneId: string, ask: boolean): Promise<void>
  hibernate(paneId: string, ask: boolean): Promise<void>
  /** Starts a hibernated pane; the refusal's message when it did not start. */
  wake(paneId: string): Promise<string | undefined>
  profiles(): Promise<readonly { id: string; name: string; agent: string }[]>
  /** The refusal's message when the profile was not changed. */
  setProfile(paneId: string, profileId: string | null, restart: boolean): Promise<string | undefined>
  move(paneId: string, from: string, to: string): Promise<string>
  renameDesk(id: string, name: string): boolean
  recolorDesk(id: string, color: DeskHue): void
  placeDesk(id: string, place: DeskPlace): void
  closeDesk(id: string, how: 'move' | 'stop', to?: string): Promise<'unsaved' | undefined>
  closeDeskAsking(id: string): Promise<void>
  drawerPanes(id: string): readonly string[]
  drawerFull(id: string): boolean
  /** The new desk's id; undefined when nothing was converted. */
  convertDrawer(id: string, name: string | undefined): Promise<string | undefined>
  peek(paneId: string): void
  setTheme(theme: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Applies the change over the look in force and gives back what is in force after it. */
  setTerminalLook(change: Partial<TerminalAppearance>): Promise<TerminalAppearance>
  /** The slots the pause took in, or the refusal's message. */
  pause(slotIds: string[], deadlineMs: number | undefined, release: boolean): Promise<{ paused: string[] } | { error: string }>
  associateLinks(): Promise<{ isMine: boolean; current: string | undefined }>
  /** What a path is on the disk. */
  pathKind(path: string): Promise<string>
  openProject(path: string): void
  search(text: string): FoundPane[]
}

export interface OpenAsk { desk?: string; folder?: string; profile?: string; engine?: string; name?: string; beside?: string; side?: Direction }
/** `onScreen` is a target of kind `person`: only who has total reach may give it, so tetherd refuses the others before the call. */
export interface ShowAsk { desk?: string; onScreen?: 'person' }
/** The tab to show in the active group of a desk: so many steps from the active one, a position from 1, or the last. */
export type TabChoice = { step: 1 | -1 } | { position: number | 'last' }
export interface GroupAsk { pane?: string; desk?: string; onScreen?: 'person' }
export interface DeskAsk { desk?: string; name?: string; color?: DeskHue; place?: DeskPlace }

const missing = (what: string): Error => new Error(`Nothing was done: say ${what}.`)

export function createCommandActs(port: CommandActsPort) {
  const paneOf = (id: string | undefined): { id: string; facts: PaneFacts } => {
    if (id === undefined) throw missing('which pane, in `pane`')
    const facts = port.pane(id)
    if (!facts) throw new Error(`there is no pane "${id}" in the tether window`)
    return { id, facts }
  }
  const deskOf = (id: string | undefined, field = 'desk'): { id: string; facts: DeskFacts } => {
    if (id === undefined) throw missing(`which desk, in \`${field}\``)
    const facts = port.desk(id)
    if (!facts) throw new Error(`there is no desk "${id}" in the tether window`)
    return { id, facts }
  }
  /** The pane, which has to be in that very desk. */
  const paneIn = (pane: string | undefined, desk: string): { id: string; facts: PaneFacts } => {
    const p = paneOf(pane)
    if (p.facts.desk !== desk) throw new Error(`the pane "${p.id}" is not in the desk "${desk}"`)
    return p
  }
  /** A desk of the queue that takes panes now. */
  const takesPanes = (id: string | undefined, field = 'desk'): string => {
    const d = deskOf(id, field)
    if (d.facts.kind === 'system' || d.facts.kind === 'drawer') throw new Error(`"${d.id}" is not a desk of the queue: it takes no pane this way`)
    if (d.facts.asleep) throw new Error(`the desk "${d.id}" is hibernated: wake it first`)
    return d.id
  }
  /** What changes what is seen in a desk is done in the one the person is looking at only when that was asked for. */
  const notInHerView = (desk: string, onScreen: 'person' | undefined): void => {
    if (onScreen !== 'person' && port.inView(desk)) throw new Error(`Nothing was done: the person is looking at the desk "${desk}". With total reach, \`onScreen\` as "person" does it there.`)
  }
  /** The desk and its active pane, once it may change what the desk shows. */
  const toShow = (ask: ShowAsk): { desk: string; from: string } => {
    const { id: desk } = deskOf(ask.desk)
    const from = port.activePane(desk)
    if (from === undefined) throw new Error(`the desk "${desk}" has no pane`)
    notInHerView(desk, ask.onScreen)
    return { desk, from }
  }
  const show = (desk: string, from: string, to: string | undefined): { desk: string; pane: string; was: string } => {
    if (to !== undefined && to !== from) port.activate(desk, to)
    return { desk, pane: to ?? from, was: from }
  }
  const agentOf = (pane: string | undefined): string => {
    const { id, facts } = paneOf(pane)
    if (facts.kind === undefined || facts.kind === 'shell') throw new Error(`the pane "${id}" is not an agent's: only an agent is suspended`)
    return id
  }
  const padOf = (id: string | undefined): PadFacts => {
    if (id === undefined) throw missing('which pad, in `pad`')
    const pad = port.pads().find(p => p.id === id)
    if (!pad) throw new Error(`there is no pad "${id}"; there are: ${port.pads().map(p => `${p.id} (${p.title})`).join(', ') || 'none'}`)
    return pad
  }
  const place = (pad: PadFacts, side: Side): { pad: string; side: Side; was: Side } => {
    if (side !== pad.side) port.placePad(pad.id, side)
    return { pad: pad.id, side, was: pad.side }
  }
  const placed = (r: Placed): { pane: string; desk: string } => {
    if ('error' in r) throw new Error(r.error)
    return { pane: r.paneId, desk: r.deskId }
  }

  async function closeOne(id: string, stop: boolean | undefined): Promise<{ closed: boolean; why?: string }> {
    const facts = port.pane(id)
    if (!facts) return { closed: true }
    if (stop === undefined || facts.waiting) {
      await port.closeAsking(id)
      return port.pane(id) ? { closed: false, why: 'cancelled' } : { closed: true }
    }
    if (!(await port.settled(id))) return { closed: false, why: 'unsaved' }
    await port.close(id, stop && facts.kind !== undefined ? 'stop' : 'keep')
    return { closed: port.pane(id) === undefined }
  }

  return {
    /** The box of a command, for a pane that is not the active one. */
    boxOf(pane: string, box: (id: string) => unknown): unknown { return box(paneOf(pane).id) },

    /** `level`: a tab, the edge of a pane's frame, or a new frame at the desk's edge. */
    async open(ask: OpenAsk, level: Target['level'], call?: string): Promise<{ pane: string; desk: string }> {
      const desk = takesPanes(ask.desk)
      if (!ask.folder) throw missing('the folder it opens in, in `folder`')
      if (!ask.profile && !ask.engine) throw missing('what to open, in `profile` or in `engine`')
      if (level === 'frame' && ask.beside === undefined) throw missing('beside which pane, in `beside`')
      if (ask.beside !== undefined) paneIn(ask.beside, desk)
      return placed(await port.open({
        deskId: desk, cwd: ask.folder,
        ...(ask.profile ? { profileId: ask.profile } : {}), ...(ask.engine ? { engine: ask.engine } : {}), ...(ask.name ? { name: ask.name } : {}),
        ...(ask.beside !== undefined ? { reference: ask.beside } : {}),
        ...(level !== 'pane' ? { target: { level, placement: ask.side ?? 'right' } } : {}),
        ...(call !== undefined ? { call } : {}),
      }))
    },

    async duplicate(ask: { pane?: string; desk?: string }, target: Target, call?: string): Promise<{ pane: string; desk: string }> {
      const source = paneOf(ask.pane)
      const desk = takesPanes(ask.desk)
      paneIn(source.id, desk)
      if (source.facts.kind === undefined) throw new Error('only an agent or a terminal can be duplicated')
      return placed(await port.duplicate(source.id, desk, target, call))
    },

    async closePane(ask: { pane?: string; stop?: boolean }): Promise<{ closed: boolean; why?: string }> {
      return closeOne(paneOf(ask.pane).id, ask.stop)
    },

    async closeFrameTabs(ask: { pane?: string; desk?: string; stop?: boolean }): Promise<{ closed: string[]; open: { pane: string; why?: string }[] }> {
      const { facts } = paneOf(ask.pane)
      paneIn(ask.pane, deskOf(ask.desk).id)
      const closed: string[] = []
      const open: { pane: string; why?: string }[] = []
      for (const id of [...facts.group]) {
        const r = await closeOne(id, ask.stop)
        if (r.closed) closed.push(id)
        else open.push({ pane: id, ...(r.why ? { why: r.why } : {}) })
      }
      return { closed, open }
    },

    showTab(ask: ShowAsk, to: TabChoice): { desk: string; pane: string; was: string } {
      const { desk, from } = toShow(ask)
      const tabs = paneOf(from).facts.group
      if ('step' in to) return show(desk, from, tabs[(tabs.indexOf(from) + to.step + tabs.length) % tabs.length])
      const at = to.position === 'last' ? tabs.length : to.position
      const next = tabs[at - 1]
      if (next === undefined) throw new Error(`the active group of the desk "${desk}" has ${tabs.length} tab(s), and no number ${at}`)
      return show(desk, from, next)
    },

    showNeighbour(ask: ShowAsk, side: Direction): { desk: string; pane: string; was: string } {
      const { desk, from } = toShow(ask)
      const next = port.neighbour(desk, from, side)
      if (next === undefined) throw new Error(`there is no pane on that side of "${from}"`)
      return show(desk, from, next)
    },

    /** `on` left out: the other way round from now. */
    setBoard(ask: GroupAsk, what: 'collapsed' | 'maximized', on: boolean | undefined): BoardFacts & { pane: string } {
      const desk = deskOf(ask.desk).id
      const { id } = paneIn(ask.pane, desk)
      const now = port.board(id)
      if (!now) throw new Error(`the pane "${id}" is in no frame of a desk`)
      notInHerView(desk, ask.onScreen)
      const want = on ?? !now[what]
      if (want !== now[what]) port.setBoard(id, what, want)
      return { pane: id, ...(port.board(id) ?? now) }
    },

    setGroupView(ask: { pane?: string; desk?: string }, view: GroupView): { panes: string[]; view: GroupView } {
      const { id, facts } = paneIn(ask.pane, deskOf(ask.desk).id)
      port.setGroupView(id, view)
      return { panes: [...facts.group], view }
    },

    setNoSuspend(ask: { pane?: string }, on: boolean): { pane: string; noSuspend: boolean } {
      const id = agentOf(ask.pane)
      port.setNoSuspend(id, on)
      return { pane: id, noSuspend: on }
    },

    showDetails(ask: { pane?: string; shown?: boolean }): { pane: string; shown: boolean } {
      const { id, facts } = paneOf(ask.pane)
      if (facts.kind === undefined) throw new Error(`the pane "${id}" is not an agent or a terminal: it has no status bar`)
      const now = port.detailsShown(id)
      const shown = ask.shown ?? !now
      if (shown !== now) port.showDetails(id, shown)
      return { pane: id, shown }
    },

    movePad(ask: { pad?: string; side?: Side }): { pad: string; side: Side; was: Side } {
      const pad = padOf(ask.pad)
      return place(pad, ask.side ?? (pad.side === 'left' ? 'right' : 'left'))
    },

    restorePad(ask: { pad?: string }): { pad: string; side: Side; was: Side } {
      const pad = padOf(ask.pad)
      return place(pad, pad.defaultSide)
    },

    pinProject(ask: { folder?: string; pinned?: boolean }): { folder: string; pinned: boolean } {
      if (!ask.folder) throw missing('which project, in `folder`')
      const project = port.project(ask.folder)
      if (!project) throw new Error(`there is no project ${ask.folder} in the window; command.workspace.open-folder adds one`)
      const pinned = ask.pinned ?? !project.pinned
      if (pinned !== project.pinned) port.toggleProjectPin(project.path)
      return { folder: project.path, pinned }
    },

    async suspend(ask: { pane?: string; interrupt?: boolean }): Promise<{ suspended: boolean }> {
      const { id } = paneOf(ask.pane)
      await port.suspend(id, ask.interrupt !== true)
      return { suspended: port.pane(id)?.suspended === true }
    },

    async hibernate(ask: { pane?: string; interrupt?: boolean }): Promise<{ hibernated: boolean }> {
      const { id } = paneOf(ask.pane)
      await port.hibernate(id, ask.interrupt !== true)
      return { hibernated: port.pane(id)?.asleep === true }
    },

    async wake(ask: { pane?: string }): Promise<{ woken: boolean; why?: string }> {
      const { id, facts } = paneOf(ask.pane)
      if (!facts.asleep) return { woken: false, why: 'it is not hibernated' }
      const refused = await port.wake(id)
      return refused === undefined ? { woken: true } : { woken: false, why: refused }
    },

    async switchProfile(ask: { pane?: string; profile?: string; restart?: boolean }): Promise<{ profile: string | null; applies: 'now' | 'next-start' }> {
      const { id, facts } = paneOf(ask.pane)
      if (facts.kind === undefined) throw new Error(`the pane "${id}" is not an agent or a terminal: it has no launch profile`)
      if (ask.profile === undefined) throw missing('which profile, in `profile`')
      const fits = (await port.profiles()).filter(p => p.agent === facts.kind)
      if (ask.profile !== '' && !fits.some(p => p.id === ask.profile)) {
        throw new Error(`there is no profile "${ask.profile}" for ${facts.kind}; there are: ${fits.map(p => `${p.id} (${p.name})`).join(', ') || 'none'}`)
      }
      const profile = ask.profile || null
      const refused = await port.setProfile(id, profile, ask.restart === true)
      if (refused !== undefined) throw new Error(refused)
      return { profile, applies: ask.restart === true ? 'now' : 'next-start' }
    },

    async move(ask: { pane?: string; desk?: string }): Promise<{ moved: boolean; why?: string }> {
      const { id, facts } = paneOf(ask.pane)
      const to = takesPanes(ask.desk)
      if (facts.desk === undefined) return { moved: false, why: 'in-pad' }
      const r = await port.move(id, facts.desk, to)
      return r === 'moved' ? { moved: true } : { moved: false, why: r }
    },

    changeDesk(ask: DeskAsk): { desk: string; changed: string[] } {
      const { id, facts } = deskOf(ask.desk)
      if (facts.kind === 'system' || facts.kind === 'drawer') throw new Error(`"${id}" is not a desk of the queue: it has no name, color or place of its own`)
      if (ask.name === undefined && ask.color === undefined && ask.place === undefined) throw missing('what changes, in `name`, `color` or `place`')
      if (ask.name !== undefined && !ask.name.trim()) throw new Error('a desk needs a name')
      if (ask.place !== undefined && facts.kind === 'agent') throw new Error(`"${id}" is an agent's desk: it has no place in the queue`)
      const changed: string[] = []
      if (ask.name !== undefined && port.renameDesk(id, ask.name)) changed.push('name')
      if (ask.color !== undefined) { port.recolorDesk(id, ask.color); changed.push('color') }
      if (ask.place !== undefined) { port.placeDesk(id, ask.place); changed.push('place') }
      return { desk: id, changed }
    },

    async closeDesk(ask: { desk?: string; stop?: boolean; moveTo?: string }): Promise<{ closed: boolean; why?: string }> {
      const { id, facts } = deskOf(ask.desk)
      if (facts.kind === 'system' || facts.kind === 'drawer') throw new Error(`"${id}" is not a desk of the queue: it does not close`)
      if (facts.kind === 'queue' && port.commonDesks() <= 1) return { closed: false, why: 'last-desk' }
      if (ask.stop === true && ask.moveTo !== undefined) throw new Error('Nothing was done: give `stop` or `moveTo`, not both.')
      if (ask.stop !== true && ask.moveTo === undefined) {
        await port.closeDeskAsking(id)
        return port.desk(id) ? { closed: false, why: 'cancelled' } : { closed: true }
      }
      const to = ask.moveTo === undefined ? undefined : takesPanes(ask.moveTo, 'moveTo')
      if (to === id) throw new Error('a desk cannot move its panes to itself')
      if (port.activeDesk() === id) return { closed: false, why: 'in-view' }
      const r = await port.closeDesk(id, to === undefined ? 'stop' : 'move', to)
      return port.desk(id) ? { closed: false, why: r ?? 'refused' } : { closed: true }
    },

    async convertDrawer(ask: { drawer?: string; name?: string }): Promise<{ desk: string }> {
      const { id, facts } = deskOf(ask.drawer, 'drawer')
      if (facts.kind !== 'drawer') throw new Error(`"${id}" is a desk, not a drawer`)
      if (!port.drawerFull(id)) throw new Error(`the drawer "${id}" is empty: there is nothing to convert`)
      const safe = await Promise.all(port.drawerPanes(id).map(p => port.settled(p)))
      if (safe.includes(false)) throw new Error('something typed in a pane of the drawer could not be saved: nothing was converted')
      const desk = await port.convertDrawer(id, ask.name)
      if (desk === undefined) throw new Error('the drawer was not converted: it keeps everything')
      return { desk }
    },

    peek(ask: { pane?: string }): { shown: string } {
      const { id } = paneOf(ask.pane)
      port.peek(id)
      return { shown: id }
    },

    async setTheme(ask: { theme?: string }): Promise<{ theme: string }> {
      if (ask.theme === undefined) throw missing('which one, in `theme`')
      const r = await port.setTheme(ask.theme)
      if (!r.ok) throw new Error(r.message)
      return { theme: ask.theme }
    },

    setTerminalLook(change: Partial<TerminalAppearance>): Promise<TerminalAppearance> { return port.setTerminalLook(change) },

    async pause(ask: { panes?: string[]; minutes?: number; hibernate?: boolean }): Promise<{ paused: string[]; left: string[] }> {
      const panes = ask.panes ?? []
      if (panes.length === 0) throw missing('which panes, in `panes`')
      for (const id of panes) paneOf(id)
      const r = await port.pause(panes, ask.minutes === undefined ? undefined : ask.minutes * 60_000, ask.hibernate === true)
      if ('error' in r) throw new Error(r.error)
      return { paused: panes.filter(id => r.paused.includes(id)), left: panes.filter(id => !r.paused.includes(id)) }
    },

    async associateLinks(): Promise<{ associated: boolean; opens?: string }> {
      const after = await port.associateLinks()
      return { associated: after.isMine, ...(!after.isMine && after.current ? { opens: after.current } : {}) }
    },

    async openProject(ask: { folder?: string }): Promise<{ folder: string }> {
      if (!ask.folder) throw missing('which folder, in `folder`')
      if ((await port.pathKind(ask.folder)) !== 'folder') throw new Error(`there is no folder ${ask.folder}`)
      port.openProject(ask.folder)
      return { folder: ask.folder }
    },

    search(ask: { text?: string }): { panes: FoundPane[] } {
      if (!ask.text?.trim()) throw missing('what to look for, in `text`')
      return { panes: port.search(ask.text) }
    },
  }
}

export type CommandActs = ReturnType<typeof createCommandActs>
