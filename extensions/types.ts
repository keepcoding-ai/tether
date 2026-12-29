// The extension model (F9): an extension is a folder extensions/<id>/ with manifest.ts and up to three entries
// (renderer.ts, main.ts, daemon.ts), each exporting `activate(api)` that returns the disposables of what it registered.
// Discovery is static: one committed index per host (index.renderer.ts, index.main.ts, index.daemon.ts), plus the
// catalog of every manifest (index.manifests.ts); a unit test fails when a folder's entry is missing from its index or its
// manifest from the catalog (test/unit/ext.index.test.ts). An extension installed on the computer comes from its own folder
// instead (src/core/installed-extensions.ts), through the same hosts and API. Pure: read by all three hosts.
//
// The manifest mirrors the `contributes` of a VS Code extension's package.json (e.g. extensions/markdown-language-features
// @7faf984: commands, keybindings, menus, configuration, customEditors): what the core needs to know before (or without)
// activating the extension is declared here as data; the behaviour (command handlers, pane factories, IPC handlers) is
// registered by `activate`. Availability is a VS Code-style `when` string (app/shared/vscode-contextkey.ts), so the
// manifest stays data; the only functions are a pane type's pure `owns`/`optionsOf` (its layout.json identity).
import type { IDisposable } from '../app/shared/vscode-lifecycle.ts'
import type { SettingSchema } from '../app/shared/vscode-configuration-registry.ts'
import type { JsonSchema } from '../app/shared/functions.ts'

export type Host = 'renderer' | 'main' | 'daemon'
export const HOSTS: readonly Host[] = ['renderer', 'main', 'daemon']

/** The keyboard scopes of the key table (app/renderer/shortcuts.ts `Where`); the person's keybindings.json names them. */
export type KeyScope = 'window' | 'terminal' | 'note'

/** A command the extension contributes (VS Code `contributes.commands`); `activate` gives it its handler. Ids never change: keybindings.json names them. */
export interface CommandContribution {
  command: string
  title: string
  /** The palette's group (VS Code `category`). */
  category: string
  /** An icon name of app/renderer/icons.ts. */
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
   * on the screen; `person`, what is hers to decide (who owns a pane). A being runs one of `desk` only on what is its own, has the
   * ones of `house` only when it has the house, and the ones of `person` only with total reach.
   */
  scope?: 'desk' | 'house' | 'person'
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

/** What a pane is in layout.json, without dockview: its id, title and params. */
export interface SavedPaneShape {
  id: string
  title?: string | undefined
  params?: Record<string, unknown> | undefined
}

/** The dockview options a pane is (re)created with (a structural subset of dockview's AddPanelOptions). */
export interface PaneOptionsShape {
  id: string
  component: string
  tabComponent?: string
  title?: string
  params?: Record<string, unknown>
  renderer?: 'always' | 'onlyWhenVisible'
}

/**
 * How a feature reaches the remote app (phone, tablet), made of chats and items:
 *   'direct'   an agent of the terminal, seen there as a conversation ("Direto");
 *   'chat'     a room where agents and the person talk (channels, broadcast);
 *   'item'     content without geometry, shown there as an item (a note, an issue, a board, a preview);
 *   'pc-only'  stays on the PC: it needs the screen's geometry or is the PC's own (a raw shell, the browser, a settings screen).
 */
export type RemoteUse = 'direct' | 'chat' | 'item' | 'pc-only'

/**
 * A prefix of the command palette (`contributes.palettePrefixes`): typed first in the box, it lists what the extension
 * registers for it (TetherUi.palette.registerPrefix). Declared so that the box can say the extension is off.
 */
export interface PalettePrefixContribution {
  /** One symbol, neither a letter, a digit nor a space; `>` and `@` are the core's. */
  prefix: string
  /** What it lists, in the plural, in lower case ("canais"). */
  name: string
}

/** What reaches the remote app and is not a pane type (`contributes.remote`): an agent engine, a kind of room. */
export interface RemoteFeatureContribution {
  /** Unique within the extension. */
  id: string
  use: RemoteUse
  /** The name the remote app shows. */
  title: string
  /** An icon name of app/renderer/icons.ts; an unknown one draws the default. */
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
  /** Among types sharing a prefix, whether this one owns the saved pane. */
  owns?(pane: SavedPaneShape): boolean
  /** The dockview options of a pane from its saved state (moving a pane between desks rebuilds it from these). */
  optionsOf(pane: SavedPaneShape): PaneOptionsShape
  /** Lives only in a desk's main area: never in a pad or the drawer. Default: anywhere. */
  placement?: 'main-area'
  /** @deprecated use `placement: 'main-area'`. Still read from outside extensions: the registry normalizes it on register. */
  affinity?: 'desk'
  /** How its panes reach the remote app (RemoteUse). Required: a new type answers before it compiles. */
  remote: RemoteUse
  /**
   * The name of this type in the remote app's list of items or chats, in the plural as the person reads it ('Issues',
   * 'Notas'). Required when `remote` is 'item' or 'chat' (arch.remote-use); the tab's own title names one pane, this the kind.
   */
  remoteTitle?: string
  /** Its icon in the remote app: a Phosphor name in kebab-case (/^[a-z0-9][a-z0-9-]{0,63}$/). Required with `remoteTitle`. */
  remoteIcon?: string
  /**
   * The file a pane of this type shows, read off its saved params: the app tells tetherd in the desk map (DeskMapPane `file`),
   * where it stays. Absent: the type shows no file.
   */
  fileOfParams?(params: unknown): string | undefined
  /**
   * What a pane of this type shows, read off its saved params, for a screen away from this machine: the ids it takes to ask for the
   * content again (an issue's, a channel's), told in the desk map (DeskMapPane `shows`). Small ids only: never a path, a folder, an
   * address or free text (a value with a space or a slash is dropped). Absent: the pane says only its id, its type and its title.
   */
  showsOfParams?(params: unknown): Record<string, string | number | boolean> | undefined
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
 * A value moved once from where the core kept it into this extension (VS Code's ConfigurationMigrationRegistry): `from`
 * is a dotted path in settings.json ('ui.wordWrap'); `to` is a setting of the extension or a key of its stored state.
 * Main applies it at startup, also for a disabled extension, so the value is never lost.
 */
export interface MigrationContribution {
  from: string
  to: { setting: string } | { state: string }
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
  /** Its name under the icon in the phone's bar, up to 9 letters; absent: the title, cut at a word. */
  shortTitle?: string
  /** An icon name of app/renderer/icons.ts. */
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
  /** An icon name of app/renderer/icons.ts. */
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
  /** An icon name of app/renderer/icons.ts; an unknown one draws the default. */
  icon?: string
  /** A hue name of the desk palette (app/shared/palette.ts); it tints the workbench line while the desk is shown. An unknown one draws the default hue. */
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
  /** An icon name of app/renderer/icons.ts; an unknown one draws the default. */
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

/** The argument a pane pill's command gets when it must only open the pane, never toggle it. */
export const PANE_PILL_OPEN = 'pane-pill.open'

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
  /**
   * Offered only when the tether runs from a clone of its source (not from a packaged build, app/shared/unpacked-path.ts
   * runsFromSource): hidden from the "Extensões" screen and never on in a packaged build. Off by default like any id the
   * product's list leaves out (app/shared/ext-product.ts).
   */
  devOnly?: true
  /**
   * No longer offered, and kept for who already uses it: on only while the person's choice says so (settings.json
   * `extensions.enabled`), in the "Extensões" screen only to be turned off, never turned on again nor pulled on by another
   * (app/shared/ext-state.ts).
   */
  retired?: true
  /**
   * The one exception to "off is off", for the daemon host only: this extension's daemon entry also activates while it is
   * off, when the extension named here is on and its own requirements are (src/daemon/ext-host.ts daemonStates). Its other
   * hosts follow its state as usual. The Regency's daemon half serves the remote screen's tree for `remote`.
   */
  daemonWhen?: string
  /**
   * May be turned on while the tether runs, with no restart (tetherd: src/daemon/ext-host.ts activateLive; the app:
   * app/main/ext-host.ts turnOnLive). Only for an extension whose `activate` does nothing but register, with no main half and
   * nothing declared that the window reads at its start. Turning off still waits for the next start.
   */
  live?: true
  /**
   * The version of the extension API it was made for (app/shared/ext-manifest.ts EXTENSION_API): '^1.0' loads with the same major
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
    /** Prefixes of the command palette, each with a list of its own. */
    palettePrefixes?: readonly PalettePrefixContribution[]
    chooser?: { groups: readonly ChooserGroupContribution[]; items: readonly ChooserItemContribution[] }
    migrations?: readonly MigrationContribution[]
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

/** What another process needs to list an extension (plain data: it crosses IPC; a manifest may hold functions). */
export type ExtensionSummary = Pick<ExtensionManifest, 'id' | 'version' | 'displayName' | 'description' | 'hosts' | 'devOnly' | 'retired'>

export function summaryOf(m: ExtensionManifest): ExtensionSummary {
  return { id: m.id, version: m.version, displayName: m.displayName, ...(m.description ? { description: m.description } : {}), hosts: [...m.hosts], ...(m.devOnly ? { devOnly: true } : {}), ...(m.retired ? { retired: true } : {}) }
}

/** One entry of a host's index: the manifest and that host's `activate`. */
export interface ExtensionEntry<Api> {
  manifest: ExtensionManifest
  activate(api: Api): IDisposable[] | void
  deactivate?(): void
}
