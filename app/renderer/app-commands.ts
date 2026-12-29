// The app's own commands, declared as data over a narrow host (main.ts implements it): what used to be spread over
// the ≡ menu, the keyboard switch and the native menu now lives in this one list. Ids are stable (the CLI and
// the tests name them); titles are what the palette and the menu show. Add an action here first: the palette,
// the menu and the chord follow.
import type { AfarDevice } from '../shared/api.ts'
import type { HouseActAnswer, HouseActAsk } from '../shared/house-act.ts'
import type { TerminalAppearance } from '../shared/terminal-theme.ts'
import { afarStore } from './afar.ts'
import type { CommandActs, DeskAsk, GroupAsk, OpenAsk, ShowAsk, TabChoice } from './command-acts.ts'
import * as inputs from './command-inputs.ts'
import type { Command, RunContext, RunSource } from './commands.ts'
import { CONVERT_DRAWER_COMMAND, CONVERT_DRAWER_TITLE } from './drawer-convert-rules.ts'
import { DRAWER_NUMBERS } from '../shared/drawer-settings.ts'
import type { EmptyOrigin } from '../shared/empty.ts'
import { DIRECTIONS, DUPLICATE_LABEL, EMPTY_SUFFIX, NEW_EMPTY_DESK_LABEL, NEW_EMPTY_FRAME_LABEL, NEW_FRAME_LABEL, NEW_PANEL_LABEL, NEW_TAB_LABEL, PLACEMENT_LABEL, SPLIT_EMPTY_LABEL, type Direction, type Target } from './create.ts'
import type { FontSizeCommand } from '../shared/font.ts'
import type { Level } from './shortcuts.ts'
import { ALLOW_SUSPEND_LABEL, NO_SUSPEND_LABEL } from './suspend.ts'
import type { PaletteMode } from './palette-rules.ts'
import { GROUP_VIEW_CHOICES, type GroupView } from './group-view-rules.ts'

/** The unread mark's two labels (the tab menu and the palette); the pair follows `SlotState.attentionHeld`. */
export const UNREAD_LABEL = 'Marcar como não lido'
export const READ_LABEL = 'Marcar como lido'
export const unreadLabel = (held: boolean): string => held ? READ_LABEL : UNREAD_LABEL

/**
 * What starts something that ends later answers its promise: an agent's call waits for that end (window-functions.ts). `call`:
 * of the command an agent ran (RunContext), for what its box creates.
 */
export interface CommandHost {
  /** What the commands do when the caller already gave the answer: by id, with no box and nothing brought forward. */
  acts: CommandActs
  /** The contextless popup ("Novo painel…"): the chooser with the "Onde" row. */
  newPanel(opts?: { target?: Target; call?: string }): unknown
  /** Ctrl+Shift+T: an empty pane as a new tab of the active group (origin `add`: Esc closes it), the chooser inside. */
  newTab(): void
  duplicateActive(target: Target, call?: string): unknown
  /**
   * An empty pane (app/shared/empty.ts) relative to the active pane: beside it, at its frame's edge, or in a new frame at the
   * desk's edge. `origin`: from the chord it is a request (`add`: Esc closes it); from the palette it is layout (Esc only leaves).
   */
  splitEmpty(target: Target, origin: EmptyOrigin): void
  /** A new desk after the current one, holding one empty pane. */
  newEmptyDesk(): void
  /**
   * The pane the pane-level commands act on, or undefined: the tab lent to the peek card while the keyboard is in the card,
   * else the current desk's active pane. `'desk'`: always the desk's (the structure commands, move and close, never act on a
   * lent tab: peek-rules.ts isStructureCommand).
   */
  activePane(scope?: 'desk'): string | undefined
  renamePane(id: string): unknown
  /** Renames a pane by id with no field on screen: whether it did, undefined for a pane that does not exist. */
  renamePaneAs(id: string, name: string): Promise<boolean | undefined>
  switchProfile(id: string): unknown
  /** "Reiniciar agente": relaunch the pane's agent resuming the same session (the daemon refuses shells and unreported sessions). */
  restartAgent(id: string): unknown
  /** "Hibernar guia": stop the pane's process and keep it asleep (not started on launch) until woken. */
  suspendPane(id: string): unknown
  /** "Não suspender" / "Permitir suspender": toggles the mark that keeps an agent pane out of the suspension. */
  toggleNoSuspend(id: string): void
  hibernatePane(id: string): unknown
  /** "Marcar como não lido" / "Marcar como lido": toggles the unread mark of a slot's pane (the daemon keeps it through focus). */
  toggleUnread(id: string): unknown
  /** "Guias hibernadas…": the same list as the tab strip's moon, for the current desk; picking one wakes it. */
  asleepMenu(): void
  toggleDetails(id: string): void
  /** The keyboard to the pane's request, unfolding it. */
  openRequest(id: string): void
  /** "Copiar link do painel": a tether:// link to the pane (app/shared/tether-url.ts). */
  copyLink(id: string): void
  copyFolder(id: string): void
  openFolder(id: string): unknown
  /** The board (the card of the pane's group): collapsed to its strip or opened; alone on the desk or the desk back. */
  toggleBoard(id: string, what: 'collapse' | 'maximize'): void
  /** "Mostrar painéis como": the pane's group as tabs or as an accordion (group-views.ts). */
  setGroupView(id: string, view: GroupView): void
  movePane(id: string): unknown
  closePane(id: string): unknown
  createDesk(side: 'before' | 'after'): void
  cycleDesk(step: 1 | -1): void
  goToDesk(position: number): void
  /** Moves the active desk along the queue; at the edge it does nothing. */
  moveActiveDesk(where: 'left' | 'right' | 'first' | 'last'): void
  /** The builder mode (builder-mode.ts) on or off: the "+" at the borders of frames and desks, the content inert. */
  toggleBuilder(): void
  /** The current desk's menu (rename, colour, move…), opened under its chip. */
  deskActions(): void
  closeDesk(): unknown
  toggleDrawer(): void
  /** Opens or closes drawer `n` (1…4), the same toggle as its ⚡. */
  toggleDrawerNumber(n: number): void
  quickShell(call?: string): unknown
  /** "Converter gaveta em mesa": asks the new desk's name, then everything in the active drawer becomes that desk. */
  convertDrawer(): unknown
  /** Closes the peek card (peek.ts); the session it shows keeps running. */
  closePeek(): void
  /** "Espiar guia…": a picker of every tab (and of the live agents with no tab); the pick opens in the card. */
  pickPeek(): unknown
  /** The window's zoom (ui.zoom): one step up (1), one down (-1) or back to 100%. */
  zoom(step: 1 | -1 | 'reset'): void
  /** The size of the channels' text (ui.chatTextScale): one step up (1), one down (-1) or back to 100%. */
  chatTextScale(step: 1 | -1 | 'reset'): void
  openTerminalTheme(): unknown
  fontSize(command: FontSizeCommand): void
  openProfiles(): unknown
  /** The "Sessões" popup: everything running, the polite pause and the resume. */
  sessionsManage(): unknown
  /** Puts the caret in the toolbar's session search. */
  sessionSearch(): void
  /** "Sessões…" / "Pedir pausa…": opens the Sessões menu (the second one with the focus on the pause button); never pauses by itself. */
  sessionsMenu(focusPause: boolean): void
  restoreConfirmations(): void
  /** "Associar links tether:// a este tether…". */
  associateLinks(): unknown
  closeWindow(): void
  /** The answer comes once it is decided, before the act cuts the way it travels. */
  quitAll(ask?: HouseActAsk): Promise<HouseActAnswer> | void
  restartDaemon(ask?: HouseActAsk): Promise<HouseActAnswer> | void
  /** Ends every agent (confirmed in the in-app dialog), restarts the tetherd and resumes the sessions. */
  reloadAll(ask?: HouseActAsk): Promise<HouseActAnswer> | void
  /** A fresh main process; the tetherd and its agents stay. */
  relaunchApp(): void
  toggleDevTools(): void
  toggleFullscreen(): void
  showPalette(mode: PaletteMode): void
  /** The value box of one setting (the same one a row of Ctrl+P opens). */
  editSetting(key: string): unknown
  /** Ctrl+Shift+T: the last pane closed comes back (a slot resumes; a pane type says what else reopens). */
  reopenClosed(): void
  /** The tabs of the active group: next / previous (wrapping), the N-th, the last. */
  cycleTab(step: 1 | -1): void
  goToTab(position: number | 'last'): void
  /** Ctrl+K Ctrl+arrows: the keyboard to the visible pane next to the active one in that direction. */
  focusNeighbour(direction: Direction): void
  /** Ctrl+K W: every tab of the active group closes (each agent pane confirms as a single close does). */
  closeFrameTabs(): unknown
  /** The "Extensões" screen (a tab; one at a time). */
  showExtensions(): void
  /** Ctrl+B / Ctrl+Alt+B: a side bar opens (with the pad it had last) or closes (F10). */
  toggleSideBar(side: 'left' | 'right'): void
  /** The current pad (the open one most recently opened or focused) to the other side bar / back to its default side. */
  moveCurrentPad(): void
  restoreCurrentPad(): void
}

export const GROUP = { pane: 'Painel', frame: 'Quadro', desk: 'Mesa', drawer: 'Gaveta', sidebars: 'Barras laterais', look: 'Aparência', app: 'App', note: 'Nota' } as const

/** The level's wording in a duplicate title: "à direita" (pane), "na borda do quadro, à direita", "num quadro novo, à direita". */
const LEVEL_WORDING: Record<Level, string> = { pane: '', frame: 'na borda do quadro, ', desk: 'num quadro novo, ' }

const SIDE_WORDING: Record<Direction, string> = { left: 'to the left of', right: 'to the right of', above: 'above', below: 'below' }

const DESK_POSITIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9]
const TAB_POSITIONS = DESK_POSITIONS

const RENAME_INPUT = {
  type: 'object', additionalProperties: false, required: ['pane', 'name'],
  properties: {
    pane: { type: 'string', minLength: 1, description: 'The id of the pane; for an agent or a terminal it is its slot id.' },
    name: { type: 'string', description: 'The new name. Empty gives an agent or a terminal its automatic name back.' },
  },
}
const renameAsked = (arg: unknown): { pane: string; name: string } | undefined => {
  const a = arg as { pane?: unknown; name?: unknown } | null | undefined
  return typeof a?.pane === 'string' && typeof a.name === 'string' ? { pane: a.pane, name: a.name } : undefined
}

/** The input of a run: an object with something in it. Anything else is the person's gesture. */
function given<T>(arg: unknown): T | undefined {
  return typeof arg === 'object' && arg !== null && !Array.isArray(arg) && Object.keys(arg).length > 0 ? arg as T : undefined
}
/** With input, the act; without, the box; each with the call it answers when an agent runs it. */
const withInput = <T>(act: (ask: T, call?: string) => unknown, box: (call?: string) => unknown) => (_source: RunSource, arg?: unknown, ctx?: RunContext): unknown => {
  const ask = given<T>(arg)
  return ask ? act(ask, ctx?.call) : box(ctx?.call)
}
const calledIn = (call: string | undefined): { call?: string } => (call === undefined ? {} : { call })
const PANE_AND_DESK = { pane: 'pane', desk: 'desk' }
/** `onScreen` holds the one id of the kind `person`, which only total reach has (src/daemon/door/reach.ts). */
const ON_SCREEN = { onScreen: 'person' }
const SHOWN = 'It never takes the keyboard. The result has the pane that is active there now, and the one that was.'
const OPENED = 'The result has the ids of the new pane and of its desk.'

const PADS_EFFECT = 'It changes the side bars of the window the person is using.'

const NOTICES_TITLE = 'Avisos neste aparelho'
const NOTICES_STATE = { on: 'ligados', off: 'desligados', blocked: 'bloqueados no navegador', unsupported: 'indisponíveis aqui' } as const

/** Of a paired device alone (TetherApi.afar.device): its notices, and leaving it, which the page it goes to asks once more. */
function deviceCommands(device: AfarDevice): Command[] {
  let state: keyof typeof NOTICES_STATE | undefined
  let readAt = 0
  const read = (): void => { readAt = Date.now(); void device.notices().then(s => { state = s }, () => {}) }
  read()
  return [
    { id: 'device.notices', group: GROUP.app, icon: 'bell', scope: 'person',
      // The browser may change it on its own: whoever draws the title has it read again for the next time.
      get title() { if (Date.now() - readAt > 2_000) read(); return state ? `${NOTICES_TITLE}: ${NOTICES_STATE[state]}` : NOTICES_TITLE },
      run: () => device.setNotices(state !== 'on').catch(async (e: unknown) => {
        const { showToast } = await import('./toast.ts')
        showToast({ text: e instanceof Error ? e.message : String(e) })
      }).finally(read) },
    { id: 'device.leave', title: 'Sair deste aparelho…', group: GROUP.app, icon: 'sign-out', scope: 'person', danger: true, run: () => device.leave() },
  ]
}

export function appCommands(host: CommandHost): Command[] {
  const device = afarStore()?.device
  const confirmed = (ask: (o?: HouseActAsk) => unknown) => (source: RunSource, arg?: unknown): unknown =>
    source === 'agent' ? ask({ agent: true, confirmed: given<{ confirm?: boolean }>(arg)?.confirm === true }) : ask()
  const pane = { when: (ctx: { pane: boolean }) => ctx.pane }
  const withPane = (f: (id: string) => unknown) => (): unknown => { const id = host.activePane(); return id ? f(id) : undefined }
  const withDeskPane = (f: (id: string) => unknown) => (): unknown => { const id = host.activePane('desk'); return id ? f(id) : undefined }
  /** What changes the active tab of a desk: with input, of the one named; without, of the one in front, keyboard and all. */
  const shows = (what: string, act: (ask: ShowAsk) => unknown, gesture: () => unknown): Pick<Command, 'description' | 'input' | 'targets' | 'run'> => ({
    description: `Use it to change what a desk shows: ${what}. The desk in front of the person is refused unless \`onScreen\` asks for it: then it moves what she sees. ${SHOWN}`,
    input: inputs.SHOW_INPUT, targets: { desk: 'desk', ...ON_SCREEN }, run: withInput<ShowAsk>(act, gesture),
  })
  const showsTab = (what: string, to: TabChoice, gesture: () => unknown): ReturnType<typeof shows> => shows(`${what} of its active group comes to the front there`, ask => host.acts.showTab(ask, to), gesture)
  const duplicates = (['pane', 'frame', 'desk'] as const).flatMap(level => DIRECTIONS.map((direction: Direction): Command => ({
    id: `pane.duplicate.${level}.${direction}`,
    title: `${DUPLICATE_LABEL} ${LEVEL_WORDING[level]}${PLACEMENT_LABEL[direction]}`,
    group: GROUP.pane, icon: 'copy',
    ...pane,
    description: `Use it to open a second agent or terminal like one that is open (same agent, profile and folder, a new conversation), ${level === 'pane' ? 'splitting its place' : level === 'frame' ? 'at the edge of its frame' : 'in a new frame of the desk'}. ${OPENED}`,
    input: inputs.DUPLICATE_INPUT, targets: PANE_AND_DESK,
    run: withInput<{ pane?: string; desk?: string }>((ask, call) => host.acts.duplicate(ask, { level, placement: direction }, call), call => host.duplicateActive({ level, placement: direction }, call)),
  })))
  // The empty pane: "Dividir à direita (vazio)" beside the pane (no default chord), "Dividir na borda do quadro, à direita (vazio)"
  // (no chord either), "Novo quadro vazio à direita" (a frame at the desk's edge).
  const splits = (['pane', 'frame'] as const).flatMap(level => DIRECTIONS.map((direction: Direction): Command => ({
    id: `pane.split-empty.${level}.${direction}`,
    title: `${SPLIT_EMPTY_LABEL} ${LEVEL_WORDING[level]}${PLACEMENT_LABEL[direction]} ${EMPTY_SUFFIX}`,
    group: GROUP.pane, icon: 'plus',
    run: source => host.splitEmpty({ level, placement: direction }, source === 'key' ? 'add' : 'layout'),
  })))
  const emptyFrames = DIRECTIONS.map((direction: Direction): Command => ({
    id: `frame.new-empty.${direction}`,
    title: `${NEW_EMPTY_FRAME_LABEL} ${PLACEMENT_LABEL[direction]}`,
    group: GROUP.frame, icon: 'columns',
    run: () => host.splitEmpty({ level: 'desk', placement: direction }, 'layout'),
  }))
  return [
    // ----- pane -----
    { id: 'pane.new-tab', title: NEW_TAB_LABEL, group: GROUP.pane, icon: 'plus', run: () => host.newTab() },
    { id: 'pane.new', title: NEW_PANEL_LABEL, group: GROUP.pane, icon: 'plus',
      description: `Use it to open an agent or a terminal as a new tab in a desk, by profile and folder. ${OPENED}`,
      input: inputs.OPEN_INPUT, targets: { desk: 'desk', beside: 'pane' },
      run: withInput<OpenAsk>((ask, call) => host.acts.open(ask, 'pane', call), call => host.newPanel(calledIn(call))) },
    { id: 'pane.reopen-closed', title: 'Reabrir o último painel fechado', group: GROUP.pane, icon: 'arrow-counter-clockwise', scope: 'house', run: () => host.reopenClosed() },
    { id: 'pane.next-tab', title: 'Próxima aba do quadro', group: GROUP.pane, icon: 'arrow-right', ...pane, ...showsTab('the next tab', { step: 1 }, () => host.cycleTab(1)) },
    { id: 'pane.previous-tab', title: 'Aba anterior do quadro', group: GROUP.pane, icon: 'arrow-left', ...pane, ...showsTab('the previous tab', { step: -1 }, () => host.cycleTab(-1)) },
    ...TAB_POSITIONS.map((position): Command => ({ id: `pane.go.${position}`, title: `Aba ${position} do quadro`, group: GROUP.pane, icon: 'tabs', ...pane, ...showsTab(`tab number ${position}`, { position }, () => host.goToTab(position)) })),
    { id: 'pane.last', title: 'Última aba do quadro', group: GROUP.pane, icon: 'tabs', ...pane, ...showsTab('the last tab', { position: 'last' }, () => host.goToTab('last')) },
    ...duplicates,
    ...splits,
    { id: 'pane.new-at-frame-edge', title: 'Novo painel na borda do quadro…', group: GROUP.pane, icon: 'square-half',
      description: `Use it to open an agent or a terminal along a whole side of the frame a pane is in. ${OPENED}`,
      input: inputs.OPEN_AT_EDGE_INPUT, targets: { desk: 'desk', beside: 'pane' },
      run: withInput<OpenAsk>((ask, call) => host.acts.open(ask, 'frame', call), call => host.newPanel({ target: { level: 'frame', placement: 'right' }, ...calledIn(call) })) },
    { id: 'frame.new', title: `${NEW_FRAME_LABEL}…`, group: GROUP.frame, icon: 'columns',
      description: `Use it to open an agent or a terminal in a new frame, at a side of a desk. ${OPENED}`,
      input: inputs.OPEN_FRAME_INPUT, targets: { desk: 'desk' },
      run: withInput<OpenAsk>((ask, call) => host.acts.open(ask, 'desk', call), call => host.newPanel({ target: { level: 'desk', placement: 'right' }, ...calledIn(call) })) },
    ...emptyFrames,
    ...DIRECTIONS.map((direction: Direction): Command => ({ id: `frame.focus.${direction}`, title: `Focar o painel vizinho ${PLACEMENT_LABEL[direction]}`, group: GROUP.frame, icon: 'arrow-square-out', ...pane, ...shows(`the pane ${SIDE_WORDING[direction]} its active one becomes the active one, and new tabs are born in its group`, ask => host.acts.showNeighbour(ask, direction), () => host.focusNeighbour(direction)) })),
    { id: 'frame.close-tabs', title: 'Fechar todas as abas do quadro…', group: GROUP.frame, icon: 'x', ...pane,
      description: 'Use it to close every tab of one group of a desk at once. The result says which closed and which stayed, and why.',
      input: inputs.CLOSE_FRAME_INPUT, targets: PANE_AND_DESK,
      run: withInput<{ pane?: string; desk?: string; stop?: boolean }>(ask => host.acts.closeFrameTabs(ask), () => host.closeFrameTabs()) },
    { id: 'pane.rename', title: 'Renomear painel…', group: GROUP.pane, icon: 'pencil-simple', ...pane,
      description: 'Use it to give a pane (a tab) another name, by its id, without taking the person anywhere. The result says whether it was renamed: some panes name themselves and refuse.',
      input: RENAME_INPUT, targets: { pane: 'pane' },
      run: async (_source, arg) => {
        const ask = renameAsked(arg)
        if (!ask) return withPane(id => host.renamePane(id))()
        const renamed = await host.renamePaneAs(ask.pane, ask.name)
        if (renamed === undefined) throw new Error(`there is no pane "${ask.pane}" in the tether window`)
        return { renamed }
      } },
    { id: 'pane.switch-profile', title: 'Trocar perfil do painel…', group: GROUP.pane, icon: 'arrow-clockwise', ...pane,
      description: 'Use it to change the launch profile of an agent or a terminal that is open. The result says whether it is in force now or at the next start.',
      input: inputs.PROFILE_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string; profile?: string; restart?: boolean }>(ask => (ask.profile === undefined && ask.pane !== undefined && ask.restart === undefined ? host.acts.boxOf(ask.pane, id => host.switchProfile(id)) : host.acts.switchProfile(ask)), () => withPane(id => host.switchProfile(id))()) },
    { id: 'pane.restart', title: 'Reiniciar agente do painel', group: GROUP.pane, icon: 'arrow-clockwise', ...pane, run: withPane(id => host.restartAgent(id)) },
    { id: 'pane.asleep', title: 'Guias hibernadas…', group: GROUP.pane, icon: 'moon',
      description: 'Use it to wake a hibernated pane: its agent resumes the conversation. The result says whether it started.',
      input: inputs.PANE_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string }>(ask => host.acts.wake(ask), () => host.asleepMenu()) },
    { id: 'pane.suspend', title: 'Suspender guia', group: GROUP.pane, icon: 'leaf', when: ctx => ctx.pane && ctx.noSuspend !== true,
      description: 'Use it to stop an idle agent to free memory while its pane stays in place: it resumes by itself when the pane is used. The result says whether it was suspended; a terminal never is.',
      input: inputs.SLEEP_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string; interrupt?: boolean }>(ask => host.acts.suspend(ask), () => withPane(id => host.suspendPane(id))()) },
    // One command per label of the pair (agent panes only: `ctx.noSuspend` is absent for a shell).
    { id: 'pane.no-suspend', title: NO_SUSPEND_LABEL, group: GROUP.pane, icon: 'lock-simple', when: ctx => ctx.pane && ctx.noSuspend === false,
      description: 'Use it to keep an agent running: it is not suspended to free memory until the mark is lifted (pane.allow-suspend, which asks for total reach). One that is suspended resumes now.',
      input: inputs.PANE_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string }>(ask => host.acts.setNoSuspend(ask, true), () => withPane(id => host.toggleNoSuspend(id))()) },
    { id: 'pane.allow-suspend', title: ALLOW_SUSPEND_LABEL, group: GROUP.pane, icon: 'lock-simple', scope: 'person', when: ctx => ctx.pane && ctx.noSuspend === true,
      description: 'Use it to lift the mark that keeps an agent from being suspended. The mark is usually the person\'s own choice. It suspends nothing by itself.',
      input: inputs.PANE_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string }>(ask => host.acts.setNoSuspend(ask, false), () => withPane(id => host.toggleNoSuspend(id))()) },
    { id: 'pane.hibernate', title: 'Hibernar guia', group: GROUP.pane, icon: 'moon', ...pane,
      description: 'Use it to stop what runs in a pane and keep it asleep until it is woken (pane.asleep). The result says whether it is hibernated.',
      input: inputs.SLEEP_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string; interrupt?: boolean }>(ask => host.acts.hibernate(ask), () => withPane(id => host.hibernatePane(id))()) },
    // One command per label of the pair: the palette lists the one that applies to the active slot's pane.
    { id: 'pane.mark-unread', title: UNREAD_LABEL, group: GROUP.pane, icon: 'bell', when: ctx => ctx.pane && ctx.unread === false, run: withPane(id => host.toggleUnread(id)) },
    { id: 'pane.mark-read', title: READ_LABEL, group: GROUP.pane, icon: 'bell', when: ctx => ctx.pane && ctx.unread === true, run: withPane(id => host.toggleUnread(id)) },
    { id: 'pane.details', title: 'Mostrar ou ocultar a barra de status do painel', group: GROUP.pane, icon: 'rows', ...pane,
      description: 'Use it to show or hide the status bar of an agent or a terminal. The result says how it is now.',
      input: inputs.DETAILS_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string; shown?: boolean }>(ask => host.acts.showDetails(ask), () => withPane(id => host.toggleDetails(id))()) },
    { id: 'pane.request', title: 'Ir ao pedido da guia', group: GROUP.pane, icon: 'bell', when: ctx => ctx.pane && ctx.request === true, run: withPane(id => host.openRequest(id)) },
    { id: 'pane.copy-link', title: 'Copiar link do painel', group: GROUP.pane, icon: 'link', ...pane, run: withPane(id => host.copyLink(id)) },
    { id: 'pane.copy-folder', title: 'Copiar pasta do painel', group: GROUP.pane, icon: 'copy', ...pane, run: withPane(id => host.copyFolder(id)) },
    { id: 'pane.open-folder', title: 'Abrir pasta do painel no Explorer', group: GROUP.pane, icon: 'folder-open', ...pane, run: withPane(id => host.openFolder(id)) },
    // ----- frame (the board of the active pane's group; no key of their own and never Esc, which is the agent's: the pin, a double click on the strip, the menu or the palette restore a maximized one) -----
    { id: 'frame.toggle-collapse', title: 'Recolher ou expandir o quadro', group: GROUP.frame, icon: 'caret-up', ...pane,
      description: 'Use it to fold a frame of a desk down to its strip of tabs, or to open it again. The desk in front of the person is refused unless `onScreen` asks for it. The result says how the frame is now.',
      input: inputs.COLLAPSE_INPUT, targets: { ...PANE_AND_DESK, ...ON_SCREEN },
      run: withInput<GroupAsk & { collapsed?: boolean }>(ask => host.acts.setBoard(ask, 'collapsed', ask.collapsed), () => withDeskPane(id => host.toggleBoard(id, 'collapse'))()) },
    { id: 'frame.toggle-maximize', title: 'Maximizar o quadro ou restaurar a mesa', group: GROUP.frame, icon: 'corners-out', ...pane,
      description: 'Use it to leave one frame alone on its desk, or to bring the others back. The desk in front of the person is refused unless `onScreen` asks for it. The result says how the frame is now.',
      input: inputs.MAXIMIZE_INPUT, targets: { ...PANE_AND_DESK, ...ON_SCREEN },
      run: withInput<GroupAsk & { maximized?: boolean }>(ask => host.acts.setBoard(ask, 'maximized', ask.maximized), () => withDeskPane(id => host.toggleBoard(id, 'maximize'))()) },
    ...GROUP_VIEW_CHOICES.map((c): Command => ({ id: c.id, title: c.title, group: GROUP.frame, icon: c.view === 'tabs' ? 'tabs' : c.view === 'vertical' ? 'rows' : 'columns', ...pane,
      description: `Use it to show the panes of a group ${c.view === 'tabs' ? 'as tabs' : `as ${c.view === 'vertical' ? 'stacked bars' : 'bars side by side'}, the active one open`}. The result has the panes of the group.`,
      input: inputs.GROUP_VIEW_INPUT, targets: PANE_AND_DESK,
      run: withInput<{ pane?: string; desk?: string }>(ask => host.acts.setGroupView(ask, c.view), () => withDeskPane(id => host.setGroupView(id, c.view))()) })),
    { id: 'pane.move', title: 'Mover painel…', group: GROUP.pane, icon: 'arrow-square-out', ...pane,
      description: 'Use it to take a pane to another desk, where it is a tab of the active group; what runs in it goes on. The result says whether it moved, and why not.',
      input: inputs.MOVE_INPUT, targets: PANE_AND_DESK,
      run: withInput<{ pane?: string; desk?: string }>(ask => host.acts.move(ask), () => withDeskPane(id => host.movePane(id))()) },
    { id: 'pane.close', title: 'Fechar painel…', group: GROUP.pane, icon: 'x', ...pane,
      description: 'Use it to close a pane by its id. The result says whether it closed, and why not.',
      input: inputs.CLOSE_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string; stop?: boolean }>(ask => host.acts.closePane(ask), () => withDeskPane(id => host.closePane(id))()) },
    // (the note commands come from the note extension: extensions/note/manifest.ts)
    // ----- desk -----
    { id: 'desk.new', title: 'Nova mesa', group: GROUP.desk, icon: 'cards', scope: 'house', run: () => host.createDesk('after') },
    { id: 'desk.new-before', title: 'Nova mesa antes desta', group: GROUP.desk, icon: 'arrow-line-left', scope: 'house', run: () => host.createDesk('before') },
    { id: 'desk.new-empty', title: NEW_EMPTY_DESK_LABEL, group: GROUP.desk, icon: 'cards', scope: 'house', run: () => host.newEmptyDesk() },
    { id: 'desk.next', title: 'Próxima mesa', group: GROUP.desk, icon: 'arrow-right', scope: 'house', when: ctx => ctx.desks > 1, run: () => host.cycleDesk(1) },
    { id: 'desk.previous', title: 'Mesa anterior', group: GROUP.desk, icon: 'arrow-left', scope: 'house', when: ctx => ctx.desks > 1, run: () => host.cycleDesk(-1) },
    ...DESK_POSITIONS.map((position): Command => ({
      id: `desk.go.${position}`, title: `Ir para a mesa ${position}`, group: GROUP.desk, icon: 'cards', scope: 'house',
      when: ctx => ctx.desks >= position, run: () => host.goToDesk(position),
    })),
    { id: 'desk.move-left', title: 'Mover mesa para a esquerda', group: GROUP.desk, icon: 'arrow-line-left', when: ctx => ctx.desks > 1, run: () => host.moveActiveDesk('left') },
    { id: 'desk.move-right', title: 'Mover mesa para a direita', group: GROUP.desk, icon: 'arrow-line-right', when: ctx => ctx.desks > 1, run: () => host.moveActiveDesk('right') },
    { id: 'desk.move-first', title: 'Mover mesa para o início', group: GROUP.desk, icon: 'arrow-line-left', when: ctx => ctx.desks > 1, run: () => host.moveActiveDesk('first') },
    { id: 'desk.move-last', title: 'Mover mesa para o fim', group: GROUP.desk, icon: 'arrow-line-right', when: ctx => ctx.desks > 1, run: () => host.moveActiveDesk('last') },
    { id: 'desk.builder', title: 'Montar a mesa (modo builder)', group: GROUP.desk, icon: 'square-split-horizontal', scope: 'house', ignoreRepeat: true, run: () => host.toggleBuilder() },
    { id: 'desk.actions', title: 'Mesa atual: renomear, cor, mover…', group: GROUP.desk, icon: 'pencil-simple',
      description: 'Use it to rename a desk, change its color or move it in the queue, by its id. To close one, use desk.close; to open one, desk.new.',
      input: inputs.DESK_INPUT, targets: { desk: 'desk' },
      run: withInput<DeskAsk>(ask => host.acts.changeDesk(ask), () => host.deskActions()) },
    { id: 'desk.close', title: 'Fechar mesa…', group: GROUP.desk, icon: 'x', when: ctx => ctx.desks > 1,
      description: 'Use it to close a desk by its id, ending what runs in it or handing its panes to another desk. The desk the person is looking at stays. The result says whether it closed, and why not.',
      input: inputs.CLOSE_DESK_INPUT, targets: { desk: 'desk', moveTo: 'desk' },
      run: withInput<{ desk?: string; stop?: boolean; moveTo?: string }>(ask => host.acts.closeDesk(ask), () => host.closeDesk()) },
    // ----- drawer -----
    { id: 'drawer.toggle', title: 'Abrir ou fechar a gaveta padrão', group: GROUP.drawer, icon: 'lightning', scope: 'house', ignoreRepeat: true, run: () => host.toggleDrawer() },
    ...DRAWER_NUMBERS.map((n): Command => ({ id: `drawer.toggle.${n}`, title: `Gaveta ${n}: abrir/fechar`, group: GROUP.drawer, icon: 'lightning', scope: 'house', ignoreRepeat: true, run: () => host.toggleDrawerNumber(n) })),
    { id: 'drawer.quick-terminal', title: 'Terminal rápido na gaveta', group: GROUP.drawer, icon: 'terminal-window', scope: 'house', run: (_source, _arg, ctx) => host.quickShell(ctx?.call) },
    { id: CONVERT_DRAWER_COMMAND, title: CONVERT_DRAWER_TITLE, group: GROUP.drawer, icon: 'cards', scope: 'house', when: ctx => ctx.drawerFull === true,
      description: 'Use it to turn everything a drawer holds into a new desk of the queue; what runs goes on, and the drawer is left empty. The result has the id of the new desk.',
      input: inputs.CONVERT_DRAWER_INPUT, targets: { drawer: 'desk' },
      run: withInput<{ drawer?: string; name?: string }>(ask => host.acts.convertDrawer(ask), () => host.convertDrawer()) },
    // ----- peek card -----
    // (There is no "Espiar o agente desta guia": the active pane is in view, and a peek at a tab in view only moves the keyboard to it.)
    // (The id stays "peek.pick": it was "Espiar agente…" and lists every tab now.)
    { id: 'peek.pick', title: 'Espiar guia…', group: GROUP.pane, icon: 'eye',
      description: 'Use it to show the person a pane in the quick view card, over what is on the screen. The card is what it opens.',
      input: inputs.PANE_INPUT, targets: { pane: 'pane' },
      run: withInput<{ pane?: string }>(ask => host.acts.peek(ask), () => host.pickPeek()) },
    { id: 'peek.close', title: 'Fechar o cartão de espiar', group: GROUP.pane, icon: 'x', scope: 'house', ignoreRepeat: true, keepKeyWhenUnavailable: true, when: ctx => !!ctx.peekOpen, run: () => host.closePeek() },
    // ----- side bars (F10); each pad's own toggle is registered from its manifest (pad.toggle.<id>) -----
    { id: 'sidebar.left.toggle', title: 'Alternar barra lateral esquerda', group: GROUP.sidebars, icon: 'sidebar-simple', scope: 'house', ignoreRepeat: true, keepKeyWhenUnavailable: true, when: ctx => (ctx.pads ?? 0) > 0, run: () => host.toggleSideBar('left') },
    { id: 'sidebar.right.toggle', title: 'Alternar barra lateral direita', group: GROUP.sidebars, icon: 'sidebar-simple', scope: 'house', ignoreRepeat: true, keepKeyWhenUnavailable: true, when: ctx => (ctx.pads ?? 0) > 0, run: () => host.toggleSideBar('right') },
    { id: 'pad.move-to-other-side', title: 'Mover prancheta para a outra barra', group: GROUP.sidebars, icon: 'arrows-left-right', scope: 'house', when: ctx => !!ctx.pad, houseEffect: PADS_EFFECT,
      description: 'Use it to take a pad to a side bar, by its id. A pad that is closed stays closed; an open one stays open there, in place of the one that was.',
      input: inputs.MOVE_PAD_INPUT,
      run: withInput<{ pad?: string; side?: 'left' | 'right' }>(ask => host.acts.movePad(ask), () => host.moveCurrentPad()) },
    { id: 'pad.reset-location', title: 'Restaurar posição padrão da prancheta', group: GROUP.sidebars, icon: 'arrow-counter-clockwise', scope: 'house', when: ctx => !!ctx.pad && !!ctx.padMoved, houseEffect: PADS_EFFECT,
      description: 'Use it to take a pad back to the side bar it is born in, by its id. A pad that is closed stays closed.',
      input: inputs.PAD_INPUT,
      run: withInput<{ pad?: string }>(ask => host.acts.restorePad(ask), () => host.restoreCurrentPad()) },
    // ----- look -----
    { id: 'theme.pick', title: 'Tema…', group: GROUP.look, icon: 'palette', scope: 'house', hideFromPalette: true,
      description: 'Use it to change the theme of the window: light, dark or the one of the system.',
      input: inputs.THEME_INPUT,
      run: withInput<{ theme?: string }>(ask => host.acts.setTheme(ask), () => host.editSetting('theme')) },
    { id: 'ui.zoom-in', title: 'Aumentar o zoom da interface', group: GROUP.look, icon: 'magnifying-glass-plus', scope: 'house', run: () => host.zoom(1) },
    { id: 'ui.zoom-out', title: 'Diminuir o zoom da interface', group: GROUP.look, icon: 'magnifying-glass-minus', scope: 'house', run: () => host.zoom(-1) },
    { id: 'ui.zoom-reset', title: 'Zoom da interface em 100%', group: GROUP.look, icon: 'magnifying-glass', scope: 'house', run: () => host.zoom('reset') },
    { id: 'chat.text-bigger', title: 'Aumentar o texto do chat', group: GROUP.look, icon: 'text-aa', scope: 'house', run: () => host.chatTextScale(1) },
    { id: 'chat.text-smaller', title: 'Diminuir o texto do chat', group: GROUP.look, icon: 'text-aa', scope: 'house', run: () => host.chatTextScale(-1) },
    { id: 'chat.text-reset', title: 'Texto do chat em 100%', group: GROUP.look, icon: 'text-aa', scope: 'house', run: () => host.chatTextScale('reset') },
    { id: 'terminal.theme', title: 'Tema do Tether…', group: GROUP.look, icon: 'palette', scope: 'house', hideFromPalette: true,
      description: 'Use it to change the look of the terminals of every pane: colors, font, size, line height. Only the fields given change; the result is the look in force.',
      input: inputs.TERMINAL_LOOK_INPUT,
      run: withInput<Partial<TerminalAppearance>>(ask => host.acts.setTerminalLook(ask), () => host.openTerminalTheme()) },
    { id: 'font.increase', title: 'Aumentar a fonte do terminal', group: GROUP.look, icon: 'text-aa', scope: 'house', run: () => host.fontSize('increase') },
    { id: 'font.decrease', title: 'Diminuir a fonte do terminal', group: GROUP.look, icon: 'text-aa', scope: 'house', run: () => host.fontSize('decrease') },
    { id: 'font.reset', title: 'Fonte do terminal no tamanho padrão', group: GROUP.look, icon: 'text-aa', scope: 'house', run: () => host.fontSize('reset') },
    // ----- app -----
    { id: 'palette.show', title: 'Paleta de comandos', group: GROUP.app, icon: 'magnifying-glass', scope: 'house',
      description: 'It opens the command palette for the person. To find and run a command yourself, use find: each one is a function of its own.',
      run: () => host.showPalette('commands') },
    // (Ctrl+P, 'palette.quick-open', comes from the quick-open extension: extensions/quick-open/manifest.ts)
    // (keybindings.show / keybindings.record, Ctrl+K Ctrl+S, come from the keybindings-screen extension)
    { id: 'extensions.show', title: 'Extensões', group: GROUP.app, icon: 'puzzle-piece', scope: 'house', run: () => host.showExtensions() },
    { id: 'profiles.manage', title: 'Perfis de lançamento…', group: GROUP.app, icon: 'sliders-horizontal', scope: 'house',
      description: 'It opens the screen of the launch profiles for the person, who creates, edits and deletes them there. To change the profile of a pane yourself, use command.pane.switch-profile.',
      run: () => host.openProfiles() },
    { id: 'sessions.menu', title: 'Sessões…', group: GROUP.app, icon: 'tray', scope: 'house',
      description: 'It opens the menu of the sessions for the person. To act yourself: command.sessions.search finds panes, command.pane.close, command.pane.hibernate and command.pane.asleep act on one, command.pause.start pauses.',
      run: () => host.sessionsMenu(false) },
    { id: 'pause.start', title: 'Pedir pausa aos agentes…', group: GROUP.app, icon: 'pause',
      description: 'Use it to ask agents to stop at a safe point; one that does not get there in time is interrupted. The person sees the pause on the screen and is who resumes it. The result says which were paused and which were left (a terminal, one not running).',
      input: inputs.PAUSE_INPUT, targets: { panes: 'pane' },
      run: withInput<{ panes?: string[]; minutes?: number; hibernate?: boolean }>(ask => host.acts.pause(ask), () => host.sessionsMenu(true)) },
    { id: 'sessions.manage', title: 'Sessões em andamento…', group: GROUP.app, icon: 'tray', scope: 'house',
      description: 'It opens the screen of what is running for the person, who resumes a pause there. To act yourself: command.sessions.search finds panes, command.pane.close and command.pane.hibernate act on one, command.pause.start pauses.',
      run: () => host.sessionsManage() },
    { id: 'sessions.search', title: 'Buscar guia…', group: GROUP.app, icon: 'magnifying-glass', scope: 'house',
      description: 'Use it to find panes in the whole house by title, label, address, file or id. The result lists them, best first, with where each one is.',
      input: inputs.SEARCH_INPUT,
      run: withInput<{ text?: string }>(ask => host.acts.search(ask), () => host.sessionSearch()) },
    { id: 'links.associate', title: 'Associar links tether:// a este Tether…', group: GROUP.app, icon: 'link', scope: 'house',
      description: 'Use it to make this tether open the tether:// links of this computer. The result says whether it does now.',
      input: inputs.LINKS_INPUT,
      run: withInput<{ confirm?: boolean }>(ask => (ask.confirm === true ? host.acts.associateLinks() : host.associateLinks()), () => host.associateLinks()) },
    { id: 'confirmations.restore', title: 'Voltar a perguntar antes de fechar painéis', group: GROUP.app, icon: 'arrow-clockwise', scope: 'house', run: () => host.restoreConfirmations() },
    { id: 'daemon.restart', title: 'Reiniciar o tetherd… (encerra os agentes e retoma as sessões)', group: GROUP.app, icon: 'plugs', scope: 'house', houseEffect: 'It ends the process of every agent and terminal in the house, whatever they are doing, then resumes the sessions. Work of a turn under way is cut.',
      description: 'Use it when tetherd has to start again, for a new version or because it stopped answering. The result says whether it started; it starts right after the answer.',
      input: inputs.confirmInput('Every agent and terminal of the house is ended, and the work of the turns under way is lost; the conversations are resumed.'),
      run: confirmed(ask => host.restartDaemon(ask)) },
    { id: 'app.reload-all', title: 'Reiniciar tudo… (app e tetherd; encerra os agentes e retoma as sessões)', group: GROUP.app, icon: 'arrows-clockwise', scope: 'house', danger: true, houseEffect: 'It closes the app and ends every agent and terminal in the house, whatever they are doing, then opens it and resumes the sessions.',
      description: 'Use it when both the app and tetherd have to start again. The result says whether it started; it starts right after the answer.',
      input: inputs.confirmInput('Every agent and terminal of the house is ended, and the work of the turns under way is lost; the conversations are resumed.'),
      run: confirmed(ask => host.reloadAll(ask)) },
    { id: 'app.relaunch', title: 'Reiniciar o app (os agentes continuam rodando)', group: GROUP.app, icon: 'arrow-clockwise', scope: 'house', houseEffect: 'It closes the window the person is using and opens it again. The agents go on running, without what the app does for them meanwhile.', run: () => host.relaunchApp() },
    { id: 'app.devtools', title: 'Ferramentas de desenvolvedor', group: GROUP.app, icon: 'bug', scope: 'house', displayChord: { mod: true, shift: true, code: 'KeyI' }, run: () => host.toggleDevTools() },
    { id: 'window.fullscreen', title: 'Tela cheia', group: GROUP.app, icon: 'arrows-out-simple', scope: 'house', displayChord: { code: 'F11' }, run: () => host.toggleFullscreen() },
    { id: 'window.close', title: 'Fechar a janela', group: GROUP.app, icon: 'app-window', scope: 'house', displayChord: { mod: true, shift: true, code: 'KeyW' }, run: () => host.closeWindow() },
    { id: 'app.quit-all', title: 'Sair e encerrar tudo…', group: GROUP.app, icon: 'power', scope: 'house', danger: true, houseEffect: 'It ends every agent and terminal in the house and closes the app. Nothing comes back until the person opens it again.',
      description: 'Use it only when the person asked to leave tether and end everything. The result says whether it started; it starts right after the answer.',
      input: inputs.confirmInput('Every agent and terminal of the house is ended, the work of the turns under way is lost and the app closes; the caller goes with them.'),
      run: confirmed(ask => host.quitAll(ask)) },
    ...(device ? deviceCommands(device) : []),
  ]
}
