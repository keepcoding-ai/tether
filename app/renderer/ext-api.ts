// `TetherUi`: what the renderer offers an extension's `activate` (F9). It grows per slice (study §3.2): 0a the pane-type
// registry; 0b the IPC bus to the extension's main side, its settings and the ≡ menu; slice 1 (the note) what a pane
// kind needs from the workbench: open/find/focus/close panes, the tab menu, commands with handlers, dialogs, the theme
// and the terminal font, file openers, the chooser's items, the shortcuts screen's fixed rows, and test hooks. Every
// registration returns a disposable (app/shared/vscode-lifecycle.ts).
import type { AddPanelOptions, IDockviewPanel } from 'dockview-core'
import type { ChannelMap, UiIpc } from '../shared/ext-ipc.ts'
import type { NoteDestination } from '../../src/core/desk-habits.ts'
import type { SettingValue } from '../shared/vscode-configuration-registry.ts'
import type { SettingsError } from '../shared/settings-file.ts'
import type { ExtObjects, SettingsFileState, SettingsList, SettingWriteResult } from '../shared/api.ts'
import type { MenuItem } from '../shared/vscode-menu-registry.ts'
import type { IDisposable } from '../shared/vscode-lifecycle.ts'
import type { ExtDaemon } from './door/ext-requests.ts'
import type { UiKit } from './ext-kit.ts'
import type { DialogAnswer, DialogSpec } from '../shared/dialog.ts'
import type { MenuControl } from './menu-control.ts'
import type { TerminalAppearance } from '../shared/terminal-theme.ts'
import type { ColorScheme } from '../shared/theme.ts'
import type { Command, CommandContext, RunContext, RunSource } from './commands.ts'
import type { Target } from './create.ts'
import type { FixedBinding, KbCommandInfo, KeybindingsFileInfo } from './keybindings-rules.ts'
import type { Keybinding, KeyTable } from './shortcuts.ts'
import type { PaletteModeProvider } from './palette.ts'
import type { PalettePrefixProvider } from './palette-rules.ts'
import type { PaneType } from './pane-registry.ts'
import type { OpenFileOptions } from './file-open.ts'
import type { LinkTarget, RegisteredLinkKind } from '../shared/links.ts'
import type { LinkOrigin } from './link-open.ts'
import type { LinkKindHandler } from './link-kinds.ts'
import type { LinkifyOptions } from './linkify-dom.ts'
import type { LinkBitProvider } from './link-bits.ts'
import type { ChannelSource } from './channel-links.ts'
import type { LinkElementOptions } from './link-element.ts'
import type { BrowserOpener } from './link-menu.ts'
import type { ProjectFolder } from './workspace.ts'
import type { AgentUi } from './agent-ui.ts'
import type { TabMenuGroup } from './tab-menu-groups.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import type { ChooserScope, ChooserSourceItem, ChooserSourceResult } from './chooser-types.ts'

export type { ChooserSourceItem, ChooserSourceResult }
/** The rail's types a source can fill. */
export type ChooserSourceScope = Exclude<ChooserScope, 'all' | 'profile' | 'note'>
import type { ProfileOption } from './profile-options.ts'
import type { PaneRequest } from './pane-request-rules.ts'
import type { AttentionHandle, AttentionRaise, Badge } from './seal-rules.ts'
import type { Brand } from '../shared/brand.ts'
import type { PaneState } from '../shared/pane-state.ts'
import type { HueName } from '../shared/palette.ts'
import type { StatusHandle, StatusItem } from './status-rules.ts'
import type { SurfaceBinding } from './surface-host.ts'
import type { QuickFrame, QuickSize } from './quick-card-rules.ts'
import type { Relabel } from '../shared/label-rules.ts'
import type { AgentPane, RondaAnswer, RondaChange } from './agent-panes.ts'
import type { ProfileView } from './profile-views.ts'
import type { StatusView } from './status-rules.ts'
import type { FrameSnapshot, PanelFrameTree } from './panel-frames.ts'
import type { ProcActOptions, ProcAttachment, ProcCreateOptions, ProcsChange } from './procs-store.ts'
import type { ContributedProcRecipe } from './proc-recipes.ts'
import type { Reply } from '../../src/daemon/protocol.ts'
import type { SlotExt as SlotCreateExt } from '../../src/core/slot-ext.ts'
import type { ClosedSession } from './closed-sessions-rules.ts'
import type { ProcRecipe, ProcState } from '../../src/daemon/procs.ts'
import type { ProcProblem } from '../../src/daemon/proc-problems.ts'

/** Why a panel frame became loose: the person closed its panel, or the panel went by itself. */
export type LooseCause = 'closed' | 'lost'

export type { IDisposable as Disposable } from '../shared/vscode-lifecycle.ts'
export type { PaneType } from './pane-registry.ts'
export type { PaneWork, PaneWorkDeclaration, Pending, PendingItem } from './pane-work.ts'
export type { PaneTabMark, PaneTabPane, PaneTabRename, PaneTabSpec, PaneTabStatus, PaneTabView } from './pane-tab-rules.ts'
export type { PaletteModeProvider, PaletteSearch } from './palette.ts'
export type { PalettePrefixProvider, PaletteRow } from './palette-rules.ts'
export type { ProjectFolder } from './workspace.ts'
export type { AgentUi } from './agent-ui.ts'
export type { AgentPane, AgentRonda, PanePlace, RondaAnswer, RondaChange } from './agent-panes.ts'
export type { ProfileView } from './profile-views.ts'
export type { PaneRequest, PaneRequestAction } from './pane-request-rules.ts'
export type { Badge, AttentionHandle, AttentionRaise } from './seal-rules.ts'
export type { Brand } from '../shared/brand.ts'
export type { KitBar, KitBarOptions, UiKit } from './ext-kit.ts'
export type { MenuChoice, MenuControl, MenuSwitch } from './menu-control.ts'
export type { SurfaceBinding, SurfaceHostState, SurfaceShieldEvent } from './surface-host.ts'
export type { StatusBadge, StatusHandle, StatusItem, StatusState, StatusView } from './status-rules.ts'
export type { ProcActOptions, ProcAttachment, ProcCreateOptions, ProcsChange } from './procs-store.ts'
export type { ContributedProcRecipe } from './proc-recipes.ts'
export type { FrameDeskGroup, FrameFilter, FramePane, FrameSnapshot, PanelFrameRow, PanelFrameTree } from './panel-frames.ts'
export type { ExtObjectChange, ExtObjects } from '../shared/api.ts'

/** A pane found by the name of a label it wears. */
export interface LabelledPane {
  id: string
  title: string
  /** Where it is ("Mesa 1", "Gaveta", a pad's title). */
  place?: string
  /** A new chip element of the matching label. */
  chip(): HTMLElement
  /** Brings the pane to the front wherever it lives and focuses it. */
  open(): void
}

/** A pane as an extension sees it: its type, its opening folder, and the agent kind behind it ('claude'… never 'shell'). */
export interface PaneInfo {
  id: string
  /** The pane type's id ('terminal', 'note'…). */
  type: string
  cwd?: string
  /** The file a note or a preview shows (its type's `fileOf`). */
  file?: string
  /** The slot's kind when it is an AI agent (a plain terminal has none). */
  agent?: string
  /** Where it lives: the desk's name, 'Gaveta', or the pad's title. */
  place?: string
}

/** A row of a context menu (the tab menu): an item, or 'sep' for a thin line between groups. */
/**
 * How a menu item sits outside the menu, where a view shows the menu's items as a bar of actions (the panel-pad-manager's
 * rows): 'icon' = the icon alone, 'primary' = icon and label, 'highlight' = icon and label in the accent color. Unset =
 * only in the menu.
 */
export type MenuPin = 'icon' | 'primary' | 'highlight'
/**
 * A menu item. With `children` it is a submenu row instead: it opens its rows beside the menu (hover, click, → or Enter) and
 * `run` is not called. A child with `children` of its own is a submenu inside it (one open per level: → and ← go down and up a
 * level, Esc closes the top one). A submenu with no rows is drawn disabled.
 */
export interface ContextMenuItem {
  /**
   * The row's stable id ('<extension>.<verb>', e.g. 'note.reveal'): what marks, shortcuts and the menu state refer to, never
   * the label. A row without one gets '<extension id>.<slug of the label>' and a console warning.
   */
  id?: string
  /**
   * The core's action this row is the extension's own form of ('pane.copy-link' for its "Copiar link do painel"): the core
   * then treats it as that action (it does not add its own, it keeps the close last, it gives it the same pin), whatever
   * the row's id and wording.
   */
  sameAs?: CoreRowId
  /**
   * One face of a swap pair (Pausar ↔ Retomar): the id the pair's marks live under (pin, star, hide, the pin's look and
   * place), shared by both faces, while `id` still names this face for running it and for its shortcut. Give only the face
   * that shows now: the pair keeps one place in the bar and in the menu. A face's `pin` is its default look; its mode shows
   * while the person keeps the pin's plain mode. Both faces declare the same text (`highlight`/`primary`, or `icon`).
   * The copy of the base in core-ui has no `slot` yet.
   */
  slot?: string
  icon: string
  /**
   * A character (an emoji: 👍) drawn where the icon goes, for a row whose picture is a character and not one of the app's icons
   * ('' as `icon`): in the menu before the label, and as the pin's icon, so the pin shows it alone (its text is a choice of the
   * pin) and it keeps the label for the tooltip and the menu. Counts as the row's icon.
   */
  glyph?: string
  label: string
  run(): void
  /**
   * The row takes no mark: it is never hidden, starred nor pinned, so it is a row of the menu only (a destructive act kept out of
   * the bar: "Apagar"), and its id may name a live object ('<action>:<object>'). The marks of its group still hold.
   */
  dynamic?: boolean
  danger?: boolean
  disabled?: boolean
  checked?: boolean
  /** With `checked`: one choice among its siblings (a view, an order), drawn as a radio row. */
  radio?: boolean
  pin?: MenuPin
  /** Where the row's default pin stands among the surface's pins (smaller first), when the surface orders them itself (a channel's box: Emoji, then Enquete). */
  pinAt?: number
  /** The gesture that does the same, written on the right of the row ("Ctrl+clique"). */
  hint?: string
  /** A mark of the row's state drawn on the right of the row, in place of `hint` ("aberta", a leaf and "suspensa"); the menu only, never a bar's pin. */
  trail?: HTMLElement
  /**
   * The pin's tooltip when the label alone does not say the reach ("Pausar" → "Pausar todas as guias dos agentes"); the
   * shortcut (`hint`) still follows it. Absent: the label.
   */
  tip?: string
  /**
   * The agent (its slot id) the row is about ("Ir para ‹agente›"): the menu draws its emblem, or its letter when it wears none,
   * between the icon and the label. Ignored when the app has no such agent.
   */
  agent?: string
  /**
   * Where the row goes in the menu of an agent's tab (`panes.tabMenu`, `agents.tabMenu`), which gathers its rows in submenus:
   * 'agent' ("Agente"), 'new' ("Novo"), 'sleep' ("Dormir"), 'folder' ("Pasta e link"), 'settings' ("Ajustes"). A group with a
   * single row shows it in the line. With no group the row goes to a submenu named for the extension (a `place: 'top'` row stays
   * on top). A heading or a separator belongs to the group of the row that follows it. A row with `children` stays in the menu's line.
   */
  group?: TabMenuGroup
  children?: readonly ContextMenuRow[]
  /**
   * A setting drawn in the row (menu-control.ts): a switch or a segmented choice. Moving it applies at once and leaves the menu
   * open; `run` is what the row's pin in a bar does (`stepControl`: flip, or the next option). The value lives with its owner.
   */
  control?: MenuControl
  /** A note under the label, the row drawn dim (still usable): where a setting acts when it does nothing now ("Age só no modo Rico"). */
  aside?: string
  /**
   * With a switch `control`: a dim line under the label that says what the value in force means, one text per value; it
   * follows the switch while the menu stays open. The row itself stays as bright as any.
   */
  switchNote?: { on: string; off: string }
}
/** The core's pane actions an extension's row may stand for (`ContextMenuItem.sameAs`). */
export type CoreRowId = 'pane.copy-link' | 'pane.move' | 'pane.rename' | 'pane.close'
export type ContextMenuEntry = ContextMenuItem | 'sep'
/** A line of plain text naming what the rows under it are about ("Dona: Atrium · comanda 4 guias"); not an item, never pinned. */
export interface ContextMenuHeading { heading: string }
/**
 * The surface of an extension's menu: `menu` names it inside the extension (the core keeps it as 'ext:<extension>:<menu>').
 * `strip: false` leaves out the strip of pins (the "⋮" of an action bar: the bar is the strip); `preset`: the rows' `pin`
 * count as the extension's pins for the surface while the person wrote none (the surface of an action bar).
 */
export interface ContextMenuSurface {
  menu: string
  strip?: boolean
  preset?: boolean
  /** The plain Portuguese name the quick-actions screen lists the surface by (no id). */
  label?: string
  /**
   * A list of values to pick from (a setting's options): the rows drawn as given, with no marks, no strip of pins, no
   * "Ações rápidas…" (the surface is not kept nor customized).
   */
  plain?: boolean
  /** `y` is the top edge of the opener: the menu opens upward, its bottom just above it, so what is under the menu stays in sight. */
  above?: boolean
}
/** What a menu provider of an extension gives (`panes.tabMenu`, `desks.menu`): items, separators and heading lines. */
export type ContextMenuRow = ContextMenuEntry | ContextMenuHeading
/**
 * How waking a pane ended: it came up (or is coming up), or the tetherd refused the start. `unconfirmed`: the session is
 * not known, so the choice (resume or start again) is the person's, made in the pane itself.
 */
export type WakeAnswer = { paneId: string } & ({ ok: true } | { ok: false; why: 'unconfirmed' | 'refused'; message: string })

/**
 * How a pane's quick view opens (`panes.peekPane`): `over` docks the card on that element (the Regency's conversation),
 * without a veil; `focus: false` leaves the keyboard where it is (docked only: a modal card always takes it).
 */
export interface PeekPaneRequest {
  over?: HTMLElement
  focus?: boolean
  /** Docked only: the area the card may grow to ("Ampliar") and be dragged within, and what the host allows now (quick-card-rules.ts). */
  quick?: QuickFrame
  /** The tab is lent to the card even while it is in view (the page moves alive, unreloaded, and goes back to its place and size on close); default: a tab in view only gets revealed. */
  lendVisible?: boolean
}

/**
 * A pane `panes.peekNew` builds for the card when no tab has its id: the id (absent: one screen per type, as `peekScreen`),
 * the title and the params its type's `optionsOf` gets.
 */
export interface PeekNewSpec {
  id?: string
  title?: string
  params?: Record<string, unknown>
  /** Docks the card on that element (the Regency's conversation), as `PeekPaneRequest.over`; the keyboard stays where it is. */
  over?: HTMLElement
  /**
   * With `over`: the area the card may grow to and what the tier allows (as `PeekPaneRequest.quick`). Given, the docked card gets
   * "Ampliar" / "Reduzir"; absent, it stays as it always was.
   */
  quick?: QuickFrame
  /** With `quick`: the size the card opens at (default docked). */
  size?: QuickSize
  /** With `quick`: told the size each time the person changes it with the card's button. */
  onSize?: (size: QuickSize) => void
}

/** How `panes.identityMenu` builds its rows. */
export interface IdentityMenuOptions {
  rename?: () => void
  at?: { x: number; y: number } | (() => { x: number; y: number })
}

/** Where an extension's rows go in a pane's menu: before its floor (the default) or as the menu's first group. */
export interface TabMenuPlace { place?: 'top' }
/**
 * Whose eyes a tab menu is for. 'manager': a view that lists panels (open or with their tab closed) apart from their tabs;
 * the menu then starts with how to reach the tab ("Focar guia"; for a closed one "Trazer de volta") and does not activate
 * the pane.
 */
export interface TabMenuOptions {
  from?: 'manager'
  /** In a manager: told how "Acordar guia" ended, so a refusal is never silent for a pane in another desk. */
  onWake?: (answer: WakeAnswer) => void
  /** In a manager: the row "Renomear…" calls this instead of the tab's own input (a pane type with its own rename keeps it). */
  rename?: () => void
  /** In a manager: the caller's rows, before "Ir até a guia" (with `goLast`) or at the end. */
  extra?: readonly ContextMenuRow[]
  /**
   * In a manager, the full menu: "Focar guia" leaves the top and goes last as "Ir até a guia" (the only primary), after
   * "Fechar guia"; "Acordar guia" for a sleeping pane and "Emblema…" join the menu. Without it the manager's menu is as before.
   */
  goLast?: true
  /**
   * With `goLast`, the menu in blocks with a title (manager-menu-rules.ts, managerGroupedEntries): "O agente <agent>" (its
   * rows and `extra`), "Esta guia", "Quem manda aqui: <owner>"; the frame's gestures and "Fechar painel…" leave the menu.
   * `peek`: the caller's "Espiar" (shown with `peekHint`) in place of the tab's.
   */
  groups?: { agent?: string; owner: string; peek?: () => void; peekHint?: string }
}
/**
 * A desk pill's menu for a view that manages desks apart from the strip: aimed at its desk, it never brings it forward.
 * The four move rows go under "Mudar de lugar ›", "Nova mesa antes/depois" create without switching, "Acordar mesa" takes
 * the place of "Hibernar mesa" when the desk sleeps; `rename`, `extra` and `goLast` ("Ir até a mesa" last) as for a pane.
 */
export interface ManagerMenuOptions {
  from: 'manager'
  /** Told how "Acordar mesa" ended: once, with the first pane whose start was refused (nothing when all woke). */
  onWake?: (answer: WakeAnswer) => void
  rename?: () => void
  extra?: readonly ContextMenuRow[]
  goLast?: true
}

/**
 * Who opens a file (VS Code's EditorResolverService: editors register for the resources they take). Ctrl+P, a
 * terminal link and "abrir o arquivo-fonte" ask the openers in registration order; the first that can, opens it.
 */
export interface FileOpener {
  id: string
  canOpen(path: string, opts: OpenFileOptions): boolean
  open(path: string, opts: OpenFileOptions): void
  /**
   * Which pane `open` would show the file in, without opening anything: the quick view of a file link ("Espiar" /
   * "Visualizar") shows that pane in its card. Absent: the opener's files have no quick view (the gesture opens them).
   */
  paneFor?(path: string, opts: OpenFileOptions): FilePane | undefined
}

/** The pane an opener shows a file in (FileOpener.paneFor). */
export interface FilePane {
  /** The pane type (a slot-less one, as `panes.peekNew` takes it). */
  typeId: string
  /** A tab already showing the file: the card lends it instead of building a copy. */
  existing?: string
  /** The copy the card builds when no tab shows the file (as `PaneType.optionsOf` reads them; "Abrir nesta mesa" makes the tab from them). */
  id: string
  title?: string
  params?: Record<string, unknown>
  /** Called once the pane is in the card (lent or built): puts it at the place the link names (a line and column). */
  reveal?(paneId: string): void
}

/**
 * What a pad shows: the manifest declares the pad (`contributes.pads`), `activate` registers its type. The core creates
 * one view per window (scope 'global') or per desk (scope 'desk', created when that desk first shows it or has a saved
 * state), keeps every view mounted at its side bar's width while hidden (a closed pad or another desk's: nothing it holds
 * is resized or detached), and asks `serialize` when it saves layout.json.
 */
export interface PadType {
  /** The id the manifest declares. */
  id: string
  create(host: PadHost): PadView
}

/** The trail of an inner view (see PadHost.setCrumb). */
export interface PadCrumb { item: string; back(): void }

export interface PadHost {
  readonly padId: string
  /** The desk this view belongs to (scope 'desk'). */
  readonly deskId?: string
  /** The focusable panel this view belongs to (scope 'panel'). */
  readonly panelId?: string
  /** What `serialize` returned when layout.json was last written (undefined the first time). */
  readonly state: unknown
  /** The view's state changed: layout.json is written soon (it calls `serialize`). */
  persist(): void
  /** The pad's title as its header shows it ('Prancheta da mesa · Soul': a desk pad carries its desk's name). */
  title(): string
  /** The core's items of the pad's menu (close, move to the other side bar, restore): for a view that merges them into its own menu. */
  menuItems(): ContextMenuEntry[]
  /**
   * A pad that holds panes (`frames`): true while its frame's tab strip is the pad's bar (it has a tab), false to have the
   * core draw the bar with the pad's name. A no-op for any other pad: the core always draws its title bar.
   */
  setMenuHosted(hosted: boolean): void
  /** The dim text after the pad's name in its header ('3 rodando'); empty or undefined clears it. A desk's or panel's pad shows it before the desk's or panel's name. The same text twice touches nothing. */
  setContext(text: string | undefined): void
  /**
   * An inner view's trail in the bar, where the pad's name is: '‹ Computador / stacking-input'. The ‹, a click on the pad's
   * name and Esc on the bar call `back`; undefined puts the name alone back. The same trail twice touches nothing.
   */
  setCrumb?(crumb: PadCrumb | undefined): void
  /** The view's menu() changed: the header's pinned items are redrawn. */
  menuChanged(): void
}

export interface PadView {
  readonly element: HTMLElement
  /** The keyboard into the pad (it was opened from the keyboard, or its icon was clicked). */
  focus(): void
  serialize?(): unknown
  /** Items the pad's menu (its header's "⋯", right-click on its icon) shows after the core's. */
  menu?(): ContextMenuEntry[]
  /** Shown or hidden (its side bar opened or closed, its desk switched); it keeps its size either way. */
  setVisible?(visible: boolean): void
  dispose(): void
}

/**
 * What a chooser item resolves into: the pane to add (and what runs once it is there), nothing (cancelled), or an error to
 * show. A source may also answer `placed` (it put its own pane at the place it was given: the core takes the empty pane
 * away) or `done` (it acted elsewhere, revealed an open tab or opened its own dialog: the chooser closes as on Cancelar).
 */
export type ChoiceResolution = { options: AddPanelOptions; after?: () => Promise<void> } | { error: string } | { placed: true } | { done: true } | undefined

/** Where a chooser pick goes: beside `reference` at `target` (a tab of the empty pane's group), in `deskId`. */
export interface ChooserPlace {
  deskId?: string
  reference?: string
  target?: Target
  /** The chooser's folder (a file picker starts there). */
  cwd: string
}

/** The rows a type of the chooser's rail lists, given by whoever knows them (the browser's tabs, the channels, the recent files). */
export interface ChooserSource {
  /**
   * Asked each time the chooser draws. `query` is the text typed, without the type's prefix; sources that list the same
   * rows whatever is typed ignore it. Cheap ones answer with an array, from what they already hold. One that asks
   * elsewhere (the daemon) answers with a Promise and sets `remote`: it is asked once the typing pauses, the rows on
   * screen stay until the answer comes, and an answer for an old query is dropped. A throw or rejection lists nothing
   * (the cause goes to the console).
   */
  items(query?: string): ChooserSourceResult
  /** `items` answers late: the chooser waits for the typing to pause before asking. */
  remote?: boolean
  /** The person picked the row `id`. Rows with a `path` never come here: the core opens the file. */
  open?(id: string, place: ChooserPlace): Promise<ChoiceResolution>
  /** The browser's: a typed or pasted address (or a file:// one), opened at the place. */
  openUrl?(url: string, place: ChooserPlace): Promise<ChoiceResolution>
}

/** Rows an extension adds to the top bar's search box, in a group of their own below the tabs. */
export interface SearchSource {
  /** The heading of its rows ("Canais"). */
  label: string
  /** The noun the box's placeholder says ("canal"). */
  noun: string
  /**
   * Asked with the trimmed text, never empty, only while the box is open. Answers now or later; while a later answer is
   * awaited, the rows on screen whose name holds every word typed stay, and an answer for an old text is dropped. A throw
   * or rejection lists nothing (the cause goes to the console).
   */
  items(query: string): readonly SearchItem[] | Promise<readonly SearchItem[]>
  /** `items` answers late: it is asked once the typing pauses. */
  remote?: boolean
  /** The person picked the row `id`. */
  open(id: string): void
}

export interface SearchItem {
  /** Unique in its source. */
  id: string
  name: string
  icon?: string
  /** Dim text on the right (its state, its place). */
  detail?: string
  /** The pane that shows it when open: with that tab already among the tab rows, this row is not repeated and its `detail` is added to the tab's right text. */
  paneId?: string
}

/** The id of the destination option picked in the chooser (the note's 'project', 'home', 'other'). */
export type ChooserDestination = string

/**
 * One destination option of a chooser item. `edit`: the chooser's folder field is the destination's folder, editable
 * (with `suffix`, the folders added after it, shown grey after the text). `fixed`: the field shows `fixedFolder`, read
 * only, and its folder button calls `configure` instead of browsing.
 */
export interface ChooserDestinationOption {
  id: string
  label: string
  title?: string
  folder: 'edit' | 'fixed'
  suffix?: readonly string[]
  /** The tooltip of the folder button of a `fixed` option. */
  configureTitle?: string
}

/**
 * The destination choices of a chooser item (only the note's "Nova nota" has them): a row of options above the folder
 * field while the item is highlighted; other items keep the band as it is.
 */
export interface ChooserDestinations {
  options: readonly ChooserDestinationOption[]
  /** What comes selected (the last one used in the desk where the item will be born, else overall), a folder for the field (a remembered `edit` folder), and a warning when the last one could not be kept. */
  initial(spec?: { deskId?: string }): Promise<{ id: string; folder?: string; warning?: string }>
  /** The folder a `fixed` option shows. */
  fixedFolder(id: string): Promise<string>
  /** The folder button of a `fixed` option. */
  configure(id: string): void
}

/**
 * What can be made in a desk (`create.items`): a row of "Novo painel…" — a launch profile (by engine), an extension's
 * chooser item ('note-new'), or the empty pane. `id` is the chooser's value (a profile id, `kind:<item>`); `itemId` is what
 * `create.item` takes for a non-profile row.
 */
export interface CreateItem {
  id: string
  kind: 'profile' | 'item' | 'empty'
  group: string
  name: string
  /** The small line under the name (a profile's args, an item's description); absent for a placeholder. */
  hint?: string
  icon: string
  /** A profile's engine (its agent: 'claude', 'soul', 'shell'…). */
  engine?: string
  profileId?: string
  /** A non-profile row's item id ('note-new', 'empty'). */
  itemId?: string
  unsafe?: boolean
  default?: boolean
  /** A process needs a folder; a note and an empty pane fall back to the person's. */
  needsFolder: boolean
  /** The profile's own folder, as the chooser suggests it while the field is untouched. */
  folder?: string
  /** Among the last profiles opened (they come first). */
  recent?: boolean
}

/** A pane `create.slot`/`create.item` made: its id and the desk it was born in. */
export interface CreateResult { paneId: string; deskId: string }

/** A queue desk as an extension sees it (`desks.list`): its panes are every pane id it holds, of any type. */
export interface DeskView {
  id: string
  name: string
  color: string
  asleep: boolean
  /** An agent's desk (`desks.agent`): it opens as a popup and has no segment in the capsule. Absent on a common desk. */
  agent?: true
  panes: readonly string[]
}

/**
 * The agent desks (`desks.agent`): queue desks marked as an agent's. Each opens over the desk the person is on, as a drawer
 * does (the same gesture closes it and goes back), has no segment, position or place in the cycle, never counts as the last
 * desk, and is otherwise a queue desk: it sleeps, wakes, takes panes ("Mover…") and reaches the daemon as `kind: 'queue'`
 * with `agent: true`. Changes (a mark, the one open, the last used) are heard through `desks.onDidChange`.
 */
export interface AgentDesks {
  /** A new, empty agent desk named "Mesa de <agentName>", WITHOUT bringing it forward. Returns its id. */
  create(spec: { agentName: string }): string
  /** Opens agent desk `deskId` over the desk the person is on, or closes it and goes back. False when it is not an agent desk. */
  toggle(deskId: string): boolean
  /**
   * Marks a queue desk as an agent's (`true`) or takes the mark away (`false`: a common desk with its panes in it, nothing
   * closed). False for an unknown desk, or when marking it would leave no awake common desk.
   */
  setMarked(deskId: string, marked: boolean): boolean
  /** The agent desk open now, if any. */
  openId(): string | undefined
  /** The agent desk the person had open last while it is still one (else the first agent desk; none: undefined). */
  lastId(): string | undefined
  /** The icon of an agent desk's header, before its name (the agent's emblem); `undefined` clears it. */
  setIcon(deskId: string, icon: Node | undefined): void
  /** What an empty frame of agent desk `deskId` shows, in place of "Nenhum painel aberto" (as `systemDesks.setEmptyState`). Throws for an id that is not an agent desk. Released with the extension. */
  setEmptyState(deskId: string, draw: () => HTMLElement): IDisposable
  /**
   * Puts `element` in the capsule right after the drawers (the agent desks' place, before the system pills). Disposing takes
   * it out; it also goes with the extension.
   */
  mount(element: HTMLElement): IDisposable
}

/** The tree of desks and panes (`desks.tree`): the queue desks, the system desks and the drawer, in that order. */
export interface DeskTree {
  desks: TreeDesk[]
  /** The catalog of pane labels. */
  labels?: { id: string; name: string; color: string; icon: string }[]
}

/** A desk of the tree. `kind` tells the queue's desks from the system desks (a pill beside the drawer's) and the drawer. */
export interface TreeDesk {
  id: string
  name: string
  color: string
  kind: 'queue' | 'system' | 'drawer'
  asleep: boolean
  /** The icon of a system desk's pill, when it has one. */
  icon?: string
  panes: TreePane[]
}

/** A pane of the tree, with the flags that are set (the others are absent). */
export interface TreePane {
  id: string
  /** Ids of the labels it wears (DeskTree.labels). */
  labels?: string[]
  /** The pane type's id ('agent', 'note', 'browser', ...), 'unknown' when no type holds it. */
  type: string
  icon: string
  title: string
  /** The terminal's attention merged with the extensions' seals. */
  attention?: 'done' | 'waiting'
  /** What the seal says: the terminal's line and the extensions' messages. */
  lines?: string[]
  /** A turn is in progress. */
  busy?: true
  /** The pane was hibernated. */
  asleep?: true
  /** The pane was suspended to save resources: its process is stopped and any use resumes it. */
  suspended?: true
  /** The agent's process is gone (it can be started again). */
  exited?: true
}

/**
 * An extension's seal on a queue desk's pill: a small glyph in its own colour and a tooltip line. One per extension per desk.
 * It never counts in the orange attention count.
 */
export interface DeskSeal {
  /** An icon name of app/renderer/icons.ts. */
  icon: string
  /** The seal's hue (0-359), usually hueOf(slotId). Absent: the pill's text colour. */
  hue?: number
  /** A short name drawn beside the glyph (the owner's name), cut with an ellipsis past a fixed width. Absent: the glyph alone. */
  label?: string
  tooltip: string
  /**
   * The tooltip (and accessible name) where the seal is not clickable: the "+N" menu row, which picks the desk. Absent: the
   * `tooltip`. A seal with `onActivate` says its click in `tooltip` and leaves it out here.
   */
  menuTooltip?: string
  /** 'struck': dashed, dimmed and the label struck through (what it names has ended). Absent: 'solid'. */
  variant?: 'solid' | 'struck'
  /**
   * The slot id of the agent the seal stands for (the desk's owner). On the pill the seal is then that agent's emblem or
   * letter alone, the desk's busy mark on its corner, with an identity card on hover and focus. The "+N" row keeps the
   * glyph and label.
   */
  agent?: string
  /** A click on the seal (absent: the click is the pill's, which shows its desk). It does not show the desk nor start a drag. */
  onActivate?: () => void
}

/**
 * An extension's emblem on any pane's tab (terminal, note, browser): on the right, next to the state marks. Up to three
 * per extension per pane (`setEmblems`), in the order given.
 */
export interface TabEmblem {
  /** An icon name of app/renderer/icons.ts; with a `label` it is not drawn (it may be ''). */
  icon: string
  hue?: number
  tooltip: string
  /** One letter drawn in place of the icon (the owner's initial, "K"); longer text is cut to its first character. */
  label?: string
  /** 'struck': dashed and dimmed (what it names has ended). Absent: 'solid'. */
  variant?: 'solid' | 'struck'
  /** A click on the emblem (absent: nothing). */
  onActivate?: () => void
}

/**
 * A pane's request in its first, simpler form (`panes.setBanner`): one per extension per pane, no asker and no deadline. New code
 * uses `PaneRequest` (`panes.setRequests`); both draw the same card.
 */
export interface PaneBanner {
  text: string
  /** Accepted and without effect: every banner is a request. How a pane is goes on its seal (`panes.setHeadItem`). */
  tone?: 'info' | 'ask'
  actions?: readonly { id: string; label: string; primary?: boolean; run(): void }[]
}

/**
 * Another face of a terminal pane, in place of its terminal (`panes.registerFace`, `panes.setFace`): the agent's Direto. The
 * face exists only while it is on screen: `mount` runs when the pane shows with the face on, the view's `dispose` when it leaves
 * the screen (another tab, desk, drawer closed), when the face is turned off or the pane closes. The terminal under it is
 * hidden (it receives no output and holds no WebGL) and comes back with its content when the face goes.
 */
export interface PaneFace {
  mount(host: HTMLElement, paneId: string): PaneFaceView
  /**
   * The face's toggle on the pane's header bar, an icon beside "Espiar" (its two looks: to the face, back to the terminal), for
   * the panes the face is offered to; undefined: none. Asked when the header draws (keep it a lookup).
   */
  toggle?(paneId: string): ContextMenuItem | undefined
}
export interface PaneFaceView {
  /** The keyboard to the face (the pane became active, the face just came). */
  focus(): void
  dispose(): void
}

/**
 * A box of the extension's at the foot of a terminal pane, under its terminal, which stays in sight (`panes.setFoot`): a field
 * to ask the agent something. The box is as tall as its content, up to half of the pane (then it scrolls). Like a face, its view
 * exists only while the pane is on screen: `mount` runs each time the pane shows, the view's `dispose` when it leaves the
 * screen, when the foot is replaced or taken away and when the pane closes. What must survive that (the text being typed) is the
 * extension's to keep.
 */
export interface PaneFoot {
  mount(host: HTMLElement, paneId: string): PaneFootView
}
export interface PaneFootView {
  /** The keyboard to the foot (it was just placed, or had the keyboard last and the pane became active). */
  focus(): void
  dispose(): void
}

/** What the person did in a pane (`panes.onDidUse`): a key typed into it, a click, or a scroll. */
export type PaneUseKind = 'key' | 'pointer' | 'scroll'

/**
 * A line of the pane's header an extension owns ("Atrium pela mesa · enviou pedido 14:02 ▾"): how the pane is, in the item's
 * hue. One per extension per pane. It stands in a terminal pane's status bar, after the core's marks, or, `pinned`, at the end
 * of any pane's tab strip; `panes.headItems` reads it for any pane (a view that lists panes shows the same line).
 */
export interface PaneHeadItem {
  /** An icon name of app/renderer/icons.ts (an unknown name draws none). */
  icon: string
  hue?: number
  text: string
  tooltip: string
  /**
   * A state the person must not miss ("Com você"): the item stays in sight at the end of the tab strip while its pane is the
   * active tab, and not in the status bar, which may be folded.
   */
  pinned?: boolean
  /**
   * A click on the item, with the item's element (to open a menu by it: `panes.showTabMenu(id, x, y, anchor)`). With it the
   * item is a button and shows a ▾; without it, plain text.
   */
  onActivate?: (anchor: HTMLElement) => void
}

/**
 * What the app knows of the slot behind a pane that an extension may read (`panes.slotFacts`): who created it and what its
 * attention is. The daemon stamps no time on an attention, so `since` is when this window first saw it (ISO).
 */
export interface PaneSlotFacts {
  /** The extension (and the agent slot it acted for) that created the slot (SlotMeta.createdBy). */
  createdBy?: { ext: string; slotId?: string }
  /** The attention that waits for the person (what the orange marks). */
  attention?: { value: 'done' | 'waiting'; since: string }
  /** The attention that waits for an agent owner (the diamond): the owner's slot, the mark as the tab draws it, and since when. */
  routed?: { owner: string; value: 'done' | 'waiting'; since: string; hue: number; tooltip: string }
  /** Present while a device watches the pane from afar (SlotState.afar): `typedAt` is when keys last came from afar (epoch ms). */
  afar?: { typedAt?: number }
}

/**
 * The emblem the person put on a pane's tab (the "Emblema…" menu), as the tab shows it: the library's current name, colour
 * and icon (emblem-rules.ts `Emblem`, without the id and the built-in flags). Editing the emblem changes every pane that wears it.
 */
export interface PaneEmblem {
  name: string
  /** A hue name of the palette (HueName). */
  color: HueName
  /** A Phosphor icon name of the emblem catalog (emblem-icons.ts). */
  icon: string
}

/**
 * One row of the list picker (`pick`). The first nine rows answer to the keys 1 to 9 while the filter is empty (the key
 * chooses the row, as Enter does).
 */
export interface PickItem<T> {
  value: T
  label: string
  detail?: string
  /**
   * The emblem of the person the row stands for (`panes.personEmblem`), drawn at the row's right end so rows with the same
   * name tell apart. The filter also matches its name. Absent: the row is drawn as before.
   */
  emblem?: PaneEmblem
  /**
   * The engine of the agent the row stands for (its kind: 'claude', 'soul', 'codex', 'hands', 'shell'). The row draws the
   * engine's icon in a fixed column at its left end, before the avatar, with the engine's name as title; the filter also
   * matches that name. A list where some row has it reserves the column (and the emblem's slot) in every row.
   */
  engine?: string
  /**
   * The state of the agent the row stands for (app/shared/pane-state.ts). Drawn at the row's RIGHT end: a coloured dot, the
   * amber pause for 'suspended', or the moon and a dimmed row for 'asleep', with the state's words as the hint. A list where some row has it reserves the column.
   * With no query typed, the awake rows come before the asleep ones inside each group.
   */
  state?: PaneState
  icon?: string
  /** One character drawn in the row's icon place, in the row's hue (an agent's initial: "A", "K"); longer text is cut to its first character. Wins over `icon`. */
  letter?: string
  hue?: number
  /**
   * The heading of the group the row belongs to ("Recentes", "Nesta mesa", "Outras mesas"). Groups keep the order in which
   * they first appear in `items`; a query ranks rows inside their group. Absent: no heading (the featured row never has one).
   */
  group?: string
  /** The ids of the spec's `tags` this row answers to (`PickSpec.tags`). */
  tags?: readonly string[]
}

/**
 * A filter chip of the picker (`PickSpec.tags`), drawn under the search field. Chips with the same `group` are alternatives
 * (a row passes with any of them on); different groups narrow together (a row passes every group that has a chip on).
 */
export interface PickTag {
  id: string
  label: string
  /** The group's name, shown before its chips ("Mesa", "Estado"). Absent: the chips of no group, together. */
  group?: string
}

/** What `PickSpec.page` is asked: the field's text, the chips that are on and where the last page ended. */
export interface PickPageQuery {
  query: string
  tags: string[]
  /** Absent for the first page; then the `next` of the page before. */
  cursor?: string
}

export interface PickSpec<T> {
  title: string
  placeholder?: string
  /** The item on top, apart from the rest and selected when the picker opens. */
  featured?: PickItem<T>
  items: readonly PickItem<T>[] | (() => Promise<readonly PickItem<T>[]>)
  emptyText?: string
  /**
   * The row the typed text makes ("Criar #obra"), drawn last while the field is not empty; `undefined` draws none. It is how a
   * picker asks for a new name: its `value` is what the picker resolves with (usually the text itself).
   */
  create?: (query: string) => PickItem<T> | undefined
  /**
   * Makes every group heading open and close its group. The key is the text of `PickItem.group`. The caller keeps the choice:
   * the picker reads `closed` each time it draws, and calls `set` when the person opens or closes a group, reading `closed`
   * again right after (so `set` must take effect synchronously). While something is typed the results of every group show and
   * `set` is never called. Works in `pick.list` and in each step of `pick.steps`; `pick.many` ignores it. Absent: plain headings.
   */
  folds?: { closed(group: string): boolean; set(group: string, closed: boolean): void }
  /**
   * Filter chips under the search field; a row says which it answers to in `PickItem.tags`. Same group: any of its chips on
   * lets a row through; across groups: every group with a chip on must let it through. Combined with the typed text. With
   * `page`, the chips that are on go to `page` instead, and the rows are not filtered here. Absent: no chips.
   */
  tags?: readonly PickTag[]
  /** The ids of `tags` that are on when the box opens (a default filter the person may turn off). Absent: none. */
  tagsOn?: readonly string[]
  /**
   * The rows come in pages: the first when the box opens (or the text or the chips change), the next when the list nears its
   * end, one request at a time; an answer for an older text or older chips is dropped. The rows are shown in the order the
   * pages give them (the text is the page's to match; the picker only highlights it). With `page`, `items` is ignored and the
   * list is drawn as virtual rows. Absent: the whole list comes from `items`.
   */
  page?: (q: PickPageQuery) => Promise<{ items: readonly PickItem<T>[]; next?: string }>
  /**
   * The row's own menu. A row for which it gives rows draws the app's action bar at its right end: the pins of the surface and
   * the "⋯", which opens these rows without the strip (the bar is the strip). The right button on a row, and Shift+F10 or the
   * context-menu key on the row under the cursor, open the whole menu, with the strip. Choosing a row of the menu, or pressing a
   * pin, closes the box first (it answers as closed, as Esc) and then runs the row, so what the row opens (a pane, a card, a
   * dialog, another box) is not under the box (`rowInPlace` says which pins act with the box open); Esc closes only the menu and
   * leaves the box as it was. Asked for the rows in view (no `at`) and again at the gesture, with the point it comes from (`at`,
   * for rows that open a popover there). Absent: no bar and no menu.
   */
  rowMenu?: (item: PickItem<T>, at?: { x: number; y: number }) => readonly ContextMenuRow[]
  /** The surface of `rowMenu` (whose marks the person's menu state holds). Absent: the extension's `context`. */
  rowMenuSurface?: ContextMenuSurface
  /**
   * The rows of `rowMenu` (by id) whose pin acts with the box open: a toggle that opens nothing and that the same button takes
   * back ("Calar"). Give `onDidChange` with it, so the row shows what the act did. Absent: every pin closes the box first.
   */
  rowInPlace?: (id: string) => boolean
  /**
   * Tells that what the rows show changed while the box is open: the bars in view are drawn again and, with `page`, the pages read
   * so far are asked again and take the place of the old ones; the text, the chips, the marks, the selection and the scroll stay.
   */
  onDidChange?: (listener: () => void) => IDisposable
}

/**
 * A spec for `pick.many`: the same rows, groups, emblems, details, chips, pages and filter as `pick.list`. `create` is ignored (a typed
 * name is one value, not a mark), and so is `folds` (the headings stay plain). The number keys are off (a digit types).
 */
export interface PickManySpec<T> extends PickSpec<T> {
  /** The verb on the confirm button, which adds the count ("Juntar 2"). Default: "Confirmar". */
  confirmLabel?: string
  /** The verb after "Enter" in the footer ("Espaço marca vários · Enter junta"). Default: "confirma". */
  confirmHint?: string
  /**
   * Values that are in already (the members of a channel the person calls agents to): drawn marked from the start, never
   * counted on the button nor answered; unmarking one changes nothing. Absent: every row starts unmarked.
   */
  held?: readonly T[]
  /**
   * Rows that start marked and ARE answered (a target to adjust): unmarking one leaves it out. They need not be in the first page:
   * the box knows their items from here. Absent: none.
   */
  marked?: readonly PickItem<T>[]
}

export interface TetherUi {
  /** The extension's id. */
  readonly id: string
  /** The product's identity (app/shared/brand.ts): name, slug, appId, accent, icon. */
  readonly brand: Brand
  /** The pieces of the app's own interface (app/renderer/ext-kit.ts): icons, the action bar, the select. */
  readonly kit: UiKit
  panes: {
    register(type: PaneType): IDisposable
    /** Adds a pane relative to `reference` (the active pane by default) at `target`'s level; it becomes active. */
    open(options: AddPanelOptions, where?: { target?: Target; reference?: string }): IDockviewPanel
    find(id: string): IDockviewPanel | undefined
    /** The current desk's (or the open drawer's) active pane. */
    activeId(): string | undefined
    /** The Foco de Mesa's active pane (the visible desk's, or the open drawer's), never a pad's. */
    deskActiveId(): string | undefined
    /** A pane's opening folder (a terminal's cwd, a note's repository…). */
    cwdOf(id: string | undefined): string | undefined
    /** The keyboard to a pane. */
    focus(id: string): void
    /** Brings a pane to the front wherever it lives (its desk comes forward, the drawer or its pad opens, its tab is activated) and focuses it. */
    reveal(id: string): void
    /** The panes wearing a label whose name holds the text (no case, no accents), in the desks' order; none for an empty text. */
    byLabel(text: string): LabelledPane[]
    /**
     * Moves a pane to a queue desk, as the "Mover…" dialog does, with no question: only when nothing it holds would be lost
     * (nothing pending, or all of it travels with it). False when refused (unknown pane or desk, same desk, the add failed,
     * something would be lost or is still saving).
     */
    moveToDesk(paneId: string, deskId: string): boolean
    /**
     * The desk a pane is in: a queue desk, a system desk or the drawer's own desk. A pane of a frames pad answers with the desk
     * that owns the pad (a desk pad's, or the desk of a panel pad's panel), the same as the daemon's desk map. undefined for a
     * pane of the global pad (it has no desk) and for an unknown pane.
     */
    deskOf(paneId: string): string | undefined
    /**
     * Adds a pane to a desk WITHOUT switching to it or taking the keyboard: a queue desk (awake or not), or a system desk
     * this extension declares. Not the desk's active tab unless `front`. undefined when refused (unknown desk, another
     * extension's system desk). `reference` (a pane of that desk) and `index`: a tab of its group, at that position.
     */
    openOnDesk(options: AddPanelOptions, deskId: string, opts?: { front?: boolean; reference?: string; index?: number }): IDockviewPanel | undefined
    /**
     * Peeks a slot without leaving where the person is: a live slot no tab shows opens in the peek card (its live terminal
     * over everything, the drawer included); a slot with a tab is revealed there. An unknown or ended slot without a tab: nothing.
     */
    peek(slotId: string): void
    /**
     * The quick view of ANY pane (a tab of any type, on any desk, the drawer or a pad): its live content comes to the card,
     * under a header and over a foot that are the same for every type (the tab's menu, "Ir até a guia"), and the tab shows
     * "sendo espiada" until the card closes or another pane takes its place. A tab in view only gets the keyboard; a type that
     * does not lend yet shows the reason; an id with no tab but a live slot opens the agent's own card (`peek`). With `over`
     * the card is docked on that element, not modal (no veil, what is around stays usable); without it, modal as always.
     */
    peekPane(paneId: string, opts?: PeekPaneRequest): void
    /**
     * Shows a system screen (a registered pane type without a slot, by its type id: 'settings', 'keybindings') in the peek
     * card, ONE instance: a live tab of the type is brought forward instead (the card closes); the one already in the card
     * gets the keyboard; else the type's `create()` builds one outside dockview (with an always-active api), never saved in
     * the layout. Over an agent shown in the card it stacks one level ("← <agent>" goes back). The card's "Abrir nesta mesa"
     * makes it a tab. Returns the screen's pane id (a tab's, when one was brought); undefined for an unknown type.
     */
    peekScreen(typeId: string): string | undefined
    /**
     * The quick view of a pane of a type (no slot behind it) that may have NO tab: with `spec.id`, ONE per id — a tab with
     * that id is lent to the card (`peekPane`), the one already in the card gets the keyboard, else the type builds one with
     * `spec.params` outside dockview (an always-active api), never saved in the layout; the card's "Abrir nesta mesa" makes
     * that one a tab with the same id and params. Without `spec.id` it is `peekScreen`. Returns the pane id; undefined for an
     * unknown type or one with a slot.
     */
    peekNew(typeId: string, spec?: PeekNewSpec): string | undefined
    /** The pane id of the screen shown in the peek card right now (none: undefined). */
    peekedScreen(): string | undefined
    /** "Copiar link do painel": a tether:// link that brings the pane back from anywhere. */
    copyLink(id: string): void
    /** Draws the eye to a pane's tab with a short pulse (bring it up first: `reveal`). */
    attention(id: string): void
    /** Closes a pane without a slot behind it (remembered for "reabrir o último painel fechado"). */
    close(id: string): void
    /**
     * The pane's tab menu at page coordinates, by the `opener` button when given (it reads aria-expanded and gets the focus
     * back). With `from: 'manager'` the same menu comes after "Focar guia" and "Fechar guia" (its only primaries). A pane
     * that is not live has no menu: a closed owner's frame is mounted first (`pads.panelFrames.mount`).
     */
    showTabMenu(id: string, x: number, y: number, opener?: HTMLElement, opts?: TabMenuOptions): void
    /** The items `showTabMenu` shows, as data (one source for the menu and any bar of actions built from it). */
    tabMenuEntries(id: string, opts?: TabMenuOptions): ContextMenuEntry[]
    /** "Novo painel…" next to a pane (in `cwd` when given), and its label. */
    newPanelDialog(reference: string, opts?: { cwd?: string }): void
    readonly newPanelLabel: string
    /** "Mover…" for a pane. */
    move(id: string): void
    /**
     * From a `dragstart` on any element: the drag the pane's own tab would start, so wherever a tab can be dropped (a
     * frame, its edges, a pad, the drawer) this drag can too. False when the pane is not in a frame.
     */
    beginDrag(id: string, ev: DragEvent): boolean
    /**
     * From a `dragstart` on any element: the drag of a pane that may not exist yet, with the options `open` takes and a fixed
     * `id`. A pane with that id (in a frame, or kept in a closed pad) is dragged as by `beginDrag`; with none, one is born
     * where the drag is dropped, whatever desk its type usually opens in, and a drag that is cancelled builds nothing. On a
     * desk's name the pane that exists opens "Mover…", the other is born in that desk. False when it cannot start (no id, an
     * unknown component): the caller cancels the `dragstart`.
     */
    beginDragOf(options: AddPanelOptions, ev: DragEvent): boolean
    /** Every pane in the window (each desk, the drawer, the frames pads). */
    all(): readonly PaneInfo[]
    describe(id: string): PaneInfo | undefined
    /** The active pane (of the visible desk, the open drawer or the focused pad) changed. */
    onDidChangeActive(listener: (info: PaneInfo | undefined) => void): IDisposable
    /**
     * This extension's emblem on the tab of ANY pane (terminal, note, browser), on the right next to the state marks; `undefined`
     * removes it. One per extension per pane. It follows the pane to another desk and goes with the extension.
     */
    setEmblem(paneId: string, emblem: TabEmblem | undefined): void
    /**
     * This extension's emblems on the tab of ANY pane, in the order given (up to three; the rest is dropped). Replaces
     * what `setEmblem` or an earlier call put; an empty list or `undefined` removes them. `setEmblem(e)` is `setEmblems([e])`.
     */
    setEmblems(paneId: string, emblems: readonly TabEmblem[] | undefined): void
    /**
     * A thin line in a hue (0-359) under the tab of ANY pane (the pane is commanded by an owner); `undefined` removes it. One per
     * extension per pane; with two extensions the first by id draws. It follows the pane and goes with the extension.
     */
    setTabLine(paneId: string, hue: number | undefined): void
    /** This extension's line in the pane's header (see PaneHeadItem); `undefined` removes it. It goes with the extension. */
    setHeadItem(paneId: string, item: PaneHeadItem | undefined): void
    /**
     * What ANY pane needs from the person, from this extension (see PaneRequest), in place of what an earlier call put there; an
     * empty list or `undefined` takes them away. The core draws one card for all the extensions' requests on the pane, with
     * ‹ n/m ›: docked on top of it, or on the corner card while it is out of sight. They go with the extension.
     */
    setRequests(paneId: string, requests: readonly PaneRequest[] | undefined): void
    /** The older, simpler form of `setRequests` (see PaneBanner), kept for the extensions that use it; `undefined` removes it. */
    setBanner(paneId: string, banner: PaneBanner | undefined): void
    /** This extension's face `faceId` (see PaneFace), offered to any terminal pane; it goes with the extension. */
    registerFace(faceId: string, face: PaneFace): IDisposable
    /**
     * Shows a registered face in place of a terminal pane's terminal (`undefined`: the terminal again). Kept in the pane's layout,
     * so the face comes back after a restart. False for a pane with no terminal.
     */
    setFace(paneId: string, faceId: string | undefined): boolean
    /** The face a terminal pane shows in place of its terminal (undefined: the terminal). */
    faceOf(paneId: string): string | undefined
    /**
     * This extension's foot on a terminal pane (see PaneFoot), in place of the one it had there; `undefined` takes it away. The
     * active pane gives it the keyboard; on any other pane it waits until the person goes there. A click in the terminal gives
     * the keyboard back to the terminal. One foot per pane, never saved: it goes with the extension and when the pane closes
     * (not when it moves to another desk). False for a pane with no terminal and while the pane's foot is another extension's.
     */
    setFoot(paneId: string, foot: PaneFoot | undefined): boolean
    /**
     * The person used a terminal pane: typed into it (terminal answers such as focus reports do not count), clicked or scrolled
     * in it. Heard on every such gesture, so a listener does O(1) work and throttles what it sends.
     */
    onDidUse(listener: (paneId: string, kind: PaneUseKind) => void): IDisposable
    /** Every extension's status-bar line of a pane, in a stable order (by extension id): for a view that shows the same line. */
    headItems(paneId: string): readonly PaneHeadItem[]
    /** Every extension's emblems on a pane's tab, in a stable order (by extension id, each in the order it gave them): for a view that shows the same marks. */
    emblems(paneId: string): readonly TabEmblem[]
    /** The hue of the thin line under a pane's tab (`setTabLine`; with two extensions the first by id), undefined for none. */
    tabLine(paneId: string): number | undefined
    /**
     * A mark of a pane changed: an emblem, its status-bar line, its tab line, or the diamond of an attention that waits for an
     * owner (`slotFacts().routed`). The pane's id; undefined when any pane may have changed.
     */
    onDidChangeMarks(listener: (paneId: string | undefined) => void): IDisposable
    /** What the app knows of the slot behind a pane (see PaneSlotFacts); undefined for a pane with no slot. */
    slotFacts(paneId: string): PaneSlotFacts | undefined
    /**
     * The emblem the PERSON put on a pane or agent ("Emblema…"), as the tab shows it (an edited emblem under its new name;
     * undefined for none, an unknown id or a hidden built-in). Not to be confused with `emblems`, the marks of extensions. An
     * agent's emblem lives in its slot, so it answers for an agent with no tab too; a pane with no slot keeps it in its params.
     * It works for a pane of any desk, the drawer or a live frames pad, visible or not.
     */
    personEmblem(paneId: string): PaneEmblem | undefined
    /**
     * Opens the "Emblema…" popover (the same one the tab menu opens) for a pane or an agent, at page coordinates. An agent's
     * emblem lives in its slot: an agent running with no pane opens it too; an unknown id opens nothing.
     * @deprecated Use `identityMenu`, the whole identity block (rename, emblem, colour); this stays as a thin alias for now.
     */
    emblemMenu(paneId: string, x: number, y: number): void
    /**
     * The "Identidade" block of a pane or an agent, to put in a menu of the extension's: "Renomear…", "Emblema…" and, for an
     * agent, "Cor…", with "Etiquetas ›" (the pane's labels) before the colour (ids 'pane.rename', 'tab.emblem', 'tab.labels', 'tab.hue'), the same rows the tab's and the Regência's menus have. The
     * emblem and the colour of an agent live in its slot, so an agent with no pane has them too. `rename`: what "Renomear…"
     * does instead of the tab's field (a field in the extension's own row). `at`: where the popovers open (page coordinates,
     * or a function read when the row runs); absent, by the focused element. Empty for an unknown id.
     */
    identityMenu(paneId: string, opts?: IdentityMenuOptions): ContextMenuEntry[]
    /**
     * Renames a pane without its tab's input, wherever it lives: a slot's pane through the daemon (its custom name; empty
     * removes it), a pane without a slot by its title. False when refused: unknown pane, a pane type with its own rename
     * (a note renames its file), or the daemon's refusal.
     */
    rename(paneId: string, name: string): Promise<boolean>
    /** Reads `PaneType.tab` of a pane again and redraws its tab if something differs; nothing for a pane with no tab. */
    refreshTab(paneId: string): void
    /**
     * Opens the rename field on that pane's tab (`PaneType.tab.rename`), as the double click does, whichever pane is active.
     * A tab out of view (another desk, the drawer, a pad, the "+N", behind another tab) comes forward first, without
     * starting a stopped agent; one in view stays as it is. Resolves true once the field is open. False, with nothing
     * changed, when the pane has no tab or its tab has nothing to rename now, when the pane is in the quick view or a modal
     * one is open, and when its desk is hibernated (entering it would wake it). Also false when the tab could not be shown.
     */
    startRename(paneId: string): Promise<boolean>
    /**
     * Closes the pane of a slot, as an extension that already asked the person (its own dialog), with no further question.
     * `process: 'keep'` (the default) leaves the agent running without a pane ("Rodando sem painel", reopenable); 'stop'
     * stops it first. A pane with no slot just closes. Remembered for "reabrir o último painel fechado". Resolves once done.
     */
    closeGuide(paneId: string, opts?: { process?: 'keep' | 'stop' }): Promise<void>
    /**
     * Closes a pane with no slot (a note, a preview, a channel's tab), as an extension acting for an owner: what its tab's ×
     * does, with no question and nothing brought forward, once its content is safe (its type's `work`:
     * what saves by itself is saved, and nothing else may be pending). Resolves with
     * 'closed', 'no-pane' (no such pane, or one with a slot) or 'unsaved' (the content could not be saved: it stays open).
     */
    closeSlotless(paneId: string): Promise<'closed' | 'no-pane' | 'unsaved'>
    /**
     * Moves a pane of desk `from` to desk `to`, as an extension acting for an owner: with its own pad, or from a desk pad to
     * the other desk's same pad. Nothing comes forward and nothing starts: a pane put to sleep with its desk stays hibernated
     * and waking a desk no longer wakes it. Resolves with 'moved', 'already' (in `to`), 'no-pane' (not in `from`), 'no-desk',
     * 'desk-asleep' (`to` is hibernated), 'in-pad' (it lives in another pane's pad), 'unsaved' or 'cannot' (it stays put).
     */
    moveQuiet(paneId: string, from: string, to: string): Promise<'moved' | 'already' | 'no-pane' | 'no-desk' | 'desk-asleep' | 'in-pad' | 'unsaved' | 'cannot'>
    /**
     * Adds and removes labels of a pane by name (label-rules.ts relabel): the catalog in layout.json and the pane's ids (its
     * slot's, else its `labels` param) are written before it resolves. Resolves with 'labeled', 'no-pane', 'bad-icon',
     * 'too-many' or 'cannot'.
     */
    relabel(paneId: string, change: Relabel): Promise<'labeled' | 'no-pane' | 'bad-icon' | 'too-many' | 'cannot'>
    /**
     * "Hibernar guia" for the pane of a slot, as an extension acting for an owner, with no question and without bringing it
     * forward: its process stops and the pane sleeps (not started on launch) until a `start` wakes it. Resolves with
     * 'asleep', 'already' (it slept already) or 'no-pane' (no pane of that slot in the window).
     */
    hibernate(paneId: string): Promise<'asleep' | 'already' | 'no-pane'>
    /**
     * "Suspender guia" for the pane of a slot, as an extension acting for an owner, with no question: the same suspension the
     * sweep does (the process stops, the pane stays in place and resumes on use). Resolves with 'suspended', 'already',
     * 'no-pane' (no pane of that slot in the window) or 'cannot' (a shell, a hibernated pane, or an agent that cannot resume
     * its session in place).
     */
    suspend(paneId: string): Promise<'suspended' | 'already' | 'no-pane' | 'cannot'>
    /**
     * Rows this extension puts in the menu of ANY pane, before the menu's floor ("Copiar link do painel", the close), or, with
     * `place: 'top'`, as the menu's first group (in a manager's menu, after its "Focar guia" and "Fechar guia"). The provider
     * gets the pane and returns its rows (none: an empty list); it runs each time the menu opens. Headings and submenus are
     * drawn in the menu; `tabMenuEntries` leaves the headings out.
     */
    tabMenu(provider: (pane: PaneInfo) => ContextMenuRow[], opts?: TabMenuPlace): IDisposable
    /**
     * Says how far the background commands of a terminal pane's agent are (see PaneWorkSource). The core draws it: the steps on
     * the tab, a line per command in its tooltip. With no source the tab still shows that they run and how they ended. When two
     * sources know a command, the first registered speaks for it. It goes with the extension.
     */
    registerWorkSource(source: PaneWorkSource): IDisposable
  }
  /** The queue desks (system desks are `systemDesks`). */
  desks: {
    /** The queue's desks, in order, the agent desks among them (`agent: true`). */
    list(): readonly DeskView[]
    /** The four drawers, in order, each with the name in force (the person's, or the default one). They are never in `list`. */
    drawers(): readonly { id: string; name: string }[]
    activeId(): string
    /** A desk was added, removed, renamed, recoloured, moved, put to sleep or woken, a drawer was renamed, or the visible desk changed. */
    onDidChange(listener: () => void): IDisposable
    /**
     * Where what this agent opens in the app is born: the daemon's affinity rule (`place-for-agent`), the desk and why.
     * `undefined` when the daemon does not answer (late, absent, no ordinary desk): do what you did before.
     */
    placeForAgent(slotId: string): Promise<{ deskId: string; why: string } | undefined>
    /** Something the agent asked was born in the desk: the daemon remembers it as the agent's last desk used. */
    agentOpened(slotId: string, deskId: string): void
    /**
     * Every desk and its panes: the queue's, then the system desks, then the drawer (`kind` tells them apart), each pane with
     * its type, icon, title and state. A snapshot, built when asked.
     */
    tree(): DeskTree
    /** The tree changed (a desk, a pane, a title, an attention, a busy or sleeping or exited state). Heard only on an actual change. */
    onDidChangeTree(listener: () => void): IDisposable
    /** This extension's seal on a queue desk's pill; `undefined` removes it. It goes with the extension. */
    setSeal(deskId: string, seal: DeskSeal | undefined): void
    /** This extension's rows in a desk pill's menu (headings and submenus too), in a group of their own before "Hibernar mesa". */
    menu(provider: (deskId: string) => ContextMenuRow[]): IDisposable
    /**
     * "Hibernar mesa" as an extension acting for an owner: no question and the visible desk never changes ('in-view' when the
     * person is looking at it). `spare` are left as they are; with one of them in the desk the desk stays awake and only its
     * other panes sleep ('partial'). 'last-desk': the last awake desk never sleeps. `panes`: the ones put to sleep.
     */
    hibernate(deskId: string, opts?: { spare?: readonly string[] }): Promise<{ state: 'asleep' | 'partial' | 'already' | 'last-desk' | 'in-view' | 'no-desk'; panes: string[] }>
    /** Waking a desk without switching to it: the panes its sleep put down start again, but `spare`. `panes`: the ones started. */
    wake(deskId: string, opts?: { spare?: readonly string[] }): Promise<{ state: 'woke' | 'already' | 'no-desk'; panes: string[] }>
    /**
     * A queue desk's pill menu at page coordinates, by the `opener` button when given, aimed at that desk (it need not be
     * visible nor have a pill on screen). Without `opts`, the pill's own menu; with `from: 'manager'`, see ManagerMenuOptions.
     * A system desk or an unknown id: nothing.
     */
    showMenu(deskId: string, x: number, y: number, opener?: HTMLElement, opts?: ManagerMenuOptions): void
    /** The items `showMenu` shows, as data (headings left out). "Cor…" opens by the focused element. */
    menuEntries(deskId: string, opts?: ManagerMenuOptions): ContextMenuEntry[]
    /** "Ir até a mesa": a queue desk comes forward (a sleeping one wakes, as from the moon), a system desk opens, the drawer opens. False for an unknown id. */
    reveal(deskId: string): boolean
    /** Renames a queue desk without its pill's input. False for a system desk, an unknown id or an empty name. */
    rename(deskId: string, name: string): boolean
    /**
     * A new queue desk with one blank frame, WITHOUT switching to it: after `after` (the visible queue desk by default), with
     * `name` and `color` when given. Returns its id.
     */
    create(spec?: { after?: string; name?: string; color?: HueName; stay?: true }): string
    /** A queue desk's colour, as the pill's "Cor…" sets it. False for a system desk or an unknown id. */
    recolor(deskId: string, color: HueName): boolean
    /**
     * "Fechar mesa…" with the answer already given (a gesture confirmed elsewhere), so no dialog: its panes go to the
     * neighbour desk (`move`) or stop and close (`stop`). The desk in view is never closed ('in-view': closing it would switch
     * the person's desk), nor the last one ('last-desk'). 'unsaved': a pane would lose what is typed in it (nothing was
     * done, the desk stays). 'refused': the desk is still there after the close.
     */
    close(deskId: string, opts: { panes: 'move' | 'stop' }): Promise<'closed' | 'no-desk' | 'last-desk' | 'in-view' | 'unsaved' | 'refused'>
    /** The agent desks: create, open and close, mark, and their button's place in the capsule. */
    agent: AgentDesks
  }
  /**
   * Making panes in a desk the person is not looking at ("+ Novo" of a manager): the same rows and the same resolution as
   * "Novo painel…" (profile, folder, recents, the daemon's error), but the pane is born in `deskId` without switching to it
   * and without the keyboard. Only awake queue desks are targets.
   */
  create: {
    /** The rows of "Novo painel…" (profiles by engine, the extensions' chooser items, the empty pane), recent profiles first. */
    items(deskId?: string): readonly CreateItem[]
    /** The rows changed: profiles listed again, an extension's items came or went. */
    onDidChange(listener: () => void): IDisposable
    /**
     * A slot born in `deskId`: by `profileId`, or else the default profile of `kind`. `front` makes it the desk's active
     * tab (the visible desk still does not change). `{ error }`: the message to show (the daemon's, an unknown profile, a
     * refused desk). `ext`: the extensions' options of the new slot (SlotMeta.ext), validated by the daemon.
     * `call`: the `ctx.call` of the command an agent ran, so that the pane is recorded as made by it.
     */
    slot(spec: { deskId: string; kind: string; cwd: string; profileId?: string; name?: string; front?: boolean; ext?: SlotCreateExt; call?: string }): Promise<CreateResult | { error: string }>
    /** An extension's chooser item ('note-new') or 'empty', resolved and placed the same way. undefined: cancelled. */
    item(spec: { deskId: string; itemId: string; cwd: string; destination?: ChooserDestination; front?: boolean }): Promise<CreateResult | { error: string } | undefined>
  }
  /** A list picker, filtered by typing. */
  pick: {
    /** Opens the picker; resolves with the picked value, or `undefined` when the person closed it. */
    list<T>(spec: PickSpec<T>): Promise<T | undefined>
    /** Two steps: pick in the first, then in the second (built from the first). Esc in the second goes back to the first. */
    steps<A, B>(first: PickSpec<A>, second: (a: A) => PickSpec<B>): Promise<{ first: A; second: B } | undefined>
    /**
     * Several at once. Space marks or unmarks the row under the cursor (a click does too); Enter with no mark answers with
     * the row under the cursor alone, Enter with marks answers with the marked ones, in the list's order (a mark survives a
     * filter that hides its row); the confirm button counts the marks; a double click confirms. Esc, a click outside or a newer
     * picker resolve `undefined`.
     */
    many<T>(spec: PickManySpec<T>): Promise<T[] | undefined>
  }
  /** This extension's data on desks and panes (tetherd keeps it; this is a mirror). */
  objects: ExtObjects
  /**
   * This extension's daemon half: `request` asks the handler it registered with `api.requests.handle(name, ...)` and
   * rejects with an `ExtRequestError` (`code`: `unknown-request`, `bad-request`, ...); `onEvent` hears its `api.events.emit`,
   * across reconnections. The core puts the extension's id on both. In a command an agent ran, hand its `ctx.call` in the third
   * argument: the act is recorded as the agent's.
   */
  daemon: ExtDaemon
  /**
   * The window's projects (VS Code's IWorkspaceContextService): folders inferred from the AI agents' panes plus the
   * pinned ones, in order of arrival. The core owns them; an extension (the explorer) shows and edits them.
   */
  workspace: {
    folders(): readonly ProjectFolder[]
    onDidChange(listener: (folders: readonly ProjectFolder[]) => void): IDisposable
    /** Opens a folder as a project and pins it; idempotent (an open one just ends up pinned). */
    open(path: string): void
    /** Unpinned: it stays as inferred while agents reference it, else it closes. */
    unpin(path: string): void
    /** Pinned ↔ unpinned (an inferred folder is promoted in place). */
    togglePin(path: string): void
    move(path: string, dir: 'up' | 'down'): void
    /** The current project (set by "seguir" or a click), if it is still open. */
    current(): string | undefined
    setCurrent(path: string | undefined): void
    /** The project containing a path (the innermost one). */
    folderOf(absPath: string): ProjectFolder | undefined
  }
  /** The app's folders: the recent ones ("Novo painel" keeps them) and the native folder picker. */
  folders: {
    /** The recent folders: the desk's first, then the overall ones (`deskId` absent: the overall ones). */
    recent(deskId?: string): Promise<string[]>
    /** The folder a new pane of `deskId` starts in (core/desk-habits): `pointed`, else the desk's habit, else the overall one. */
    suggest(spec?: { deskId?: string; pointed?: string }): Promise<string | undefined>
    pickFolder(initial?: string): Promise<string | null>
    /** Puts a folder at the top of the recent ones. */
    remember(path: string): void
  }
  /** The habits the tether keeps per desk and overall (core/desk-habits): what an extension reads to start where the person last worked. */
  habits: {
    /** Where the last new note was written: the desk's (when `deskId`), else the overall one. Unvalidated: the folder may be gone. */
    noteDestination(deskId?: string): Promise<NoteDestination | undefined>
    /** A note was written at `destination` in the desk `deskId` (absent: only the overall habit). True when the service took it. */
    rememberNoteDestination(destination: NoteDestination, deskId?: string): Promise<boolean>
    /** The overall destination, only when none is kept yet (the old per-extension state handed over once). True when it is kept now. */
    adoptNoteDestination(destination: NoteDestination): Promise<boolean>
  }
  commands: {
    /** Commands with everything in code (an editor's own actions, registered while it has the focus). */
    register(...commands: Command[]): IDisposable
    /** The handler of a command the manifest declares (`contributes.commands`: title, category, icon, enablement). */
    registerCommand(id: string, run: (source?: RunSource, arg?: unknown, ctx?: RunContext) => unknown): IDisposable
    /** Every registered command id. */
    ids(): string[]
    /**
     * Runs a command by id (a menu item calling another extension's command); 'unknown' when none is registered. 'ran' says it
     * started: a box it opened may still be on screen, and a later failure goes to the console. `arg` reaches
     * the handler as is (a command run without one, from the palette or a chord, asks for what it needs itself). `ctx`: the one
     * of the command an agent ran, when this run is a step of it.
     */
    run(id: string, arg?: unknown, ctx?: RunContext): Promise<'ran' | 'unknown' | 'unavailable'>
  }
  /** The extension's channels to its main side (`ext:<id>:<channel>`), typed by its channel map. */
  ipc<C extends ChannelMap>(): UiIpc<C>
  /** The catalog as this window runs it. */
  extensions: {
    /** The manifests of the extensions that are on in this window (the product's and the installed ones), never the ones that are off or failed. */
    on(): readonly ExtensionManifest[]
  }
  /** The extension's settings (`extensions.<id>.<key>` of settings.json), normalized by its manifest's schema. */
  settings: {
    get<T extends SettingValue>(key: string): T | undefined
    set(key: string, value: SettingValue): void
    onChange(key: string, listener: (value: SettingValue) => void): IDisposable
  }
  /**
   * Every registered setting (core and extensions) by its full key, the storage path (`ui.deskLine`,
   * `extensions.note.minimap`): what the settings page lists and edits. Main is the writer; a write is refused for an
   * unknown key, an invalid value, or a settings.json that does not parse.
   */
  configuration: {
    all(): Promise<SettingsList>
    set(key: string, value: SettingValue): Promise<SettingWriteResult>
    /** Removes the key from settings.json (back to its default). */
    reset(key: string): Promise<SettingWriteResult>
    /** Keys changed in the file (any writer), or its parse errors changed (`errors` then set; empty once valid). */
    onDidChange(listener: (e: { keys: string[]; errors?: SettingsError[] }) => void): IDisposable
    fileState(): Promise<SettingsFileState>
    /** "Abrir settings.json": the file in an editor tab (an empty `{}` is created first when absent). */
    openFile(): Promise<void>
    /** Opens the settings page on one setting (its full key): the page comes forward, scrolls to it and focuses it. */
    reveal(key: string): void
    /** The settings page's side of `reveal` (one handler; the last registered wins). */
    onReveal(handler: (key: string) => void): IDisposable
  }
  menus: {
    /** An item of the ≡ menu; the core fixes the group order (app/renderer/app-menu.ts APP_MENU_GROUPS). */
    app(item: MenuItem<CommandContext>): IDisposable
    /**
     * A floating context menu at page coordinates. `opener` is the button that opened it: it reads aria-expanded while the menu
     * is up and gets the focus back when it closes. Rows may include headings (the select button's groups).
     * `menu`: the menu's surface, whose marks the person's menu state holds (default: the extension's `context`).
     */
    context(x: number, y: number, entries: readonly ContextMenuRow[], opener?: HTMLElement, menu?: ContextMenuSurface): void
  }
  /** The app's links (app/renderer/link-open.ts, link-menu.ts): one opener and one right-click menu for every surface. */
  links: {
    /**
     * Follows a link the way Ctrl+click does; `how` (link-gesture-rules.ts) asks another way: `peek` / `view` (the small / large
     * quick view, where it can show the target; else a tab), `external` (outside the tether). `side`: a file or note opens beside.
     */
    follow(target: LinkTarget, origin?: LinkOrigin): void
    /**
     * The app's link element: an `<a>` born with every gesture of a link (Ctrl+click, Ctrl+Alt+click, Ctrl+Shift+click, the
     * middle button, the right button's menu, Enter) over the same opener and menu. Every surface that shows a link uses it.
     */
    element(target: LinkTarget, opts?: LinkElementOptions): HTMLAnchorElement
    /** Whether an absolute path written in a text exists (the terminal's resolver, no base folder): its real path, or null. Never rejects. */
    resolvePath(candidate: string): Promise<{ path: string; isDirectory: boolean } | null>
    /** The right-click menu of a link at page coordinates; false when the link has none (an anchor, an ignored one). */
    showMenu(x: number, y: number, target: LinkTarget, origin?: LinkOrigin): boolean
    /**
     * The channels extension tells the core which channels exist (a synchronous cache, open and closed) and how to open one:
     * `#name` of an existing channel becomes a link on every surface, and tether://channel/<id> opens its pane.
     */
    provideChannels(source: ChannelSource): IDisposable
    /**
     * The one place that finds links in a text to read: the text as nodes, each link in it (URL, absolute path that exists,
     * `#canal`, `canal#N`, `@nome` of a member) the app's link element. Paths are confirmed on the disk after the fragment is
     * returned: each is swapped in place. The pure rule is app/shared/linkify.ts.
     */
    linkify(text: string, opts?: LinkifyOptions): DocumentFragment
    /**
     * An extension draws a rich bit in every text to read, in place of a bare token or link (the issues' quote of `issue#12`):
     * `linkify` asks the providers first, and so do a channel's speech and the corner card. See link-bits.ts.
     */
    provideBits(provider: LinkBitProvider): IDisposable
    /** The places of the extensions' bits in a plain text (for a surface that draws its text itself, a channel's speech). */
    findBits(text: string): ReadonlyArray<{ start: number; end: number }>
    /** The first provider that claims `token` draws it into `slot`; false when none does. */
    drawBit(token: string, slot: HTMLElement): boolean
    /**
     * An extension declares how a kind of target it serves (an effort, `e_…`) opens, previews and reads: the core's opener,
     * menu and link element then serve it. With nothing registered such a link is plain text (an issue's, followed from the OS or a
     * terminal, says the extension is off). A handler that offers `pane` + `reveal` (link-kinds.ts) does not place anything: the core
     * puts the pane where the link asks (pad, the asking agent's desk, quiet sign) and the follow is `links.follow({kind:'issue', id, item})`.
     */
    registerKind(kind: RegisteredLinkKind, handler: LinkKindHandler): IDisposable
    /**
     * The web-bridge extension tells the core how to open an http(s) link in the browser the Bridge has connected:
     * `browser()` names it, synchronously (undefined while none is connected: the menu row then stays out).
     */
    provideBridge(source: { browser(): string | undefined; open(url: string): void }): IDisposable
    /**
     * The browser extension tells the core how to open an http(s) link in a tab of the person's own ("Abrir em guia", and
     * "Abrir ao lado": in the group of `originPane`, the pane the link was clicked in), and, with `peek`, how to show it in the
     * quick view ("Espiar" / "Visualizar").
     */
    provideBrowser(source: BrowserOpener): IDisposable
  }
  layout: {
    /** A pane's params changed (dockview's updateParameters): the layout is saved soon. */
    scheduleSave(): void
  }
  dialogs: { ask(spec: DialogSpec): Promise<DialogAnswer> }
  /**
   * The one way to tell the person about a passing event ("1 guia fechada · Desfazer"): a notice of the corner card
   * (app/renderer/ask-card.ts), with the text, at most one action, and it goes away on its own (`ms`, 8000 by default; its time
   * runs only while it is the card in view). It never pushes the layout and never takes focus; several at once make the card's
   * carousel ‹ n/m ›, each taking its turn. Passing event notices use `ui.toast`; never an in-layout status line. `dismiss()`
   * takes this notice away (a no-op once it is gone).
   */
  toast: { show(spec: { text: string; ms?: number; action?: { label: string; run(): void } }): { dismiss(): void } }
  theme: {
    scheme(): ColorScheme
    /** Every theme application (the first one included). */
    onChange(listener: (scheme: ColorScheme) => void): IDisposable
    /** The terminal appearance in force (its font is the editors' and the previews' code font). */
    appearance(): TerminalAppearance
    /** A new appearance, painted once its font is loaded (the startup load included). */
    onAppearance(listener: (a: TerminalAppearance) => void): IDisposable
  }
  openers: {
    register(opener: FileOpener): IDisposable
    /** Opens a file as Ctrl+P does (checks it exists and is text; a binary goes to the system's program). */
    open(path: string, opts: OpenFileOptions): Promise<void>
    /** A file was opened, whoever asked (text in an opener, or by the system's program): for a history of opened files. */
    onOpened(listener: (path: string) => void): IDisposable
  }
  /** The command palette (Ctrl+Shift+P): extensions add the mode of text without a prefix, and prefixes with a list of their own. */
  palette: {
    /** What the box shows for text without `>` (one extension at a time; the last registered wins). */
    registerMode(provider: PaletteModeProvider): IDisposable
    /** Answers for a prefix of the manifest (`contributes.palettePrefixes`; an undeclared one throws): its rows and what opens one. */
    registerPrefix(provider: PalettePrefixProvider): IDisposable
    /** Opens the box in that mode (empty field), as the mode's chord does. */
    showMode(): void
  }
  /**
   * The AI agents. `register` tells how the app names and draws an agent the daemon side of this extension registers;
   * the rest is a read-only view of the agents' panes (never plain shells), keyed by `slotId`, the daemon's id of the slot,
   * the same one `TetherMain.agents` and the daemon use and the one that survives a restart. `name` is what the pane's tab
   * shows; `alive` is false once the process ended; the place is where the pane is now. The interface gives an agent no colour
   * of its own, so there is none here.
   */
  agents: {
    register(ui: AgentUi): IDisposable
    /**
     * Every agent pane in the window (desks, system desks, the drawer, the pads), in no particular order, plus the live agents
     * no pane shows ("Sem guia"), marked `placed: false` (their `paneId` is the slot id). Code that needs a real pane filters them.
     */
    list(): readonly AgentPane[]
    get(slotId: string): AgentPane | undefined
    /**
     * The name to show for an agent by its slot id: the current name while the agent exists, else the last name the screen or
     * the daemon saw, else the id itself. Memory only (no request per call): use it wherever `get(id)?.name ?? id` was.
     */
    nameOf(slotId: string): string
    /** A pane appeared, was renamed, moved (desk, drawer, pad), changed profile, exited or went away (then with `alive: false`). */
    onDidChange(listener: (pane: AgentPane) => void): IDisposable
    /**
     * Brings the agent's pane to the front: its desk (a system desk too) comes forward, the drawer or its pad opens, its tab is
     * activated and focused. An agent that exited is not restarted. A live agent with no pane (`placed: false`) opens in the
     * peek card instead. False when there is nothing to bring (no such slot, or it exited with no pane).
     */
    focus(slotId: string): boolean
    /**
     * Rows an extension adds to the tab menu of an agent's pane, before "Fechar painel…". The provider gets the pane's slot id
     * and returns its rows (none: an empty list); it runs each time the menu opens.
     */
    tabMenu(provider: (slotId: string) => ContextMenuEntry[]): IDisposable
    /**
     * Switches the agent's ronda on or reassembles it (the person does it from a screen, as the agent does with the
     * skill). The pane's `ronda` follows through `onDidChange`. A refusal is the answer, never thrown: `ronda-unavailable`
     * (the agent takes no channel) or `bad-request` (the interval or a text was refused; `message` is the sentence).
     */
    setRonda(slotId: string, change: RondaChange): Promise<RondaAnswer>
    /**
     * Switches the ronda off. A ronda with a stop criterion is not switched off without `force`: the answer is the refusal
     * `ronda-criterion` (as the CLI does), so the screen asks the person (the criterion is in `ronda.criterion`) and calls
     * again with `force`.
     */
    offRonda(slotId: string, opts?: { force?: boolean }): Promise<RondaAnswer>
  }
  /** The "Sessões" menu. */
  sessions: {
    /**
     * Tells the menu a session is worth keeping: the provider answers, for a slot id, what ties others to it ("dono de 2 mesas",
     * "membro de 1 canal") or undefined. The bulk close of the idle ones without a tab leaves such a session alone (and says
     * how many it spared); stopping it by hand asks first. Called when the menu draws: keep it cheap.
     */
    hold(provider: (slotId: string) => string | undefined): IDisposable
    /** Ended sessions with no tab, most recently ended first, at most `limit` (default and cap 50). Notes and previews are not here. */
    closed(limit?: number): readonly ClosedSession[]
    /** The list of `closed()` changed (a session ended, got a tab, or was forgotten). Event-driven: no timer behind it. */
    onDidChange(listener: () => void): IDisposable
    /** Reopens an ended session on a queue desk WITHOUT switching to it: the tab is born there and the session starts. False when it is not an ended tab-less session or the desk is unknown. */
    reopen(slotId: string, deskId: string): boolean
    /** The same on a new desk, created after the last one without switching to it. Returns the new desk's id (undefined: nothing reopened). */
    reopenInNewDesk(slotId: string): string | undefined
    /** "Esquecer": the tetherd forgets an ended session with no tab; it cannot be undone (the caller asks first). Resolves with the refusal's text, or undefined when done. */
    forget(slotId: string): Promise<string | undefined>
  }
  /**
   * The background processes tetherd keeps (tether proc): the core holds the live list, the extension draws it. Each act
   * is a request answered with tetherd's reply (a refusal is an `error` reply whose message is the text to show, never
   * thrown); the app sends no author, so tetherd records "você (pelo app)". `attach` watches a process' output, read only.
   */
  procs: {
    list(): readonly ProcState[]
    get(name: string): ProcState | undefined
    /** A process changed or went (`proc`, `proc-removed`), or the list was read again (a new connection to tetherd). */
    onDidChange(listener: (e: ProcsChange) => void): IDisposable
    start(name: string): Promise<Reply>
    /**
     * Registers a new process and starts it (`tether proc start <nome> … -- <comando…>`'s request). The values of
     * `recipe.env` go to tetherd in this request only: nothing in the app keeps, logs or shows them, and every process the
     * app holds (the list, the reply, `info`) carries the variables' names only.
     */
    create(name: string, recipe: ProcRecipe, opts?: ProcCreateOptions): Promise<Reply>
    /** The background process recipes the active extensions contribute (`contributes.procRecipes`), in declaration order. */
    recipes(): readonly ContributedProcRecipe[]
    /** An extension's recipes came or went. */
    onDidChangeRecipes(listener: () => void): IDisposable
    stop(name: string, opts?: ProcActOptions): Promise<Reply>
    restart(name: string, opts?: ProcActOptions): Promise<Reply>
    forget(name: string, opts?: ProcActOptions): Promise<Reply>
    /** Declares (or renews) the person's use: `duration` like '15m', `purpose` required. */
    use(name: string, duration: string, purpose: string): Promise<Reply>
    release(name: string): Promise<Reply>
    /** Someone looked: clears its attention. */
    seen(name: string): Promise<Reply>
    /** The process and its last events. */
    info(name: string): Promise<Reply>
    /** Who listens on each port (tether's processes or outside it) and the ports stopped processes declare. */
    ports(): Promise<Reply>
    /** Free and total memory of the machine tetherd runs on (`reply.memory`). */
    memory(): Promise<Reply>
    /** The lifecycle in numbers (`reply.resources`: running, stopped, in the person's reserve). */
    resources(): Promise<Reply>
    /** The person's reserve: the processes agents deleted (`reply.procs`, env names only). */
    reserved(): Promise<Reply>
    /** One process back from the reserve (stopped, on the board again). */
    restore(name: string): Promise<Reply>
    /** "Esvaziar agora": the reserve (all, or `names`) goes for good (`reply.names`: what went). */
    empty(names?: readonly string[]): Promise<Reply>
    /** The problems no agent solved alone (port conflict, low memory: src/daemon/proc-problems.ts), as tetherd last said. */
    problems(): readonly ProcProblem[]
    /** The person answers a problem: an option applied, or "Adiar 1 h" (`snooze`). `reply.problems`: the list after. */
    answerProblem(problem: string, act: { option?: string; snooze?: boolean }): Promise<Reply>
    attach(name: string, onData: (data: string) => void): Promise<ProcAttachment>
  }
  /** The profile editor. */
  profiles: {
    /** Adds a checkbox to the editor for AI-agent profiles; the value lives in `profile.extensions.<this id>.<key>`. */
    registerOption(option: ProfileOption): IDisposable
    /** The launch profiles (tetherd's profiles.json) the person sees, as the editor lists them: none of an agent whose extension is off. Env: only the variables' names. */
    list(): readonly ProfileView[]
    /** The list changed (a `profiles` event, a reload). */
    onDidChange(listener: () => void): IDisposable
    /**
     * Opens the core's profile editor (modal) without leaving the desk: on `id`, or blank for `'new'`; `duplicate` starts a
     * copy of `id` (named "(cópia)", not saved until the person saves). An unknown id opens on the first profile.
     */
    edit(id: string | 'new', opts?: { duplicate?: boolean }): void
  }
  chooser: {
    /** Resolves the manifest's chooser item `itemId` (`contributes.chooser.items`) once the person picks it. */
    resolve(itemId: string, fn: (cwd: string, destination?: ChooserDestination, spec?: { deskId?: string }) => Promise<ChoiceResolution>): IDisposable
    /** The destination choices of the item `itemId` (the chooser shows them while it is highlighted). */
    destinations(itemId: string, destinations: ChooserDestinations): IDisposable
    /** The rows of a type of the rail ('web', 'file', 'channel'); several sources of one type are listed in registration order. */
    source(scope: ChooserSourceScope, source: ChooserSource): IDisposable
  }
  /** The top bar's search box: rows an extension adds below the tabs. */
  search: {
    /** Groups are drawn in registration order, at most five rows each, in the order the source gave. */
    source(source: SearchSource): IDisposable
  }
  /**
   * The top bar's status icons (left of the connection icon). The manifest declares the icon (`contributes.status`); this
   * registers what it says. `register` returns the disposable with `update()`: call it when the title, badge, state or
   * popover content changed.
   */
  status: {
    register(item: StatusItem): StatusHandle
    /** Every icon the bar draws (any extension's), as data: title (its state in one sentence), state, badge. */
    items(): readonly StatusView[]
    /** An icon came, went or was updated. */
    onDidChange(listener: () => void): IDisposable
    /** Opens the icon's popover in the top bar, as a click does. False when the icon is not drawn. */
    show(id: string): boolean
  }
  /**
   * The extension's own system desks (`contributes.systemDesks`; a desk of another extension, or an undeclared id, throws).
   * The core mounts and shows the desk; what goes in it is the extension's: open a pane there with `panes.open` while it is
   * the visible desk (a `reference` pane of the desk also works), since `open` without a reference adds to the visible desk.
   */
  /**
   * Attention seals on panes (the same seal the terminals have: on the pane's tab and on its desk's pill, with the message in
   * their tooltips). Any pane may be warned, an agent's too; the extension owns only the seals it raised, and they go with it.
   * Normal: the seal goes out when the pane is seen. `sticky`: seeing it does not clear it, only `resolve()` (or dispose) does.
   * Clicking the seal tells `onDidActivate` of the seal's handle; with no listener, the core brings the pane forward.
   */
  attention: {
    raise(opts: AttentionRaise): AttentionHandle
  }
  /**
   * System toasts (the Windows notification). The extension decides whether to notify; the core shows it with the app's own
   * identity (the bell's temporary mute applies) and, on a click, brings the window back and tells the handler of the target's kind.
   */
  osToast: {
    show(req: { title: string; body: string; target: { kind: 'channel'; id: string; seq: number } }): void
    /** The handler of a kind of target: heard once the layout is restored, one listener of the app for all. `false` says the target is not known yet (tried again for a few seconds). */
    onOpen(kind: 'channel', handler: (target: { kind: 'channel'; id: string; seq: number }) => boolean | void): IDisposable
    /** One line in the app log about the toast's path (why a speech did not notify, what a click did). Cheap: one IPC per event, nothing at rest. */
    report(line: string): void
  }
  /** The extension's own pane pills (`contributes.panePills`; another id throws). */
  panePills: {
    /** Brings the pill's pane forward (opening it by the pill's command, with PANE_PILL_OPEN); already in front, goes back to where the person was. */
    toggle(id: string): void
  }
  systemDesks: {
    /** The badge on this system desk's pill (count, attention flag, tooltip); an empty badge or a zero count clears it. */
    setBadge(id: string, badge: Badge | undefined): void
    /** Enters the desk, or, when it is the visible one, goes back to the queue desk the person came from. */
    toggle(id: string): void
    /**
     * Adds a pane to this system desk without showing it: the desk is not entered, the pane does not become the active tab
     * (the first pane of an empty frame is its only tab). `reference` (a pane of the desk) puts it in that pane's group, at
     * `index` among its tabs; without one, in the desk's active frame, last.
     */
    addPane(id: string, options: AddPanelOptions, where?: { reference?: string; index?: number }): IDockviewPanel
    /**
     * What a frame of this desk shows when it has no pane, in place of the core's "Nenhum painel aberto": `draw` is called each
     * time an empty frame is drawn and returns its element. Released with the extension.
     */
    setEmptyState(id: string, draw: () => HTMLElement): IDisposable
    /** What the "+" of this desk's tab strip and Ctrl+N do here, in place of the generic empty pane (a desk that takes only its own panes). Released with the extension. */
    setNewTab(id: string, run: () => void): IDisposable
    /** Is it the visible desk now. */
    isActive(id: string): boolean
    /** A system desk was entered (`active: true`) or left (`false`); the listener is released with the extension. */
    onDidChangeActive(listener: (e: { id: string; active: boolean }) => void): IDisposable
  }
  /**
   * Native surfaces (the extension's main side creates them, TetherMain.surfaces; the id reaches the pane over the
   * extension's own channel). attach ties the surface to a pane's element: the core keeps the view on the element's
   * rectangle while the element is on screen (its desk is the visible one, its tab the active one, its drawer or pad open,
   * the window not minimized) and hides it otherwise, also on its own when the element is removed. Only the extension's
   * own surfaces can be attached. Dispose when the pane goes; the surface is never destroyed by it (a pane moved between
   * desks attaches the same surface to its new element). The binding reports the effective rectangle and scale (draw the
   * bands around it) and, with the shield on (Surface.setInputShield, main side), where the person tried to click.
   */
  surfaces: {
    attach(surfaceId: string, element: HTMLElement): SurfaceBinding
    /**
     * Freezes every shown surface (each swapped for a picture of itself, the page alive behind) until disposed: for an
     * overlay of the extension's own that is modal or that the person opened. Never for a passing notice or a tooltip (the
     * person may be typing in the page). Holds nest with the core's (palette, menus, dialogs, drawer, drags).
     */
    freezeWhile(reason: string): IDisposable
  }
  /** The side bars' pads. */
  pads: {
    /** What a pad of the manifest shows. */
    register(type: PadType): IDisposable
    /** Opens a pad on its side bar (a no-op when it is shown). */
    open(id: string): void
    /** The badge on this pad's icon in the side bar (count, attention flag, tooltip); an empty badge or a zero count clears it. */
    setBadge(id: string, badge: Badge | undefined): void
    /**
     * The view of a pad declared `frames: true`: a full Desk of frames (tabs, empty panes, "+", splits, any pane type)
     * that the core knows as a place panes live (found, moved, pruned, listed, focused like a desk's).
     */
    frames(host: PadHost): PadView
    /**
     * The panel pad's frames (one per focusable panel, holding panes of any kind), alive or loose (app/renderer/panel-frames.ts).
     * The core keeps them; the panel-pad-manager extension manages them. Keys: `<pad id>@<panel id>`.
     */
    panelFrames: {
      tree(): PanelFrameTree
      /** The frames may have changed (a pane opened or closed somewhere, an operation ran). */
      onDidChange(listener: () => void): IDisposable
      /**
       * A frame with content just became loose: its panel closed. `cause` is 'closed' when the person closed the panel
       * (its tab's ×, "Fechar painel…"), 'lost' when it went by itself (the slot was removed, the daemon forgot it).
       */
      onDidLoose(listener: (key: string, cause: LooseCause) => void): IDisposable
      /**
       * Whether a loose frame's panel can be brought back (its slot still exists in the tetherd: reopening resumes it),
       * with the words the manager shows either way.
       */
      revivable(key: string): { ok: boolean; reason: string }
      /** Brings a loose frame's panel back (the frame follows it, being its own). False when it cannot. */
      revive(key: string): boolean
      /** Closes frames; the snapshot brings them back (`restore`). */
      close(keys: readonly string[]): FrameSnapshot
      restore(snapshot: FrameSnapshot): void
      /** A live frame to the front: its panel comes forward and its pad opens. */
      show(key: string): void
      /**
       * Mounts a frame's view (built from its saved state when it never showed) so its panes are live panes: their menu,
       * drag (`panes.beginDrag`) and close work. A loose frame's owner stays closed. False when the key names no frame.
       */
      mount(key: string): boolean
    }
  }
  /**
   * The key table and the person's keybindings.json, which stay the core's (the dispatcher honours the file with the
   * shortcuts screen off). `fixedBindings` registers rows the screen lists but cannot change (an editor's own keys); the
   * rest is what the screen reads and edits.
   */
  keybindings: {
    fixedBindings(provider: () => FixedBinding[]): IDisposable
    /** Every fixed row: the native menu's, the pane's clipboard keys, and the extensions'. */
    fixed(): FixedBinding[]
    /** Every command (the editor's own actions left out) as the screen lists it. */
    commands(): KbCommandInfo[]
    /** The key table in force. */
    table(): KeyTable
    /** The screen changed the table: in force at once (the extension writes the file). */
    apply(bindings: Keybinding[]): void
    /** Back to the defaults: in force at once; returns the bindings to write. */
    defaults(): Keybinding[]
    /** The file as the core last read it. */
    file(): KeybindingsFileInfo
    /** The file was read again (at start, after every change on disk, our own write included). */
    onDidChangeFile(listener: () => void): IDisposable
  }
  /**
   * File operations other extensions must follow (VS Code's IWorkingCopyFileService.onDidRunWorkingCopyFileOperation; a name, secret-guard:allow): the
   * explorer announces a rename it made on disk, the editors whose file was at (or under) `from` move to the new path.
   */
  files: {
    didRename(from: string, to: string): void
    onDidRename(listener: (e: { from: string; to: string }) => void): IDisposable
  }
  shell: {
    /** True when the text went to the clipboard, false when it did not; never rejects. */
    writeClipboard(text: string): Promise<boolean>
    openPath(path: string): Promise<{ ok: true } | { ok: false; message: string }>
    openExternal(url: string): void
  }
  /** Test hooks: `window.__tether.ext.<id>.<name>` (and flat on `window.__tether` when the name is free). */
  test: { expose(name: string, value: unknown): void }
}

/** What a `PaneWorkSource` knows of one background command. A field that is wrong is left out, never guessed. */
export interface PaneWorkProgress {
  /** The command's id, as in the slot's `work`. */
  id: string
  /** The steps done (a whole number, 0 or more) of the ones declared (1 or more): both or neither. More done than declared shows as it is. */
  done?: number
  total?: number
  /** When its output last gave a sign (ISO). */
  signAt?: string
}

/** Who counts the steps of the background commands (`panes.registerWorkSource`). */
export interface PaneWorkSource {
  /** What is known now, one entry per command: a cheap read of memory, run whenever the tab of a slot with commands is read. */
  read(slotId: string): readonly PaneWorkProgress[]
  /** The pointer or the keyboard came to the tab of a slot with a command running: a good moment to fetch the last sign and tell it by `onDidChange`. */
  look?(slotId: string): void
  /** Calls `listener` with the slot whose answer changed: only its tab is read again, and drawn only if it looks different. */
  onDidChange(listener: (slotId: string) => void): IDisposable
}
