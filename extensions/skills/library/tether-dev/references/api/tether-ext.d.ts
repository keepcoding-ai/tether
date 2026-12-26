// Generated from the tether: never edit it. What an extension from outside gets: `ExtensionManifest` (manifest.json),
// `TetherUi` (the `activate` of renderer.js), `TetherMain` (main.js) and `TetherDaemon` (daemon.js), with every type they reach.
// Extension API 1.23 (manifest.json: "engines": { "tether": "^1.23" }), surface 55cafa01018715aa.
// In a .js that starts with `// @ts-check`: `/** @param {import('./tether-ext').TetherUi} ui */`.

// ---------- of the package dockview-core: only what an extension meets of it ----------

/** dockview's options of a new pane (the common ones). */
export interface AddPanelOptions {
  id: string
  /** The `component` and `tabComponent` its pane type declares. */
  component: string
  tabComponent?: string
  title?: string
  params?: Record<string, any>
  renderer?: 'onlyWhenVisible' | 'always'
  /** Added without coming to the front. */
  inactive?: boolean
  position?: { direction?: 'left' | 'right' | 'above' | 'below' | 'within'; referencePanel?: string | IDockviewPanel; index?: number }
}

/** A live pane as dockview holds it (the common members). */
export interface IDockviewPanel {
  readonly id: string
  readonly title: string | undefined
  readonly params: Record<string, any> | undefined
  readonly api: PanePanelApi
  setTitle(title: string): void
  [member: string]: any
}

/** The content of a pane: what `PaneType.create` answers. */
export interface IContentRenderer {
  readonly element: HTMLElement
  /** Called once, right after `create`: the pane's id is `parameters.api.id`. */
  init(parameters: PaneInitParameters): void
  onShow?(): void
  onHide?(): void
  update?(event: { params: Record<string, any> }): void
  layout?(width: number, height: number): void
  focus?(): void
  dispose?(): void
}

/** dockview's api of one pane (the common members). */
export interface PanePanelApi {
  readonly id: string
  readonly isActive: boolean
  readonly isVisible: boolean
  setTitle(title: string): void
  setActive(): void
  updateParameters(params: Record<string, any>): void
  close(): void
  [member: string]: any
}

/** What `IContentRenderer.init` gets (the common members). */
export interface PaneInitParameters {
  readonly title: string
  readonly params: Record<string, any>
  readonly api: PanePanelApi
  [member: string]: any
}

// ---------- of the package electron: only what an extension meets of it ----------

/** Electron's WebContents (the common members; the rest is in Electron's documentation). */
export interface WebContents {
  readonly id: number
  loadURL(url: string, options?: Record<string, any>): Promise<void>
  getURL(): string
  getTitle(): string
  isDestroyed(): boolean
  on(event: string, listener: (...args: any[]) => void): any
  once(event: string, listener: (...args: any[]) => void): any
  off(event: string, listener: (...args: any[]) => void): any
  executeJavaScript(code: string, userGesture?: boolean): Promise<any>
  [member: string]: any
}

/** Electron's BrowserWindow (the common members; the rest is in Electron's documentation). */
export interface BrowserWindow {
  readonly webContents: WebContents
  isDestroyed(): boolean
  isVisible(): boolean
  isFocused(): boolean
  show(): void
  focus(): void
  [member: string]: any
}

/** Electron's NativeImage (the common members; the rest is in Electron's documentation). */
export interface NativeImage {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toDataURL(): string
  toPNG(): Uint8Array
  [member: string]: any
}

// ---------- ExtensionManifest, Host, KeyScope and 13 more ----------

export type Host = 'renderer' | 'main' | 'daemon'

/** The keyboard scopes of the key table; the person's keybindings.json names them. */
export type KeyScope = 'window' | 'terminal' | 'note'

/** A command the extension contributes (VS Code `contributes.commands`); `activate` gives it its handler. Ids never change: keybindings.json names them. */
export interface CommandContribution {
  command: string
  title: string
  /** The palette's group (VS Code `category`). */
  category: string
  /** An icon name (`IconName`). */
  icon: string
  /**
   * When it can run (VS Code `enablement`/`when`): a context key expression over the core's keys — the active pane's
   * flags ('markdown.note', 'markdown.preview', 'keybindings.screen'), `focus` (terminal | editor | none), `pane`,
   * `paneType`, `desks`, `drawerOpen` — e.g. 'markdown.note', 'focus == editor', '!drawerOpen && pane'. Unavailable
   * commands are greyed out in the ≡ menu, hidden from the palette, and skipped by their chords.
   */
  when?: string
  /** An unavailable command's single key passes to the target instead of being swallowed. */
  keepKeyWhenUnavailable?: boolean
  /** A held key runs it once (a toggle: one press, one toggle). */
  ignoreRepeat?: boolean
  /** For an agent (English): when to use it, and what `input` means. */
  description?: string
  /**
   * The input an agent gives it, a JSON Schema object: it reaches the handler as `arg`, and what the handler returns goes back.
   * It names what the command acts on, so a run with it does not ask `when`; the handler throws for a target that does not exist.
   */
  input?: JsonSchema
  /**
   * What it acts on: `house`, nothing of a desk (a theme, a settings screen, a side bar); `desk`, the default, its target or what is
   * on the screen. A being runs one of `desk` only on what is its own, and has the ones of `house` only when it has the house.
   */
  scope?: 'desk' | 'house'
  /** The fields of `input` (or `arg`) that name a pane, a desk or another owned thing, and its kind: `{ pane: 'pane' }`. Declare every one. */
  targets?: Readonly<Record<string, string>>
  /** What running it changes for the whole house and who is affected (English): an agent is warned, and each of its runs is logged. */
  houseEffect?: string
  /** What an agent passes it may hold a password, a key or a token: neither its input, its result nor its error is told or logged. */
  secret?: true
}

/** A default keybinding (VS Code `contributes.keybindings`), in the key table's format: `ctrl` is the app modifier. */
export interface KeybindingContribution {
  key: string
  command: string
  where?: readonly KeyScope[]
  /** A Ctrl that stays Ctrl on the Mac. */
  literal?: boolean
}

/** An item of the ≡ menu (VS Code `contributes.menus`); the core fixes the order of the groups. */
export interface MenuItemContribution {
  command: string
  group: string
  order?: number
  label?: string
  icon?: string
  kind?: 'radio' | 'checkbox'
  /** A checkbox checked while this extension's boolean setting is on (VS Code's `toggled`). */
  toggled?: string
}

/**
 * How a feature reaches the remote app (phone, tablet), made of chats and items:
 *   'direct'   an agent of the terminal, seen there as a conversation ("Direto");
 *   'chat'     a room where agents and the person talk (channels, broadcast);
 *   'item'     content without geometry, shown there as an item (a note, an issue, a board, a preview);
 *   'pc-only'  stays on the PC: it needs the screen's geometry or is the PC's own (a raw shell, the browser, a settings screen).
 */
export type RemoteUse = 'direct' | 'chat' | 'item' | 'pc-only'

/** What reaches the remote app and is not a pane type (`contributes.remote`): an agent engine, a kind of room. */
export interface RemoteFeatureContribution {
  /** Unique within the extension. */
  id: string
  use: RemoteUse
  /** The name the remote app shows. */
  title: string
  /** An icon name (`IconName`); an unknown one draws the default. */
  icon?: string
}

/**
 * A pane type's identity in layout.json (VS Code `contributes.customEditors`: the view type is declared, the provider is
 * registered on activation). The core reads it even when the extension is off, so a saved pane of the type keeps its
 * place, id and params (a placeholder stands in) instead of being taken for a slot. Never renamed once released.
 */
export interface PaneTypeContribution {
  id: string
  /** The prefix of its pane ids ('note:' ⇒ 'note:…'). */
  idPrefix: string
  /** The dockview content and tab component names saved in layout.json. */
  component: string
  tabComponent: string
  // `owns`: a function, and manifest.json is data: the tether makes its own from the names above.
  // `optionsOf`: a function, and manifest.json is data: the tether makes its own from the names above.
  /** Lives only in a desk's main area: never in a pad or the drawer. Default: anywhere. */
  placement?: 'main-area'
  /** @deprecated use `placement: 'main-area'`. Still read from outside extensions: the registry normalizes it on register. */
  affinity?: 'desk'
  /** How its panes reach the remote app (RemoteUse). Required: a new type answers before it compiles. */
  remote: RemoteUse
  /**
   * The name of this type in the remote app's list of items or chats, in the plural as the person reads it ('Issues',
   * 'Notas'). Required when `remote` is 'item' or 'chat'; the tab's own title names one pane, this the kind.
   */
  remoteTitle?: string
  /** Its icon in the remote app: a Phosphor name in kebab-case (/^[a-z0-9][a-z0-9-]{0,63}$/). Required with `remoteTitle`. */
  remoteIcon?: string
  // `fileOfParams`: a function, and manifest.json is data: the tether makes its own from the names above.
}

/** A group of the chooser (the "Novo painel" list and the empty pane): a heading with its items. */
export interface ChooserGroupContribution {
  id: string
  label: string
  icon: string
}

/** An item of the chooser; `activate` resolves it into the pane to add (TetherUi.chooser). */
export interface ChooserItemContribution {
  /** The item's kind; its list id is `kind:<id>`. Unique across extensions. */
  id: string
  group: string
  name: string
  hint: string
  icon: string
  /** Aliases the search matches (folded, never shown). */
  keywords: readonly string[]
  /** What the open button says: "Criar <name>" or "Abrir <name>". */
  button: { verb: 'create' | 'open'; name: string }
}

/**
 * A pad ("prancheta") of a side bar (VS Code's `contributes.viewsContainers` entry): the strip draws its icon before
 * activation, so it is data; `activate` registers what it shows (TetherUi.pads.register). Its id names it in layout.json
 * (which side it was moved to, whether it is open, its state) and is never renamed once released.
 */
export interface PadContribution {
  /** Lowercase, dotted, prefixed by the extension id: 'frame-pads.desk'. */
  id: string
  title: string
  /** An icon name (`IconName`). */
  icon: string
  /** The side bar it lives on until the person moves it. */
  defaultSide: 'left' | 'right'
  /** 'global': one view and one state for the window; 'desk': one per desk, swapped with the desk; 'panel': one per focusable panel, swapped with the focus. */
  scope: 'global' | 'desk' | 'panel'
  /** Its state is a frames layout (frames → panes): the core prunes it and lists its panes. */
  frames?: boolean
  /** Order on its strip (lower first). */
  order?: number
}

/**
 * An icon of the top bar's status area (left of the connection icon): the core draws it from the manifest, `activate`
 * registers what it says and shows (TetherUi.status.register). Its id is never renamed once released.
 */
export interface StatusContribution {
  /** Lowercase, dotted, prefixed by the extension id: 'web-bridge.status'. */
  id: string
  /** An icon name (`IconName`). */
  icon: string
  /** Order on the bar (lower first, further from the connection icon). */
  order?: number
}

/**
 * A system desk ("mesa de sistema"): a complete desk outside the person's queue (no number, no rename, no reorder, not in
 * the cycle) with its own pill in the capsule, owned by the extension. The core knows nothing of what it holds. What the
 * desk holds is saved in layout.json `systemDesks` under `id` (so `id` is never renamed once released) and stays there,
 * unshown, while the extension is off; it comes back with the extension.
 */
export interface SystemDeskContribution {
  /** Lowercase, dotted, prefixed by the extension id: 'my-ext.main'. It is the key in layout.json, so it is unique across extensions by construction. */
  id: string
  /** The pill's label, and the palette group of the command that opens and leaves the desk. */
  title: string
  /** That command's title, for the article ("Abrir ou fechar a Regência"). Default: "Abrir ou fechar <title>". */
  toggleTitle?: string
  /** An icon name (`IconName`); an unknown one draws the default. */
  icon?: string
  /** A hue name of the desk palette; it tints the workbench line while the desk is shown. An unknown one draws the default hue. */
  color?: string
  /** The desk's main pane: the pill also brings it forward, and is lit only while it is the active pane. Without one, the pill is lit while the desk is visible. */
  pane?: string
}

/**
 * A pill in the capsule, beside the system desks', that goes to one pane wherever it lives. It is lit while that pane is the
 * active one; it goes away with the extension.
 */
export interface PanePillContribution {
  /** Lowercase, dotted, prefixed by the extension id: 'my-ext.board'. */
  id: string
  /** The pill's label. */
  title: string
  /** An icon name (`IconName`); an unknown one draws the default. */
  icon: string
  paneId: string
  /**
   * Opens the pane when it is not open: the pill, and the pill's toggle, run it with PANE_PILL_OPEN as its argument, and then
   * it only opens. Without that argument (the palette, a key) it may toggle the pill (TetherUi.panePills.toggle).
   */
  command: string
  /** The system desk whose pill it follows; with that desk not there (or none named), it goes last. */
  after?: string
}

/**
 * A background process recipe (`contributes.procRecipes`): data only, listed in the Processos pad's "Receitas"; the process exists
 * only after the person presses "Ligar" there. `command`, `args`, the values of `env` and `cwd` may hold two placeholders, filled at
 * that moment: `${port}` (a free port: `port` if nothing listens on it nor declares it, else the next free one) and `${home}` (the
 * tether's home). Any other `${…}` is refused, so a literal `${port}` cannot be written (no escape). Never a secret in `args` or `env`:
 * a token comes from the person's environment, which the process inherits from tetherd.
 */
export interface ProcRecipeContribution {
  /** Stable; the process' name in tetherd is `<extension id>-<id>` (lowercase, digits, `-`, `_`). */
  id: string
  /** The row's title ("OpenClaw Gateway"). */
  label: string
  /** One line: what the process is for (the card's description). */
  description?: string
  command: string
  args: readonly string[]
  env?: Readonly<Record<string, string>>
  /** Absolute after filling; default `${home}`. */
  cwd?: string
  /** The port `${port}` starts from; required when `${port}` is used. */
  port?: number
  /** The run's lease, asked at the start (`tether proc start --lease … --lease-reason …`): `duration` like '24h', a reason. */
  lease: { duration: string; reason: string }
}

export interface ExtensionManifest {
  /** Stable, lowercase, no dot: `note`, `quick-open`, `claude`. Prefixes IPC channels, settings and test hooks. */
  id: string
  /** Semver, bumped by hand in the commit that changes the extension. Informative. */
  version: string
  displayName: string
  description?: string
  /** The processes this extension has an entry in; the index test checks it against the files. */
  hosts: readonly Host[]
  /** Extensions that must activate first. */
  requires?: readonly string[]
  // `devOnly`: only the tether's own extensions.
  // `retired`: only the tether's own extensions.
  // `daemonWhen`: only the tether's own extensions.
  // `live`: only the tether's own extensions.
  /**
   * The version of the extension API it was made for: '^1.0' loads with the same major
   * and a minor that is not newer. Required of an extension from outside; the product's are built with the API.
   */
  engines?: { tether: string }
  /** What its author says it uses, and why, one short line each: shown to the person, never enforced. Required of an extension from outside. */
  access?: readonly string[]
  /** What the core needs before activation. */
  contributes?: {
    /** Pane types this extension registers: the layout knows they exist, even with the extension off. */
    paneTypes?: readonly PaneTypeContribution[]
    /** Settings (schema + default), stored in settings.json under `extensions.<id>.<key>`; read by every host it runs in. */
    settings?: Readonly<Record<string, SettingSchema>>
    commands?: readonly CommandContribution[]
    keybindings?: readonly KeybindingContribution[]
    menus?: { app?: readonly MenuItemContribution[] }
    chooser?: { groups: readonly ChooserGroupContribution[]; items: readonly ChooserItemContribution[] }
    // `migrations`: only the tether's own extensions.
    /** Pads of the side bars. */
    pads?: readonly PadContribution[]
    /** Icons of the top bar's status area. */
    status?: readonly StatusContribution[]
    /** System desks: complete desks outside the queue, with a pill in the capsule. */
    systemDesks?: readonly SystemDeskContribution[]
    /** Pills in the capsule that go to a pane. */
    panePills?: readonly PanePillContribution[]
    /** Background process recipes the person turns on from the Processos pad ("Receitas" → "Ligar"). */
    procRecipes?: readonly ProcRecipeContribution[]
    /** What reaches the remote app and is not a pane type: an agent engine declares 'direct', a kind of room 'chat'. */
    remote?: readonly RemoteFeatureContribution[]
  }
}

// ---------- TetherUi, ChooserSourceScope, LooseCause and 53 more ----------

/** The rail's types a source can fill. */
export type ChooserSourceScope = Exclude<ChooserScope, 'all' | 'profile' | 'note'>

/** Why a panel frame became loose: the person closed its panel, or the panel went by itself. */
export type LooseCause = 'closed' | 'lost'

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
   * A setting drawn in the row: a switch or a segmented choice. Moving it applies at once and leaves the menu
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

/** A line of plain text naming what the rows under it are about ("Dona: Ana · comanda 4 guias"); not an item, never pinned. */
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
  /** Docked only: the area the card may grow to ("Ampliar") and be dragged within, and what the host allows now. */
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
   * With `goLast`, the menu in blocks with a title: "O agente <agent>" (its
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
  /** An icon name (`IconName`). */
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
  /** An icon name (`IconName`); with a `label` it is not drawn (it may be ''). */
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
 * A line of the pane's header an extension owns ("Ana pela mesa · enviou pedido 14:02 ▾"): how the pane is, in the item's
 * hue. One per extension per pane. It stands in a terminal pane's status bar, after the core's marks, or, `pinned`, at the end
 * of any pane's tab strip; `panes.headItems` reads it for any pane (a view that lists panes shows the same line).
 */
export interface PaneHeadItem {
  /** An icon name (`IconName`) (an unknown name draws none). */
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
 * and icon (without the id and the built-in flags). Editing the emblem changes every pane that wears it.
 */
export interface PaneEmblem {
  name: string
  /** A hue name of the palette (HueName). */
  color: HueName
  /** A Phosphor icon name of the emblem catalog. */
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
   * The state of the agent the row stands for. Drawn at the row's RIGHT end: a coloured dot, the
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
  /** The product's identity: name, slug, appId, accent, icon. */
  readonly brand: Brand
  /** The pieces of the app's own interface: icons, the action bar, the select. */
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
     * Adds and removes labels of a pane by name: the catalog in layout.json and the pane's ids (its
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
     */
    slot(spec: { deskId: string; kind: string; cwd: string; profileId?: string; name?: string; front?: boolean; ext?: SlotExt }): Promise<CreateResult | { error: string }>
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
   * across reconnections. The core puts the extension's id on both.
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
    registerCommand(id: string, run: (source?: RunSource, arg?: unknown) => unknown): IDisposable
    /** Every registered command id. */
    ids(): string[]
    /**
     * Runs a command by id (a menu item calling another extension's command); 'unknown' when none is registered. 'ran' says it
     * started: a box it opened may still be on screen, and a later failure goes to the console. `arg` reaches
     * the handler as is (a command run without one, from the palette or a chord, asks for what it needs itself).
     */
    run(id: string, arg?: unknown): Promise<'ran' | 'unknown' | 'unavailable'>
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
    /** An item of the ≡ menu; the core fixes the group order. */
    app(item: MenuItem<CommandContext>): IDisposable
    /**
     * A floating context menu at page coordinates. `opener` is the button that opened it: it reads aria-expanded while the menu
     * is up and gets the focus back when it closes. Rows may include headings (the select button's groups).
     * `menu`: the menu's surface, whose marks the person's menu state holds (default: the extension's `context`).
     */
    context(x: number, y: number, entries: readonly ContextMenuRow[], opener?: HTMLElement, menu?: ContextMenuSurface): void
  }
  /** The app's links: one opener and one right-click menu for every surface. */
  links: {
    /**
     * Follows a link the way Ctrl+click does; `how` asks another way: `peek` / `view` (the small / large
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
     * returned: each is swapped in place.
     */
    linkify(text: string, opts?: LinkifyOptions): DocumentFragment
    /**
     * An extension draws a rich bit in every text to read, in place of a bare token or link (the issues' quote of `issue#12`):
     * `linkify` asks the providers first, and so do a channel's speech and the corner card.
     */
    provideBits(provider: LinkBitProvider): IDisposable
    /** The places of the extensions' bits in a plain text (for a surface that draws its text itself, a channel's speech). */
    findBits(text: string): ReadonlyArray<{ start: number; end: number }>
    /** The first provider that claims `token` draws it into `slot`; false when none does. */
    drawBit(token: string, slot: HTMLElement): boolean
    /**
     * An extension declares how a kind of target it serves (an effort, `e_…`) opens, previews and reads: the core's opener,
     * menu and link element then serve it. With nothing registered such a link is plain text (an issue's, followed from the OS or a
     * terminal, says the extension is off). A handler that offers `pane` + `reveal` does not place anything: the core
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
   * The one way to tell the person about a passing event ("1 guia fechada · Desfazer"): a notice of the corner card, with the text, at most one action, and it goes away on its own (`ms`, 8000 by default; its time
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
  /** The command palette (Ctrl+Shift+P): extensions add the mode of text without `>`. */
  palette: {
    /** What the box shows for text without `>` (one extension at a time; the last registered wins). */
    registerMode(provider: PaletteModeProvider): IDisposable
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
    // `register`: it describes an agent engine, which only the tether's own extensions register.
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
    /** The problems no agent solved alone (port conflict, low memory), as tetherd last said. */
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
     * The panel pad's frames (one per focusable panel, holding panes of any kind), alive or loose.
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

// ---------- TetherMain, ExtSettings, ExtState and 6 more ----------

/** One extension's settings (`extensions.<id>.<key>` of settings.json), normalized by its manifest's schema. */
export interface ExtSettings {
  get<T extends SettingValue>(key: string): T | undefined
  set(key: string, value: SettingValue): void
  /** Whether settings.json holds a valid value for the key (the person's choice), not the schema's default. */
  isSet(key: string): boolean
  onChange(key: string, listener: (value: SettingValue) => void): IDisposable
}

/**
 * VS Code's Memento (ExtensionContext.globalState): what an extension remembers that is not a setting (no schema, any
 * JSON). Stored in settings.json under `extensionState.<id>.<key>`, written at once.
 */
export interface ExtState {
  get<T>(key: string): T | undefined
  update(key: string, value: unknown): void
}

/** One attempt of the person on a surface's input shield, in window coordinates (DIP of the window's content area). */
export interface SurfaceShieldInput {
  kind: 'down' | 'move' | 'wheel' | 'key'
  x: number
  y: number
  button?: number
  deltaX?: number
  deltaY?: number
  key?: string
  code?: string
}

/** Where a surface is and how it is drawn. */
export interface SurfaceState {
  id: string
  visibility: Visibility
  /** The rectangle last asked by setRect (window coordinates), if any. */
  rect: Rect | undefined
  /** Where the view is when shown: the page fitted and centred in `rect` (equal to `rect` without a page size). */
  effective: Rect | undefined
  /** Page px → view px. Under a fixed page size, CDP input coordinates in page px must be multiplied by it (always 1 when automatic). */
  scale: number
  /** The page size in force: fixed, the owner's; automatic, the rectangle's while on screen and the last one while hidden. */
  pageSize: Size | undefined
  /** The page follows the rectangle it is shown in (SurfaceOptions.autoSize, setPageSize('auto')). */
  autoSize: boolean
  shield: boolean
  destroyed: boolean
}

/**
 * The surface's debugger, shared by the core and its owner (Electron has one debugger per webContents). The core attaches it
 * at creation and keeps the emulation methods to itself while a page size is set (`send` rejects them).
 */
export interface SurfaceDebugger {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>
  onMessage(listener: (method: string, params: unknown, sessionId: string | undefined) => void): IDisposable
  onDetach(listener: (reason: string) => void): IDisposable
}

/** A native view (WebContentsView) over the app's interface, owned by the extension that created it. */
export interface Surface {
  readonly id: string
  /** The page's webContents: navigation, events (`debugger` goes through `surface.debugger`, never webContents.debugger). */
  readonly webContents: WebContents
  readonly debugger: SurfaceDebugger
  state(): SurfaceState
  /** The rectangle the surface takes when shown, in window px; with a page size the view is the page fitted in it (never enlarged). */
  setRect(rect: Rect): Promise<SurfaceState>
  /** hidden ↔ shown ↔ parked, without recreating the view (shown needs a rect; parked only from shown). Showing raises it. */
  setVisibility(visibility: Visibility): Promise<SurfaceState>
  /** Fixed page size (emulated), 'auto' for the page to follow the rectangle again (SurfaceOptions.autoSize; hidden, it takes the last automatic size), or null for none. */
  setPageSize(size: Size | 'auto' | null): Promise<SurfaceState>
  /** Clears and re-sends the page-size override (re-sending the same one is ignored): after a clipped screenshot, or when a debugger client of the owner leaves. */
  reapplyEmulation(): Promise<void>
  /** Puts the surface (and its shield) above every other surface. */
  raise(): void
  /** The transparent view over the shown surface that takes the person's input: on keeps keyboard focus on the interface; off hides it and focuses the page. */
  setInputShield(on: boolean): Promise<void>
  /** The keyboard back on the app's interface (a shortcut typed in the page that the interface answers); a no-op once destroyed. */
  focusInterface(): void
  onShieldInput(listener: (input: SurfaceShieldInput) => void): IDisposable
  /** The current image of the page (works hidden, shown and parked). */
  capture(): Promise<NativeImage>
  /**
   * Runs `fn` with the page drawing frames even while hidden (a hidden surface draws none on its own, so a debugger
   * `Page.captureScreenshot` there never answers). Nothing moves on screen; shown and parked surfaces draw anyway.
   */
  whileDrawing<T>(fn: () => Promise<T>): Promise<T>
  /** Closes the page and lets everything go; also happens when the window closes. */
  destroy(): void
  onDidDestroy(listener: () => void): IDisposable
}

export interface SurfaceOptions {
  /** Owner's preferences: partition or session, and a few harmless switches; Node, sandbox, isolation, preload are locked. */
  webPreferences?: Record<string, unknown>
  /** Fixed page size, emulated through the debugger (the page always sees it, whatever the rectangle). With `autoSize`, the size before the surface is first on screen. */
  pageSize?: Size
  /**
   * The page follows the rectangle, as a browser window's page follows the window: on screen it is the rectangle at scale 1;
   * out of sight it keeps the last size it had on screen (`pageSize` until the first time). `setPageSize` with a size fixes it.
   */
  autoSize?: boolean
}

/** The extension's surfaces: only its own are reachable. */
export interface ExtSurfaces {
  /** A new surface on the current window, hidden. Rejects when there is no window or the preferences are refused. */
  create(options?: SurfaceOptions): Promise<Surface>
  get(id: string): Surface | undefined
  list(): Surface[]
  /**
   * The extension's surfaces live in a process of its own (the browser's): the window's panel messages about them (place,
   * release, capture, freeze) go to `bridge` instead of this process's surfaces. Absent where surfaces are unavailable.
   */
  forwardTo?(bridge: RemoteSurfaceBridge): IDisposable
}

export interface TetherMain {
  readonly id: string
  /** The product's identity. */
  readonly brand: Brand
  /** TETHER_HOME. */
  readonly home: string
  /** The person's own configuration folder (settings.json, keybindings.json, sync/). */
  readonly userDir: string
  /** The folder of the app's own built files (workers, assets). */
  readonly dist: string
  /** The folder of an extension from outside, as installed (its files, read-only); absent in the product's own. */
  readonly folder?: string
  /** The extension's channels, typed by its channel map. */
  ipc<C extends ChannelMap>(): MainIpc<C>
  settings: ExtSettings
  state: ExtState
  /**
   * The app window's `<webview>` guests: `guard` installs on every window created from now on (before it loads). With
   * no guard registered the core refuses every webview.
   */
  webviews: { guard(install: (host: WebContents) => void): IDisposable }
  window: { current(): BrowserWindow | undefined }
  /** Native views over the interface. */
  surfaces: ExtSurfaces
  /**
   * The window's AI agents (never plain shells), from the daemon's slot states: `slotId` is the daemon's id, the key shared
   * with the renderer (`TetherUi.agents`). No layout here (desk, drawer, pane): that is the renderer's. `onDidExit` fires when
   * a live agent stops (its process ended, the slot was removed, or the daemon connection was lost).
   */
  agents: MainAgents
  /**
   * What reaches the system tray beyond the terminals' own attention: a line in the tray menu, the attention dot on its icon and
   * the count in its tooltip, for as long as the notice stands. `slotId` is the agent whose pane a click opens. The extension owns
   * only the notices it raised (they go with it).
   */
  notices: MainNotices
  /**
   * This extension's data on desks and panes: a mirror of tetherd's store (the truth), the same as the renderer's
   * TetherUi.objects. The Browser's main side runs in a child process with a TetherMain of its own that does not relay it yet: there it reads empty and refuses writes.
   */
  objects: ExtObjects
  /**
   * The extension's daemon half, over main's own connection to tetherd: it works while the app sits in the tray, window or no window. The Browser's child process has none (inert).
   */
  daemon: MainDaemon
  /**
   * The desk the person is on in the window, with its colour: undefined until the window has told main. A listener runs when the
   * active desk changes (switched, renamed or recoloured); its subscription goes with the extension. The Browser's child process
   * has none (inert: nothing active, nothing changes).
   */
  desks: ExtDesks
  /** A system notification through the app's one door (icon, the bell's mute, none in e2e windows); a click opens the window. */
  toast(title: string, body: string): void
  /** The operating system's file shell. `trash` moves a file or folder to the system's trash (Electron's shell.trashItem); it rejects when it cannot. */
  shell: { trash(path: string): Promise<void> }
  /** A line in tether-app.log, prefixed with the extension's id. */
  log(msg: string): void
}

// ---------- TetherDaemon, SlotEventKind, DaemonIo and 6 more ----------

/**
 * `removed`: the slot was forgotten (its pane closed for good); after it no event of that slot comes. `changed`: the text
 * the pane's tab shows (the slot's name, else its session title, else its folder)
 * changed, live (a rename, a title the agent set); an agent slot only.
 */
export type SlotEventKind = 'spawned' | 'exited' | 'bound' | 'removed' | 'changed'

/**
 * The disk, as an extension may touch it (`api.io`): every call is asynchronous and, inside tetherd, runs on the executor's
 * worker, in order (one FIFO lane). Reads that find nothing reject with `code: 'ENOENT'`; `tryReadText` answers undefined.
 * `writeTextAtomic` creates the parent folders and writes temp + rename with owner-only mode.
 */
export interface DaemonIo {
  readText(path: string): Promise<string>
  tryReadText(path: string): Promise<string | undefined>
  writeTextAtomic(path: string, text: string): Promise<void>
  readBytes(path: string): Promise<Uint8Array>
  /**
   * `writeTextAtomic` for bytes; a file that already holds them is left alone, and it answers false. For a file that others write too,
   * `options.was` is what you last read from it (`null`: there was none): if it holds anything else, looked at again right before
   * the change, nothing is written and it rejects with `code: 'changed'`. Without `options` the file is replaced whatever it holds.
   */
  writeBytes(path: string, bytes: Uint8Array, options?: { was: Uint8Array | null }): Promise<boolean>
  appendText(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  /** Recursive and forgiving: a missing path is not an error. */
  rm(path: string): Promise<void>
  mkdirp(path: string): Promise<void>
  stat(path: string): Promise<{ size: number; mtimeMs: number; isFile: boolean; isDirectory: boolean }>
  readdir(path: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>>
  exists(path: string): Promise<boolean>
}

/**
 * The extension's folder in the synced area (`api.synced`): what is written here follows the person to her other machines once
 * she connects the sync, and is a plain local folder until then. Files travel byte for byte; two machines that change different
 * files keep both changes, and the same file changed on both is always a conflict, wherever in it each one wrote (nothing is joined
 * by lines): keep one thing per file. Paths are relative to the folder and use '/'. Each name has lower-case
 * letters, digits, `-`, `_` and `.`, does not start or end with a dot nor end in `.tmp`, and is not a name Windows reserves; any
 * other path rejects with `code: 'invalid-path'`. Writes of one extension run in the order they were called.
 * Never put a password, key or token here: the remote keeps every version.
 *
 * With the sync connected, what you write goes out by itself, about half a minute after the last write, while the app is open;
 * you ask for nothing. What comes from the other machines is told by `onDidChange`. When two machines changed the same file,
 * the version already on the remote stays in the folder and the other one goes to a trash folder on the machine that lost,
 * where nothing deletes it. Only that machine knows of it, and only you can tell the person: ask `conflicts` when you start and
 * after each `onDidChange`, show her the version of `readLost` beside the file, write the one she chooses (with `was`), and
 * `settle`. She sees both and chooses; none disappears without her knowing.
 *
 * To reserve something among the person's machines (a block of numbers, say), make each thing a file that only one can hold:
 * 1. write the claim, `write('blocks/7.json', JSON.stringify({ machine: await machine(), v: 1 }), { was: null })`; `changed` means it is
 *    taken: try the next one;
 * 2. wait for `onDidSend`, and look also when you start: the notice may be missed;
 * 3. read the file again. It still has your `machine()` and `isSent` says true: it is yours, for good. It has another machine's:
 *    try the next one. Otherwise keep waiting, and do not use it yet.
 * A claim that lost is a conflict too (`conflicts`): there is nothing to ask the person, `settle` it yourself.
 * With `connected()` false there is no one to wait for. What was taken that way may still be lost when the person connects: from
 * then on it is yours only by step 3.
 */
export interface DaemonSynced {
  /** Rejects with `code: 'ENOENT'` when the file does not exist; so does `readBytes`. */
  readText(path: string): Promise<string>
  tryReadText(path: string): Promise<string | undefined>
  readBytes(path: string): Promise<Uint8Array>
  /** The entries of a folder, sorted by name; `''` is the extension's own folder. Empty when the folder does not exist. */
  readdir(path: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>>
  /**
   * Every file under a folder (`''` or nothing: all of yours), in its subfolders too, sorted by path; the paths are relative to your
   * own folder. Empty when the folder does not exist. One trip to the disk whatever the number of files: when you start, compare it
   * with an index you keep on this machine and read only what differs.
   */
  list(dir?: string): Promise<SyncedFile[]>
  /** Whether there is a file (or a folder) at the path. */
  exists(path: string): Promise<boolean>
  /**
   * Writes the whole file, creating its folders: a reader sees the old file or the new one, never half. A file that already
   * holds these bytes is left alone, and `changed` is false.
   *
   * `options.was` protects what another machine wrote: pass what you last read from the file (or last wrote to it), `null` when
   * there was no file. If the file holds anything else now, nothing is written and the promise rejects with `code: 'changed'`:
   * read it again, redo your change over it, and write. Without `options` the file is replaced whatever it holds. Use it for
   * every file you keep in memory: the sync may change one a moment before `onDidChange` tells you.
   *
   * Over 95 MB it rejects with `code: 'too-big'` and writes nothing: the remote may refuse such a file, and with it everything else.
   */
  write(path: string, data: string | Uint8Array, options?: SyncedWriteOptions): Promise<{ changed: boolean }>
  /**
   * Creates many files in one call, faster than one `write` each: a new thing with its parts, or a migration. All but the last are
   * written several at a time, in no order; the last of the order you give only after every other one is in its place. So put last
   * the file that says the thing is whole (`registro.json`), and nobody sees it without its parts.
   *
   * It only creates. A file that already holds the same bytes is left alone and comes in `there`; one that holds anything else
   * rejects with `code: 'changed'` and `paths`, the files it is about. Every path, content and size (95 MB, `too-big`) is checked,
   * and what exists compared, before anything is written; a path given twice is a `TypeError`.
   *
   * A failure midway (the disk, or a file that came meanwhile) leaves whole files only, never the last one: the error has `written`,
   * the files made until then, and `paths`, where it stopped. Calling again with the same files finishes it.
   */
  writeNew(files: Iterable<readonly [path: string, data: string | Uint8Array]>): Promise<SyncedNewFiles>
  /**
   * Adds one line to a file that only grows (one file per machine). `line` is one complete line without its line break. A line
   * an earlier crash cut short stays in the file, closed, above the new one: a reader skips a line it cannot parse. A file that would
   * pass 95 MB is left as it is, and it rejects with `code: 'too-big'`.
   */
  appendLine(path: string, line: string): Promise<void>
  /** Removes a file, or a folder with all it holds. A missing path is not an error. */
  rm(path: string): Promise<void>
  /**
   * Runs `listener` after a sync changed files of this extension's folder: read the ones it names again. Only what came from
   * another machine is told, never your own writes. It is called at least once per change: the same path may come again, also when
   * the file did not change since. What arrived while tetherd was not running may not be told: compare your folder (`list`) when you start.
   * Writing from the listener is a change like any other and is sent; to answer every arrival with a write would keep two
   * machines writing to each other.
   */
  onDidChange(listener: (e: SyncedChange) => void): IDisposable
  /** The random id of this machine, always the same one: made once, kept on this machine, never sent by the sync itself. */
  machine(): Promise<string>
  /** Whether the person connected the sync on this machine. */
  connected(): Promise<boolean>
  /**
   * Whether the remote has this file exactly as it is here now, by what this machine last sent or received (it does not go to the
   * network). False when the sync is not connected, when there is no such file, when it was never sent, and when it changed since.
   * It is right after a restart too. Each call asks git: call it when you need to know, not in a loop.
   */
  isSent(path: string): Promise<boolean>
  /**
   * Runs `listener` after a sync that ended with nothing left to send, whether it sent something or not. It does not say what was
   * sent: ask `isSent`. The notice may be missed (tetherd was not running), so ask when you start too.
   */
  onDidSend(listener: () => void): IDisposable
  /**
   * The versions of this extension's files that lost a conflict on this machine and are not settled, oldest first. The same file
   * may have more than one. Read from the disk at each call, so it is right after a restart: call it when you start and after each
   * `onDidChange` (which names the files where two machines collided), not in a loop. A version equal to what the file holds now is
   * not listed. The file may not exist: the other machine removed it while this one changed it.
   */
  conflicts(): Promise<SyncedConflict[]>
  /** The whole content of a version that lost, settled or not. Rejects with `code: 'ENOENT'` when there is none with this id. */
  readLost(id: string): Promise<Uint8Array>
  /**
   * The person decided about this version, or a rule of yours did: `conflicts` does not list it again on this machine. It writes
   * nothing in the folder: write the version she chose first, and settle also when she keeps the one that is there. The lost version
   * is not deleted. Settling twice, or an id that is not there, is not an error.
   */
  settle(id: string): Promise<void>
}

/** A file of the extension's folder, as `list` finds it. */
export interface SyncedFile {
  /** Relative to the extension's folder, as the other calls take it. */
  path: string
  size: number
  /**
   * When the file was written on this machine, by its clock: another machine has another date for the same content. One that is not
   * the date you kept says "read it again", and nothing more.
   */
  mtimeMs: number
}

/** What `writeNew` did, each in the order given. */
export interface SyncedNewFiles {
  written: string[]
  /** The ones that were already there, with the same bytes. */
  there: string[]
}

/** A version of a file that lost to another machine's. */
export interface SyncedConflict {
  /** Names this version for `readLost` and `settle`; its form may change, so take nothing from it. */
  id: string
  /** The file, relative to the folder, as the other calls take it. */
  path: string
  /** When it lost: ISO, UTC, by this machine's clock. */
  at: string
}

/** What a sync changed in the extension's synced folder. */
export interface SyncedChange {
  /**
   * The files that were added, changed or removed (one that is gone does not exist any more), and those where two machines
   * collided; relative to the folder, as the other calls take them. Absent when there are too many to list (over 500, as on the
   * first sync of a new machine) or when the sync was interrupted and cannot tell: read the whole folder again.
   */
  paths?: string[]
}

export interface SyncedWriteOptions {
  /** The content the file must still have for the write to happen: a text (compared as UTF-8) or bytes; `null` for no file. */
  was: string | Uint8Array | null
}

/**
 * The door services (the agent door) are part of it: `slots`, `desks`, `verbs`, `delivery`, `attention`, `objects`.
 * Only the tetherd that owns the pipe has them live; elsewhere registering works and acting rejects with `door-unavailable`.
 */
export interface TetherDaemon extends DoorApi {
  /** The extension's id (manifest.id). */
  readonly id: string
  /** The product's identity. */
  readonly brand: Brand
  /** TETHER_HOME. */
  readonly home: string
  agents: {
    // `register`: only the tether's own extensions.
    /** The contribution registered under `name` (any extension's), undefined for 'shell' or an unknown agent. */
    get(name: string): AgentContribution | undefined
    /**
     * The name to show for an agent slot id: its current name when it exists, else the last name seen, else the id itself. Synchronous and cheap: memory only.
     */
    nameOf(slotId: string): string
  }
  /**
   * Runs `listener` once tetherd owns its pipe and pid file (after every extension activated): the place for side effects
   * such as files written at startup or a helper process warmed up. The loser of a pipe race never gets here, and the
   * CLI and Electron main (which activate the daemon extensions only to read their agents and checks) never fire it.
   * A listener registered after the start runs at once.
   */
  onStarted(listener: () => void): IDisposable
  /**
   * Rewrites every launch plan (agents and shells), in registration order. The web-bridge extension adds its --mcp-config to every
   * agent. `state` is the slot as the app sees it at that launch (its tab's text, a resumed session's title).
   * A middleware may return a promise: the next one waits for it. One that takes longer than the host's ceiling (10 s) is
   * logged and skipped (the launch goes on with the plan it was given).
   */
  launch: { use(mw: (plan: LaunchPlan, slot: SlotMeta, state?: SlotState) => LaunchPlan | Promise<LaunchPlan>): IDisposable }
  // `doctor`: only the tether's own extensions.
  // `traces`: only the tether's own extensions.
  /** Which extensions are active in this host right now (read live, at call time: one that activates later answers true from then on). */
  extensions: {
    isActive(id: string): boolean
    /**
     * What reaches the remote app from the manifests of the extensions the person has on, fixed
     * when tetherd activated its extensions. Memory only. The remote extension hands it to its portal (the pocket app).
     */
    remoteCatalog(): readonly RemoteCatalogEntry[]
  }
  /** Reads a key of <home>/settings.json (undefined when absent or unreadable). */
  settings: {
    get<T>(key: string): T | undefined
    /**
     * Runs `listener` after settings.json came to say something else, whoever wrote it: the settings page, the sync, a text editor.
     * It is about every setting, yours or not: read yours again with `get` and compare with what you had. Settings written again
     * with the same values are not told. Since API 1.23.
     */
    onDidChange(listener: () => void): IDisposable
  }
  /** The launch profiles (<home>/profiles.json, re-read when it changes on disk). */
  profiles: {
    get(id: string): Profile | undefined
    /** The launch profile marked default for an engine (what opening a pane of that engine from the app uses). */
    defaultFor(agent: string): Profile | undefined
    /** Every launch profile, in the file's order. */
    list(): Profile[]
  }
  /** The disk facade: the only way a daemon extension reads or writes files. */
  io: DaemonIo
  /** The extension's folder that travels between the person's machines. */
  synced: DaemonSynced
  /** tetherd.log, prefixed with the extension's id. */
  log(msg: string): void
  onSlot(listener: (ev: { kind: SlotEventKind; slot: SlotState }) => void): IDisposable
  /**
   * The context of the agent slots: synchronous, memory only, never touches the disk. Only the
   * tetherd that owns the pipe has it live; elsewhere it knows no slot.
   */
  context: ContextQuery
}

// ---------- SchemaCommon, SettingSchema, SettingValue ----------

/** What every property carries besides its type (VS Code's IConfigurationPropertySchema): the page's texts and place. */
export interface SchemaCommon {
  title: string
  /** A sentence under the title on the settings page. */
  description?: string
  /** The page's group inside the node (VS Code's category); the node's title when absent. */
  section?: string
  /** Order inside the node (lower first, VS Code's `order`); unordered properties follow by key. */
  order?: number
  /** It can hold a password, a key or a token: no agent is told its value, only whether it is filled. */
  secret?: true
  /** What changing it changes for the whole house and who is affected (English): an agent is warned, and each of its runs is logged. */
  houseEffect?: string
}

export type SettingSchema =
  | ({ type: 'boolean'; default: boolean } & SchemaCommon)
  | ({
    type: 'string'; default: string; enum?: readonly string[]; enumLabels?: readonly string[]
    /** A setting that used to be a boolean: what a stored `true` / `false` reads as now (a value of `enum`). */
    fromBoolean?: { true: string; false: string }
  } & SchemaCommon)
  | ({ type: 'number' | 'integer'; default: number; min?: number; max?: number } & SchemaCommon)

export type SettingValue = boolean | string | number

// ---------- Brand ----------

export interface Brand {
  /** The name people read ("Tether"). */
  readonly name: string
  /** The Bridge product's name as the brand file states it ("Tether Bridge"): the extension's name in the browser. */
  readonly product: string
  /** Lowercase, safe in file names, MCP server names and CLI commands. */
  readonly slug: string
  /** The OS application id (taskbar grouping on Windows, CFBundleIdentifier on macOS). */
  readonly appId: string
  /** The brand colour: the dark theme's `--accent`. */
  readonly accent: string
  /** A square monogram, 24x24 viewBox, `currentColor`. */
  readonly icon: string
}

// ---------- KitBarOptions, KitBar, UiKit ----------

/** An action bar of an extension: its rows, and the name of the menu they are. */
export interface KitBarOptions {
  /**
   * The bar's name inside the extension ('card', 'task'), lowercase: what the person pins, hides or moves there is kept under it, so it
   * is never renamed once released. Bars that show the same actions (one per card) share it.
   */
  menu: string
  /** The plain Portuguese name the quick-actions screen lists the bar by. Default: the extension's name and "menu". */
  menuLabel?: string
  /** aria-label of the toolbar ("Ações da tarefa"). */
  label: string
  /** Title and aria-label of the "⋮". Default: "Mais ações". */
  moreLabel?: string
  /**
   * The whole menu of the "⋮" as rows, each with its `id`; the bar shows as buttons the ones with a `pin`, until the person chooses
   * hers. Read again on every refresh().
   */
  entries(): ContextMenuEntry[]
  /** The bar of a pane: `() => ui.panes.tabMenuEntries(paneId)`, so the "⋮" has the tab menu's rows too. Absent in a pad. */
  tabRows?(): readonly ContextMenuEntry[]
}

export interface KitBar {
  readonly element: HTMLElement
  /** Reads the rows and draws the bar again, now. */
  refresh(): void
  /** The rows changed: draws again now when the bar is in view, else when it is next seen. */
  changed(): void
  dispose(): void
}

/**
 * The pieces of the tether's own interface, the same its extensions use: a pad, a pane, a bar or a menu made with them looks and
 * behaves as the app's. Their classes are the app's and work anywhere in the window; an extension's style.css may use the app's
 * colours and spacing (`var(--bg)`, `var(--fg)`, `var(--fg-dim)`, `var(--accent)`, `var(--border)`, `var(--gap)`, `var(--ui)`...).
 */
export interface UiKit {
  /** A new <svg> of an icon of the app: 1em square, in the colour of the text around it. An unknown name draws a question mark. */
  icon(name: IconName, className?: string): SVGSVGElement
  /** Puts the icon in the place of what `host` holds; the same name twice touches nothing. */
  setIcon(host: HTMLElement, name: IconName): void
  /**
   * A bar of actions with the "⋮" that opens all of them, which the person customizes as any other of the app. Put `element` in the
   * page, call `changed()` when the rows change and `dispose()` when the bar goes.
   */
  actionBar(options: KitBarOptions): KitBar
  /** The app's select, the one to use in the place of <select>. Put `element` in the page. */
  select(init: SelectInit): SelectButton
  /**
   * For a pane whose type declares `work: 'content'`, so closing or moving it never loses what was typed: its content answers as a
   * `PaneWork`, and one made of several parts (two forms, a list of drafts) answers with the sum of theirs.
   */
  sumWork(parts: () => readonly WorkPart[]): PaneWork
  /** What `activate` returns, or a view keeps, made of a function that undoes something; it runs once. */
  disposable(undo: () => void): IDisposable
}

// ---------- SavedPane, PaneLayout, ClosedEntry, PaneType ----------

/** What a pane is in layout.json: its id, title and params (a live dockview panel has the same fields). */
export interface SavedPane {
  id: string
  title?: string | undefined
  params?: Record<string, unknown> | undefined
}

export interface PaneLayout {
  /** The type's id ('terminal', 'note', 'md-preview'…). */
  id: string
  /** The prefix of its pane ids ('note:' ⇒ 'note:…'); '' = the fallback type (the terminal: its id is the slot id). */
  idPrefix: string
  /** The dockview content component name (saved in layout.json). */
  component: string
  /** Only a name saved in layout.json: the core draws every tab and finds its type by the pane's id and params. */
  tabComponent: string
  /** A slot in tetherd sits behind it: false ⇒ never an orphan for the restore, never pruned. */
  hasSlot: boolean
  /** Lives only in a desk's main area: never in a pad or the drawer. Default: anywhere. */
  placement?: 'main-area'
  /** @deprecated use `placement: 'main-area'`. Still read from outside extensions: the registry normalizes it on register. */
  affinity?: 'desk'
  /** How its panes reach the remote app (`RemoteUse`). Required: the core's types and the extensions' answer alike. */
  remote: RemoteUse
  /** Among types sharing a prefix, whether this one owns the saved pane (the previews tell md from html by their params). */
  owns?(pane: SavedPane): boolean
  /** The dockview options of a pane from its saved state (moving a pane between desks rebuilds it from these). */
  optionsOf(pane: SavedPane): AddPanelOptions
  /** The file a pane of this type shows, read off its params (the desk map tells tetherd). */
  fileOfParams?(params: unknown): string | undefined
}

/** What "reopen the last closed pane" keeps: `key` dedupes; `reopen` returns false when it no longer makes sense. */
export interface ClosedEntry {
  key: string
  reopen(): boolean
}

export interface PaneType extends PaneLayout {
  /** The icon of the type: its tab's, unless `tab` says another, and the hidden-tabs list's (an `IconName`). */
  icon: string
  create(): IContentRenderer
  /**
   * What its instances may lose when they close or move. Absent: there is no way to know, so it asks. The one
   * source of what is safe: an owner's close and move save and check through it too (`settleForOwner`).
   */
  work?: PaneWorkDeclaration
  /** What the core's tab shows and does for this type: data and actions. Absent: the icon, the pane's title and the ×. */
  tab?: PaneTabSpec
  /** A live pane of this type has this id. */
  has(id: string): boolean
  /** Its opening folder (the chooser's suggestion, "abrir pasta"). */
  cwdOf?(id: string): string | undefined
  /** Context flags while it is the active pane ('markdown.note', 'markdown.preview', 'keybindings.screen'). */
  contextFlags?(id: string): readonly string[]
  /** What closing it leaves for "reopen the last closed pane"; undefined = nothing to reopen. */
  closedEntry?(id: string): ClosedEntry | undefined
  /** The keyboard to the pane. */
  focus?(id: string): void
  /** "Renomear painel" (F2). */
  rename?(id: string): void
  /** The folder "Copiar pasta" / "Abrir pasta no Explorer" act on (a file's own folder). */
  folderOf?(id: string): string | undefined
  /** The file a note or a preview shows ("Revelar no explorador"). */
  fileOf?(id: string): string | undefined
  /** The file a link to this pane names instead of its id (a note: the link reopens it after it is closed). */
  linkFileOf?(id: string): string | undefined
  /** More text the toolbar's tab search matches besides the title (a browser's URL); default: `fileOf`. */
  searchTextOf?(id: string): string | undefined
  /** The tab's menu (right-click, the strip's "⋯"); the core activates the pane first. */
  tabMenu?(id: string, x: number, y: number): void
  /**
   * The separators the type wrote between its own rows with no group stay in the tab's menu. By default the core gathers those rows
   * in one block under the identity rows and drops the separators between them; a type whose menu has blocks of its own there
   * (a subject, then a set of properties) asks to keep them. The blocks still go through the core's tidying: none leads, trails
   * or doubles, and the order of the menu's blocks and the close row last do not change.
   */
  keepsMenuSeparators?: boolean
  /** The tab strip's "prévia ao lado" button: shown while `canPreviewSide` holds. */
  canPreviewSide?(id: string): boolean
  previewSide?(id: string): void
  /** Whether the pane's own editor takes the second key of a two-key chord, and runs it. */
  editorChord?(id: string, first: Chord, second: KeyLike): boolean
  runEditorChord?(id: string, first: Chord, second: KeyLike): void
  /**
   * The quick view: 'lend' (default) lends the live pane to the card, the whole content moving out
   * of its shell; 'fresh' builds a second instance there instead (the tab stays as is); 'none' only reveals the tab.
   */
  peek?: PeekMode
  /** A type that lends a part of itself instead of its whole content (the terminal keeps its status bar in the tab): both or neither. */
  lend?(id: string, notice: HTMLElement, lost: () => void): HTMLElement
  takeBack?(id: string): void
}

// ---------- IDisposable ----------

export interface IDisposable {
  dispose(): void
}

// ---------- Direction, PlacementOfCreate, Target ----------

/** Where a new panel goes, relative to a reference panel (dockview's own words). */
export type Direction = 'left' | 'right' | 'above' | 'below'

export type PlacementOfCreate = Direction | 'within'

/** A placement at a level: `within` only exists at the pane level (a tab in the pane's group). */
export interface Target { level: Level; placement: PlacementOfCreate }

// ---------- PaneRequestAction, PaneRequest ----------

export interface PaneRequestAction {
  id: string
  label: string
  /** The filled button: the answer the request hopes for. At most one. */
  primary?: boolean
  run(): void
}

/**
 * Something a pane needs from the person: who asks, what, and the answers. How the pane IS (nothing to answer) is no request:
 * that is its seal on the header (`panes.setHeadItem`). With the pane in sight it docks between the pane's
 * header and its content (the content moves down); out of sight it shows on the corner card, with "Ir à guia". An action only
 * runs its `run`: the request stays until the extension takes it out of the list (`panes.setRequests`).
 */
export interface PaneRequest {
  /** Unique among this extension's requests on the pane. The same id again updates the request and keeps its place. */
  id: string
  /** The slot id of the agent that asks (drawn with its identity). Absent: the tether itself. */
  from?: string
  /** What is asked, in one or two sentences. Never a countdown: that is `deadline`. */
  text: string
  /** When it ends (ms epoch): a discreet countdown. What happens then is the extension's to do. */
  deadline?: number
  /** The answers, the way out included. */
  actions: readonly PaneRequestAction[]
}

// ---------- Relabel ----------

/** A change of a pane's labels, by name (case-insensitive). `color` and `icon` style the labels this change creates. */
export interface Relabel {
  add: readonly string[]
  remove: readonly string[]
  color?: HueName
  icon?: string
}

// ---------- HueName ----------

export type HueName = 'red' | 'orange' | 'yellow' | 'lime' | 'green' | 'teal' | 'cyan' | 'sky' | 'blue' | 'purple' | 'magenta' | 'pink'

// ---------- SlotExtOptions, SlotExt ----------

/** One extension's options for one slot. */
export type SlotExtOptions = Record<string, boolean | number | string>

/** The extensions' options of a slot, by extension id. */
export type SlotExt = Record<string, SlotExtOptions>

// ---------- SettingEntry, SettingsList, SettingWriteResult and 3 more ----------

export interface SettingEntry { key: string; node: string; nodeTitle: string; schema: SettingSchema; value: SettingValue; configured: boolean }

/** settings:list: every registered setting in page order, and the file's parse errors (none when it is valid or absent). */
export interface SettingsList { entries: SettingEntry[]; errors: SettingsError[] }

/** settings:set / settings:reset: refused for an unknown key, an invalid value, or a file that does not parse. */
export type SettingWriteResult = { ok: true } | { ok: false; message: string }

/** settings:file: the file as main knows it (text null when it does not exist). */
export interface SettingsFileState { path: string; text: string | null; errors: SettingsError[] }

/** One key of an extension's object data changed (`value` undefined: deleted). */
export interface ExtObjectChange { kind: ObjectKind; id: string; key: string; value: unknown }

/**
 * An extension's data on desks and panes, as the renderer (TetherUi.objects) and Electron main (TetherMain.objects) see it:
 * a mirror of tetherd's store (the truth), kept per extension from `object-get` on each connection and the `object` event.
 * Each extension sees only its own keys. `pane` ids are slot ids for terminals and the pane id otherwise; `desk` ids are the
 * layout's desk ids.
 */
export interface ExtObjects {
  get<T>(kind: ObjectKind, id: string, key: string): T | undefined
  /** `undefined` deletes the key. Any JSON. Resolves once tetherd stored it. */
  set(kind: ObjectKind, id: string, key: string, value: unknown): Promise<void>
  /** Every object of a kind that has the key: [id, value]. */
  entries<T>(kind: ObjectKind, key: string): [string, T][]
  onDidChange(listener: (e: ExtObjectChange) => void): IDisposable
}

// ---------- OfflineRetry, ExtDaemon ----------

/**
 * One reader's retry while tetherd is away (a pane's first read, a list read at start). Costs nothing while the reader is fine:
 * a timer and a place in the connection's wait list exist only between a failure for lack of a connection and the next try.
 */
export interface OfflineRetry {
  /**
   * After a failed read: when `e` is the lack of a connection to tetherd, `again` runs later (a growing pause, 0.5 s doubling
   * to 10 s, or at once when tetherd is connected again) and the answer is true. Any other failure answers false (no retry).
   */
  failed(e: unknown): boolean
  /** The read succeeded: the pause starts over and nothing is pending. */
  succeeded(): void
  /** The reader went: nothing more runs. */
  dispose(): void
}

/** One extension's way to its daemon half (the `daemon` block of the TetherUi). */
export interface ExtDaemon {
  /** Asks the handler the extension's daemon half registered under `name`; resolves with its result (undefined when none). */
  request<T = unknown>(name: string, args?: unknown): Promise<T>
  /** Hears every `events.emit(name, payload)` of the extension's daemon half, across reconnections. */
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
  /**
   * A retry for a read that may run before tetherd answers (at mount, at start): call `failed(e)` in the read's catch and
   * `succeeded()` after it worked; `again` is the read. While main has no connection its `request` fails at once, so a reader
   * without this keeps the first failure for good.
   */
  retrier(again: () => void): OfflineRetry
  /**
   * `listener` runs when tetherd is connected: at start and again on EVERY reconnection (a new connection forgets what the
   * extension asked the daemon to keep, e.g. a watch), right after the readers waiting for it were told. No timer, no polling.
   */
  onConnected?(listener: () => void): IDisposable
}

// ---------- ProjectFolder ----------

/** A project folder as the window shows it. */
export interface ProjectFolder {
  /** Absolute path, as it arrived (the first spelling seen wins). */
  path: string
  /** `basename`; equal names get their parent's in parentheses ("tether (old)"), like VS Code's labelService. */
  name: string
  pinned: boolean
  /** Ids of the agent panes that reference it (empty for a pinned folder no agent is in). */
  agents: string[]
  missing?: boolean
}

// ---------- NoteDestination ----------

/** Where the last new note was written: the project's notes, "Minhas notas", or `folder` ("Outro"). It stays on the machine (an "Outro" folder is absolute). */
export interface NoteDestination { id: 'project' | 'home' | 'other'; folder?: string }

// ---------- CommandIcon, CommandContext, Command, RunSource ----------

/** A Phosphor icon name (`IconName`) */
export type CommandIcon = string

/** What `when` rules read: a snapshot of the state the commands depend on, built by the app on demand. */
export interface CommandContext {
  /** The current desk has an active pane (the one toolbar and ≡ actions act on). */
  pane: boolean
  /** The active pane's type id: 'terminal', 'note', 'md-preview'… */
  paneType?: string
  /** Context keys the active pane's type sets ('markdown.note', 'markdown.preview', 'keybindings.screen'). `keybindings` below is derived from them. */
  flags?: ReadonlySet<string>
  /** How many desks exist. */
  desks: number
  drawerOpen: boolean
  /** The drawer the window means (the active one) holds something besides the "Vazio" pane: it can become a desk. */
  drawerFull?: boolean
  /** The peek card is open. */
  peekOpen?: boolean
  /** What owns the keyboard right now. */
  focus: 'terminal' | 'editor' | 'none'
  /** The active pane is the "Atalhos de teclado" screen (its own keys: record, delete). */
  keybindings?: boolean
  /** The active pane is a slot (a terminal or an agent): whether the person marked it unread (`SlotState.attentionHeld`). Absent for any other pane. */
  unread?: boolean
  /** The active pane is an agent slot: whether the person marked it "Não suspender". Absent for a shell or any other pane. */
  noSuspend?: boolean
  /** The active pane has an open request. */
  request?: boolean
  /** How many pads the side bars have. */
  pads?: number
  /** The current pad: the open one most recently opened or focused. */
  pad?: string
  /** The current pad lives away from its default side. */
  padMoved?: boolean
}

export interface Command {
  /** Stable, dotted, lowercase: `area.action[.detail]`. Never shown; the palette, the menu and the CLI use it. */
  id: string
  /** What the user reads (Portuguese). */
  title: string
  /** The group shown after the title in the palette ("Painel", "Mesa"…). */
  group?: string
  icon?: CommandIcon
  /** A chord to show when the key is handled elsewhere (a native menu accelerator): display only, never dispatched here. */
  displayChord?: Chord
  /** Availability; absent = always. An unavailable command is hidden from the palette, greyed in the menu, and ignored by its chord. */
  when?: (ctx: CommandContext) => boolean
  /** A held key repeats the keydown: toggles opt out (one press, one toggle). */
  ignoreRepeat?: boolean
  /** The chord is a key another surface uses too (Ctrl+Shift+V pastes): while the command is unavailable the key is left alone, not swallowed. */
  keepKeyWhenUnavailable?: boolean
  /** Destructive: painted in the error colour, like the ≡ menu's "Sair e encerrar tudo…". */
  danger?: boolean
  /** For an agent (English): when to use it, and what `input` means. */
  description?: string
  /**
   * The input an agent gives it, a JSON Schema object: it reaches `run` as `arg`. It names what the command acts on, so a run
   * with it does not ask `when`, which speaks of the active pane; the handler refuses a target that does not exist by throwing.
   */
  input?: JsonSchema
  /**
   * What it acts on: `house`, nothing of a desk (a theme, a settings screen, a side bar); `desk`, the default, its target or what is
   * on the screen. A being runs one of `desk` only on what is its own, and has the ones of `house` only when it has the house.
   */
  scope?: 'desk' | 'house'
  /** The fields of `input` (or `arg`) that name a pane, a desk or another owned thing, and its kind: `{ pane: 'pane' }`. Declare every one. */
  targets?: Readonly<Record<string, string>>
  /** What running it changes for the whole house and who is affected (English): an agent is warned, and each of its runs is logged. */
  houseEffect?: string
  /** What an agent passes it may hold a password, a key or a token: neither its input, its result nor its error is told or logged. */
  secret?: true
  /** The `when` of a declared command, as written: what an agent is told when the command cannot run. */
  whenText?: string
  /** Left out of the palette's list (a setting row covers it); its chord and menu entries keep working. */
  hideFromPalette?: boolean
  /**
   * `source`: where the run came from (a chord, the palette, the menu, the CLI); most commands ignore it. `arg`: what a caller
   * that knows the target passes (a menu item, another command, a tether:// link); absent from the palette and from chords.
   * What it returns (or resolves to) is told to an agent that ran it, when it is JSON; every other caller ignores it.
   */
  run(source: RunSource, arg?: unknown): unknown
}

export type RunSource = 'palette' | 'key' | 'menu' | 'cli' | 'agent' | 'test'

// ---------- Fn, ChannelMap, Section and 5 more ----------

export type Fn = (...args: any[]) => any

/** The channels between the window half and the app half of an extension: one type, that both halves name. */
export interface ChannelMap {
  invoke?: Record<string, Fn>
  send?: Record<string, Fn>
  events?: Record<string, Fn>
}

export type Section<C, K extends keyof ChannelMap> = C extends Record<K, infer S> ? (S extends Record<string, Fn> ? S : never) : never

export type InvokeOf<C> = Section<C, 'invoke'>

export type SendOf<C> = Section<C, 'send'>

export type EventsOf<C> = Section<C, 'events'>

/** The renderer side an extension gets (TetherUi.ipc). */
export interface UiIpc<C extends ChannelMap> {
  invoke<K extends keyof InvokeOf<C> & string>(channel: K, ...args: Parameters<InvokeOf<C>[K]>): Promise<Awaited<ReturnType<InvokeOf<C>[K]>>>
  send<K extends keyof SendOf<C> & string>(channel: K, ...args: Parameters<SendOf<C>[K]>): void
  on<K extends keyof EventsOf<C> & string>(channel: K, listener: EventsOf<C>[K]): IDisposable
  /** ProxyChannel.toService: `proxy().read(path)` is `invoke('read', path)`. */
  proxy(): { [K in keyof InvokeOf<C>]: (...args: Parameters<InvokeOf<C>[K]>) => Promise<Awaited<ReturnType<InvokeOf<C>[K]>>> }
}

/** The main side an extension gets (TetherMain.ipc). Handlers validate their arguments: they come from the renderer. */
export interface MainIpc<C extends ChannelMap> {
  handle<K extends keyof InvokeOf<C> & string>(channel: K, fn: (...args: Parameters<InvokeOf<C>[K]>) => ReturnType<InvokeOf<C>[K]> | Promise<Awaited<ReturnType<InvokeOf<C>[K]>>>): IDisposable
  on<K extends keyof SendOf<C> & string>(channel: K, fn: SendOf<C>[K]): IDisposable
  send<K extends keyof EventsOf<C> & string>(channel: K, ...args: Parameters<EventsOf<C>[K]>): void
}

// ---------- SettingsError ----------

export interface SettingsError {
  message: string
  offset: number
  length: number
}

// ---------- MenuItem ----------

export interface MenuItem<Ctx = unknown> {
  /** The command the item runs (an id of the command registry). */
  command: string
  group: string
  /** Within the group, ascending; default 0. */
  order?: number
  /** The text shown; default: the command's title (the caller resolves it). */
  label?: string
  /** An icon name; a radio/checkbox shows the check instead. */
  icon?: string
  kind?: 'radio' | 'checkbox'
  /** The initial check of a radio/checkbox, before the renderer syncs it with the setting. */
  checked?: boolean
  /** A checkbox's live check (VS Code's `toggled`): the renderer reads it whenever the menu opens or a setting changes. */
  toggled?: () => boolean
  /** The radio's value attribute (the theme radios carry `data-theme`). */
  data?: Readonly<Record<string, string>>
  danger?: boolean
  /** Shown only when true for the caller's context. */
  when?: (ctx: Ctx) => boolean
}

// ---------- LinkTarget, RegisteredLinkKind, ChannelRef ----------

/** Where a followed link goes. */
export type LinkTarget =
  | { kind: 'external'; url: string }
  | { kind: 'anchor'; id: string }
  /** `fragment`: what followed `#` in a link to a web page; the preview opens the page on it. */
  | { kind: 'file'; path: string; isDirectory?: boolean; position?: LineColumn; fragment?: string }
  /** A place in the app: a pane anywhere, or a note. */
  | { kind: 'tether'; url: string }
  /** A channel by its id (tether://channel/<id>, or a `#name` that names an existing channel): its pane opens. */
  | { kind: 'channel'; id: string }
  /**
   * An agent by its slot id: "Abrir em guia" goes to its tab (a live agent with no tab: its own card), "Espiar" / "Visualizar"
   * show it in the quick view. It has no outside. Copied as its tether://tab link.
   */
  | { kind: 'agent'; id: string }
  /**
   * A speech of a channel (`<name>#<seq>`): `channel` is the channel's id, `name` its name as written (what "Copiar referência"
   * copies). It opens the channel at that speech; its quick view is the channel's, at that speech.
   */
  | { kind: 'speech'; channel: string; seq: number; name?: string }
  /**
   * A front of work (an effort, `e_…`): the core does not know efforts. An extension declares how it opens and previews
   * (`links.registerKind('effort', …)`); with none registered the link is plain text.
   */
  | { kind: 'effort'; id: string }
  /**
   * An issue (`i_…`) and, when the link names it, the item to reveal in it (`q3`, `p12`…): served by the issues extension through the
   * same registry as an effort. A link that came as tether://issue/… keeps its asker, pad and `front` in the URL: the core's
   * followTetherLink reads them; `ui.links.follow` with this target is the person's own gesture.
   */
  | { kind: 'issue'; id: string; item?: string }
  /** A board (`b_…`) of the boards extension: served through the same registry, like an issue (without an item). */
  | { kind: 'board'; id: string }
  /** A shared workflow (`w_…`) of the issues extension: served through the same registry, like a board. */
  | { kind: 'workflow'; id: string }
  | { kind: 'ignore' }

/** The kinds of target an extension serves: the core opens them only through what the extension registered. */
export type RegisteredLinkKind = 'effort' | 'issue' | 'board' | 'workflow'

/** A channel the app knows, as far as links are concerned. */
export interface ChannelRef { id: string; name: string; closed?: boolean }

// ---------- LinkOrigin ----------

/** Where the link was followed: the pane it came from and the folder a relative path was read against. */
export interface LinkOrigin {
  slotId?: string
  baseDir?: string
  /** Open a file or a note beside the reference pane instead of in it ("Abrir ao lado"). */
  side?: boolean
  /** The menu row followed names this desk ("Abrir em guia" under "Nesta mesa"): the default desk does not take it. */
  thisDesk?: boolean
  /**
   * The follow is the app's own navigation (a row, card, button or menu item of its UI), not a link in content: placement as
   * always, never the default desk.
   */
  navigation?: boolean
  /** Older form of `how: 'peek'`, kept for the surfaces that still pass it. */
  peek?: boolean
  /**
   * How it opens: `open` (the default) in a tab; `peek` / `view` in the small / large quick view when
   * the target has one, else in a tab; `external` outside the tether (an address in the system's
   * browser, a file in its default program, a folder in the file manager; a pane, channel or note has no outside: nothing).
   */
  how?: LinkHow
  /** A plain click on text rendered to be read: an address then opens the way the person starred. */
  plain?: boolean
  /** The link is in a note: its file opens in the note's own group, in a pad too (a terminal's link from a pad goes to the Foco de Mesa instead; see `fileReferenceOf`). */
  fromNote?: true
  /** The link is in text rendered to be read, where a plain click opens it: its menu then draws the plain click's star. */
  plainOpens?: boolean
  /**
   * The pane area the link was clicked in (linkElement finds it): `peek` / `view` dock the card over it, small at its top right
   * or large over its desk. Absent (a surface that does not know its pane), the card is the modal one.
   */
  over?: HTMLElement
}

// ---------- LinkElementOptions ----------

export interface LinkElementOptions {
  /** What the link shows; the target's own text when absent (its address or path). */
  text?: string
  /** Text rendered to be read (a channel's speeches): a plain click opens too, as Ctrl+click does. */
  plainOpens?: boolean
  /** Where the link is: the pane it is in and the folder a relative path is read against. */
  origin?: Pick<LinkOrigin, 'slotId' | 'baseDir'>
  /** The tip; the gestures in one short line when absent. */
  title?: string
  /** Extra classes for the element, separated by spaces. */
  className?: string
  /**
   * Called before the link opens (never before its menu): false, or a promise of false, keeps it closed. The surface's own
   * check goes here (the channel asks before following a link whose text spells another address).
   */
  before?(how: LinkHow): boolean | Promise<boolean>
}

// ---------- ChannelSource ----------

export interface ChannelSource {
  /** Every channel known now, open or closed. Synchronous: a cache. */
  list(): readonly ChannelRef[]
  /**
   * Opens the channel's pane, or brings the existing one forward. With `deskId` a new pane is born in that desk, behind (the visible
   * desk and the keyboard stay; `front`: as that desk's tab in front); an existing one is brought forward as always, unless `quiet` (an agent's link): then it stays where it is.
   * 'born': a new pane; 'revealed': the existing one; 'none': no such channel, or the desk refused.
   */
  open(channelId: string, opts?: { deskId?: string; front?: boolean; quiet?: boolean }): 'born' | 'revealed' | 'none'
  /** The id of the channel's open pane (to sign it), when it has one. */
  paneOf(channelId: string): string | undefined
  /** Opens the channel at speech `seq` (or brings it forward and shows it there). Absent: a speech link opens the channel. */
  openSpeech?(channelId: string, seq: number): boolean
  /** The next view of the channel to appear shows speech `seq` (a live one shows it now): said before its quick view is built. */
  showSpeech?(channelId: string, seq: number): void
}

// ---------- LinkifyOptions ----------

export interface LinkifyOptions {
  /** Text rendered to be read: a plain click on a link opens too, as Ctrl+click does. */
  plainOpens?: boolean
  /** Where the links are: the pane and the folder. */
  origin?: LinkElementOptions['origin']
  /** The channels a `#name` / `name#N` may name; the channels the app knows (open and closed) when absent. */
  channels?: readonly ChannelRef[]
  /** The members an `@name` may name (their agents); none when absent. */
  members?: readonly LinkifyMember[]
  /** Ranges of the text to leave as they are. */
  skip?: ReadonlyArray<{ start: number; end: number }>
  /** At most this many paths are asked about. */
  maxPaths?: number
  /** The kinds to find; all when absent. */
  find?: readonly LinkifyKind[]
  /** Extra classes for each link element. */
  className?: string
  /** false: no extension's bits, only the links (a text where a quote would not fit). */
  bits?: boolean
}

// ---------- LinkBitProvider ----------

/**
 * What an extension draws INSIDE a text. The bit lives in the surface's element, so the provider keeps what it must per slot and
 * lets go of a slot that is no longer `isConnected` (a text drawn again leaves its old slots behind).
 */
export interface LinkBitProvider {
  /** The ranges of a plain text this provider draws (a token like `issue#12`). Pure and cheap: called for every plain text. */
  find(text: string): ReadonlyArray<{ start: number; end: number }>
  /**
   * Draws what `token` is into `slot` (an empty span the surface places in the text): a token `find` gave, or the address of a
   * link in the text. True when it is this provider's and `slot` is drawn; false leaves the text or the link as it was.
   */
  draw(token: string, slot: HTMLElement): boolean
}

// ---------- LinkKindPreviewAt, LinkKindPane, LinkKindHandler ----------

/** Where a registered target's quick view goes: the card's size and the pane area it docks over (absent: the modal card). */
export interface LinkKindPreviewAt { size: QuickSize; over?: HTMLElement }

/** The pane a target lives in: what the core needs to place it (a pane type of the extension, the pane's id, its title and params). */
export interface LinkKindPane {
  type: string; id: string; title?: string; params?: Record<string, unknown>
  /** Opt-in: the target may be open in several places. A link that asks for a pad where it is open elsewhere births a second pane there (`<id>@<pad>`) instead of moving the first. */
  many?: true
}

/** What an extension declares for a kind of target it serves. */
export interface LinkKindHandler {
  /**
   * "Abrir em guia" (Ctrl+click, a plain click on text rendered to be read). `item`: the part of the target the link names (an
   * issue's `p3`). A handler that offers `pane` is not asked to open: the core places the pane (see `pane`) and `open` is
   * only the fallback when `pane` gives none.
   */
  open(id: string, origin: LinkOrigin, item?: string): void
  /**
   * The pane this target lives in, so that the CORE places it (a pad when the link asks for one, the asking agent's desk, the
   * quiet sign, the desk in view) with the same pieces a note's and a channel's links use. Undefined (the target is unknown):
   * the core falls back to `open`, which says so. Absent: `open` does it all, as for an effort.
   */
  pane?(id: string): LinkKindPane | undefined
  /**
   * The link names a part of the target: bring it into view in the pane (`paneId`, the one `pane` named) — open the folded path
   * to it, scroll, flash. Called once the pane exists, for a new pane and for one already open, which may be hidden: then
   * it only marks what is to be shown and pays when the pane appears. Never an act: a link only opens or focuses.
   */
  reveal?(paneId: string, item?: string): void
  /** "Espiar" / "Visualizar": the target in the quick view. Absent: the kind has no preview (those gestures open it in a tab). */
  preview?(id: string, at: LinkKindPreviewAt): void
  /** What a link shows when its surface gives no text (the effort's title). */
  label?(id: string): string | undefined
  /** What "Copiar link" copies; the id when absent. */
  copy?(id: string): string
}

// ---------- BrowserOpener ----------

/**
 * The browser extension's way to open an http(s) address in a tab of the person's own: `side` false brings it to the front in
 * the Browser desk; `side` true opens it beside the pane the link was clicked in (`originPane`); `here` true opens it as a tab in
 * the group of `originPane`, in this desk; `deskId` (the default desk) wins over both: born there, the person stays.
 */
export interface BrowserOpener {
  open(url: string, opts: { side: boolean; here?: boolean; originPane?: string; deskId?: string }): void
  /**
   * The quick view of an address: a tab of the person's own, drawn behind (in the Browser desk, nothing comes to the front);
   * resolves with its pane id once the pane exists, for the card to lend it (undefined: it did not open). Absent: no preview.
   */
  peek?(url: string): Promise<string | undefined>
}

// ---------- ChoiceTone, SituationTone, DialogChoice and 6 more ----------

/** How a choice ends for the user: drives colour and order (safe first, destructive last, never the default). */
export type ChoiceTone = 'safe' | 'neutral' | 'destructive'

/** Tone of the situation itself: the icon badge and the title colour. */
export type SituationTone = 'info' | 'warn' | 'danger'

export interface DialogChoice {
  id: string
  icon: string
  /** The action, as a short verb phrase ("Só fechar o painel"). */
  label: string
  /** What happens, in one line, consequence first. */
  consequence: string
  tone: ChoiceTone
  /** Only a key or a click of a person takes it: one made by a script of the page is dropped. */
  realEvent?: true
}

/** One item of the context block's list ("what the agent comes to have"): an icon and a sentence. */
export interface DialogContextItem { icon: string; text: string }

/** A titled part of a dialog's body. Each line is plain text and wraps. */
export interface DialogSection { title: string; lines: string[] }

/** The "which panel / what state" block under the title. */
export interface DialogContext {
  /** The engine's icon of an agent (or the block's own icon); a block with a `mark` may leave it out and show the mark alone. */
  icon?: string
  /** An agent's emblem or letter, drawn between the icon and the name. */
  mark?: { type: 'emblem'; emblem: { name: string; color: string; icon: string } } | { type: 'letter'; letter: string; hue: number }
  name: string
  /** Secondary lines: a string is a monospace detail (folder, session id); `{ icon, text }` is an item of a list, in the UI font with its icon. */
  lines: (string | DialogContextItem)[]
  status?: { label: string; tone: 'ok' | 'warn' | 'dim' | 'err' }
}

/** One entry of a dialog's option list (a profile to switch to, say). */
export interface DialogOption {
  id: string
  icon: string
  label: string
  /** Secondary line in monospace (the args). */
  detail?: string
  /** A short amber mark next to the label ("sem restrições"). */
  mark?: string
  /** What the panel has now: tagged "atual"; choosing it changes nothing, so the cards are disabled on it. */
  current?: boolean
}

export interface DialogSpec {
  /** Situation id: the key of a remembered answer and the test selector (`[data-dialog=…]`). */
  situation: string
  tone: SituationTone
  icon: string
  title: string
  /** One or two sentences stating the situation (optional when the title and context say it all). */
  message?: string
  context?: DialogContext
  /** A picture under the context (the page a decision is about, as it is now): a `data:image/` address only. */
  image?: { src: string; alt: string }
  /** Parts under the context, in a box that scrolls when they are long. */
  sections?: DialogSection[]
  /** One sentence right above the choices, always in view: what choosing really means. */
  closing?: string
  /**
   * A list to pick from before choosing (radio). `{option}` in a choice's consequence is replaced by the
   * picked option's label; the answer carries the picked id as `option`.
   */
  options?: { label: string; items: DialogOption[]; selected: string }
  /** Ordered by tone by the component; exactly one may be `default`. */
  choices: DialogChoice[]
  /** The choice Enter takes (must be safe or neutral); the first safe choice when omitted. */
  defaultChoice?: string
  /** Label of the cancel button (Esc). Omit it when the choices already include "do nothing". */
  cancelLabel?: string
  /** The "do nothing" choice Esc takes when it is a card (never destructive): it shows the Esc hint. */
  escChoice?: string
  /**
   * For a dialog that opens by itself while the person may be typing: no choice has the focus nor is Enter's, her keys
   * are dropped until she pauses, and then Enter, Space and Esc act when released.
   * The mouse works from the start.
   */
  guardTyping?: true
  /** "Não perguntar de novo": remembers `choice` for this situation (never a destructive one). */
  remember?: { choice: string; label: string }
  /** A second remember box, exclusive with the first ("sempre encerrar o agente"). */
  rememberAlso?: { choice: string; label: string }
}

export interface DialogAnswer {
  /** The chosen choice id, or 'cancel'. */
  choice: string
  /** The remember box was ticked (only possible with `spec.remember`). */
  remember: boolean
  /** The choice the ticked remember box stands for; absent when none is ticked. */
  rememberChoice?: string
  /** The picked option id (only with `spec.options`). */
  option?: string
}

// ---------- ColorScheme ----------

export type ColorScheme = 'light' | 'dark'

// ---------- TerminalPresetId, TerminalFontId, TerminalAppearance ----------

export type TerminalPresetId = 'github' | 'vscode' | 'ubuntu' | 'catppuccin' | 'one' | 'tokyo-night' | 'tether-classic'

export type TerminalFontId = 'fira-code' | 'jetbrains-mono' | 'ubuntu-sans-mono' | 'ibm-plex-mono' | 'cascadia-mono'

export interface TerminalAppearance {
  preset: TerminalPresetId
  font: TerminalFontId
  /** Regular text weight on the font's `wght` axis. */
  fontWeight: number
  fontSize: number
  lineHeight: number
  /** Programming ligatures on (only ever true for a font that has them). */
  ligatures: boolean
  /** Lines each terminal keeps to scroll back (xterm costs ~12 bytes per column per line). */
  scrollback: number
}

// ---------- OpenFileOptions ----------

/** Where and how a file opens (shared by Ctrl+P and a Ctrl+click on a path in a terminal). */
export interface OpenFileOptions {
  side: boolean
  position?: LineColumn
  /** A web page's preview opens on this (what followed `#` in the link). */
  fragment?: string
  /** The folder the file was reached from: the note remembers it as the root of its next Ctrl+P. */
  root: string
  /** The pane whose tab group receives the tab (default: the focused pane). */
  reference?: string
  /** Born in this desk, behind (an agent's link): the visible desk and the keyboard stay. The editor of an open file ignores it. */
  deskId?: string
  /** With `deskId`: born as that desk's tab in front (the person's link to the default desk). */
  front?: boolean
  /** An agent's quiet open: the tab is born without taking the keyboard (in a pad, where there is no desk to be born behind in). An open one is left alone. */
  quiet?: boolean
  /** A web page opens as its source in the editor instead of its preview ("Ver código"). */
  source?: boolean
}

// ---------- PaletteSearch, PaletteModeProvider ----------

/** One answer of a mode's search, ready to be shown (the mode keeps what it needs to draw it). */
export interface PaletteSearch {
  /** The list is still being read: the box asks again shortly with the same text. */
  pending: boolean
  /** Appends the rows (`li.pal-item[data-file]`, the path to open; `[data-pane]`, a pane to focus) under their separators; returns how many items there are. */
  render(list: HTMLUListElement, idBase: string): number
  /** The text under the list when it came back with no rows. */
  emptyText(): string
  /**
   * Asks for the later part of the same search (e.g. the files of the other projects). Resolves with the WHOLE list to
   * show (first part + later part), drawn by its own render/emptyText; null: nothing new (or a newer search replaced
   * this one). `pending: true`: ask `more()` again after MORE_POLL_MS. Called only once the first answer is drawn and no
   * longer pending.
   */
  more?(): Promise<PaletteSearch | null>
}

/**
 * What the box shows for text without `>` (VS Code's default quick access provider): the quick-open extension registers
 * one (TetherUi.palette.registerMode). Rows are files; a click or Enter opens one, Ctrl+Enter beside the focused pane.
 */
export interface PaletteModeProvider {
  id: string
  /** The command that opens the box in this mode: pressing its chord in the open box switches to the mode. */
  command: string
  /** The empty box, before anything is typed. */
  hint: string
  /** The field's placeholder while the box is in this mode (the scope of the search, e.g. the project); absent: the box's own. */
  placeholder?(): string | undefined
  /** While the first answer is on its way. */
  searchingText: string
  /** The box opened in this mode: a fresh session. */
  begin(): void
  /** The box closed (any way): the session ends. */
  end(): void
  /** Searches; null when a newer search replaced this one. Never throws: a failure comes back as a search that says why. */
  search(text: string): Promise<PaletteSearch | null>
  /** Opens the file of a row. */
  open(path: string, side: boolean): Promise<void>
  /** Focuses the pane of a `data-pane` row. */
  openPane?(id: string): void
}

// ---------- PanePlace, AgentRonda, RondaChange and 2 more ----------

/** Where a pane lives, as the window finds it. */
export interface PanePlace {
  paneId: string
  /** The desk holding the pane (a desk pad's pane: its desk); undefined for the drawer and a window-wide pad. */
  deskId?: string
  deskTitle?: string
  isSystemDesk: boolean
  inDrawer: boolean
  /** The pad whose frames hold the pane, if any. */
  padId?: string
}

/**
 * The agent's ronda (tether's nudge clock), as the slot's state carries it: on while present. `nextAt`/`lastAt` are ISO
 * times; `due`: the time has come and tether waits for the agent to be idle; `channel`: whether the agent's CLI listens on
 * the ronda's channel now ('listening') or not ('none'; absent on older daemons). `nudge` is the extra text appended to the
 * default nudge, `criterion` the stop criterion (with one, switching off asks first).
 */
export interface AgentRonda {
  intervalMs: number
  nextAt: string
  lastAt?: string
  nudge?: string
  criterion?: string
  due?: true
  channel?: 'listening' | 'none'
}

/** What `setRonda` changes: `interval` like '10m' or '1h' (absent keeps, 20m when new); `nudge`/`criterion` absent keep, '' clears. */
export interface RondaChange {
  interval?: string
  nudge?: string
  criterion?: string
}

/**
 * The answer of `setRonda`/`offRonda`. A refusal is data, never thrown: `ronda-unavailable` (the agent takes no channel;
 * `message` says why), `ronda-criterion` (off without `force` on a ronda with a criterion: ask the person, then force),
 * `bad-request` (an interval or text the daemon refused; `message` is the sentence to show), or the daemon's other codes.
 */
export type RondaAnswer =
  | { ok: true; ronda: AgentRonda | undefined; outcome: 'created' | 'updated' | 'unchanged' | 'off' | 'was-off' }
  | { ok: false; code: string; message: string }

/**
 * An agent's pane: the info every host has, plus the renderer's layout. `placed: false` marks a live agent with NO pane (a
 * session outside any desk, drawer or pad: "Sem guia"); `paneId` is still its slot id, but nothing shows it. Absent = it has a pane.
 * `ronda`: the agent's ronda while it is on (absent: off).
 */
export interface AgentPane extends AgentInfo, PanePlace {
  placed?: false
  ronda?: AgentRonda
  /** The extensions' options given at the slot's creation (SlotState.ext), absent when none. */
  ext?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

// ---------- ClosedSession ----------

/** An ended session with no tab, as an extension sees it. */
export interface ClosedSession {
  slotId: string
  kind: string
  name: string
  title?: string
  cwd: string
  endedAt?: string
}

// ---------- ProcAuthor, ProcRecipe, ProcNeed and 13 more ----------

/** Who did it, as they were at that moment (the portrait outlives the panel). */
export interface ProcAuthor {
  kind: 'agent' | 'shell' | 'app' | 'external'
  slotId?: string
  /** The panel's name at the time. */
  name?: string
  agent?: string
  sessionId?: string
  /** OS user. */
  user?: string
  /** --as */
  label?: string
}

export interface ProcRecipe {
  command: string
  args: string[]
  cwd: string
  env?: Record<string, string>
  ports?: number[]
  description?: string
  info?: Record<string, string>
  stopGraceMs?: number
}

/** Someone who still needs the process, and for what (the card's `needs`; one per `who`). */
export interface ProcNeed {
  who: string
  what: string
  /** When it was declared. */
  at: string
}

/** The declared part of the card (the "ficha"): why it exists, who looks after it, who still needs it. Not part of the recipe. */
export interface ProcNote {
  purpose?: string
  /** The agent that looks after the process. */
  owner?: string
  needs?: ProcNeed[]
}

/** A request to wait: `who` asks that nobody else stop, restart or forget the process, for `reason`, until `until` (absent: until lifted). */
export interface ProcWait {
  who: string
  reason: string
  until?: string
  /** When it was asked. */
  at: string
}

export interface ProcCard extends ProcNote {
  /** The wait request in force (an expired one is ignored by `activeWait`; it stays until lifted or replaced). */
  wait?: ProcWait
  v: 1
  name: string
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  ports: number[]
  stopGraceMs: number
  description?: string
  info: Record<string, string>
  registeredBy: ProcAuthor
  createdAt: string
  /** Registered by the remote portal ("Novo processo" from afar): counts against the live ceiling. */
  fromAfar?: true
  /**
   * `proc rm` put it in the person's reserve: out of every agent's sight (ls, info, start by
   * name), kept with its history and logs until she restores it, empties the reserve or the retention runs out.
   */
  deletedAt?: string
  deletedBy?: ProcAuthor
}

/** The recipe part of a card: what `recipe-changed` compares and records. */
export type RecipeFields = Pick<ProcCard, 'command' | 'args' | 'cwd' | 'env' | 'ports' | 'stopGraceMs' | 'description' | 'info'>

export type ProcEventKind =
  | 'registered' | 'recipe-changed' | 'started' | 'adopted' | 'start-failed' | 'stop-requested' | 'restart-requested' | 'ended' | 'forgotten' | 'restored'
  | 'use-declared' | 'use-released' | 'use-expired' | 'refused-in-use' | 'forced' | 'note-changed'
  | 'wait-set' | 'wait-cleared' | 'refused-wait' | 'forced-wait'
  /** The run's lease: another one asked for, with `until` and `reason`. */
  | 'lease-set'

/** `external`: an adopted process vanished (or is no longer the recorded one): its exit code is unknown. */
export type EndCause = 'requested' | 'own' | 'host' | 'external'

/** Why a use ended before its time: its author released it, or the author's panel left (exited or was forgotten). */
export type UseEndCause = 'released' | 'panel-gone'

/** The acts a declared use protects against. */
export type GuardedAction = 'stop' | 'restart' | 'forget'

/** A declared use: someone depends on the process until `until`, for `purpose`. */
export interface ProcUse {
  /** `slot:<slotId>` (a panel), `ext:<label|user>` (outside tether), `app` (the person). */
  key: string
  by: ProcAuthor
  until: string
  purpose: string
  declaredAt: string
}

/** What a use looks like outside tetherd (ProcState, events). */
export type UseView = Pick<ProcUse, 'by' | 'until' | 'purpose'>

export interface ProcEvent {
  v: 1
  ts: string
  kind: ProcEventKind
  by?: ProcAuthor
  run?: number
  reason?: string
  pid?: number
  /** ended: exit code (absent when the host went down with the process). */
  code?: number
  /** ended: the real time of the exit (run.json); `ts` is when tetherd recorded it. */
  at?: string
  /** ended: the last memory sample of the run (MB, the tree's working set), so a stopped process still tells what it used. */
  memoryMB?: number
  /** ended: why the run ended; use-released: why the use ended. */
  cause?: EndCause | UseEndCause
  message?: string
  /**
   * started: the run carries a lease. A run started before leases existed has no mark and no
   * lease ("sem prazo") until it is started again: nothing that already ran is stopped by surprise.
   */
  leased?: true
  /** use-declared / use-expired. */
  until?: string
  purpose?: string
  /** refused-in-use / forced. */
  action?: GuardedAction
  /** refused-in-use: the uses that refused it. */
  uses?: UseView[]
  /** forced: the uses it went over. */
  over?: UseView[]
  before?: Partial<RecipeFields>
  after?: Partial<RecipeFields>
}

export type ProcStatus = 'running' | 'stopping' | 'stopped' | 'exited' | 'host-lost' | 'failed'

export interface ProcState {
  name: string
  /** env values whose names look like secrets are masked. */
  card: ProcCard
  status: ProcStatus
  run?: number
  pid?: number
  startedAt?: string
  startedBy?: ProcAuthor
  exit?: { code?: number; at: string; cause: EndCause }
  stoppedBy?: ProcAuthor
  reason?: string
  /** Ended by itself or with the host, and nobody looked yet. */
  attention?: boolean
  /** failed: why it did not start. */
  error?: string
  /** The declared ports, probed now. */
  ports?: { port: number; listening: boolean }[]
  /** Working set of the process tree, from the last memory sample (live processes only). */
  memoryMB?: number
  /**
   * The live run's lease: when it ends, why the one in force was asked for, how many were asked. `until` absent = "sem prazo"
   * (the person's run, an adopted one, or one started before leases existed). Absent on a run that is not live.
   */
  lease?: { until?: string; reason?: string; renewals: number }
  /** A process that ended: what the run used by its last memory sample (absent when it ended before any sample). */
  lastMemoryMB?: number
  /** Uses in force. */
  uses?: UseView[]
  /** Runs outside tether and was adopted (`pid` is the adopted one; no run, no log, no exit code). */
  external?: boolean
  /**
   * A device watches this process' output from afar now (a `remote` connection attached to it, RR6 B-2): present only then,
   * like `SlotState.afar`, so the board can wear the mark. Always derived by tetherd from its connections, never set by a
   * client. No `typedAt`: a process takes no keys.
   */
  afar?: Record<string, never>
}

// ---------- ProcsChange, ProcActOptions, ProcCreateOptions, ProcAttachment ----------

/** What changed: these names (absent: the whole list was read again); `reconnected`: a new connection to tetherd (watchers attach again). */
export interface ProcsChange {
  names?: string[]
  /** Only the problems changed (proc-problems): the list of processes did not. */
  problems?: true
  reconnected?: boolean
}

/** A stop, restart or forget: wait for the others' uses to end (at most 5 min), or go ahead with a reason. */
export interface ProcActOptions {
  waitMs?: number
  force?: string
  reason?: string
}

/** A new process' options: the run's lease asked at the start (`tether proc start --lease 24h --lease-reason "…"`). */
export interface ProcCreateOptions {
  lease?: { duration: string; reason: string }
}

/** A watch of a process' output. `scrollback` is absent when the host holds no run of it in memory; `error` when tetherd refused. */
export interface ProcAttachment {
  scrollback?: string
  error?: string
  dispose(): void
}

// ---------- SlotKind, SlotStatus, SlotState and 8 more ----------

/** Slot kinds: any registered agent (claude, soul, an extension's), plus a plain shell (no session; "resume" = new shell in the same folder). */
export type SlotKind = AgentName | 'shell'

export type SlotStatus =
  | 'running'      // process alive in a PTY
  | 'queued'       // waiting its turn in a batch resume (max 3 starting at once)
  | 'starting'     // process spawned, agent not ready/confirmed yet
  | 'exited'       // no process; can be started again (resume)
  | 'unconfirmed'  // no process and the binding is not confirmed: the user must choose before starting
  | 'error'

export interface SlotState {
  slotId: string
  kind: SlotKind
  name?: string
  /** Folder of the current binding, else the slot's creation folder. */
  cwd: string
  /**
   * The folder the slot was created in (SlotMeta.cwd), fixed for the slot's life. `cwd` follows the binding, and Claude's
   * SessionStart hook reports the agent's working directory at that moment (after a `cd` and a /clear or a compaction it
   * is the subfolder), so the app's projects infer from this one. Absent on older daemons.
   */
  folder?: string
  status: SlotStatus
  pid?: number
  /** The live process runs in the terminal-pane host (tether-ptyd), not inside tetherd. Absent on older daemons and for in-process panes. */
  ptyHost?: true
  binding?: Binding
  /** SlotMeta.bornVersion, mirrored while set: the cleanup of old versions keeps it while the pane lives. */
  bornVersion?: string
  /** Session title (binding.title) or undefined. */
  title?: string
  error?: { code: ErrorCode; message: string }
  /** The slot's launch profile (SlotMeta.profileId); `profileName` is its current name, absent when the profile is gone. */
  profileId?: string
  profileName?: string
  /** The extensions' options given at creation (SlotMeta.ext), mirrored only when set. */
  ext?: Record<string, Record<string, unknown>>
  /** The launch carries --dangerously-skip-permissions (profile, slot or TETHER_*_ARGS): the UI shows a badge. */
  unsafe?: boolean
  /** A `set-profile` restart is under way: waiting for the agent's minimum age, or relaunching with the new profile. */
  restarting?: boolean
  /** The agent can be relaunched in place resuming its session (adapter `resumes`, alive, session reported this run, not restarting/stopping): the UI offers "Reiniciar agente". */
  canRestart?: boolean
  /** A stop is waiting for the agent to be old enough to kill (young Claudes are never killed; see MIN_AGENT_AGE_MS). */
  stopping?: boolean
  /** Status `unconfirmed` only: what the run lacked (start report, age) and for how long, in words. */
  whyUnconfirmed?: string
  /**
   * The agent finished its turn ('done') or waits for the user ('waiting'): Claude's Stop/Notification hooks,
   * a heuristic for soul (output quiet after the user's turn, or BEL) and shells (BEL). Cleared by typing into
   * the slot or by `seen`. Absent on daemons older than 0.3.0.
   */
  attention?: 'done' | 'waiting'
  /**
   * A device watches this pane from afar now (the remote portal observes the slot, RR6): present only then, so the pane can
   * wear the mark. `typedAt` (epoch ms): when keys last came from afar during this watch; while they keep coming the state is
   * sent again at most every 2 s, and whoever shows "typing from afar" lets the instant age by its own clock.
   */
  afar?: { typedAt?: number }
  /** `attention` stands until resolved (a pending request, or the person's unread mark): focus does not clear it. Present only then. */
  attentionHeld?: true
  /** A turn is in progress (Claude: prompt submitted and not yet Stop; soul: Enter and output not yet quiet). Absent = idle. */
  turn?: 'busy'
  /**
   * Since when the slot has no turn in progress (ISO): the last busy→idle transition, launch or exit; for a slot that had
   * no turn since the daemon booted, the spawn time or the last event in its log. Absent while `turn` is 'busy'.
   * Absent on daemons older than 0.3.3.
   */
  idleSince?: string
  /** Background subagents still running for this agent (Claude); present only when more than zero. They keep `turn` busy. */
  background?: number
  /**
   * Who those subagents are, as the tether sees them: each marker `<slot>.bg.<id>` left by Claude's SubagentStart hook, by
   * the subagent's id, with the marker's time (ISO). Present only with `background`.
   */
  backgroundAgents?: { id: string; seenAt: string }[]
  /**
   * The agent's main turn is over and only background subagents keep `turn` busy (see `background`); present only then.
   * A command typed into the pane at this point runs normally, and the subagents survive it.
   */
  delegating?: true
  /** Since when the current turn runs (ISO); present only while `turn` is 'busy'. Absent on daemons older than 0.3.4. */
  busySince?: string
  /**
   * When the session ended (ISO; status exited/error). Persisted in the slot's meta, so it survives a daemon restart;
   * for a slot ended before this field existed, the timestamp of its last logged event. Absent on daemons older than 0.3.4.
   */
  endedAt?: string
  /** Working-set memory in MB summed over the slot's whole process tree (agent/shell and children); live slots only, sampled about every 30 s. Absent on daemons older than 0.3.4. */
  memoryMB?: number
  /**
   * The slot's ronda (tether's nudge clock), when on. `due`: the time has come and tether waits for the agent to be idle.
   * `channel`: whether the agent's CLI is listening on the ronda's channel now ('listening') or not ('none': not running,
   * still starting, or launched without it); the ronda only reaches the agent through it. Absent on daemons older than 0.3.5
   * (`channel`: older than 0.3.7, which typed the nudge into the terminal).
   */
  ronda?: Ronda & { due?: boolean; channel?: 'listening' | 'none' }
  /** The agent door: the extension (and the agent slot it acted for) that created this slot (SlotMeta.createdBy). */
  createdBy?: { ext: string; slotId?: string }
  /** When the slot was created (SlotMeta.createdAt). Absent on older daemons. */
  createdAt?: string
  /** Who created it (SlotMeta.creator). Absent: not recorded (a slot from before the field). */
  creator?: SlotCreator
  /** When the person last typed into it (SlotMeta.lastPersonInputAt); coarse (a minute). Absent: not recorded. */
  lastPersonInputAt?: string
  /** First thing submitted to it, one line of at most 120 characters (SlotMeta.conversationStart). Never present for shell slots (what is typed there may be a secret). Absent: none yet, a shell, or not recorded. */
  conversationStart?: string
  /** Whether anything was ever submitted to it (SlotMeta.hadConversation). Absent: not recorded. The run's length is `endedAt` - `createdAt`. */
  hadConversation?: boolean
  /** Its conversation stayed on the machine it was synced from (SlotMeta.conversationElsewhere). */
  conversationElsewhere?: true
  /** A terminal pane is asked for this slot in that desk (SlotMeta.paneRequest); cleared once a desk map shows the slot. */
  paneRequest?: { deskId: string }
  /**
   * Where the slot's pane is now, from the desk map the app last sent the daemon (no question to the app). Three present
   * forms and one absence: `desk` (id and name): the pane sits in that desk; `inDrawer`: the pane is in the drawer, which is not a desk;
   * `noDesk`: the map is known and the slot is in no desk and not in the drawer (e.g. its tab was closed; a slot that
   * still waits for the pane it asked for in `paneRequest` is not flagged). None of the three: the daemon has no desk map yet ("unknown").
   * An exited slot with no pane also reads `noDesk`: filter by `status` for "live and without a desk".
   */
  desk?: { id: string; name: string }
  inDrawer?: true
  /** With `inDrawer`: which drawer (its id as the app's `deskOf` answers: `drawer`, `drawer-2`…). Absent: an older app's map, or no id known. */
  drawer?: string
  noDesk?: true
  /** The desk the slot was born on (SlotMeta.originDesk), fixed for its life. Absent: not recorded (older slots are never backfilled). */
  originDesk?: { id: string; name: string }
  /** The pane is in an agent's hands (SlotMeta.held). Absent: with the user. */
  held?: SlotHold
  /** This slot's attention is rerouted to a live slot: `attention` is then ABSENT and its value lives here. */
  attentionFor?: { slotId: string; value: 'done' | 'waiting' }
  /**
   * The slot's lifecycle intent (SlotMeta.want), kept by tetherd: 'run' with no live process = interrupted (tetherd relaunches
   * it at boot when it can). Absent on slots from before it existed and on daemons older than 0.3.8.
   */
  want?: SlotWant
  /** The emblem the person put on the agent (SlotMeta.emblem): an id of the app's emblem library. Absent: none. */
  emblem?: string
  /** The hue the person chose for the agent (SlotMeta.hue, HSL 0..359). Absent: the automatic one (agentHue of the slot id). */
  hue?: number
  /** The label ids on the pane (SlotMeta.labels). Absent: none. */
  labels?: string[]
}

/** Who holds a pane given to an agent: the extension that says so and the holder (an agent's slotId). */
export interface SlotHold { ext: string; by: string }

/** A read of a slot's screen: the raw ring with the PTY size NOW and the ring's monotonic offsets. */
export interface ScreenRead {
  /** The raw scrollback (escape sequences included). */
  data: string
  cols: number
  rows: number
  /** Scrollback.start / .end: pass `end` back as `since` to read only what is new. */
  start: number
  end: number
  /** The ring lost the part `since` asked for (or was cleared by a relaunch): `data` is the whole ring. */
  reset: boolean
}

/** One desk of the app's layout as the daemon is told it (`desk-map`). */
export interface DeskMapDesk {
  id: string
  name: string
  kind: 'queue' | 'system'
  asleep?: true
  /**
   * An agent's desk (a queue desk the app opens as a popup, with no segment in its capsule). Optional and additive: an app
   * from before it never sends it, and a daemon from before it drops it; either way the desk is an ordinary queue desk.
   */
  agent?: true
  /**
   * Every pane of the desk. `type`: 'terminal' for a slot's pane (id = slotId), else the pane type id ('note', 'browser.tab'...).
   * `asleep`: the pane is hibernated in the app (layout `asleepPanes`). `suspended`: the app stopped the pane's idle agent to
   * save resources (layout `suspendedPanes`); unlike `asleep`, anything that needs the pane resumes it first. `noSuspend`: the person marked the pane
   * "Não suspender" (layout `noSuspendPanes`): it is never suspended.
   */
  panes: DeskMapPane[]
}

export interface DeskMapPane {
  id: string; type: string; asleep?: true; suspended?: true; noSuspend?: true
  /** What the pane's tab shows (its dockview title); absent when the layout keeps none. */
  title?: string
  /**
   * The file the pane shows, absolute: only the note's and the previews' panes (`note`, `md-preview`, `html-preview`,
   * `image-preview`), read off their params by the app. It stays in tetherd: the note's
   * daemon half reaches only the files of open panes by it, and no answer to a device ever carries it.
   */
  file?: string
}

export interface DeskMap {
  desks: DeskMapDesk[]
  /** The drawer, which is not a desk. */
  drawer: DeskMapPane[]
  /** The four drawers with their ids (each is a desk of its own for the issues); `drawer` stays the first one's panes. Absent: an older app. */
  drawers?: { id: string; panes: DeskMapPane[] }[]
  /** The desk on the app's screen (a queue desk or a system one); absent when the app did not say. */
  onScreen?: string
  /** The desk in front of the person when it is not `onScreen`: an agent's desk or a drawer, open over it. */
  front?: string
}

/** The objects an extension keeps data on (agent door, objects). */
export type ObjectKind = 'desk' | 'pane'

export type ErrorCode =
  | 'unknown-slot'
  | 'session-missing'   // the agent no longer has the bound session
  | 'cwd-missing'       // the slot's folder does not exist
  | 'already-open'      // the bound session is running in another slot
  | 'unconfirmed'       // start refused: binding not confirmed; resend with choice (set-profile: restart refused)
  | 'spawn-failed'
  | 'handoff-refused'   // handoff refused: a pane runs inside tetherd and would die with it
  | 'bad-request'
  | 'unknown-profile'   // create/profile-delete named a profile that does not exist
  | 'invalid-profile'   // profile-save refused: the message lists every problem (Portuguese)
  | 'pause-active'      // pause-start refused: a batch is already pausing/paused/resuming
  | 'no-pause'          // the request needs an active batch and there is none
  | 'ronda-criterion'   // ronda-off refused: the ronda has a stop criterion (message = the stimulus); resend with force
  | 'ronda-unavailable' // ronda-set refused: the slot's agent takes no channel (a shell, an agent without one, a remote soul); message = why
  | 'agent-unavailable' // the slot's agent is not registered (its extension is off or gone); the slot is kept
  | 'unknown-proc'      // no background process by that name
  | 'proc-running'      // proc-start of a name that runs (the message says who started it)
  | 'proc-not-stopped'  // proc-forget of a live process
  | 'proc-host'         // the process host is unavailable or speaks another protocol version (message: what to do)
  | 'bad-adopt'        // proc-adopt refused: nothing was touched (message: why and what to do)
  | 'proc-waiting'      // stop/restart/forget refused (or a wait taken over): someone asked to wait (message: who, why, the way out)
  | 'proc-in-use'       // stop/restart/forget refused: others declared a use (message = the board: who, until when, what for, options)
  | 'port-busy'         // proc-start refused: a declared port listens already, or another live process declares it (message: who)
  | 'proc-exists'       // proc-start with a recipe from the remote portal for a name that has a process already; proc-restore over a name on the board
  | 'app-only'          // a request only the person's app makes (the reserve of agent resources)
  | 'with-user'         // stop/restart/forget from the remote portal refused: the person is typing in that slot
  | 'too-many'          // a creation from afar over its ceiling: per device or house, hourly or live
  | 'door-unavailable'  // the agent door is not live in this process (a satellite), or the owning extension left
  | 'door-no-pty'       // a door write to a slot with no process
  | 'no-suspend'        // the door's slots.sleep(suspended) of a pane the person marked "Não suspender" (layout noSuspendPanes)
  | 'not-agent'         // the door's slots.sleep of a shell: no session to resume, nothing to put to sleep
  | 'door-denied'       // the caller's identity does not match
  | 'unknown-verb'      // no contributed verb by that namespace and name
  | 'unknown-request'   // ext-request: no handler by that extension and name
  | 'machine-busy'      // decision-hold refused: an act on the machine did not end in time
  | 'auth-required'     // a request before the hello, or a hello without proof (a client older than protocol 2)
  | 'auth-failed'       // the hello's proof does not match this tetherd's key (or the client found no key to prove with)
  | 'daemon-outdated'

export type Reply =
  | {
      t: 'ok'
      id: number
      /** proc-list. */
      procs?: ProcState[]
      /** proc-info / proc-start / proc-stop / proc-restart. */
      proc?: ProcState
      /** proc-info: the last events, oldest first. */
      events?: ProcEvent[]
      /** proc-ports. */
      ports?: PortRow[]
      /** proc-memory: free and total memory of the machine tetherd runs on. */
      memory?: { freeMB: number; totalMB: number }
      /** proc-forget: something worth telling the caller (an adopted process was left running). */
      note?: string
      /** proc-problems / proc-problem. */
      problems?: ProcProblem[]
      /** proc-resources. */
      resources?: { active: number; closed: number; reserved: number }
      /** proc-empty: the processes that went for good. */
      names?: string[]
      /** proc-release: whether the caller had a use. */
      released?: boolean
    }
  | { t: 'error'; id: number; code: ErrorCode; message: string }

// ---------- ContributedProcRecipe ----------

/** A recipe with the extension that declared it. */
export interface ContributedProcRecipe { extension: string; recipe: ProcRecipeContribution }

// ---------- ProblemKind, ProblemState, ProblemOptionId and 4 more ----------

export type ProblemKind = 'port' | 'memory'

export type ProblemState = 'waiting-you' | 'with-agents' | 'snoozed' | 'resolved'

export type ProblemOptionId = 'move' | 'stop-holder' | 'stop-idle' | 'ask-owner' | 'agents'

/** One side of a problem: a process, who looks after it, and what it needs. */
export interface ProblemSide { proc: string; slotId?: string; who: string; needs: string }

export interface ProblemOption { id: ProblemOptionId; label: string; consequence: string; recommended?: true }

export interface ProblemStep { at: string; text: string; sub?: string }

/** A problem as the app shows it (the wire's `proc-problems`). */
export interface ProcProblem {
  /** 'port:8605', 'memory'. */
  id: string
  kind: ProblemKind
  /** 'A porta 8605 está em conflito'. */
  title: string
  /** One sentence on who wants what since when. */
  text: string
  state: ProblemState
  /** 'esperando você', 'com os agentes até 16:34', 'adiado até 17:20', 'resolvido'. */
  stateText: string
  /** The processes it is about; the first carries it (its row's badge, the detail that opens it). */
  procs: string[]
  sides: ProblemSide[]
  /** Empty once resolved. */
  options: ProblemOption[]
  timeline: ProblemStep[]
  /** What the person chose, once applied ('Parar hold e religar late'). */
  resolution?: string
}

// ---------- ProfileOption ----------

export interface ProfileOption {
  /** The key inside the extension's object in the profile. */
  key: string
  /** The checkbox's text. */
  label: string
  /** A sentence under it. */
  hint?: string
}

// ---------- ProfileView ----------

export interface ProfileView {
  id: string
  name: string
  /** The engine ('claude', 'soul', 'codex', 'shell'…). */
  agent: ProfileAgent
  /** The args added to every launch (a shell profile: its executable's args, then its own), as the editor's list shows them, secret-looking values masked. */
  args: readonly string[]
  /** The folder suggested for new panes of this profile. */
  cwd?: string
  /** A shell profile's executable (absent: tether's default shell). */
  shell?: string
  default?: true
  /** The args skip the agent's permission prompts. */
  unsafe?: true
  /** The names of the env variables the profile sets, sorted; the values never leave the core. */
  envNames: readonly string[]
  /** The extensions' options of the profile (`profile.extensions`), absent when it has none. */
  extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

// ---------- StatusState, StatusBadge, StatusMenuEntry and 3 more ----------

/** `idle` grey (nothing to do), `normal`, `ok` green (healthy and connected), `busy` accent (something is happening now), `warn` amber, `error` red. */
export type StatusState = 'idle' | 'normal' | 'ok' | 'busy' | 'warn' | 'error'

/** A number on the icon, a plain dot, or nothing. A zero or a negative number is no badge. */
export type StatusBadge = number | 'dot' | undefined

/** A row of the right-click menu (the same shape as `ContextMenuEntry`). */
export type StatusMenuEntry = { id?: string; icon: string; label: string; run(): void; danger?: boolean; disabled?: boolean; checked?: boolean } | 'sep'

/** What an extension registers for a declared status icon. */
export interface StatusItem {
  /** The id the manifest declared. */
  id: string
  /** The tooltip, asked on every (re)draw. */
  title(): string
  /** Fills the popover a click opens; called on every open and on every `update()` while it is open. */
  render(popover: HTMLElement): void
  badge?(): StatusBadge
  /** The icon's colour state; `normal` when absent. */
  state?(): StatusState
  /** The right-click menu. */
  menu?(): StatusMenuEntry[]
}

/** The disposable of a registration; `update()` asks the core to draw the item again (and its popover, if open). */
export interface StatusHandle extends IDisposable {
  update(): void
}

/**
 * A status icon as data (TetherUi.status.items): what the top bar draws of it now. `title` is its tooltip (the state in one
 * sentence), `badge` its number or dot (absent: none).
 */
export interface StatusView {
  id: string
  /** The extension that declared it. */
  extension: string
  icon: string
  title: string
  state: StatusState
  badge?: number | 'dot'
}

// ---------- Badge, AttentionRaise, AttentionHandle ----------

/** What an extension shows on its pad's icon or its system desk's pill. A zero count is no count; nothing set is no badge. */
export interface Badge {
  count?: number
  attention?: boolean
  tooltip?: string
}

/** What an extension passes to raise a seal on a pane (`paneId` and `slotId` name the same thing for a slot's pane). */
export interface AttentionRaise {
  paneId?: string
  slotId?: string
  message: string
  sticky?: boolean
}

/** The seal an extension raised: swap its text, resolve it (also dispose), hear the person click it. */
export interface AttentionHandle {
  readonly id: number
  update(patch: { message?: string }): void
  resolve(): void
  dispose(): void
  onDidActivate(listener: () => void): { dispose(): void }
}

// ---------- SurfaceHostState, SurfaceShieldEvent, SurfaceBinding ----------

/** What main reports about the surface, in the host element's CSS px. */
export interface SurfaceHostState {
  visibility: 'hidden' | 'shown' | 'parked'
  /** Where the page is drawn inside the element (the fitted page; the bands around it show the interface), or undefined before the first placement. */
  effective: Rect | undefined
  /** Page px → view px (the page is never enlarged: ≤ 1). */
  scale: number
}

/** The shield's input (the person tried to use the page): the point is in the host element's CSS px. */
export interface SurfaceShieldEvent {
  kind: 'down' | 'move' | 'wheel' | 'key'
  x: number
  y: number
  button?: number
  deltaX?: number
  deltaY?: number
  key?: string
  code?: string
}

export interface SurfaceBinding extends IDisposable {
  /** The last state main reported, if any. */
  state(): SurfaceHostState | undefined
  onState(listener: (state: SurfaceHostState) => void): IDisposable
  onShieldInput(listener: (input: SurfaceShieldEvent) => void): IDisposable
  /** Reads the element again and tells main (after a change no observer sees). */
  refresh(): void
}

// ---------- PanelFrameMeta, FramePane, PanelFrameRow and 3 more ----------

/** What the core keeps per frame key while the panel lives (layout.json `sidebars.meta`). */
export interface PanelFrameMeta {
  /** The panel's name as its tab showed it. */
  ownerLabel: string
  /** The desk the panel lived in. */
  deskId?: string
  /** When the frame's content last changed (ms since epoch). */
  updatedAt: number
}

/** A pane of a frame, as the manager lists it. */
export interface FramePane {
  id: string
  title: string
  component: string
  /** The file a note pane shows. */
  file?: string
  /** The address a browser pane shows. */
  url?: string
  /** The label ids in the pane's params (a pane with no slot). */
  labels?: string[]
}

export interface PanelFrameRow {
  key: string
  padId: string
  panelId: string
  /** The panel's name now (alive) or as last recorded (loose); '' when never recorded. */
  label: string
  deskId?: string
  loose: boolean
  empty: boolean
  panes: FramePane[]
  /** The panes that are not empty panes. */
  tabs: number
  /** The first real pane's title, or '' for an empty frame. */
  title: string
  updatedAt?: number
  /** The panel the Foco de Mesa is on owns it. */
  focused: boolean
}

export interface FrameDeskGroup {
  id: string
  name: string
  panels: PanelFrameRow[]
}

export interface PanelFrameTree {
  /** The desk on screen: the manager shows this desk's panels and loose frames (`forDesk`). */
  activeDeskId: string
  /** The frames whose panel is gone: content before empty, most recent first. */
  loose: PanelFrameRow[]
  /** Each desk (desk order) with the frames of its live panels. */
  desks: FrameDeskGroup[]
  /** The frames of live panels outside every desk (the drawer, a pad). */
  elsewhere: PanelFrameRow[]
}

/** What an operation changed, to undo it: each touched key's state and record before it (undefined = absent). */
export interface FrameSnapshot {
  entries: { key: string; state: unknown; meta: PanelFrameMeta | undefined }[]
}

// ---------- KbCommandInfo, FixedBinding, KeybindingsFileInfo ----------

/** A command as the shortcuts screen lists it. */
export interface KbCommandInfo { id: string; title: string; group?: string; danger?: boolean; displayChord?: Chord }

/** A row the screen shows but never edits: the editor's keys (Monaco), the native menu's, the pane's own. */
export interface FixedBinding { command: string; title: string; group: string; keys: Chord[] | null; label?: string; where: Where[]; source: 'editor' | 'nativo' | 'painel' }

/** The file as the core last read it: where it is, whether it failed to parse, the entries skipped. */
export interface KeybindingsFileInfo { path: string; error?: { message: string; line?: number }; warnings: string[] }

// ---------- Level, Where, KeyLike and 4 more ----------

/** Where a new pane is born relative to the focus: beside the pane, at the frame's edge, or in a new frame at the desk's edge. */
export type Level = 'pane' | 'frame' | 'desk'

/** Where a binding is the app's: the window (nothing special in focus), inside a terminal, inside a note's editor. */
export type Where = 'window' | 'terminal' | 'note'

/** The subset of KeyboardEvent the mapping needs (tests build it by hand). */
export interface KeyLike { ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean; code: string }

/**
 * One key as modifiers + `KeyboardEvent.code` (layout-independent: KeyT is the physical T). `mod` is the platform's
 * app modifier (Ctrl / Cmd), resolved by `concrete`; `ctrl` and `meta` are literal (Ctrl on the Mac too; Cmd or Win).
 */
export interface Chord { mod?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean; code: string }

export interface Keybinding {
  /** Concrete keys (no `mod`), one or two. */
  keys: Chord[]
  /** The command id, or PREFIX_COMMAND for the prefix row. */
  command: string
  where: Where[]
  source: 'default' | 'user'
}

export type Resolution =
  | { kind: 'command'; command: string; binding: Keybinding }
  | { kind: 'prefix'; next: Keybinding[] }
  | { kind: 'none' }

export interface KeyTable {
  readonly bindings: readonly Keybinding[]

  /**
   * What the keys pressed so far mean in a scope: a command (the LAST matching binding wins, as in VS Code, so the
   * user's file overrides the defaults), the prefix of longer chords, or nothing (the target keeps the key). A key
   * that is both a command and a prefix in the scope is the prefix (the single binding is shadowed; the screen warns).
   */
  resolve(pressed: readonly KeyLike[], where: Where): Resolution

  /** The prefix row for this first key (PREFIX_COMMAND) allows chords in the scope; a key without a row allows them. */
  prefixAllowed(first: KeyLike, where: Where): boolean

  /** The bindings that start with this key in the scope (what the pill lists while waiting). */
  continuations(first: KeyLike, where: Where): Keybinding[]

  bindingsOf(command: string): Keybinding[]

  /** The bindings on exactly these keys whose scope overlaps `where`, other than `except`'s. */
  usersOf(keys: readonly Chord[], where: readonly Where[], except?: string): Keybinding[]

  /** The hint shown next to a command: its first binding's label ("Ctrl+Shift+T", "Ctrl+K Ctrl+S"), '' when it has none. */
  hint(command: string, mac?: boolean): string
}

// ---------- AgentExitReason, AgentExit, AgentRemoval, MainAgents ----------

/** Why an agent stopped being alive. */
export type AgentExitReason = 'exited' | 'removed' | 'daemon-lost'

export interface AgentExit extends AgentInfo {
  reason: AgentExitReason
}

/** A slot that is gone for good, with the name it had when it went (empty when it was never known as an agent). */
export interface AgentRemoval {
  slotId: string
  name: string
}

export interface MainAgents {
  list(): AgentInfo[]
  get(slotId: string): AgentInfo | undefined
  /** An agent appeared, was renamed, changed profile, exited or was removed (the snapshot after the change). */
  onDidChange(listener: (agent: AgentInfo) => void): IDisposable
  /** An agent that was alive is not any more: its process ended, its slot was removed, or the daemon connection was lost. */
  onDidExit(listener: (e: AgentExit) => void): IDisposable
  /**
   * The daemon removed the slot for good (the pane closed, the slot forgotten), once per slot, alive or not. Unlike `onDidExit`,
   * a restart in place, a stop to resume later or a lost daemon never fire it.
   */
  onDidRemove(listener: (e: AgentRemoval) => void): IDisposable
}

// ---------- NoticeHandle, MainNotices ----------

export interface NoticeHandle extends IDisposable {
  update(message: string): void
  /** The notice is no longer needed. */
  resolve(): void
}

export interface MainNotices {
  raise(opts: { slotId?: string; message: string }): NoticeHandle
}

// ---------- MainDaemon ----------

/** One extension's way to its daemon half from Electron main. */
export interface MainDaemon {
  /** Asks the handler the extension's daemon half registered under `name`; rejects at once while main has no connection. */
  request<T = unknown>(name: string, args?: unknown): Promise<T>
  /** Hears every `events.emit(name, payload)` of the extension's daemon half, across reconnections. */
  onEvent<T = unknown>(name: string, listener: (payload: T) => void): IDisposable
  /** Runs now when main is connected, and again on every new connection. No timer, no polling. */
  onConnected(listener: () => void): IDisposable
  /** Runs every time main loses its connection to tetherd. */
  onLost(listener: () => void): IDisposable
}

// ---------- ActiveDesk, ExtDesks ----------

export interface ActiveDesk {
  id: string
  name: string
  /** The hue name of a work desk; null for a special desk (drawers, Browser). */
  color: string | null
  special: boolean
  /** `#rrggbb`, the real fill in the dark scheme (a special desk: its light grey). */
  hex: string
}

/** What `desks` offers an extension (main's TetherMain). */
export interface ExtDesks {
  /** The desk the person is on now; undefined until the window has told main. */
  active(): ActiveDesk | undefined
  /** The active desk changed (switched, renamed or recoloured). Not called for the value already current. */
  onDidChangeActive(listener: (desk: ActiveDesk | undefined) => void): IDisposable
}

// ---------- SlotCreate, KeyName, DoorSlots and 31 more ----------

export interface SlotCreate {
  /** 'claude' | 'soul' | 'codex' | 'shell' | an extension's agent. */
  kind: SlotKind
  cwd: string
  profileId?: string
  args?: string[]
  name?: string
  /** The extensions' options of the slot, validated by the server like the pipe's `create`. */
  ext?: unknown
  /** The desk (layout desk id) the pane should be born in. Becomes SlotMeta.paneRequest. Absent: a session with no pane, as today. */
  desk?: string
  /**
   * Default true. The process starts at once even when `desk` is a hibernated desk: only the pane sleeps there (the owner
   * needs the work running). No start is ever deferred to the desk's wake.
   */
  start?: boolean
  /** Who asked, for the trace: the agent slot the extension acts for. Goes to SlotMeta.createdBy. */
  onBehalfOf?: string
}

/** Named keys; the core maps them to bytes. Anything else goes through `write`. */
export type KeyName =
  | 'enter' | 'esc' | 'tab' | 'shift+tab' | 'backspace' | 'up' | 'down' | 'left' | 'right'
  | 'ctrl+c' | 'ctrl+d' | 'ctrl+u' | 'ctrl+e' | 'paste-start' | 'paste-end'

export interface DoorSlots {
  create(input: SlotCreate): Promise<SlotState>
  /** Raw bytes into the PTY. Rejects `door-no-pty` when the slot has no live process and none is coming. Counts as AGENT typing. */
  write(slotId: string, data: string, opts?: { answer?: boolean }): Promise<void>
  /** Named keys, in order, `gapMs` apart (default 0). `answer: true` declares them the answer to a permission card (activity, never a draft). */
  keys(slotId: string, keys: readonly KeyName[], opts?: { gapMs?: number; answer?: boolean }): Promise<void>
  /** Reads the screen without attaching and without resizing. `since`: an offset a previous read returned. */
  readScreen(slotId: string, opts?: { since?: number }): ScreenRead
  start(slotId: string, choice?: 'resume' | 'new'): Promise<SlotState>
  stop(slotId: string): Promise<SlotState>
  /**
   * Puts the slot back to sleep without the app: the same stop as the app's hibernation (`asleep`) or suspension (`suspended`),
   * the intent on disk before the kill; the app, when open, follows the intent into its layout. A stopped slot
   * only gets the intent. Refused: `with-user` (the person is typing in it), `not-agent` (a shell), `no-suspend` (`suspended`
   * of a pane the person marked "Não suspender"; hibernation stays allowed), `unknown-slot`.
   */
  sleep(slotId: string, want: 'suspended' | 'asleep'): Promise<SlotState>
  restart(slotId: string): Promise<SlotState>
  /** Stops and removes the slot and its pane (today's `forget`). */
  forget(slotId: string): Promise<void>
  rename(slotId: string, name: string): Promise<SlotState>
  /**
   * Rewrites the extensions' options of a slot (SlotMeta.ext): each extension named in `ext` has its options replaced, the others
   * stay. Validated by `parseSlotExt` (`bad-request`). The meta is on disk and the state is sent before the reply; a running
   * process is untouched (the launch middlewares read `ext` at the next start).
   */
  setExt(slotId: string, ext: unknown): Promise<SlotState>
  get(slotId: string): SlotState | undefined
  list(): SlotState[]
  /** Every change of a slot's state (the same SlotState the clients get): turn, attention, status. */
  onState(listener: (slot: SlotState) => void): IDisposable
  /** The pane is in an agent's hands; `undefined` gives it back to the user. Persisted in the slot's meta. */
  setHeld(slotId: string, held: SlotHold | undefined): Promise<void>
  /**
   * The person's first typing into a held pane, once per held period: a terminal answer (a chunk that starts with ESC) or
   * the agent's own writes do not count, a pane with no `held` never fires, and each `setHeld` arms it again.
   */
  onUserTyped(listener: (slotId: string) => void): IDisposable
  /**
   * No draft of the person's in the input box and USER_QUIET_MS of the person's silence (the delivery's interlock, read as
   * it is now, for the person alone: an agent's writes through the door do not count here, though the delivery waits for them).
   */
  userFree(slotId: string): boolean
  /** When (ms epoch) the person last typed into the slot; undefined when she never did. The agent's own keys do not count. */
  userTypedAt(slotId: string): number | undefined
  /** When (ms epoch) the slot's screen last received output bytes, always tracked; 0 if it never painted, undefined if the slot does not exist. */
  paintedAt(slotId: string): number | undefined
  /**
   * Output reached the screen of this one slot (every chunk, with no data: read the screen when it matters). Called in the middle of
   * the slot's output, so the listener only takes note and leaves. Costs nothing while nobody listens; ends with the slot too.
   */
  onOutput(slotId: string, listener: () => void): IDisposable
  /**
   * Before an act on the slot: when the app suspended its pane (an idle agent stopped to save resources), it is resumed and
   * this resolves once the agent is up ('running'), or the start settles without it, or a long timeout passes; then with the
   * slot's state. A slot that is not suspended resolves at once (a starting one once it runs). `why` goes to the log.
   */
  awake(slotId: string, why: string): Promise<SlotState | undefined>
}

/** What the extension that gives desks to agents tells the core, so the placement rule can ask it. */
export interface DoorAgentDesks {
  /** The desks the slot commands: those given to it as a live owner (and, later, those of the efforts it owns). */
  commands(slotId: string): string[]
  /** The last desk the slot opened something in, if it is still remembered. */
  lastUsed(slotId: string): string | undefined
  /** The slot made a pane be born in the desk. */
  opened(slotId: string, deskId: string): void
  /** Whether the desk lets an agent open and close panes in it. */
  mayOpen(deskId: string): boolean
  /** The desk's live owner, an agent's slot or a being's id. Absent: no being reaches any desk. One lookup: asked once per desk listed. */
  ownerOf?(deskId: string): string | undefined
}

export interface DoorDesks {
  /** The last map the app sent (from disk when the app is closed). `undefined` before the first one. */
  map(): DeskMap | undefined
  deskOf(paneId: string): DeskMapDesk | undefined
  /** The desk on the app's screen, as the last map said; `undefined` before one that says it. */
  onScreen(): string | undefined
  onDidChange(listener: (map: DeskMap) => void): IDisposable
  /** Asks for a terminal pane for an existing slot (`create` with `desk` does this itself). */
  requestPane(slotId: string, deskId: string): Promise<void>
  /**
   * The one answer to "in which desk is born what this agent opens": the affinity rule (`core/desk-affinity`) fed with the desks
   * the agent commands, the desk of its own pane, the last desk it opened something in, the desk on the screen and the map.
   * `pointed` is a desk id the caller chose on purpose. `undefined` only when there is no ordinary desk at all.
   */
  placeForAgent(slotId: string, pointed?: string): PlacementOfDeskAffinity
  /** The desk named by `ref` (id, or a name only one desk has); a `DoorError` (`bad-request`) when there is none or several, listing the ids. */
  pointed(ref: string): DeskMapDesk
  /** A pane was born in the desk by the agent: remembered as the agent's `lastUsed`. */
  agentOpened(slotId: string, deskId: string): void
  /** Something was opened in the desk where the pane was born (`deskId` absent: only the overall habit): folder and launch profile are remembered. Never throws. */
  noteHabit(deskId: string | undefined, what: { folder?: string; profileId?: string }): void
  /** The habits of the desk (`deskId` absent: its part is empty) and the overall ones (`core/desk-habits` is the rule that reads them). Empty when unreadable; never throws. */
  habitsOf(deskId?: string): Promise<{ desk: { folders: string[]; profiles: string[]; note?: { id: 'project' | 'home' | 'other'; folder?: string } }; global: { folders: string[]; profiles: string[]; note?: { id: 'project' | 'home' | 'other'; folder?: string } } }>
  /** Registers what the agent extension knows about desks (see `DoorAgentDesks`). One at a time. */
  useAgentDesks(provider: DoorAgentDesks): IDisposable
  /** Resolves once <home>/desks.json was read (at once in a satellite); `map()` before it may be undefined. */
  readonly ready: Promise<void>
}

export interface VerbCaller {
  /** The caller's slot; for a being (an agent living outside the tether), its id (`being-…`, see `being`). */
  slotId: string
  /** For a being, a synthetic state (no slot, no process, no folder): only its id and its name mean anything. */
  state: SlotState
  /** The way the call came in. */
  via: 'mcp' | 'cli'
  /** Identity proven by the slot's key (TETHER_SLOT_KEY). Always true over 'mcp'. */
  proven: boolean
  /** Present only when the caller is a being. The verb then runs in its scope: the door shows it only what the being reaches. */
  being?: { id: string; name: string }
}

export interface VerbResult {
  /** The text the agent reads (tool) or the CLI prints. */
  text: string
  /** Structured, for `--json` on the CLI and `structuredContent` on the tool. */
  data?: unknown
  isError?: boolean
}

export interface VerbContribution<A = Record<string, unknown>> {
  /** The extension's namespace, lowercase: 'agents', 'channel'. One per extension, unique across extensions. */
  ns: string
  /** 'send', 'list', 'read-screen'. */
  name: string
  /** For the agent (English, like the Browser's tools). */
  description: string
  /** For `tether help` (Portuguese). */
  help: string
  /** JSON Schema of `args` (an object): the tool's inputSchema and the source of the CLI's flags. */
  input: Record<string, unknown>
  /** JSON Schema of `data`. Only a tool that declares it gets `structuredContent`; without it the data goes as JSON text in `content`. */
  outputSchema?: Record<string, unknown>
  /** The text already carries everything an agent needs; the MCP door omits the data block. An outputSchema still wins (structuredContent is kept). The CLI `--json` is unaffected. */
  textComplete?: boolean
  /** On the CLI, which properties are positional, in order: `tether agents send <slot> <text>`. */
  positional?: readonly string[]
  /** Where it shows. Default: both. */
  exits?: readonly ('mcp' | 'cli')[]
  /** Offered to beings too (over MCP). Without it the verb does not exist for them: neither listed nor callable. */
  beings?: true
  run(caller: VerbCaller, args: A): Promise<VerbResult> | VerbResult
}

export interface DoorVerbs {
  register(verb: VerbContribution): IDisposable
  /**
   * A paragraph for the `instructions` of the `tether` MCP server, under the extension's header. `summary` is the extension's
   * one-line entry (at most 200 chars: what it is for and the skill or tool to read); the client cuts the whole text at a fixed
   * size, so the summaries always arrive and the paragraphs only while they fit.
   */
  instructions(text: string, summary?: string): IDisposable
}

export type DeliveryKind = 'message' | 'request' | 'notice'

export type DeliveryRole = 'user' | 'moderator' | 'owner' | 'member' | 'system'

export interface DeliveryMessage {
  kind: DeliveryKind
  /** The room (channel), when there is one. Short name, no spaces. */
  room?: string
  /** Who spoke: the shown name and the stable id (an agent's slotId, or 'user'). */
  from: { name: string; id: string; role: DeliveryRole }
  body: string
  /** To answer an earlier message. */
  inReplyTo?: string
  /** The names the message is addressed to (an address, not a secret: everyone in the room still hears it). */
  to?: readonly string[]
  /** The message's own id in its room, the same for every addressee (unlike the delivery id, one per addressee). */
  ref?: string
  /**
   * Reactions to the addressee's own lines that ride on this delivery (`38 ❓ codex · revisor; 36 ✅ Ana`), written by the
   * extension, never by who wrote the body: the `reactions` attribute inside, a part of the header when typed.
   */
  reactions?: string
  /**
   * The speech came from a device of the person (the pipe's client is `remote`), written by the extension from the record,
   * never by who wrote the body: the `from_afar="true"` attribute inside, `de longe` in the header when typed.
   */
  fromAfar?: boolean
  /**
   * A poll, written by the extension from its record, never by who wrote the body. On a `request` (the poll asked of the
   * addressee): `poll` is its type, `options` the numbered options, `closes` the deadline. On the result `notice` (to its
   * author): `poll` is the poll's ref, `closedBy` why it closed, `tally` the counts. Inside, the attributes `poll`, `options`,
   * `closes`, `closed_by`, `tally`; typed, parts of the header.
   */
  poll?: DeliveryPoll
  /**
   * A gap in what the addressee heard of the room (`10:42 a 11:05`, local hours): it was out of the conversation then and gets
   * nothing of it. Written by the extension from its record, never by who wrote the body: the `gap` attribute inside, `fora
   * <gap>` in the header when typed.
   */
  gap?: string
  /**
   * Said in a reserved conversation of the room: only the person and some agents hear it. Written by the extension from its record,
   * never by who wrote the body: the `reserved` attribute inside, `reservada` in the header when typed.
   */
  reserved?: boolean
  /**
   * A line the person shared with this agent (it was outside its windows): her name. Written by the extension, never by who wrote
   * the body: the `shared_by` attribute inside, `compartilhada por <name>` in the header when typed.
   */
  sharedBy?: string
  /**
   * What the message is about and how to open it. Written by the extension or the core, never taken from the body or from who wrote
   * it. Only a being's event carries it: the channel meta and the typed text of a pane do not.
   */
  about?: DeliveryAbout
}

/** What a message is about: `kind` is the word the reach is taught with (`pane`, `desk`, `channel`, `issue`, `board`) or the thing's own. */
export interface DeliveryAbout {
  kind: string
  id: string
  /** The verb that opens it, with the arguments complete. */
  open?: { ns: string; verb: string; args: Record<string, unknown> }
}

export interface DeliveryPoll {
  poll: string
  options?: string
  closes?: string
  closedBy?: string
  tally?: string
}

export type DeliveryState =
  | 'inside'   // delivered inside (the engine's channel)
  | 'typed'    // typed into the terminal
  | 'queued'   // waiting
  | 'dropped'

export interface DeliveryReceipt {
  id: string
  slotId: string
  state: DeliveryState
  at: string
  /**
   * `typed` only: the text was typed and not submitted (the person typed in between, or the engine's typist saw the Enter not
   * taken); the text stays in the box.
   */
  unsent?: true
}

/** One write of a typist: `waitMs` waits BEFORE the data (the Enter's delay is on the Enter's chunk). */
export interface TypistChunk { data: string; waitMs?: number }

/** What the terminal path hands a typist for one delivery. */
export interface TypistContext {
  readonly slotId: string
  /**
   * The only write a typist has, through the delivery's interlocks. Before the first byte of the delivery the terminal path's
   * conditions are checked again (held, alive, running, idle, not `waiting`, the user free, settled); before every chunk after
   * it, the pane still held, the process alive and the user silent since the first byte. A failed check writes nothing more
   * of this delivery, ever: it resolves `false` and every later call resolves `false` at once. `true`: all chunks written.
   */
  write(chunks: readonly TypistChunk[]): Promise<boolean>
  log(msg: string): void
}

/**
 * How one engine types and submits a delivery's text in its terminal, in place of its `typing`: a typist may
 * look at the screen and press Enter again until the engine took the text. `'unsent'`: the text may sit in the box, not
 * submitted (the receipt says `unsent`). A typist that wrote nothing leaves the item queued, whatever it answers or throws.
 */
export interface Typist {
  type(ctx: TypistContext, text: string): Promise<'sent' | 'unsent'>
}

export interface DoorDelivery {
  /** Turns delivery on for this extension: from then on the `tether` server is offered to agents even with no tool. */
  enable(): IDisposable
  /**
   * The typist of an engine (`SlotMeta.agent`: 'codex', 'soul'...) for the terminal path. One per engine: a later one replaces
   * it, and disposing removes only the one in place. None: the engine's `typing` (as before this seam).
   */
  useTypist(agent: string, typist: Typist): IDisposable
  /**
   * Never rejects for lack of a path: answers 'queued' and delivers when it can. `until` (ISO): a queued delivery still waiting
   * at that time is `dropped` instead of delivered late (a restart keeps it, on disk). A slot in a polite pause (`SlotPort.paused`)
   * receives nothing: the delivery waits in its queue, in order, until the pause lets go of the slot. `pausePass`: the pause's own
   * notice, which goes inside even then; honored only for the `pause` extension, ignored for any other.
   */
  deliver(slotId: string, msg: DeliveryMessage, opts?: { paths?: readonly ('inside' | 'terminal')[]; until?: string; pausePass?: boolean }): Promise<DeliveryReceipt>
  /** What waits for a slot (this extension's). */
  pending(slotId: string): DeliveryReceipt[]
  /** Takes out of the queue what still waits. */
  cancel(id: string): boolean
  onDidDeliver(listener: (r: DeliveryReceipt) => void): IDisposable
  /** How a slot receives now. */
  pathOf(slotId: string): 'inside' | 'terminal' | 'wait'
  /** The route a slot has, ignoring the interlock (busy, draft, settle): `pathOf` is the instant, `routeOf` is the road. */
  routeOf(slotId: string): 'inside' | 'terminal' | 'wait'
  /** Since when the tether's pause holds the slot (ISO): what it is sent waits, kept, until the person resumes. Undefined: not held. */
  pausedSince?(slotId: string): string | undefined
  /**
   * The slot's client has the tether's MCP tools: its MCP stream is open now or opened once in this daemon's life (sticky; a
   * client that has the tools but does not wake on a channel message, like Codex, counts). False means "not known", not "none":
   * a client that never opened its stream, or one the daemon has not seen since it started.
   */
  hasTools(slotId: string): boolean
  /**
   * Pure: the delivery leaves the slot's input box alone now. True only when no extension's item waits for the slot, none is
   * being typed, the last terminal delivery settled (DOOR_SETTLE_MS), and no `unsent` text of the tether's sits in the box
   * (cleared when the turn goes busy or the person types there). Another typist of the tether waits for it.
   */
  quiet(slotId: string, opts?: { ignoreDirty?: boolean }): boolean
  /** Whether `unsent` text of the tether's is known to sit in the slot's box (what `quiet` counts, unless `ignoreDirty`). */
  boxDirty(slotId: string): boolean
  /** A typist outside the delivery (a command) left text of the tether's in the box (`dirty`), or cleared it (`false`). */
  markDirty(slotId: string, dirty?: boolean): void
  /**
   * Reserves the slot's turn window for a typist of this extension (a command it will type itself): while the claim holds,
   * no delivery STARTS on the slot by any path (inside or terminal, busy turn or not; the queue keeps its order), and the
   * slot counts as claimed for the ronda (`DoorSeams.claimed`). A delivery already past its first byte finishes. The queue
   * stops counting against `quiet` (the claimer is the one that may type); typing, settle and unsent text still count.
   * `release(true)`: the claimer typed, so the slot settles (DOOR_SETTLE_MS) before anything else starts; `release(false)`:
   * nothing was typed. Idempotent; disposing the extension releases (false) what it still holds.
   */
  claim(slotId: string, why: string): DeliveryClaim
}

/** A reservation of a slot's window (DoorDelivery.claim). */
export interface DeliveryClaim {
  release(typed: boolean): void
}

export interface DoorAttention {
  /** `slotId`'s attention goes to `to` (another slot), not to the person. One route per slot; calling again replaces. Persisted in the meta. */
  route(slotId: string, to: string): Promise<void>
  unroute(slotId: string): Promise<void>
  routeOf(slotId: string): string | undefined
  /** The recipient saw it: clears the rerouted attention (the owner's `seen`). */
  seen(slotId: string): void
  /**
   * A conductor tells the core what the engine did not: `waiting` (a permission card on the screen) or `done` (the turn
   * ended, e.g. after an interrupt). The same core path as the engines' own reports; a route, if any, applies as usual.
   */
  signal(slotId: string, kind: 'waiting' | 'done'): void
}

/** A question to the person as an extension asks it in-process: the card's item without its id, kind and slot. */
export type PersonQuestion = Pick<AskWireItem, 'title' | 'body' | 'options' | 'defaultOption' | 'actions' | 'advanced'>

/** The person: the core's corner card, for an extension that asks on behalf of an agent, and the decisions that are hers alone. */
export interface DoorPerson {
  /**
   * Asks the person on behalf of `slotId` (the card draws that agent's identity) and resolves with what she did. Nothing is
   * delivered to the agent's channel: the caller tells the agent. The question never expires; the caller bounds its own wait.
   * Only `answered` may grant something. `replied` is her own `text` instead of a choice: grant nothing and give the agent the text.
   * Rejects when the door has no queue (a satellite, a door without `ask`) or the agent already has too many items open.
   */
  ask(slotId: string, question: PersonQuestion): Promise<AskAnswer>
  /**
   * A question only the person can answer is on her screen now (the app's, e.g. installing an extension): who can act on this
   * machine for an agent (the mouse, the keys, a control pressed by any other way) refuses every act while it is true.
   */
  deciding(): boolean
  /**
   * One is opening: `deciding()` is true already, and the question shows only after `settle` resolves, so it resolves when no
   * act this extension started is under way. Over the core's deadline (DECISION_SETTLE_MS), or rejecting, there is no question.
   */
  onDeciding(settle: () => void | Promise<void>): IDisposable
}

/** On the daemon: TetherDaemon.objects. Each extension sees only its own space. */
export interface DoorObjects {
  /** Resolves once <home>/objects was read (at once in a satellite); `get`/`entries` before it may answer empty. */
  readonly ready: Promise<void>
  get<T>(kind: ObjectKind, id: string, key: string): T | undefined
  /** `undefined` deletes the key. Any JSON. Written to <home>/objects/<ext>.json (temp + rename). */
  set(kind: ObjectKind, id: string, key: string, value: unknown): Promise<void>
  /** Every object of a kind that has the key: [id, value]. */
  entries<T>(kind: ObjectKind, key: string): [string, T][]
  onDidChange(listener: (e: { kind: ObjectKind; id: string; key: string; value: unknown }) => void): IDisposable
  /** An object ceased to exist (the pane was forgotten, the desk closed): its data was deleted. */
  onDidDrop(listener: (e: { kind: ObjectKind; id: string; data: Record<string, unknown> }) => void): IDisposable
}

export interface ReachTarget {
  /**
   * The core's: 'pane' and 'desk'; 'desks' with the id 'all' (it reaches and commands every desk and pane there is, whoever owns
   * them); 'house' with the id 'house' (the tether itself). An extension teaches its own.
   */
  kind: string
  id: string
}

/** Whether the being reaches the thing `id` of the kind; false for an id that does not exist. */
export type ReachResolver = (beingId: string, id: string) => boolean

/** What a being reaches. In a being's call `slots`, `desks` and `objects` already hide what it does not. */
export interface DoorReach {
  /** Teaches a kind of the extension's own. One resolver per kind. */
  teach(kind: string, resolver: ReachResolver): IDisposable
  /** False for an unknown kind or id: answer it exactly as what does not exist, same code and same words. */
  sees(beingId: string, target: ReachTarget): boolean
  /** The being whose call this code runs in; undefined in any other call. */
  current(): string | undefined
  /** Runs `fn` with the whole tether in sight, for work that is not the being's to see (e.g. handing what it said to every member of a room). */
  outside<T>(fn: () => T): T
}

/** Who asked, as the handler sees it: the asking client's kind from its hello ('app' | 'cli' | 'test' | 'remote'). */
export interface ExtRequestContext {
  client: string | undefined
  /** The asking connection's number in this tetherd: what answers only the connection that asked keys on. */
  conn?: number
}

/** The answer of `ext-request`: any JSON (it goes back as the reply's `result`); `undefined` sends no `result`. */
export type ExtRequestHandler<A = unknown> = (args: A, ctx: ExtRequestContext) => unknown | Promise<unknown>

export interface DoorRequests {
  /**
   * Answers the pipe's `{ t: 'ext-request', ext, name, args }` for this extension (`ext` is set by the core: one extension
   * never answers for another). One handler per name per extension: a repeated name throws. A handler that throws becomes
   * the request's error (a DoorError keeps its code, anything else is `bad-request`); the daemon carries on.
   */
  handle<A = unknown>(name: string, handler: ExtRequestHandler<A>): IDisposable
  /**
   * The connection numbered as `ExtRequestContext.conn` closed: for what an extension keeps per connection. A listener that
   * throws is logged and never stops the others. Disposed with the extension.
   */
  onConnClosed(listener: (conn: number) => void): IDisposable
}

/** Who an extension event goes to: `person` = the app and the remote portal only. */
export interface DoorEmitOptions { to?: 'person' }

export interface DoorEvents {
  /**
   * Sends `{ t: 'ext-event', ext, name, payload }` to every client of the pipe, `ext` set by the core. Fire-and-forget: a
   * no-op in a satellite and after the extension was disposed. `payload`: any JSON. `opts.to: 'person'`: only the clients the
   * person uses (`app` and `remote`), never a `cli` or `test` connection (what was said in a channel is hers, not every pipe's).
   */
  emit(name: string, payload?: unknown, opts?: DoorEmitOptions): void
}

/** What one daemon extension gets of the door (spread into TetherDaemon). */
export interface DoorApi {
  slots: DoorSlots
  desks: DoorDesks
  verbs: DoorVerbs
  delivery: DoorDelivery
  attention: DoorAttention
  objects: DoorObjects
  requests: DoorRequests
  events: DoorEvents
  person: DoorPerson
  reach: DoorReach
}

// ---------- AgentMcp, AgentContribution ----------

/** How this agent's CLI loads an MCP config file (`{ "mcpServers": {...} }`); absent = the agent takes no MCP servers. */
export interface AgentMcp {
  /**
   * `plan` with the servers of `configFile` added (a copy). The env those servers read is set by the caller on the plan.
   * Several extensions may inject into one plan (one repeated `--mcp-config` each, registration order). `servers` declares
   * the server names the file holds: a name already injected from another file throws McpNameCollisionError.
   */
  inject(plan: LaunchPlan, configFile: string, servers?: readonly string[]): LaunchPlan | Promise<LaunchPlan>
  /**
   * The CLI loads `{ "type": "http", "url", "headers" }` servers and expands `${VAR}` in their headers from its env
   * (httpMcpConfigOf). Then the extensions serve it from the daemon and the agent spawns no MCP
   * process; absent = the stdio files, as always.
   */
  http?: boolean
  /**
   * With `http`: false for a launch plan whose CLI cannot load an HTTP server (soul over -H lends the remote agent only the
   * stdio ones). That launch keeps the stdio files, as before `http`. Absent: every plan takes HTTP. Read it through `mcpHttpFor`.
   */
  httpFor?: (plan: LaunchPlan) => boolean
}

export interface AgentContribution {
  /** What goes in SlotMeta.agent / TetherEvent.agent: lowercase, never 'shell'. */
  name: AgentName
  /** Args tether decides per launch (flag -> why, in Portuguese); a profile must not carry them. */
  reservedArgs: Record<string, string>
  /** Env var with args appended to every launch by the daemon (dev/E2E: `--model haiku`). */
  envArgsVar?: string
  /** MCP servers a daemon extension offers to every AI agent (the Tether Bridge) reach this agent through here. */
  mcp?: AgentMcp
  /**
   * The CLI takes channel messages from an MCP server (Claude Code: `notifications/claude/channel`): the args that turn them
   * on for the server named `server`. Only with `mcp.http`: the daemon's ronda channel is an
   * HTTP server. Absent (and no `rondaPlan`) = the ronda is unavailable to the agent.
   */
  channel?: (server: string) => string[]
  /**
   * The CLI args that let the agent call the tools of the MCP server named `server` without asking, in this launch only. The
   * core adds them after the ronda's channel, for its own server, whose tools act only on the agent's pane. Absent: the CLI
   * takes no such arg (soul refuses `--allowedTools` outside `--print`), and it asks as usual.
   */
  toolLicense?: (server: string) => string[]
  /**
   * The args that turn on the channels of SEVERAL servers in one launch (the ronda's and the agent door's `tether`).
   * Absent: the core joins the values of `channel(server)` under the first flag.
   */
  channels?: (servers: readonly string[]) => string[]
  /**
   * The plan with the agent door's channel turned on, for a CLI whose channel flag cannot simply go first or depends on the
   * rest of the command line (soul: its plan may start with the script node runs, and `--channels` is refused next to a remote
   * host). Undefined: this launch takes no channel. Without the ronda it wins over `channel`/`channels` for the door's channel;
   * the ronda's channel needs `channel`, or `rondaPlan` next to this.
   */
  channelPlan?: (plan: LaunchPlan, servers: readonly string[]) => LaunchPlan | undefined
  /**
   * How this CLI takes a typed and submitted text (agent door delivery through the terminal): the chunks to write, each
   * after its wait. Absent: the core's default.
   */
  typing?: { submit(text: string): { data: string; waitMs?: number }[] }
  /**
   * An agent the person derived from another: the parts keyed by agent name (the conductor, the context
   * gauge) treat it as `base`; `configDir`, when set, is where its sessions live (else the base's own folder).
   */
  derived?: { base: string; configDir?: string; args?: string[]; env?: Record<string, string> }
}

// ---------- LaunchPlan ----------

/** What the launcher runs: the full command, already decided by the adapter. */
export interface LaunchPlan {
  command: string
  args: string[]
  cwd: string
  /** The COMPLETE environment for the child (the adapter starts from process.env and cleans what it must). */
  env: Record<string, string>
  /** MCP server names already injected into this plan, name -> config file (bookkeeping for collision checks; absent until a declared injection). */
  mcpServers?: Record<string, string>
  /**
   * How many of `args`, from the first, belong to the command itself (the agent's own args, a wrapper's subcommand): the
   * tether's leading flags (channels, skills) go after them, never between the command and them. Absent = 0.
   */
  lead?: number
}

// ---------- AgentName, ResumeRecipe, SlotCreator and 3 more ----------

/** An agent in the registry: 'claude', 'soul' or an extension's. Never 'shell'. */
export type AgentName = string

/** Exactly how to reopen a session: run `<agent> ...args` in `cwd`, with `env` added. */
export interface ResumeRecipe {
  cwd: string
  args: string[]
  env?: Record<string, string>
}

/** Who created a slot. `person`: the user (the app, the CLI, the portal). `agent`: through the agent door, or a CLI call that names a known agent slot. */
export interface SlotCreator {
  kind: 'person' | 'agent'
  /** Agent: the extension that created it (door) or 'cli'. */
  ext?: string
  /** Agent: the slot the agent runs in, when known. */
  slotId?: string
  /** Agent: that slot's name when it was created. */
  name?: string
}

/** The slot's identity, written once at creation: <home>/slots/<slotId>.json */
export interface SlotMeta {
  v: 1
  slotId: string
  name?: string
  /** 'shell' = plain shell slot (no session, never emits events). */
  agent: AgentName | 'shell'
  /** Folder the slot was created in. The binding's cwd wins once there is one. */
  cwd: string
  /** Extra agent args given at creation (e.g. soul's -a/-H). Kept for new sessions of this slot. */
  args: string[]
  createdAt: string
  /** The launch profile applied, as it is now, on every start. Absent on slots created without one. */
  profileId?: string
  /** Snapshot of the profile's launch args/env from its last run: used when the profile no longer exists. */
  profileArgs?: string[]
  profileEnv?: Record<string, string>
  /**
   * This slot's own args in place of the profile's (the chooser's "só desta vez"): they REPLACE the profile's launch args
   * (for a shell, the executable included); the profile's env and engine still apply. Never written to the profile.
   */
  launchArgs?: string[]
  /**
   * The installed version the current (or last) run was launched from, written by tetherd at launch: its folder stays
   * while the pane lives. Absent: not a versioned install, or a run from before the field existed.
   */
  bornVersion?: string
  /** ISO time the last run ended (written by tetherd on exit, cleared on launch). */
  endedAt?: string
  /** Agent door: the extension that created the slot and the agent slot it acted for (mirrored in SlotState). */
  createdBy?: { ext: string; slotId?: string }
  /** Who made this slot: the person, or an agent (its extension, slot and name when known). Absent on slots from before the field existed: never backfilled. */
  creator?: SlotCreator
  /** ISO time the person last typed into this slot (keys from a person's client; never agent sends nor output). Written at most once a minute. Absent: never recorded. */
  lastPersonInputAt?: string
  /** The first thing submitted to the slot (Enter), as one trimmed line of at most 120 characters. Never set on shell slots (what is typed there may be a secret). Absent: nothing submitted yet, a shell, or the slot predates the field. */
  conversationStart?: string
  /** Whether anything was ever submitted to the slot: false at creation, true at the first submission. Absent on slots from before the field existed. */
  hadConversation?: boolean
  /**
   * The slot came by sync from a machine where it had a conversation, which did not travel. Set at import, gone at the
   * first submission here. It travels on as `hadConversation` when this machine exports the slot.
   */
  conversationElsewhere?: true
  /** Agent door: a terminal pane is asked for in this desk; written before `create` answers, cleared by a desk map that shows the slot. */
  paneRequest?: { deskId: string }
  /** The desk the slot was born on (id and name then): set at creation when the request names a desk, else at the first desk map that shows the slot. Never changed; absent on older slots (never backfilled). */
  originDesk?: { id: string; name: string }
  /** Born with no desk named: the first desk map that shows the slot records `originDesk` and clears this. Absent on older slots. */
  originPending?: true
  /** Agent door: the pane is in an agent's hands (`ext` says so, `by` is the holder's slotId). Absent: with the user. */
  held?: { ext: string; by: string }
  /** Agent door: the slotId this slot's attention is rerouted to. */
  attentionTo?: string
  /**
   * The slot's lifecycle intent, kept by tetherd (see SlotWant). Absent: a slot from before the field existed, never
   * relaunched at boot.
   */
  want?: SlotWant
  /** Boot relaunches in a row that did not prove healthy (crash-loop guard); cleared by a healthy run or a manual start. */
  bootTries?: number
  /** The extensions' options for this slot, given at creation, e.g. `{ computer: { serve: true } }`. */
  ext?: Record<string, Record<string, unknown>>
  /** The emblem the person put on the agent: an id of the app's emblem library (layout.json `emblems`). Absent: none. */
  emblem?: string
  /** The hue the person chose for the agent (HSL, integer 0..359). Absent: the one derived from the slot id (agentHue). */
  hue?: number
  /** Ids of the labels on the pane (catalog: layout.json `labels`; unknown ids are ignored). `[]`: cleared, so sync clears it elsewhere too. Absent: never set. */
  labels?: string[]
}

/**
 * What the slot should be doing, whatever process runs it now:
 * - run:       running; tetherd relaunches it at boot when it is not up
 * - asleep:    hibernated; only an explicit start wakes it
 * - suspended: stopped to save resources; comes back when used
 * - ended:     the user (or the owner, through the door) ended it
 */
export type SlotWant = 'run' | 'asleep' | 'suspended' | 'ended'

/** The slot's current session, derived from its events. */
export interface Binding {
  slotId: string
  agent: AgentName
  sessionId: string
  cwd: string
  resume?: ResumeRecipe
  title?: string
  /** ts of the `start` event that made this the active session. */
  since: string
  /** true when it came from an agent event; false when inferred (never resume an unconfirmed binding silently). */
  confirmed: boolean
  /** The last event seen for this session was `end`. */
  ended: boolean
}

// ---------- RemoteCatalogEntry ----------

export interface RemoteCatalogEntry {
  /** The id of the extension that declares it. */
  extension: string
  kind: 'paneType' | 'feature'
  id: string
  use: RemoteUse
  /** The name the remote app shows: a feature's `title`, a pane type's `remoteTitle` (always set for 'item' and 'chat'). */
  title?: string
  /** A Phosphor icon name: a feature's `icon`, a pane type's `remoteIcon`. */
  icon?: string
}

// ---------- ProfileAgent, ShellCommand, Profile ----------

export type ProfileAgent = AgentName | 'shell'

export interface ShellCommand {
  /** The executable (absolute path or a name found on PATH). */
  command: string
  args: string[]
}

export interface Profile {
  /** Stable slug, derived from the name at creation and never changed by a rename. */
  id: string
  name: string
  agent: ProfileAgent
  /** Args added to every launch, before the slot's own args. For a shell profile: args after the shell's own. */
  args: string[]
  /** Env vars added to the launch (claude: after the CLAUDE* strip, so an explicit CLAUDE_CONFIG_DIR survives). */
  env?: Record<string, string>
  /** Folder suggested for new slots of this profile. */
  cwd?: string
  /** Shell profiles: the executable and its args (absent = tether's default shell). */
  shell?: ShellCommand
  /** The profile new slots of this agent get when none is chosen (at most one per agent). */
  default?: boolean
  /**
   * Per-extension options of this profile, by extension id (`extensions.browser.serveToAgents`). Opaque to the core: each
   * extension reads and validates its own keys; the editor writes what the extensions' `profiles.registerOption` declare.
   */
  extensions?: Record<string, Record<string, unknown>>
}

// ---------- ContextQuery, ContextListFilter, ContextPage ----------

/** What the extensions see as `api.context`: memory only, synchronous. */
export interface ContextQuery {
  /** The slot's gauge (an `unknown` one before the first read), undefined for a slot that is not an agent the service reads. Data older than STALE_MS asks for a refresh; the answer is the cache, now. */
  get(slotId: string): ContextGauge | undefined
  /** Several or all gauges. `slots` narrows, `since` keeps entries with a higher `rev`, `limit` caps; `next`, present only when more follow, is the `after` of the next page. Slots never read are queued (cold batch). */
  list(filter?: ContextListFilter): ContextPage
  /** One slot, waiting up to `waitMs` for the refresh when its data is older than STALE_MS; the cache when the wait runs out. Never used for a batch. */
  fresh(slotId: string, waitMs?: number): Promise<ContextGauge | undefined>
  /** The "Contexto" pad's extras of the slot's last read (memory only; never part of the tool's answer). */
  extras(slotId: string): ContextExtras | undefined
  /**
   * The composition a soul/hands slot measured on its last turn, for the "Contexto" pad only: kept for the last few slots asked
   * and read again on the `context` lane only when the slot's last `context` line moved. undefined for other engines or before
   * the first measured turn.
   */
  composition(slotId: string): Promise<ContextComposition | undefined>
}

/**
 * `after`: the `next` of the previous page, an opaque cursor; the page starts past it. The order is the order slots were first
 * seen (with `slots`, the caller's order), so a cursor survives the removal of the slot it points at.
 */
export interface ContextListFilter { slots?: readonly string[]; since?: number; limit?: number; after?: string }

export interface ContextPage { rev: number; items: ContextGauge[]; next?: string }

// ---------- JsonSchema ----------

/** A JSON Schema, as it travels. It may use the shapes the validation of a call knows. */
export type JsonSchema = Record<string, unknown>

// ---------- IconName ----------

export type IconName =
  | 'app-window' | 'arrows-clockwise' | 'arrows-out' | 'squares-four' | 'arrows-in-line-vertical' | 'arrows-out-simple' | 'arrows-in-simple' | 'bug'
  | 'paper-plane-tilt' | 'arrow-clockwise' | 'arrow-u-up-left' | 'hand-grabbing' | 'map-trifold' | 'list-numbers' | 'sort-ascending'
  | 'arrow-elbow-down-left' | 'arrow-counter-clockwise' | 'link' | 'link-simple' | 'chat-circle-dots' | 'check-circle' | 'pause-circle' | 'link-break'
  | 'arrow-square-out' | 'caret-down' | 'caret-up' | 'corners-out' | 'corners-in' | 'circle-fill' | 'circle' | 'radio-button-fill' | 'eye-closed'
  | 'eye-slash' | 'eye-slash-fill' | 'circle-half' | 'clock-counter-clockwise' | 'timer' | 'folder-open' | 'file-plus' | 'folder-plus' | 'target'
  | 'push-pin' | 'lock-simple' | 'push-pin-fill' | 'files' | 'ghost' | 'hand' | 'hourglass' | 'info' | 'play' | 'plugs' | 'puzzle-piece' | 'tag'
  | 'plugs-connected' | 'pause' | 'plus' | 'power' | 'question' | 'sparkle' | 'square-split-horizontal' | 'square-split-vertical' | 'stop-circle'
  | 'terminal-window' | 'trash' | 'tray' | 'warning' | 'smiley' | 'paperclip' | 'chart-bar' | 'x' | 'x-circle' | 'check' | 'copy' | 'bell' | 'bell-slash'
  | 'clock' | 'swap' | 'folder' | 'list' | 'minus' | 'minus-circle' | 'pencil-simple' | 'shield-warning' | 'sliders-horizontal' | 'bookmarks-simple'
  | 'star' | 'star-fill' | 'tabs' | 'keyboard' | 'arrow-line-left' | 'square-half' | 'columns' | 'arrow-line-right' | 'arrow-line-up' | 'arrow-line-down'
  | 'palette' | 'text-aa' | 'cards' | 'selection' | 'lightning' | 'sun' | 'moon' | 'tray-arrow-down' | 'tray-arrow-up' | 'rows' | 'dots-three'
  | 'magnifying-glass' | 'magnifying-glass-plus' | 'magnifying-glass-minus' | 'broom' | 'file-magnifying-glass' | 'tree-view' | 'list-checks'
  | 'list-bullets' | 'code' | 'arrows-out-line-vertical' | 'stop' | 'checks' | 'book-open' | 'git-diff' | 'funnel' | 'flag' | 'caret-right'
  | 'arrow-left' | 'sign-out' | 'arrow-right' | 'arrow-up' | 'arrow-down' | 'note-pencil' | 'eye' | 'sidebar-simple' | 'arrows-left-right'
  | 'clipboard-text' | 'clipboard' | 'chats-circle' | 'user-plus' | 'user' | 'users' | 'user-minus' | 'speaker-slash' | 'speaker-high' | 'ear'
  | 'ear-slash' | 'lock-key' | 'lock' | 'prohibit' | 'globe-simple' | 'chalkboard-simple' | 'clipboard-text-fill' | 'app-window-fill'
  | 'globe-simple-fill' | 'chalkboard-simple-fill' | 'files-fill' | 'floppy-disk' | 'file-text' | 'text-align-left' | 'file' | 'file-ts' | 'file-tsx'
  | 'file-js' | 'file-jsx' | 'file-md' | 'file-css' | 'file-html' | 'file-py' | 'file-rs' | 'file-sql' | 'file-vue' | 'file-svg' | 'file-csv' | 'file-c'
  | 'file-cpp' | 'file-c-sharp' | 'file-image' | 'file-pdf' | 'file-zip' | 'file-lock' | 'brackets-curly' | 'gear-six' | 'diamond' | 'scales' | 'bird'
  | 'feather' | 'moon-stars' | 'hexagon' | 'flower-lotus' | 'terminal' | 'pulse' | 'gauge' | 'robot' | 'crown-simple' | 'leaf' | 'arrow-u-down-left'
  | 'device-mobile' | 'qr-code' | 'monitor' | 'monitor-fill' | 'brand' | 'pad-docked' | 'pad-floating'

// ---------- SelectInit, SelectButton ----------

export interface SelectInit {
  rows: readonly SelectRow[]
  value: string
  onChange?(value: string): void
  /** What the select is about ("Dono"): a screen reader reads it with the current choice; `data-label` carries it. */
  label: string
  /** Shown when no option has the value. */
  placeholder?: string
  icon?: HTMLElement
  disabled?: boolean
  className?: string
}

export interface SelectButton {
  /** Its DOM `value` always repeats the select's. */
  readonly element: HTMLButtonElement
  /** The options there are, in order. */
  readonly options: readonly SelectOption[]
  value: string
  disabled: boolean
  onChange: ((value: string) => void) | undefined
  /** Swaps the options without recreating the button; `shown` stands in for a current value the menu does not offer. */
  setOptions(rows: readonly SelectRow[], shown?: SelectOption): void
  open(): void
  focus(): void
}

// ---------- PendingItem, Pending, PaneWork and 2 more ----------

/**
 * One thing that would be lost. `id` is stable while the pending content stays the same and changes with it (a field plus a
 * local revision): it is how something new is noticed right before a removal. `label` is short, in Portuguese, without
 * what was typed ("mensagem não enviada"). `movable: false`: it cannot be given back, so moving asks first (an operation
 * in progress, an answer to a page's `prompt()`, an environment variable's value). `mustSave`: it saves by itself (through
 * `settle`), so the person is never asked to discard it: until it is saved the pane neither closes nor moves, whatever
 * `movable` says. `saves`: the content's `savePending` writes it when the person chooses to save in the question (a text given
 * back, a dialog with something in it); without a `savePending`, it is dropped.
 */
export interface PendingItem {
  id: string
  label: string
  movable: boolean
  mustSave?: true
  saves?: true
}

/** What is pending, or that there is no way to know (which always asks). */
export type Pending = readonly PendingItem[] | 'unknown'

/** A content that can lose something implements this (it is found at `PaneShell.content`). */
export interface PaneWork {
  /** Only what differs from its original value, and the operations in progress. Synchronous and cheap: it is read often. */
  pending(): Pending
  /** Only for what saves by itself (a note). False: it could not be saved, the pane stays open. */
  settle?(): Promise<boolean>
  /**
   * Only at the person's choice ("Salvar e fechar", "Salvar e mover"): writes every item it marked `saves`, as the content's
   * own save would (the same checks, the same answer). True once all of them are written; false (or an error) keeps the pane
   * where it is. It bounds its own wait under the core's `SETTLE_MS`. What is not saved here is never `saves`: a message
   * not sent, an answer not given travels or is discarded.
   */
  savePending?(): Promise<boolean>
  /** Synchronous and in memory only (it may hold a File, a Blob, the base). Comes with `restore`, or nothing is movable. */
  capture?(): unknown
  /**
   * Takes a draft back; false = it did not. A content that loads later keeps the draft and applies it when it is ready.
   * After a false (or an error) the same draft may come again: what was already put back must not be put back twice.
   */
  restore?(draft: unknown): boolean
  /** Suspends saving on blur, right before the removal; the function undoes it, if the pane ends up staying. */
  leaving?(): () => void
}

/** How a type answers: its instances implement `PaneWork`, or there is nothing to lose (with the reason in writing). */
export type PaneWorkDeclaration = 'content' | { none: string }

/** One content of a sum. `key` is unique in it and the same in the rebuilt instance: that is how each part finds its draft. */
export interface WorkPart {
  key: string
  work: PaneWork
}

// ---------- PaneTabPane, PaneTabMark, PaneTabStatus and 3 more ----------

/** The pane a tab belongs to. */
export interface PaneTabPane {
  id: string
  title: string | undefined
  params: Record<string, unknown>
}

/** What the tab shows besides its icon, title and tooltip. One of each kind; the core picks the place, the order and the look. */
export type PaneTabMark =
  /** The tetherd's pause holds the agent: held (stopping, or idle) or stopped (waits to be resumed). */
  | { kind: 'pause'; state: 'held' | 'stopped'; tip: string }
  /** The shield: the agent runs without asking for permission. */
  | { kind: 'unsafe' }
  /** The agent's ronda is on. */
  | { kind: 'ronda'; tip: string }
  /** "Não suspender". Not a fixed tab (see `PaneTabView.fixed`). */
  | { kind: 'no-suspend' }
  /** The agent who has the pane: its emblem or its letter, with its engine (a slot kind; '' when unknown) on the corner. */
  | { kind: 'owner'; agent: string; name: string; engine: string; tip: string; ended?: boolean }
  /** The person has the pane, in a kind of pane that agents may have too. */
  | { kind: 'person'; name: string; tip: string }
  /** Seen or typed into from afar; the core draws it again when it ends. */
  | { kind: 'afar'; afar: AfarFact }
  /** Something nobody has seen: a quiet ring, with no number. */
  | { kind: 'unread'; tip: string }
  /** How many things wait for the person. It speaks for the orange seal of the same pane, which then does not show. */
  | { kind: 'count'; count: number; tip: string }
  /** What is typed is not saved yet. */
  | { kind: 'saving' }
  /** The state of a process. */
  | { kind: 'process'; state: 'live' | 'idle' | 'warn'; tip: string }

/** The pane's state: the dot before the ×. `running` is the normal one and shows nothing. */
export type PaneTabStatus = 'running' | 'queued' | 'starting' | 'exited' | 'unconfirmed' | 'error' | 'asleep' | 'suspended' | 'loading' | 'acting'

/** What a type says of one of its tabs now. Everything has a default, so an empty view is a right tab. */
export interface PaneTabView {
  /** Default: `PaneType.icon`. */
  icon?: IconName
  /** An image in the icon's place (a favicon); the icon stands in for one that does not load. */
  image?: string
  /** Default: the pane's title. */
  title?: string
  /** Default: the title. The lines of the pane's attention come after it. */
  tooltip?: string
  /** A quiet icon and title (the empty pane). */
  muted?: boolean
  /** A tab that stays: it wears a pin with this tooltip and has no ×. */
  fixed?: { tip: string }
  status?: { kind: PaneTabStatus; tip?: string }
  marks?: readonly PaneTabMark[]
  /** When (as Date.now()) the view changes by itself: the core reads it again then, with the one timer of the tab. */
  repaintAt?: number
}

/** The inline rename's field. */
export interface PaneTabRename {
  value: string
  placeholder?: string
  hint?: string
  aria: string
  /** The part selected at first; default: everything. */
  select?: [number, number]
}

/** A pane type's tab (PaneType.tab). Every part is optional: what is missing has the core's default. */
export interface PaneTabSpec {
  /** What the tab shows now: a pure, cheap read (it runs on every refresh). */
  describe?(pane: PaneTabPane): PaneTabView
  /** Calls `changed` when what `describe` says of the pane may be different; disposed with the tab. */
  onDidChange?(id: string, changed: () => void): IDisposable
  /** The ×: its tooltip (and accessible name, when `aria` is not given) and what it does. Default: "Fechar", closing the pane. */
  close?: { label: string; aria?: string; run(id: string): void }
  /** The double click and F2. `begin` undefined: not now. `commit` gets the trimmed text, only when it changed. */
  rename?: {
    begin(id: string): PaneTabRename | undefined
    commit(id: string, value: string): void
  }
}

// ---------- PeekMode ----------

/** How a pane type takes part in the quick view; absent = `'lend'`. */
export type PeekMode = 'lend' | 'fresh' | 'none'

// ---------- QuickSize, QuickAbilities, QuickFrame ----------

export type QuickSize = 'docked' | 'large'

/** What the docked card may do on the tier it is shown on right now. */
export interface QuickAbilities {
  /** The "Ampliar" button exists. */
  expand: boolean
  /** The docked card can be dragged by its header. */
  move: boolean
}

/** What the host of a docked card gives besides its anchor: the area it lives in (the large box, the drag's bounds) and its abilities now. */
export interface QuickFrame {
  area: HTMLElement
  abilities(): QuickAbilities
}

// ---------- LineColumn ----------

/**
 * `file:42` / `file:42:7`: a line, and a column when given. `endLine`/`endColumn` (1-based, end exclusive, UTF-16 units
 * like Monaco's columns) turn the position into a selected range; `endColumn` without `endLine` ends on `line`.
 */
export interface LineColumn { line: number; column?: number; endLine?: number; endColumn?: number }

// ---------- LinkHow ----------

/** How a followed link opens. */
export type LinkHow = 'open' | 'peek' | 'view' | 'external'

// ---------- LinkifyKind, LinkifyMember ----------

/** The kinds of link linkify finds. */
export type LinkifyKind = 'url' | 'path' | 'speech' | 'channel' | 'mention'

/** A member of the place, as `@name` names it: its display name and the agent's slot id. */
export interface LinkifyMember { id: string; name: string }

// ---------- AgentProfile, AgentInfo ----------

export interface AgentProfile { id: string; name: string }

/** The part of an agent every host can answer. */
export interface AgentInfo {
  slotId: string
  /** The agent's kind ('claude', 'soul'…); never 'shell'. */
  kind: string
  /** The short name the pane's tab shows: the slot's name, else its session title, else its folder's name. */
  name: string
  profile?: AgentProfile
  /** A process runs (or is about to: queued, starting). False once it exited, failed or waits for the person's choice. */
  alive: boolean
}

// ---------- PortRow ----------

export interface PortRow {
  port: number
  listening: boolean
  /** Who listens (listening rows). */
  owner?: { proc?: string; pid: number; exe?: string }
  /** The listener is not in the tree of any managed process. */
  outside?: true
  /** Managed processes that declare this port. */
  declaredBy?: { name: string; status: ProcStatus }[]
}

// ---------- ChooserScope, ChooserSourceItem, ChooserSourceResult ----------

/** 'all' is "Tudo"; the rest are the types of the rail. */
export type ChooserScope = 'all' | 'profile' | 'note' | 'web' | 'file' | 'channel' | 'screen' | 'issue' | 'board'

/** One row a source gives a type (the browser's recent tabs, the channels, the screens, the recent files). */
export interface ChooserSourceItem {
  /** Unique in its source; the row's id is `src:<scope>:<id>`. */
  id: string
  name: string
  hint: string
  icon: string
  /** The heading the row is listed under ("Guias recentes", "Canais"). */
  section: { label: string; icon: string }
  keywords?: readonly string[]
  /** The texts that name this row and no other ("#16", "16"): typed whole, the row comes first. */
  exact?: readonly string[]
  primary?: boolean
  tag?: string
  /** A seal beside the name, in the accent ("novo"). */
  seal?: string
  badge?: string
  /** What the open button says ("Abrir guia", "Criar canal…"); default "Abrir <name>". */
  button?: { verb: 'create' | 'open'; name: string }
  /** A file: the core opens it with its viewer (the source has nothing to do). */
  path?: string
  /** A row that does something (a picker) instead of naming a thing that exists: listed above the existing ones. */
  action?: boolean
}

/** What a source answers: its rows now, or later (a request to the daemon). */
export type ChooserSourceResult = readonly ChooserSourceItem[] | Promise<readonly ChooserSourceItem[]>

// ---------- RemoteSurfaceBridge ----------

export interface RemoteSurfaceBridge {
  send(channel: string, raw: unknown): void
  invoke(channel: string, raw: unknown): Promise<unknown>
}

// ---------- Ronda ----------

export interface Ronda {
  v: 1
  intervalMs: number
  /** Extra text appended to the default nudge (assembled by the agent). */
  nudge?: string
  /** Stop criterion: with one, `off` asks the agent whether it was met before switching off (unless forced). */
  criterion?: string
  /** Which of the two texts the person put from afar (the remote device), not the agent: the channel says so. A text set locally later clears its mark. */
  setBy?: { nudge?: 'remote'; criterion?: 'remote' }
  createdAt: string
  /** ISO: when the next nudge is due. */
  nextAt: string
  /** ISO: the last nudge typed. */
  lastAt?: string
}

// ---------- ContextFreshness, ContextSource, ContextCompactions and 2 more ----------

/** `live`: pushed during this answer; `last-response`: the model's last answer (mid-turn too); `last-turn`: the end of the previous turn; `unknown`: no data yet. */
export type ContextFreshness = 'live' | 'last-response' | 'last-turn' | 'unknown'

export type ContextSource = 'statusline' | 'rollout' | 'events:context-state' | 'events:context'

export interface ContextCompactions {
  count: number
  lastAt?: string
  lastPreTokens?: number
  lastPostTokens?: number
  /** Counted since this run of the engine started (soul), not over the whole session. */
  sinceStart?: boolean
}

export interface ContextGauge {
  slotId: string
  engine: string
  model?: string
  usedTokens?: number
  windowTokens?: number
  /** The reference: usedTokens / windowTokens * 100, one decimal. Present only when both are known. */
  usedPercent?: number
  leftPercent?: number
  autoCompact?: { enabled: boolean; thresholdTokens?: number; thresholdPercent?: number; untilPercent?: number }
  level?: 'normal' | 'warning' | 'error'
  compactions?: ContextCompactions
  compacting?: boolean
  pendingCompact?: boolean
  /** The engine's own numbers, as it shows them. */
  engineReported?: { usedPercent?: number; leftPercent?: number }
  /** The ruler and the engine's number differ by more than DISCREPANCY_POINTS. */
  discrepancy?: boolean
  sessionId?: string
  /** When the engine produced the data (ISO). Absent while `freshness` is `unknown`. */
  measuredAt?: string
  /** When the service last read the files (ISO). Absent before the first read. */
  readAt?: string
  freshness: ContextFreshness
  source: ContextSource
  /** The service's counter: rises at every change of this entry (0 = never published). */
  rev: number
}

/**
 * What only the "Contexto" pad shows beside the gauge, never in the tool's answer: the engine's own labels and spend. Claude:
 * from the statusline summary; codex: the effort of the rollout; soul/hands: the credits of the last `context` line.
 */
export interface ContextExtras {
  /** The engine's display name of the model (Claude), when it differs from the id. */
  modelName?: string
  effort?: string
  costUsd?: number
  credits?: number
  exceeds200k?: boolean
}

// ---------- CompositionCategory, CompositionFile, CompositionItem and 2 more ----------

export interface CompositionCategory { name: string; tokens: number; percent: number | undefined; approx: boolean }

export interface CompositionFile { path: string; kind: string; tokens: number }

export interface CompositionItem { name: string; source: string; tokens: number }

export interface CompositionTool { server: string; name: string; tokens: number }

export interface ContextComposition {
  categories: CompositionCategory[]
  maxTokens: number | undefined
  memoryFiles: CompositionFile[]
  skills: CompositionItem[]
  agents: CompositionItem[]
  mcpTools: CompositionTool[]
  /** Epoch ms of the measured turn. */
  at: number
}

// ---------- SelectOption, SelectHeading, SelectRow ----------

/** One choice. `value` is what the caller keeps; `label` is what the person reads; `hint` is the gesture/note at the right. */
export interface SelectOption {
  value: string
  label: string
  icon?: string
  hint?: string
  disabled?: boolean
  /** A dot before the label, on the button and in the list: a CSS colour, always a token ("var(--ok)"). */
  dot?: string
  /** The font family the row is written in (a font picker shows each face). */
  font?: string
  /** The row's tooltip. */
  tip?: string
}

/** A title line above a group of options. */
export interface SelectHeading { heading: string }

/** What a select lists: options, separators and group titles, in order. */
export type SelectRow = SelectOption | SelectHeading | 'sep'

// ---------- TabMenuGroup ----------

/** The groups an extension's row can ask for (`ContextMenuItem.group`), in the order the menu draws them. */
export type TabMenuGroup = 'agent' | 'new' | 'sleep' | 'folder' | 'settings'

// ---------- MenuSwitch, MenuChoice, MenuControl ----------

/** A switch: on or off. */
export interface MenuSwitch { kind: 'switch'; get(): boolean; set(value: boolean): void }

/** One choice among a few options side by side. */
export interface MenuChoice { kind: 'choice'; options: readonly { value: string; label: string }[]; get(): string; set(value: string): void }

export type MenuControl = MenuSwitch | MenuChoice

// ---------- PaneState ----------

/** The five states, each one a filter of the Regency: they cover every pane, one each. */
export type PaneState = 'waiting' | 'busy' | 'idle' | 'suspended' | 'asleep'

// ---------- Rect, Size, Visibility ----------

export interface Rect { x: number; y: number; width: number; height: number }

export interface Size { width: number; height: number }

/**
 * Where a surface is:
 *   hidden  1×1 px in the window's corner; the page stays alive at its fixed size with emulated focus (the initial state, and
 *           the state of an inactive desk or tab);
 *   shown   in its rectangle;
 *   parked  full size with a single pixel inside the window (frozen behind an image: moving back is a shift, not a resize,
 *           so no empty frame shows).
 */
export type Visibility = 'hidden' | 'shown' | 'parked'

// ---------- PlacementWhy, PlacementOfDeskAffinity ----------

export type PlacementWhy = 'pointed' | 'here' | 'commands' | 'own-pane' | 'on-screen' | 'returned' | 'system-fallback'

/** The answer: `undefined` only when there is no ordinary desk at all. */
export type PlacementOfDeskAffinity = { deskId: string; why: PlacementWhy } | undefined

// ---------- AskKind, AskIdentityInput, AskAgent and 9 more ----------

export type AskKind = 'notice' | 'question'

/** The agent's identity, from which its emblem or its letter is drawn. */
export interface AskIdentityInput {
  kind: string
  name: string
  seed: string
  emblem?: { name: string; color: string; icon: string } | undefined
  hue?: number | undefined
}

/** Who speaks: absent, it is the tether itself (its own seal on the card). */
export interface AskAgent {
  identity: AskIdentityInput
  /** The agent's pane: a click on the identity opens it. */
  slotId: string
}

/** One choice of a question (a radio on the card; with no actions, a click on it is the answer). */
export interface AskOption { id: string; label: string }

/** A button of the item. `primary` is the filled one; `hint` is read in the expanded box. */
export interface AskAction { id: string; label: string; primary?: boolean; hint?: string }

/** A field that exists only in the expanded box ("opções avançadas"). Its value goes with the answer or the refusal. */
export type AskField =
  | { id: string; label: string; type: 'select'; choices: AskOption[]; value: string }
  | { id: string; label: string; type: 'check'; value: boolean }
  | { id: string; label: string; type: 'text'; value: string; placeholder?: string }

export interface AskAdvanced {
  /** Plain text (line breaks kept), shown only in the expanded box. */
  details?: string
  options?: AskField[]
}

export interface AskItem {
  id: string
  kind: AskKind
  agent?: AskAgent
  title: string
  body?: string
  options?: AskOption[]
  /** The option chosen at first; absent, the first one. */
  defaultOption?: string
  actions?: AskAction[]
  /** What only the expanded box shows. A notice offers "Ampliar" when it has this; a question always does. */
  advanced?: AskAdvanced
  /** A notice's life: absent → {@link DEFAULT_NOTICE_MS}; null → never expires. A question ignores it (never expires). */
  ttlMs?: number | null
  /**
   * The app's only: the card mirrors a question that lives elsewhere (a pane's request). Its
   * actions are told and the card stays until it is removed; the ways out are its own actions, so there is no "Recusar".
   */
  mirror?: boolean
  /** The app's only: when a mirrored question ends (ms epoch), shown as a countdown. */
  until?: number
}

/**
 * What became of an item. `expired` is a notice's only; `declined` ("Recusar") and `replied` a question's. `replied`: she wrote
 * `text` instead of choosing. It approves nothing and is not a plain refusal: only `answered` may grant.
 */
export type AskOutcomeKind = 'answered' | 'declined' | 'replied' | 'expired' | 'dismissed'

export type AskValues = Record<string, string | boolean>

/** The `ask:answer` request and what the card tells its listeners. */
export interface AskAnswer {
  id: string
  outcome: AskOutcomeKind
  /** The option chosen (a question with options, answered). */
  optionId?: string
  /** The button pressed (answered). */
  actionId?: string
  /** The advanced fields the person changed (answered, declined or replied). */
  values?: AskValues
  /** What the person wrote (replied only): trimmed, never empty, at most {@link ASK_REPLY_MAX}. */
  text?: string
}

/** An agent's item as `ask:items` carries it: the agent's slot, not its identity (the app draws that from the slot). */
export type AskWireItem = Omit<AskItem, 'agent' | 'mirror' | 'until'> & { slotId: string }

// ---------- AfarFact ----------

/** What a reader knows of a pane afar: a slot's `afar`, or `shotAt` (a browser tab's last photo taken from afar). */
export interface AfarFact { typedAt?: number; shotAt?: number }
