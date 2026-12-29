// The narrow API the preload exposes to the renderer as `window.tether` (contextBridge).
// Shared by the preload (implements it) and the renderer (consumes it).
import type { HouseAct, HouseActAnswer, HouseActAsk } from './house-act.ts'
import type { AttentionState, MuteChoice } from './os-notify.ts'
import type { UpdateView } from './update-notice.ts'
import type { ToastRequest, ToastTarget } from './toast-target.ts'
import type { Event as DaemonEvent, Notice, ObjectKind, Profile, ProfileInput, Reply, Request } from '../../src/daemon/protocol.ts'
import type { DerivedAgent, DerivedAgentInput, OriginalAgentEdit } from '../../src/agents/derived-data.ts'
import type { HandsAccountState, HandsAgent, HandsAgentsResult, HandsProblem, HandsSignInResult, HandsSignOutResult } from '../../src/agents/hands-account.ts'
import type { ActiveDesk } from './active-desk.ts'
import type { IDisposable } from './vscode-lifecycle.ts'
import type { AskRequest, Confirmations, DialogAnswer } from './dialog.ts'
import type { FontSizeCommand } from './font.ts'
import type { TerminalAppearance } from './terminal-theme.ts'
import type { ThemeSetting, ThemeState } from './theme.ts'
import type { UiSettings } from './ui-settings.ts'
import type { FileTarget } from './file-open.ts'
import type { PerfSnapshot } from '../../src/core/perf.ts'
import type { ProbeSummary } from './probe-app.ts'
import type { RendererPerf, RendererReport } from './perf-renderer.ts'
import type { PerfHistory } from './perf-history.ts'
import type { KeybindingsFileState } from './keybindings.ts'
import type { ResolvedPath } from './vscode-terminal-link-detector.ts'
import type { ExtTransport } from './ext-ipc.ts'
import type { LoadPhase, WindowExtension } from './external-ext.ts'
import type { ExtensionInstallApi } from './extension-install.ts'
import type { ExternalReport } from './external-faults.ts'
import type { PlaceMessage, ReleaseMessage, SurfaceEvent } from './surface-panel-rules.ts'
import type { ExtensionsSettings, SettingSchema, SettingValue } from './vscode-configuration-registry.ts'
import type { SettingsError } from './settings-file.ts'
import type { WindowsPtyOption } from './windows-pty.ts'
import type { ExtensionChoices } from './ext-state.ts'
import type { FunctionCall, FunctionInfo, FunctionResult } from './functions.ts'
import type { ExtensionSummary } from '../../extensions/types.ts'

/** A change of one extension setting (`extensions.<id>.<key>` of settings.json). */
/** One setting as the settings page lists it: its full key (the storage path), schema, value in force, and whether the file sets it. */

/** The tether:// association with the OS, as the person reads it (app/main/protocol-association.ts). */
export interface LinkAssociation {
  isMine: boolean
  /** What opens a link today (executable and script); undefined when nothing does. */
  current?: string | undefined
  /** What "this tether" is. */
  mine: string
}

export interface SettingEntry { key: string; node: string; nodeTitle: string; schema: SettingSchema; value: SettingValue; configured: boolean }
/** settings:list: every registered setting in page order, and the file's parse errors (none when it is valid or absent). */
export interface SettingsList { entries: SettingEntry[]; errors: SettingsError[] }
/** settings:set / settings:reset: refused for an unknown key, an invalid value, or a file that does not parse. */
export type SettingWriteResult = { ok: true } | { ok: false; message: string }
/** settings:file: the file as main knows it (text null when it does not exist). */
export interface SettingsFileState { path: string; text: string | null; errors: SettingsError[] }
export interface ExtSettingChange { id: string; key: string; value: SettingValue }
/**
 * Main's side of the "Extensões" screen: its manifests, the person's choices now (the renderer resolves them, ext-state.ts),
 * the ones main activated with (absent before that), what failed to activate there, and what failed in the connected
 * tetherd (absent: not known; no tetherd, or an older one).
 */
/**
 * `fromSource`: the app runs from a clone of the source; false hides the dev-only extensions (ExtensionManifest.devOnly).
 * `external`: what stopped the extensions from outside; absent with none installed.
 */
export interface MainExtensionsList { manifests: ExtensionSummary[]; choices: ExtensionChoices; activeChoices?: ExtensionChoices; failed: { id: string; error: string }[]; daemonFailed?: { id: string; error: string }[]; fromSource?: boolean; external?: ExternalReport }

/** The choices in force after the "Extensões" toggle. `asks`: nothing was written, for one from outside would run again: it goes by the question of `outsideExtensions.ask`. */
export interface ExtensionSwitched extends ExtensionChoices { asks?: true }

/**
 * Turning an extension on with no restart (ExtensionManifest.live). `ids`: what the window has to activate too (empty: all of it
 * was on already). Refused with why: 'next-start' it can only wait for the next start (nothing was written); 'not-saved'
 * settings.json did not take the choice; 'old-tetherd' the one running turns nothing on while it runs; 'failed' tetherd did not
 * answer or could not activate it. In the last two the choice is written, and the next start has it.
 */
export type ExtensionTurnedOn = { ok: true; ids: string[]; /** Marked for good as turned on by the sign-in (app/main/hands-by-sign-in.ts). */ bySignIn?: true } | { ok: false; why: 'next-start' | 'not-saved' | 'old-tetherd' | 'failed' }

export type { Profile, ProfileInput }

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

/**
 * What main learned of an HTML preview's page (app/main/html-preview-main.ts): the files of its folder it asked for (real
 * paths, as the pane's folder spells them) and what the policy refused. No internal address ever appears here.
 */
export interface PreviewReport {
  partition: string
  files: string[]
  /** What main refused (filters, handler, external links held back): the first ones, and how many in all. */
  blocked: Array<{ url: string; reason: string }>
  blockedCount: number
  /** What only the page's console said was refused (the page can write those lines itself): listed and counted apart. */
  pageReported: Array<{ url: string; reason: string }>
  pageReportedCount: number
}
/** Why a preview shows no page, as the person reads it. */
export interface PreviewProblem { kind: 'missing' | 'refused' | 'failed'; title: string; text: string }
/** The answer to "open this page": the internal address the webview must be given, exactly; `cancelled` when it was closed meanwhile. */
export type PreviewOpened = { ok: true; url: string } | { ok: false; cancelled: true } | { ok: false; cancelled?: false; problem: PreviewProblem }
/** A main-frame load of a preview ended: the local file now showing, or why none is. */
export type PreviewLoaded = { partition: string; path: string; problem?: undefined } | { partition: string; path?: undefined; problem?: PreviewProblem }
/** A chord pressed inside the page (the guest cannot reach the app's key handling): the app replays it. */
export interface PreviewKey { partition: string; key: string; code: string; control: boolean; shift: boolean; alt: boolean; meta: boolean }

export type MainCommand = 'quit-all' | 'restore-confirmations' | 'restart-daemon' | 'reload-all' | 'relaunch-app' | 'toggle-devtools' | 'toggle-fullscreen'

/** A request without the `id`: the main process numbers them. */
/** The `perf:get` answer: the main process's ruler, the daemon's (null when absent or too old) and the round trip to it. */
export interface PerfGet { main: PerfSnapshot; daemon: PerfSnapshot | null; daemonRttMs: number | null
  /** Key->echo probe totals (TETHER_PROBE=1 only; absent when the probe is off). */
  probe?: ProbeSummary
  /** The renderer's always-on ruler (E4.0): frames, input latency, backlog, heartbeat, priority, echo by pane kind. */
  renderer?: RendererPerf }

export type RequestBody = Request extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never

/**
 * The message of main's own reply while it has no connection to tetherd (it answers at once instead of waiting). A reader that
 * gets it retries by itself (app/renderer/door/ext-requests.ts `retrier`): tetherd may only be late (an app or daemon restart).
 */
export const NO_DAEMON = 'sem conexão com o tetherd'

export type ConnectionState = { connected: true; pipe: string; pid: number; version: string } | { connected: false; pipe: string; error: string }

/** The launch profiles; `problem` when the file had to be repaired or had entries skipped (show it, the backup is kept). */
export type ProfilesList = { profiles: Profile[]; problem?: string }
export type ProfileSaved = { ok: true; profile: Profile; warnings: string[] } | { ok: false; message: string }
export type ProfileDeleted = { ok: true } | { ok: false; message: string }
export type { DerivedAgent, DerivedAgentInput, OriginalAgentEdit }
/**
 * The derived agents (<home>/agents.json, src/agents/derived.ts) and the edits of the original agents (same file; absent when
 * none); `problem` when the file had entries skipped.
 */
export type DerivedAgentsList = { agents: DerivedAgent[]; originals?: OriginalAgentEdit[]; problem?: string }
/** An original agent's edit saved: `edit` absent when every field was blank (the agent is back as it comes). */
export type OriginalAgentSaved = { ok: true; edit?: OriginalAgentEdit } | { ok: false; message: string }
export type DerivedAgentSaved = { ok: true; agent: DerivedAgent } | { ok: false; message: string }
export type DerivedAgentDeleted = { ok: true } | { ok: false; message: string }
export type { HandsAccountState, HandsAgent, HandsAgentsResult, HandsProblem, HandsSignInResult, HandsSignOutResult }

/** A new note file, created empty; `askGitignore` names the repository whose `.gitignore` lacks `.tether/`. */
export type NotePrepared = { path: string; askGitignore?: string }
export type NoteRead = { ok: true; text: string; mtimeMs: number } | { ok: false; missing: boolean; message: string }
/** What the image viewer reads of a file: its bytes and size, or why not. */
export type ImageRead = { ok: true; bytes: Uint8Array; size: number } | { ok: false; missing: boolean; message: string }
export type NoteWritten = { ok: true; mtimeMs: number } | { ok: false; message: string }
export type NoteRenamed = { ok: true } | { ok: false; message: string }

/**
 * A pane whose slot the sync could not create here yet: `place` (and `rel` inside it) names the folder it had on the other
 * machine; `locked`: it waits for the sync passphrase; neither: the reason is not known until the next sync.
 */
export interface WaitingSlot { slotId: string; place?: string; rel?: string; locked?: true }

/**
 * Where a screen away from the PC keeps its own arrangement (app/renderer/afar.ts AfarArrangement): small, versioned, and the
 * screen's alone. What comes back is read with tolerance.
 */
export interface AfarStore {
  loadArrangement(): Promise<unknown>
  saveArrangement(arrangement: unknown): Promise<void>
  /**
   * How many need the person, as the house said in one small answer before the lists: the agents that wait for her and the channels
   * that call her. A half it did not say, or cannot, is absent. `onChange` lives with the page.
   */
  waiting?: { now(): { agents?: number; rooms?: number }; onChange(listener: () => void): void }
  /** What the person decides about the device itself; absent where the screen is no paired device (a test's page). */
  device?: AfarDevice
}

/** The device a screen afar runs on (remote/web/src/afar/notices.ts). */
export interface AfarDevice {
  /** The house's notices here. `blocked`: the browser refuses them; `unsupported`: this browser has none (an iPhone, outside the installed app). */
  notices(): Promise<'on' | 'off' | 'blocked' | 'unsupported'>
  /** Called inside the person's tap: the browser asks its permission there. Rejects with what to tell her. */
  setNotices(on: boolean): Promise<void>
  /** Goes to the page that asks once more and unpairs this device. */
  leave(): void
}

export interface TetherApi {
  /**
   * Present: this screen is afar (a browser, a phone), away from the PC that owns the desks. It is the only sign of that mode
   * (app/renderer/afar.ts); the app's preload never sets it.
   */
  afar?: AfarStore
  /** Hands an error of this page to main's fault registry. */
  reportFault(fault: import('./fault-page.ts').PageFault): void
  /** The recorded faults of every process, the most recently seen first; already redacted. */
  listFaults(): Promise<import('../../src/core/faults.ts').Fault[]>
  /** Hands the fault of signature `sig` to an agent, on the person's act; the text is composed by tetherd. */
  handFault(sig: string, target: import('./fault-hand.ts').FaultTarget, seen: import('./fault-hand.ts').FaultSeen): Promise<import('./fault-hand.ts').FaultHandResult>
  /** Sends a request to the daemon; resolves with the daemon's reply (an `error` reply resolves, it does not throw). */
  request(body: RequestBody): Promise<Reply>
  /** Fire-and-forget keystrokes. */
  notice(notice: Notice): void
  onEvent(listener: (ev: DaemonEvent) => void): () => void
  onConnection(listener: (state: ConnectionState) => void): () => void
  /** The connection as main sees it now: a page loaded after the last push (a reload on reconnect) pulls it at boot. */
  getConnection(): Promise<ConnectionState>
  /** Asks main to (re)connect to the daemon; the result arrives through onConnection. */
  /** A terminal went off screen (inactive tab, another desk) or came back: the main stops (resumes) its hosted output. */
  panelVisible(slotId: string, visible: boolean): void
  reconnect(): void
  loadLayout(): Promise<unknown | null>
  /** Slots the sync could not create here yet: their panes are kept without a slot. null: unknown (the file could not be read). */
  waitingSlots(): Promise<WaitingSlot[] | null>
  /** A cycle ended: what the waiting slots wait for may have changed. */
  onWaitingSlots(listener: () => void): () => void
  /** The folder of this machine the waiting slot lives in: the slot is created there and the window reloads (then no answer arrives). */
  giveWaitingFolder(slotId: string, folder: string): Promise<{ ok: boolean; message?: string }>
  saveLayout(layout: unknown): Promise<void>
  /** Main is about to sync (app/main/sync-runner.ts): the renderer writes its arrangement now; main hears back once the listener's promise settles. */
  onFlushLayout(listener: () => Promise<void> | void): () => void
  /** Copies layout.json to layout.v<version>.bak (1 by default): the renderer asks when it read an older file (v1 or v2), before the first write in the current version. */
  backupLayout(version?: 1 | 2 | 3): Promise<void>
  recentFolders(): Promise<string[]>
  rememberFolder(folder: string): Promise<void>
  /** The OS folder browser (the one native UI kept: it is the file system's); null when cancelled. */
  pickFolder(initial?: string): Promise<string | null>
  /** The OS file picker (any file; the chooser's "Escolher arquivo…"); null when cancelled. */
  pickFile(initial?: string): Promise<string | null>
  /**
   * Launch profiles (<home>/profiles.json): through the daemon when connected (it validates and broadcasts a
   * `profiles` event to every client), straight from the file otherwise. A new slot takes one as `create.profileId`.
   */
  listProfiles(): Promise<ProfilesList>
  /** Create (no id) or edit (id) a profile; `ok: false` carries the validation errors in Portuguese. */
  saveProfile(profile: ProfileInput): Promise<ProfileSaved>
  deleteProfile(profileId: string): Promise<ProfileDeleted>
  /** Menu "Exibir → Perfis de lançamento…": main asks the renderer to open the profile manager. */
  onOpenProfiles(listener: () => void): () => void
  /**
   * Derived agents (<home>/agents.json): main writes the file, registers them in its own registry and asks tetherd to read it
   * (`agents-reload`), so a profile of a new agent saves at once. Deleting one leaves its profiles to the caller.
   */
  listDerivedAgents(): Promise<DerivedAgentsList>
  saveDerivedAgent(agent: DerivedAgentInput): Promise<DerivedAgentSaved>
  deleteDerivedAgent(id: string): Promise<DerivedAgentDeleted>
  /** An original agent's edit (same file): every field blank removes it, and the agent is back as it comes. */
  saveOriginalAgent(edit: OriginalAgentEdit): Promise<OriginalAgentSaved>
  /** The person's account at an organization (account of the hands): where it stands now. Its key never reaches tether. */
  getHandsAccount(): Promise<HandsAccountState>
  /** Asks the organization for the person's agents; an empty list is a success. */
  listHandsAgents(): Promise<HandsAgentsResult>
  /** Starts signing in at `address`; the answer only says it started. The code, and the end, come through onHandsAccount. */
  signInHands(address: string): Promise<HandsSignInResult>
  /** Gives up the sign-in going on; nothing happens when there is none. */
  cancelHandsSignIn(): Promise<void>
  /** Ends the access at the organization and forgets the address. */
  signOutHands(): Promise<HandsSignOutResult>
  /** Every change of the account: the code came out, signed in, the list arrived, a problem, signed out. */
  onHandsAccount(listener: (state: HandsAccountState) => void): () => void
  /** In-app menu commands that live in main: "Sair e encerrar tudo…" (asks through onAsk) and "Voltar a perguntar". */
  command(cmd: MainCommand): void
  /** An act that ends the agents of the house, answered once it is decided (app/shared/house-act.ts). */
  houseAct(act: HouseAct, ask?: HouseActAsk): Promise<HouseActAnswer>
  openExternal(url: string): void
  /** A tether:// link the app was started with or got before the renderer listened; after this call, links come through onTetherLink. */
  pendingTetherLink(): Promise<string | undefined>
  /** Which program opens tether:// links today, and whether it is this tether. */
  linkAssociation(): Promise<LinkAssociation>
  /** Makes this tether the one that opens tether:// links (the previous association is removed); the state after. */
  associateLinks(): Promise<LinkAssociation>
  /** A tether:// link followed while the app runs (app/shared/tether-url.ts). */
  onTetherLink(listener: (url: string) => void): () => void
  /** Opens a folder in the file manager (Explorer). Validates that the path exists and is a directory; never runs anything. */
  openPath(path: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Shows an existing file or folder, selected, in its folder in the file manager (shell.showItemInFolder); never runs anything. */
  showInFolder(path: string): Promise<{ ok: true } | { ok: false; message: string }>
  readClipboard(): Promise<string>
  /** True when the text went to the clipboard, false when it did not; never rejects. */
  writeClipboard(text: string): Promise<boolean>
  /** The path on disk of a File from a paste or a drop (Electron's webUtils.getPathForFile); '' for one with no file behind it (a pasted print). */
  pathForFile(file: File): string
  /** Current theme setting and the scheme it paints right now. */
  getTheme(): Promise<ThemeState>
  /** Persists the setting; the new state arrives through onTheme (also on every OS switch while `auto`). */
  setTheme(setting: ThemeSetting): void
  onTheme(listener: (state: ThemeState) => void): () => void
  /** Menu "Exibir → Aumentar/Diminuir/Tamanho padrão": main asks the renderer to step the size (it owns the terminals; the size is appearance.fontSize). */
  onFontSizeCommand(listener: (command: FontSizeCommand) => void): () => void
  /** The terminal appearance (preset, font, weight, size, line height) as saved in settings.json, normalized. */
  getTerminalAppearance(): Promise<TerminalAppearance>
  /** Persists it; the normalized value comes back through onTerminalAppearance (to this and any other window). */
  setTerminalAppearance(appearance: TerminalAppearance): void
  onTerminalAppearance(listener: (appearance: TerminalAppearance) => void): () => void
  /** Menu "Exibir → Tema do tether…": main asks the renderer to open the dialog. */
  onOpenTerminalTheme(listener: () => void): () => void
  /** Chrome preferences (settings.json `ui`), normalized. */
  getUi(): Promise<UiSettings>
  /** Persists them; the normalized value comes back through onUi. */
  setUi(ui: UiSettings): void
  onUi(listener: (ui: UiSettings) => void): () => void
  /** Remembered dialog answers ("não perguntar de novo"); main pushes every change through onConfirmations. */
  getConfirmations(): Promise<Confirmations>
  rememberConfirmation(situation: string, choice: string): void
  onConfirmations(listener: (c: Confirmations) => void): () => void
  /** Main needs a situation put to the user (menu "Sair e encerrar tudo…"); the renderer answers with `answer`. */
  onAsk(listener: (req: AskRequest) => void): () => void
  answer(askId: number, answer: DialogAnswer): void
  /** Standalone dialog window (before the main window exists): the situation to show (app/renderer/situations.ts), and the way to answer it. */
  standaloneDialog(): Promise<string | null>
  answerStandalone(answer: DialogAnswer): void
  /** Standalone window: the height its content needs (the window is sized to the dialog). */
  standaloneSize(height: number): void
  /** The tray menu picked a pane: focus it (waits for the layout to be restored; opens it when it was closed). */
  onFocusSlot(listener: (slotId: string) => void): () => void
  /** The tray menu's "Abrir gaveta": open the drawer (waits for the layout to be restored). */
  onOpenDrawer(listener: () => void): () => void
  /** Closes the window (keeps every slot running in the daemon). */
  closeWindow(): void
  /** What opening a path means (app/main/file-open-main.ts): editor (text), system program (binary, too large), or nothing (missing, folder). */
  inspectFile(path: string): Promise<FileTarget>
  /** Opens a binary or too large file with the system's program (never one that would run). */
  openFileExternal(path: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Ctrl+click on terminal paths (app/main/terminal-links-main.ts): the first candidate that exists, read against the pane's opening folder `cwd`; null when none does. `gitRoot` (a note's links): a relative path not under `cwd` is read from the root of the repository `cwd` is in. */
  resolveTerminalLink(cwd: string | undefined, candidates: string[], opts?: { gitRoot?: boolean }): Promise<ResolvedPath | null>
  /**
   * The user's keyboard shortcuts (<TETHER_HOME>/keybindings.json; the renderer owns the format, app/renderer/keybindings-rules.ts).
   * Main reads the text and reports every change on disk through `onKeybindingsChanged` (the shortcuts screen's own write included; the keybindings-screen extension writes it on its bus).
   */
  keybindingsRead(): Promise<KeybindingsFileState>
  onKeybindingsChanged(listener: (state: KeybindingsFileState) => void): () => void
  /** The extensions' IPC bus (app/shared/ext-ipc.ts): channels `ext:<id>:<channel>`; extensions use it through TetherUi.ipc. */
  ext: ExtTransport
  /** Native surfaces (app/main/surface-bridge.ts): where a pane's host element is and whether it is on screen, the surface let go, and what main tells back. */
  surfacePlace(msg: PlaceMessage): void
  surfaceRelease(msg: ReleaseMessage): void
  onSurfaceEvent(listener: (event: SurfaceEvent) => void): () => void
  /** The freeze (app/main/surface-bridge.ts): the page as JPEG bytes (null when it cannot be had); park (true) or back and painted (false). */
  surfaceCapture(msg: ReleaseMessage): Promise<Uint8Array | null>
  surfaceFreeze(msg: ReleaseMessage & { frozen: boolean }): Promise<boolean>
  /** xterm's `windowsPty` option for this host (conpty + the real build on Windows), null elsewhere; read once, synchronously. */
  windowsPtySync(): WindowsPtyOption | null
  /** settings.json's `extensions` object, read synchronously once before the renderer's extensions activate. */
  extSettingsSync(): ExtensionsSettings
  /** The installed extensions (app/shared/external-ext.ts), on or off, read synchronously once at the same moment. */
  externalExtensionsSync(): WindowExtension[]
  /** The window is about to run the code of these installed extensions; resolves once main has it on disk (app/main/external-boot.ts). */
  externalStep(phase: LoadPhase, ids: readonly string[]): Promise<void>
  /** They are active in the window, but for the ones that failed. */
  externalReady(failed: { id: string; error: string }[]): void
  /** A loose error of one of them, for main's log. */
  externalError(text: string): void
  setExtSetting(id: string, key: string, value: SettingValue): void
  onExtSetting(listener: (change: ExtSettingChange) => void): () => void
  listMainExtensions(): Promise<MainExtensionsList>
  /** Installing, updating, turning on, going back and taking out the extensions from outside (app/main/extension-install.ts), for the "Extensões" screen. */
  outsideExtensions: ExtensionInstallApi
  /** The "Extensões" toggle: on or off at the next start ("Reiniciar o app"); answers the choices in force. One from outside is only turned off here, and one that would make one from outside run again is not turned on (`asks`). */
  setExtensionEnabled(id: string, on: boolean): Promise<ExtensionSwitched>
  /** Turns on, in tetherd and in main, an extension that may be turned on while the tether runs; the window activates its own half after it. */
  turnOnExtension(id: string, bySignIn?: boolean): Promise<ExtensionTurnedOn>
  /** Whether it was "Entrar" ("Seus agentes") that turned the hands extension on, on this home. */
  handsBySignIn(): Promise<boolean>
  /** Whether the hands would find Claude Code on this machine (app/main/claude-for-hands.ts); it is looked for, never run. */
  claudeForHands(): Promise<boolean>
  /** The configuration registry's settings (app/main/main.ts settings:*): list, write one key, remove one key, the file, and its ensure-then-path for "Abrir settings.json". */
  settingsList(): Promise<SettingsList>
  settingsSet(key: string, value: SettingValue): Promise<SettingWriteResult>
  settingsReset(key: string): Promise<SettingWriteResult>
  settingsFile(): Promise<SettingsFileState>
  settingsOpen(): Promise<{ ok: true; path: string } | { ok: false; message: string }>
  /** The bell (top bar): recent attention notices and the temporary mute of the system toasts (app/shared/os-notify.ts). */
  attentionGet(): Promise<AttentionState>
  /** A system toast of an extension: the main shows it (same identity as every toast, the bell's mute applies); a click brings the window back and then `onOpenTarget` fires. */
  osToast(req: ToastRequest): void
  /** A toast's click: the window is back and the target is where the person meant to go. Heard once the renderer called `targetsReady` (a target that came earlier waits). */
  onOpenTarget(listener: (target: ToastTarget) => void): () => void
  /** The renderer listens for `onOpenTarget`: the main delivers the target a click left waiting. */
  targetsReady(): void
  /** One line for the app log about a toast's path in the renderer (why a speech did not notify, what a click did): the main writes it, prefixed. */
  toastReport(line: string): void
  /** Performance ruler: main-process and daemon snapshots newer than `since` (wall-clock ms). */
  perfGet(since?: number): Promise<PerfGet>
  /** Memory per owner and the stalls of the last `hours` (default 6, at most 24), read from the rulers' files on each call. */
  perfHistory(hours?: number): Promise<PerfHistory>
  /** The renderer's ruler reports to the main (summary every 5 s when something happened; incidents at once). */
  perfReport(report: RendererReport): void
  /** Without a slot: every notice (the menu opened). With one: that slot's notice (its pane was visited). */
  attentionSeen(slotId?: string): void
  /** Mutes the toasts for a while; null lifts the mute. `notifications.os` is never touched. */
  attentionMute(choice: MuteChoice | null): void
  onAttention(listener: (state: AttentionState) => void): () => void
  /** What the last check of the update channel found (app/shared/update-notice.ts). */
  updateGet(): Promise<UpdateView>
  /** "Procurar agora": checks and answers what was found. */
  updateCheck(): Promise<UpdateView>
  /** True the first time a notice's key is asked for, across restarts. */
  updateClaim(key: string): Promise<boolean>
  onUpdate(listener: (view: UpdateView) => void): () => void
  /** The person's click only (app/main/update-apply.ts); resolves when the apply or the rollback ends. */
  updateApply(mode: 'now' | 'when-idle', rollback: boolean): Promise<{ ok: true } | { ok: false; code: string; message: string }>
  updateCancel(): Promise<boolean>
  /** A card that does not come back was closed. */
  updateClose(key: string): Promise<void>
  /** `tether update apply|rollback` asked for the card: the one waiting at start, then each as it comes. */
  updateAskPending(): Promise<'apply' | 'rollback' | undefined>
  onUpdateAsk(listener: (ask: 'apply' | 'rollback') => void): () => void
  /** The desk the person is on (changed or first seen): main hands it to the user extensions' `desks.active`. */
  setActiveDesk(desk: ActiveDesk): void
  /** The window's functions (app/shared/functions.ts), whole each time: main offers them to tetherd and hands the calls over; each is answered once. */
  offerFunctions(functions: FunctionInfo[]): void
  onFunctionCall(listener: (call: FunctionCall) => void): () => void
  functionResult(result: FunctionResult): void
  /** Main turned an extension on with the app open, asked by an agent: the window activates its own side of it, and of `ids`. */
  onExtensionTurnedOn(listener: (on: { id: string; ids: string[] }) => void): () => void
  /** The dotted keys that changed in settings.json (a write of ours or an edit on disk). */
  onSettingsChanged(listener: (keys: string[]) => void): () => void
  /** The file's parse errors changed (empty once it parses again). */
  onSettingsErrors(listener: (errors: SettingsError[]) => void): () => void
  /** Saving settings.json failed for good (the choice stays in force in memory). */
  onSettingsWriteFailed(listener: (message: string) => void): () => void
}

declare global {
  interface Window { tether: TetherApi }
}
