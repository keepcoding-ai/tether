// Renderer entry: dockview grid of terminal panels (panel id === slotId), toolbar, new-panel dialog,
// keyboard shortcuts, layout persistence, the "closed slots" menu, and the start/resume flow of each
// panel (auto-start of exited slots on launch, the unconfirmed choice, error actions).
import { reportActivationFault } from './faults.ts'
import { systemNewTabOf } from './system-new-tab-rules.ts'
import { PANE_STATE_TEXT } from '../shared/pane-state.ts'
import { type AddPanelOptions, type DockviewTheme, type GroupPanelPartInitParameters, type IDockviewPanel, type SerializedDockview } from 'dockview-core'
import type { Event as DaemonEvent, Notice, Profile, SlotKind, SlotState } from '../../src/daemon/protocol.ts'
import type { SlotExt as SlotCreateExt } from '../../src/core/slot-ext.ts'
import type { ConnectionState, ExtensionTurnedOn, RequestBody, SettingEntry, WaitingSlot } from '../shared/api.ts'
import type { AskRequest, Confirmations } from '../shared/dialog.ts'
import { stepFontSize, type FontSizeCommand } from '../shared/font.ts'
import { DEFAULT_APPEARANCE, fontOf, normalizeAppearance, terminalFontOptions, type TerminalAppearance } from '../shared/terminal-theme.ts'
import { normalizeTheme, type ThemeState } from '../shared/theme.ts'
import { appCommands, unreadLabel, GROUP, type CommandHost } from './app-commands.ts'
import { createCommandActs, type DeskPlace, type Placed } from './command-acts.ts'
import { neighbourIn } from './neighbour-rules.ts'
import { installBuilderGuard, isBuilder, onBuilderChange, setBuilder } from './builder-mode.ts'
import { BuilderPill, type PillBoard } from './builder-pill.ts'
import { commandFromContribution, CommandRegistry, logFailed, type CommandContext } from './commands.ts'
import { offerCommands } from './window-functions.ts'
import { DIRECTIONS, DUPLICATE_LABEL, duplicateRequest, EMPTY_SUFFIX, NEW_FRAME_LABEL, NEW_PANEL_LABEL, PLACEMENT_LABEL, SPLIT_EMPTY_LABEL, type Direction, type Target } from './create.ts'
import { terminalKeyOwner } from './key-capture.ts'
import { ChordDispatcher, scopeOf as keyScopeOf } from './chord-dispatch.ts'
import { ChordPill, escapeHtml } from './chord-pill.ts'
import { formatKeybindingsFile, mergeKeybindings, overridesFor, parseKeybindingsFile, type FixedBinding, type KbCommandInfo, type KeybindingsFileInfo } from './keybindings-rules.ts'
import type { KeybindingsFileState } from '../shared/keybindings.ts'
import { EMPTY_COMPONENT, EMPTY_TAB, EMPTY_TITLE, newEmptyPanelId, withEmpty, type EmptyOrigin } from '../shared/empty.ts'
import { EmptyPanel, emptyTab, type EmptyHost, type EmptySnapshot } from './empty-panel.ts'
import { type Choice, CHOICE_PREFIX, choiceOf, chooserItems, contributeChooser, PASTE_PREFIX, rememberProfile, SOURCE_PREFIX } from './chooser-rules.ts'
import { CHOOSER_SCREENS, presentTypes } from './chooser-types.ts'
import { dirName } from './chooser-detect.ts'
import { createItemsOf } from './create-items.ts'
import { Chooser, type ChooserHost, type ChooserSnapshot, type ChooserState } from './chooser.ts'
import { YourAgents } from './your-agents.ts'
import { ACCOUNT_ENGINE, ACCOUNT_KIND, turnOnText } from './your-agents-rules.ts'
import { CommandPalette, type PaletteModeProvider } from './palette.ts'
import { fileOpenFailedSituation, openFile, type OpenFileOptions } from './file-open.ts'
import { SELF_PAD_NEXT, selfPadRefusal } from './self-pad-rules.ts'
import { AGENTS_PREFIX, palettePrefixes, PaneVisits, type PaletteInputMode, type PaletteMode, type PalettePrefixProvider } from './palette-rules.ts'
import { agentRows, type PaletteAgent } from './palette-agents.ts'
import { editSetting, TERMINAL_FONT_KEY, TERMINAL_THEME_KEY, terminalEntries } from './palette-settings.ts'
import { beginPaneDrag, boardAct, unfoldPane, type BoardAct, type Desk, deskHolding, type DeskHost, draggedPaneId, groupView, placeStats, transferFrame, transferPanel } from './desk.ts'
import { boardStats } from './boards.ts'
import { DeskSet, type PaneFacts } from './desk-set.ts'
import { activeDeskOf, activeDeskSender } from '../shared/active-desk.ts'
import { type LinkAct, defaultDesk, linkDesk, personBirth, rememberedDesk } from './person-desk-rules.ts'
import { mergeFolders, mergeProfiles, suggestFolder, suggestNoteDestination, suggestProfile, type HabitSet } from '../../src/core/desk-habits.ts'
import type { DeskInfo as AffinityDesk } from '../../src/core/desk-affinity.ts'
import { SurfaceHosts, type FreezeTiming } from './surface-host.ts'
import { DeskSwitch, sealNode, type DeskAttention } from './desk-switch.ts'
import type { OverflowSeal } from './desk-switch-rules.ts'
import { attentionLines, BadgeBoard, effectiveAttention, routedAttention, SealBoard, type AttentionHandle } from './seal-rules.ts'
import { deskMark, markAttention, routedHue, type DeskMark } from './desk-mark.ts'
import { deskTokens, deskTokensOf, nextDeskColor, nextDeskName, readDeskColor, SPECIAL_DESK_COLOR, specialDeskTokens, type DeskHue } from './desks.ts'
import { DEFAULT_UI, DIM_LEVELS, stepTextScale, TEXT_SCALE_DEFAULT, type UiSettings, type DimLevel } from '../shared/ui-settings.ts'
import { cleanDeskName, cycleDesk, deskAt, neighbourDesk } from './desks.ts'
import { askDialog, dialogOpen } from './dialog.ts'
import { drawerView, type DrawerView } from './drawer.ts'
import { ActiveDrawer, drawerKeyEdit, drawerKeyLabels, drawerTrailParts, DRAWER_ROW_ICONS, KEYS_EXTENSION_ID, writeDrawerKeys, drawerIdOf, drawerNumberOf, isEmptyDrawer, judgeDrawerKey, ownKeysOf, popupKeyLabel, stripBolts, withDrawerKey, drawerToggleCommand } from './drawers-rules.ts'
import { createDrawerPrefs, type DrawerPrefsStore } from './drawer-prefs.ts'
import { DRAWER_MODE_LABELS, DRAWER_MODES, DRAWER_NAME_MAX, type DrawerMode } from '../shared/drawer-settings.ts'
import { FramesPad } from './frames-pad.ts'
import { countAttention, escAction } from './drawer-rules.ts'
import { quickCwd } from './drawer-cwd-rules.ts'
import type { PauseBatch } from '../../src/daemon/pause.ts'
import { pauseBand, pauseTabMark } from './pause-rules.ts'
import { bulkCloseSituation, forgetEndedSituation, stopHeldSituation, turnState } from './sessions-rules.ts'
import { closedSessionsOf, closedSignature, type ClosedSession } from './closed-sessions-rules.ts'
import { setSelectMenu, type SelectMenu } from './select-button.ts'
import { createSessionsMenu, type SessionsMenu } from './sessions-menu.ts'
import { createQuickMenu, type QuickMenu } from './quick-menu.ts'
import { setupToolbarOverflow } from './toolbar-overflow.ts'
import { barStats, createActionBar, resetBarStats, type ActionBar } from './action-bar.ts'
import { CLOSE_LABEL, LINK_ID, LINK_LABEL, PEEK_ID, TAB_CLOSE_ID, isActionRow, isCloseRow, isLinkRow, findTabCloseRow, withRowBeforeFloor, withTabMenuBasics } from './tab-menu-basics.ts'
import { dynamicRowId, withExtRowIds } from './menu-row-ids.ts'
import { groupId } from '../shared/actions/types.ts'
import { stateFor, type Customization, type LevelInput, type Pin, type ResolvedMenuState } from '../shared/actions/schema.ts'
import { presetPins } from '../shared/actions/preset.ts'
import { glyphMark, pinButton } from './pin-button.ts'
import type { Mark } from '../shared/actions/mutate.ts'
import { applyMark, applyMovePin, getMenuState, onMenuStateChange, seedMenuSurface } from './menu-state.ts'
import { PAD_DOCK_ID } from './pad-dock.ts'
import { attachPinDrag } from './pin-drag.ts'
import { openPinMenu, setPinMenuHost } from './pin-menu.ts'
import { menuCatalog, menuTree, stripBySide, type CloseKind, type RowMarks, type TreeStripPin } from './menu-tree.ts'
import { noteSurface, openQuickActionsScreen } from './surface-catalog.ts'
import { groupedPaneMenu, groupedTabMenu, withSubmenuBeforeLast, type PaneMenuOps, type TabMenuGroup, type TabMenuOps } from './tab-menu-groups.ts'
import { endedLabel, namesLabel, panesByLabel, searchTabs, type SearchTab } from './session-search-rules.ts'
import { lastActivityOf, sessionStateOf } from '../../src/daemon/sessions-vocab.ts'
import { setupSessionSearch, type SessionSearch } from './session-search.ts'
import { ICON_NAMES, icon, KIND_ICON, type IconName } from './icons.ts'
import { emptyDeskView, renderEmptyDeskView, setOwnEmptyState } from './empty-desk-view.ts'
import { popupEscCloses, type PopupEscInput } from './special-desk-rules.ts'
import { bindChosenHue, hueOf } from './agent-hue.ts'
import { BRAND } from '../shared/brand.ts'
import { StatusRegistry, statusViewsOf } from './status-rules.ts'
import { StatusBar } from './status-bar.ts'
import { setupBell } from './bell.ts'
import { setupUpdateNotice } from './update-notice.ts'
import { UPDATE_CHANNEL_KEY } from '../shared/update-settings.ts'
import { showToast, toastSnapshot } from './toast.ts'
import { askCarousel } from './ask-card.ts'
import { PaneRequests } from './pane-requests.ts'
import { PaneFeet } from './pane-feet.ts'
import type { AskIdentityInput } from '../shared/ask-rules.ts'
import { ASK_OWNER, wireAgentAsks } from './ask-agents.ts'
import { slotTitle } from '../shared/agent-info.ts'
import { openMoveDialog } from './move-dialog.ts'
import { paneDropOnDesk, type PaneDropAsk } from './desk-pane-drop-rules.ts'
import { draggedPane, dropOnDeskName, type DraggedPane } from './pane-drag-rules.ts'
import { beginUnbornDrag, unbornDragged, type UnbornPane } from './unborn-drag.ts'
import { openSessionsDialog, refreshSessionsDialog } from './sessions-dialog.ts'
import { buildTree, DRAWER_SCOPE, type FrameViewJSON, type MoveMode, type MoveOp, type ScopeModel } from './move-rules.ts'
import { DRAWER_DESK_IDS, drawerDesksOf, emptyLayout, isPersonChange, type Layout, migrateLayout, orphanedPanels, planRestore, withDrawerDesks, withSystemDesk } from './layout.ts'
import { ReturnPlaces, toggleStep, type Destination, type Place } from './return-place-rules.ts'
import { ProcRecipeRegistry } from './proc-recipes.ts'
import { goToPill, isInFront, litPill, PanePillRegistry, pillClick, pillTargets, type PillTarget } from './system-pill-rules.ts'
import { SystemDeskRegistry, type SystemDeskDescriptor } from './system-desk-rules.ts'
import { SideBars, type PadMenuOptions } from './sidebars.ts'
import { padAgent } from './pad-identity.ts'
import { otherSide, PadRegistry, panelIdsOfPad, padToggleCommand, SIDE_LABEL } from './sidebar-rules.ts'
import { copyPaneId, padOwnerDesk, planPadLink, planPaneLink, signsQuietLink } from './pad-link-rules.ts'
import { buildFrameTree, closeFrames, hasContent, padHolding, panesOf, pruneMeta, readFrameMeta, savedFramePanes, type FrameSnapshot, type SavedFramePane, type FrameSource, type PanelFrameMeta, type PanelFrameTree } from './panel-frames.ts'
import { detailsLabel, detailsOpen, withDetails } from './pane-details.ts'
import { hintOf, QueueOrder, sameHint, type PaneHint } from './loading.ts'
import { createConnectionGate } from './connection-gate.ts'
import { remeasureTabStrips, repaintPinnedHeads, repaintRequestChips, repaintStripBars, TabStripActions } from './tab-strip.ts'
import { HEADER_PEEK_OPTIONS, headerPeekOffered, menuPeekRun } from './peek-header-rules.ts'
import { createKit } from './ext-kit.ts'
import { liveTypeOf, PaneRegistry, standInTypes, type ClosedEntry, type PaneLayout, type PaneType, type StandInWhy } from './pane-registry.ts'
import { captureWork, moveKeepingWork, pendingOf, restoreWork, settleForOwner, workOf } from './pane-work.ts'
import { createGuideExits, deskUnits, frameUnit, paneUnit, wholeDeskUnit } from './guide-exits.ts'
import { askName, NAME_FIELD_INPUT_ID } from './name-field.ts'
import { drawerMoreButton } from './drawer-pill-more.ts'
import { canConvertDrawer, convertedDeskName, CONVERT_DRAWER_COMMAND, CONVERT_DRAWER_ROW, CONVERTED_DESK_DEFAULT, CONVERTED_DESK_LABEL, rehomeDrawerIssues } from './drawer-convert-rules.ts'
import { leaveNoticeSituation, leaveSituation } from './situations.ts'
import { PaneTab, type PaneTabHost } from './pane-tab.ts'
import { hasOwnRename, ownsPress, renameRoute } from './pane-tab-rules.ts'
import { slotTabLetter, terminalTab } from './terminal-tab.ts'
import { tabMark, tabMarkTip } from './turn-rules.ts'
import { lendRefusal, paneLendPlan, type LendRefusal, type LoanState } from './pane-loan-rules.ts'
import { lentNoticeElement, PaneShell, type ShellLoan } from './pane-shell.ts'
import { lendFresh, standInApi } from './pane-fresh.ts'
import { emptyLayout as emptyPaneLayout, extensionsLayout, terminalLayout, TERMINAL_COMPONENT, TERMINAL_TAB } from './core-pane-layouts.ts'
import { activateExtensions, type ActivationResult, type ExtensionStates } from '../shared/ext-activation.ts'
import { PRODUCT_EXTENSIONS } from '../shared/ext-product.ts'
import { resolveExtensions, type ExtensionChoices } from '../shared/ext-state.ts'
import { appMotors, registerAgentUi } from './agent-ui.ts'
import { isRetiredProfile, shownProfiles } from '../../src/core/motor-shown.ts'
import { registerProfileOption } from './profile-options.ts'
import { ProcsStore } from './procs-store.ts'
import type { ChoiceResolution, ChooserDestination, ChooserDestinations, ChooserPlace, ChooserSource, ChooserSourceScope, ContextMenuEntry, ContextMenuItem, CoreRowId, ContextMenuRow, ContextMenuSurface, FileOpener, FilePane, LooseCause, ManagerMenuOptions, MenuPin, PadHost, PadType, SearchSource, TabMenuOptions, TetherUi, WakeAnswer } from './ext-api.ts'
import { DESK_PLACE_LABEL, GO_DESK_LABEL, GO_PANE_LABEL, WAKE_DESK_LABEL, WAKE_PANE_LABEL, managerDeskItems, managerDeskTail, managerGroupedEntries, managerPaneEntries } from './manager-menu-rules.ts'
import { AfarPane, DisabledPane, disabledTab, type DisabledPaneHost } from './disabled-pane.ts'
import { arrangeDesk, rememberDesk, type DeskMemory } from './afar-arrange.ts'
import { applyFollow } from './afar-follow.ts'
import { faceAfar, SHELL_FACE, shellFace } from './afar-face.ts'
import { offeredRows, offers } from './afar-offer.ts'
import { byTouch, isNarrow, Narrow, type NarrowDesk } from './narrow.ts'
import { chatWaiting, deskWaiting, type FunnelDesk, type FunnelHost, openChatsFunnel, openDesksFunnel, pickDeskInFunnel } from './phone-funnel.ts'
import { openStopAgents, stopAgent, type StopHost } from './phone-stop.ts'
import { offersStopNow, withStopRow } from './phone-stop-rules.ts'
import { afarPins, windowPins } from './phone-pins.ts'
import { PcActs } from './afar-acts.ts'
import { seenName } from '../../src/remote/app-acts.ts'
import { AfarScreen, afarPaneLayout, afarStore, afarWhyOf, desksAreThePcs, isAfar, painted, personIsHere, WIDE_PX } from './afar.ts'
import { extensions } from '../../extensions/index.renderer.ts'
import { beingIdentity, onDidChangeBeings } from '../../extensions/for-agents/renderer/owner-name.ts'
import { isBeingId } from '../../src/being-id.ts'
import { testManifests } from '../../extensions/index.manifests.test-build.ts'
import type { ExtensionEntry, ExtensionManifest } from '../../extensions/types.ts'
import { channelPaneId } from '../../extensions/channels/manifest.ts'
import { channelLabel } from '../../extensions/channels/renderer/broadcast-rules.ts'
import { channelEmbeds } from '../../extensions/channels/renderer/embed.ts'
import { addToCatalog, extensionCatalog } from '../shared/ext-catalog.ts'
import { wholeManifest } from '../shared/ext-manifest.ts'
import { externalEntries, externalUrl, EXTERNAL_EXT_SCHEME, ownFaults, STYLE_FILE, type Blockable, type WindowExtension } from '../shared/external-ext.ts'
import { createExternalErrors, type ExternalErrors } from '../shared/external-errors.ts'
import { DisposableStore, toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'
import { addSelfRemoving } from '../shared/store-disposable.ts'
import { uiIpc } from '../shared/ext-ipc.ts'
import { CORE_SETTINGS } from '../shared/core-settings.ts'
import { generateSettingsSchema } from '../shared/settings-schema.ts'
import { monaco, setSettingsSchema } from './monaco.ts'
import { installMonacoLinks } from './monaco-links.ts'
import { channelPaneOf, channelRefs, openChannelLink, openSpeechLink, setChannelSource, showSpeechNext } from './channel-links.ts'
import { type LinkPreview, type LinkPreviewFacts, type LinkTargetNow, linkPreviewOf, opensInQuickViewFirst, previewSizeOf } from './link-preview-rules.ts'
import { type QuickFrame, type QuickSize, quickAbilities } from './quick-card-rules.ts'
import { hasBinaryViewer } from '../shared/preview.ts'
import type { LineColumn } from '../shared/file-open.ts'
import { linkBirth, type LinkBirth } from './door/agent-birth-rules.ts'
import { IS_MAC, fileReferenceOf, howOf, openLink, setLinkHandler, type AppLinkOrigin, type LinkOrigin } from './link-open.ts'
import { linkElement } from './link-element.ts'
import { linkKindHandler, registerLinkKind } from './link-kinds.ts'
import { createLinkify } from './linkify-dom.ts'
import { createLinkBits } from './link-bits.ts'
import { cachedPathResolver } from '../shared/text-paths.ts'
import { bridgeOpener, type LinkMenuAct, setBridgeOpener, setBrowserOpener, setLinkMenuHandler, setLinkMenuRowsProvider, showLinkMenu, tetherBrowserOpener } from './link-menu.ts'
import { type LinkMenuAction, type LinkMenuFacts, type LinkMenuRow, linkCopyText, browserPlacement, isPeekClick, normalizePlainClick, linkMenuPlan, peekKey, plainClickOf, relativeCopyText } from './link-menu-rules.ts'
import { plainClickChosen, plainClickPref, setPlainClickPref } from './link-click-pref.ts'
import { plainClickStars } from './link-menu-star.ts'
import { type LinkTarget, registeredKindOf } from '../shared/links.ts'
import { ConfigurationRegistry, readExtensionsSettings, withSetting, writeExtensionsSettings, type ExtensionsSettings, type SettingValue } from '../shared/vscode-configuration-registry.ts'
import { MenuId, type MenuItem as RegistryMenuItem } from '../shared/vscode-menu-registry.ts'
import { appMenuRows, coreMenuRegistry, menuItemOf, type AppMenuItem } from './app-menu.ts'
import { phoneMenu } from './menu-phone.ts'
import { hostPopup, type HostedPopup } from './phone-popup.ts'
import { attachSubmenus, followPointer } from './menu-submenus.ts'
import { bindMenuControl, stepControl, type MenuControl, type MenuControlView } from './menu-control.ts'
import { compareFolders, deriveFolders, EMPTY_WORKSPACE, folderOf, isEmptyChange, moveFolder, openFolder as openWorkspaceFolder, pathKey, pinnedInOrder, readWorkspace, togglePin, unpinFolder, workspaceCommands, type PaneSource, type ProjectFolder, type WorkspaceState } from './workspace.ts'
import type { ToastTarget } from '../shared/toast-target.ts'
import type { CreateResult, DeskTree, DeskView, LabelledPane, PaneBanner, PaneFace, PaneInfo, PaneUseKind, PeekNewSpec, PickItem } from './ext-api.ts'
import { deskTreeOf, type TreePaneFacts } from './desk-tree-rules.ts'
import type { DeskInfo } from './desks.ts'
import { DoorHost, withDeskMenuGroup, withPaneMenuItems, withPaneMenuTop, type DeskSleep, type PaneMove } from './door/host.ts'
import { ExtensionsPanel, extensionsTab, OUTSIDE_SURFACE, type ExtensionsHost } from './extensions-panel.ts'
import type { PickRowMenus } from './door/picker.ts'
import { type EmblemHost, emblemOfPanel, initEmblems, openEmblemMenu, openHueMenu, slotIdentityChanged } from './tab-emblems.ts'
import { IDENTITY_ICONS, IDENTITY_IDS, IDENTITY_LABELS, identityKinds, withIdentityBlock, type IdentityKind } from './identity-menu-rules.ts'
import { labelIdsOf, PANE_LABELS_MAX, readLabels, relabel, type Relabel, shownLabels } from '../shared/label-rules.ts'
import { EMBLEM_ICONS } from './emblem-icons.ts'
import { allLabels, bindLabels, labelChip, labelsMenuRow, wornLabels } from './label-menu.ts'
import { chosenHueOf, emblemIdOf, emblemParam, planEmblemMigration } from './slot-identity-rules.ts'
import { agentRowOf, identityOf, markOf, rowSeals, slotRowInput } from './agent-identity.ts'
import { badgeOf, tabListRowOf } from './agent-row-rules.ts'
import { letterOf, menuRowIdentity } from './agent-identity-rules.ts'
import { menuRowName } from './menu-row-name.ts'
import { extensionRows, nextCatalog } from './extensions-list.ts'
import { agentPaneChanges, agentPaneOf, loosePaneOf, rondaAnswerOf, rondaSetRequest, type AgentPane } from './agent-panes.ts'
import { AgentNamesView } from './agent-names.ts'
import { profileViewsOf } from './profile-views.ts'
import { trackedTab } from './tab-tracking.ts'
import { estimateGrid, groupHeaderHeight, PROBE } from './panel.ts'
import { PeekCard, type PeekHost, type PeekPaneFacts, type PeekPaneOptions } from './peek.ts'
import type { MenuSpec, PlaceHost } from './place-menu.ts'
import { cardHoldsKeys, commandAim, lentNotice, paneKindLabel, paneLentNotice, paneOwns, paneRoute, PEEK_CLOSE_COMMAND, peekEscAction, peekHeader, peekKeeps, peekRoute, screenOwns, tabInView, type CardKeyboard, type TabPlace } from './peek-rules.ts'
import { installPerfCollector, perfData } from './perf-collector.ts'
import { extendProbe } from '../../src/core/perf-probe.ts'
import { effectiveStatus, KIND_LABEL, STATUS_LABEL, TerminalPanel, panelTitle, type PanelAction, type PanelHost, type SlotError } from './panel.ts'
import { closeWaitingSituation, waitingOverlay, waitingTip, type WaitingState } from './waiting-pane.ts'
import type { Grid } from './term-grid.ts'
import { defaultOf, ProfileManager } from './profiles.ts'
import { applyDerivedAgents } from './derived-agents.ts'
import { chordOfEvent, chordOn, contributeKeybindings, formatKeys, isModifierOnly, keysLabel, keybindingEntries, keyTable, KeyTable, PANE_SHORTCUTS, setKeyTable, shortcutHint, TERMINAL_INPUTS, terminalInputOf, type Chord, type Keybinding } from './shortcuts.ts'
import { associateLinksFailedSituation, associateLinksSituation, closedTabSituation, linkKindOffSituation, linksAssociatedSituation, missingTabSituation } from './situations.ts'
import { askerOf, linkManner, noteUrl, parseTetherUrl, tabUrl } from '../shared/tether-url.ts'
import { markKeyboardTab, pulseTab, tabCell } from './tab-marks.ts'
import { closeDeskSituation, closePanelSituation, hibernateSituation, suspendSituation, folderName, moveFailedSituation, NO_PROFILE, restartFailedSituation, quitAllSituation, relaunchFailedSituation, reloadAllSituation, switchProfileFailedSituation, switchProfileSituation, switchProfileUnconfirmedSituation, unseenFailedSituation } from './situations.ts'
import { loadTerminalFonts, TerminalThemeDialog, terminalFontsLoaded } from './terminal-theme.ts'
import { restartDaemonSituation, trayFirstCloseSituation } from './tray-situations.ts'
import { ALLOW_SUSPEND_LABEL, AUTO_SUSPEND_OFF, canSuspendNow, DEFAULT_SUSPEND, isBusyTurn, NO_SUSPEND_LABEL, normalizeSuspend, SUSPEND_SWEEP_MS, SuspendBook, sweepSuspend, type SuspendCandidate, type SuspendOutcome, type SuspendSettings } from './suspend.ts'
import { appStartsPane, reconcileLayoutWants, wantMark, type WantMark } from './slot-want.ts'
import { HibernationStops, offersHibernate } from './hibernate-rules.ts'
import { watchOverlays } from './overlay-freeze.ts'

const COMPONENT = TERMINAL_COMPONENT
const TAB = TERMINAL_TAB
const SAVE_DEBOUNCE_MS = 300

const slots = new Map<string, SlotState>()
/** Agent names the screen saw, plus the daemon's last-seen registry (asked at boot): `ui.agents.nameOf`. */
const agentNames = new AgentNamesView()
const panels = new Map<string, TerminalPanel>()
/** The tab of every pane (pane-tab.ts). */
const paneTabs = new Map<string, PaneTab>()
/** Badges the extensions put on their pads' icons and system desks' pills (seal-rules.ts). */
const badges = new BadgeBoard()
/** Attention seals the extensions raised on panes. */
const seals = new SealBoard(paneId => refreshSeals(paneId))
/** The stand-ins of an extension that does not run here (`registerPlaceholders`), by type id. */
const standInTypeIds = new Set<string>()
/** What the device of a screen afar keeps: the arrangement of the desks and, beside it, the pads of the phone's bar. */
const device = isAfar() ? afarPins(afarStore()!) : undefined
/** This screen when it is away from the PC (afar.ts): the PC's desks, read, and this screen's own arrangement. Undefined on the PC. */
const afar = device ? new AfarScreen({
  store: device.store,
  ask: body => window.tether.request(body),
  panes: { type: id => (standInTypeIds.has(id) ? undefined : paneTypes.get(id)), hasSlot: id => slots.has(id) },
  wide: () => window.innerWidth >= WIDE_PX,
}) : undefined
/** The acts on the PC's desks, asked of it; undefined on the PC. */
const pc = afar && new PcActs({ ask: body => window.tether.request(body), tell: (text, front) => showToast({ text, ...(front ? { front } : {}) }).dismiss })
/** The agent door's renderer side (app/renderer/door/host.ts): main.ts only hands it its seams. */
const door = new DoorHost({
  desksElsewhere: afar !== undefined,
  headsChanged: id => repaintPinnedHeads(id),
  layoutRestored: () => layoutRestored,
  hasPane,
  desk: id => (desks.has(id) ? { asleep: desks.desks.find(d => d.id === id)?.asleep === true } : undefined),
  // The pane a daemon request asked for: in the asked desk, not active, and the desk stays where it is.
  addPane: (slot, deskId, asleep) => {
    slots.set(slot.slotId, slot)
    placeOnDesk(slotPanelOptions(slot), deskId, false)
    scheduleSave()
  },
  sleep: slotId => {
    if (asleepPanes.has(slotId) && deskSleptPanes.has(slotId)) return
    asleepPanes.add(slotId); deskSleptPanes.add(slotId)
    scheduleSave()
  },
  layout: () => layoutJSON(),
  frontDesk: () => desks.activeDeskId,
  paneType: component => (component === COMPONENT ? 'terminal' : paneTypes.byComponent(component)?.id ?? component),
  paneFile: (component, params) => (component === COMPONENT ? undefined : paneTypes.byComponent(component)?.fileOfParams?.(params)),
  paneShows: (component, params) => (component === COMPONENT ? undefined : paneTypes.byComponent(component)?.showsOfParams?.(params)),
  systemDeskName: id => desks.systemDesks.find(d => d.id === id)?.name,
  sendDeskMap: map => (afar ? Promise.resolve(desksAreThePcs()) : window.tether.request({ t: 'desk-map', map })),
  slots: () => slots.values(),
  slot: slotId => slots.get(slotId),
  ownerName: slotId => { const o = slots.get(slotId); return o ? panelTitle(o) : undefined },
  closeGuide: (paneId, process) => closeGuideQuiet(paneId, process),
  closeSlotless: paneId => closeSlotlessSettled(paneId),
  moveQuiet: (paneId, from, to) => movePaneQuiet(paneId, from, to),
  relabel: (paneId, change) => relabelPane(paneId, change),
  hibernate: async slotId => {
    const s = slots.get(slotId)
    if (!s || !findPanel(slotId)) return 'no-pane'
    if (asleepPanes.has(slotId)) return 'already'
    await hibernatePanes([slotId], `da guia "${panelTitle(s)}"`, undefined, false)
    return 'asleep'
  },
  suspend: async slotId => {
    const s = slots.get(slotId)
    if (!s || !findPanel(slotId)) return 'no-pane'
    if (suspended.has(slotId)) return 'already'
    if (!canSuspendNow(s, asleepPanes.has(slotId), false, suspended.isNoSuspend(slotId))) return 'cannot'
    await suspendPane(slotId, false)
    return 'suspended'
  },
  hibernateDesk: (deskId, spare) => hibernateDeskFor(deskId, spare),
  wakeDesk: async (deskId, spare) => {
    if (!desks.has(deskId) || desks.isSystem(deskId)) return { state: 'no-desk', panes: [] }
    const was = desks.desks.find(d => d.id === deskId)?.asleep === true
    const started = wakeDesk(deskId, new Set(spare))
    return { state: was || started.length > 0 ? 'woke' : 'already', panes: started }
  },
  log: message => console.warn(message),
})
const askIdentityOf = (slotId: string): AskIdentityInput => {
  const s = slots.get(slotId)
  const being = beingIdentity(slotId)
  return { kind: s?.kind ?? 'shell', name: s ? slotTitle({ name: s.name, title: s.title, cwd: s.cwd ?? slotId }) : being?.name ?? slotId, seed: slotId, emblem: emblemOfPanel(slotId), type: being?.type }
}
// The agents' notices and questions (src/daemon/ask.ts) on the corner card; the identity comes from the slot.
wireAgentAsks({
  daemon: door.daemonFor(ASK_OWNER),
  carousel: askCarousel(),
  identityOf: askIdentityOf,
  openAgent: slotId => revealPane(slotId),
})
/** The dot a pane's request puts on its tab while the pane is out of sight, by pane. */
const requestSeals = new Map<string, number>()
/** What the panes need from the person (`TetherUi.panes.setRequests`): docked on the pane, or on the corner card. */
const paneRequests = new PaneRequests({
  shellOf: id => paneShells.get(id),
  exists: id => slots.has(id) || hasPane(id),
  titleOf: id => paneFacts(id)?.title ?? askIdentityOf(id).name,
  identityOf: askIdentityOf,
  openAgent: id => revealPane(id),
  reveal: id => revealPane(id),
  focusPane: id => focusPane(id),
  setAttention: (id, message) => {
    const seal = requestSeals.get(id)
    if (message === undefined) { if (seal !== undefined) { requestSeals.delete(id); seals.resolve(seal) } }
    else if (seal === undefined) requestSeals.set(id, seals.raise('core', id, message, true).id)
    else seals.update(seal, message)
  },
  chipsChanged: () => repaintRequestChips(),
  linkify: text => linkifyText(text, { plainOpens: true }),
  carousel: askCarousel(),
})
const sealActivations = new Map<number, Set<() => void>>()
/** The empty panes (F5): a reserved place with the chooser inside (app/renderer/empty-panel.ts). */
const empties = new Map<string, EmptyPanel>()
/** The "Atalhos de teclado" screens (F5, delivery 5; one is the rule, the map keeps the layout honest). */
const extensionsPanels = new Map<string, ExtensionsPanel>()
/** Every kind of pane (F9): the registry main.ts and the extensions register into (see "pane types" below). */
const paneTypes = new PaneRegistry<PaneType>()
/** The shell around every dockview pane's content, by pane id (pane-shell.ts: what lends a pane to the quick view). */
const paneShells = new Map<string, PaneShell>()
/** What extensions follow through TetherUi.theme: every theme applied, every terminal appearance painted. */
const themeListeners = new Set<(scheme: ThemeState['scheme']) => void>()
const appearanceListeners = new Set<(a: TerminalAppearance) => void>()
/** The chooser items extensions contribute, by item id: what picking one opens (TetherUi.chooser). */
const chooserResolvers = new Map<string, (cwd: string, destination?: ChooserDestination, spec?: { deskId?: string }) => Promise<ChoiceResolution>>()
const chooserDestinations = new Map<string, ChooserDestinations>()
/** The rows of the rail's types, by type, in registration order: the extensions' (TetherUi.chooser.source) and the core's own (files, screens). */
const chooserSources = new Map<ChooserSourceScope, ChooserSource[]>()
function addChooserSource(scope: ChooserSourceScope, source: ChooserSource): () => void {
  const list = chooserSources.get(scope) ?? []
  list.push(source)
  chooserSources.set(scope, list)
  return () => { const i = list.indexOf(source); if (i !== -1) list.splice(i, 1) }
}
/** The settings page's "show this setting" (the settings-screen extension registers it). */
let settingsRevealer: ((key: string) => void) | undefined
/** The panes standing in for a disabled extension's saved panes (app/renderer/disabled-pane.ts). */
const placeholders = new Map<string, DisabledPane | AfarPane>()
/** Error of the last refused `start` per slot (the daemon does not store `already-open` / `unconfirmed`). */
const startErrors = new Map<string, SlotError>()
/** Slots with a `start` request in flight. */
const pendingStarts = new Set<string>()
let desks: DeskSet
/** The window when it is narrow (narrow.ts): one board at a time, the pads at the bottom. */
let narrow: Narrow | undefined
let strip: DeskSwitch
/** Chrome preferences (settings.json `ui`). */
let ui: UiSettings = DEFAULT_UI
/** The drawer: the active one of the four drawers, desks of the DeskSet outside the queue (drawer.ts); set by setupDock. */
let drawer: DrawerView
/** The last drawer used (drawers-rules.ts): the one "the drawer" means and the single ⚡ of the menu mode opens. */
const activeDrawer = new ActiveDrawer()
/** The drawers' names, default one and the capsule's mode (settings.json, drawer-prefs.ts); set by setupDock. */
let drawerPrefs: DrawerPrefsStore
/** The side bars and their pads (F10): the pads the extensions declare, what each shows, and the two bars on screen. */
const padRegistry = new PadRegistry()
/** The top bar's status icons the extensions declare and register (TetherUi.status), and the bar that draws them. */
const statusRegistry = new StatusRegistry()
/** The system desks the extensions declare (`contributes.systemDesks`), mirrored into the DeskSet by setupDock. */
const systemDeskRegistry = new SystemDeskRegistry()
/** The empty state an extension drew for its system desk (`systemDesks.setEmptyState`), by desk id. */
const systemDeskEmpty = new Map<string, () => HTMLElement>()
/** Draws a mounted desk's empty frames again (its own empty state came or went after the desk was born); none before setupDock. */
const repaintEmptyDesk = (deskId: string): void => { (desks as DeskSet | undefined)?.desk(deskId)?.repaintEmpty() }
/** The "new tab" an extension gave its system desk's "+" and Ctrl+Shift+T (`systemDesks.setNewTab`), by desk id. */
const systemDeskNewTab = new Map<string, () => void>()
/** The titles the manifests give the system desks' toggle commands (`toggleTitle`). */
const systemToggleTitles = new Map<string, string>()
/** The panes the extensions pin in the capsule (`contributes.panePills`). */
const panePillRegistry = new PanePillRegistry(() => renderSystemPills())
/** The background process recipes the extensions contribute (`contributes.procRecipes`), for TetherUi.procs.recipes. */
const procRecipeRegistry = new ProcRecipeRegistry()
let statusBar: StatusBar | undefined
const padTypes = new Map<string, PadType>()
let sidebars: SideBars | undefined
/** The live frames of the `frames: true` pads (one per global pad, one per desk for a desk pad): places panes live, like the desks and the drawer. */
const framePads = new Set<FramesPad>()
/** The pad each live pad's Desk belongs to (a pad's desk is fixed at its birth): where a pane is ends in one map read. */
const padOfDesk = new Map<Desk, FramesPad>()
/**
 * The pad whose frames hold the window's one focused frame; undefined while the desks (or the drawer) have it. Follows
 * where the keyboard or the pointer goes (followFocus): new panes, the shortcuts, Ctrl+K arrows and the F6 signals use it.
 */
let focusedPad: FramesPad | undefined

function setFocusedPad(pad: FramesPad | undefined): void {
  if (pad === focusedPad) return
  focusedPad = pad
  renderSystemPills()
  schedulePlaceNote()
  scheduleKeyboardTab()
  for (const desk of desks.mountedDesks) desk.paintFocus()
  for (const p of framePads) p.desk.paintFocus()
}

/** Focus or a press inside a pad's frames gives that pad the focused frame; inside the desks, the desks take it back. The drawer leaves it as it is. */
function followFocus(ev: Event): void {
  const t = ev.target as Element | null
  const box = t?.closest?.('.pad-frames')
  if (box) { const pad = [...framePads].find(p => p.element === box); if (pad?.isVisible) setFocusedPad(pad); return }
  if (t?.closest?.('#dock')) setFocusedPad(undefined)
}
/** Where the toggles of the capsule's targets go back to (return-place-rules.ts). */
const returnPlaces = new ReturnPlaces()
let placeTimer: ReturnType<typeof setTimeout> | undefined
/** The pane the person was on when the drawer came forward: the folder its quick shell opens in. */
let drawerFrom: string | undefined
/** The drawer's default shell is being created. */
let quickShellBusy = false
/** The whole file as last loaded; what the app keeps in memory (desks, drawer) is rewritten from the live state. */
let layoutFile: Layout = emptyLayout()
let layoutRestored = false
let saveTimer: ReturnType<typeof setTimeout> | undefined
let connection: ConnectionState | undefined
/** The daemon answered and `slots` holds its list: panes attach and the loading stages move on. */
let daemonIsReady = false
let resolveDaemonReady: () => void = () => {}
const daemonReadyPromise = new Promise<void>(r => { resolveDaemonReady = r })
/** The renderer's view of the daemon's start queue (positions for "Na fila (Nº n)"). */
const queue = new QueueOrder()
/** The layout file read at startup and painted at once (before the daemon answers); pruned once it does. */
let geometry: Promise<ReturnType<typeof migrateLayout>> | undefined
/** What is painted now; main owns the setting and pushes every change (user choice or OS switch). */
let theme: ThemeState = { setting: 'auto', scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' }
/** The terminal appearance in force (preset, font, weight, size, line height); main owns the file and echoes every change. */
let appearance: TerminalAppearance = DEFAULT_APPEARANCE
let themeDialog: TerminalThemeDialog
/** The saved appearance read and its font loaded: no panel opens before this, so xterm measures the real glyphs. */
const appearanceReady: Promise<void> = window.tether.getTerminalAppearance().then(async a => { appearance = a; paintInterface(a); await loadTerminalFonts(a); for (const l of appearanceListeners) l(a) })
/** Remembered dialog answers ("não perguntar de novo"); main owns the file and pushes every change. */
let confirmations: Confirmations = {}
/** The launch profiles (<home>/profiles.json), as last listed or pushed by the daemon's `profiles` event. */
let profiles: Profile[] = []
let profilesProblem: string | undefined
let manager: ProfileManager

// ---------- commands ----------
// Every action is a command (app/renderer/app-commands.ts); the ≡ menu, the chords and the palette read the registry.

const RECENT_COMMANDS_KEY = 'tether.commands.recent'
/** The last profiles opened through a chooser (ids, most recent first): the Recentes group and the initial highlight. */
const RECENT_PROFILES_KEY = 'tether.chooser.recent'
function loadRecentProfiles(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_PROFILES_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] }
}
/** The overall recent profiles: tetherd keeps them (`habits`); until it answers, what the old `localStorage` list held. */
let recentProfiles: string[] = loadRecentProfiles()
/** What the person opened in `deskId`: the folder (and the profile, when there is one) are told to tetherd. */
function noteHabit(deskId: string | undefined, folder: string | undefined, profileId?: string): Promise<boolean> {
  return door.habits.note({ ...(deskId ? { deskId } : {}), ...(folder ? { folder } : {}), ...(profileId ? { profileId } : {}) }).then(ok => {
    if (deskId) { deskHabits.delete(deskId); void habitsFor(deskId).then(notifyCreateItems) }
    return ok
  })
}
/** The habits of the desks as tetherd last answered (for the reads that cannot wait: the "+ Novo" rows). */
const deskHabits = new Map<string, HabitSet>()
const NO_DESK_HABIT = { folders: [], profiles: [] }
/**
 * The habits a new pane of `deskId` is suggested from (core/desk-habits): the desk's and the overall ones. `deskId` absent (a drawer, a
 * pad): only the overall ones. Without an answer from tetherd: the folders main keeps and the profiles this window remembers.
 */
async function habitsFor(deskId?: string): Promise<HabitSet> {
  const h = await door.habits.habits(deskId)
  if (!h) return { desk: NO_DESK_HABIT, global: { folders: await window.tether.recentFolders(), profiles: recentProfiles } }
  if (deskId) deskHabits.set(deskId, h)
  return h
}
/** The same, without waiting: what is known now (the desk's part asked in the background when it is not). */
function habitsNow(deskId?: string): HabitSet {
  if (deskId && !deskHabits.has(deskId)) void habitsFor(deskId).then(notifyCreateItems)
  return { desk: (deskId ? deskHabits.get(deskId)?.desk : undefined) ?? NO_DESK_HABIT, global: { folders: [], profiles: recentProfiles } }
}
/** On connecting: the old `localStorage` list of profiles goes to tetherd once (then it is dropped), and the overall list is read back. */
async function syncHabits(): Promise<void> {
  const legacy = afar ? [] : loadRecentProfiles()
  if (legacy.length && await door.habits.migrate(legacy)) { try { localStorage.removeItem(RECENT_PROFILES_KEY) } catch { /* nothing to drop */ } }
  const h = await door.habits.habits()
  if (!h) return
  recentProfiles = h.global.profiles
  notifyCreateItems()
}
/** The panes activated last (most recent first, a few): where the keyboard goes back to when a laid-out empty pane is left with Esc. */
const activeHistory: string[] = []
const VISITS_KEY = 'tether.palette.visited'
/** The panes the person was in, for the order of the palette's lists. */
const paneVisits = new PaneVisits({
  load: () => { try { return JSON.parse(localStorage.getItem(VISITS_KEY) ?? '[]') } catch { return [] } },
  save: ids => { try { localStorage.setItem(VISITS_KEY, JSON.stringify(ids)) } catch { /* storage unavailable: kept for the session */ } },
})
function noteActive(id: string | undefined): void {
  paneVisits.note(id)
  if (!id || activeHistory[0] === id) return
  activeHistory.unshift(id)
  if (activeHistory.length > 8) activeHistory.length = 8
}

/** Where the keyboard goes back to once a transient surface (the palette, a menu, a dialog, the toolbar) is left. */
const TRANSIENT_FOCUS = '#palette, .menu, #ctx-menu, dialog, #toolbar, .pal-phone, .dwr-sheet:focus, .dwr-foot, .dwr-head, .dwr-grab, .fun, .nw-config, .nw-bars'

function focusOwnerOf(el: Element | null | undefined): CommandContext['focus'] {
  return el?.closest('.xterm') ? 'terminal' : el?.closest('[data-editor]') ? 'editor' : 'none'
}

/**
 * The last owner of the keyboard that was not transient. The palette's own field has the focus while it lists
 * the commands: the editor's actions (available with `focus === 'editor'`) must still count the note as focused.
 */
let focusOwner: CommandContext['focus'] = 'none'
/** The last non-transient owner of the keyboard was inside the peek card (the palette over the card keeps aiming at it). */
let focusInCard = false
document.addEventListener('focusin', ev => {
  const t = ev.target instanceof Element ? ev.target : null
  if (t?.closest(TRANSIENT_FOCUS)) return
  focusOwner = focusOwnerOf(t)
  focusInCard = !!peekCard?.contains(t)
})
/** `body.frame-focus`: some frame holds the DOM focus. The dim rules read this class instead of a :has() on body,
 * which would re-check the whole document on every mutation inside a pane. Lives as long as the window. */
function syncFrameFocus(el: EventTarget | null): void {
  const inFrame = el instanceof Element && el.closest('.frame') !== null
  if (document.body.classList.contains('frame-focus') !== inFrame) document.body.classList.toggle('frame-focus', inFrame)
}
document.addEventListener('focusin', ev => syncFrameFocus(ev.target))
document.addEventListener('focusout', ev => syncFrameFocus(ev.relatedTarget))

/** The card and the keyboard, as peek-rules.ts commandAim reads them. */
function cardKeyboard(): CardKeyboard {
  const active = document.activeElement
  const transient = !active || active === document.body || !!active.closest(TRANSIENT_FOCUS)
  return { lent: !!(peekCard?.isOpen && peekCard.lentPane), modal: !!peekCard?.isModal, focusInCard: transient ? focusInCard : !!peekCard?.contains(active) }
}

/**
 * The pane the pane's commands aim at: the tab lent to the peek card while the keyboard is in the card (peek-rules.ts
 * cardHoldsKeys), else the current desk's active pane.
 */
function commandPaneId(): string | undefined {
  return cardHoldsKeys(cardKeyboard()) ? peekCard!.lentPane : currentDesk().activePanel?.id
}

/** The desk whose panes the commands act on; none while the keyboard is in a pad's frames or in a tab lent to the peek card. */
function deskInHand(): string | undefined {
  return padInFocus() || cardHoldsKeys(cardKeyboard()) ? undefined : desks.activeDeskId
}

/** The pads this screen's side rails show. */
function offeredPads(): ReturnType<typeof padRegistry.all> { return padRegistry.all().filter(p => offers(p.id)) }

function commandContext(): CommandContext {
  const active = document.activeElement
  const transient = !active || active === document.body || active.closest(TRANSIENT_FOCUS)
  const focus = transient ? focusOwner : focusOwnerOf(active)
  const activeId = commandPaneId()
  // The active pane's type and its context flags (PaneType.contextFlags: 'markdown.note', 'keybindings.screen'…).
  const type = activeId ? liveTypeOf(paneTypes, activeId) : undefined
  // A screen in the peek card adds its flags: its own commands work while it is there (the desk's pane stays the active one).
  const flags: ReadonlySet<string> = new Set([...(activeId ? type?.contextFlags?.(activeId) ?? [] : []), ...peekScreenFlags()])
  const keybindings = flags.has('keybindings.screen')
  const pad = sidebars?.current()
  const activeSlot = activeId ? slots.get(activeId) : undefined
  return {
    pane: !!activeId, ...(activeId && paneRequests.has(activeId) ? { request: true } : {}), ...(type ? { paneType: type.id } : {}), flags, ...(activeSlot ? { unread: !!activeSlot.attentionHeld } : {}), ...(activeSlot && activeSlot.kind !== 'shell' ? { noSuspend: suspended.isNoSuspend(activeSlot.slotId) } : {}), desks: desks.commonDesks.length, drawerOpen: drawer.isOpen, drawerFull: drawer.mounted && canConvertDrawer(desks.panesOf(drawer.id).map(p => p.id)), peekOpen: !!peekCard?.isOpen, focus, ...(keybindings ? { keybindings } : {}),
    pads: offeredPads().length, ...(pad ? { pad, padMoved: sidebars!.isMoved(pad) } : {}),
  }
}

/** The context flags of the screen shown in the peek card (none without one). */
function peekScreenFlags(): readonly string[] {
  const id = peekCard?.screenId
  return id ? liveTypeOf(paneTypes, id)?.contextFlags?.(id) ?? [] : []
}

/**
 * The chords that fire with the card open: the card's own few (peek-rules.ts peekKeeps); with a lent tab in it, what
 * peek-rules.ts commandAim aims at the card (the tab's own commands, the pane-level ones); with a screen in it, the
 * screen's own commands (peek-rules.ts screenOwns: true only thanks to the screen's flags).
 */
function peekChordKeeps(command: string): boolean {
  if (peekKeeps(command)) return true
  const k = cardKeyboard()
  if (k.lent) {
    // A lent tab in the card: its own commands and the pane-level ones aim at it; the structure and the rest stay quiet.
    const when = commands.get(command)?.when
    return commandAim({ ...k, command, key: true, paneOwn: paneOwns(when, commandContext()) }) !== 'mute'
  }
  const screen = peekScreenFlags()
  const when = commands.get(command)?.when
  if (!screen.length || !when) return false
  const { keybindings: _derived, ...ctx } = commandContext()
  const base = new Set([...ctx.flags ?? []].filter(f => !screen.includes(f)))
  return screenOwns(flags => when({ ...ctx, flags, ...(flags.has('keybindings.screen') ? { keybindings: true } : {}) }), base, screen)
}

/** The errors of the installed extensions, once one of them runs here (logExternalErrors). */
let externalErrors: ExternalErrors | undefined
const commands = new CommandRegistry(commandContext, {
  load: () => { try { const v = JSON.parse(localStorage.getItem(RECENT_COMMANDS_KEY) ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] } },
  save: ids => { try { localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(ids)) } catch { /* storage unavailable: recents live for the session */ } },
}, (command, error) => { logFailed(command, error); if (!command.secret) externalErrors?.take(error, `command ${command.id}`) })
let palette: CommandPalette

const $ =<T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id)
  if (!el) throw new Error(`elemento #${id} não existe`)
  return el as T
}

// ---------- dockview ----------

const host: PanelHost = {
  observes: afar !== undefined,
  getSlot: id => slots.get(id),
  isAsleep: id => asleepPanes.has(id),
  isSuspended: id => isSuspendedPane(id),
  takeInput: (id, data) => { if (isTypingInput(data)) paneUsed(id, 'key'); return suspendInput(id, data) },
  onUse: (id, kind) => { suspendUse(id); paneUsed(id, kind) },
  faceOf: faceId => paneFaces.get(faceId)?.face,
  ...(afar ? { faceFor: (id: string) => faceAfar(id, paneFaces) } : {}),
  waitingOf: id => { const w = waitingOf(id); return w && waitingOverlay(w, givingFolder.get(id)) },
  footOf: id => paneFeet.of(id),
  isCurrentPane: id => currentDesk().activePanel?.id === id,
  // Deferred: a pane that moves to another desk is disposed and born again in one go, and keeps its foot.
  onGone: id => { if (paneFeet.of(id)) queueMicrotask(() => { if (!findPanel(id)) paneFeet.forget(id) }) },
  attentionOf: id => ({ level: paneAttention(id), lines: attentionLines(slots.get(id)?.attention, seals.messages(id), slots.get(id)?.attentionHeld) }),
  getStartError: id => startErrors.get(id),
  isStartPending: id => pendingStarts.has(id),
  onAction: (id, action) => { void onPanelAction(id, action) },
  onKey: (ev, panel) => {
    if (ev.type !== 'keydown') return false
    if (ev.key === 'Escape' && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey) {
      if (peekCard?.panel === panel) return false // Esc in the card's terminal is always the program's (peek-rules.ts peekEscAction)
      return popupEscapeInTerminal(panel) || builderEscape()
    }
    // Line editing (macOS: Cmd/Option + arrows, Backspace; Shift+Enter everywhere in an agent pane): bytes for the prompt, not app chords.
    const seq = terminalInputOf(ev, slots.get(panel.slotId)?.kind !== 'shell')
    if (seq !== undefined) {
      ev.preventDefault()
      panel.sendInput(seq)
      return true
    }
    // App shortcuts never get here: the dispatcher (capture phase, setupUi) stops them before xterm. What arrives is
    // the terminal's, by the table's scopes, except the key the dispatcher let through on purpose (Ctrl+K twice = ^K),
    // which the single-key policy would read as the prefix again.
    // (Clipboard chords are the panel's own: shortcuts.ts PANE_SHORTCUTS.)
    if (ev === letThrough) return false
    // The card's terminal keeps every key the app's table would take, except the ones the card keeps (the dispatcher ran them).
    if (peekCard?.panel === panel) { const o = terminalKeyOwner(ev); return o.owner === 'app' && !!o.command && peekKeeps(o.command) }
    return terminalKeyOwner(ev).owner === 'app'
  },
  getScheme: () => theme.scheme,
  getAppearance: () => appearance,
  onSwitchProfile: id => { void switchProfile(id) },
  onToggleDetails: id => togglePaneDetails(id),
  onOpenFolder: id => openFolder(id),
  onCopyFolder: id => copyFolder(id),
  onStatusMenu: (id, x, y, opener, rows) => showSlotMenuOn('panel-status', 'Barra de status do painel', id, x, y, opener, rows),
  tabEntries: id => tabMenuRowsOf(id),
  onOpenLink: (id, target) => openLink(target, { slotId: id }),
  isDaemonReady: () => daemonIsReady,
  daemonReady: () => daemonReadyPromise,
  fontsReady: () => appearanceReady,
  queuePosition: id => queue.position(id),
  renameHoldsKeyboard: () => renameRevealing || !!document.activeElement?.closest('.tether-tab input.rename'),
}

/** The app stopped the pane's idle agent, or is bringing it back. */
function isSuspendedPane(id: string): boolean { return suspended.has(id) || suspended.isResuming(id) }

const paneTabHost: PaneTabHost = {
  typeOf: pane => paneTypes.bySaved(pane),
  // Read from inside the tab's `init` too, when the pane is not in the dockview yet: nothing here looks it up.
  factsOf: pane => {
    const s = slots.get(pane.id)
    const level = paneAttention(pane.id)
    return {
      attention: {
        level,
        lines: attentionLines(s?.attention, seals.messages(pane.id), s?.attentionHeld),
        routed: routedAttention(s, id => { const o = slots.get(id); return o ? panelTitle(o) : undefined }, level),
        busy: tabMark(s) === 'busy' ? tabMarkTip(s) : undefined,
      },
      lentTip: peekCard?.lentSlot === pane.id ? lentNotice('').tip : peekCard?.lentPane === pane.id ? paneLentNotice('').tip : undefined,
      letter: slotTabLetter(pane, s, daemonIsReady),
      emblemOf: id => emblemOfPanel(id),
      hueOf,
    }
  },
  close: id => { void closePanel(id) },
  showMenu: (id, x, y) => showTabMenu(id, x, y),
  closeFromMenu: id => { findTabCloseRow<MenuItem>(basePaneEntries(id))?.run() },
  activateSeals: id => activateSeals(id),
}

// ---------- font size ----------

/**
 * Keyboard and menu steps of the terminal font size. The size is the appearance's ("Tema do tether"): main
 * stores it and echoes it back (onTerminalAppearance), which repaints every panel and refits it.
 */
function runFontSizeCommand(command: FontSizeCommand): void {
  const next = stepFontSize(appearance.fontSize, command)
  if (next === appearance.fontSize) return
  window.tether.setTerminalAppearance({ ...appearance, fontSize: next })
}

// ---------- theme ----------

/** Our one dockview theme (styles.css `.dv-theme-tether`): its colours are the tokens, which follow html[data-theme]. */
const DOCK_THEME: DockviewTheme = { name: 'tether', className: 'dv-theme-tether' }

/** Applies a theme state everywhere: CSS variables (html[data-theme]), dockview, every xterm, the toolbar select. */
function applyTheme(state: ThemeState): void {
  theme = state
  document.documentElement.dataset.theme = state.scheme
  for (const p of panels.values()) p.setAppearance(appearance, state.scheme)
  for (const l of themeListeners) l(state.scheme)
  themeDialog?.refresh()
  for (const li of document.querySelectorAll<HTMLElement>('#app-menu li[data-theme]')) li.setAttribute('aria-checked', String(li.dataset.theme === state.setting))
  const btn = $('btn-theme')
  btn.replaceChildren(icon(state.setting === 'light' ? 'sun' : state.setting === 'dark' ? 'moon' : 'circle-half'))
  btn.title = `Tema: ${THEME_LABEL[state.setting]}`
}

const THEME_LABEL: Record<ThemeState['setting'], string> = { light: 'Claro', auto: 'Automático', dark: 'Escuro' }

/** --dpr = devicePixelRatio on the root, so styles.css can snap --desk-line-width to whole device pixels; kept current when
 * the window moves to a display with another scale or the zoom changes. */
function trackDpr(): void {
  const dpr = window.devicePixelRatio || 1
  document.documentElement.style.setProperty('--dpr', String(dpr))
  window.matchMedia(`(resolution: ${dpr}dppx)`).addEventListener('change', () => { trackDpr(); refitStrip() }, { once: true })
}
trackDpr()

/** The capsule's chrome changed outside it (zoom, fonts): its skip-if-unchanged keys no longer hold, so it measures again. */
function refitStrip(): void {
  if (!strip || !desks) return
  strip.invalidate()
  renderStrip()
}
void document.fonts?.ready.then(refitStrip)

/** Applies the chrome preferences: the desk colour line, the tab × and the checks in the ≡ menu. */
function applyUi(next: UiSettings): void {
  ui = next
  document.body.classList.toggle('desk-line', ui.deskLine)
  // The chat's text scale: the channels' CSS multiplies its base size by this (the window zoom is main's: setZoomFactor).
  document.documentElement.style.setProperty('--ch-text-scale', String(ui.chatTextScale / 100))
  document.body.classList.toggle('tab-border', ui.tabBorder)
  if (document.body.classList.contains('no-tab-close') === ui.tabClose) {
    document.body.classList.toggle('no-tab-close', !ui.tabClose)
    // Every tab got narrower or wider, with nothing changed in the strips.
    remeasureTabStrips()
  }
  // ui.padsFollowFocus changes which pad a side bar shows.
  sidebars?.render()
  const iconOnly = document.body.classList.contains('fixed-icon-only')
  document.body.classList.toggle('fixed-icon-only', ui.fixedDeskLabel === 'icon')
  // The capsule's chrome changed width: fit the desks again.
  if (iconOnly !== (ui.fixedDeskLabel === 'icon') && strip && desks) refitStrip()
  document.body.classList.toggle('dim-unfocused', ui.dimUnfocused)
  for (const level of DIM_LEVELS) document.body.classList.toggle(`dim-${level}`, ui.dimLevel === level)
  // The radios show the level only while the dim is on.
  for (const li of document.querySelectorAll<HTMLElement>('#app-menu li[data-dim]')) li.setAttribute('aria-checked', String(ui.dimUnfocused && li.dataset.dim === ui.dimLevel))
}

// ---------- terminal appearance ----------

/** The tether theme beyond the panes: `--mono` (the interface's code font) and the ligatures switch on the root. */
function paintInterface(a: TerminalAppearance): void {
  document.documentElement.style.setProperty('--mono', terminalFontOptions(a).fontFamily)
  document.documentElement.classList.toggle('no-ligatures', !a.ligatures)
}

/** Puts an appearance on every pane (and the dialog's sample); the font must be loaded already. */
function applyAppearance(a: TerminalAppearance): void {
  appearance = a
  paintInterface(a)
  for (const p of panels.values()) p.setAppearance(a, theme.scheme)
  for (const l of appearanceListeners) l(a)
  themeDialog?.refresh()
}

/** A change from the dialog: load the font first, paint, then persist (main echoes the normalized value). */
async function changeAppearance(a: TerminalAppearance): Promise<void> {
  await loadTerminalFonts(a)
  applyAppearance(a)
  window.tether.setTerminalAppearance(a)
}

/** Main pushed an appearance (the echo of ours, or another window's change): paint it once its font is loaded. */
async function onAppearance(a: TerminalAppearance): Promise<void> {
  if (!terminalFontsLoaded(a)) await loadTerminalFonts(a)
  if (JSON.stringify(a) !== JSON.stringify(appearance)) applyAppearance(a)
}

/** The host of one desk's frames (the drawer is a desk too) or a pad's: the same dockview options everywhere; a "+" acts in its own desk. */
function deskHost(scope: 'desk' | FramesPad = 'desk', deskId?: () => string): DeskHost {
  return {
    dockviewOptions: () => ({
      defaultTabComponent: TAB,
      createComponent: ({ name }) => {
        const type = paneTypes.byComponent(name)
        if (!type) throw new Error(`tipo de painel desconhecido: ${name}`)
        // Every pane's content goes in a shell, the part dockview holds, so it can be lent alive (lendPane).
        const shell: PaneShell = tracked(new PaneShell(type.create()), paneShells, () => shell.id)
        shell.onChange = () => paneRequests.paneChanged(shell.id)
        return shell
      },
      // Whatever the saved tab name: the tab finds its type in `init`, by the pane's id and params (paneTabHost.typeOf).
      createTabComponent: () => trackedTab(new PaneTab(paneTabHost), paneTabs),
      // The tab strip measures its own overflow ("+N", tab-strip.ts): dockview's scroll-based list is off.
      disableTabsOverflowList: true,
      ...(afar ? { disableDnd: true } : {}), // a drag would move the pane here; from afar it is asked of the PC ("Mover…")
      createRightHeaderActionComponent: () => new TabStripActions({
        describe: id => {
          const s = slots.get(id)
          return { icon: paneTabs.get(id)?.icon ?? (liveTypeOf(paneTypes, id)?.icon as IconName | undefined) ?? 'question', label: findPanel(id)?.api.title ?? id, attention: !!paneAttention(id), busy: s?.turn === 'busy' }
        },
        showHidden: (x, y, list, pick, opener) => showContextMenu(x, y, list.map(t => ({ id: dynamicRowId('tab.go', t.id), dynamic: true, icon: t.icon, label: t.label, attention: t.attention, ...tabListParts(t.id, t.label, 'hidden'), run: () => pick(t.id) })), opener),
        isAsleep: id => asleepPanes.has(id),
        showAsleep: (x, y, list, wake, opener) => showContextMenu(x, y, [{ heading: 'Guias hibernadas' }, ...list.map(t => ({ id: dynamicRowId('tab.wake', t.id), dynamic: true, icon: t.icon, label: t.label, attention: t.attention, ...tabListParts(t.id, t.label, 'asleep'), run: () => { wake(t.id); void startSlot(t.id) } }))], opener),
        paneEntries: id => toExtEntries(paneMenuEntries(id)),
        paneMenu: (id, x, y, opener, rows, lead, preset) => {
          menuOpener = opener
          // A pad that holds panes: its bar's "⋯" is the pad's menu too (the pad's rows in a submenu, after the pane's).
          // A pinned group's own rows (`rows`) are not the whole menu: they take no pad submenu.
          padSection = scope instanceof FramesPad && !rows ? scope.padId : undefined
          try { showTabMenu(id, x, y, undefined, { rows, lead, preset }) } finally { padSection = undefined }
        },
        toggleDetails: id => togglePaneDetails(id),
        requestChip: id => paneRequests.chip(id),
        openRequest: (id, keyboard) => paneRequests.open(id, keyboard),
        pinnedHeads: id => door.pinnedHeads(id),
        addTab: id => { newTabBeside(id) },
        canPreview: id => liveTypeOf(paneTypes, id)?.canPreviewSide?.(id) ?? false,
        faceToggle: id => paneFaceToggle(id),
        previewSide: id => liveTypeOf(paneTypes, id)?.previewSide?.(id),
        // The ⤢ "Espiar" of every pane's header: one row of the bar for any type (peek-header-rules.ts), the live pane lent even in view.
        peek: { offered: id => { const t = liveTypeOf(paneTypes, id); return headerPeekOffered({ typeId: t?.id, type: t, placeholder: placeholders.has(id) }) }, open: id => peekPane(id, { ...HEADER_PEEK_OPTIONS }), hint: peekKey(IS_MAC) },
        // A pad's frame: its tab strip is the pad's bar (the pad's own group pinned, the X that closes the pad).
        ...(scope instanceof FramesPad ? { pad: {
          group: () => { const sub = padSubmenu(scope.padId); return sub ? toExtEntries([sub]).find((e): e is ContextMenuItem => e !== 'sep') : undefined },
          onModeChange: changed => sidebars ? sidebars.onModeChange(id => { if (id === scope.padId) changed() }) : () => {},
          close: () => { sidebars?.toggle(scope.padId, false) },
          view: (dockId, groupId, view) => groupView(dockId, groupId, view),
        } } : {
          // A desk's strip (the drawer's too): the board's pins (collapse, maximize; boards.ts).
          board: { act: (dockId, groupId, act) => { boardAct(dockId, groupId, act) }, peek: boardPeek, view: (dockId, groupId, view) => groupView(dockId, groupId, view) },
        }),
      }),
      createWatermarkComponent: () => {
        // A system desk whose extension drew its own empty state shows that instead of the generic text.
        const own = scope === 'desk' && deskId ? systemDeskEmpty.get(deskId())?.() : undefined
        if (own) return { element: own, init: () => {} }
        const id = scope === 'desk' && deskId ? deskId() : undefined
        const view = emptyDeskView({ isDrawer: !!id && desks.isDrawer(id), ...(id && systemIcons.get(id) ? { systemIcon: systemIcons.get(id)! } : {}) }, shortcutHint('pane.new-tab'))
        const el = renderEmptyDeskView(view, command => { void commands.run(command, 'menu') })
        return { element: el, init: () => {} }
      },
    }),
    // Only changes the person can make are saved: a hint or title the app updates is not one (isPersonChange).
    onLayoutChange: reasons => { if (isPersonChange(reasons)) scheduleSave(); builderPill?.schedule(); narrow?.refresh() },
    onPanelsChange: () => {
      refreshSessions(); renderStrip(); recomputeProjects()
      // A pad is never empty: its one frame shows the blank view ("Abrir algo aqui") when its last tab leaves.
      if (scope instanceof FramesPad) queueMicrotask(() => { if (scope.reseedIfEmpty()) scheduleSave(); scope.syncMenuHosted() })
      // The per-panel pads follow the Foco de Mesa's pane: closing it moves the target.
      notifyActivePane()
      // A panel that closed may have left its panel pad's frame loose.
      scheduleFramesCheck()
    },
    singleFrame: scope instanceof FramesPad,
    onEdge: (target, op, frameId, at) => onEdge(target, op, frameId, at, scope instanceof FramesPad ? scope.desk : undefined),
    onActivePanelChange: () => { narrow?.refresh(); renderSystemPills(); schedulePlaceNote(); noteActive(currentDesk().activePanel?.id); markSeenIfWatched(); notifyActivePane(); scheduleKeyboardTab() },
    // The desks (the drawer included) always paint the Foco de Mesa (it changes only by a click/focus in a desk); a pad with
    // the keyboard paints a neutral outline on its frame instead, never the desk colour.
    focusKind: () => scope instanceof FramesPad ? (focusedPad === scope ? 'keyboard' : 'none') : 'foco',
    paneOptions: panel => paneTypes.optionsOf(panel),
    // A tab dragged here from another frame is the person's move: what it holds goes with it (guide-exits.ts).
    carryPanes: (unit, moved) => { void guideExits.carry(() => [unit]).then(result => { if (result.ok) moved() }) },
    isBlankPane: id => empties.get(id)?.blank === true,
    // A panel pad never takes its own panel in (it would leave every desk).
    ...(scope instanceof FramesPad && scope.panelId !== undefined ? { refusePane: (id: string) => selfPadRefusal(id, scope) } : {}),
    // A tab dragged here from another frame: the focused frame is where it landed (a pad's, or the desks'), and the keyboard follows it.
    onPaneDropped: id => {
      if (scope instanceof FramesPad) setFocusedPad(scope)
      else if (scope === 'desk') setFocusedPad(undefined)
      requestAnimationFrame(() => focusPane(id))
      refreshSessions()
      renderStrip()
      scheduleSave()
    },
  }
}

function setupDock(): void {
  document.addEventListener('focusin', followFocus)
  document.addEventListener('pointerdown', followFocus, true)
  const bar = $('toolbar')
  strip = new DeskSwitch($('desk-switch'), bar, [bar.querySelector<HTMLElement>('.tb-left')!, bar.querySelector<HTMLElement>('.tb-right')!], {
    switchTo: id => desks.switchTo(id),
    create: () => { createBlankDesk('after', desks.commonDesks.at(-1)?.id) },
    rename: (id, name) => { renameDeskTo(id, name) },
    recolor: (id, color) => { recolorDeskTo(id, color) },
    menu: (id, x, y) => showDeskMenu(id, x, y),
    sleepMenu: (entries, x, y, wake, opener) => showContextMenu(x, y, [{ heading: 'Mesas hibernadas' }, ...entries.map(e => ({ id: dynamicRowId('desk.wake', e.id), dynamic: true, icon: 'sun' as const, label: `Despertar ${e.name}`, run: () => { if (afar) wakeDesk(e.id); wake(e.id) } }))], opener),
    overflowMenu: (entries, x, y, pick, opener) => showContextMenu(x, y, entries.map(e => ({ id: dynamicRowId('desk.go', e.id), dynamic: true, icon: 'cards' as const, label: e.attention > 0 ? `${e.name} (${e.attention})` : e.name, ...overflowSealsTrail(e.seals), run: () => pick(e.id) })), opener),
    hint: position => shortcutHint(`desk.go.${position}`),
    owner: (slotId, name) => {
      const s = slots.get(slotId)
      const row = s ? slotRowInput(s, profileExtensionsOf, { ...(name ? { name } : {}), asleep: asleepPanes.has(slotId) }) : undefined
      return { identity: row ? agentRowOf(row, Date.now()).identity : identityOf({ kind: 'shell', name: name ?? slotId, seed: slotId, emblem: emblemOfPanel(slotId), type: beingIdentity(slotId)?.type }), row }
    },
    move: (id, to) => desks.move(id, to),
    draggedPane: () => draggedPaneId(),
    // A tab dropped on a desk: "Mover…" with that desk in focus, once the drag is over (dockview ends it after the drop).
    dropPane: (pane, deskId) => {
      const ask = paneDropOnDesk(pane, deskId, dialogOpen())
      const unborn = unbornDragged() // read now: the drag ends with this drop
      if (ask) setTimeout(() => { dropOnDesk(ask, unborn) }, 0)
    },
    // The Browser's pill is a toggle, as the ⚡ is (system-pill-rules.ts pillClick); the Regency's and a pane's always go.
    goToPill: id => {
      const target = fixedPills().find(t => t.id === id)
      if (!target) return
      if (pillClick(target) === 'toggle') toggleTarget(id)
      else { notePlace(); goToTarget(target) }
    },
    optionsMenu: (x, y, opener) => {
      // A radio pair: the leading icon is the mark (filled = chosen). A ui from before the setting reads as the default.
      const label = ui.fixedDeskLabel ?? DEFAULT_UI.fixedDeskLabel
      const radio = (value: typeof label, text: string): MenuItem => ({ id: value === 'icon' ? 'desk.label-icon' : 'desk.label-icon-name', icon: label === value ? 'radio-button-fill' : 'circle', label: text, run: () => window.tether.setUi({ ...ui, fixedDeskLabel: value }) })
      const dim = (level: DimLevel | null, text: string): MenuItem => {
        const chosen = level === null ? !ui.dimUnfocused : ui.dimUnfocused && ui.dimLevel === level
        return { id: level === null ? 'ui.dim-off' : `ui.dim-${level}`, icon: chosen ? 'radio-button-fill' : 'circle', label: text, run: () => window.tether.setUi(level === null ? { ...ui, dimUnfocused: false } : { ...ui, dimUnfocused: true, dimLevel: level }) }
      }
      showContextMenu(x, y, [
      { heading: 'Mesas fixas' },
      radio('icon', 'Exibir ícone'),
      radio('iconName', 'Exibir ícone e nome'),
      SEP,
      { heading: 'Aparência' },
      { id: 'ui.desk-line', icon: 'minus', label: 'Exibir linha colorida', checked: ui.deskLine, run: () => window.tether.setUi({ ...ui, deskLine: !ui.deskLine }) },
      { id: 'ui.tab-border', icon: 'square-half', label: 'Exibir cor ao redor da guia ativa', checked: ui.tabBorder, run: () => window.tether.setUi({ ...ui, tabBorder: !ui.tabBorder }) },
      SEP,
      // The dim is a single choice: off is one of the levels.
      { heading: 'Escurecer janelas sem foco' },
      dim(null, 'Desligado'),
      dim('weak', 'Fraco'),
      dim('medium', 'Médio'),
      dim('strong', 'Forte'),
    ], opener)
    },
  })
  onDidChangeBeings(() => renderStrip())
  desks = new DeskSet($('dock'), {
    ...(afar ? { followed: true } : {}),
    deskHost: deskId => deskHost('desk', deskId),
    onDesksChange: () => { renderStrip(); sidebars?.syncDesks(desks.allDeskIds); scheduleSave() },
    onDeskMounted: desk => { for (const p of desk.panels) { const s = slots.get(p.id); if (s) retitle(s) } },
    onBeforeSwitch: () => { surfaceHosts.suspendAll() },
    onSwitch: id => {
      // The desk's side bars arrangement (its own, else the general one) in the same pass, before anything else draws them.
      sidebars?.syncDesk()
      schedulePlaceNote()
      // Afar the screen also comes and goes by itself, following the PC: a desk wakes there only when the person says so.
      if (!afar && desks.desks.find(d => d.id === id)?.asleep) wakeDesk(id)
      focusActivePane(); notifyActivePane(); notifySystemDeskActive(); scheduleKeyboardTab()
      // A quick view docked on the desk that left the screen closes (peek.ts checkDock), once the switch has laid out.
      requestAnimationFrame(() => peekCard?.checkDock())
      builderPill?.schedule()
    },
    paneOptions: panel => paneTypes.optionsOf(panel),
    // A special desk opening as a popup (special-desk-rules.ts): its header's icon, and its way back.
    popupIcon: id => { const name = desks.isDrawer(id) ? 'lightning' : systemIcons.get(id); return name ? icon(name) : undefined },
    onPopupBack: () => { closePopupDesk() },
    popupCloseIcon: () => icon('x'),
    popupKey: id => {
      // An agent desk has no command of its own in the core: no chip.
      if (desks.isAgent(id)) return ''
      const n = desks.isDrawer(id) ? drawerNumberOf(id) : undefined
      const command = n !== undefined ? drawerToggleCommand(n) : `desk.system.${id}`
      return popupKeyLabel(ownKeysOf(keyTable().bindings, keyDefaults(), command).map(b => keysLabel(b.keys)), shortcutHint(command))
    },
  }, DOCK_THEME)
  desks.fromEmpty()
  // The extensions activated before the dock existed declared their system desks in the registry: mount them, then follow it.
  const live = new Map<string, () => void>()
  const mirror = (c: { type: 'add' | 'remove'; desk: SystemDeskDescriptor }): void => {
    if (c.type === 'add') live.set(c.desk.id, declareSystemDesk({ id: c.desk.id, title: c.desk.title, ...(c.desk.icon ? { icon: c.desk.icon as IconName } : {}), ...(c.desk.color ? { color: c.desk.color as DeskHue } : {}) }))
    else { live.get(c.desk.id)?.(); live.delete(c.desk.id) }
  }
  for (const desk of systemDeskRegistry.all()) mirror({ type: 'add', desk })
  systemDeskRegistry.onDidChange(mirror)
  // The drawers: four desks of the core outside the queue, mounted from the file's `drawer` and `moreDrawers` on every load
  // (deskSetLayout). Their names are settings: a rename declares the drawer again (only its info changes).
  drawerPrefs = createDrawerPrefs(window.tether)
  const declareDrawers = (): void => {
    const names = drawerPrefs.get().names
    DRAWER_DESK_IDS.forEach((id, i) => desks.declareDrawer({ id, name: names[i]! }))
  }
  declareDrawers()
  drawerPrefs.onChange(() => { declareDrawers(); renderStrip() })
  // "The drawer" is the active one, read anew: a drawer on screen is always the active one (ActiveDrawer.front).
  drawer = drawerView(desks, () => { activeDrawer.front(desks.activeDeskId); return activeDrawer.current })
  peekCard = new PeekCard(peekHost())
  sidebars = new SideBars($('workbench'), {
    pads: offeredPads,
    padType: id => padTypes.get(id),
    badgeOf: id => badges.get(id),
    activeDeskId: () => desks.activeDeskId,
    deskName: id => deskName(id),
    activePanelId: () => focusablePanelId(),
    padsFollowFocus: () => ui.padsFollowFocus,
    panelName: id => findPanel(id)?.api.title ?? id,
    panelAgent: id => {
      const s = slots.get(id)
      if (!s || s.kind === 'shell') return undefined
      return padAgent({ kind: s.kind, name: findPanel(id)?.api.title ?? slotTitle(s), seed: id, emblem: emblemOfPanel(id) }, {
        open: () => focusPane(id),
        peek: from => peekPane(id, { ...HEADER_PEEK_OPTIONS, from }),
        menu: (x, y, opener) => showContextMenu(x, y, identityRows(id, { at: () => ({ x, y }) }), opener),
      })
    },
    hint: id => commands.hint(id),
    onChange: () => { scheduleSave(); narrow?.refresh() },
    onPadMenu: (id, x, y, opener, opts) => showPadMenu(id, x, y, opener, opts),
    onStripMenu: (_side, x, y, a) => showContextMenu(x, y, [{ icon: 'arrow-counter-clockwise', label: 'Restaurar ordem padrão', disabled: !a.canResetOrder, run: a.resetOrder }]),
    padMenuItems: id => padCoreItems(id).map((e): ContextMenuEntry => e === SEP ? 'sep' : e),
    onFocusLost: () => { const a = currentDesk().activePanel; if (a) focusPane(a.id) },
  })
  padRegistry.onDidChange(() => { sidebars?.render(); narrow?.refresh() })
  // An emblem (or the library behind it) changes with no render: the panel pads' headers hear it here.
  door.onMarksChange(id => sidebars?.repaintPanel(id))
  sidebars.render()
  narrow = setupNarrow()
}

/** To a desk from the phone: a pill's target, a drawer or a desk of the row. */
function goToDeskNarrow(id: string): void {
  sidebars?.uncover()
  const pill = fixedPills().find(t => t.id === id)
  if (pill) { notePlace(); goToTarget(pill) } else if (desks.isDrawer(id)) enterSystemDesk(id)
  else desks.switchTo(id)
}

/** Afar: how many wait for the person, said by the house before the lists. */
const ahead = afarStore()?.waiting
/** tetherd's list of the slots came, once at least. */
let slotsListed = false

/** What the phone's funnel (phone-funnel.ts) reads and does: read again at each drawing, nothing kept. */
function funnelHost(): FunnelHost {
  const deskOf = (d: DeskInfo, special: boolean, kind: FunnelDesk['kind'], name?: IconName): FunnelDesk => {
    const mark = deskMarkOf(d.id)
    const { done, waiting } = markAttention(mark)
    return {
      id: d.id, name: d.name, active: d.id === desks.activeDeskId, asleep: d.asleep === true, attention: done + waiting,
      busy: mark === 'busy' || (typeof mark === 'object' && mark.busy === true), color: deskTokensOf(d, special).fill, ...(kind ? { kind } : {}), ...(name ? { icon: name } : {}),
    }
  }
  return {
    desks: () => [
      ...desks.commonDesks.map(d => deskOf(d, false, 'mine')),
      ...desks.agentDesks.map(d => deskOf(d, true, 'agent')),
      ...desks.systemDesks.filter(d => offers(d.id)).map(d => deskOf(d, true, d.id === 'browser.desk' ? 'browser' : undefined, systemIcons.get(d.id))),
      ...desks.drawerDesks.filter(d => d.id === desks.activeDeskId || desks.panesOf(d.id).length > 0).map(d => deskOf(d, true, 'drawer', 'lightning')),
    ],
    visitedDesks: () => [...new Set(paneVisits.list().flatMap(id => desks.deskOf(id) ?? framePadOf(id)?.deskId ?? []))],
    goToDesk: goToDeskNarrow,
    deskMenu: (id, x, y) => showDeskMenu(id, x, y),
    ...(offers('desk.new') ? { createDesk: () => { createBlankDesk('after', desks.commonDesks.at(-1)?.id) } } : {}),
    agents: () => {
      const asleepDesks = new Set(desks.desks.filter(d => d.asleep).map(d => d.id))
      return agentPanes().map(p => {
        const s = slots.get(p.slotId)
        return {
          id: p.slotId, name: p.name, attention: paneAttention(p.paneId), busy: s?.turn === 'busy', exited: !p.alive,
          asleep: asleepPanes.has(p.paneId), deskAsleep: p.deskId !== undefined && asleepDesks.has(p.deskId), suspended: isSuspendedPane(p.paneId),
          labels: labelIdsOf(s, undefined), ...(s ? { at: lastActivityOf(s) } : {}),
        }
      })
    },
    ...(ahead ? { ahead: () => {
      const { agents, rooms } = ahead.now()
      return { ...(agents === undefined || slotsListed ? {} : { agents }), ...(rooms === undefined || channelEmbeds.counted() ? {} : { rooms }) }
    } } : {}),
    agentsWaiting: () => { let n = 0; for (const s of slots.values()) if (s.kind !== 'shell' && paneAttention(s.slotId) === 'waiting') n++; return n },
    channels: () => channelEmbeds.list().filter(c => !c.closed).map(c => {
      const m = channelEmbeds.marksOf(c.id)
      const paneId = channelPaneId(c.id)
      const at = Date.parse(c.lastAt ?? '') || undefined
      return {
        id: c.id, name: channelLabel(c), paneId, starred: c.starred === true, unread: m.unread, calls: m.toMe + m.asks + m.owed,
        labels: [...new Set([...labelIdsOf(undefined, paneFacts(paneId)?.params), ...(c.memberIds ?? []).flatMap(id => slots.get(id)?.labels ?? [])])],
        ...(at !== undefined ? { at } : {}), ...(m.first ? { call: m.first.text } : {}),
      }
    }),
    labels: () => allLabels().map(l => ({ id: l.id, name: l.name, color: `var(--x-${l.color})` })),
    agentMark: id => { const s = slots.get(id); return s ? markOf(menuRowIdentity(s, emblemOfPanel(id))) : undefined },
    openAgent: id => { if (hasPane(id)) revealPane(id, false); else peekPane(id) },
    openChannel: id => { openChannelLink(id) },
    visited: () => paneVisits.list(),
    stopAgents: () => { openStopAgents(stopHost()) },
    watch: fn => {
      stripListeners.add(fn)
      const channels = channelEmbeds.onDidChange(fn)
      return { dispose: () => { stripListeners.delete(fn); channels.dispose() } }
    },
  }
}

/** What "Parar agentes" of the phone (phone-stop.ts) reads and does. */
function stopHost(): StopHost {
  const funnel = funnelHost()
  return {
    funnel: {
      ...funnel,
      watch: fn => {
        const house = funnel.watch(fn)
        pauseListeners.add(fn)
        return { dispose: () => { pauseListeners.delete(fn); house.dispose() } }
      },
    },
    request: body => window.tether.request(body),
    ask: spec => askDialog(spec),
    toast: spec => { showToast(spec) },
    pause: () => pauseBatch,
    nameOf: id => { const s = slots.get(id); return s ? panelTitle(s) : 'Agente sem nome' },
    busySince: id => Date.parse(slots.get(id)?.busySince ?? '') || undefined,
  }
}

/** The narrow window's own top and bars (narrow.ts): what they show is read here, each time they draw. */
function setupNarrow(): Narrow {
  const funnel = funnelHost()
  const front = (): NarrowDesk | undefined => {
    const common = desks.commonDesks.find(d => d.id === desks.activeDeskId)
    const d = common ?? [...desks.agentDesks, ...desks.systemDesks, ...desks.drawerDesks].find(x => x.id === desks.activeDeskId)
    const name = d && (desks.isDrawer(d.id) ? 'lightning' as const : systemIcons.get(d.id))
    return d && { id: d.id, name: d.name, color: deskTokensOf(d, !common).fill, ...(name ? { icon: name } : {}) }
  }
  channelEmbeds.onDidChange(() => { narrow?.refresh() }) // the number of "Conversas"
  ahead?.onChange(() => { narrow?.refresh() })
  return new Narrow($('toolbar'), $('workbench'), $('btn-bell'), {
    desk: () => desks.active,
    front,
    deskMenu: (id, x, y) => { if (desks.desks.some(d => d.id === id)) showDeskMenu(id, x, y) },
    bars: {
      pads: side => (sidebars?.padsOf(side) ?? []).map(p => ({ id: p.id, title: p.title, icon: p.icon, ...(p.shortTitle ? { short: p.shortTitle } : {}) })),
      badge: id => badges.get(id),
      openPad: id => { sidebars?.open(id) },
      padMenu: (id, x, y, opener) => { showPadMenu(id, x, y, opener, { icon: true }) },
      waiting: () => ({ desks: deskWaiting(funnel), chats: chatWaiting(funnel) }),
      openDesks: () => { openDesksFunnel(funnel) },
      openChats: () => { openChatsFunnel(funnel) },
      openSearch: () => { palette.show('commands') },
      openMenu: () => { $('btn-menu').click() },
      pins: device?.pins ?? windowPins({ getItem: k => localStorage.getItem(k), setItem: (k, v) => { localStorage.setItem(k, v) } }),
    },
    changed: on => { sidebars?.setPhone(on) },
  })
}

/** The one surface of every pad icon's menu: a mark there holds for all the pads. */
const PAD_ICON_SURFACE = 'pad-icon'
/** The core's actions the icon's menu holds, whose marks the surface is seeded with from the pads' own surfaces. */
const PAD_ICON_ACTIONS = ['pad.toggle', 'pad.move-to-other-side', 'pad.reset-location', PAD_DOCK_ID]

/**
 * A pad's menu: right-click on its icon (`opts.icon`, always the short menu, one surface for all the pads), its header's
 * "⋯" (strip false) and the other callers (the view's menu, one surface per pad, the one its header's action bar shows).
 */
function showPadMenu(id: string, x: number, y: number, opener?: HTMLElement, opts: PadMenuOptions = {}): void {
  if (opts.icon) {
    const items = padIconEntries(id)
    if (!items.length) return
    // The first time, the surface starts from what the person marked on the pads' own menus (the originals stay).
    void seedMenuSurface(PAD_ICON_SURFACE, PAD_ICON_ACTIONS, 'pad:').then(() => {
      showContextMenu(x, y, items, opener, undefined, { id: PAD_ICON_SURFACE, label: 'Ícone da prancheta', preset: true })
    })
    return
  }
  const items = opts.rows ? fromExtMenu(opts.rows, padRegistry.get(id)?.extension) : padMenuEntries(id)
  // One surface per pad (its view's actions are its own), the one its header's action bar shows.
  if (items.length) showContextMenu(x, y, items, opener, undefined, { id: `pad:${id}`, label: `Prancheta: ${sidebars?.padDescriptorTitle(id) ?? 'sem título'}`, preset: true, ...(opts.strip === false ? { strip: false } : {}) })
}

/** The short menu of a pad's icon: its title and the core's items only (open or close, move, restore, dock), open or not. */
function padIconEntries(id: string): MenuEntry[] {
  const core = padCoreItems(id)
  if (!core.length || !sidebars) return []
  return [{ heading: sidebars.padTitle(id) ?? id }, ...core, SEP, deskOwnEntry(sidebars), sidebars.dockItem(id)]
}

/** A pad's whole menu: its title as the heading, the core's items, then the view's own. */
function padMenuEntries(id: string): MenuEntry[] {
  const core = padCoreItems(id)
  if (!core.length) return []
  const items: MenuEntry[] = [{ heading: sidebars?.padTitle(id) ?? id }, ...core]
  // The pad's own items (the explorer's "Seguir" and "Revelar" toggles) come after the core's.
  const own = sidebars?.shownView(id)?.menu?.() ?? []
  if (own.length) items.push(SEP, ...fromExtMenu(own, padRegistry.get(id)?.extension))
  // Fixar ao lado / Deixar flutuar last, as in the pad's bar (pad-dock.ts): the app pins it there.
  if (sidebars) items.push(SEP, deskOwnEntry(sidebars), sidebars.dockItem(id))
  return items
}

/** The switch "Arranjo próprio nesta mesa" (sidebars.ts deskOwnItem) as a row of the core's menus. */
function deskOwnEntry(bars: SideBars): MenuItem {
  const { children: _c, hint: _h, agent: _a, ...row } = bars.deskOwnItem()
  return { ...row, icon: row.icon as IconName }
}

/** The core's items of a pad's menu: open or close it, move it to the other side bar, back to its default side. */
function padCoreItems(id: string): (MenuItem | typeof SEP)[] {
  const bars = sidebars
  const pad = padRegistry.get(id)
  const side = bars?.sideOf(id)
  if (!bars || !pad || !side) return []
  const open = bars.isOpen(id)
  const items: (MenuItem | typeof SEP)[] = [
    { id: 'pad.toggle', icon: open ? 'x' : (pad.icon as IconName), label: open ? `Fechar ${pad.title}` : `Abrir ${pad.title}`, run: () => bars.toggle(id) },
    SEP,
    { id: 'pad.move-to-other-side', icon: side === 'left' ? 'arrow-line-right' : 'arrow-line-left', label: `Mover para a barra ${SIDE_LABEL[otherSide(side)]}`, run: () => bars.move(id) },
  ]
  if (bars.isMoved(id)) items.push({ id: 'pad.reset-location', icon: 'arrow-counter-clockwise', label: `Restaurar posição padrão (barra ${SIDE_LABEL[pad.defaultSide]})`, run: () => bars.restore(id) })
  return items
}

// ---------- projects (F8): the window's workspace folders (app/renderer/workspace.ts holds the rules) ----------

/** win32 and darwin compare paths without case (the daemon's canonicalDir keeps the disk's spelling). */
const CASE_INSENSITIVE = /^(win|mac)/i.test(navigator.platform)
/** What layout.json keeps: the pinned roots. */
let workspaceState: WorkspaceState = EMPTY_WORKSPACE
let projectFolders: ProjectFolder[] = []
let currentProject: string | undefined
const workspaceListeners = new Set<(folders: readonly ProjectFolder[]) => void>()
const activePaneListeners = new Set<(info: PaneInfo | undefined) => void>()
let lastActivePane: string | undefined

function paneSources(): PaneSource[] {
  // The creation folder (`folder`), not `cwd`: the binding's folder moves with a `cd` reported by a later SessionStart.
  return allPanes().map(p => { const s = slots.get(p.id); return s ? { id: p.id, kind: s.kind, cwd: s.folder ?? s.cwd } : { id: p.id } })
}

/** Re-derives the folders from the panes, the slots and the pinned roots; listeners hear only a real change. */
function recomputeProjects(): void {
  if (!desks) return // the first desk is still being built
  const next = deriveFolders(projectFolders, workspaceState, paneSources(), CASE_INSENSITIVE)
  const change = compareFolders(projectFolders, next, CASE_INSENSITIVE)
  projectFolders = next
  if (currentProject && !next.some(f => pathKey(f.path, CASE_INSENSITIVE) === pathKey(currentProject!, CASE_INSENSITIVE))) currentProject = undefined
  if (!isEmptyChange(change)) for (const l of workspaceListeners) l(projectFolders)
}

function setWorkspace(state: WorkspaceState): void {
  if (state === workspaceState) return
  workspaceState = state
  recomputeProjects()
  scheduleSave()
}

/** Open = open and pin; opening an open folder only makes sure it is pinned (no message). */
function openProject(path: string): void {
  setWorkspace(openWorkspaceFolder(workspaceState, path, CASE_INSENSITIVE))
}

function moveProject(path: string, dir: 'up' | 'down'): void {
  projectFolders = moveFolder(projectFolders, path, dir, CASE_INSENSITIVE)
  workspaceState = pinnedInOrder(projectFolders)
  for (const l of workspaceListeners) l(projectFolders)
  scheduleSave()
}

function describePane(id: string | undefined): PaneInfo | undefined {
  if (!id || !hasPane(id)) return undefined
  const slot = slots.get(id)
  const cwd = paneCwdOf(id)
  const file = liveTypeOf(paneTypes, id)?.fileOf?.(id)
  const pad = framePadOf(id)
  const place = inDrawer(id) ? deskName(desks.deskOf(id)!) : pad ? padRegistry.get(pad.padId)?.title ?? 'Prancheta' : deskName(desks.deskOf(id) ?? desks.activeDeskId)
  return { id, type: liveTypeOf(paneTypes, id)?.id ?? 'unknown', ...(cwd ? { cwd } : {}), ...(file ? { file } : {}), ...(slot && slot.kind !== 'shell' ? { agent: slot.kind } : {}), place }
}

/**
 * The pane the per-panel pads follow: the Foco de Mesa's (the one whose frame wears the coloured focus border). A pad or the
 * drawer taking the keyboard leaves it where it is, so the pad stays on its panel while the person works inside it.
 */
function focusablePanelId(): string | undefined {
  return desks?.active.activePanel?.id
}

function notifyActivePane(): void {
  // The Foco de Mesa's pane: a pad or the drawer taking the keyboard does not change what the explorer's "Seguir" follows.
  const id = focusablePanelId()
  if (id === lastActivePane) return
  lastActivePane = id
  paneVisits.note(id)
  sidebars?.render()
  const info = describePane(id)
  for (const l of activePaneListeners) l(info)
}

/** The file to write: every desk (with its per-desk pads), the drawer and the side bars as mounted now. */
function layoutJSON(): Layout {
  const live = desks.toJSON()
  const deskList = live.desks.map(d => withDeskPads(d, d.id))
  // The system desks: the file's entries stay (an undeclared one keeps its data), the declared ones are replaced by what is mounted.
  let file: Layout = { ...layoutFile, systemDesks: layoutFile.systemDesks ?? {} }
  for (const [id, content] of Object.entries(live.systemDesks)) file = withSystemDesk(file, id, withDeskPads(content, id))
  const { asleepPanes: _asleep, deskSleptPanes: _deskSlept, suspendedPanes: _suspended, noSuspendPanes: _noSuspend, ...rest } = file
  const suspendedIds = suspended.toLayout()?.filter(id => slots.has(id))
  const noSuspendIds = suspended.noSuspendToLayout()?.filter(id => slots.has(id))
  const drawers = Object.fromEntries(Object.entries(live.drawers).map(([id, content]) => [id, withDeskPads(content, id)]))
  const out: Layout = { ...withDrawerDesks(rest, drawers), v: 4, desks: deskList, activeDesk: live.activeDesk, deskSeq: live.deskSeq, sidebars: sidebars?.toJSON() ?? layoutFile.sidebars, workspace: workspaceState, ...(asleepPanes.size ? { asleepPanes: [...asleepPanes] } : {}), deskSleptPanes: [...deskSleptPanes], ...(suspendedIds?.length ? { suspendedPanes: suspendedIds } : {}), ...(noSuspendIds?.length ? { noSuspendPanes: noSuspendIds } : {}) }
  if (!sidebars) return out
  // The panel frames' records follow what is live now (panel label, desk, last change): written into the side bars before saving.
  const { meta: _stale, ...bars } = out.sidebars
  const meta = refreshFrameMeta(out)
  return { ...out, sidebars: Object.keys(meta).length ? { ...bars, meta } : bars }
}

/** A desk's entry with what the side bars keep of it: its per-desk pads' states and its own arrangement, when it has them. */
function withDeskPads<D extends object>(entry: D, id: string): D {
  const pads = sidebars?.deskPads(id)
  const arrangement = sidebars?.deskArrangement(id)
  return pads || arrangement ? { ...entry, ...(pads ? { pads } : {}), ...(arrangement ? { padArrangement: arrangement } : {}) } : entry
}

/** The desks whose per-desk pad states and own arrangements the side bars restore: the queue, the system desks and the drawers. */
function deskPadsOf(layout: Layout): { id: string; pads?: Record<string, unknown>; padArrangement?: unknown }[] {
  const outside = { ...(layout.systemDesks ?? {}), ...drawerDesksOf(layout) }
  return [...layout.desks, ...Object.entries(outside).map(([id, sd]) => ({ id, ...(sd.pads ? { pads: sd.pads } : {}), ...(sd.padArrangement ? { padArrangement: sd.padArrangement } : {}) }))]
}

/** What the DeskSet mounts from a layout: the file plus the drawers' content by id (they live in the file's own field). */
function deskSetLayout(layout: Layout): Layout & { drawers: ReturnType<typeof drawerDesksOf> } {
  return { ...layout, drawers: drawerDesksOf(layout) }
}

/** The one way the layout is kept: the PC's layout.json, or on a screen afar its own arrangement alone. */
function saveLayoutNow(): Promise<void> {
  const layout = layoutJSON()
  return afar ? afar.save(layout) : window.tether.saveLayout(layout)
}

function scheduleSave(): void {
  notifyAgentPanes() // every move, rename or pane added or removed saves the layout
  if (!layoutRestored) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { saveTimer = undefined; void saveLayoutNow(); door.layoutSaved() }, SAVE_DEBOUNCE_MS)
}
// Main is about to sync (app/main/sync-runner.ts): the pending save goes now, before the child reads layout.json.
window.tether.onFlushLayout(async () => { if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined } if (layoutRestored) { await saveLayoutNow(); door.layoutSaved() } })

/**
 * Adds the pane of a slot: relative to `reference` at `target`'s level (in the reference's desk or the drawer), or in
 * the active group of the active frame of where the user is (the drawer while it is open, else the visible desk).
 * `into` forces the drawer.
 */
function addPanel(slot: SlotState, target?: Target, reference?: string, into?: 'drawer'): IDockviewPanel {
  slots.set(slot.slotId, slot)
  return addPaneOptions(slotPanelOptions(slot), target, reference, into)
}

/**
 * The grid a terminal born in the group of `panel` will show: the terminal in view there measures it (same box, same cell);
 * without one (a note or an empty pane in front, the group out of view) it is estimated from the group's content area with the
 * cell of the last measure in view. Undefined with neither: the pane's first fit sizes the pty, as before.
 */
function gridInGroup(panel: IDockviewPanel | undefined): Grid | undefined {
  const front = panel?.group.activePanel ?? panel
  if (!front) return undefined
  return panels.get(front.id)?.viewGrid() ?? estimateGrid({ width: front.api.width, height: front.api.height })
}

/** The frame (dockview of one frame) a pane lives in, in a desk (the drawer is one) or a pad. */
function frameOfPane(id: string): ReturnType<Desk['frameOf']> {
  return desks.frameOf(id) ?? framePadOf(id)?.desk.frameOf(id)
}

/**
 * The grid a new terminal will show when it is born beside `reference` at `target`: a tab (same group: measured or estimated
 * from it) or a split of the pane when its group is alone in a desk's frame: the frame then turns into cards (styles.css,
 * `.frame-dock.split`: its inset goes, each group gets a gutter of --gap as padding and a 1px border) and dockview halves it.
 * With siblings dockview redistributes them all and the share is not known before the pane exists. Undefined for any other place.
 */
function gridBeside(reference: string | undefined, target?: Target): Grid | undefined {
  if (!reference) return undefined
  const ref = findPanel(reference)
  if (!ref) return undefined
  if (!target || (target.level === 'pane' && target.placement === 'within')) return gridInGroup(ref)
  if (target.level !== 'pane') return undefined
  const frame = frameOfPane(reference)
  const header = groupHeaderHeight()
  if (!frame || frame.dock.groups.length !== 1 || header === undefined || !frame.dockEl.closest('.desk-grid')) return undefined
  const gap = parseFloat(window.getComputedStyle(frame.dockEl).getPropertyValue('--gap'))
  const { width, height } = (ref.group.activePanel ?? ref).api
  if (!(gap >= 0)) return undefined
  // The dock gains its inset (gap / 2 on each side) and is halved; each half loses the gutter and the border (gap + 2) of its card.
  return target.placement === 'left' || target.placement === 'right'
    ? estimateGrid({ width: (width + gap) / 2 - gap - 2, height })
    : estimateGrid({ width, height: (height + header + gap) / 2 - gap - 2 - header })
}

/**
 * The grid of a pane that lands where a pane with no reference lands in `desk`: beside the active pane of its active frame, or,
 * with no pane there, in the frame's whole area (its first group takes it all, under its tab strip).
 */
function gridOnDesk(desk: Desk | undefined): Grid | undefined {
  if (!desk) return undefined
  const active = desk.activePanel
  if (active) return gridInGroup(active)
  const dock = desk.activeFrame?.dock
  const header = groupHeaderHeight()
  return dock && header !== undefined ? estimateGrid({ width: dock.width, height: dock.height - header }) : undefined
}

/** Where a pane with no reference lands (the desk in view, the drawer included; not while a pad has the focus). */
function gridOfNoReference(): Grid | undefined {
  return padInFocus() ? undefined : gridOnDesk(desks.desk(desks.activeDeskId))
}

/** `create`'s cols/rows for a measured grid (nothing without one). */
function gridFields(grid: Grid | undefined): { cols?: number; rows?: number } {
  return grid ? { cols: grid.cols, rows: grid.rows } : {}
}

/** The dockview options of a slot's pane. */
function slotPanelOptions(slot: SlotState): AddPanelOptions {
  return { id: slot.slotId, component: COMPONENT, tabComponent: TAB, title: panelTitle(slot), params: { slotId: slot.slotId, hint: hintOf(slot) } }
}

/**
 * The dockview options of an empty pane (a fresh id), suggesting `cwd` in its chooser; `origin` says what Esc does in it.
 * `blank`: it starts as the blank view (a calm line and "Abrir algo aqui") and only shows the chooser once that is used.
 */
function emptyPanelOptions(cwd: string | undefined, origin: EmptyOrigin = 'layout', blank = false): AddPanelOptions {
  return { id: newEmptyPanelId(), component: EMPTY_COMPONENT, tabComponent: EMPTY_TAB, title: EMPTY_TITLE, params: withEmpty(cwd, origin, blank) }
}

/** Adds any pane (slot, note, empty) relative to `reference` at `target`'s level, in its desk or the drawer; `into` forces the drawer. */
/** The pane (by its id, or the component it is being opened with) belongs to the general area only (`placement: 'main-area'`). */
function deskOnly(id: string, component?: string): boolean {
  return (component ? paneTypes.byComponent(component) : liveTypeOf(paneTypes, id))?.placement === 'main-area'
}

/**
 * What a screen that opens no pane does with one asked of it (an issue picked, a link followed): the quick view shows it, and
 * whoever asked gets the card's stand-in for the tab. A pane that is the PC's alone (its type says so) is said, not shown.
 */
function openInCard(options: AddPanelOptions): IDockviewPanel {
  const type = paneTypes.byComponent(options.component)
  if (type?.hasSlot) peek(options.id)
  else if (type && type.remote !== 'pc-only') peekNew(type.id, { id: options.id, ...(options.title !== undefined ? { title: options.title } : {}), ...(options.params ? { params: options.params } : {}) })
  else showToast({ text: 'Isto só abre no computador.', ms: 4000 })
  const params = options.params ?? {}
  const title = options.title ?? ''
  return { id: options.id, title, params, api: standInApi({ id: options.id, title, params }) } as unknown as IDockviewPanel
}

function addPaneOptions(options: AddPanelOptions, target?: Target, reference?: string, into?: 'drawer'): IDockviewPanel {
  if (!offers('pane.open')) return openInCard(options)
  // Affinity: a desk-only screen opened from a pad goes to the Foco de Mesa, beside its active pane.
  if (deskOnly(options.id, options.component) && (reference ? framePadOf(reference) : padInFocus())) {
    reference = fileTargetDesk().activePanel?.id
    if (!reference) target = undefined
    const born = drawer.isOpen ? { dest: drawer.desk, reference, target } as BirthOnDesks : birthOnDesks(reference, target)
    const panel = born.dest.addPanel(options, born.reference ? born.target : undefined, born.reference)
    panel.api.setActive()
    if (born.go) desks.switchTo(born.go)
    return panel
  }
  // No reference: the focused pad's frames, when a pad has the focus (on any desk, the drawer too) — except for a file being
  // opened, which goes to the Foco de Mesa (fileTargetDesk).
  const pad = into === 'drawer' ? undefined : reference ? framePadOf(reference) : !openingFile ? padInFocus() : undefined
  // The drawer on screen takes what has no other place: it is the desk in view, outside the affinity rule's queue.
  const useDrawer = !pad && (into === 'drawer' || (reference ? inDrawer(reference) : drawer.isOpen))
  // Among the desks, the affinity rule picks which one (a pad and the drawer are places, not desks: they decide as before).
  const born = pad || useDrawer ? undefined : birthOnDesks(reference, target)
  const dest: Desk | DeskSet = pad ? pad.desk : useDrawer ? drawer.desk : born!.dest
  if (born) { reference = born.reference; target = born.target }
  // A blank pane is a place kept for what comes next: opening something there (as a tab of it, or with no place named at
  // all) takes its place instead of sitting beside it, so a new desk and then Ctrl+N leave no "Vazio" tab behind. A split
  // beside it, or another empty pane, leaves it alone.
  const asTab = !target || (target.level === 'pane' && target.placement === 'within')
  const blankId = asTab && options.component !== EMPTY_COMPONENT ? (reference ?? dest.activePanel?.id) : undefined
  const panel = (blankId && empties.get(blankId)?.blank ? dest.replacePanel(blankId, options) : undefined) ?? dest.addPanel(options, target, reference)
  panel.api.setActive()
  if (born?.go) desks.switchTo(born.go)
  return panel
}

/** The desks as the affinity rule sees them: the queue and the declared system desks. */
function deskInfos(): AffinityDesk[] {
  return [
    ...desks.desks.map(d => ({ id: d.id, kind: 'queue' as const, ...(d.asleep ? { asleep: true } : {}) })),
    ...desks.systemDesks.map(d => ({ id: d.id, kind: 'system' as const })),
  ]
}

/** A pane that comes back (reopening): set around the reopen, so the pane born meanwhile asks the rule with origin `return`. */
let returning: { from?: string } | undefined

/** The desk each closed pane left, for the way back (Ctrl+Shift+T, the bell, the sessions list). */
const closedFrom = new Map<string, string>()

interface BirthOnDesks { dest: Desk | DeskSet; reference?: string | undefined; target?: Target | undefined; go?: string }

/** The funnel of the person's births (`personBirth`): the desk of the reference counts as pointed. */
function personBirthOf(refDesk: string | undefined): ReturnType<typeof personBirth> {
  return personBirth({
    here: desks.activeDeskId,
    desks: deskInfos(),
    lastQueue: desks.returnDeskId,
    ...(refDesk ? { reference: refDesk } : {}),
    ...(returning ? { returning } : {}),
  })
}

/**
 * The desk a pane the person opens is born in (`personBirth`): `reference` counts as pointing at its desk. Gives back the desk
 * to add to, the reference and target when they still make sense there, and `go`: the desk to bring forward (she asked to see it).
 */
function birthOnDesks(reference: string | undefined, target: Target | undefined): BirthOnDesks {
  const refDesk = reference ? desks.deskOf(reference) : undefined
  const birth = personBirthOf(refDesk)
  const desk = birth ? desks.desk(birth.deskId) : undefined
  if (!birth || !desk) return { dest: desks, reference, target }
  const keep = reference !== undefined && refDesk === birth.deskId
  // An explicit target with no reference (a frame or desk edge, e.g. an extension's `{ level: 'frame', placement: 'right' }`)
  // is the opener's pointing and does not depend on any pane: it holds in whichever desk the rule picked.
  const keepTarget = keep || (reference === undefined && target !== undefined)
  return { dest: desk, reference: keep ? reference : undefined, target: keepTarget ? target : undefined, ...(birth.goThere ? { go: birth.deskId } : {}) }
}

/** The pane's opening folder: a terminal's cwd, a note's repository, an empty pane's suggestion; undefined for none. */
function paneCwdOf(id: string | undefined): string | undefined {
  if (!id) return undefined
  return liveTypeOf(paneTypes, id)?.cwdOf?.(id)
}

/**
 * The person closes a tab (its ×, "Fechar", closeGuide): guide-exits.ts asks first what the tab would lose (pane-leave.ts),
 * then a slot's process question (app/renderer/situations.ts) unless an answer was remembered for it. `ask: false` is for
 * the overlay's own "Fechar painel" card, whose consequence is already written on it: nothing is running, so the panel just
 * goes (the slot stays in "Slots fechados").
 */
async function closePanel(slotId: string, opts: { ask?: boolean } = {}): Promise<void> {
  if (pc) return closeOnPc(slotId, opts.ask)
  await guideExits.close(slotId, opts)
}

/** The live content of a pane (the object its type created), whatever map holds it. */
function paneContentOf(id: string): object | undefined {
  return paneShells.get(id)?.content ?? panels.get(id) ?? empties.get(id) ?? extensionsPanels.get(id) ?? placeholders.get(id)
}

/**
 * How the person's close and move reach the panes, the daemon and the dialogs (guide-exits.ts). The owner path (door/host.ts:
 * closeGuideQuiet, closeSlotlessSettled, movePaneQuiet) does not pass here: it refuses with 'unsaved' (settleForOwner).
 */
const guideExits = createGuideExits({
  find: id => findPanel(id),
  repeated: id => allPanels().filter(p => p.id === id).length > 1,
  content: id => paneContentOf(id),
  work: id => waitingOf(id) ? { none: 'its slot does not exist here yet' } : liveTypeOf(paneTypes, id)?.work,
  waitingSituation: id => { const w = waitingOf(id); return w && closeWaitingSituation(w, findPanel(id)?.api.title ?? '') },
  ownerOf: id => framePadOf(id)?.panelId,
  slot: id => slots.get(id),
  closing: id => closingRecord(id),
  remove: panel => { removeAnyPanel(panel) },
  mark: (id, closing) => { if (closing) closedByPerson.add(id); else closedByPerson.delete(id) },
  closeSituation: closePanelSituation,
  leaveSituation,
  noticeSituation: leaveNoticeSituation,
  confirmation: situation => confirmations[situation],
  rememberConfirmation: (situation, choice) => {
    confirmations = { ...confirmations, [situation]: choice }
    window.tether.rememberConfirmation(situation, choice)
  },
  ask: spec => askDialog(spec),
  request: body => window.tether.request(body),
  scopeDesk: scope => scopeDesk(scope),
  paneOptions: panel => desks.paneOptions(panel),
  refusedNext: SELF_PAD_NEXT.gesture,
})

/**
 * Closes a pane for an extension that already asked the person: no dialog. The process is left running (`keep`) or stopped
 * first (`stop`); a pane with no slot just goes. Remembered for "reabrir o último painel fechado", like any close.
 */
async function closeGuideQuiet(slotId: string, process: 'keep' | 'stop'): Promise<void> {
  if (pc) return sendClose(slotId, process)
  const panel = findPanel(slotId)
  if (!panel) return
  rememberClosed(slotId)
  closedByPerson.add(slotId)
  if (slots.has(slotId) && process === 'stop') await window.tether.request({ t: 'stop', slotId })
  const still = findPanel(slotId)
  if (still) removeAnyPanel(still)
}

/** The desk of the PC's a pane is in, for an act on it; undefined, and said, when it is in no desk (a drawer, a side pad): the PC takes no act there from afar. */
function pcDeskOf(paneId: string): string | undefined {
  const id = framePadOf(paneId) ? undefined : desks.deskOf(paneId)
  if (id !== undefined && desks.desks.some(d => d.id === id)) return id
  showToast({ text: 'De longe, só dá para mexer nas guias das mesas. Esta fica em outro lugar do computador.' })
  return undefined
}

/** Afar: closing a tab is the PC's. The same question first, then the act; the tab goes when the PC says it went. */
async function closeOnPc(id: string, ask = true): Promise<void> {
  const slot = slots.get(id)
  if (pcDeskOf(id) === undefined) return
  let process: 'keep' | 'stop' = 'keep'
  if (slot && ask) {
    const { choice } = await askDialog(closePanelSituation(slot))
    if (choice === 'cancel') return
    if (choice === 'stop') process = 'stop'
    if (choice === 'forget') {
      const reply = await window.tether.request({ t: 'forget', slotId: id })
      if (reply.t === 'error') showToast({ text: reply.message })
      return
    }
  }
  if (!(await settledContent(id))) { showToast({ text: 'Esta guia tem algo escrito que ainda não foi salvo: ela fica.' }); return }
  await sendClose(id, process)
}

async function sendClose(paneId: string, process: 'keep' | 'stop'): Promise<void> {
  const deskId = pcDeskOf(paneId)
  if (deskId !== undefined) await pc!.act({ act: 'panes.close', deskId, seen: seenName(deskName(deskId)), paneId, process }, 'A guia não foi fechada.')
}

/** Main asks for a situation to be put to the user (menu items live in main; the dialog lives here). */
async function onAsk(req: AskRequest): Promise<void> {
  switch (req.situation) {
    case 'quit-all': {
      const answer = await askDialog(quitAllSituation(req.slots ?? [...slots.values()], procsStore.liveCount()))
      if (answer.choice === 'pause-first') {
        // Not leaving: start the batch and show it; main gets a cancel, so nothing quits.
        window.tether.answer(req.askId, { choice: 'cancel', remember: false })
        const r = await window.tether.request({ t: 'pause-start' })
        if (r.t !== 'error') openPauseDialog()
        else console.warn(`tether: pedido de pausa recusado (${r.message})`)
        return
      }
      window.tether.answer(req.askId, answer)
      return
    }
    case 'restart-daemon': {
      const answer = await askDialog(restartDaemonSituation(req.slots ?? [...slots.values()], procsStore.liveCount()))
      window.tether.answer(req.askId, answer)
      return
    }
    case 'tray-first-close': {
      const answer = await askDialog(trayFirstCloseSituation())
      window.tether.answer(req.askId, answer)
      return
    }
    case 'reload-all': {
      // What the person sees is what is at stake: the slots behind open panels, not every slot on disk.
      const open = [...slots.values()].filter(s => findPanel(s.slotId))
      const answer = await askDialog(reloadAllSituation(open, procsStore.liveCount()))
      window.tether.answer(req.askId, answer)
      return
    }
    case 'relaunch-failed': {
      const answer = await askDialog(relaunchFailedSituation(req.message ?? 'O próximo processo do app não pôde ser iniciado.'))
      window.tether.answer(req.askId, answer)
      return
    }
  }
}

function renderSlot(slotId: string): void {
  panels.get(slotId)?.render()
  paneTabs.get(slotId)?.refresh()
}

// ---------- desks ----------

/** The panes of a desk: its own and those of the frame pads that belong to it (a desk pad's, and its panels' pads). */
function deskPanes(deskId: string): { id: string }[] {
  // A desk pad's panes are the desk's: its mark counts them too.
  return [...desks.panesOf(deskId), ...[...framePads].filter(x => x.deskId === deskId || (x.panelId !== undefined && desks.deskOf(x.panelId) === deskId)).flatMap(x => x.desk.panels)]
}

/** How many panes of a desk finished their turn / wait for the user. */
function deskAttention(deskId: string): DeskAttention {
  const out: DeskAttention = { done: 0, waiting: 0 }
  const lines: string[] = []
  for (const p of deskPanes(deskId)) {
    const a = paneAttention(p.id)
    if (a === 'done') out.done++
    else if (a === 'waiting') out.waiting++
    lines.push(...seals.messages(p.id))
  }
  if (lines.length) out.lines = lines
  return out
}

/**
 * A desk's (or the drawer's) mark with the extensions' seals: attention (the terminal's or a seal) beats a busy pane
 * (quiet green dot) beats nothing (desk-mark.ts).
 */
function markWith(att: DeskAttention, panes: readonly { id: string }[]): DeskMark {
  if (att.done + att.waiting > 0) return { attention: att }
  return deskMark(panes.map(p => slots.get(p.id))) === 'busy' ? 'busy' : ''
}

function deskMarkOf(deskId: string): DeskMark {
  const panes = deskPanes(deskId)
  const m = markWith(deskAttention(deskId), panes)
  // A pane that waits for an agent owner adds the diamond in the owner's colour; the orange count is not touched.
  const hue = routedHue(panes.map(p => slots.get(p.id)))
  return hue === undefined ? m : { attention: markAttention(m), routedHue: hue, ...(m === 'busy' ? { busy: true } : {}) }
}

/** The seal a pane shows: the terminal's own merged with the extensions' (seal-rules.ts). */
function paneAttention(id: string): 'done' | 'waiting' | undefined {
  return effectiveAttention(slots.get(id)?.attention, seals.onPane(id).length)
}

/** Seals or badges changed: tabs (`paneId`'s alone when only its seals did), pills, pad icons and the drawer button are drawn again. */
function refreshSeals(paneId?: string): void {
  if (paneId !== undefined) renderSlot(paneId)
  else {
    for (const t of paneTabs.values()) t.refresh()
    for (const p of panels.values()) p.render()
  }
  renderStrip()
  sidebars?.render()
}

/** The person clicked a pane's seal: the extensions that raised one hear it; with none listening, the core brings the pane forward. */
function activateSeals(paneId: string): void {
  let heard = false
  for (const s of seals.onPane(paneId)) {
    for (const l of [...(sealActivations.get(s.id) ?? [])]) { heard = true; try { l() } catch (err) { console.error('attention.onDidActivate', err) } }
  }
  if (!heard) revealPane(paneId)
}

/** Icons of the declared system desks (the set keeps id, name and colour; the pill also wants an icon). */
const systemIcons = new Map<string, IconName>()
/** Which system desks were the visible one at the last switch (what `onDidChangeActive` compares with). */
let activeSystemDesk: string | undefined
const systemDeskListeners = new Set<(e: { id: string; active: boolean }) => void>()

function notifySystemDeskActive(): void {
  const now = desks.isSystem(desks.activeDeskId) && !desks.isDrawer(desks.activeDeskId) ? desks.activeDeskId : undefined
  if (now === activeSystemDesk) return
  const before = activeSystemDesk
  activeSystemDesk = now
  for (const [id, active] of [[before, false], [now, true]] as const) {
    if (!id) continue
    for (const l of [...systemDeskListeners]) { try { l({ id, active }) } catch (err) { console.error('systemDesks.onDidChangeActive', err) } }
  }
}

/**
 * Declares a system desk for this run: a complete desk outside the queue (no number, no rename, no reorder, not in the
 * next/previous cycle) with a pill in the capsule beside the Gaveta's and a "Abrir ou fechar <title>" command. The pill always
 * goes to it; the command enters it and, again, goes back to the desk and pane the person was in. What it holds is saved in `systemDesks` of
 * layout.json under `id`, and reopens there the next time it is declared. Returns the function that takes it back
 * (undeclares it): the pill and the command go, the person leaves it for the desk they came from, its panels stop being
 * shown, and what it held stays in layout.json untouched.
 */
function declareSystemDesk(decl: { id: string; title: string; icon?: IconName; color?: DeskHue }): () => void {
  if (decl.icon) systemIcons.set(decl.id, decl.icon)
  desks.declareSystem({ id: decl.id, name: decl.title }) // a system desk is special: no hue of its own (isSpecialDesk)
  const unregister = !offers(decl.id) ? () => {} : commands.register({
    id: `desk.system.${decl.id}`, title: systemToggleTitles.get(decl.id) ?? `Abrir ou fechar ${decl.title}`, group: decl.title, icon: decl.icon ?? 'cards', scope: 'house', ignoreRepeat: true,
    run: () => toggleTarget(decl.id),
  })
  return () => {
    unregister()
    systemIcons.delete(decl.id)
    // Its content (and its desk pads' state) stays in the file: the file's entry is refreshed before the desk goes.
    const pads = sidebars?.deskPads(decl.id)
    const content = desks.undeclareSystem(decl.id)
    if (content) layoutFile = withSystemDesk(layoutFile, decl.id, pads ? { ...content, pads } : content)
    scheduleSave()
  }
}

/** The capsule's fixed pills now, in order. */
function fixedPills(): PillTarget[] {
  return pillTargets(desks.systemDesks.filter(d => offers(d.id)).map(d => { const pane = systemDeskRegistry.get(d.id)?.pane; return { id: d.id, ...(pane ? { pane } : {}) } }), panePillRegistry.all().filter(p => offers(p.id)))
}

/**
 * The capsule's targets with a toggle: the drawers first (the ⚡, #btn-drawer, outside renderSystemPills), then the fixed pills.
 * A desk among them with no main pane is never a place to go back to (return-place-rules.ts isDeskTarget).
 */
function toggleTargets(): PillTarget[] {
  // The agent desks toggle as a drawer does: a desk with no main pane, never a place to go back to.
  return [...desks.drawerDesks.map((d): PillTarget => ({ kind: 'desk', id: d.id })), ...desks.agentDesks.map((d): PillTarget => ({ kind: 'desk', id: d.id })), ...fixedPills()]
}

/**
 * A desk outside the queue to the front (a system desk, the drawer); already the visible one, the keyboard goes to its active
 * pane. An empty drawer shows the "Nenhum painel aberto" placeholder; a terminal is born only by the person's act.
 */
function enterSystemDesk(id: string): void {
  if (desks.activeDeskId === id) focusActivePane()
  else {
    if (desks.isDrawer(id)) drawerFrom = desks.activePanel?.id
    desks.switchTo(id)
  }
}

function placeNow(): Place {
  const pane = currentDesk().activePanel?.id
  const deskPane = desks.activePanel?.id
  const desk = desks.activeDeskId
  return {
    desk, index: desks.commonDesks.findIndex(d => d.id === desk),
    ...(pane !== undefined ? { pane } : {}), ...(deskPane !== undefined ? { deskPane } : {}),
  }
}

/** Notes where the person is now, and drops the note waiting. */
function notePlace(): void {
  clearTimeout(placeTimer)
  placeTimer = undefined
  if (layoutRestored) returnPlaces.note(placeNow(), toggleTargets(), desks.allDeskIds.length)
}

/**
 * Notes the place once the navigation settles: entering a desk shows its old pane before the wanted one comes forward.
 * A timer, not a frame: a hidden window has no frames.
 */
function schedulePlaceNote(): void {
  if (layoutRestored) placeTimer ??= setTimeout(notePlace, 0)
}

function targetInFront(target: PillTarget, targets: readonly PillTarget[]): boolean {
  return isInFront(target, targets, { desk: desks.activeDeskId, focused: currentDesk().activePanel?.id, deskPane: desks.activePanel?.id })
}

/** Brings a target forward (a pill's click, and its toggle's way in). The caller notes the place first. */
function goToTarget(target: PillTarget): void {
  goToPill(target, { enterDesk: enterSystemDesk, hasPane: p => !!findPanel(p), revealPane, run: (command, arg) => { void commands.run(command, 'menu', arg) } })
  // Its pane may still be on its way (its extension waits for the daemon): what shows meanwhile is not a place.
  if (target.pane !== undefined && !targetInFront(target, fixedPills())) returnPlaces.hold(placeNow())
}

/**
 * "Abrir ou fechar" a target of the capsule (the ⚡ and Ctrl+`, a desk's pill, a toggle command): brings it forward, or goes back
 * to where the person was. Nothing is closed or woken. The way there and back is a desk switch: instant, nothing repaints twice.
 */
function toggleTarget(id: string): void {
  const targets = toggleTargets()
  const target = targets.find(t => t.id === id)
  if (!target) return
  clearTimeout(placeTimer)
  placeTimer = undefined
  const step = toggleStep(returnPlaces, target, targets, { ...(layoutRestored ? { now: placeNow() } : {}), limit: desks.allDeskIds.length, inFront: targetInFront(target, targets), world: {
    queue: desks.commonDesks, system: [...desks.systemDesks, ...desks.drawerDesks].map(d => d.id), returnDesk: desks.returnDeskId,
    panes: desk => desks.panesOf(desk).map(p => p.id),
    active: desk => desks.desk(desk)?.activePanel?.id,
    inPad: (pane, desk, deskPane) => {
      const pad = framePadOf(pane)
      return !!pad && (pad.deskId === undefined || pad.deskId === desk) && (pad.panelId === undefined || pad.panelId === deskPane)
    },
  } })
  if (step.act === 'go') goToTarget(target)
  else if (step.act === 'back') goBackTo(step.to)
}

/**
 * Closes the open popup (a special desk over the desk the person is on: special-desk-rules.ts): Esc and its header's "‹ <desk>".
 * The same way back as its pill, the ⚡ and its shortcut (toggleTarget); if that finds no place to go back to, the desk below.
 */
function closePopupDesk(): void {
  const id = desks.activeDeskId
  if (!desks.isPopup(id)) return
  toggleTarget(id)
  if (desks.activeDeskId === id) goBackTo({ desk: desks.underDeskId ?? desks.returnDeskId, in: 'desk' })
}

/** When the last Esc that a popup's shell took as the first of a double Esc happened (drawer-rules.ts escAction). */
let popupLastEsc: number | undefined

/**
 * Esc inside a terminal of the open popup: the old drawer card's rule (drawer-rules.ts escAction). An agent's or a full-screen
 * program's Esc is never taken; a shell at its prompt closes the popup on a double Esc. True when the key closed the popup.
 */
function popupEscapeInTerminal(panel: TerminalPanel): boolean {
  const id = desks.activeDeskId
  if (!desks.isPopup(id) || desks.deskOf(panel.slotId) !== id) return false
  const now = performance.now()
  const action = escAction({
    open: true,
    blocked: escBlocked() || (peekCard?.isOpen ?? false),
    focus: {
      in: 'terminal',
      kind: slots.get(panel.slotId)?.kind ?? 'claude', // unknown: treated as an agent, whose Esc is never taken
      // No xterm (a parked pane released it): no program owns a screen there.
      programOwnsScreen: !!panel.term && (panel.term.buffer.active.type === 'alternate' || panel.term.modes.mouseTrackingMode !== 'none'),
    },
    now,
    lastEsc: popupLastEsc,
  })
  popupLastEsc = action === 'arm' ? now : undefined
  if (action !== 'close') return false
  closePopupDesk()
  return true
}

/** Where an Esc landed, for the popup's rule (special-desk-rules.ts popupEscCloses): its content, its chrome, nothing, or elsewhere. */
function popupEscPlace(target: EventTarget | null): PopupEscInput['at'] {
  const el = target instanceof Element ? target : null
  if (!el || el === document.body || el === document.documentElement) return 'none'
  const layer = $('dock').querySelector<HTMLElement>(`.desk-layer.popup[data-desk="${CSS.escape(desks.activeDeskId)}"]`)
  if (!layer?.contains(el)) return 'elsewhere'
  return el.closest('.xterm, input, textarea, select, [contenteditable]:not([contenteditable="false"]), .monaco-editor, .cm-editor') ? 'content' : 'chrome'
}

/**
 * Makes `panel` the active one of its group. Already active there, only its group is activated: dockview's setActive on the active
 * panel takes its content out of the DOM and puts it back, and Chromium resets the scroll of everything inside it to the top.
 */
function activateKeepingScroll(panel: IDockviewPanel | undefined): void {
  if (!panel) return
  if (panel.group.activePanel === panel) panel.group.api.setActive()
  else panel.api.setActive()
}

/** Shows a place again. Unlike revealPane, it never starts an ended agent. */
function goBackTo(to: Destination): void {
  if (to.pane !== undefined && peekCard?.paneId === to.pane) peekCard.close({ restoreFocus: false })
  setFocusedPad(undefined)
  if (to.desk !== desks.activeDeskId) desks.switchTo(to.desk)
  if (to.deskPane !== undefined) activateKeepingScroll(desks.getPanel(to.deskPane))
  const pane = to.pane
  if (pane === undefined) return
  const pad = to.in === 'pad' ? framePadOf(pane) : undefined
  if (pad) {
    sidebars?.render() // a panel pad shows the pane that just became active
    sidebars?.open(pad.padId, false)
    activateKeepingScroll(pad.desk.getPanel(pane))
    setFocusedPad(pad)
  }
  // After the frames the desk switch asked for: this focus is the last one.
  requestAnimationFrame(() => focusPane(pane))
}

function renderSystemPills(): void {
  if (!strip || !desks) return
  const targets = fixedPills()
  const lit = litPill(targets, { desk: desks.activeDeskId, focused: currentDesk()?.activePanel?.id, deskPane: desks.activePanel?.id })
  strip.renderSystem(targets.map(t => {
    if (t.kind === 'pane') return { id: t.id, title: t.title, icon: t.icon as IconName, active: t.id === lit }
    const icon = systemIcons.get(t.id)
    const badge = badges.get(t.id)
    return { id: t.id, title: deskName(t.id), desk: true, ...(icon ? { icon } : {}), active: t.id === lit, attention: deskAttention(t.id), ...(badge ? { badge } : {}) }
  }))
}

/** Tells main the active desk, only when it changed (a reloaded page has sent nothing yet, so it sends once). */
const pushActiveDesk = activeDeskSender(desk => { if (!afar) window.tether.setActiveDesk(desk) }) // the desk the person is on, for the PC's extensions, is the PC's

/** Who reads the desks and the panes while it is open (the phone's funnel): told each time the strip is drawn. */
const stripListeners = new Set<() => void>()

function renderStrip(): void {
  if (!strip || !desks) return
  // The capsule's segments are the common desks: an agent desk opens from its own button (ui.desks.agent), as a drawer does.
  strip.render(desks.commonDesks, desks.activeDeskId, deskMarkOf)
  renderSystemPills()
  const active = desks.commonDesks.find(d => d.id === desks.activeDeskId)
  // On the workbench: the line spans the window (over the side bars) and the pads' frames take the colour for the F6 outline.
  // A system desk showing tints the line with its own colour, not with the last queue desk's; an agent desk, the special grey.
  const tinted = active ?? [...desks.systemDesks, ...desks.drawerDesks, ...desks.agentDesks].find(d => d.id === desks.activeDeskId)
  // Written only on a change: an inherited custom property on the workbench restyles everything under it.
  const line = tinted ? deskTokensOf(tinted, !active).fill : undefined
  if (line !== undefined && $('workbench').style.getPropertyValue('--desk-line-color') !== line) $('workbench').style.setProperty('--desk-line-color', line)
  // The strip redraws on every switch, rename and recolour of a desk, so this is where the user extensions' `desks.active` is fed.
  pushActiveDesk(tinted ? activeDeskOf(tinted, !active) : undefined)
  renderDrawerButtons()
  narrow?.refresh()
  for (const fn of [...stripListeners]) fn()
  door.stripRendered(() => ({ desks: deskViews(), activeId: desks.activeDeskId, drawers: drawerNames() }), deskTree)
  // A pane in the quick view: its desk may have gone to sleep or woken, been renamed or recoloured.
  if (peekCard?.paneId) peekCard.render()
}

/** The pane the user is looking at: the active pane of the visible desk (the drawer's while it is open), with the window focused. */
function watchedPane(): string | undefined {
  if (!document.hasFocus() || document.visibilityState !== 'visible' || !personIsHere()) return undefined
  return currentDesk().activePanel?.id
}

/** Attention on the pane in front of the user is already seen: tell the daemon (it clears it for every client). */
function markSeenIfWatched(): void {
  const id = watchedPane()
  if (id && slots.get(id)?.attention) void window.tether.request({ t: 'seen', slotId: id })
  if (id) { seals.seen(id); window.tether.attentionSeen(id) }
}

/** The keyboard to a pane, whatever it is: a terminal or a note. */
function focusPane(id: string): void {
  if (sidebars && desks?.deskOf(id) !== undefined) sidebars.uncover() // narrow: the work asked for shows, not the pad over it
  if (byTouch()) return // the keyboard on screen comes when the person touches a field, never on its own
  if (renameRevealing) return // the keyboard goes to the rename's field (startTabRename)
  const own = panels.get(id) ?? empties.get(id) ?? extensionsPanels.get(id)
  if (own) { own.focus(); return }
  liveTypeOf(paneTypes, id)?.focus?.(id)
}

/** After a desk switch: the keyboard goes to the desk's active pane (and its badge, if any, is seen). */
function focusActivePane(): void {
  const active = desks.activePanel
  // Deferred, and never over a desk being renamed in the strip (a double-click switches first, then renames).
  if (active) requestAnimationFrame(() => { if (!(document.activeElement as Element | null)?.closest('#desk-switch, #desk-colors')) focusPane(active.id) })
  renderStrip()
  markSeenIfWatched()
}

function deskName(id: string): string {
  return desks.desks.find(d => d.id === id)?.name ?? [...desks.systemDesks, ...desks.drawerDesks].find(d => d.id === id)?.name ?? id
}

function isLiveSlot(s: SlotState): boolean {
  return s.status === 'running' || s.status === 'starting' || s.status === 'queued'
}

/**
 * Closing a desk. An empty desk just closes. With panes, the app's dialog asks: move them to the neighbour
 * desk (safe, default), or stop what runs and close the panes (their slots stay under "Slots fechados"); the tabs that
 * would lose something are asked about first, as the × does, and a cancel keeps the desk. `decided`: the answer already
 * given elsewhere (a gesture from afar, confirmed on the device), so no dialog comes forward: as for an owner, what saves by
 * itself is saved, and a pane that would still lose something keeps the desk open ('unsaved'). `to`: the desk that takes the
 * panes of a decided 'move', in place of the neighbour.
 */
async function closeDesk(id: string, decided?: 'move' | 'stop', to?: string): Promise<'unsaved' | undefined> {
  // The last common desk never closes; an agent desk does not count, and always may.
  if (desks.isSystem(id) || !desks.desk(id) || (!desks.isAgent(id) && desks.commonDesks.length <= 1)) return
  // The desk's pads go with it: their panes are the desk's panes for this question (same dialog, same answers).
  const deskPads = [...framePads].filter(p => p.deskId === id)
  // The pads of the desk's panels stay with their panels (which move with the desk, or close with it): they only join the question.
  const panelPads = [...framePads].filter(p => p.panelId !== undefined && desks.deskOf(p.panelId) === id)
  // A blank pane holds nothing: a desk with only those closes without asking, like an empty desk.
  const panes = [...(desks.desk(id)?.panels ?? []), ...deskPads.flatMap(p => p.desk.panels), ...panelPads.flatMap(p => p.desk.panels)].filter(p => !empties.get(p.id)?.blank)
  if (panes.length > 0) {
    const neighbour = to ?? neighbourDesk(desks.desks, id)!
    const states = panes.map(p => slots.get(p.id)).filter((s): s is SlotState => s !== undefined)
    if (pc) {
      const { choice } = await askDialog(closeDeskSituation(deskName(id), states, deskName(neighbour)))
      if (choice !== 'move' && choice !== 'stop') return
      await pc.act({ act: 'desks.close', deskId: id, seen: seenName(deskName(id)), panes: choice }, 'A mesa não foi fechada.')
      return
    }
    if (decided) {
      const safe = await Promise.all(panes.map(p => settledContent(p.id)))
      if (safe.includes(false)) return 'unsaved'
    }
    const answer = decided ? { choice: decided } : await askDialog(closeDeskSituation(deskName(id), states, deskName(neighbour)))
    if (answer.choice === 'move' && !decided) {
      if (!(await carryDesk(id, neighbour, deskPads))) return
    } else if (answer.choice === 'move') {
      // A gesture from afar (remote-acts.ts): frame by frame, so the split layouts travel along; whatever is left goes pane by pane.
      for (const frameId of [...(desks.desk(id)?.frameIds ?? [])]) desks.moveFrame(id, frameId, neighbour)
      for (const p of [...(desks.desk(id)?.panels ?? [])]) desks.movePanel(p.id, neighbour)
      // A desk pad's frames go into the neighbour's same pad (created for it if it never showed).
      for (const pad of deskPads) {
        const target = sidebars?.viewOf(pad.padId, neighbour)
        if (!(target instanceof FramesPad)) continue
        for (const frameId of [...pad.desk.frameIds]) if (pad.desk.frames.get(frameId)?.dock.panels.length) transferFrame(pad.desk, target.desk, frameId)
        for (const p of [...pad.desk.panels]) transferPanel(pad.desk, target.desk, p.id, paneTypes.optionsOf(p))
      }
    } else if (answer.choice === 'stop') {
      if (!decided && !(await guideExits.closeDesk(panes.map(p => p.id)))) return
      await Promise.all(states.filter(isLiveSlot).map(s => window.tether.request({ t: 'stop', slotId: s.slotId })))
    } else return
  }
  if (pc) { await pc.act({ act: 'desks.close', deskId: id, seen: seenName(deskName(id)), panes: 'move' }, 'A mesa não foi fechada.'); return }
  desks.remove(id)
  refreshSessions()
}

/**
 * The person closes a desk and its work goes to the neighbour, through guide-exits.ts: frame by frame (the split layouts
 * travel along), and a desk pad's frames into the neighbour's same pad (created for it if it never showed). What the tabs
 * hold goes with them, or is asked about. False: something stayed (cancelled, refused, failed), and so does the desk.
 */
async function carryDesk(id: string, neighbour: string, pads: readonly FramesPad[]): Promise<boolean> {
  const source = desks.desk(id)
  const target = desks.desk(neighbour)
  if (!source || !target) return false
  const places: Array<[Desk, Desk]> = [[source, target]]
  for (const pad of pads) {
    const view = sidebars?.viewOf(pad.padId, neighbour)
    if (view instanceof FramesPad) places.push([pad.desk, view.desk])
  }
  const result = await guideExits.carry(() => places.flatMap(([from, to]) => deskUnits(from, to)))
  afterDrawerMove()
  return result.ok || (result.stop?.reason === 'no-pane' && result.done.length === 0 && result.kept.length === 0)
}

/**
 * Hibernating a desk: its agents are stopped (the daemon's `stop`, the same as closing a pane: the slot stays, the
 * session is saved), the desk leaves the capsule for the moon menu, and the app does not start its panes on launch.
 * Agents mid-turn are only stopped after the person confirms. The last awake desk never sleeps.
 */
async function hibernateDesk(id: string, ask = true): Promise<void> {
  if (desks.isSystem(id)) return
  const agent = desks.isAgent(id)
  // The last awake common desk never sleeps; an agent desk does not count, and always may.
  const awake = desks.commonDesks.filter(d => !d.asleep)
  const info = desks.desks.find(d => d.id === id)
  if (!info || info.asleep || (!agent && awake.length <= 1)) return
  if (pc) {
    const busy = deskPanes(id).map(p => slots.get(p.id)).filter((s): s is SlotState => s !== undefined && isLiveSlot(s) && s.turn === 'busy')
    if (ask && busy.length > 0 && (await askDialog(hibernateSituation(`da mesa "${info.name}"`, busy))).choice !== 'hibernate') return
    await pc.act({ act: 'desks.hibernate', deskId: id }, 'A mesa não foi hibernada.')
    return
  }
  await hibernatePanes(deskPanes(id).map(p => p.id), `da mesa "${deskName(id)}"`, () => {
    // An open agent desk closes: the person goes back to the desk below.
    if (desks.activeDeskId === id && agent) closePopupDesk()
    else if (desks.activeDeskId === id) {
      const i = awake.findIndex(d => d.id === id)
      desks.switchTo((awake[i + 1] ?? awake[i - 1])!.id)
    }
    // Only the panes awake now are the desk's to wake later; panes hibernated one by one stay asleep.
    for (const p of deskPanes(id)) if (!asleepPanes.has(p.id)) deskSleptPanes.add(p.id)
    desks.setAsleep(id, true)
  }, ask)
}

/**
 * Hibernating panes (one, or a desk's): each process is stopped (the daemon's `stop`: the slot stays, the session is
 * saved) and the pane is marked asleep (layout `asleepPanes`), so the app does not start it on launch. A `start` from
 * anywhere wakes it. Agents mid-turn are only stopped after the person confirms; `before` runs once confirmed.
 * `ask: false`: an owner asked through the door, so no dialog comes forward (the owner decided).
 */
async function hibernatePanes(ids: string[], where: string, before?: () => void, ask = true): Promise<void> {
  const states = ids.map(id => slots.get(id)).filter((s): s is SlotState => s !== undefined)
  const busy = states.filter(s => isLiveSlot(s) && s.turn === 'busy')
  if (ask && busy.length > 0 && (await askDialog(hibernateSituation(where, busy))).choice !== 'hibernate') return
  if (pc) {
    for (const s of states) { const deskId = pcDeskOf(s.slotId); if (deskId !== undefined) await pc.act({ act: 'panes.hibernate', deskId, paneId: s.slotId }, 'A guia não foi hibernada.') }
    return
  }
  before?.()
  // A suspended pane that is hibernated is hibernated from now on: it waits for an explicit wake.
  for (const s of states) { asleepPanes.add(s.slotId); suspended.hibernated(s.slotId) }
  scheduleSave()
  // The slot keeps the intent (want 'asleep'): a live one through its stop, a stopped one (suspended, ended) through set-want.
  await Promise.all(states.map(s => isLiveSlot(s)
    ? hibernations.run(s.slotId, () => window.tether.request({ t: 'stop', slotId: s.slotId, why: 'hibernate' }), () => { renderSlot(s.slotId); refreshSessions() })
    : s.want === 'asleep' ? undefined : window.tether.request({ t: 'set-want', slotId: s.slotId, want: 'asleep' })))
  for (const s of states) renderSlot(s.slotId)
  refreshSessions()
}

/**
 * Waking a desk: back in the capsule, the panes its hibernation put to sleep (`deskSleptPanes`) resume through `start`
 * (the daemon queues agents beyond 3 at once); panes that were already hibernated before stay asleep. `spare` (an owner's
 * wake through the door) stay as they are. Returns the panes started. `settled` runs once every start has answered.
 */
function wakeDesk(id: string, spare: ReadonlySet<string> = new Set(), report?: (answer: WakeAnswer) => void, settled?: () => void): string[] {
  if (pc) {
    void pc.act({ act: 'desks.wake', deskId: id }, 'A mesa não despertou.').then(r => {
      if (!r.ok) report?.({ paneId: id, ok: false, why: 'refused', message: r.message })
      settled?.()
    })
    return []
  }
  if (desks.desks.find(d => d.id === id)?.asleep) desks.setAsleep(id, false)
  const started: string[] = []
  const answers: Promise<WakeAnswer>[] = []
  for (const p of deskPanes(id)) {
    if (spare.has(p.id) || !deskSleptPanes.delete(p.id)) continue
    if (asleepPanes.has(p.id)) { started.push(p.id); answers.push(startSlot(p.id)) }
  }
  if (report || settled) void Promise.all(answers).then(all => { const refused = all.find(a => !a.ok); if (refused) report?.(refused); settled?.() })
  scheduleSave()
  return started
}

/**
 * "Hibernar mesa" for an owner (the door): no dialog, and the visible desk never changes ('in-view' instead). With a spared
 * pane in the desk the desk stays awake and only the others sleep, counted as put down by the desk (its wake resumes them).
 */
async function hibernateDeskFor(id: string, spare: readonly string[]): Promise<{ state: DeskSleep; panes: string[] }> {
  if (!desks.desk(id) || desks.isSystem(id)) return { state: 'no-desk', panes: [] }
  if (desks.desks.find(d => d.id === id)?.asleep) return { state: 'already', panes: [] }
  const keep = new Set(spare)
  const ids = deskPanes(id).map(p => p.id)
  const targets = ids.filter(p => slots.has(p) && !keep.has(p) && !asleepPanes.has(p))
  if (ids.some(p => keep.has(p))) {
    if (targets.length === 0) return { state: 'already', panes: [] }
    await hibernatePanes(targets, `da mesa "${deskName(id)}"`, () => { for (const t of targets) deskSleptPanes.add(t) }, false)
    return { state: 'partial', panes: targets }
  }
  // An agent desk never is the last desk, and an open one closes (hibernateDesk): only a common desk in view stays awake.
  const agent = desks.isAgent(id)
  if (!agent && desks.commonDesks.filter(d => !d.asleep).length <= 1) return { state: 'last-desk', panes: [] }
  if (!agent && desks.activeDeskId === id) return { state: 'in-view', panes: [] }
  await hibernateDesk(id, false)
  return { state: 'asleep', panes: targets }
}

/**
 * The desk-slept set from a layout. A file without the field predates it: every hibernated pane of a sleeping desk
 * counts as put to sleep by the desk, so those desks still wake whole.
 */
function loadDeskSlept(saved: string[] | undefined, keep: (id: string) => boolean): Set<string> {
  if (saved) return new Set(saved.filter(keep))
  const seeded = new Set<string>()
  for (const d of desks.desks) if (d.asleep) for (const p of deskPanes(d.id)) if (asleepPanes.has(p.id) && keep(p.id)) seeded.add(p.id)
  return seeded
}

/** "Suspender guia": a running agent that resumes its session in place, not hibernated or suspended already. */
function suspendMenuEntry(slotId: string): MenuEntry[] {
  if (!canSuspendNow(slots.get(slotId), asleepPanes.has(slotId), suspended.has(slotId), suspended.isNoSuspend(slotId))) return []
  return [{ id: 'pane.suspend', icon: 'leaf', label: 'Suspender guia', run: () => { void suspendPane(slotId) } }]
}

/** "Não suspender" / "Permitir suspender": the mark that keeps an agent pane out of the suspension (a shell is never suspended). */
function noSuspendMenuEntry(slotId: string): MenuEntry[] {
  const s = slots.get(slotId)
  if (!s || s.kind === 'shell') return []
  const on = suspended.isNoSuspend(slotId)
  // One id in both states: a mark on the row stays when the state turns (the label says which way it goes).
  return [{ id: 'pane.no-suspend', icon: 'lock-simple', label: on ? ALLOW_SUSPEND_LABEL : NO_SUSPEND_LABEL, checked: on, run: () => setNoSuspend(slotId, !on) }]
}

/** "Hibernar guia": a live pane that is not restarting or stopping, nor already on its way to sleep. */
function hibernateMenuEntry(slotId: string): MenuEntry[] {
  const slot = slots.get(slotId)
  if (!slot || !offersHibernate(slot, suspended.has(slotId), hibernations.has(slotId))) return []
  return [{ id: 'pane.hibernate', icon: 'moon', label: 'Hibernar guia', run: () => { void hibernatePanes([slotId], `da guia "${panelTitle(slot)}"`) } }]
}

/** Right-click on a desk chip. */
function showDeskMenu(id: string, x: number, y: number, opener?: HTMLElement, opts?: ManagerMenuOptions): void {
  if (opts && !desks.desks.some(d => d.id === id)) return
  showContextMenu(x, y, deskMenuEntries(id, () => ({ x, y }), opts), opener, undefined, opts ? undefined : 'desk')
}

/**
 * A desk pill's menu. Without `opts`, the pill's own; for a manager (ManagerMenuOptions) the same rows aimed at desk `id`
 * without bringing it forward (manager-menu-rules.ts). `at`: where "Cor…" opens.
 */
function deskMenuEntries(id: string, at: () => { x: number; y: number }, opts?: ManagerMenuOptions): MenuEntry[] {
  // Positions are the capsule's (the common desks); an agent desk has none, so no "Mover" rows (index -1, count 0).
  const agent = desks.isAgent(id)
  const row = desks.commonDesks
  const index = agent ? -1 : row.findIndex(d => d.id === id)
  const count = agent ? 0 : row.length
  const info = desks.desks.find(d => d.id === id)
  const stay = opts ? { stay: true } : undefined
  const items: MenuItem[] = [
    { id: 'desk.rename', icon: 'pencil-simple', label: 'Renomear', run: () => { if (isNarrow()) void renameDeskByField(id); else strip.startRename(id) } },
    { id: 'desk.color', icon: 'palette', label: 'Cor…', run: () => { const p = at(); strip.pickColor(id, info?.color ?? 'blue', p.x, p.y) } },
    // The default desk takes what the person's links open (person-desk-rules.ts linkDesk); never an agent's desk.
    ...(info && !agent ? [{ id: 'desk.default', icon: info.default ? 'star-fill' as const : 'star' as const, label: 'Mesa padrão', tip: 'Os links que você abre nascem nesta mesa', checked: info.default === true, run: () => desks.setDefault(id, !info.default) }] : []),
    { id: 'desk.new-before', icon: 'arrow-line-left', label: 'Nova mesa antes', run: () => { createBlankDesk('before', id, stay) } },
    { id: 'desk.new', icon: 'arrow-line-right', label: 'Nova mesa depois', run: () => { createBlankDesk('after', id, stay) } },
  ]
  if (index > 0) items.push({ id: 'desk.move-left', icon: 'arrow-line-left', label: 'Mover para a esquerda', run: () => desks.move(id, index - 1) })
  if (index >= 0 && index < count - 1) items.push({ id: 'desk.move-right', icon: 'arrow-line-right', label: 'Mover para a direita', run: () => desks.move(id, index + 1) })
  if (index > 1) items.push({ id: 'desk.move-first', icon: 'arrow-line-left', label: 'Mover para o início', run: () => desks.move(id, 0) })
  if (index >= 0 && index < count - 2) items.push({ id: 'desk.move-last', icon: 'arrow-line-right', label: 'Mover para o fim', run: () => desks.move(id, count - 1) })
  if (!info?.asleep && (agent || row.filter(d => !d.asleep).length > 1)) items.push({ id: 'desk.hibernate', icon: 'moon', label: 'Hibernar mesa', run: () => { void hibernateDesk(id) } })
  // The desk in front may be asleep (the first sync of a new machine lands on the desk that came): the moon menu does not list it.
  if (!opts && info?.asleep) items.push({ id: 'desk.wake', icon: 'sun', label: WAKE_DESK_LABEL, run: () => { wakeDesk(id) } })
  if (agent || row.length > 1) items.push({ id: 'desk.close', icon: 'x', label: 'Fechar mesa…', danger: true, run: () => { void closeDesk(id) } })
  if (!opts) return withDeskMenuGroup<MenuEntry>(items, fromExtMenu(door.deskMenuItems(id)), SEP, idOfEntry, DESK_MENU_ANCHORS)
  const rename = opts.rename
  const managed = managerDeskItems<MenuEntry>(items, {
    place: children => ({ id: 'desk.place', icon: 'arrows-left-right', label: DESK_PLACE_LABEL, run: () => {}, children }),
    ...(rename ? { rename: { id: 'desk.rename', icon: 'pencil-simple', label: 'Renomear', run: () => rename() } } : {}),
    ...(info?.asleep ? { wake: { id: 'desk.wake', icon: 'sun', label: WAKE_DESK_LABEL, run: () => { wakeDesk(id, undefined, opts.onWake) } } } : {}),
  }, itemOfEntry)
  const grouped = withDeskMenuGroup<MenuEntry>(managed, fromExtMenu(door.deskMenuItems(id)), SEP, idOfEntry, ['desk.hibernate', 'desk.wake', 'desk.close'])
  const go: MenuItem | undefined = opts.goLast ? { id: 'desk.go', icon: 'arrow-right', label: GO_DESK_LABEL, pin: 'primary', run: () => { revealDesk(id) } } : undefined
  return managerDeskTail<MenuEntry>(grouped, fromExtMenu(opts.extra ?? []), go, SEP)
}

/** Where a popover a menu row opens goes when the menu was read as data: by the focused element, else mid-window. */
function focusedPoint(): { x: number; y: number } {
  const el = document.activeElement
  const r = el instanceof HTMLElement && el !== document.body ? el.getBoundingClientRect() : undefined
  return r ? { x: r.left, y: r.bottom } : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
}

/** "Ir até a mesa": a queue desk comes forward (a sleeping one wakes), a system desk or the drawer opens. */
function revealDesk(id: string): boolean {
  // An agent desk opens over the desk the person is on, as a drawer does (a sleeping one wakes on the way in).
  if (desks.isSystem(id) || desks.isAgent(id)) { if (desks.activeDeskId !== id) { notePlace(); enterSystemDesk(id) } return true }
  const desk = desks.desks.find(d => d.id === id)
  if (!desk) return false
  desks.switchTo(id) // onSwitch wakes a sleeping desk, as a click on its moon entry does
  return true
}

/** The narrow window has no row of desks to rename in: the name is asked in a field of its own. */
async function renameDeskByField(id: string): Promise<void> {
  const typed = await askName({ label: 'Nome da mesa', value: deskName(id) })
  if (typed !== undefined) renameDeskTo(id, typed)
}

/** A queue desk's new name from a manager (its own input, not the pill's). */
function renameDeskTo(id: string, name: string): boolean {
  const clean = name.trim()
  if (!clean || !desks.desks.some(d => d.id === id)) return false
  if (pc) { if (clean !== deskName(id)) void pc.act({ act: 'desks.rename', deskId: id, name: clean }, `A mesa não passou a se chamar "${clean}".`); return true }
  desks.rename(id, clean)
  return true
}

function recolorDeskTo(id: string, color: DeskHue): void {
  if (pc) void pc.act({ act: 'desks.color', deskId: id, color }, 'A cor da mesa não mudou.')
  else desks.recolor(id, color)
}

/** The queue desks as an extension sees them (TetherUi.desks.list). */
/** The panes a desk holds: its own panels, those of its desk pads, and those of the panel pads of its panels (a pad's guide belongs to the desk of its panel). */
function deskViews(): DeskView[] {
  return desks.desks.map(d => {
    const padPanes = [...framePads].filter(p => p.deskId === d.id || (p.panelId !== undefined && desks.deskOf(p.panelId) === d.id)).flatMap(p => p.desk.panels.map(x => x.id))
    return { id: d.id, name: d.name, color: d.color, asleep: d.asleep === true, ...(d.agent ? { agent: true } : {}), panes: [...desks.panesOf(d.id).map(p => p.id), ...padPanes] }
  })
}

/** The four drawers with the names in force (TetherUi.desks.drawers). */
function drawerNames(): { id: string; name: string }[] {
  return desks.drawerDesks.map(d => ({ id: d.id, name: d.name }))
}

/** What the tree shows of one pane (TetherUi.desks.tree). */
function treeFactsOf(id: string): TreePaneFacts | undefined {
  const pane = paneFacts(id)
  if (!pane) return undefined
  const s = slots.get(id)
  const type = typeOfPane(id)
  const lines = attentionLines(s?.attention, seals.messages(id), s?.attentionHeld)
  const attention = paneAttention(id)
  return {
    type: type?.id ?? 'unknown',
    icon: s ? KIND_ICON[s.kind] ?? 'terminal-window' : (type?.icon as IconName | undefined) ?? 'question',
    title: pane.title ?? id,
    ...(attention ? { attention } : {}),
    lines,
    busy: s?.turn === 'busy',
    asleep: asleepPanes.has(id),
    suspended: suspended.has(id),
    exited: !!s && effectiveStatus(s) === 'exited',
    labels: wornLabels(id).map(l => l.id),
  }
}

/** The queue desks, the system desks and the drawer with their panes (TetherUi.desks.tree). */
function deskTree(): DeskTree {
  const source = (d: DeskInfo, icon?: string) => ({ id: d.id, name: d.name, color: d.color, ...(d.asleep ? { asleep: true } : {}), ...(icon ? { icon } : {}), panes: deskPanes(d.id).map(p => p.id) })
  // An extension may read the tree from its `activate`, or from a reply that lands before the dock is built (`setupDock` runs after an await): no desks yet.
  // The drawer does not exist while the first desk is built either.
  const meta = drawer?.mounted ? desks.drawerDesks.find(d => d.id === drawer.id) : undefined
  return deskTreeOf({
    queue: (desks?.desks ?? []).map(d => source(d)),
    system: (desks?.systemDesks ?? []).map(d => source(d, systemIcons.get(d.id))),
    drawer: meta ? { id: meta.id, name: meta.name, color: meta.color, panes: desks.panesOf(meta.id).map(p => p.id) } : undefined,
    pane: treeFactsOf,
    labels: allLabels(),
  })
}

/** Where the extensions' group goes in a desk pill's menu: before the first of these that is there. */
const DESK_MENU_ANCHORS = ['desk.hibernate', 'desk.close']

function movePaneToDesk(slotId: string, to: string, opts?: { inactive?: boolean }): boolean {
  if (!desks.movePanel(slotId, to, opts)) return false
  refreshSessions(); renderStrip()
  return true
}

/**
 * Moving a pane for an owner (the door): what is typed in it is saved first, nothing comes forward and nothing starts. The
 * mark of having slept with its desk goes, from the panes of its pad too: hibernated stays hibernated, and waking the new
 * desk does not wake it.
 */
async function movePaneQuiet(id: string, from: string, to: string): Promise<PaneMove> {
  /** Why the pane cannot go; asked again after the save, since the person may have changed something meanwhile. */
  const refusal = (): PaneMove | undefined => {
    if (!desks.desk(to) || desks.isSystem(to)) return 'no-desk'
    if (desks.desks.find(d => d.id === to)?.asleep) return 'desk-asleep'
    const pad = framePadOf(id)
    // A frame whose view was never mounted is always a panel pad's (frameOwnerOf), so its panes are another pane's.
    if (pad?.panelId !== undefined || (!findPanel(id) && savedFrameTabs().some(p => p.id === id))) return 'in-pad'
    const at = pad ? pad.deskId : desks.deskOf(id)
    return at === to ? 'already' : at === from ? undefined : 'no-pane'
  }
  const first = refusal()
  if (first) return first
  if (!(await settledContent(id))) return 'unsaved'
  const now = refusal()
  if (now) return now
  const travelers = [id, ...[...framePads].filter(p => p.panelId === id).flatMap(p => p.desk.panels.map(x => x.id))]
  const pad = framePadOf(id)
  const panel = pad?.desk.getPanel(id)
  const keepView = viewKeeper(id)
  let moved = false
  if (pad && panel) {
    const target = scopePad(padScope(pad.padId, to))
    if (target) moved = transferPanel(pad.desk, target.desk, id, { ...desks.paneOptions(panel), ...(target.desk.panels.length ? { inactive: true } : {}) } as AddPanelOptions)
    if (moved) { refreshSessions(); renderStrip() }
  } else moved = movePaneToDesk(id, to, { inactive: desks.desk(to)!.panels.length > 0 })
  if (moved) for (const t of travelers) deskSleptPanes.delete(t)
  keepView()
  scheduleSave()
  return moved ? 'moved' : 'cannot'
}

/**
 * The focused frame and the keyboard as they are before pane `leaving` goes. The function puts them back if its removal gave
 * them to the tab that took its place, once now and once after that tab's own focus (focus-follow.ts: the next frame).
 */
function viewKeeper(leaving: string): () => void {
  const desk = currentDesk()
  const active = desk.activePanel?.id
  const el = document.activeElement
  const restore = (): void => {
    const frame = active !== undefined && active !== leaving ? desk.frameOf(active) : undefined
    if (frame && desk.activeFrame !== frame) desk.focusFrame(frame.id)
    if (el instanceof HTMLElement && el !== document.body && el.isConnected && document.activeElement !== el) el.focus()
  }
  return () => { restore(); requestAnimationFrame(restore) }
}

function moveFrameToDesk(slotId: string, to: string): void {
  const from = desks.deskOf(slotId)
  const frame = desks.frameOf(slotId)
  if (from && frame && desks.moveFrame(from, frame.id, to)) { refreshSessions(); renderStrip() }
}

// ---------- the drawer ----------

/** The Desk new panes go to and the shortcuts act on: the focused pad's frames, else the visible desk (the drawer is one). */
function currentDesk(): Desk {
  return padInFocus()?.desk ?? desks.active
}

/**
 * Where a file opens (the explorer, Ctrl+P, a terminal link, the extensions' openers): the Foco de Mesa — the visible
 * desk's focused frame (the drawer's, when it is the desk on screen) — never a pad, even while a pad has the keyboard.
 */
function fileTargetDesk(): Desk {
  return desks.active
}

/** True while an opener runs for a file (openWithOpeners): `ui.panes.activeId` and a pane opened with no reference then mean the Foco de Mesa. */
let openingFile = false

/** The pad holding the focused frame, while it is on screen. */
function padInFocus(): FramesPad | undefined {
  return focusedPad?.isVisible ? focusedPad : undefined
}

/** A pane lives in one place: a desk (the drawer is one) or a pad's frames. */
function findPanel(slotId: string): IDockviewPanel | undefined {
  return desks.getPanel(slotId) ?? framePadOf(slotId)?.desk.getPanel(slotId)
}

/** What is known of a pane, and whether there is one, in a desk nobody opened yet too (desk-set.ts `waiting`): neither mounts that desk, as `findPanel` does. */
function paneFacts(slotId: string): PaneFacts | undefined { return desks.paneFacts(slotId) ?? framePadOf(slotId)?.desk.getPanel(slotId) }
function hasPane(slotId: string): boolean { return desks.deskOf(slotId) !== undefined || framePadOf(slotId) !== undefined }
function typeOfPane(id: string): PaneType | undefined {
  const live = liveTypeOf(paneTypes, id)
  const pane = live || desks.mountedPanel(id) ? undefined : desks.paneFacts(id)
  return pane ? paneTypes.bySaved({ id, params: pane.params }) : live
}

/**
 * Every tab the toolbar's search finds: any kind of pane, in any place (desks, drawer, live pads), with its title (a
 * slot's as its tab shows it) and the extra text its type offers (a browser's URL, a note's or preview's file).
 */
function searchableTabs(): SearchTab[] {
  const savedPanes = savedFrameTabs()
  const saved = savedPanes.map(p => ({ id: p.id, title: p.title, extra: p.url ?? p.file, savedLabels: p.labels }))
  const live = liveSearchableTabs()
  const ended = endedSearchableTabs(new Set([...live, ...saved].map(t => t.id)))
  return [...live, ...saved, ...ended].map((t: SearchTab & { savedLabels?: string[] | undefined }) => ({ ...t, labels: wornLabels(t.id, t.savedLabels) }))
}

/** Ended sessions with no open pane (not in a desk, the drawer, a pad or a saved frame): listed by the search, never opened. */
function endedSearchableTabs(open: ReadonlySet<string>): SearchTab[] {
  const out: SearchTab[] = []
  for (const s of slots.values()) {
    if (open.has(s.slotId) || sessionStateOf(s) !== 'ended') continue
    out.push({ id: s.slotId, title: endedLabel(s, agentNames.lastSeen(s.slotId)), ended: true, listOnly: true })
  }
  return out
}

/** The panes kept in pad frames whose view was never mounted (only the saved layout knows them). */
function savedFrameTabs(): SavedFramePane[] {
  try { return savedFramePanes(frameSourcesOf(layoutJSON()), hasPane) } catch (err) { console.error('savedFrameTabs', err); return [] }
}

/**
 * A pane that lives in a pad frame never mounted: the frame is mounted (its panes become live) and the pane comes to the
 * front as "Focar guia" brings it (a closed owner is reopened). False when no saved frame names the id.
 */
function revealSavedFramePane(id: string): boolean {
  const pane = savedFrameTabs().find(p => p.id === id)
  if (!pane || !mountFrame(pane.key) || !findPanel(id)) return false
  focusGuide(id)
  return true
}

/**
 * The pad whose saved state names the pane (its scope in "Mover…"), whatever the pad is of: a panel, a desk, or nobody. For a
 * pane that is not live, so one kept in a closed pad that was never mounted.
 */
function savedPadOf(id: string): string | undefined {
  const layout = layoutJSON()
  const ofDesks = deskPadsOf(layout)
  return padHolding(id, [
    ...frameSourcesOf(layout).map(s => ({ scope: padScope(s.padId, s.panelId), state: s.state })),
    ...padRegistry.all().filter(p => p.frames && p.scope !== 'panel').flatMap(p => p.scope === 'desk'
      ? ofDesks.map(d => ({ scope: padScope(p.id, d.id), state: d.pads?.[p.id] }))
      : [{ scope: padScope(p.id, undefined), state: layout.sidebars?.pads[p.id] }]),
  ])
}

/** TetherUi `panes.beginDragOf`: the pane with that id as its own tab would be dragged, or one that is born where it is dropped. */
function beginDragOf(options: AddPanelOptions, ev: DragEvent): boolean {
  const { position: _drop, ...pane } = options // the drop says where
  const id = options.id
  const resolve = (): DraggedPane => {
    let pad: string | undefined
    return draggedPane(id, {
      live: () => !!findPanel(id),
      saved: () => (pad = savedPadOf(id)) !== undefined,
      mount: () => { if (pad !== undefined) scopePad(pad) },
      known: () => paneTypes.all().some(t => t.component === options.component),
    })
  }
  const what = resolve()
  if (what !== 'unborn') return what === 'live' && beginPaneDrag(id, ev)
  beginUnbornDrag({
    options: pane as AddPanelOptions,
    resolve,
    // The quick view may be showing it with no tab: the card closes first, as its "Abrir nesta mesa" does.
    beforeBirth: () => { if (peekCard?.screenId === id) peekCard.close({ restoreFocus: false }) },
  }, ev)
  return true
}

/** A pane dropped on a desk's name: "Mover…" with that desk in focus, or the unborn pane born there, the person staying where she is. */
function dropOnDesk(ask: PaneDropAsk, unborn: UnbornPane | undefined): void {
  const act = dropOnDeskName(unborn ? unborn.resolve() : 'live')
  if (act === 'ask') { void openMove(ask.slotId, undefined, ask.deskId); return }
  const desk = act === 'birth' ? desks.desk(ask.deskId) : undefined
  if (!unborn || !desk) return
  try { desk.bear(unborn) } catch (err) { console.error(`soltar na mesa ${ask.deskId}: a guia ${ask.slotId} não nasceu`, err); return }
  if (ask.deskId === desks.activeDeskId) requestAnimationFrame(() => focusPane(ask.slotId))
  refreshSessions()
  renderStrip()
  scheduleSave()
}

/** Where a pane of an unmounted pad frame is: the pad's title. */
function savedFramePlace(id: string): string | undefined {
  const pane = savedFrameTabs().find(p => p.id === id)
  return pane ? placeOfSaved(pane) : undefined
}

function placeOfSaved(pane: SavedFramePane): string | undefined {
  const owner = frameOwnerOf(pane.key)
  return owner ? padRegistry.get(owner.padId)?.title ?? 'Prancheta' : undefined
}

/** TetherUi `panes.byLabel`: every pane is read only when the text names a label. */
function panesWearing(text: string): LabelledPane[] {
  if (!namesLabel(text, allLabels())) return []
  return panesByLabel(text, searchableTabs()).map(({ tab, label }) => {
    const place = placeOf(tab.id) ?? savedFramePlace(tab.id)
    return { id: tab.id, title: tab.title.trim() || tab.id, ...(place ? { place } : {}), chip: () => labelChip(label), open: () => jumpToTab(tab.id) }
  })
}

/** The search's jump: a live pane is revealed; one in an unmounted pad frame mounts its frame first. */
function jumpToTab(id: string): void {
  if (findPanel(id)) revealPane(id)
  else revealSavedFramePane(id)
}

function liveSearchableTabs(): SearchTab[] {
  return allPanes().map(p => {
    const slot = slots.get(p.id)
    const type = typeOfPane(p.id)
    let extra: string | undefined
    try { extra = type?.searchTextOf?.(p.id) ?? type?.fileOf?.(p.id) } catch (err) { console.error('searchTextOf', err) }
    return { id: p.id, title: slot ? panelTitle(slot) : (p.title ?? ''), extra, ...(slot && sessionStateOf(slot) === 'ended' ? { ended: true as const } : {}) }
  })
}

/** Every pane there is, as what is known of it; none while the dock is not built yet (an extension may ask that early, as in `deskTree`). */
function allPanes(): PaneFacts[] {
  return [...(desks?.panes ?? []), ...[...framePads].flatMap(p => p.desk.panels)]
}

/** The panels of what is mounted: from afar a desk is, once opened. */
function allPanels(): IDockviewPanel[] {
  return [...(desks?.panels ?? []), ...[...framePads].flatMap(p => p.desk.panels)]
}

/** The pad whose frames hold a pane. */
function framePadOf(slotId: string): FramesPad | undefined {
  const home = deskHolding(slotId)
  return home ? padOfDesk.get(home) : undefined
}

/** The live frames of a pad (of a desk, for a desk pad). */
function framePadFor(padId: string, owner: { deskId?: string; panelId?: string }): FramesPad | undefined {
  for (const p of framePads) if (p.padId === padId && p.deskId === owner.deskId && p.panelId === owner.panelId) return p
  return undefined
}

/** A panel pad's target panel's folder (its process, profile or file folder), for the chooser opened there to suggest; none for the other pads. */
function padTargetCwd(pad: { panelId?: string }): string | undefined {
  return pad.panelId ? paneCwdOf(pad.panelId) : undefined
}

/** The view of a `frames: true` pad: a Desk hosted like the drawer's, seeded with an empty pane when it has no state. */
function newFramesPad(host: PadHost): FramesPad {
  return new FramesPad(host, {
    deskHost: pad => deskHost(pad),
    seed: pad => { pad.desk.addPanel(emptyPanelOptions(padTargetCwd(pad) ?? paneCwdOf(currentDesk().activePanel?.id), 'layout', true)) },
    focusPane: id => focusPane(id),
    onCreate: pad => { framePads.add(pad); padOfDesk.set(pad.desk, pad) },
    // A pad closed while it had the keyboard: the keyboard goes back to the desks' active pane (else it falls on <body>,
    // and the keyboard mark would sit on a tab that has no keyboard).
    onHidden: pad => {
      if (focusedPad !== pad) return
      setFocusedPad(undefined)
      requestAnimationFrame(() => {
        const el = document.activeElement
        const lost = !el || el === document.body || pad.element.contains(el)
        const id = currentDesk().activePanel?.id
        if (lost && id) focusPane(id)
      })
    },
    onDispose: pad => { if (focusedPad === pad) setFocusedPad(undefined); framePads.delete(pad); padOfDesk.delete(pad.desk); refreshSessions() },
  }, DOCK_THEME)
}

function inDrawer(slotId: string): boolean {
  const at = drawer !== undefined ? desks.deskOf(slotId) : undefined
  return at !== undefined && desks.isDrawer(at)
}

function removeAnyPanel(panel: IDockviewPanel): void {
  const pad = framePadOf(panel.id)
  if (pad) pad.desk.removePanel(panel)
  else desks.removePanel(panel)
}

function drawerAttention(id: string = drawer.id): DeskAttention {
  return countAttention(desks.panesOf(id).map(p => paneAttention(p.id)))
}

/** Which ⚡ the capsule shows now (drawers-rules.ts stripBolts): the active drawer's, or one per drawer in use. */
function drawerBolts(): ReturnType<typeof stripBolts> {
  const prefs = drawerPrefs.get()
  const inline = prefs.mode === 'inline'
  return stripBolts({
    mode: prefs.mode, defaultId: drawerIdOf(prefs.default), activeId: drawer.id, onScreen: desks.activeDeskId,
    // Emptiness only counts inline (the menu mode shows the active drawer whatever it holds).
    drawers: desks.drawerDesks.map(d => ({ id: d.id, empty: inline && isEmptyDrawer(desks.panesOf(d.id).map(p => p.id)) })),
  })
}

/** The ⚡ buttons drawn now, by the ids they show (rebuilt only when that list changes). */
let boltsKey: string | undefined

/**
 * The capsule's drawers (#drawer-split): the ⚡ (one, or one per drawer in use), each pressed while its drawer is the desk on
 * screen, with its number, the count of its panes and the attention badge of its panes; then the arrow of the drawers' menu.
 */
function renderDrawerButtons(): void {
  if (!drawer?.mounted) return
  const split = $('drawer-split')
  const arrow = $('btn-drawer-menu')
  const bolts = drawerBolts()
  const inline = drawerPrefs.get().mode === 'inline'
  const key = bolts.map(b => b.id).join(' ')
  if (key !== boltsKey) {
    boltsKey = key
    split.querySelectorAll('.drawer-bolt').forEach(el => el.remove())
    bolts.forEach((b, i) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = 'seg gav drawer-bolt'
      el.dataset.drawer = b.id
      el.dataset.dropDesk = b.id
      // The first ⚡ keeps the id the one drawer's button always had.
      if (i === 0) el.id = 'btn-drawer'
      el.setAttribute('aria-pressed', 'false')
      const n = drawerNumberOf(b.id) ?? 1
      const sel = document.createElement('span'); sel.className = 'sel'; sel.textContent = String(n)
      const badge = document.createElement('span'); badge.className = 'cnt desk-badge drawer-badge'; badge.hidden = true
      el.append(icon('lightning'), sel, badge, drawerMoreButton())
      el.style.setProperty('--c', specialDeskTokens().fill)
      split.insertBefore(el, arrow)
    })
  }
  for (const b of bolts) paintDrawerBolt(split.querySelector<HTMLElement>(`.drawer-bolt[data-drawer="${b.id}"]`)!, b.id, b.open, inline && b.id === drawer.id)
}

/** One ⚡: every write skipped when the value is already there (this runs on every daemon state event). */
function paintDrawerBolt(btn: HTMLElement, id: string, open: boolean, tinted: boolean): void {
  const panels = desks.panesOf(id)
  const badge = btn.querySelector<HTMLElement>('.drawer-badge')!
  const att = drawerAttention(id)
  const mark = markWith(att, panels)
  const total = att.done + att.waiting
  // Every write is skipped when the value is already there: this runs on every daemon state event, and a write dirties
  // the layout that the next geometry read (anywhere) then pays for synchronously.
  if (badge.hidden !== (total === 0)) badge.hidden = total === 0
  const badgeClass = `cnt desk-badge drawer-badge ${att.waiting > 0 ? 'waiting' : 'done'}`
  if (badge.className !== badgeClass) badge.className = badgeClass
  if (badge.textContent !== String(total)) badge.textContent = String(total)
  const dot = btn.querySelector('.busy-dot')
  if (mark === 'busy' && !dot) { const el = document.createElement('span'); el.className = 'busy-dot'; el.setAttribute('aria-label', 'em andamento'); btn.append(el) }
  else if (mark !== 'busy' && dot) dot.remove()
  if (btn.getAttribute('aria-pressed') !== String(open)) btn.setAttribute('aria-pressed', String(open))
  const more = btn.querySelector<HTMLElement>('.drawer-more')
  const showMore = open && canConvertDrawer(panels.map(p => p.id))
  if (more && more.hidden === showMore) more.hidden = !showMore
  if (btn.classList.contains('tinted') !== tinted) btn.classList.toggle('tinted', tinted)
  const n = panels.length
  const what = isEmptyDrawer(panels.map(p => p.id)) ? 'vazia' : n === 1 ? '1 painel' : `${n} painéis`
  const waiting = att.waiting > 0 ? ` · ${att.waiting} esperando você` : ''
  const done = att.done > 0 ? ` · ${att.done} terminou` : ''
  const prefs = drawerPrefs.get()
  const num = drawerNumberOf(id) ?? 1
  const keys = [shortcutHint(drawerToggleCommand(num)), ...(prefs.default === num ? [shortcutHint('drawer.toggle')] : [])].filter(Boolean).join(', ')
  const how = open ? 'clique de novo para voltar à mesa em que você estava' : 'uma mesa rápida, compartilhada por todas; o mesmo gesto volta'
  const name = deskName(id)
  const title = `${name}${prefs.default === num ? ' · padrão' : ''}${keys ? ` (${keys})` : ''}: ${what}${waiting}${done}. ${how[0]!.toUpperCase()}${how.slice(1)}; fora de vista, os agentes dela seguem rodando.`
  if (btn.title !== title) btn.title = title
  if (btn.getAttribute('aria-label') !== name) btn.setAttribute('aria-label', name)
}


// ---------- the drawers' menu (the arrow of #drawer-split) ----------
// The four drawers with their name, the star of the default one, their keys (Ctrl+K n, Ctrl+` on the default one, the
// person's own key), renaming and recording the own key in the row itself, and the capsule's mode as a control row. A click
// on a row opens or closes that drawer. Everything is managed here; the settings page and the shortcuts screen show the same.

/** The key table's defaults (shortcuts.ts with no file over them): what a drawer's own key is told apart from. */
function keyDefaults(): Keybinding[] {
  return mergeKeybindings([], new Set(commands.all().map(c => c.id))).bindings
}

/** The extension that writes keybindings.json is on in this window. */
const keysExtensionOn = (): boolean => rendererActivation.active.includes(KEYS_EXTENSION_ID)

/**
 * A drawer's own key, `keys` null removes it: in force now and written to keybindings.json the way the shortcuts screen writes
 * it. A write that fails (the extension off, an error) is told on screen and the table goes back to what it was.
 */
function setDrawerOwnKey(command: string, keys: Chord[] | null, drawerName: string): void {
  const before = [...keyTable().bindings]
  const next = withDrawerKey(before, keyDefaults(), command, keys)
  applyKeybindings(next)
  const ipc = keysExtensionOn() ? uiIpc<{ invoke: { write: (text: string) => { ok: true } | { ok: false; message: string } } }>(KEYS_EXTENSION_ID, window.tether.ext) : undefined
  void writeDrawerKeys(drawerName, formatKeybindingsFile(overridesFor(next)), ipc ? text => ipc.invoke('write', text) : undefined).then(failure => {
    if (!failure) return
    applyKeybindings(before)
    showToast({ text: failure, ms: 8000 })
  })
}

/** The menu's element that keeps a drawer's keys and buttons on the right of its row. */
function drawerRowTrail(id: string, n: number, open: boolean, reopen: () => void): HTMLElement {
  const prefs = drawerPrefs.get()
  const trail = document.createElement('span'); trail.className = 'drawer-trail'
  const button = (cls: string, glyph: IconName, label: string, act: (row: HTMLElement) => void): HTMLButtonElement => {
    const b = document.createElement('button'); b.type = 'button'; b.tabIndex = -1; b.className = `drawer-ib ${cls}`
    b.title = label; b.setAttribute('aria-label', label); b.append(icon(glyph))
    b.addEventListener('mousedown', ev => { ev.preventDefault(); ev.stopPropagation() })
    b.addEventListener('click', ev => { ev.stopPropagation(); const row = b.closest<HTMLElement>('li'); if (row) act(row) })
    return b
  }
  const isDefault = prefs.default === n
  const star = button(`drawer-star${isDefault ? ' on' : ''}`, isDefault ? 'star-fill' : 'star', isDefault ? `Gaveta padrão: ${shortcutHint('drawer.toggle') || 'Ctrl+`'} abre esta` : `Tornar padrão (${shortcutHint('drawer.toggle') || 'Ctrl+`'} abre esta)`, () => { drawerPrefs.setDefault(n); reopen() })
  star.setAttribute('aria-pressed', String(isDefault))
  const command = drawerToggleCommand(n)
  const keyLabels = drawerKeyLabels([shortcutHint(command), isDefault ? shortcutHint('drawer.toggle') : '', ...ownKeysOf(keyTable().bindings, keyDefaults(), command).map(b => keysLabel(b.keys))])
  // With the extension that writes keybindings.json off, the button stays, disabled, and says why.
  const keyEdit = drawerKeyEdit(keysExtensionOn())
  const rename = button('drawer-rename-btn', 'pencil-simple', `Renomear ${deskName(id)}`, row => startDrawerRename(row, n, reopen))
  const edit = button('drawer-key-btn', 'keyboard', `Editar atalho de ${deskName(id)}`, row => { if (!keyEdit.disabled) startDrawerKey(row, n, reopen) })
  if (keyEdit.disabled) {
    edit.setAttribute('aria-disabled', 'true')
    edit.title = keyEdit.hint!
    edit.setAttribute('aria-label', keyEdit.hint!)
  }
  // What varies comes first (the mark, the keys), then the fixed icons: the icons stay in the same columns on every row.
  const fixed: Record<(typeof DRAWER_ROW_ICONS)[number], HTMLElement> = { star, rename, edit }
  const acts = document.createElement('span'); acts.className = 'drawer-acts'
  let k = 0
  for (const part of drawerTrailParts(open, keyLabels.length)) {
    if (part === 'open') { const st = document.createElement('span'); st.className = 'drawer-open'; st.textContent = 'aberta'; trail.append(st) }
    else if (part === 'key') { const kb = document.createElement('kbd'); kb.textContent = keyLabels[k++]!; trail.append(kb) }
    else if (part === 'star') trail.append(star)
    else acts.append(fixed[part])
  }
  trail.append(acts)
  return trail
}

/** The row's label text and trail give way to an editor (a field, a key box) until it is done. */
function rowEditor(row: HTMLElement, editor: HTMLElement): void {
  const text = [...row.childNodes].find(c => c.nodeType === Node.TEXT_NODE)
  if (text) text.replaceWith(editor); else row.append(editor)
  row.querySelector<HTMLElement>('.drawer-trail')?.setAttribute('hidden', '')
  editor.focus()
}

/** Renaming in the row: Enter saves, Esc cancels, leaving the field saves. */
function startDrawerRename(row: HTMLElement, n: number, reopen: () => void): void {
  const input = document.createElement('input')
  input.className = 'drawer-rename ctx-own-keys'
  input.value = drawerPrefs.get().names[n - 1] ?? ''
  input.maxLength = DRAWER_NAME_MAX
  input.setAttribute('aria-label', 'Nome da gaveta')
  let done = false
  const finish = (save: boolean, again: boolean): void => {
    if (done) return
    done = true
    if (save) drawerPrefs.rename(n, input.value)
    if (again) reopen()
  }
  input.addEventListener('click', ev => ev.stopPropagation())
  input.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); finish(true, true) }
    else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false, true) }
  })
  input.addEventListener('blur', () => finish(true, false))
  rowEditor(row, input)
  input.select()
}

/**
 * Recording the drawer's own key in the row: the next combination with Ctrl or Alt. A key of another command is told and
 * taken only on "Usar mesmo assim"; Esc cancels; Backspace or Delete remove the own key (Ctrl+K n stays).
 */
function startDrawerKey(row: HTMLElement, n: number, reopen: () => void): void {
  const command = drawerToggleCommand(n)
  const name = deskName(drawerIdOf(n))
  // .kb-live: the key dispatcher leaves every key to it (main.ts setupUi), as it does for the shortcuts screen's box.
  const box = document.createElement('span'); box.className = 'drawer-keybox kb-live ctx-own-keys'; box.tabIndex = 0
  box.setAttribute('role', 'status')
  const say = (html: string, tone: '' | 'bad' | 'warn' = ''): void => { box.className = `drawer-keybox kb-live ctx-own-keys${tone ? ` ${tone}` : ''}`; box.innerHTML = html }
  say('Pressione a combinação… <small>Esc cancela · Backspace remove</small>')
  box.addEventListener('click', ev => ev.stopPropagation())
  box.addEventListener('keydown', ev => {
    ev.preventDefault(); ev.stopPropagation()
    if (isModifierOnly(ev.code)) return
    if (ev.key === 'Escape') { reopen(); return }
    if ((ev.key === 'Backspace' || ev.key === 'Delete') && !ev.ctrlKey && !ev.altKey) { setDrawerOwnKey(command, null, name); reopen(); return }
    const verdict = judgeDrawerKey(chordOfEvent(ev), keyTable().bindings, command)
    if (verdict.kind === 'needs-modifier') { say(`${escapeHtml(verdict.message)} <small>Esc cancela</small>`, 'bad'); return }
    if (verdict.kind === 'prefix') { say('Ctrl+K é o prefixo dos atalhos de duas teclas. Escolha outra. <small>Esc cancela</small>', 'bad'); return }
    if (verdict.kind === 'ok') { setDrawerOwnKey(command, verdict.keys, name); reopen(); return }
    const titles = verdict.commands.map(c => commands.get(c)?.title ?? c)
    say(`<b>${escapeHtml(keysLabel(verdict.keys))}</b> já é de «${escapeHtml(titles[0]!)}»${titles.length > 1 ? ` e mais ${titles.length - 1}` : ''}. Usar aqui tira dela. `, 'warn')
    const use = document.createElement('button'); use.type = 'button'; use.className = 'drawer-steal'; use.textContent = 'Usar mesmo assim'
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'drawer-cancel'; cancel.textContent = 'Cancelar'
    for (const b of [use, cancel]) b.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation() })
    use.addEventListener('click', e => { e.stopPropagation(); setDrawerOwnKey(command, verdict.keys, name); reopen() })
    cancel.addEventListener('click', e => { e.stopPropagation(); reopen() })
    box.append(use, cancel)
  })
  rowEditor(row, box)
}

/** The drawers' menu while it is open (an edit in it opens it again, closing this one first). */
let drawersMenu: SelectMenu | undefined

/** Opens the drawers' menu under the arrow (again, after an edit in it, with the same row focused). */
function openDrawersMenu(focusNumber?: number): void {
  drawersMenu?.close()
  drawersMenu = undefined
  const arrow = $('btn-drawer-menu')
  const at = arrow.getBoundingClientRect()
  const items: MenuEntry[] = [{ heading: 'Gavetas · 4 fixas' }]
  for (const d of desks.drawerDesks) {
    const n = drawerNumberOf(d.id) ?? 1
    const open = desks.activeDeskId === d.id
    const empty = isEmptyDrawer(desks.panesOf(d.id).map(p => p.id))
    const lead = document.createElement('span'); lead.className = 'drawer-dot'
    lead.style.setProperty('--c', specialDeskTokens().fill)
    items.push({
      id: `drawers.row.${n}`, dynamic: true, icon: 'lightning', lead, label: `${d.name}${empty && !open ? ' · vazia' : ''}`,
      data: { drawer: d.id }, trail: drawerRowTrail(d.id, n, open, () => openDrawersMenu(n)), run: () => toggleTarget(d.id),
    })
  }
  items.push(SEP)
  const mode: MenuControl = {
    kind: 'choice', options: DRAWER_MODES.map((value, i) => ({ value, label: DRAWER_MODE_LABELS[i]! })),
    get: () => drawerPrefs.get().mode, set: value => drawerPrefs.setMode(value as DrawerMode),
  }
  items.push({ id: 'drawers.mode', dynamic: true, icon: 'sliders-horizontal', label: 'Exibir na faixa', control: mode, run: () => stepControl(mode) })
  drawersMenu = showContextMenu(at.left, at.bottom + 4, items, arrow, () => { drawersMenu = undefined })
  if (focusNumber !== undefined) document.querySelector<HTMLElement>(`#ctx-menu li[data-drawer="${drawerIdOf(focusNumber)}"]`)?.focus()
}

/**
 * The drawer to the front (`open`) or back to where the person was before it: the same toggle as the ⚡ and Ctrl+`
 * (toggleTarget). Nothing is stopped either way: the drawer is a desk, and leaving it hides it as any desk is hidden.
 */
function setDrawerOpen(open: boolean): void {
  if (open === drawer.isOpen || !layoutRestored) return
  toggleTarget(drawer.id)
}

/**
 * An empty drawer opens a shell (it is a quick desk: Ctrl+` and you are typing), in the folder of the pane you
 * came from. Without a shell profile or a folder, or if the daemon refuses, the chooser opens instead.
 */
async function quickShell(call?: string): Promise<void> {
  if (quickShellBusy) return
  const ask = await shellInDrawer(call)
  if (ask) await askNewPanel({ ...ask, ...(call !== undefined ? { call } : {}) })
}

/** The shell of an empty drawer; what the chooser starts from, when it has to ask. */
async function shellInDrawer(call: string | undefined): Promise<NewPanelOptions | undefined> {
  quickShellBusy = true
  try {
    if (profiles.length === 0) await loadProfiles()
    const profile = defaultOf(profiles, 'shell')
    const paneCwd = slots.get(drawerFrom ?? '')?.cwd
    const cwd = quickCwd({ ...(paneCwd ? { paneCwd } : {}), ...(profile?.cwd ? { profileCwd: profile.cwd } : {}), habits: await habitsFor() })
    if (!drawer.isOpen || drawer.desk.panels.length > 0) return undefined // left or filled meanwhile
    if (!profile || !cwd) return { kind: 'shell' }
    const reply = await window.tether.request({ t: 'create', kind: 'shell', cwd, start: true, profileId: profile.id, ...gridFields(gridOnDesk(drawer.desk)), ...(call !== undefined ? { call } : {}) })
    if (reply.t === 'error' || !reply.slot) return { kind: 'shell', cwd }
    addPanel(reply.slot, undefined, undefined, 'drawer')
    return undefined
  } finally {
    quickShellBusy = false
    renderDrawerButtons()
  }
}

/** Something up that owns Esc: a dialog, a menu, an editor field. */
/** Acts on the board of a pane's group (the palette's frame commands), in the desk or drawer that holds it. */
function actOnBoardOf(paneId: string, act: BoardAct): void {
  const frame = deskHolding(paneId)?.frameOf(paneId)
  const panel = frame?.dock.getPanel(paneId)
  if (frame && panel) boardAct(frame.dock.id, panel.group.id, act)
}

/** The short line of a collapsed board: what its panes ask for (waiting, done, messages), each once, at most two. */
function boardPeek(ids: readonly string[]): string | undefined {
  const lines: string[] = []
  for (const id of ids) {
    const s = slots.get(id)
    for (const l of attentionLines(s?.attention, seals.messages(id), s?.attentionHeld)) if (!lines.includes(l)) lines.push(l)
    if (lines.length >= 2) break
  }
  return lines.length ? lines.slice(0, 2).join(' · ') : undefined
}

function escBlocked(): boolean {
  return dialogOpen() || manager.open || themeDialog.open
    || document.querySelector(`dialog[open], #ctx-menu, #desk-colors, input.desk-rename, #${NAME_FIELD_INPUT_ID}`) !== null
    || appMenuOpen() || (sessionsMenu?.isOpen() ?? false) || (quickMenu?.isOpen() ?? false)
}

/** The boxes on the screen that a command may have opened to ask the person; the palette and the menus are the person's own. */
function openBoxes(): readonly Element[] {
  return [...document.querySelectorAll(`dialog[open]:not(#palette), #desk-colors, input.desk-rename, #${NAME_FIELD_INPUT_ID}`)]
}

// ---------- the peek card (app/renderer/peek.ts; the rules in peek-rules.ts) ----------
// A live slot that no tab shows opens in a card over everything, its terminal registered in `panels` like a pane's (the
// slot has no other view, so the card's terminal is the one the output, the visibility and the pty size follow).

let peekCard: PeekCard | undefined
/** What the card can make inert: the parts of the window behind it. */
const BEHIND_PEEK = ['toolbar', 'dock', 'sidebar-left', 'sidebar-right', 'pads']
/** The ones the open card made inert (those already inert stay as they were). */
let peekInerted: string[] = []

/**
 * Peek a slot (TetherUi `panes.peek`): a live slot without a tab opens in the card with a terminal of its own; one whose
 * tab is not in view opens in the card with the tab's terminal lent; one whose tab is in view only gets the keyboard.
 */
function peek(slotId: string, from?: HTMLElement): void {
  if (peekCard?.slotId === slotId) { peekCard.open(slotId); return }
  from ??= menuRunOwner
  const tab = findPanel(slotId)
  const route = peekRoute(slots.get(slotId), tab !== undefined, tab ? tabInView(tabPlaceOf(slotId, tab)) : true)
  const lend = route === 'lend' ? panels.get(slotId) : undefined
  if (route === 'reveal' || (route === 'lend' && !lend)) { peekCard?.close(); revealPane(slotId); return }
  if (route === 'lend' || route === 'card') peekCard?.open(slotId, lend, from)
}

/**
 * The quick view of ANY pane (TetherUi `panes.peekPane`): a tab of any type, out of view, comes alive to the card (lendPane)
 * under the same header and over the same foot for every type; a tab in view only gets the keyboard; a type that does not
 * lend shows why, with "Ir até a guia"; an id with no tab but a live slot opens the agent's own card (`peek`, as always).
 * `over` docks the card on that element without a veil (the Regency's conversation); without it the card is modal.
 */
function peekPane(paneId: string, opts: PeekPaneOptions = {}): void {
  if (!peekCard) return
  const tab = findPanel(paneId)
  const route = paneRoute({ hasTab: !!tab, inView: !!tab && tabInView(tabPlaceOf(paneId, tab)), slot: slots.get(paneId), plan: paneLendPlan(liveTypeOf(paneTypes, paneId)), ...(opts.lendVisible ? { lendVisible: true } : {}) })
  if (route === 'none') return
  if (route === 'slot') { peek(paneId, opts.from); return }
  if (route === 'reveal') { peekCard.close({ restoreFocus: false }); revealPane(paneId); return }
  peekCard.openPane(paneId, { ...opts, from: opts.from ?? menuRunOwner })
}

/** What the quick view's header and foot show of a pane now (peek.ts PeekPaneFacts). */
function quickFactsOf(paneId: string): PeekPaneFacts | undefined {
  const facts = treeFactsOf(paneId)
  if (!facts) return undefined
  const s = slots.get(paneId)
  const desk = paneDeskOf(paneId)
  return {
    title: facts.title, typeId: facts.type, agent: !!s && s.kind !== 'shell', place: describePane(paneId)?.place, color: desk && isSpecialDesk(desk.id) ? SPECIAL_DESK_COLOR : desk?.color,
    // The state from the same facts as the desk tree (the Regency's line and filter read them): one state, said alike.
    ...(s ? { slotKind: s.kind } : {}),
    ...(facts.attention ? { attention: facts.attention } : {}), busy: facts.busy === true, exited: facts.exited === true,
    asleep: facts.asleep === true, deskAsleep: desk?.asleep === true, suspended: facts.suspended === true, icon: facts.icon as IconName, emblems: door.emblemsOf(paneId),
  }
}

/** The desk a pane belongs to (its own, the drawer included, a pad's desk or its panel's), with its colour and whether it sleeps. */
/** A drawer or a system desk (the Browser…): discreet, painted in the one special grey, never in a work desk's hue. */
function isSpecialDesk(id: string): boolean {
  return desks.drawerDesks.some(d => d.id === id) || desks.systemDesks.some(d => d.id === id)
}

function paneDeskOf(paneId: string): { id: string; color: string; asleep?: boolean } | undefined {
  const pad = framePadOf(paneId)
  const id = pad ? padOwnerDesk(pad, desks.deskOf.bind(desks)) : desks.deskOf(paneId)
  return id ? desks.desks.find(d => d.id === id) ?? [...desks.systemDesks, ...desks.drawerDesks].find(d => d.id === id) : undefined
}

/** "Despertar" in the quick view: the desk wakes whole, or the pane alone; the answer is the refusal's sentence, or nothing. */
function wakeQuickPane(paneId: string, what: 'desk' | 'pane'): Promise<string | undefined> {
  const said = (a: WakeAnswer): string | undefined => a.ok ? undefined : a.why === 'unconfirmed' ? 'Esta guia precisa da sua escolha (retomar ou começar de novo) na própria guia.' : a.message
  const deskId = paneDeskOf(paneId)?.id
  if (what === 'desk' && deskId && desks.desks.some(d => d.id === deskId && d.asleep)) {
    return new Promise(resolve => {
      let refusal: string | undefined
      wakeDesk(deskId, new Set(), a => { refusal = said(a) }, () => { renderStrip(); resolve(refusal) })
    })
  }
  if (!slots.has(paneId)) return Promise.resolve(undefined)
  return startSlot(paneId).then(said)
}

/** A pane's content went to the card or came back: its tab shows or drops the discreet eye (lentTip in paneTabHost.factsOf). */
function paintPaneEye(paneId: string): void { paneTabs.get(paneId)?.refresh() }

/** The element that owns the context menu whose item is running right now (set around `item.run()`): where a peek the item opens gives the keyboard back. */
let menuRunOwner: HTMLElement | undefined

/** Where a slot's tab is and what is on screen right now (peek-rules.ts tabInView reads it). */
function tabPlaceOf(slotId: string, panel: IDockviewPanel): TabPlace {
  const pad = framePadOf(slotId)
  const placeShown = pad ? pad.isVisible && (!pad.deskId || pad.deskId === desks.activeDeskId)
    : desks.deskOf(slotId) === desks.activeDeskId
  return { placeShown, activeInFrame: panel.group?.activePanel?.id === panel.id }
}

/** `peek.close`: closes what the card shows (a screen over an agent goes back to the agent; else the card closes). */
function closePeek(): void { peekCard?.dismiss() }

/**
 * "Espiar guia…": every tab, grouped by where it lives (a desk, the drawer), with the type's icon and an agent's identity,
 * plus the live agents no tab shows ("Sem guia", the agent's own card); the pick opens in the card (peekPane).
 */
async function pickPeek(): Promise<void> {
  const now = Date.now()
  const items: PickItem<string>[] = []
  for (const panel of allPanes()) {
    const id = panel.id
    const facts = treeFactsOf(id)
    if (!facts) continue
    const s = slots.get(id)
    const group = describePane(id)?.place ?? 'Guias'
    if (s && s.kind !== 'shell') {
      const h = peekHeader(s, now)
      const emblem = emblemOfPanel(id)
      items.push({ value: id, label: facts.title, detail: h.text, group, engine: s.kind, icon: KIND_ICON[s.kind] ?? 'terminal-window', letter: letterOf(facts.title), ...(emblem ? { emblem } : {}), hue: hueOf(id) })
    } else {
      items.push({ value: id, label: facts.title, detail: paneKindLabel(facts.type, false), group, icon: facts.icon })
    }
  }
  for (const s of slots.values()) {
    if (hasPane(s.slotId) || peekRoute(s, false) !== 'card') continue
    const h = peekHeader(s, now)
    const emblem = emblemOfPanel(s.slotId)
    items.push({ value: s.slotId, label: h.title, detail: h.text, group: 'Sem guia', engine: s.kind, icon: KIND_ICON[s.kind] ?? 'terminal-window', letter: letterOf(h.title), ...(emblem ? { emblem } : {}), hue: hueOf(s.slotId) })
  }
  const id = await door.pickList<string>({ title: 'Espiar guia', placeholder: 'Buscar guia…', items, emptyText: 'Nenhuma guia para espiar.' })
  if (id) peekPane(id)
}

/** A menu a view described as data (place-menu.ts MenuSpec) as the context menu's rows. */
function menuEntriesOf(specs: readonly MenuSpec[]): MenuEntry[] {
  return specs.map((s): MenuEntry => {
    if (s === 'sep') return SEP
    if ('heading' in s) return { heading: s.heading }
    const trail = s.trail ? Object.assign(document.createElement('kbd'), { textContent: s.trail }) : undefined
    return {
      id: s.id,
      ...(s.dynamic ? { dynamic: true } : {}),
      icon: s.icon,
      label: s.label,
      run: s.run ?? (() => {}),
      ...(s.danger ? { danger: true } : {}),
      ...(s.checked !== undefined ? { checked: s.checked } : {}),
      ...(s.disabled ? { disabled: true } : {}),
      ...(s.tip ? { tip: s.tip } : {}),
      ...(trail ? { trail } : {}),
      ...(s.children ? { children: menuEntriesOf(s.children) } : {}),
    }
  })
}

/** What the sessions menu and the peek card need to put a tab-less session in a tab: the desks, and the three ways to do it. */
function placeHost(): PlaceHost {
  return {
    desks: () => desks.desks,
    currentDesk: () => desks.activeDeskId,
    openOnDesk: openSlotOnDesk,
    choosePlace: slotId => { openSlot(slotId); void openMove(slotId) },
  }
}

/**
 * "Abrir em outra mesa": the session gets a tab in `deskId` and the person stays where they are (no desk switch, no focus
 * move). The current desk is "Abrir nesta mesa". An ended session is started, as opening always does.
 */
function openSlotOnDesk(slotId: string, deskId: string): void {
  const s = slots.get(slotId)
  if (!s) return
  if (findPanel(slotId)) { revealPane(slotId); return }
  if (deskId === desks.activeDeskId) { openSlot(slotId); return }
  const target = desks.desk(deskId)
  if (!target) return
  if (!offers('pane.open')) { peek(slotId); return }
  target.addPanel(slotPanelOptions(s))
  if (effectiveStatus(s) === 'exited') void startSlot(slotId)
  scheduleSave()
  refreshSessions()
  renderStrip()
}

/**
 * "Reabrir" in the sessions menu: the ended session lives again WITHOUT a tab (it joins "Sem guia") and the peek card opens
 * with it. A session whose conversation the daemon cannot pick by itself (unconfirmed: the person must choose to resume or
 * start over) gets the old way: a tab, where that choice is asked.
 */
async function reviveAndPeek(slotId: string, from?: HTMLElement): Promise<void> {
  await startSlot(slotId)
  const s = slots.get(slotId)
  if (s && isLiveSlot(s)) { peek(slotId, from); return }
  if (startErrors.get(slotId)?.code === 'unconfirmed') openSlot(slotId, false)
}

/** A TerminalPanel outside dockview: an always-active api whose parameters never change; registered where `data` is routed. */
function createPeekPanel(slotId: string): TerminalPanel {
  const panel = new TerminalPanel(host)
  const none = { dispose: () => {} }
  const api = { id: slotId, isActive: true, onDidActiveChange: () => none, onDidParametersChange: () => none }
  panel.init({ params: { slotId }, api, title: undefined } as unknown as GroupPanelPartInitParameters)
  panels.set(slotId, panel)
  return panel
}

/**
 * A system screen (a pane type without a slot: Configurações, Atalhos de teclado, Extensões) in the peek card, ONE instance:
 * a live tab of the type is brought forward instead (the card closes); the one already in the card gets the keyboard; else
 * the type builds one outside dockview, never saved in the layout (what is changed in it is saved as always). Over an agent
 * shown in the card it stacks one level (peek.ts). Returns the screen's pane id (undefined: no such screen type).
 */
function peekScreen(typeId: string, from?: HTMLElement): string | undefined {
  return peekNew(typeId, undefined, from)
}

/**
 * The screen in the card that `peekNew` built from a spec (an id, a title or params): "Abrir nesta mesa" and "Abrir em outra
 * mesa" make the tab from it (same id, same params), not a fresh pane of the type. Replaced by every screen the card builds.
 */
let peekNewPane: { typeId: string; id?: string; title?: string; params?: Record<string, unknown> } | undefined

/**
 * The quick view of a pane of a slot-less type (TetherUi `panes.peekNew`). With `spec.id`, one per id: a tab with that id is
 * lent (peekPane), the one in the card gets the keyboard, else the type builds it with the spec's params outside dockview.
 * Without an id, one per type (a system screen: a live tab of the type is brought forward instead). Never in the layout.
 */
function peekNew(typeId: string, spec?: PeekNewSpec, from?: HTMLElement): string | undefined {
  const type = paneTypes.get(typeId)
  if (!type || type.hasSlot || !peekCard) return undefined
  const id = spec?.id
  if (id !== undefined) {
    if (!id || (type.idPrefix && !id.startsWith(type.idPrefix))) return undefined
    if (findPanel(id)) {
      // A tab with that id is lent; docked with a frame, it can grow, and opens at the size asked for.
      peekPane(id, { from: from ?? menuRunOwner, ...(spec?.over ? { over: spec.over, focus: false, ...(spec.quick ? { quick: spec.quick } : {}) } : {}) })
      if (spec?.over && spec.quick && spec.size && peekCard.paneId === id) peekCard.resize(spec.size)
      return id
    }
    if (peekCard.screenId === id) {
      if (spec?.over && spec.quick && spec.size) peekCard.resize(spec.size)
      if (!spec?.over) requestAnimationFrame(() => type.focus?.(id))
      return id
    }
  } else {
    const tab = allPanes().find(p => typeOfPane(p.id) === type)
    if (tab) { peekCard.close({ restoreFocus: false }); revealPane(tab.id); return tab.id }
    const shown = peekCard.screenType === typeId ? peekCard.screenId : undefined
    if (shown) { requestAnimationFrame(() => type.focus?.(shown)); return shown }
  }
  const options = type.optionsOf({
    id: id ?? `${type.idPrefix}peek-${(peekSeq++).toString(36)}`,
    ...(spec?.title !== undefined ? { title: spec.title } : {}),
    ...(spec?.params !== undefined ? { params: spec.params } : {}),
  })
  peekNewPane = spec && (id !== undefined || spec.title !== undefined || spec.params !== undefined)
    ? { typeId, ...(id !== undefined ? { id } : {}), ...(spec.title !== undefined ? { title: spec.title } : {}), ...(spec.params !== undefined ? { params: spec.params } : {}) }
    : undefined
  const content = type.create()
  const params = options.params ?? {}
  // What it changes in its title and params stays in this api: the card's header, and the tab made from it, keep the spec's.
  const api = standInApi({ id: options.id, title: options.title ?? typeId, params })
  content.init({ params, api, title: options.title } as unknown as GroupPanelPartInitParameters)
  const paneId = options.id
  peekCard.openScreen({
    paneId, typeId, title: options.title ?? typeId, icon: type.icon as IconName, element: content.element, content, own: api,
    focus: () => type.focus?.(paneId),
    dispose: () => content.dispose?.(),
  }, from ?? menuRunOwner, spec?.over, spec?.over && spec.quick ? { frame: spec.quick, ...(spec.size ? { size: spec.size } : {}), ...(spec.onSize ? { onSize: spec.onSize } : {}) } : undefined)
  return paneId
}
let peekSeq = 0

/**
 * A pane put in a desk the person may not be looking at: the visible desk never changes and the keyboard stays where it is
 * (no focusPane). `front` makes it the active tab of its group in that desk; else it is born inactive. The caller saves.
 */
function placeOnDesk(options: AddPanelOptions, deskId: string, front: boolean, where?: { reference?: string; index?: number }): IDockviewPanel | undefined {
  const desk = desks.desk(deskId)
  if (!desk) return undefined
  if (!offers('pane.open')) return openInCard(options)
  const base = front ? options : { ...options, inactive: true }
  // `where`: a tab of the group of `reference` (when that pane is in this desk), at `index`; else the desk's active group.
  const ref = where?.reference && desk.getPanel(where.reference) ? where.reference : undefined
  if (!ref) return desk.addPanel(base)
  return desk.addPanel({ ...base, position: { referencePanel: ref, direction: 'within', ...(where?.index !== undefined ? { index: where.index } : {}) } } as AddPanelOptions, undefined, ref)
}

/** A pane born at `target` of a desk (a split, a frame's edge, a new frame) with that desk's active pane, the screen and the keyboard as they were. */
function placeAside(options: AddPanelOptions, deskId: string, target: Target, reference?: string): IDockviewPanel | undefined {
  const desk = desks.desk(deskId)
  if (!desk) return undefined
  if (!offers('pane.open')) return openInCard(options)
  const restore = viewKeeper(options.id)
  const before = desk.activePanel
  // It has to be active in the group it opens, which shows nothing otherwise; the desk's active pane comes back after it.
  const panel = desk.addPanel(options, target, reference)
  if (before) {
    before.api.setActive()
    const frame = desk.frameOf(before.id)
    if (frame) desk.focusFrame(frame.id)
  }
  restore()
  return panel
}

/** The default desk a link the person follows is born in (`linkDesk`); undefined: placement as always. `from`: the pane the link is in. */
function linkHome({ from, ...act }: Omit<LinkAct, 'onScreen' | 'fromPad'> & { from?: string | undefined }): string | undefined {
  const fromPad = from ? framePadOf(from) !== undefined : padInFocus() !== undefined
  return linkDesk({ ...act, onScreen: desks.activeDeskId, fromPad }, desks.desks)
}

/** A link's pane born in the default desk, as "Abrir em outra mesa" does it: in front there, and the person stays where she is. */
function bornByLink(options: AddPanelOptions, deskId: string): string | undefined {
  const panel = placeOnDesk(options, deskId, true)
  if (panel) scheduleSave()
  return panel?.id
}

/** "Abrir nesta mesa" of a screen: a tab of the active group, as its command opened it before the card (one screen: a live tab is brought forward). */
function openScreenTab(typeId: string, deskId?: string): string | undefined {
  const type = paneTypes.get(typeId)
  if (!type) return undefined
  // A screen peekNew built from a spec becomes the tab of that spec (one per id); a plain screen, one per type.
  const made = peekNewPane?.typeId === typeId ? peekNewPane : undefined
  const live = made?.id !== undefined ? findPanel(made.id) : allPanes().find(p => typeOfPane(p.id) === type)
  if (live) { if (!deskId) revealPane(live.id); return live.id }
  const options = type.optionsOf({
    id: made?.id ?? `${type.idPrefix}${Date.now().toString(36)}`,
    ...(made?.title !== undefined ? { title: made.title } : {}),
    ...(made?.params !== undefined ? { params: made.params } : {}),
  })
  if (deskId && deskId !== desks.activeDeskId) {
    // "Abrir em outra mesa": the tab is born there and the person stays where they are.
    placeOnDesk(options, deskId, true)
    scheduleSave()
    return options.id
  }
  const reference = currentDesk().activePanel?.id
  const panel = addPaneOptions(options, reference && findPanel(reference) ? { level: 'pane', placement: 'within' } : undefined, reference && findPanel(reference) ? reference : undefined)
  scheduleSave()
  requestAnimationFrame(() => focusPane(panel.id))
  return panel.id
}

function peekHost(): PeekHost {
  return {
    ...placeHost(),
    contextMenu: (x, y, specs, opener) => showContextMenu(x, y, menuEntriesOf(specs), opener),
    copyLink: copyPaneLink,
    emblemMenu: (slotId, x, y, back) => { if (findPanel(slotId) || slots.has(slotId)) openEmblemMenu(slotId, x, y, back) },
    hueMenu: (slotId, x, y, back) => { if (slots.has(slotId)) openHueMenu(slotId, x, y, back) },
    renameTab: slotId => { void renamePaneGesture(slotId) },
    slot: id => slots.get(id),
    profileExtensions: profileExtensionsOf,
    createPanel: createPeekPanel,
    releasePanel: (panel, detach) => {
      const id = panel.slotId
      panel.dispose({ detach })
      if (panels.get(id) === panel) panels.delete(id)
    },
    openScreenHere: typeId => { openScreenTab(typeId) },
    screenPlaces: () => ({
      desks: () => desks.desks,
      currentDesk: () => desks.activeDeskId,
      openOnDesk: (typeId, deskId) => { openScreenTab(typeId, deskId) },
      choosePlace: typeId => { const id = openScreenTab(typeId); if (id) void openMove(id) },
    }),
    openHere: slotId => revealPane(slotId),
    goToTab: slotId => revealPane(slotId),
    onLendChange: slotId => { paneTabs.get(slotId)?.refresh() },
    closeHint: () => shortcutHint(PEEK_CLOSE_COMMAND),
    toggleHint: () => shortcutHint('drawer.toggle'),
    lendPane,
    paneFacts: quickFactsOf,
    paneMenu: (paneId, x, y, opener) => showPaneMenu(paneId, x, y, opener, { from: 'manager', goLast: true }),
    goToPane: paneId => revealPane(paneId),
    wakePane: wakeQuickPane,
    focusPane,
    terminalOf: tabTerminal,
    onPaneLendChange: paintPaneEye,
    onOpenChange: (open, modal) => {
      // Docked (the quick view over the Regency): nothing behind changes; only the body's class says a card is up.
      if (!modal) { document.body.classList.toggle('peek-open', open); return }
      if (open) {
        // Menus of the toolbar belong to the window behind: they close, they do not float over the card.
        closeAppMenu()
        sessionsMenu?.setOpen(false)
        closeToolbarPopups()
        peekInerted = BEHIND_PEEK.filter(id => !$(id).hasAttribute('inert'))
        // Inert to keep the keyboard out, still on screen behind the card: its surfaces freeze to a picture (surface-host.ts).
        for (const id of peekInerted) { $(id).setAttribute('inert', ''); $(id).setAttribute('data-inert-onscreen', '') }
      } else {
        for (const id of peekInerted) { $(id).removeAttribute('inert'); $(id).removeAttribute('data-inert-onscreen') }
        peekInerted = []
      }
      document.body.classList.toggle('peek-open', open)
    },
    fallbackFocus: () => { const id = currentDesk().activePanel?.id; if (id) focusPane(id) },
  }
}

/** Esc anywhere but a terminal while the card is open (its header, its buttons): closes the card, never the drawer under it. */
function peekEscapeOutside(ev: KeyboardEvent): void {
  if (ev.defaultPrevented || (ev.target as Element | null)?.closest?.('.xterm')) return
  // One rule: Esc in the card's content (a terminal, or a screen's or pane's list, field or button) never closes the card;
  // docked, an Esc outside the card stays where it is, except on the row that opened it (peek-rules.ts quickEscCloses).
  if (!peekCard?.escClosesAt(ev.target instanceof Node ? ev.target : null)) return
  if (peekEscAction({ blocked: escBlocked(), focus: { in: 'chrome' }, now: performance.now(), lastEsc: undefined }) !== 'close') return
  ev.preventDefault()
  // The large docked card reduces first; any other card closes (quick-card-rules.ts quickEscAction).
  peekCard?.escape(ev.target instanceof Node ? ev.target : null)
}

/** A tab born for the slot the card shows (an agent, the CLI): the card gives way without detaching, the tab attaches. */
function peekYieldsTo(panel: TerminalPanel): TerminalPanel {
  const init = panel.init.bind(panel)
  panel.init = params => {
    const id = String((params.params as { slotId?: unknown }).slotId ?? params.api.id)
    if (peekCard?.slotId === id) peekCard.dropSlot(id, false)
    init(params)
  }
  return panel
}

/**
 * Lends any pane's live content to `host`, a place outside dockview (the quick view's card; pane-shell.ts): the same
 * instance moves, with its state, and the tab shows "sendo espiada" in its place until `giveBack`. The plan comes from the
 * pane's type (pane-loan-rules.ts): by default the whole content moves; a type with `lend`/`takeBack` moves its own part
 * (the terminal: its body, the status bar stays); `peek: 'fresh'` gets a copy built by the type and the tab is left alone
 * (pane-fresh.ts); `peek: 'none'` is refused. `lost` runs if the pane goes away while lent (closed, moved to another desk):
 * its content has left the host then, and nothing comes back. A desk that hibernates keeps its panes mounted, so the loan
 * goes on. The quick view's card (peekPane) and a test hook call it.
 */
function lendPane(paneId: string, host: HTMLElement, lost: () => void): ShellLoan | LendRefusal {
  const shell = paneShells.get(paneId)
  const type = liveTypeOf(paneTypes, paneId)
  const plan = paneLendPlan(type)
  const refusal = lendRefusal(shell?.loanState, plan)
  if (refusal) return refusal
  if (!shell || !type) return 'unknown'
  if (plan === 'fresh') {
    const tab = findPanel(paneId)
    return lendFresh({ source: { id: paneId, title: tab?.api.title, params: tab?.params }, typeId: type.id, create: () => type.create(), host, lost, whenGone: g => shell.whenGone(g) })
  }
  const hooks = plan === 'custom' && type.lend && type.takeBack
    ? { lend: (notice: HTMLElement, gone: () => void) => type.lend!(paneId, notice, gone), takeBack: () => type.takeBack!(paneId) }
    : undefined
  const notice = lentNoticeElement(paneLentNotice(findPanel(paneId)?.api.title ?? paneId))
  // A terminal whose body the peek card holds already refuses (TerminalPanel.lend throws): it counts as lent.
  try { return shell.lend({ typeId: type.id, host, notice, lost, hooks }) ?? 'lent' } catch { return 'lent' }
}

/** The tab's own terminal of a slot (its shell's content), not the peek card's (which is in `panels` while the slot has no tab). */
function tabTerminal(paneId: string): TerminalPanel | undefined {
  const content = paneShells.get(paneId)?.content
  return content instanceof TerminalPanel ? content : undefined
}

// Moving work between the desks and the drawer: a pane (or its whole frame) is removed from one and added to the
// other, the process is never touched (transferPanel / transferFrame in app/renderer/desk.ts).

function afterDrawerMove(): void {
  refreshSessions()
  renderStrip()
  scheduleSave()
}

/**
 * The person takes a pane (or its frame) from `source` to `target`, as transferPanel / transferFrame (desk.ts) do, through
 * guide-exits.ts: what the tab holds goes with it. `then` runs once it is there.
 */
function carryTo(source: Desk | undefined, target: Desk | undefined, slotId: string, whole: 'pane' | 'frame', then: () => void): void {
  if (!source || !target || source === target) return
  const units = (): ReturnType<typeof paneUnit>[] => {
    const panel = source.getPanel(slotId)
    const frame = source.frameOf(slotId)
    if (!panel || !frame) return []
    return whole === 'pane'
      ? [paneUnit(source, slotId, desks.paneOptions(panel), options => { target.addPanel(options) })]
      : [frameUnit(source, frame.id, view => { target.putFrame(view) })]
  }
  void guideExits.carry(units).then(result => { if (result.ok) then() })
}

function movePaneToDrawer(slotId: string): void {
  carryTo(desks.desk(desks.deskOf(slotId) ?? ''), drawer.desk, slotId, 'pane', afterDrawerMove)
}

function moveFrameToDrawer(slotId: string): void {
  carryTo(desks.desk(desks.deskOf(slotId) ?? ''), drawer.desk, slotId, 'frame', afterDrawerMove)
}

/** Drawer `drawerId` holds something it can become a desk with (drawer-convert-rules.ts). */
function drawerConvertible(drawerId: string): boolean {
  return desks.isDrawer(drawerId) && canConvertDrawer(desks.panesOf(drawerId).map(p => p.id))
}

/** "Converter gaveta em mesa": the name first (Esc changes nothing), then the conversion. */
async function convertDrawerGesture(drawerId: string): Promise<void> {
  if (!drawerConvertible(drawerId)) return
  const typed = await askName({ label: CONVERTED_DESK_LABEL, value: CONVERTED_DESK_DEFAULT })
  if (typed === undefined) return
  await convertDrawer(drawerId, convertedDeskName(typed))
}

/**
 * Everything drawer `drawerId` holds becomes a new common desk named `name`, at the end of the queue: the same frames, splits
 * and tabs (guide-exits.ts wholeDeskUnit, through the person's carry, so what a tab holds goes along), and the drawer's desk
 * pads into the new desk's same pads (as closing a desk carries them). Only views move: every slot keeps its process. The new
 * desk comes to the front, which takes the drawer off the screen; the drawer is left empty. Nothing arrived (cancelled,
 * refused): the new desk goes and the drawer keeps everything. `stay`: the person stays where she is. Gives back the new desk's id.
 */
async function convertDrawer(drawerId: string, name: string, stay = false): Promise<string | undefined> {
  const source = desks.desk(drawerId)
  if (!source || !drawerConvertible(drawerId)) return undefined
  const id = desks.create('after', desks.commonDesks.at(-1)?.id, { activate: false, name })
  const target = desks.desk(id)
  if (!target) return undefined
  const places: Array<[Desk, Desk]> = []
  for (const pad of [...framePads].filter(p => p.deskId === drawerId && p.desk.panels.length > 0)) {
    const view = sidebars?.viewOf(pad.padId, id)
    if (view instanceof FramesPad) places.push([pad.desk, view.desk])
  }
  const result = await guideExits.carry(() => [
    ...(source.panels.length > 0 ? [wholeDeskUnit(source, content => { target.fromJSON({ ...content, ...target.meta }) })] : []),
    ...places.flatMap(([from, to]) => deskUnits(from, to)),
  ])
  if (target.panels.length === 0 && !result.ok) {
    desks.remove(id)
    afterDrawerMove()
    return undefined
  }
  if (!stay) { desks.switchTo(id); setFocusedPad(undefined) }
  afterDrawerMove()
  const first = stay ? undefined : target.activePanel?.id
  if (first) requestAnimationFrame(() => focusPane(first))
  // The drawer was a desk with issues: they follow it to the new desk (the issues' own desk act, one per issue), once the layout
  // was handed to main and tetherd answered that it holds the desk map with the new desk.
  void rehomeDrawerIssues({
    tellDesks: () => {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined }
      if (layoutRestored) void saveLayoutNow()
      return door.tellDesks()
    },
    rehome: () => door.daemonFor('issues').request('desk-rehome', { from: drawerId, to: id }),
    log: message => console.warn(message),
    tell: text => { showToast({ text }) },
  })
  return id
}

/** The drawer pill's menu (its ⋯ and its right click): what can be done with that drawer. */
function openDrawerPillMenu(drawerId: string, x: number, y: number, opener?: HTMLElement): void {
  const full = drawerConvertible(drawerId)
  showContextMenu(x, y, [
    { heading: deskName(drawerId) },
    { id: CONVERT_DRAWER_COMMAND, icon: 'cards', label: full ? CONVERT_DRAWER_ROW : `${CONVERT_DRAWER_ROW} · gaveta vazia`, disabled: !full, run: () => { void convertDrawerGesture(drawerId) } },
  ], opener)
}

/**
 * Out of the drawer and into the desk the person came from (the last queue desk on screen); the person goes there and the moved
 * pane gets the keyboard, as leaving the drawer by its toggle does.
 */
function surfaceFromDrawer(slotId: string): void {
  afterDrawerMove()
  revealPane(slotId, false)
}

/** The desk a pane taken out of the drawer goes to: the one the person came from. */
function deskOutOfDrawer(): Desk | undefined {
  return desks.desk(desks.returnDeskId)
}

function movePaneFromDrawer(slotId: string): void {
  carryTo(drawer.desk, deskOutOfDrawer(), slotId, 'pane', () => { surfaceFromDrawer(slotId) })
}

function moveFrameFromDrawer(slotId: string): void {
  carryTo(drawer.desk, deskOutOfDrawer(), slotId, 'frame', () => { surfaceFromDrawer(slotId) })
}

// ---------- "Mover…" (app/renderer/move-dialog.ts draws it, move-rules.ts maps the placement to an op) ----------

/** The Desk of a scope of the dialog: the drawer's, or a desk's. */
/** A pad's scope in "Mover…": `pad:<pad id>` (global) or `pad:<pad id>@<desk or panel id>`, the same as its Desk's meta id. */
function padScope(padId: string, owner: string | undefined): string {
  return `pad:${padId}${owner ? `@${owner}` : ''}`
}

/** Whose view a pad is: the active desk's (desk pad), the focusable panel's (panel pad; none without one), or nobody's (global). */
function padOwner(pad: { id: string; scope: string }): { deskId?: string; panelId?: string } | undefined {
  if (pad.scope === 'desk') return { deskId: desks.activeDeskId }
  if (pad.scope === 'panel') { const panelId = focusablePanelId(); return panelId ? { panelId } : undefined }
  return {}
}

/** The frames pad a scope names, created if it never showed (a fresh pad's seeded empty pane is dropped: a pane is on its way). */
function scopePad(scope: string): FramesPad | undefined {
  if (!scope.startsWith('pad:')) return undefined
  const [padId = '', owner] = scope.slice(4).split('@')
  const isPanel = padRegistry.get(padId)?.scope === 'panel'
  const live = framePadFor(padId, isPanel ? (owner ? { panelId: owner } : {}) : (owner ? { deskId: owner } : {}))
  if (live) return live
  const view = sidebars?.viewOf(padId, owner)
  if (!(view instanceof FramesPad)) return undefined
  for (const p of [...view.desk.panels]) if (empties.has(p.id)) view.desk.removePanel(p)
  return view
}

// ---------- the panel pad's frames (app/renderer/panel-frames.ts; the panel-pad-manager extension draws the manager) ----------

/** A frame's key: `<pad id>@<panel id>` (the keys of SideBarsLayout.pads and .meta). */
function frameKeyOf(padId: string, panelId: string): string {
  return `${padId}@${panelId}`
}

/** The pad and panel a frame key names (only the panel pads with frames have them). */
function frameOwnerOf(key: string): { padId: string; panelId: string } | undefined {
  const at = key.indexOf('@')
  if (at === -1) return undefined
  const padId = key.slice(0, at)
  const panelId = key.slice(at + 1)
  const pad = padRegistry.get(padId)
  if (!pad?.frames || pad.scope !== 'panel' || !panelId) return undefined
  return { padId, panelId }
}

/** Every frame of the panel pads in a layout: one per panel id saved. */
function frameSourcesOf(layout: Layout): FrameSource[] {
  const out: FrameSource[] = []
  const pads = layout.sidebars?.pads ?? {}
  for (const pad of padRegistry.all()) {
    if (!pad.frames || pad.scope !== 'panel') continue
    for (const panelId of panelIdsOfPad(pads, pad.id)) out.push({ key: frameKeyOf(pad.id, panelId), padId: pad.id, panelId, state: pads[frameKeyOf(pad.id, panelId)] })
  }
  return out
}

/** The panels alive now, anywhere in the window: their tab's name and their desk. */
function livePanelMap(): Map<string, { label: string; deskId?: string }> {
  const out = new Map<string, { label: string; deskId?: string }>()
  for (const p of allPanes()) { const deskId = desks.deskOf(p.id); out.set(p.id, { label: p.title ?? p.id, ...(deskId ? { deskId } : {}) }) }
  return out
}

/** What each frame held when its record was last refreshed (its panes and their titles): a change bumps `updatedAt`. */
const frameHashes = new Map<string, string>()

/**
 * The frames' records refreshed from what is live: a frame whose panel lives gets the panel's label and desk, and
 * `updatedAt` moves when its panes changed. A loose frame keeps the record it had. Records of frames that no longer exist go.
 */
function refreshFrameMeta(layout: Layout): Record<string, PanelFrameMeta> {
  const meta = readFrameMeta(sidebars?.meta)
  const live = livePanelMap()
  const sources = frameSourcesOf(layout)
  const now = Date.now()
  for (const s of sources) {
    const hash = JSON.stringify(panesOf(s.state).map(p => [p.id, p.title]))
    const prev = frameHashes.get(s.key)
    frameHashes.set(s.key, hash)
    const l = live.get(s.panelId)
    if (!l) continue // loose: the record stays as the panel left it
    const old = meta[s.key]
    if (!old && !hasContent(s.state)) continue // an empty frame never recorded: nothing to remember yet
    const changed = prev !== undefined && prev !== hash
    meta[s.key] = { ownerLabel: l.label, ...(l.deskId ? { deskId: l.deskId } : {}), updatedAt: changed || !old ? now : old.updatedAt }
  }
  const pruned = pruneMeta(meta, sources.map(s => s.key))
  sidebars?.setMeta(pruned as Record<string, unknown>)
  return pruned
}

/** The map the manager shows, from the live window. */
function frameTree(): PanelFrameTree {
  const layout = layoutJSON()
  const focused = focusablePanelId()
  return buildFrameTree({
    sources: frameSourcesOf(layout), meta: readFrameMeta(layout.sidebars?.meta), desks: desks.desks.map(d => ({ id: d.id, name: d.name })),
    livePanels: livePanelMap(), ...(focused ? { focusedPanel: focused } : {}), activeDeskId: desks.activeDeskId,
  })
}

const framesListeners = new Set<() => void>()
const looseListeners = new Set<(key: string, cause: LooseCause) => void>()
/**
 * Panels the person closed (closePanel, closeSlotless), until the next frames check reads them: their frame becomes
 * loose with cause 'closed' (the extension closes it, with an undo); any other way a panel goes is 'lost'.
 */
const closedByPerson = new Set<string>()
/** The loose frames with content already told (undefined until the first check after the restore, which tells nothing). */
let toldLoose: Set<string> | undefined
let framesTimer: ReturnType<typeof setTimeout> | undefined

function scheduleFramesCheck(): void {
  if (framesTimer) return
  framesTimer = setTimeout(() => { framesTimer = undefined; checkFrames() }, 60)
}

/**
 * After the panes changed: a frame that just became loose is told (the extension shows "O quadro ficou solto"), a loose
 * empty one is removed at once (nothing in it to keep), and the manager's listeners redraw.
 */
function checkFrames(): void {
  if (!layoutRestored || !sidebars) return
  const tree = frameTree()
  const first = toldLoose === undefined
  const fresh = tree.loose.filter(r => !r.empty && !toldLoose?.has(r.key))
  toldLoose = new Set(tree.loose.filter(r => !r.empty).map(r => r.key))
  const empty = tree.loose.filter(r => r.empty).map(r => r.key)
  if (empty.length) { dropFrames(empty); scheduleSave() }
  const cause = (key: string): LooseCause => closedByPerson.has(frameOwnerOf(key)?.panelId ?? '') ? 'closed' : 'lost'
  const told = first ? [] : fresh.map(r => ({ key: r.key, cause: cause(r.key) }))
  closedByPerson.clear()
  for (const t of told) for (const l of [...looseListeners]) { try { l(t.key, t.cause) } catch (err) { console.error('onDidLoose', err) } }
  for (const l of [...framesListeners]) { try { l() } catch (err) { console.error('panelFrames.onDidChange', err) } }
}

/** Removes frames (views, states, records), without anything to undo. */
function dropFrames(keys: readonly string[]): void {
  const meta = { ...readFrameMeta(sidebars?.meta) }
  for (const key of keys) {
    const o = frameOwnerOf(key)
    if (o) sidebars?.dropFrame(o.padId, { panelId: o.panelId })
    delete meta[key]
    frameHashes.delete(key)
  }
  sidebars?.setMeta(meta as Record<string, unknown>)
}

function afterFrames(): void {
  refreshSessions()
  scheduleSave()
  scheduleFramesCheck()
}

/** "Fechar": the frames go; the snapshot (their saved states and records) brings them back. */
function closeFramesLive(keys: readonly string[]): FrameSnapshot {
  const layout = layoutJSON()
  const store = { pads: Object.fromEntries(frameSourcesOf(layout).map(s => [s.key, s.state])), meta: readFrameMeta(layout.sidebars?.meta) }
  const { undo } = closeFrames(store, keys)
  dropFrames(undo.entries.map(e => e.key))
  for (const e of undo.entries) toldLoose?.delete(e.key)
  afterFrames()
  return undo
}

/** "Desfazer": each frame back as it was (a loose one back among the loose ones, not told again). */
function restoreFramesLive(snap: FrameSnapshot): void {
  const meta = { ...readFrameMeta(sidebars?.meta) }
  for (const e of snap.entries) {
    const o = frameOwnerOf(e.key)
    if (!o) continue
    if (e.state === undefined) sidebars?.dropFrame(o.padId, { panelId: o.panelId }); else sidebars?.putFrame(o.padId, { panelId: o.panelId }, e.state)
    if (e.meta) meta[e.key] = e.meta; else delete meta[e.key]
    if (e.state !== undefined && hasContent(e.state)) toldLoose?.add(e.key)
  }
  sidebars?.setMeta(meta as Record<string, unknown>)
  afterFrames()
}

/** The live view of a frame (created when it never showed, without the seeded empty pane). */
function padOfFrameKey(key: string): FramesPad | undefined {
  const o = frameOwnerOf(key)
  if (!o) return undefined
  return framePadFor(o.padId, { panelId: o.panelId }) ?? scopePad(padScope(o.padId, o.panelId))
}

/**
 * Whether a loose frame's panel can come back: its slot still exists in the tetherd (running without a pane, or exited:
 * reopening resumes it, as the closed-slots menu does). A panel that is open is not loose; anything else is gone for good.
 */
function frameRevivable(key: string): { ok: boolean; reason: string } {
  const o = frameOwnerOf(key)
  if (!o) return { ok: false, reason: 'quadro desconhecido' }
  if (findPanel(o.panelId)) return { ok: true, reason: 'painel aberto' }
  const slot = slots.get(o.panelId)
  if (slot && liveTypeOf(paneTypes, o.panelId)?.closedEntry?.(o.panelId)) {
    return { ok: true, reason: effectiveStatus(slot) === 'exited' ? 'sessão encerrada, dá para reabrir' : 'sessão rodando sem guia, dá para trazer de volta' }
  }
  return { ok: false, reason: o.panelId.startsWith('note:') ? 'era uma nota; abra o arquivo de novo' : 'o painel não existe mais' }
}

/** Brings a loose frame's panel back: the pane reopens (the slot resumes) and the frame, keyed by the panel, is its again. */
function reviveFrame(key: string): boolean {
  const o = frameOwnerOf(key)
  if (!o || findPanel(o.panelId)) return false
  const entry = liveTypeOf(paneTypes, o.panelId)?.closedEntry?.(o.panelId)
  if (!entry?.reopen()) return false
  toldLoose?.delete(key)
  afterFrames()
  requestAnimationFrame(() => { sidebars?.render(); sidebars?.open(o.padId) })
  return true
}

/**
 * A frame's view mounted (built from its saved state when it never showed), so the panes it keeps are live panes like
 * any other: found, described, dragged, closed and given their tab's menu. A closed owner's frame stays closed: only
 * its view exists, hidden (the panel pad shows the focused panel's frame). False when the key names no frame.
 */
function mountFrame(key: string): boolean {
  return !!padOfFrameKey(key)
}

/**
 * "Focar guia": a pane of a frame to the front, active and focused. Its owner comes forward with it (a panel pad shows
 * its owner's frame); a closed owner is reopened first (its slot resumes), since only a live panel's frame can be shown.
 * `start: false` shows them without starting a stopped slot (the pane's or its owner's). `shown` runs right after the pane
 * was brought to the front; false (and no `shown`) when it cannot be.
 */
function focusGuide(id: string, opts: { start?: boolean; shown?: () => void } = {}): boolean {
  const show = (): void => { revealPane(id, opts.start); opts.shown?.() }
  const pad = framePadOf(id)
  const owner = pad?.panelId
  if (!pad || !owner || findPanel(owner)) { show(); return true }
  const closed = liveTypeOf(paneTypes, owner)?.closedEntry?.(owner)
  if (!closed) return false
  if (opts.start === false && slots.has(owner)) openSlot(owner, false)
  else if (!closed.reopen()) return false
  toldLoose?.delete(frameKeyOf(pad.padId, owner))
  afterFrames()
  // The reopened panel may take a few frames to be placed; the pane goes to the front once its owner is there.
  let tries = 60
  const wait = (): void => { if (findPanel(owner) || --tries <= 0) show(); else requestAnimationFrame(wait) }
  requestAnimationFrame(wait)
  return true
}

/** "Fechar guia": the pane closes the way its tab's × closes it (a slot's pane asks what to do with the process). */
function closeGuide(id: string): void {
  if (pc) { void closeOnPc(id); return }
  void guideExits.close(id)
}

/** Brings a live frame forward: its panel comes to the front and its pad opens. A loose frame has nowhere to go. */
function showFrame(key: string): void {
  const o = frameOwnerOf(key)
  if (!o || !findPanel(o.panelId)) return
  revealPane(o.panelId)
  sidebars?.render()
  sidebars?.open(o.padId)
}

function scopeDesk(scope: string): Desk | undefined {
  // Every drawer is a scope of its own, by its desk id (the first one's is DRAWER_SCOPE), as is each system desk.
  return scope.startsWith('pad:') ? scopePad(scope)?.desk : desks.desk(scope)
}

function scopeOf(slotId: string): string | undefined {
  const pad = framePadOf(slotId)
  return pad ? padScope(pad.padId, pad.deskId ?? pad.panelId) : desks.deskOf(slotId)
}

/**
 * The frames pads "Mover…" offers: the focusable panel's panel pad (none without one, and none when the pane moved is that
 * panel: a pad never takes its own panel), the current desk's desk pad and the global pad.
 */
function movePads(paneId?: string): { id: string; padId: string; name: string; icon: string; desk: Desk | undefined }[] {
  return padRegistry.all().filter(p => p.frames).flatMap(p => {
    const owner = padOwner(p)
    if (!owner) return []
    if (paneId !== undefined && selfPadRefusal(paneId, { padId: p.id, panelId: owner.panelId, deskId: owner.deskId })) return []
    return [{ id: padScope(p.id, owner.deskId ?? owner.panelId), padId: p.id, name: p.title, icon: p.icon, desk: framePadFor(p.id, owner)?.desk }]
  })
}

/** The destination tree from the live desks, frames and drawer. */
function moveTree(paneId?: string): ScopeModel[] {
  const framesOf = (d: Desk | undefined): { id: string; view: FrameViewJSON }[] =>
    (d?.frameIds ?? []).flatMap(id => { const f = d!.frames.get(id); return f ? [{ id, view: f.dock.toJSON() as unknown as FrameViewJSON }] : [] })
  return buildTree({
    // Every desk the strip shows is a destination, and the strip's drop takes them from this same tree: the drawers (each
    // by its own id), the queue desks and the system desks (the Browser).
    drawer: { name: deskName(DRAWER_SCOPE), frames: framesOf(desks.desk(DRAWER_SCOPE)) },
    moreDrawers: desks.drawerDesks.filter(d => d.id !== DRAWER_SCOPE).map(d => ({ id: d.id, name: d.name, frames: framesOf(desks.desk(d.id)) })),
    pads: (paneId && deskOnly(paneId) ? [] : movePads(paneId)).map(p => ({ id: p.id, name: p.name, icon: p.icon, frames: framesOf(p.desk) })),
    desks: [...desks.systemDesks, ...desks.desks].map(d => ({ id: d.id, name: d.name, color: d.color, frames: framesOf(desks.desk(d.id)) })),
    currentDesk: desks.activeDeskId,
    titleOf: id => findPanel(id)?.api.title,
  })
}

/** "Mover…" for a pane (pane ⋯ menu, right-click, the ≡ menu for the active pane, the drawer's tabs). */
async function openMove(slotId: string, mode?: MoveMode, target?: string): Promise<void> {
  if (dialogOpen()) return
  if (pc) return moveOnPc(slotId)
  const scope = scopeOf(slotId)
  const frame = scope ? scopeDesk(scope)?.frameOf(slotId) : undefined
  if (!scope || !frame) return
  const op = await openMoveDialog({
    scopes: moveTree(slotId),
    source: { slotId, title: findPanel(slotId)?.api.title ?? slotId, scope, frameId: frame.id },
    paneIcon: id => { const kind = slots.get(id)?.kind; return kind ? KIND_ICON[kind] ?? 'terminal-window' : (liveTypeOf(paneTypes, id)?.icon as IconName | undefined) ?? 'question' },
    ...(mode ? { mode } : {}),
    ...(target ? { target } : {}),
  })
  if (op) await runMove(op, slotId)
}

/** Afar: "Mover…" picks the desk (narrow: in the funnel of "Mesas"); the place in it is the PC's to give. */
async function moveOnPc(paneId: string): Promise<void> {
  const from = pcDeskOf(paneId)
  if (from === undefined) return
  const title = `Mover ${findPanel(paneId)?.api.title ?? 'a guia'} para`
  const to = isNarrow() ? await pickDeskInFunnel(funnelHost(), { title, from }) : await pickDeskInList(title, from)
  if (to === undefined) return
  if (!(await settledContent(paneId))) { showToast({ text: 'Esta guia tem algo escrito que ainda não foi salvo: ela fica onde está.' }); return }
  await pc!.act({ act: 'panes.move', deskId: from, paneId, to }, 'A guia não foi movida.')
}

/** The desks a pane of `from` can go to, in one list: the sleeping ones last. */
function pickDeskInList(title: string, from: string): Promise<string | undefined> {
  const items = desks.desks.filter(d => d.id !== from).map((d): PickItem<string> => ({ value: d.id, label: d.name, icon: d.asleep ? 'moon' : 'cards', group: d.asleep ? 'Mesas hibernadas' : 'Mesas' }))
  return door.pickList<string>({ title, placeholder: 'Buscar mesa…', items: items.sort((a, b) => Number(a.icon === 'moon') - Number(b.icon === 'moon')), emptyText: 'Nenhuma outra mesa.' })
}

/**
 * Runs a move the person asked for ("Mover…", a tab dropped on a desk, a pad link). guide-exits.ts takes it: a pane is
 * removed and built again elsewhere (its terminal detaches and attaches again: same slot, process, PID and scrollback),
 * or moved by dockview inside its own frame; a frame is taken (its dockview JSON) and loaded elsewhere. What the tab holds
 * goes with it (capture, then restore); what cannot go is asked about first (pane-leave.ts). A failure puts things back
 * and the person is told there; a refusal of the place is told here. The result is saved as a person's change.
 */
async function runMove(op: MoveOp, slotId: string): Promise<boolean> {
  // A pad holding only blank panes (never opened, or just seeded) gives its place to what arrives: the blank goes once the move is done.
  // The pad is looked up before the move, which is asked and carried in steps: its seeded pane comes back in a microtask in between.
  const into = op.scope.startsWith('pad:') ? scopePad(op.scope) : undefined
  const onlyBlank = !!into && into.desk.panels.every(p => empties.get(p.id)?.blank === true)
  const result = await guideExits.move(op)
  if (result.ok && into && onlyBlank) for (const p of [...into.desk.panels]) if (p.id !== slotId && empties.get(p.id)?.blank === true) into.desk.removePanel(p)
  refreshSessions()
  renderStrip()
  scheduleSave()
  if (!result.ok) {
    if (result.stop?.reason === 'refused' && result.stop.refusal) await askDialog(moveFailedSituation(result.stop.refusal))
    return false
  }
  // Into a pad: it opens on its side bar, so the pane is seen where it went (on any desk, the drawer too).
  const pad = scopePad(op.scope)
  if (pad) sidebars?.open(pad.padId, false)
  // A drawer's scope is its desk id (DRAWER_SCOPE === DRAWER_DESK_ID): in view when it is the desk on screen.
  const visible = op.scope === desks.activeDeskId || !!pad
  if (visible && op.op.startsWith('pane')) { findPanel(slotId)?.api.setActive(); focusPane(slotId) }
  return true
}

/** Custom name of a slot (empty removes it): the daemon stores it in the slot's meta and broadcasts the state. */
async function renameSlot(slotId: string, name: string): Promise<boolean> {
  const reply = await window.tether.request({ t: 'rename-slot', slotId, name })
  if (reply.t === 'error') {
    console.error(`não foi possível renomear o painel ${slotId}: ${reply.message}`)
    if (afar) showToast({ text: `A guia não passou a se chamar "${name}". ${reply.message}` })
    return false
  }
  if (reply.slot) applyState(reply.slot)
  return true
}

/** TetherUi.panes.rename: a slot through the daemon, a pane without a slot by its title; a type with its own rename refuses. */
async function renamePaneTo(id: string, name: string): Promise<boolean> {
  if (slots.has(id)) return renameSlot(id, name.trim())
  if (afar) return false // the title of a pane with no slot is kept in the PC's desks
  const panel = findPanel(id)
  const clean = name.trim()
  if (!panel || !clean || hasOwnRename(liveTypeOf(paneTypes, id), false)) return false
  panel.api.setTitle(clean)
  scheduleSave()
  return true
}

/** A tab out of view is coming forward to be renamed: no pane takes the keyboard until its field opens. */
let renameRevealing = false

/**
 * The rename field on that pane's tab (the menus, F2, TetherUi.panes.startRename). A tab in view opens it at once; one out of
 * view comes forward first ("Focar guia", but starting nothing). False, with the screen as it was, when there is no field to
 * open or showing the tab would close its quick view or wake its desk (renameRoute).
 */
async function startTabRename(id: string): Promise<boolean> {
  const tab = paneTabs.get(id)
  const panel = findPanel(id)
  if (!tab || !panel) return false
  const desk = paneDeskOf(id)
  const route = renameRoute({
    canRename: tab.canRename(),
    inView: tabInView(tabPlaceOf(id, panel)),
    behindCard: !!peekCard?.isOpen && (peekCard.isModal || [peekCard.paneId, peekCard.slotId].includes(id)),
    wakesDesk: desk?.asleep === true && desk.id !== desks.activeDeskId,
  })
  if (route === 'open') return tab.startRename()
  if (route === 'none' || renameRevealing) return false
  renameRevealing = true
  try {
    if (!await new Promise<boolean>(done => { if (!focusGuide(id, { start: false, shown: () => done(true) })) done(false) })) return false
    // The reveal hands the keyboard over on the next frame: asked for after it, this comes last in that frame.
    await new Promise(next => requestAnimationFrame(next))
    const shown = findPanel(id)
    return !!shown && tabInView(tabPlaceOf(id, shown)) && (paneTabs.get(id)?.startRename() ?? false)
  } finally { renameRevealing = false }
}

// ---------- starting slots ----------

/** Sends `start`; a refusal (unconfirmed, already-open, …) stays on the panel until the slot comes up. */
async function startSlot(slotId: string, choice?: 'resume' | 'new'): Promise<WakeAnswer> {
  if (pendingStarts.has(slotId)) return { paneId: slotId, ok: true }
  pendingStarts.add(slotId)
  startErrors.delete(slotId)
  renderSlot(slotId)
  const reply = await window.tether.request({ t: 'start', slotId, ...(choice ? { choice } : {}) })
  pendingStarts.delete(slotId)
  let answer: WakeAnswer = { paneId: slotId, ok: true }
  if (reply.t === 'error') {
    startErrors.set(slotId, { code: reply.code, message: reply.message })
    applySuspend(slotId, suspended.startFailed(slotId))
    answer = { paneId: slotId, ok: false, why: reply.code === 'unconfirmed' ? 'unconfirmed' : 'refused', message: reply.message }
  } else if (reply.slot) applyState(reply.slot)
  renderSlot(slotId)
  return answer
}

/**
 * Starts every open panel whose LEGACY slot (no `want`) is exited and neither hibernated nor suspended (the daemon queues agents
 * beyond 3 at once). A slot with an intent is the daemon's: it relaunched it at boot. Unconfirmed ones wait for the user.
 */
function autoStartPanels(): void {
  for (const panel of allPanels()) {
    const slot = slots.get(panel.id)
    if (appStartsPane(slot, asleepPanes.has(panel.id), suspended.has(panel.id), slot !== undefined && effectiveStatus(slot) === 'exited')) void startSlot(panel.id)
  }
}

/** The slot's intent, as a state brought it, on the pane's marks (slot-want.ts): the daemon's `want` is the source. */
function applyWantMark(slotId: string, mark: WantMark | undefined): void {
  if (mark === 'asleep') {
    applySuspend(slotId, suspended.hibernated(slotId))
    if (!asleepPanes.has(slotId)) { asleepPanes.add(slotId); scheduleSave(); renderSlot(slotId) }
  } else if (mark === 'suspended') {
    if (asleepPanes.delete(slotId)) scheduleSave()
    applySuspend(slotId, suspended.suspend(slotId))
  } else if (mark === 'awake') {
    if (asleepPanes.delete(slotId)) { scheduleSave(); renderSlot(slotId) }
    applySuspend(slotId, suspended.unsuspended(slotId))
  }
}

/** The layout's hibernated/suspended marks reconciled with the slots' intents; a legacy mark goes to the slot once (`set-want`). */
function loadWantMarks(layoutAsleep: readonly string[] | undefined, layoutSuspended: readonly string[] | undefined): void {
  const r = reconcileLayoutWants(slots, layoutAsleep ?? [], layoutSuspended ?? [])
  asleepPanes = r.asleep
  suspended.load([...r.suspended], () => true)
  if (afar) return // the marks of the PC's layout are the PC's to migrate
  for (const m of r.migrate) {
    void window.tether.request({ t: 'set-want', slotId: m.slotId, want: m.want }).then(reply => {
      if (reply.t === 'ok' && reply.slot) applyState(reply.slot)
    })
  }
}

async function onPanelAction(slotId: string, action: PanelAction): Promise<void> {
  switch (action) {
    case 'start': await startSlot(slotId); return
    case 'resume': await startSlot(slotId, 'resume'); return
    case 'new': await startSlot(slotId, 'new'); return
    case 'close': return closePanel(slotId, { ask: false })
    case 'pick-folder': return moveToFolder(slotId)
    case 'give-folder': return giveFolder(slotId)
    case 'sync-passphrase': void commands.run('sync.passphrase', 'menu'); return
  }
}

/** The pane whose folder the person just chose: started once the window is back with its slot (this storage outlives the reload). */
const BORN_KEY = 'tether.waiting-born'

/** A waiting pane gets its folder of this machine: main creates the slot there and reloads the window (sync-runner.ts giveFolder). */
async function giveFolder(slotId: string): Promise<void> {
  if (!waitingOf(slotId) || givingFolder.get(slotId)?.busy) return
  const folder = await window.tether.pickFolder()
  if (!folder || !waitingOf(slotId)) return
  givingFolder.set(slotId, { busy: true })
  renderSlot(slotId)
  sessionStorage.setItem(BORN_KEY, slotId)
  const r = await window.tether.giveWaitingFolder(slotId, folder).catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))
  if (r.ok) return // the window is reloading
  sessionStorage.removeItem(BORN_KEY)
  givingFolder.set(slotId, { error: r.message ?? 'a pasta não pôde ser usada' })
  renderSlot(slotId)
}

/** After the reload: the pane that got its folder comes to the front and starts, whatever the desk that arrived left asleep. */
function startBorn(): void {
  const slotId = sessionStorage.getItem(BORN_KEY)
  sessionStorage.removeItem(BORN_KEY)
  if (!slotId || !slots.has(slotId) || !findPanel(slotId)) return
  revealPane(slotId, false)
  void startSlot(slotId)
}

/** The slot's folder is gone: open a fresh slot of the same kind in a folder the user picks, in the same place of the grid. */
async function moveToFolder(slotId: string): Promise<void> {
  const slot = slots.get(slotId)
  const panel = findPanel(slotId)
  if (!slot || !panel) return
  const folder = await window.tether.pickFolder()
  if (!folder) return
  const reply = await window.tether.request({ t: 'create', kind: slot.kind, cwd: folder, start: true, ...profileOf(slot), ...gridFields(gridBeside(slotId)) })
  if (reply.t === 'error' || !reply.slot) {
    startErrors.set(slotId, { code: reply.t === 'error' ? reply.code : 'bad-request', message: reply.t === 'error' ? reply.message : 'o daemon não devolveu o slot' })
    renderSlot(slotId)
    return
  }
  await noteHabit(desks.deskOf(slotId), folder)
  addPanel(reply.slot, { level: 'pane', placement: 'within' }, slotId)
  removeAnyPanel(panel)
  await window.tether.request({ t: 'forget', slotId })
}

// ---------- daemon events / state ----------

function applyState(slot: SlotState): void {
  const before = slots.get(slot.slotId)
  slots.set(slot.slotId, slot)
  if (!before) paneRequests.paneChanged(slot.slotId)
  if (before && (before.emblem !== slot.emblem || before.hue !== slot.hue)) slotIdentityChanged(slot.slotId)
  agentNames.learn(slot)
  queue.update(slot.slotId, slot.status === 'queued')
  if (slot.status === 'running' || slot.status === 'starting' || slot.status === 'queued') {
    startErrors.delete(slot.slotId)
    // A pane that comes back up is awake, whoever started it. Only a stopped → live change counts: while a hibernation's
    // stop is under way the daemon still reports the slot running (stopping), and that must not wake it.
    if (before && !isLiveSlot(before)) {
      const woke = asleepPanes.delete(slot.slotId)
      const wasDeskSlept = deskSleptPanes.delete(slot.slotId)
      if (woke || wasDeskSlept) scheduleSave()
    }
  }
  applySuspend(slot.slotId, suspended.stateChanged(before, slot))
  applyWantMark(slot.slotId, wantMark(before, slot))
  retitle(slot)
  // Its panel pad's header: the name, or the shell that became an agent.
  sidebars?.repaintPanel(slot.slotId)
  // Every queued pane's position may have moved.
  for (const id of slots.keys()) if (id !== slot.slotId && slots.get(id)?.status === 'queued') panels.get(id)?.render()
  renderSlot(slot.slotId)
  if (peekCard?.slotId === slot.slotId) {
    // A lent terminal goes back to its tab when the session ends: the tab shows the end, never a tab without a terminal.
    if (peekCard.lentSlot === slot.slotId && effectiveStatus(slot) === 'exited') peekCard.dropSlot(slot.slotId)
    else peekCard.render()
  } else if (peekCard?.paneId === slot.slotId) {
    // A slot's pane in the quick view stays there through its states (ended included: the tab shows the end, so does the card).
    peekCard.render()
  }
  refreshSessions()
  refreshSessionsDialog()
  renderStrip()
  if (slot.attention && slot.slotId === watchedPane()) void window.tether.request({ t: 'seen', slotId: slot.slotId })
  recomputeProjects() // the slot's kind or folder may have changed
  notifyAgentPanes()
  door.stateApplied(slot)
}

function onDaemonEvent(ev: DaemonEvent): void {
  switch (ev.t) {
    case 'data':
      perfData(ev.slotId)
      if (PROBE && ev.probe) window.tether.notice({ t: 'probe-result', slotId: ev.slotId, probe: extendProbe(ev.probe) } as unknown as Notice) // renderer-recv stamp
      panels.get(ev.slotId)?.write(ev.data)
      break
    case 'profiles': setProfiles(ev.profiles, undefined); break
    case 'sessions-changed': quickMenu?.onSessionsChanged(); break
    case 'pause': setPause(ev.batch); break
    case 'proc': case 'proc-removed': case 'proc-data': case 'proc-problems': procsStore.onEvent(ev); break
    case 'desks': door.desksEvent(ev.map); if (afar) { afar.desksTold(ev.map); followDesks(); renderStrip() } break // the strip too: an open funnel sees new labels at once
    case 'resized': panels.get(ev.slotId)?.ptyResized(ev.cols, ev.rows); break // only to a screen that observes the slot
    case 'object': door.objectEvent(ev); break
    case 'ext-event': door.extEvent(ev); break
    case 'state': {
      const born = !slots.has(ev.slot.slotId)
      applyState(ev.slot)
      if (born) followDesks() // afar, the pane of a slot told after the desks
      break
    }
    case 'removed': {
      slots.delete(ev.slotId)
      paneRequests.paneChanged(ev.slotId)
      door.slotRemoved(ev.slotId)
      startErrors.delete(ev.slotId)
      if (peekCard?.slotId === ev.slotId) peekCard.dropSlot(ev.slotId)
      const panel = mountedPanelOf(ev.slotId)
      // Afar the desks are the PC's: the pane says its terminal is gone, and leaves when the PC takes it out.
      if (afar) followDesks()
      else if (panel) removeAnyPanel(panel)
      refreshSessions()
      renderStrip()
      notifyAgentPanes()
      break
    }
  }
}

async function refreshSlots(): Promise<void> {
  const reply = await window.tether.request({ t: 'list' })
  if (reply.t === 'error') throw new Error(reply.message)
  slots.clear()
  queue.clear()
  for (const s of reply.slots ?? []) { slots.set(s.slotId, s); agentNames.learn(s); queue.update(s.slotId, s.status === 'queued') }
  slotsListed = true
  door.slotsListed(reply.slots ?? [])
  if (paneFaces.size > 0) repaintStripBars() // a face's header toggle goes by the pane's agent, known now
  // The names of agents that are gone (one request; a daemon that does not know it answers an error, which is just no history).
  void window.tether.request({ t: 'agent-names' }).then((r) => { if (r.t !== 'error') agentNames.merge(r.agentNames) }).catch(() => {})
}

/** Shows or hides a pane's header details; the state is a layout param, saved with the layout. */
/** "Abrir pasta no Explorer": main checks that the folder exists and is a directory; a failure is only logged (a missing folder already shows its own situation). */
function openFolder(slotId: string): void {
  const slot = slots.get(slotId)
  if (!slot) return
  void window.tether.openPath(slot.cwd).then(r => { if (!r.ok) console.warn(`open folder: ${r.message}`) })
}

/** "Copiar pasta": the slot's folder to the clipboard. */
function copyFolder(slotId: string): void {
  const slot = slots.get(slotId)
  if (slot) window.tether.writeClipboard(slot.cwd)
}

function togglePaneDetails(slotId: string): void {
  const panel = findPanel(slotId)
  if (!panel) return
  panel.api.updateParameters(withDetails(panel.params, !detailsOpen(panel.params)))
  scheduleSave()
}

/** The tab of a slot says what the slot is now; a pane not mounted yet takes it when it is (`onDeskMounted`). */
function retitle(slot: SlotState): void {
  const panel = mountedPanelOf(slot.slotId)
  if (!panel) return
  const title = panelTitle(slot)
  if (panel.title !== title) panel.api.setTitle(title)
  updateHint(slot)
}
const mountedPanelOf = (id: string): IDockviewPanel | undefined => desks.mountedPanel(id) ?? framePadOf(id)?.desk.getPanel(id)

/** Keeps the pane's layout hint (kind, folder, profile) in step with the slot, so the next launch paints it before the daemon answers. */
function updateHint(slot: SlotState): void {
  const panel = mountedPanelOf(slot.slotId)
  if (!panel) return
  const params = (panel.params ?? {}) as { slotId?: string; hint?: PaneHint }
  const hint = hintOf(slot)
  if (sameHint(params.hint, hint)) return
  panel.api.updateParameters({ ...params, slotId: slot.slotId, hint })
}

/**
 * Loads <home>/layout.json: a v1 file (one dockview) is migrated to v2 (one desk, one frame, the old JSON as that
 * frame's view) and backed up as layout.v1.bak before the first v2 write. Panes the daemon no longer knows are
 * pruned frame by frame; a frame whose JSON is refused still reopens every pane it named (Desk.loadView).
 */
/**
 * What the tab emblems (tab-emblems.ts) need: who wears what, writing an emblem or a hue, the library in layout.json. An
 * agent's emblem and hue live in its slot (set-slot-identity), so they outlive its tab; a pane with no slot keeps its
 * emblem in its `emblem` param.
 */
const emblemHost: EmblemHost = {
  wearers: () => [
    ...[...slots.values()].map(s => ({ id: s.slotId, emblem: s.emblem })),
    ...allPanes().filter(p => !slots.has(p.id)).map(p => ({ id: p.id, emblem: emblemParam(p.params) })),
  ],
  emblemIdOf: id => emblemIdOf(slots.get(id), paneFacts(id)?.params),
  setEmblem: (id, emblem) => {
    if (slots.has(id)) { setSlotIdentity(id, { emblem: emblem ?? null }); return }
    findPanel(id)?.api.updateParameters({ emblem })
    scheduleSave()
  },
  isAgent: id => slots.has(id),
  chosenHue: id => slots.get(id)?.hue,
  setHue: (id, hue) => setSlotIdentity(id, { hue: hue ?? null }),
  saveLibrary: lib => { layoutFile = { ...layoutFile, emblems: lib }; scheduleSave() },
  changed: id => door.marksChanged(id),
  // A choice menu, not a set of actions to arrange: level `fixo` draws the rows as given (no marks, no strip).
  menu: (x, y, rows, onClose, surface) => { showContextMenu(x, y, rows.map((r): MenuEntry => (r === 'sep' || 'heading' in r ? r : { ...r, icon: r.icon ?? ('' as IconName) })), undefined, onClose, { id: surface, level: 'fixo' }) },
}
// The hue every mark of an agent wears (agent-hue.ts): its slot's chosen one, else the layout's hint before the daemon answers.
bindChosenHue(id => chosenHueOf(slots.get(id), slots.has(id) ? undefined : paneFacts(id)?.params))

/**
 * Writes the agent's emblem and/or hue into its slot (`null` removes one). The local state takes it at once, so the tab and
 * the lists show the pick before the daemon's reply; the reply (or the error, which brings back what the daemon has) settles it.
 */
function setSlotIdentity(slotId: string, change: { emblem?: string | null; hue?: number | null }): void {
  const s = slots.get(slotId)
  if (!s) return
  const next: SlotState = { ...s }
  if (change.emblem !== undefined) { if (change.emblem === null) delete next.emblem; else next.emblem = change.emblem }
  if (change.hue !== undefined) { if (change.hue === null) delete next.hue; else next.hue = change.hue }
  applyState(next)
  // The hint updateHint rewrote is a parameter-only change (isPersonChange ignores it), so the pick asks for the save itself.
  scheduleSave()
  void window.tether.request({ t: 'set-slot-identity', slotId, ...change }).then(reply => {
    if (reply.t === 'error') {
      console.error(`não foi possível gravar a identidade do agente ${slotId}: ${reply.message}`)
      const now = slots.get(slotId)
      if (!now) return
      const back: SlotState = { ...now }
      delete back.emblem; delete back.hue
      applyState({ ...back, ...(s.emblem !== undefined ? { emblem: s.emblem } : {}), ...(s.hue !== undefined ? { hue: s.hue } : {}) })
      return
    }
    if (reply.slot) applyState(reply.slot)
  })
}

/** What the label menu and editor (label-menu.ts) need: the catalog in layout.json, the ids in the slot or in the pane's param. */
bindLabels({
  catalog: () => afar ? (afar.map as { labels?: unknown } | undefined)?.labels : layoutFile.labels, // afar, the PC's comes with its desks
  saveCatalog: labels => { layoutFile = { ...layoutFile, labels }; scheduleSave() },
  paneIds: () => [...slots.keys(), ...allPanes().filter(p => !slots.has(p.id)).map(p => p.id)],
  idsOf: id => labelIdsOf(slots.get(id), paneFacts(id)?.params),
  setIds: (id, labels) => {
    const s = slots.get(id)
    if (!s) { findPanel(id)?.api.updateParameters({ labels }); scheduleSave(); return }
    // As with the emblem: the pick shows before the daemon's reply, and an error brings back what it has.
    applyState({ ...s, labels })
    void window.tether.request({ t: 'set-slot-labels', slotId: id, labels }).then(reply => {
      if (reply.t !== 'error') { if (reply.slot) applyState(reply.slot); return }
      console.error(`não foi possível gravar as etiquetas de ${id}: ${reply.message}`)
      const now = slots.get(id)
      if (now) applyState({ ...now, labels: s.labels ?? [] })
    })
  },
})

/** `agents label` (for-agents): the catalog and the pane's ids, both on disk before it answers, so the daemon reads them. */
async function relabelPane(paneId: string, change: Relabel): Promise<'labeled' | 'no-pane' | 'bad-icon' | 'too-many' | 'cannot'> {
  if (!layoutRestored) return 'cannot'
  const slot = slots.get(paneId)
  const panel = findPanel(paneId)
  if (!slot && !panel) return 'no-pane'
  const known = (name: string): boolean => EMBLEM_ICONS.some(i => i.n === name)
  if (change.icon !== undefined && !known(change.icon)) return 'bad-icon'
  const catalog = readLabels(layoutFile.labels, known)
  // Ids the catalog lost (deleted labels) are dropped here, so they never count against the limit.
  const next = relabel(catalog, shownLabels(catalog, labelIdsOf(slot, panel?.params)).map(l => l.id), change)
  if (next.ids.length > PANE_LABELS_MAX) return 'too-many'
  if (next.created) layoutFile = { ...layoutFile, labels: next.catalog }
  if (slot) {
    const reply = await window.tether.request({ t: 'set-slot-labels', slotId: paneId, labels: next.ids })
    if (reply.t === 'error') return 'cannot'
    if (reply.slot) applyState(reply.slot)
  } else panel!.api.updateParameters({ labels: next.ids })
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined }
  await saveLayoutNow()
  door.layoutSaved()
  return 'labeled'
}

/**
 * Once: the emblem a slot pane kept in its `emblem` param (before the emblem lived in the slot) moves to its slot. The param
 * goes once the daemon took it; a pane whose slot the daemon does not list keeps it untouched (it moves at a later start).
 */
function migrateEmblemParams(): void {
  if (afar) return // the params here are the desk map's, not the PC's layout
  const dropParam = (id: string): void => {
    const p = findPanel(id)
    if (!p || emblemParam(p.params) === undefined) return
    p.api.updateParameters({ emblem: undefined })
    scheduleSave()
  }
  const plan = planEmblemMigration(allPanels().map(p => ({ id: p.id, params: p.params })), id => slots.get(id))
  for (const id of plan.strip) dropParam(id)
  for (const m of plan.moves) {
    void window.tether.request({ t: 'set-slot-identity', slotId: m.slotId, emblem: m.emblem }).then(reply => {
      if (reply.t === 'error') { console.error(`emblema do painel ${m.slotId} não migrou: ${reply.message}`); return }
      if (reply.slot) applyState(reply.slot)
      dropParam(m.slotId)
    })
  }
}

/** What the slots the sync could not create here yet wait for, as main last said. */
let waitingNow = new Map<string, WaitingSlot>()
/** The folder being given to a waiting pane, or why the last one was refused. */
const givingFolder = new Map<string, WaitingState>()
const waitingTipOf = (id: string): string | undefined => { const w = waitingOf(id); return w && waitingTip(w) }
const waitingOf = (id: string): WaitingSlot | undefined => slots.has(id) ? undefined : waitingNow.get(id)

/** The slots the sync could not create here yet; null (nothing is pruned) when main could not tell. */
async function waitingSlots(): Promise<ReadonlySet<string> | null> {
  if (afar) return null // the PC's desks are drawn whole: a pane with no slot here has its stand-in
  const list = await window.tether.waitingSlots().catch(() => null)
  if (list) waitingNow = new Map(list.map(w => [w.slotId, w]))
  return list && new Set(waitingNow.keys())
}

// A cycle may change the reason without reloading the window (the passphrase opened the slot, and its folder is missing).
window.tether.onWaitingSlots(() => {
  if (!daemonIsReady) return
  const before = [...waitingNow.keys()]
  void waitingSlots().then(() => { for (const id of new Set([...before, ...waitingNow.keys()])) if (!slots.has(id)) renderSlot(id) })
})

async function restoreLayout(): Promise<void> {
  const result = await (geometry ?? paintGeometry())
  // Pruning is for display only (planRestore): a pane whose slot the daemon does not list right now is not a
  // change the person made, an empty list prunes nothing, and nothing here writes layout.json.
  const waiting = await waitingSlots()
  const { layout, orphaned } = planRestore(result?.layout ?? null, new Set(slots.keys()), id => paneTypes.isSlotless(id), waiting)
  if (layout) {
    layoutFile = layout
    loadWantMarks(layout.asleepPanes, layout.suspendedPanes)
    // A pane waiting for its slot keeps its hibernation: the slot must be born asleep, like the rest of a desk that arrived.
    for (const id of layout.asleepPanes ?? []) if (waiting?.has(id)) asleepPanes.add(id)
    suspended.loadNoSuspend(layout.noSuspendPanes, id => slots.has(id))
    // The geometry painted at startup had every pane of the file; only when the daemon does not list some is the
    // desk rebuilt from the pruned JSON (the same loss-proof path: grid refused → frames side by side, frame
    // refused → panes one by one). Nothing is attached yet, so the rebuild loses nothing.
    if (orphaned.length) { desks.load(deskSetLayout(layout)); sidebars?.load(layout.sidebars, deskPadsOf(layout)) }
    deskSleptPanes = loadDeskSlept(layout.deskSleptPanes, id => slots.has(id) || !!waiting?.has(id))
    // A v1 file is copied to layout.v1.bak now; layout.json itself stays v1 until the person changes something.
    // A v2 or v3 file is copied to layout.v<n>.bak the same way: an older build reads only its own version.
    if (result?.migrated) await window.tether.backupLayout()
    else if (result?.from === 2) await window.tether.backupLayout(2)
    else if (result?.from === 3) await window.tether.backupLayout(3)
  } else {
    layoutFile = emptyLayout()
    loadWantMarks(undefined, undefined)
  }
  // Only what the person does from here on is saved; a slot missing from the daemon's list is not a change of theirs.
  if (orphaned.length) console.warn('painéis sem slot no tetherd, fora da tela até a próxima ação:', orphaned)
  await discardPendingSave()
  workspaceState = readWorkspace(layoutFile.workspace)
  initEmblems(layoutFile.emblems, emblemHost)
  migrateEmblemParams()
  layoutRestored = true
  door.layoutRestored()
  schedulePlaceNote()
  startSuspendSweep()
  scheduleKeyboardTab()
  recomputeProjects()
  // Panes that predate the hint get it now (saved with the next change the person makes).
  for (const panel of allPanels()) { const s = slots.get(panel.id); if (s) updateHint(s) }
  refreshSessions()
  // The first look at the notes: the loose empty ones left by earlier sessions go; nothing is told.
  scheduleFramesCheck()
  followDesks() // the PC may have told its desks again meanwhile
}

/**
 * Afar: the screen takes what changed in the PC's desks since it drew them (afar-follow.ts). With nothing changed nothing is
 * touched; the first desks to come after none are drawn whole. The keyboard and the desk below stay as they were.
 */
function followDesks(): void {
  if (!afar || !layoutRestored) return
  if (!afar.drawing) {
    if (afar.map) { layoutRestored = false; geometry = undefined; void restoreLayout() }
    return
  }
  const plan = afar.follow()
  if (!plan) return
  const now = afar.layoutNow()
  if (now) desks.refreshWaiting(deskSetLayout(now)) // a desk not opened yet has nothing to touch: it only holds the news
  const el = document.activeElement
  const drafts = new Map<string, unknown>()
  const memories = new Map<string, DeskMemory>()
  applyFollow(plan, {
    front: () => ({ desk: desks.activeDeskId, ...(desks.activePanel ? { pane: desks.activePanel.id } : {}) }),
    goTo: id => desks.switchTo(id),
    remember: id => { const desk = desks.isWaiting(id) ? undefined : desks.desk(id); if (desk) memories.set(id, rememberDesk(desk)) },
    take: (id, back) => {
      const panel = mountedPanelOf(id)
      if (!panel) return
      const work = back ? workOf(liveTypeOf(paneTypes, id)?.work, paneContentOf(id)) : undefined
      if (work) {
        try { const draft = captureWork(work, pendingOf(work)); if (draft) drafts.set(id, draft.value) } catch { console.warn(`a guia ${id} mudou de lugar no computador com algo que não vai junto`) }
      }
      removeAnyPanel(panel)
    },
    setRow: row => desks.setRow(row),
    arrange: (id, frames, optionsOf) => { const desk = desks.isWaiting(id) ? undefined : desks.desk(id); if (desk) arrangeDesk(desk, frames, optionsOf, memories.get(id) ?? rememberDesk(desk)) },
    setTitle: (id, title) => { const panel = mountedPanelOf(id); if (panel && panel.title !== title) panel.api.setTitle(title) },
    setNoSuspend: (id, on) => { if (slots.has(id)) applySuspend(id, suspended.setNoSuspend(id, on)) },
    tell: text => { showToast({ text }) },
  })
  for (const [id, draft] of drafts) if (!restoreWork(workOf(liveTypeOf(paneTypes, id)?.work, paneContentOf(id)), draft)) console.warn(`o rascunho da guia ${id} não voltou`)
  // A pane built now has no hint yet, as after a restore.
  for (const id of plan.built) { const s = slots.get(id); if (s) updateHint(s) }
  goToBorn()
  if (!(el instanceof HTMLElement) || el === document.body) return
  const keep = (): void => { if (el.isConnected) { if (document.activeElement !== el) el.focus() } else if (document.activeElement === document.body) focusActivePane() }
  keep()
  requestAnimationFrame(keep) // after the focus of the tab that took a place (focus-follow.ts)
}

/**
 * Paints the whole geometry from <home>/layout.json at once — desks, frames, panes, tabs, titles, profile
 * pills — without waiting for the daemon or the fonts: each pane shows its loading stage until its terminal
 * is attached. Pruning (panes the daemon no longer knows) waits for the daemon (restoreLayout). Afar there is no file: the
 * PC's desks come from tetherd, so it runs on the connection (restoreLayout), with the slots known.
 */
function paintGeometry(): Promise<ReturnType<typeof migrateLayout>> {
  geometry ??= (afar ? afar.read() : window.tether.loadLayout()).then(raw => {
    const result = migrateLayout(raw)
    if (result && !layoutRestored) asleepPanes = new Set(result.layout.asleepPanes ?? [])
    if (result && !layoutRestored) suspended.load(result.layout.suspendedPanes, id => !asleepPanes.has(id))
    if (result && !layoutRestored) suspended.loadNoSuspend(result.layout.noSuspendPanes, () => true)
    if (result && !layoutRestored) { desks.load(deskSetLayout(result.layout), afar !== undefined); sidebars?.load(result.layout.sidebars, deskPadsOf(result.layout)) }
    if (result && !layoutRestored) deskSleptPanes = loadDeskSlept(result.layout.deskSleptPanes, () => true)
    return result
  }, err => { console.error(afar ? 'as mesas do computador não vieram' : 'layout.json ilegível', err); return null })
  return geometry!
}

/**
 * Drops the save scheduled by layout changes the app made on its own (restore, reconnection), not the person.
 * dockview emits onDidLayoutChange from a microtask, so this waits a macrotask before clearing the timer.
 */
async function discardPendingSave(): Promise<void> {
  await new Promise(r => setTimeout(r, 0))
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined }
}

// ---------- connection ----------

/** The "Sem conexão" card shows only after the failure lasted (boot 4 s, a drop 2 s); see connection-gate.ts. */
const connectionGate = createConnectionGate(visible => { $('overlay').hidden = !visible })

async function onConnection(state: ConnectionState): Promise<void> {
  connection = state
  const conn = $('conn')
  renderConnection()
  if (!state.connected) {
    conn.replaceChildren(icon('plugs'))
    conn.className = 'ib conn off'
    updateNotice?.paintBadge()
    $('overlay-msg').textContent = `${state.error} (${state.pipe})`
    connectionGate.update(false)
    return
  }
  connectionGate.update(true)
  conn.replaceChildren(icon('plugs-connected'))
  conn.className = 'ib conn on'
  updateNotice?.paintBadge()
  quickMenu?.onReconnect() // the daemon may be a newer one: probe the summary again on the next click
  startErrors.clear()
  void syncHabits()
  void procsStore.refresh(layoutRestored)
  void readPause()
  await refreshSlots()
  if (afar && !afar.drawing) { layoutRestored = false; geometry = undefined } // the desks did not come on an earlier connection
  // How many wait for the person is known: on a phone she sees it before the desks, which take the page whole while they mount.
  if (afar && !layoutRestored) { narrow?.refresh(); await painted() }
  if (!layoutRestored) {
    await restoreLayout()
    daemonIsReady = true
    resolveDaemonReady()
    for (const p of panels.values()) p.render()
    for (const t of paneTabs.values()) t.refresh()
  } else {
    // Reconnected (the daemon was restarted): hide panels it no longer knows, re-attach the rest. An empty
    // list is not trusted, and hiding is not a change the person made: the saved layout stays as it was.
    if (afar) { await afar.reread().catch(err => console.error('as mesas do computador não vieram', err)); followDesks() }
    const waiting = await waitingSlots()
    // Afar no pane leaves for want of its slot: it says so, in the place the PC gives it.
    if (!afar) for (const id of orphanedPanels(allPanels().map(p => p.id), new Set(slots.keys()), id => paneTypes.isSlotless(id), waiting)) {
      const panel = findPanel(id)
      if (panel) removeAnyPanel(panel)
    }
    await discardPendingSave()
    for (const p of panels.values()) { p.render(); void p.reattach() }
    recomputeProjects()
    for (const t of paneTabs.values()) t.refresh()
    refreshSessions()
  }
  if (afar) return // only the PC brings processes up on its own
  autoStartPanels()
  startBorn()
}

// ---------- sessions menu (one icon, one menu: sessions without a tab, the polite pause, the ended ones) ----------

/** Hibernated panes (slot ids), saved in the layout: not started on launch until a `start` wakes them. */
let asleepPanes = new Set<string>()
/** Panes put to sleep by their desk's hibernation (layout `deskSleptPanes`): the ones waking the desk resumes. */
let deskSleptPanes = new Set<string>()
/** Panes whose hibernation's stop the daemon has not answered: "Hibernar guia" is not offered (hibernate-rules.ts). */
const hibernations = new HibernationStops()

// ---------- panes suspended to save resources (app/renderer/suspend.ts) ----------

/** Suspended panes (layout `suspendedPanes`): idle agents stopped by the sweep; any use resumes them. */
const suspended = new SuspendBook()
/** When the person last used each pane (key, paste, click, scroll, focus), ms epoch. */
const paneUse = new Map<string, number>()

/** The person used a terminal pane (`TetherUi.panes.onDidUse`): one Set for every extension's listener, O(1) per gesture. */
const paneUseListeners = new Set<(paneId: string, kind: PaneUseKind) => void>()
function paneUsed(slotId: string, kind: PaneUseKind): void {
  for (const l of paneUseListeners) { try { l(slotId, kind) } catch (e) { console.error('panes.onDidUse', e) } }
}
/** Typing, not a terminal's answer: a chunk that starts with ESC (focus reports, cursor reports, arrows) is not, a paste is. */
function isTypingInput(data: string): boolean {
  return data.length > 0 && (!data.startsWith('\x1b') || data.startsWith('\x1b[200~'))
}

/** An extension's `setBanner` is a request of its own, apart from the ones of its `setRequests`. */
const bannerOwner = (ext: string): string => `${ext}#banner`
/** The extensions' faces of terminal panes (`TetherUi.panes.registerFace`), by face id; which one a pane shows lives in its params (`face`). */
const paneFaces = new Map<string, { ext: string; face: PaneFace }>()
if (afar) paneFaces.set(SHELL_FACE, { ext: 'core', face: shellFace })
function registerPaneFace(ext: string, faceId: string, face: PaneFace): { dispose(): void } {
  paneFaces.set(faceId, { ext, face })
  for (const p of panels.values()) p.syncFace()
  repaintStripBars()
  return { dispose() { if (paneFaces.get(faceId)?.face !== face) return; paneFaces.delete(faceId); for (const p of panels.values()) p.syncFace(); repaintStripBars() } }
}
function setPaneFace(paneId: string, faceId: string | undefined): boolean {
  const panel = findPanel(paneId)
  if (!panel || !panels.has(paneId) || afar) return false
  const params = (panel.params ?? {}) as Record<string, unknown>
  if ((params.face ?? undefined) === faceId) return true
  panel.api.updateParameters({ ...params, face: faceId })
  scheduleSave()
  return true
}
/** The header's face toggle of a terminal pane: the first registered face that offers one. */
function paneFaceToggle(paneId: string): ContextMenuItem | undefined {
  if (paneFaces.size === 0 || !panels.has(paneId)) return undefined
  for (const { face } of paneFaces.values()) {
    try { const row = face.toggle?.(paneId); if (row) return row } catch (e) { console.error('panes.registerFace toggle', e) }
  }
  return undefined
}
function paneFaceOf(paneId: string): string | undefined {
  if (!panels.has(paneId)) return undefined
  if (afar) return faceAfar(paneId, paneFaces)
  const f = (paneFacts(paneId)?.params as Record<string, unknown> | undefined)?.face
  return typeof f === 'string' ? f : undefined
}
/** The extensions' feet of terminal panes (`TetherUi.panes.setFoot`). */
const paneFeet = new PaneFeet({
  hasTerminal: id => panels.has(id) && findPanel(id) !== undefined,
  changed: id => panels.get(id)?.syncFoot(),
})
const appStart = Date.now()
let suspendSettings: SuspendSettings = DEFAULT_SUSPEND
let suspendTimer: ReturnType<typeof setInterval> | undefined

/** Does what the suspension asked: saves the layout, resumes the slot, writes the person's held input. */
function applySuspend(slotId: string, o: SuspendOutcome): void {
  if (o.changed) { scheduleSave(); renderSlot(slotId) }
  // Afar a pane is also marked by what the PC tells: only the person's own "Retomar" starts it there.
  if (o.resume && !afar) { renderSlot(slotId); void startSlot(slotId) }
  if (o.flush) window.tether.notice({ t: 'input', slotId, data: o.flush })
}

/** "Não suspender" on or off for an agent pane; marking a suspended pane resumes it. */
function setNoSuspend(slotId: string, on: boolean): void {
  const s = slots.get(slotId)
  if (!s || s.kind === 'shell') return
  applySuspend(slotId, suspended.setNoSuspend(slotId, on))
}

/** The person's input to a pane: true when it is held (the pane is suspended or resuming) and goes once the agent is up. */
function suspendInput(slotId: string, data: string): boolean {
  paneUse.set(slotId, Date.now())
  const o = suspended.userInput(slotId, data)
  applySuspend(slotId, o)
  return o.held
}

/** A click or a scroll in the pane's terminal: counts as use and resumes a suspended pane. */
function suspendUse(slotId: string): void {
  paneUse.set(slotId, Date.now())
  applySuspend(slotId, suspended.use(slotId))
}

/** The panes that count as focused: the active desk's active pane and the pane that has the keyboard. */
function focusedPaneIds(): Set<string> {
  const ids = new Set<string>()
  const active = focusablePanelId()
  if (active) ids.add(active)
  const keyboard = (document.activeElement as Element | null)?.closest?.('.panel')?.getAttribute('data-slot-id')
  if (keyboard) ids.add(keyboard)
  // A tab's terminal lent to the peek card is on screen in the person's hands (outside its `.panel` meanwhile).
  const lent = peekCard?.lentSlot ?? peekCard?.lentPane
  if (lent) ids.add(lent)
  return ids
}

/**
 * Suspends panes now: the map says "suspended" before the processes stop, so whatever needs a pane from now on resumes it.
 * Shared by the sweep and the manual suspension, so the state, the seal and the resume are the same.
 */
async function suspendNowPanes(ids: string[]): Promise<void> {
  for (const id of ids) suspended.suspendNow(id)
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined }
  await saveLayoutNow()
  door.layoutSaved()
  await Promise.all(ids.map(id => window.tether.request({ t: 'stop', slotId: id, why: 'suspend' })))
  for (const id of ids) renderSlot(id)
  refreshSessions()
}

/**
 * "Suspender guia" by hand, the alternative to hibernating: the pane stays in place and comes back on use. A mid-turn agent is
 * only stopped after the person confirms (`ask: false`: an owner asked through the door and decided).
 */
async function suspendPane(slotId: string, ask = true): Promise<void> {
  const s = slots.get(slotId)
  if (!s || !canSuspendNow(s, asleepPanes.has(slotId), suspended.has(slotId), suspended.isNoSuspend(slotId))) return
  if (ask && isBusyTurn(s) && (await askDialog(suspendSituation(`da guia "${panelTitle(s)}"`, [s]))).choice !== 'suspend') return
  if (pc) { const deskId = pcDeskOf(slotId); if (deskId !== undefined) await pc.act({ act: 'panes.suspend', deskId, paneId: slotId }, 'A guia não foi suspensa.'); return }
  const now = slots.get(slotId)
  if (!now || !canSuspendNow(now, asleepPanes.has(slotId), suspended.has(slotId), suspended.isNoSuspend(slotId))) return // changed while the dialog was open
  await suspendNowPanes([slotId])
}

/** ONE sweep for every pane: suspends the idle agents nobody uses (never a timer per pane: dozens of agents must scale). */
async function sweepIdlePanes(): Promise<void> {
  // FIXME: automatic suspension is off for now, see AUTO_SUSPEND_OFF in suspend.ts.
  if (AUTO_SUSPEND_OFF) return
  if (!layoutRestored || !suspendSettings.enabled) return
  const now = Date.now()
  const focused = focusedPaneIds()
  for (const id of focused) paneUse.set(id, now) // time with the focus is time in use
  const candidates: SuspendCandidate[] = []
  for (const panel of allPanels()) {
    const slot = slots.get(panel.id)
    if (!slot) continue
    candidates.push({ slot, lastUse: paneUse.get(panel.id), focused: focused.has(panel.id), asleep: asleepPanes.has(panel.id), suspended: suspended.has(panel.id), noSuspend: suspended.isNoSuspend(panel.id) })
  }
  const ids = sweepSuspend(candidates, suspendSettings, now, appStart)
  if (ids.length > 0) await suspendNowPanes(ids)
}

async function readSuspendSettings(): Promise<void> {
  try {
    const list = await window.tether.settingsList()
    suspendSettings = normalizeSuspend(key => list.entries.find(e => e.key === key)?.value)
  } catch (e) {
    console.warn(`configurações de suspensão ilegíveis: ${(e as Error).message}`)
  }
}

/** Reads the settings, follows their changes and starts the single sweep (once). */
function startSuspendSweep(): void {
  if (suspendTimer || afar) return // one screen sweeps: the PC's
  void readSuspendSettings()
  window.tether.onSettingsChanged(keys => { if (keys.some(k => k === 'performance' || k.startsWith('performance.suspend'))) void readSuspendSettings() })
  suspendTimer = setInterval(() => { void sweepIdlePanes() }, SUSPEND_SWEEP_MS)
}

let pauseBatch: PauseBatch | null = null
/** Who follows the pause while open (the phone's "Parar agentes"). */
const pauseListeners = new Set<() => void>()

/**
 * The pause is the tetherd's (it keeps it in pause.json across restarts): the window asks for it at each connection and follows its
 * `pause` event, so a reopened app shows it paused. The screen never keeps it on its own.
 */
async function readPause(): Promise<void> {
  const r = await window.tether.request({ t: 'pause-get' })
  if (r.t !== 'error') setPause((r as { pause?: PauseBatch | null }).pause ?? null)
}

function setPause(batch: PauseBatch | null): void {
  pauseBatch = batch && batch.state !== 'closed' ? batch : null
  refreshSessions()
  refreshSessionsDialog()
  quickMenu?.onPauseChanged()
  paintPauseBand()
  for (const t of paneTabs.values()) t.refresh()
  for (const fn of [...pauseListeners]) fn()
}

/** The band at the top of the window while a pause is on: what it holds, "Retomar" and "Ver quem parou". */
function paintPauseBand(): void {
  const band = $('pause-band')
  const view = pauseBand(pauseBatch)
  band.hidden = view === undefined
  document.body.classList.toggle('tether-paused', view !== undefined)
  if (!view) { band.replaceChildren(); return }
  const words = document.createElement('div')
  words.className = 'pb-words'
  const title = document.createElement('strong')
  title.textContent = view.title
  const text = document.createElement('span')
  text.textContent = view.text
  words.append(title, text)
  const resume = document.createElement('button')
  resume.type = 'button'
  resume.className = 'pb-resume'
  resume.textContent = 'Retomar'
  resume.disabled = view.busy
  resume.title = view.act === 'resume' ? 'Retomar as guias que pararam' : 'Encerrar a pausa: as guias voltam a receber'
  resume.addEventListener('click', () => {
    resume.disabled = true
    void window.tether.request({ t: view.act === 'resume' ? 'pause-resume' : 'pause-cancel' }).then(r => {
      if (r.t === 'error') { resume.disabled = false; console.warn(`tether: retomar recusado (${r.message})`) }
    })
  })
  const who = document.createElement('button')
  who.type = 'button'
  who.className = 'pb-who'
  who.textContent = 'Ver quem parou'
  who.addEventListener('click', () => openPauseDialog())
  const mark = document.createElement('span')
  mark.className = 'pb-icon'
  mark.append(icon('pause-circle'))
  band.replaceChildren(mark, words, resume, who)
}
/** The background processes (tether proc): the core keeps the list, the processes extension draws it (TetherUi.procs). */
const procsStore = new ProcsStore(body => window.tether.request(body))
let sessionsMenu: SessionsMenu | undefined
/** The Sessões button's menu: reads the daemon's summary (the old menu above stays for the palette and the pause flow). */
let quickMenu: QuickMenu | undefined

/** What extensions say makes a session worth keeping (TetherUi.sessions.hold). */
const sessionHolds = new Set<(slotId: string) => string | undefined>()
/** "dono de 2 mesas e 1 guia, membro de 1 canal": the extensions' words for a slot, joined; undefined when none holds it. */
function sessionHeldOf(slotId: string): string | undefined {
  const words: string[] = []
  for (const p of sessionHolds) { try { const w = p(slotId); if (w) words.push(w) } catch (err) { console.error('sessions.hold', err) } }
  return words.length > 0 ? words.join(', ') : undefined
}

/** Re-renders the Sessões menu and its icon (counter, tooltip, glyph). Safe before the menu exists. */
function refreshSessions(): void {
  sessionsMenu?.refresh()
  notifyClosedSessions()
}

// "Fechadas" for a manager: no timer, no scan of its own. It is heard from refreshSessions (every slot change), and the
// listeners fire only when the ids or their order changed.
const closedListeners = new Set<() => void>()
let closedSeen = ''
function closedSessions(limit?: number): readonly ClosedSession[] {
  return closedSessionsOf(slots.values(), hasPane, limit)
}
function notifyClosedSessions(): void {
  if (closedListeners.size === 0) return
  const now = closedSignature(closedSessions())
  if (now === closedSeen) return
  closedSeen = now
  for (const l of [...closedListeners]) { try { l() } catch (err) { console.error('sessions.onDidChange', err) } }
}

/** Reopens an ended session with no tab on a queue desk, without switching to it. False when it is not such a session or the desk is unknown. */
function reopenEndedOnDesk(slotId: string, deskId: string): boolean {
  const s = slots.get(slotId)
  if (!s || turnState(s) !== 'ended' || findPanel(slotId) || !desks.desk(deskId)) return false
  openSlotOnDesk(slotId, deskId)
  return true
}

/** The same on a new desk (after the last one, not activated). Returns the new desk's id, or undefined when nothing was reopened. */
function reopenClosedInNewDesk(slotId: string): string | undefined {
  const s = slots.get(slotId)
  if (!s || turnState(s) !== 'ended' || findPanel(slotId)) return undefined
  const created = desks.create('after', desks.desks.at(-1)?.id, { activate: false })
  openSlotOnDesk(slotId, created)
  return created
}

/** "Esquecer": the tetherd forgets an ended session with no tab. Resolves with the refusal's text, or undefined when done. */
async function forgetClosed(slotId: string): Promise<string | undefined> {
  const s = slots.get(slotId)
  if (!s || turnState(s) !== 'ended' || findPanel(slotId)) return 'A sessão não está encerrada ou ainda tem guia.'
  const reply = await window.tether.request({ t: 'forget', slotId })
  return reply.t === 'error' ? reply.message : undefined
}

function setupSessionsMenu(): void {
  sessionsMenu = createSessionsMenu({
    slots: () => slots.values(),
    profileExtensions: profileExtensionsOf,
    hasTab: hasPane,
    batch: () => pauseBatch,
    titleOf: slotId => { const s = slots.get(slotId); return s ? panelTitle(s) : undefined },
    rename: (slotId, name) => { void renameSlot(slotId, name) },
    openSlot,
    ...placeHost(),
    // The panel hides itself on Espiar: the keyboard goes back to the sessions button of the bar, not to a row that is gone.
    peekSlot: id => peek(id, $('btn-sessions')),
    reviveAndPeek: id => reviveAndPeek(id, $('btn-sessions')),
    contextMenu: (x, y, specs, opener) => showContextMenu(x, y, menuEntriesOf(specs), opener),
    request: async body => { const r = await window.tether.request(body); return r.t === 'error' ? r.message : undefined },
    confirmBulkClose: async names => (await askDialog(bulkCloseSituation(names))).choice === 'close',
    heldOf: sessionHeldOf,
    confirmStopHeld: async (name, held) => (await askDialog(stopHeldSituation(name, held))).choice === 'close',
    confirmForgetAll: async count => (await askDialog(forgetEndedSituation(count))).choice === 'forget',
    openFollow: openPauseDialog,
    dialogOpen,
  })
  sessionsMenu.refresh()
  quickMenu = createQuickMenu({
    request: body => window.tether.request(body),
    openSlot: slotId => openSlot(slotId, true, true),
    peekSlot: id => peek(id, $('btn-sessions')),
    openFollow: openPauseDialog,
    openPause: openPauseDialog,
    slotOf: id => slots.get(id),
    profileExtensions: profileExtensionsOf,
    pause: () => pauseBatch,
    titleOf: id => { const s = slots.get(id); return s ? panelTitle(s) : undefined },
    placeOf: id => placeOf(id),
  })
}

/** The "Sessões" popup ("Acompanhar…" in the menu, or the palette): everything running, the pause, the resume. */
function openPauseDialog(): void {
  sessionsMenu?.setOpen(false)
  openSessionsDialog({
    slots: () => slots.values(),
    batch: () => pauseBatch,
    hasTab: hasPane,
    placeOf,
    titleOf: slotId => { const s = slots.get(slotId); return s ? panelTitle(s) : undefined },
    request: async body => { const r = await window.tether.request(body); return r.t === 'error' ? r.message : undefined },
    openSlot: slotId => openSlot(slotId, true, true),
    profileExtensions: profileExtensionsOf,
  })
}

/** A profile's extensions, by id (the agent rows' computer-use seal): an index rebuilt when the profile list is replaced. */
let profileIndex: { of: Profile[]; byId: Map<string, Profile> } | undefined
function profileExtensionsOf(profileId: string): Record<string, unknown> | undefined {
  if (profileIndex?.of !== profiles) profileIndex = { of: profiles, byId: new Map(profiles.map(p => [p.id, p])) }
  return profileIndex.byId.get(profileId)?.extensions
}

/** Where a session's tab is ("Mesa 1", "Gaveta", a pad's title), or undefined when it has none. */
function placeOf(slotId: string): string | undefined {
  if (!hasPane(slotId)) return undefined
  const pad = framePadOf(slotId)
  return inDrawer(slotId) ? deskName(desks.deskOf(slotId)!) : pad ? padRegistry.get(pad.padId)?.title ?? 'Prancheta' : deskName(desks.deskOf(slotId) ?? desks.activeDeskId)
}

/** Opens a panel for a slot the daemon knows; an exited slot is started (an unconfirmed one shows the choice). */
function openSlot(slotId: string, start = true, back = false): void {
  const s = slots.get(slotId)
  if (!s) return
  // A pane of a pad: its desk (for a desk pad) comes forward and the pad opens on its side bar.
  const pad = framePadOf(slotId)
  if (pad) {
    if (pad.deskId && pad.deskId !== desks.activeDeskId) desks.switchTo(pad.deskId)
    // A panel pad shows its own panel's pane: that panel takes the Foco de Mesa first.
    if (pad.panelId && pad.panelId !== focusablePanelId()) {
      const ownerDesk = desks.deskOf(pad.panelId)
      if (ownerDesk && ownerDesk !== desks.activeDeskId) desks.switchTo(ownerDesk)
      desks.getPanel(pad.panelId)?.api.setActive()
      sidebars?.render()
    }
    sidebars?.open(pad.padId, false)
    if (start && effectiveStatus(s) === 'exited') void startSlot(s.slotId)
    pad.desk.getPanel(slotId)?.api.setActive()
    setFocusedPad(pad)
    requestAnimationFrame(() => focusPane(slotId))
    return
  }
  setFocusedPad(undefined)
  const deskId = desks.deskOf(slotId)
  if (deskId && deskId !== desks.activeDeskId) desks.switchTo(deskId)
  const panel = desks.getPanel(slotId) ?? (back ? reopenBackPanel(slotId, s) : addPanel(s))
  if (start && effectiveStatus(s) === 'exited') void startSlot(s.slotId)
  panel.api.setActive()
}

/** A slot's pane that comes back to the desk it left (see `reopenBack`); the pane is born there and the person goes there. */
function reopenBackPanel(slotId: string, s: SlotState): IDockviewPanel {
  const from = closedFrom.get(slotId)
  const was = returning
  returning = from ? { from } : {}
  try { return addPanel(s) } finally { returning = was }
}

/**
 * A pane to the front and focused, wherever it lives — any desk, the drawer, a pad (of a desk or global): a slot's pane
 * through openSlot (which also restarts an ended agent), any other the same way: its place opens, its tab is activated.
 */
function revealPane(id: string, start = true): void {
  // The pane in the quick view goes back to its tab first: what comes forward is the tab whole.
  if (peekCard?.paneId === id) peekCard.close({ restoreFocus: false })
  if (slots.has(id)) { openSlot(id, start); requestAnimationFrame(() => focusPane(id)); return }
  const panel = findPanel(id)
  if (!panel) return
  // Its place comes forward: a pad (and its desk), or its desk (the drawer is one).
  const pad = framePadOf(id)
  if (pad) {
    if (pad.deskId && pad.deskId !== desks.activeDeskId) desks.switchTo(pad.deskId)
    // A panel pad shows its own panel's pane: that panel takes the Foco de Mesa first.
    if (pad.panelId && pad.panelId !== focusablePanelId() && desks.getPanel(pad.panelId)) {
      const ownerDesk = desks.deskOf(pad.panelId)
      if (ownerDesk && ownerDesk !== desks.activeDeskId) desks.switchTo(ownerDesk)
      desks.getPanel(pad.panelId)?.api.setActive()
      sidebars?.render()
    }
    sidebars?.open(pad.padId, false)
    setFocusedPad(pad)
  } else {
    setFocusedPad(undefined)
    const deskId = desks.deskOf(id)
    if (deskId && deskId !== desks.activeDeskId) desks.switchTo(deskId)
  }
  panel.api.setActive()
  // A tab asked to be seen does not stay in a collapsed board's strip.
  unfoldPane(id)
  requestAnimationFrame(() => focusPane(id))
}

// ---------- the agents' panes for extensions (TetherUi.agents) ----------

const agentPaneListeners = new Set<(pane: AgentPane) => void>()
/** The rows extensions add to an agent pane's tab menu (TetherUi.agents.tabMenu). */
const agentTabMenuProviders = new Set<{ name: string; ext: string; fn: (slotId: string) => ContextMenuEntry[] }>()
let agentPaneSnapshot: AgentPane[] = []
let agentPaneQueued = false

/** An agent's pane where it lives now (its pad, the drawer or its desk: each one read of desk.ts's index of the panes). */
function agentPaneAt(slot: SlotState): AgentPane | undefined {
  const pad = framePadOf(slot.slotId)
  const drawerPane = inDrawer(slot.slotId)
  const deskId = drawerPane ? undefined : pad ? pad.deskId : desks.deskOf(slot.slotId)
  return agentPaneOf(slot, {
    paneId: slot.slotId,
    ...(deskId !== undefined ? { deskId, deskTitle: deskName(deskId) } : {}),
    isSystemDesk: deskId !== undefined && desks.isSystem(deskId),
    inDrawer: drawerPane,
    ...(pad ? { padId: pad.padId } : {}),
  })
}

/**
 * One slot's entry of agentPanes(), read for that slot alone (agents.get walked every agent pane per call). Nothing is
 * cached: the answer is built from the slot and where its pane is now, so it cannot go stale.
 */
function agentPaneFor(slotId: string): AgentPane | undefined {
  const slot = slots.get(slotId)
  if (!slot || slot.kind === 'shell') return undefined
  // A pane anywhere (a desk, the drawer, a pad) makes it a pane's entry; a live agent no pane shows is a loose one.
  return hasPane(slotId) ? agentPaneAt(slot) : loosePaneOf(slot)
}

/** Every pane that shows an agent's slot, with where it lives now. */
function agentPanes(): AgentPane[] {
  barStats.agentWalks++
  const out: AgentPane[] = []
  // Walks the open panes, not every slot on disk (hundreds of closed ones): each findPanel of a slot without a pane
  // searched every desk, the drawer and every pad, on every state event.
  const seen = new Set<string>()
  for (const panel of allPanes()) {
    if (seen.has(panel.id)) continue
    seen.add(panel.id)
    const slot = slots.get(panel.id)
    if (!slot || slot.kind === 'shell') continue
    const pane = agentPaneAt(slot)
    if (pane) out.push(pane)
  }
  // Live agents no pane shows ("Sem guia") are still agents: they can own desks and panes, so extensions must see them.
  for (const slot of slots.values()) {
    if (seen.has(slot.slotId) || slot.kind === 'shell') continue
    const loose = loosePaneOf(slot)
    if (loose) out.push(loose)
  }
  return out
}

/** Tells the listeners what changed since the last call; coalesced to the end of the current task, after a move has settled. */
function notifyAgentPanes(): void {
  if (agentPaneQueued) return
  agentPaneQueued = true
  queueMicrotask(() => {
    agentPaneQueued = false
    const next = agentPanes()
    const changes = agentPaneChanges(agentPaneSnapshot, next)
    agentPaneSnapshot = next
    for (const pane of changes) for (const l of [...agentPaneListeners]) { try { l(pane) } catch (err) { console.error('agents.onDidChange', err) } }
  })
}

/** Brings an agent's pane forward without restarting an exited agent. */
function focusAgentPane(slotId: string): boolean {
  const slot = slots.get(slotId)
  if (!slot) return false
  // A live agent with no pane (Sem guia): the peek card is the way to reach it.
  if (!findPanel(slotId)) {
    if (slot.kind === 'shell' || !isLiveSlot(slot)) return false
    peek(slotId)
    return true
  }
  openSlot(slotId, false)
  requestAnimationFrame(() => focusPane(slotId))
  return true
}

// ---------- the tab marks (app/renderer/tab-marks.ts) ----------

/** A pane's tab cell in its strip (wherever the pane lives). */
function tabCellOf(id: string): HTMLElement | undefined {
  return tabCell(findPanel(id)?.view.tab.element)
}

let keyboardTabFrame = 0
/**
 * The keyboard mark follows the pane that has the keyboard — currentDesk(): the open drawer, else the pad with the keyboard,
 * else the visible desk — once the change that moved it has settled (one frame later, coalesced).
 */
function scheduleKeyboardTab(): void {
  if (keyboardTabFrame) return
  keyboardTabFrame = requestAnimationFrame(() => {
    keyboardTabFrame = 0
    const id = currentDesk().activePanel?.id
    markKeyboardTab(id ? tabCellOf(id) : undefined)
  })
}

/** Draws the eye to a pane's tab with a short pulse. For whoever brings a pane up from far away (a tether:// link, an extension). */
function drawAttention(id: string): void {
  requestAnimationFrame(() => pulseTab(tabCellOf(id)))
}

/**
 * The sign of something an agent opened quietly (a tether:// link without `--front`): the tab pulses and carries an attention seal,
 * which also counts on its desk's pill (the extensions' seal, seal-rules.ts). It goes out when the pane is seen. Nothing else moves.
 */
function signAgentOpened(paneId: string, slot: string | undefined): void {
  const who = slot ? slots.get(slot)?.name : undefined
  seals.raise('core', paneId, who ? `Aberto por ${who}` : 'Aberto por um agente')
  markSeenIfWatched()
  drawAttention(paneId)
}

// ---------- tether:// links (app/shared/tether-url.ts) ----------

/** The link of a pane: a note's names its file (it survives closing the note and reopens it), any other pane its id. */
function paneLinkOf(id: string): string {
  const type = liveTypeOf(paneTypes, id)
  const file = type?.linkFileOf?.(id)
  return file ? noteUrl(file) : tabUrl(id)
}

/** "Copiar link do painel": a tether:// link that brings this pane back from anywhere. */
function copyPaneLink(id: string): void {
  window.tether.writeClipboard(paneLinkOf(id))
}

/**
 * A tether:// link was followed (from the OS, or Ctrl+click inside the app): the place it names comes to the front,
 * searched everywhere in the app. A pane closed but still known is offered back; an unknown one is said so. A note's
 * link reveals the note open on that file or opens it.
 */
async function followTetherLink(url: string, { side = false, navigation, slotId: from }: LinkOrigin = {}): Promise<void> {
  const link = parseTetherUrl(url)
  if (!link) return
  if (link.kind === 'note') {
    const root = link.path.replace(/[\\/][^\\/]*$/, '')
    // The agent that asked and how: its link without `front` opens in the background and only signs (linkManner); the person's own
    // link (no slot), or `--front`, brings everything forward as ever.
    const slot = askerOf(link)
    const quiet = linkManner(slot, link.front) === 'quiet'
    const pad = link.pad ? openPadForLink(link.pad, quiet) : undefined
    if (link.pad && !pad) return // said to the person already
    const open = panelOfFile(link.path)
    const home = open ? undefined : linkHome({ side, navigation, pad: !!link.pad, asker: slot, from })
    // A note asked into a pad while open somewhere else (a desk, another pad, the drawer) MOVES there: the pad is where it lives now.
    if (pad && open && !pad.desk.getPanel(open)) {
      if (await movePaneIntoPad(open, pad)) { if (quiet) signAgentOpened(open, slot); else drawAttention(open) }
      return
    }
    // A note already open (anywhere, the pad asked included): an agent's quiet link reveals nothing, it only signs its tab.
    if (quiet && open) { signAgentOpened(open, slot); return }
    // An agent's link (no pad): a new note is born where the daemon places that agent's panes (behind, see `linkBirth`).
    const asked = !pad && slot ? await agentLinkBirth(slot, link.front === true) : AS_TODAY
    const deskId = asked.at === 'background' ? asked.deskId : undefined
    // In a pad: the file opens next to the pad's active pane (a blank one is replaced). A note already open anywhere is only revealed.
    const reference = pad?.desk.activePanel?.id
    void openFile(fileOpenHost, link.path, { side, root, ...(reference ? { reference } : {}), ...(deskId ? { deskId } : {}), ...(home ? { deskId: home, front: true } : {}), ...(quiet && pad ? { quiet: true } : {}) }).then(() => {
      const id = pad || deskId || home ? panelOfFile(link.path) : currentDesk().activePanel?.id
      if (!id) return
      if (slot && !pad) rememberAgentBirth(slot, asked)
      if (quiet && (pad || deskId)) { signAgentOpened(id, slot); return }
      // `--front` for a pane born behind in another desk: now it comes forward, the desk with it.
      if (asked.at === 'background' && asked.front) revealPane(id)
      drawAttention(id)
    })
    return
  }
  if (link.kind === 'channel') {
    const quiet = linkManner(link.slot, link.front) === 'quiet'
    const asked = link.slot ? await agentLinkBirth(link.slot, link.front === true) : AS_TODAY
    const deskId = asked.at === 'background' ? asked.deskId : undefined
    const home = channelPaneOf(link.id) ? undefined : linkHome({ navigation, asker: link.slot, from })
    const done = openChannelLink(link.id, { ...(deskId ? { deskId } : {}), ...(home ? { deskId: home, front: true } : {}), ...(quiet ? { quiet: true } : {}) })
    if (done === 'born' && link.slot) rememberAgentBirth(link.slot, asked)
    const paneId = done === 'born' || done === 'revealed' ? channelPaneOf(link.id) : undefined
    if (!paneId) return
    if (quiet && (done === 'revealed' || deskId)) signAgentOpened(paneId, link.slot)
    else if (done === 'born' && asked.at === 'background' && asked.front) { revealPane(paneId); drawAttention(paneId) }
    return
  }
  if (link.kind === 'issue') {
    await followRegisteredLink('issue', link.id, link.item, { ...(link.pad ? { pad: link.pad } : {}), ...(link.slot ? { slot: link.slot } : {}), ...(link.front ? { front: true } : {}) }, { side, ...(from ? { slotId: from } : {}) })
    return
  }
  if (link.kind === 'workflow') {
    await followRegisteredLink('workflow', link.id, undefined, { ...(link.slot ? { slot: link.slot } : {}), ...(link.front ? { front: true } : {}) }, { side, ...(from ? { slotId: from } : {}) })
    return
  }
  if (link.kind === 'board') {
    await followRegisteredLink('board', link.id, undefined, { ...(link.pad ? { pad: link.pad } : {}), ...(link.slot ? { slot: link.slot } : {}), ...(link.front ? { front: true } : {}) }, { side, ...(from ? { slotId: from } : {}) })
    return
  }
  if (findPanel(link.id)) { revealPane(link.id); drawAttention(link.id); return }
  if (revealSavedFramePane(link.id)) { drawAttention(link.id); return }
  const slot = slots.get(link.id)
  if (slot) {
    const answer = await askDialog(closedTabSituation(slot.name ?? folderName(slot.cwd)))
    if (answer.choice === 'reopen') { revealPane(link.id); drawAttention(link.id) }
    return
  }
  void askDialog(missingTabSituation())
}

const AS_TODAY: LinkBirth = { at: 'as-today' }

/** What a kind of target an extension serves is called to the person, and the extension's name, for the dialog of a link whose extension is off. */
const REGISTERED_KIND_OFF: Record<string, { what: string; extension: string }> = { issue: { what: 'uma issue', extension: 'Issues' }, board: { what: 'um quadro', extension: 'Quadros' }, workflow: { what: 'um workflow', extension: 'Issues' } }

/** Who asked for a registered target and how it comes in: the pad, the asking agent, and `front` (the same words as a note's link). */
interface RegisteredAsk { pad?: { scope: 'panel' | 'desk' | 'global'; slot?: string }; slot?: string; front?: boolean }

/**
 * The one door of a target an extension serves (an issue): `ui.links.follow`, a click, the OS and `tether focus` all end here.
 * The extension only names the pane (`LinkKindHandler.pane`) and reveals the item in it; the CORE places it with the pieces a note's
 * and a channel's links use (the pad, the asking agent's desk, the quiet sign). With no handler registered (the extension is off)
 * a dialog says so and how to turn it on. A link only opens or focuses; it never runs an act.
 */
async function followRegisteredLink(kind: 'issue' | 'board' | 'workflow', id: string, item: string | undefined, ask: RegisteredAsk, origin: LinkOrigin = {}): Promise<void> {
  const handler = linkKindHandler(kind)
  if (!handler) { const off = REGISTERED_KIND_OFF[kind]!; void askDialog(linkKindOffSituation(off.what, off.extension)); return }
  const spec = handler.pane?.(id)
  const type = spec ? paneTypes.get(spec.type) : undefined
  if (!spec || !type) { handler.open(id, origin, item); return }
  const slot = ask.pad ? ask.pad.slot : ask.slot
  const quiet = linkManner(slot, ask.front) === 'quiet'
  const pad = ask.pad ? openPadForLink(ask.pad, quiet) : undefined
  if (ask.pad && !pad) return // said to the person already
  // A `many` target (the boards) has a pane of its own in each pad: the one `<id>@<pad>` is found again, never copied twice.
  const copyId = spec.many && pad ? copyPaneId(spec.id, pad) : undefined
  const open = copyId && findPanel(copyId) ? copyId : findPanel(spec.id) ? spec.id : undefined
  const asked = !pad && !open && slot ? await agentLinkBirth(slot, ask.front === true) : AS_TODAY
  const deskId = asked.at === 'background' ? asked.deskId : undefined
  const step = planPaneLink({ open: open !== undefined, inWantedPad: !!(pad && open && pad.desk.getPanel(open)), pad: !!pad, quiet, behindDesk: deskId !== undefined, many: copyId !== undefined && open !== copyId })
  const home = open ? undefined : linkHome({ side: origin.side, navigation: origin.navigation, pad: !!ask.pad, asker: slot, from: origin.slotId })
  let paneId = open
  if (step === 'move-into-pad') {
    if (!pad || !open || !(await movePaneIntoPad(open, pad))) return
  } else if (step === 'born-in-pad' || step === 'born-copy-in-pad' || step === 'born-behind' || step === 'born-here') {
    const options = type.optionsOf({ id: step === 'born-copy-in-pad' && copyId ? copyId : spec.id, ...(spec.title !== undefined ? { title: spec.title } : {}), ...(spec.params !== undefined ? { params: spec.params } : {}) })
    if ((step === 'born-in-pad' || step === 'born-copy-in-pad') && pad) {
      // In the pad: beside its active pane (a blank one is replaced); an agent's quiet link leaves the keyboard where it is.
      const ref = pad.desk.activePanel?.id
      const born = ref && empties.get(ref)?.blank ? pad.desk.replacePanel(ref, options) : undefined
      const panel = born ?? (ref ? pad.desk.addPanel(quiet ? { ...options, inactive: true } : options, { level: 'pane', placement: 'within' }, ref) : pad.desk.addPanel(quiet ? { ...options, inactive: true } : options))
      if (!quiet) panel.api.setActive()
      paneId = panel.id
    } else if (home) {
      paneId = bornByLink(options, home)
    } else if (step === 'born-behind' && deskId) {
      paneId = placeOnDesk(options, deskId, false)?.id
    } else {
      const reference = currentDesk().activePanel?.id
      const within = reference && findPanel(reference) ? reference : undefined
      paneId = addPaneOptions(options, within ? { level: 'pane', placement: 'within' } : undefined, within).id
    }
    if (!paneId) return
    scheduleSave()
    if (slot && !pad) rememberAgentBirth(slot, asked)
  }
  if (!paneId) return
  if (signsQuietLink(step, quiet)) signAgentOpened(paneId, slot)
  else if (step === 'reveal' || step === 'move-into-pad' || (step === 'born-behind' && asked.at === 'background' && asked.front)) { revealPane(paneId); drawAttention(paneId) }
  else drawAttention(paneId)
  handler.reveal?.(paneId, item)
}

/** Where the daemon places what this agent opens, as the link rules read it (see `linkBirth`). */
async function agentLinkBirth(slot: string, front: boolean): Promise<LinkBirth> {
  const answer = await door.agentDesks.placeForAgent(slot)
  return linkBirth(slot, answer, desks.activeDeskId, desks.desks.map(d => d.id), front)
}

/** A pane the agent asked for was born (behind in its desk, or on the screen's desk): tetherd remembers that desk as the agent's last used. */
function rememberAgentBirth(slot: string, birth: LinkBirth): void {
  const deskId = birth.at === 'background' ? birth.deskId : drawer.isOpen ? undefined : birth.onScreen
  if (deskId) door.agentDesks.agentOpened(slot, deskId)
}

/**
 * Moves an open pane into a frames pad, as "Mover…" would: beside the pad's active pane as a tab of its group (a blank pane
 * there is dropped, as a file opened into the pad replaces it), or alone in a new frame when the pad is empty.
 */
async function movePaneIntoPad(slotId: string, pad: FramesPad): Promise<boolean> {
  const from = scopeOf(slotId)
  if (!from) return false
  const refused = pad.desk.refusal([slotId])
  if (refused) {
    console.error(`focus --pad: recusado. ${refused}`)
    void askDialog(fileOpenFailedSituation(`${refused} ${SELF_PAD_NEXT.command}`))
    return false
  }
  const scope = padScope(pad.padId, pad.deskId ?? pad.panelId)
  const ref = pad.desk.activePanel
  const frame = ref ? pad.desk.frameOf(ref.id) : undefined
  const op: MoveOp = ref && frame
    ? { op: 'pane-beside', slotId, from, scope, frameId: frame.id, reference: ref.id, direction: 'within' }
    : { op: 'pane-new-frame', slotId, from, scope, direction: 'right' }
  const ok = await runMove(op, slotId)
  if (ok && ref && empties.has(ref.id) && pad.desk.getPanel(ref.id)) { pad.desk.removePanel(ref); scheduleSave() }
  return ok
}

/** The pane showing a file (a note's `fileOf`, paths compared case-insensitively: Windows), wherever it lives. */
function panelOfFile(path: string): string | undefined {
  const key = path.toLowerCase()
  return allPanels().find(p => liveTypeOf(paneTypes, p.id)?.fileOf?.(p.id)?.toLowerCase() === key)?.id
}

/**
 * A note link with `&pad=` (`tether focus <file> --pad`): brings the pad's owner forward (the panel of a panel pad, the desk of a
 * desk pad), opens the pad on its side bar and returns its frames — the person's own gesture, done for them. Undefined (and
 * said so) when there is no such pad. `quiet` (an agent's link without `--front`): the pad's frames are returned as they are, mounted
 * but not shown: no desk switch, no side bar, no keyboard, no drawer closed.
 */
function openPadForLink(want: { scope: 'panel' | 'desk' | 'global'; slot?: string }, quiet = false): FramesPad | undefined {
  const fail = (message: string): undefined => { void askDialog(fileOpenFailedSituation(message)); return undefined }
  const plan = planPadLink(want, { deskOf: id => desks.deskOf(id), activeDeskId: desks.activeDeskId, focusablePanelId: focusablePanelId() })
  if (!plan.ok) return fail(plan.message)
  if (!padRegistry.get(plan.padId) || !sidebars) return fail('A prancheta pedida não está disponível: a extensão Pranchetas está desligada.')
  if (quiet) {
    sidebars.viewOf(plan.padId, plan.deskId ?? plan.panelId) // mounts the pad's frames when it never showed; nothing is shown
    return framePadFor(plan.padId, plan.deskId ? { deskId: plan.deskId } : plan.panelId ? { panelId: plan.panelId } : {}) ?? fail('Não consegui abrir a prancheta.')
  }
  setFocusedPad(undefined)
  if (plan.deskId && plan.deskId !== desks.activeDeskId) desks.switchTo(plan.deskId)
  if (plan.panelId) {
    // The panel pad shows the pane in the Foco de Mesa: that panel takes it first (as openSlot does for a pane of a panel pad).
    const ownerDesk = desks.deskOf(plan.panelId)
    if (ownerDesk && ownerDesk !== desks.activeDeskId) desks.switchTo(ownerDesk)
    desks.getPanel(plan.panelId)?.api.setActive()
  }
  sidebars.open(plan.padId, false)
  sidebars.render() // `open` draws nothing when the pad was already open
  const pad = framePadFor(plan.padId, plan.deskId ? { deskId: plan.deskId } : plan.panelId ? { panelId: plan.panelId } : {})
  if (!pad) return fail('Não consegui abrir a prancheta.')
  setFocusedPad(pad)
  return pad
}

/**
 * "Associar links tether:// a este tether…": says which program opens the links today and, on the person's word, makes it
 * this one (the previous association is removed: only one program answers them). The result is read back from the OS.
 */
async function associateLinks(): Promise<void> {
  const before = await window.tether.linkAssociation()
  const answer = await askDialog(associateLinksSituation(before))
  if (answer.choice !== 'associate') return
  const after = await window.tether.associateLinks()
  void askDialog(after.isMine ? linksAssociatedSituation(after) : associateLinksFailedSituation(after))
}

// Links from the OS: the one the app started with (or that came while the window was loading), then each one as it comes.
void daemonReadyPromise.then(async () => {
  window.tether.onTetherLink(url => { void followTetherLink(url) })
  window.tether.onSettingsWriteFailed(() => showToast({ text: 'Não foi possível salvar as configurações. Sua escolha segue valendo e o tether tenta de novo na próxima mudança.', ms: 8000 }))
  const pending = await window.tether.pendingTetherLink()
  if (pending) void followTetherLink(pending)
})

// ---------- switching a panel's profile ----------

/** Slots with a `set-profile` request in flight (the dialog is not offered twice). */
const pendingSwitches = new Set<string>()

/**
 * "Trocar perfil…": the dialog lists this agent's profiles; "agora" restarts the agent on the same session
 * (the daemon waits for its minimum age and refuses with `unconfirmed` when the session is not known, which
 * gets its own dialog), "na próxima abertura" only rewrites the slot's meta.
 */
async function switchProfile(slotId: string): Promise<void> {
  const slot = slots.get(slotId)
  if (!slot || pendingSwitches.has(slotId) || dialogOpen()) return
  if (profiles.length === 0) await loadProfiles()
  const answer = await askDialog(switchProfileSituation(slot, profiles.filter(p => p.id === slot.profileId || !isRetiredProfile(p))))
  if (answer.choice === 'cancel' || !answer.option) return
  const profileId = answer.option === NO_PROFILE ? null : answer.option
  const name = profileId ? (profiles.find(p => p.id === profileId)?.name ?? profileId) : 'Sem perfil'
  await sendSetProfile(slot, profileId, name, answer.choice === 'now')
}

/** "Reiniciar agente": the daemon kills the agent and resumes the SAME session in the same panel (no confirmation). */
const pendingRestarts = new Set<string>()
async function restartAgent(slotId: string): Promise<void> {
  const slot = slots.get(slotId)
  if (!slot || slot.kind === 'shell' || pendingRestarts.has(slotId) || dialogOpen()) return
  pendingRestarts.add(slotId)
  try {
    const reply = await window.tether.request({ t: 'restart', slotId })
    if (reply.t === 'ok') { if (reply.slot) applyState(reply.slot); return }
    const current = slots.get(slotId) ?? slot
    // The restart itself failed after the kill (session gone, already open…): the panel overlay shows that state.
    if (current.status === 'error') return
    await askDialog(restartFailedSituation(current, reply.message))
  } finally {
    pendingRestarts.delete(slotId)
  }
}

/** "Marcar como não lido" / "Marcar como lido": the daemon keeps the orange seal until the person types or unmarks it (focus does not clear it). */
const UNSEEN_OLD_DAEMON = 'Reinicie o tetherd para marcar guias como não lidas'
async function setUnread(slotId: string, unread: boolean): Promise<void> {
  const slot = slots.get(slotId)
  if (!slot || dialogOpen()) return
  const reply = await window.tether.request({ t: 'unseen', slotId, ...(unread ? {} : { off: true }) })
  if (reply.t === 'ok') return
  await askDialog(unseenFailedSituation(slot, reply.code === 'bad-request' ? UNSEEN_OLD_DAEMON : reply.message))
}
/** The unread mark's menu entry: terminals and agents only (a slot), live or not; the label follows the daemon's `attentionHeld`. */
function unreadMenuEntry(slotId: string): MenuEntry[] {
  const slot = slots.get(slotId)
  if (!slot) return []
  const held = !!slot.attentionHeld
  // One id in both states: a mark on the row stays when the state turns (the label says which way it goes).
  return [{ id: 'pane.mark-unread', icon: 'bell', label: unreadLabel(held), run: () => { void setUnread(slotId, !held) } }]
}

const RESTART_UNREGISTERED_TIP = 'O agente ainda não registrou a sessão; reiniciar agora perderia a conversa.'
/** Agents that resume a session (the daemon's `canRestart` is the live truth; this only decides whether to show the entry at all). */
function restartMenuEntry(slotId: string): MenuEntry[] {
  const slot = slots.get(slotId)
  if (!slot || slot.kind === 'shell' || !isLiveSlot(slot) || slot.restarting || slot.stopping) return []
  if (slot.canRestart) return [{ id: 'pane.restart', icon: 'arrow-clockwise', label: 'Reiniciar agente', run: () => { void restartAgent(slotId) } }]
  if (slot.kind !== 'claude' && slot.kind !== 'soul' && slot.kind !== 'hands') return [] // extension agents: only with the daemon's capability
  return [{ id: 'pane.restart', icon: 'arrow-clockwise', label: 'Reiniciar agente', tip: RESTART_UNREGISTERED_TIP, disabled: true, run: () => {} }]
}

/** The switch alone, with no word to the person: the refusal, when there was one. */
async function requestProfile(slotId: string, profileId: string | null, restart: boolean): Promise<{ code: string; message: string } | undefined> {
  pendingSwitches.add(slotId)
  try {
    const reply = await window.tether.request({ t: 'set-profile', slotId, profileId, restart })
    if (reply.t === 'error') return reply
    if (reply.t === 'ok' && reply.slot) applyState(reply.slot)
    return undefined
  } finally {
    pendingSwitches.delete(slotId)
  }
}

async function sendSetProfile(slot: SlotState, profileId: string | null, name: string, restart: boolean): Promise<void> {
  const { slotId } = slot
  const reply = await requestProfile(slotId, profileId, restart)
  if (!reply) return
  pendingSwitches.add(slotId) // the dialogs below speak of this switch: another is not offered meanwhile
  try {
    const current = slots.get(slotId) ?? slot
    if (reply.code === 'unconfirmed') {
      const next = await askDialog(switchProfileUnconfirmedSituation(current, name))
      if (next.choice === 'next') await sendSetProfile(current, profileId, name, false)
      return
    }
    // The restart itself failed after the switch (session gone, already open…): the panel overlay shows that state.
    if (restart && current.status === 'error') return
    await askDialog(switchProfileFailedSituation(current, reply.message))
  } finally {
    pendingSwitches.delete(slotId)
  }
}

// ---------- tab context menu ----------

/**
 * `id`: the row's stable action id (a registry command's id when the row runs that command, else 'tab.<verb>', 'desk.<verb>'…;
 * an extension's row without one gets a derived id, menu-row-ids.ts). `pin`: how the item also shows outside the menu (ext-api MenuPin). `standalone`: it acts without the pane on screen (a closed
 * tab's menu runs it as is). `tip`: tooltip. `children`: a submenu row (menu-submenus.ts), one level; `run` is not called.
 * `data`: extra `data-*` attributes of the row (the ≡ menu's `data-command`, `data-submenu`). `radio`: a checked row that is a radio.
 */
/** `dynamic`: a row of a list of live objects (menu-row-ids.ts dynamicRowId); it takes no mark (hide, star, pin). */
interface MenuItem { control?: MenuControl; aside?: string; switchNote?: { on: string; off: string }; id?: string; slot?: string; sameAs?: CoreRowId; dynamic?: boolean; inert?: boolean; icon: IconName; glyph?: string; label: string; run(): void; danger?: boolean; attention?: boolean; disabled?: boolean; checked?: boolean; radio?: boolean; data?: Readonly<Record<string, string>>; pin?: MenuPin; pinAt?: number; standalone?: boolean; tip?: string; trail?: HTMLElement; lead?: HTMLElement; group?: TabMenuGroup; children?: MenuEntry[]; checkable?: { on(): boolean; flip(): void } }
/** A thin line between groups of items. */
const SEP = 'sep' as const
/** A line naming what the items under it act on (a pad's title over its items); not an item. */
interface MenuHeading { heading: string }
type MenuEntry = MenuItem | MenuHeading | typeof SEP
/**
 * A menu's surface with the level the app gives it there (menu manifesto, "Níveis de customização"). `strip: false`: the
 * menu leaves out its strip of pins (the "⋮" of an action bar: the bar is the strip). `preset`: the rows' own `pin` are the
 * app's pins for the surface (shared/actions/preset.ts), counted while the person wrote none (the surfaces of the bars).
 * `elementId`: the id the drawn <ul> takes (default 'ctx-menu'); `alignRight`: (x, y) is where the menu's right edge goes.
 */
/** `preset`: true, the rows' own pins; a list, the pins of the bar the menu belongs to (its "⋯" lists other rows than the bar's). */
interface MenuSurface { id: string; label?: string; level?: LevelInput; strip?: boolean; preset?: boolean | readonly Pin[]; elementId?: string; alignRight?: boolean }

/**
 * The pad whose items the next context menu appends (its title, then close, move…): set by the "⋯" of a frame inside a
 * pad (its tab strip is the pad's title bar), around the pane menu it opens, whichever pane type draws that menu.
 */
let padSection: string | undefined

/** The pane whose tab menu the next context menu is: it gets "Emblema…" (tab-emblems.ts), whichever pane type draws the menu. */
let emblemSection: string | undefined

/** The button that opens the next context menu when the opener cannot be passed (the "⋯" goes through showTabMenu). */
let menuOpener: HTMLElement | undefined

/** While set, showContextMenu collects its items here instead of showing them (a pane type's menu read as data). */
let menuCapture: MenuEntry[] | undefined

/** The mark of a being, which has no slot to be drawn from. */
function beingMark(id: string, name?: string): HTMLElement | undefined {
  if (!isBeingId(id)) return undefined
  const being = beingIdentity(id)
  return markOf(identityOf({ kind: '', name: being?.name ?? name ?? id, seed: id, emblem: emblemOfPanel(id), type: being?.type }))
}

/** A menu row of a terminal pane: after the engine's icon, the emblem the tab wears or the agent's letter (agent-identity.ts); of a being, its mark. */
function leadOf(panelId: string): { lead?: HTMLElement } {
  const s = slots.get(panelId)
  const lead = s ? markOf(menuRowIdentity(s, emblemOfPanel(panelId))) : beingMark(panelId)
  return lead ? { lead } : {}
}

/**
 * A row of a tab list ("+N", the moon): an agent's identity before its name and its state seals at the end of the line, read
 * from its slot (agent-row-rules.ts tabListRowOf). The state is the badge of the avatar's corner (it takes no width), the
 * attention the state does not say takes the badge too (action beats work beats free), so the end of the line has no dot.
 * A tab that is not an agent's keeps its icon and its dot.
 */
function tabListParts(panelId: string, name: string, list: 'hidden' | 'asleep'): { lead?: HTMLElement; trail?: HTMLElement; attention?: boolean } {
  const s = slots.get(panelId)
  if (!s) return {}
  const row = tabListRowOf(slotRowInput(s, profileExtensionsOf, { name, asleep: asleepPanes.has(panelId) }), list, Date.now())
  // The state (and the attention the state does not say) is one badge on the avatar's corner: no width, no dot at the end.
  const badge = badgeOf(row, !!paneAttention(panelId))
  return { lead: markOf(row.identity, { ...(badge ? { badge } : {}) }), ...(row.tail.length ? { trail: rowSeals(row.tail) } : {}), attention: false }
}

/** A "+N" row's seals beside the desk's name, drawn as the pill draws them (desk-switch.ts sealNode), each named by its tooltip. */
function overflowSealsTrail(seals: readonly OverflowSeal[]): { trail?: HTMLElement } {
  if (seals.length === 0) return {}
  const box = document.createElement('span')
  box.className = 'ctx-seals'
  for (const s of seals) {
    const n = sealNode(s, s.agent !== undefined ? beingMark(s.agent, s.label) : undefined)
    n.title = s.tooltip
    n.setAttribute('role', 'img')
    n.setAttribute('aria-label', s.tooltip)
    box.append(n)
  }
  return { trail: box }
}

/** A menu row's icon; a name the app does not have draws no icon (an extension's typo must not take the whole menu down). */
function rowIcon(name: string): SVGSVGElement[] {
  return (ICON_NAMES as readonly string[]).includes(name) ? [icon(name as IconName)] : []
}

/**
 * A floating menu at (x, y), closed by a click anywhere else, Esc, or picking an item. `opener` is the button that
 * opened it: it reads aria-expanded while the menu is up, and Esc (or a pick that leaves nothing focused) gives the
 * focus back to it. Keys: Up/Down (wrapping), Home/End, Enter/Space, Esc, Tab (closes). `onClose` runs however it closes.
 * Opened from a modal dialog it lives inside the dialog, in the top layer: outside, it would be inert and under it.
 * `surface`: the stable name of the menu ('tab', 'desk', 'pad', 'link', 'ext:<extension>:<menu>') whose marks the person's
 * menu state holds; with one the menu is drawn by menu-tree.ts (strip of pins, quick rows, body, "Ocultos ›",
 * "Ações rápidas…", close last). Without one it is drawn as given, with no customization. The surface may come with the
 * level the app gives it (`{ id, level }`, menu-tree.ts MenuTreeOptions); a bare name is the `completo` level.
 */
function showContextMenu(x: number, y: number, items: MenuEntry[], explicitOpener?: HTMLElement, onClose?: () => void, menuSurface?: string | MenuSurface): SelectMenu | undefined {
  const surface = typeof menuSurface === 'string' ? menuSurface : menuSurface?.id
  const surfaceLabel = typeof menuSurface === 'string' ? undefined : menuSurface?.label
  const level = typeof menuSurface === 'string' ? undefined : menuSurface?.level
  const withStrip = typeof menuSurface === 'string' || menuSurface?.strip !== false
  const givenPreset = typeof menuSurface !== 'string' && Array.isArray(menuSurface?.preset) ? menuSurface.preset : undefined
  const withPreset = typeof menuSurface !== 'string' && (menuSurface?.preset === true || givenPreset !== undefined)
  items = offeredRows(items)
  if (menuCapture) { menuCapture.push(...items); return undefined }
  if (!items.length && isAfar()) return undefined
  const opener = explicitOpener ?? menuOpener
  menuOpener = undefined
  const active = document.activeElement
  const owner = opener ?? (active instanceof HTMLElement && active !== document.body ? active : undefined)
  document.getElementById('ctx-menu')?.remove()
  document.getElementById('app-menu')?.remove()
  const menu = document.createElement('ul')
  menu.id = typeof menuSurface === 'object' ? menuSurface.elementId ?? 'ctx-menu' : 'ctx-menu'; menu.className = 'menu'; menu.setAttribute('role', 'menu')
  opener?.setAttribute('aria-expanded', 'true')
  /** Below 700 px the menu is in the drawer, which gives it its place, its title and its submenus. */
  const phone = phoneMenu(menu, { opener, x, y, surface, gone: () => close(false) })
  /** Stops following the marks (a surface's menu redraws itself while open). */
  let unfollow: (() => void) | undefined
  const close = (refocus: boolean): void => {
    unfollow?.(); unfollow = undefined
    phone?.close()
    menu.remove(); document.removeEventListener('click', onDoc, true); document.removeEventListener('keydown', onKey, true)
    opener?.setAttribute('aria-expanded', 'false')
    onClose?.()
    if (refocus && owner?.isConnected) owner.focus()
  }
  const onDoc = (ev: Event): void => { if (!menu.contains(ev.target as Node)) close(false) }
  // A menu with a submenu row moves like the ≡ menu (menu-submenus.ts: arrows within the focused list, → opens, ← and Esc close).
  let submenus: ReturnType<typeof attachSubmenus> | undefined = phone?.submenus
  /** The controls drawn in rows (menu-control.ts), by row: the focused one takes its keys before the menu does. */
  let controls = new WeakMap<HTMLElement, MenuControlView>()
  const onKey = (ev: KeyboardEvent): void => {
    // An editor inside a row (a name field, a key box: .ctx-own-keys) takes its own keys; the menu leaves them alone.
    if (ev.target instanceof Element && menu.contains(ev.target) && ev.target.closest('.ctx-own-keys')) return
    const focusedRow = document.activeElement instanceof HTMLElement && menu.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('li[role^=menuitem]') : null
    if (focusedRow && controls.get(focusedRow)?.handleKey(ev)) return
    if (submenus?.handleKey(ev)) return
    const lis = [...menu.querySelectorAll<HTMLElement>('li[role^=menuitem]')]
    const i = lis.indexOf(document.activeElement as HTMLElement)
    if (ev.key === 'Escape') { ev.preventDefault(); close(true) }
    else if (ev.key === 'Tab') { ev.preventDefault(); close(true) }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); lis[(i + 1) % lis.length]?.focus() }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); lis[(i - 1 + lis.length) % lis.length]?.focus() }
    else if (ev.key === 'Home') { ev.preventDefault(); lis[0]?.focus() }
    else if (ev.key === 'End') { ev.preventDefault(); lis[lis.length - 1]?.focus() }
    else if ((ev.key === 'Enter' || ev.key === ' ') && i >= 0) { ev.preventDefault(); lis[i]!.click() }
  }
  if (emblemSection) {
    const id = emblemSection; emblemSection = undefined
    // The identity block (identity-menu-rules.ts): emblem and colour right after the menu's own rename row (the tab's field,
    // or a pane type's own rename), else heading the identity rows (before the peek), else a group of their own before the
    // menu's last one.
    const block = identityRows(id, { at: () => ({ x, y }), only: ['emblem', 'labels', 'hue'] })
    items = withIdentityBlock<MenuEntry>(items, block, SEP, identityKindOfEntry, e => PANE_MENU_OPS.identityOf(e) === 'peek')
  }
  // The pad's rows fold into one submenu of the root named for the pad (its heading dropped: the submenu's label says it).
  if (padSection) { const id = padSection; padSection = undefined; const sub = padSubmenu(id); if (sub) items = withSubmenuBeforeLast<MenuEntry>(items, sub, SEP, PANE_MENU_OPS.isLast) }
  const run = (item: MenuItem): void => {
    close(false)
    menuRunOwner = owner
    try { item.run() } finally { menuRunOwner = undefined }
    // The item left nothing focused (it did not open a dialog or move to a pane): back to the opener.
    if (document.activeElement === document.body && owner?.isConnected) owner.focus()
  }
  // A surface's menu is drawn from the tree of its marks, and drawn again in place whenever the marks change (a mark
  // clicked here is an edit: the menu stays open where it is, with the same submenu open and the same row focused).
  const given = items
  let marksOf: (item: MenuItem) => RowMarks | undefined = () => undefined
  let marked: ResolvedMenuState | undefined
  let preset: Pin[] | undefined
  const lay = (): { rows: MenuEntry[]; strip?: HTMLElement } => {
    if (surface === undefined) return { rows: given }
    const quick = (): void => { close(false); openQuickActions(surface) }
    preset = givenPreset ? [...givenPreset] : withPreset ? presetPins(given) : undefined
    marked = stateFor(getMenuState(), surface, preset)
    const closeKind = (item: MenuItem): CloseKind => (item.id === TAB_CLOSE_ID ? 'last' : isCloseRow(item) ? 'close' : undefined)
    const tree = menuTree<MenuItem>(given, marked, {
      closeKind,
      hiddenRow: children => ({ id: 'menu.hidden', icon: 'eye-closed', label: 'Ocultos', children, run: () => {} }),
      quickActionsRow: () => ({ id: 'menu.quick-actions', icon: 'sliders-horizontal', label: 'Ações rápidas…', run: () => openQuickActions(surface) }),
      hiddenGroupRow: group => ({ ...group, inert: true, run: () => {} }),
      staysLast: item => item.danger === true,
    }, level !== undefined ? { level } : {})
    marksOf = tree.marksOf
    const can = tree.customization
    // What the surface shows, for the quick-actions screen to list with no menu open (surface-catalog.ts).
    noteSurface({ id: surface, ...(surfaceLabel !== undefined ? { label: surfaceLabel } : {}), ...menuCatalog(given, closeKind), customization: can, ...(preset ? { preset } : {}) })
    // The strip is where pins go: a level without the pin has none (and no ⚙, the editor's other door, without the editor).
    if (!withStrip || (!can.marks.pin && !can.editor)) return { rows: tree.rows }
    const edit: StripEdit = { surface, customization: can, ...(preset ? { preset } : {}), close: () => close(false), ...(explicitOpener ? { opener: explicitOpener } : {}) }
    return { rows: tree.rows, strip: menuStrip(tree.strip, run, can.editor ? quick : undefined, (pin, at) => { close(false); showContextMenu(at.left, at.bottom + 2, pin.item.children ?? [], explicitOpener) }, edit) }
  }
  /** The slot on the right of a row that takes marks: the shortcut (or other trail) at rest, the marks under the pointer or focus. */
  const slotOf = (item: MenuItem, m: RowMarks): HTMLElement => {
    const slot = document.createElement('span'); slot.className = 'ctx-slot'
    if (item.trail) slot.append(item.trail)
    const box = document.createElement('span'); box.className = 'ctx-marks'
    for (const mark of m.marks) {
      const on = mark === 'pin' ? marked!.pins.some(p => p.id === m.id) : (mark === 'star' ? marked!.starred : marked!.hidden).includes(m.id)
      const b = document.createElement('button'); b.type = 'button'; b.tabIndex = -1
      b.className = 'ctx-mark'; b.dataset.mark = mark
      b.setAttribute('aria-pressed', String(on))
      const look = MARK_LOOK[mark]
      b.title = on ? look.unset : look.set; b.setAttribute('aria-label', b.title)
      b.append(icon(on ? look.on : look.off))
      b.addEventListener('mousedown', ev => ev.stopPropagation())
      b.addEventListener('click', ev => { ev.stopPropagation(); void applyMark(surface!, m.id, mark, preset) })
      box.append(b)
    }
    slot.append(box)
    return slot
  }
  const rowOf = (item: MenuEntry): HTMLElement => {
    if (item === SEP) { const sep = document.createElement('li'); sep.className = 'sep'; sep.setAttribute('role', 'separator'); return sep }
    if ('heading' in item) { const hd = document.createElement('li'); hd.className = 'hd'; hd.setAttribute('role', 'presentation'); hd.textContent = item.heading; return hd }
    const li = document.createElement('li'); li.setAttribute('role', item.checked === undefined ? 'menuitem' : item.radio ? 'menuitemradio' : 'menuitemcheckbox'); li.tabIndex = -1
    for (const [k, v] of Object.entries(item.data ?? {})) li.setAttribute(`data-${k}`, v)
    const m = marksOf(item)
    const key = m?.id ?? item.id
    if (key !== undefined) li.dataset.rowId = key
    // A submenu row, at any depth: a child with children of its own is a submenu inside this one (menu-submenus.ts).
    if (item.children) {
      const kids = item.children
      li.classList.add('sub'); li.setAttribute('aria-haspopup', 'menu'); li.setAttribute('aria-expanded', 'false')
      if (item.disabled || !kids.some(c => c !== SEP && !('heading' in c))) li.setAttribute('aria-disabled', 'true')
      if (item.tip) li.title = item.tip
      li.setAttribute('aria-label', menuRowName(item))
      const ul = document.createElement('ul'); ul.className = 'submenu'; ul.setAttribute('role', 'menu'); ul.setAttribute('aria-label', item.label); ul.hidden = true
      // Rows with a control (menu-control.ts) need more width than plain rows: the class says so (no :has() over the submenu).
      if (kids.some(c => c !== SEP && !('heading' in c) && c.control)) ul.classList.add('with-ctl')
      ul.append(...kids.map(c => rowOf(c)))
      // The lead (an emblem) and the trail (a mark) as on a plain row; with marks, the trail rests in the marks' slot.
      li.append(...rowIcon(item.icon), ...(item.lead ? [item.lead] : []), document.createTextNode(item.label), ...(m ? [slotOf(item, m)] : item.trail ? [item.trail] : []), icon('caret-right', 'sub-arrow'), ul)
      li.addEventListener('click', ev => { ev.stopPropagation(); if (li.getAttribute('aria-disabled') !== 'true') submenus?.handleClick(ev) })
      return li
    }
    // A setting drawn in the row (menu-control.ts): it moves the value in place and never closes the menu.
    if (item.control) {
      li.classList.add('ctl')
      if (item.disabled !== undefined) li.setAttribute('aria-disabled', String(item.disabled))
      const text = document.createElement('span'); text.className = 'ctx-text'; text.textContent = item.label
      if (item.aside !== undefined) {
        li.classList.add('aside')
        const note = document.createElement('small'); note.className = 'ctx-aside'; note.textContent = item.aside
        text.append(note)
      }
      let control = item.control
      const sn = item.switchNote
      if (sn && control.kind === 'switch') {
        // The note says what the value in force means: it follows the switch while the menu stays open.
        const note = document.createElement('small'); note.className = 'ctx-aside'
        const sw = control
        const paint = (): void => { note.textContent = sw.get() ? sn.on : sn.off }
        control = { ...sw, set: (v: boolean) => { sw.set(v); paint() } }
        paint()
        text.append(note)
      }
      const view = bindMenuControl(li, control, item.label)
      controls.set(li, view)
      li.append(...rowIcon(item.icon), ...(item.lead ? [item.lead] : []), text, view.element)
      if (m) li.append(slotOf(item, m))
      return li
    }
    // A checkbox row that flips in place (a label of the pane): the menu stays open for the next one.
    if (item.checkable) {
      const box = item.checkable
      li.setAttribute('role', 'menuitemcheckbox')
      li.setAttribute('aria-checked', String(box.on()))
      li.setAttribute('aria-label', item.label)
      li.append(...(item.lead ? [item.lead] : []))
      li.addEventListener('click', ev => { ev.stopPropagation(); box.flip(); li.setAttribute('aria-checked', String(box.on())) })
      return li
    }
    if (item.checked !== undefined) li.setAttribute('aria-checked', String(item.checked))
    if (item.danger) li.classList.add('danger')
    // A row that says so (`disabled: false` too) states it: the ≡ menu's rows read aria-disabled either way.
    if (item.disabled !== undefined) li.setAttribute('aria-disabled', String(item.disabled))
    if (item.tip) li.title = item.tip
    li.setAttribute('aria-label', menuRowName(item))
    if (item.inert) li.classList.add('inert')
    li.append(...rowIcon(item.icon), ...(item.lead ? [item.lead] : []), document.createTextNode(item.label))
    if (item.checked) li.append(icon('check', 'ctx-check'))
    if (m) li.append(slotOf(item, m))
    else if (item.trail) li.append(item.trail)
    if (item.attention) { const dot = document.createElement('span'); dot.className = 'attn-dot'; dot.setAttribute('aria-label', 'pede atenção'); li.append(dot) }
    li.addEventListener('click', ev => {
      ev.stopPropagation()
      if (item.disabled || item.inert) return
      run(item)
    })
    return li
  }
  const draw = (): void => {
    const { rows, strip } = lay()
    menu.replaceChildren()
    controls = new WeakMap()
    if (rows.some(e => e !== SEP && 'children' in e && e.children)) submenus ??= attachSubmenus(menu)
    if (strip) menu.append(strip, rowOf(SEP))
    for (const item of rows) menu.append(rowOf(item))
    phone?.dress()
  }
  draw()
  followPointer(menu)
  if (phone) phone.show()
  else {
    const modal = opener?.closest('dialog:modal')
    ;(modal ?? document.body).append(menu)
    if (modal) { menu.popover = 'manual'; menu.showPopover() }
  }
  // Keep it on screen: measure, then clamp to the window.
  const clamp = (left: number, top: number): void => {
    const r = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(4, Math.min(left, window.innerWidth - r.width - 4))}px`
    menu.style.top = `${Math.max(4, Math.min(top, window.innerHeight - r.height - 4))}px`
  }
  clamp(typeof menuSurface === 'object' && menuSurface.alignRight ? x - menu.getBoundingClientRect().width : x, y)
  if (!phone) document.addEventListener('click', onDoc, true)
  document.addEventListener('keydown', onKey, true)
  menu.querySelector<HTMLElement>('li[role^=menuitem]')?.focus()
  if (surface !== undefined) {
    const keyOf = (li: HTMLElement): string | undefined => li.dataset.rowId
    const redraw = (): void => {
      if (!menu.isConnected) return
      const t0 = performance.now()
      barStats.menuRedraws++
      // What was open and focused, by action id: the row may have moved (to the quick rows, under "Ocultos ›").
      const open = menu.querySelector<HTMLElement>(':scope > li.sub[aria-expanded=true]')
      const openKey = open ? keyOf(open) : undefined
      const focused = document.activeElement instanceof HTMLElement && menu.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('li') : null
      const focusKey = focused ? keyOf(focused) : undefined
      const { left, top } = menu.getBoundingClientRect()
      submenus?.closeAll()
      draw()
      clamp(left, top)
      const again = openKey ? [...menu.querySelectorAll<HTMLElement>(':scope > li.sub')].find(li => keyOf(li) === openKey) : undefined
      if (again) submenus!.open(again)
      const scope = again?.querySelector<HTMLElement>(':scope > ul.submenu')
      const find = (root: ParentNode | null | undefined): HTMLElement | undefined => focusKey ? [...(root?.querySelectorAll<HTMLElement>(':scope > li[role^=menuitem]') ?? [])].find(li => keyOf(li) === focusKey) : undefined
      ;(find(scope) ?? find(menu) ?? menu.querySelector<HTMLElement>('li[role^=menuitem]'))?.focus({ preventScroll: true })
      barStats.menuRedrawMs += performance.now() - t0
    }
    unfollow = onMenuStateChange(change => { if (change.touches(surface)) redraw() })
  }
  return { element: menu, close: () => close(false) }
}

/** How a mark looks on a row: its icon off and on (filled), and what clicking it does. */
const MARK_LOOK: Record<Mark, { off: IconName; on: IconName; set: string; unset: string }> = {
  hide: { off: 'eye-slash', on: 'eye-slash-fill', set: 'Ocultar do menu', unset: 'Mostrar no menu' },
  pin: { off: 'push-pin', on: 'push-pin-fill', set: 'Pôr na faixa de ícones', unset: 'Tirar da faixa de ícones' },
  star: { off: 'star', on: 'star-fill', set: 'Pôr nas linhas do topo', unset: 'Tirar das linhas do topo' },
}

/** What the strip needs to edit its pins in place: the surface, its level and preset, and how to close the menu around it. */
interface StripEdit { surface: string; customization: Customization; preset?: Pin[]; close(): void; opener?: HTMLElement }

/**
 * The strip of pins on top of a surface's menu: a button per pin (its icon; its label too when the pin asks for text or
 * has no icon), and the ⚙ at the far right, always there so the place of the settings never moves (when the level has
 * the editor: `settings` absent, no ⚙). A group pin opens its submenu below it. With `edit`, the right button on a pin
 * closes the menu and opens the pin's own (pin-menu.ts), and a pin drags to another place. A pin keeps its side: the left
 * ones stay at the left, the right ones are drawn at the right end, just before the ⚙.
 */
function menuStrip(pins: readonly TreeStripPin<MenuItem>[], run: (item: MenuItem) => void, settings: (() => void) | undefined, openGroup: (pin: TreeStripPin<MenuItem>, at: DOMRect) => void, edit?: StripEdit): HTMLElement {
  const li = document.createElement('li')
  li.className = 'ctx-strip'; li.setAttribute('role', 'group'); li.setAttribute('aria-label', 'Ações fixadas')
  const bar = document.createElement('div'); bar.className = 'ctx-pins'
  if (pins.length === 0) {
    const hint = document.createElement('span'); hint.className = 'ctx-pins-hint'
    hint.append('Fixe ações com', ...rowIcon('push-pin'))
    bar.append(hint)
  }
  const sides = stripBySide(pins)
  const sp = document.createElement('div'); sp.className = 'ctx-pins-sp'
  for (const pin of [...sides.left, ...sides.right]) {
    const { item } = pin
    const b = pinButton({
      label: item.label, icon: item.icon, ...(item.glyph ? { glyph: item.glyph } : {}), mode: pin.mode, text: pin.text, isGroup: pin.isGroup,
      ...(item.danger ? { danger: true } : {}), ...(item.disabled ? { disabled: true } : {}),
    }, b => { if (pin.isGroup) openGroup(pin, b.getBoundingClientRect()); else run(item) }, '', edit && ((_b, x, y) => {
      const target = { surface: edit.surface, id: pin.id, pin, sideField: 'menuSide' as const, icon: item.icon, ...(item.glyph ? { glyph: item.glyph } : {}), customization: edit.customization, ...(edit.preset ? { preset: edit.preset } : {}) }
      edit.close()
      openPinMenu(x, y, edit.opener, target)
    }))
    b.dataset.id = pin.id
    b.dataset.side = pin.menuSide
    // The elastic space between the sides sits before the first right pin: it is the drop target the bar's gap is.
    if (pin === sides.right[0]) bar.append(sp)
    bar.append(b)
  }
  // `bar` is still detached here, so ask the parent (not isConnected): a second append would move the spacer to the end.
  if (!sp.parentNode && pins.length > 0) bar.append(sp)
  if (edit) attachPinDrag({ container: bar, enabled: () => edit.customization.reorder, gap: () => sp, drop: (id, beforeId, side) => { void applyMovePin(edit.surface, id, beforeId, side, edit.preset, 'menuSide') } })
  if (settings) {
    const gear = document.createElement('button'); gear.type = 'button'; gear.className = 'ctx-pins-gear'
    gear.title = 'Ações rápidas…'; gear.setAttribute('aria-label', 'Ações rápidas…')
    gear.append(icon('sliders-horizontal'))
    gear.addEventListener('click', ev => { ev.stopPropagation(); settings() })
    bar.append(gear)
  }
  li.append(bar)
  return li
}

/** The editor of a surface's marks: the "Ações rápidas…" row and the ⚙ of the strip open it. */
function openQuickActions(surface: string): void {
  openQuickActionsScreen(surface) // false when the extension is off: the row and the ⚙ then only close the menu
}

/**
 * The pane menu: right-click on a tab and the "⋯" at the tab strip's right end (one source). Grouped: open
 * next to it, name and profile, the status bar and its folder entries, where it lives, close.
 */
function showTabMenu(slotId: string, x: number, y: number, opener?: HTMLElement, bar?: BarMenu): void {
  emblemSection = slotId
  try { showTabMenuOf(slotId, x, y, opener, bar) } finally { emblemSection = undefined }
}

/** The pane's menu (or the `rows` of a pinned group of an action bar) on the bar's own surface, without the strip: the bar is the strip. */
/** An extension's name as a person reads it (its manifest's `displayName`), for the surfaces its menus declare. */
const extDisplayName = (id: string): string => extensionCatalog().find(e => e.id === id)?.displayName ?? 'Extensão'

function showSlotMenuOn(surface: string, label: string, slotId: string, x: number, y: number, opener: HTMLElement, rows?: readonly ContextMenuRow[]): void {
  emblemSection = slotId
  try {
    findPanel(slotId)?.api.setActive()
    const items = rows ? fromExtMenu(rows) : basePaneEntries(slotId)
    if (items.length) showContextMenu(x, y, items, opener, undefined, { id: surface, label, strip: false, preset: true })
  } finally { emblemSection = undefined }
}

/** What a header's action bar asks of the pane's menu: a pinned group's `rows` alone, or the whole menu with the bar's own `lead` rows first. */
interface BarMenu { rows?: readonly ContextMenuRow[] | undefined; lead?: readonly ContextMenuRow[] | undefined; preset?: readonly Pin[] | undefined }

function showTabMenuOf(slotId: string, x: number, y: number, opener?: HTMLElement, bar?: BarMenu): void {
  // The header's action bar opens it on its own surface without the strip (the bar is the strip), or the rows of a pinned group.
  const surface: string | MenuSurface = bar ? { id: 'pane-header', label: 'Cabeçalho do painel', strip: false, preset: bar.preset ?? true } : 'tab'
  const rowsOf = (): MenuEntry[] => bar?.rows ? fromExtMenu(bar.rows) : [...(bar?.lead?.length ? [...fromExtMenu(bar.lead), SEP] : []), ...basePaneEntries(slotId)]
  const slot = slots.get(slotId)
  const panel = findPanel(slotId)
  if (!slot) {
    if (empties.has(slotId)) { panel?.api.setActive(); showContextMenu(x, y, rowsOf(), opener, undefined, surface); return }
    // Any other kind of pane shows its type's own menu (an extension's: the note, the previews, a placeholder), read as
    // data and completed with the core's floor (link, close); a type without a menu shows only the floor.
    if (!panel) return
    panel.api.setActive()
    showContextMenu(x, y, rowsOf(), opener, undefined, surface)
    return
  }
  panel?.api.setActive()
  showContextMenu(x, y, rowsOf(), opener, undefined, surface)
}

/** Labels shared by the core's menus and the pins read off menus drawn by pane types (which declare no pins). */
const MOVE_LABEL = 'Mover…'
/** The tab menu's row of a slot pane: peek at it (Alt+click). */
const PEEK_LABEL = 'Espiar'
const CLOSE_PANEL_LABEL = 'Fechar painel…'
/** The pins of the actions every pane menu has, for the menus pane types draw themselves: action id, its label, the pin. */
const COMMON_PINS: readonly { id: string; label: string; pin: MenuPin }[] = [
  { id: LINK_ID, label: LINK_LABEL, pin: 'icon' },
  { id: 'pane.close', label: CLOSE_PANEL_LABEL, pin: 'primary' },
  { id: TAB_CLOSE_ID, label: CLOSE_LABEL, pin: 'primary' },
]
/** The pin a pane type's row gets for being one of COMMON_PINS. */
function commonPinOf(e: MenuItem): MenuPin | undefined {
  return COMMON_PINS.find(c => isActionRow(e, c.id, c.label))?.pin
}

/** A pane type's own menu (the note's, the previews', a placeholder's) as data, read through showContextMenu. */
function typeMenuEntries(id: string): MenuEntry[] {
  if (!findPanel(id)) return []
  const type = liveTypeOf(paneTypes, id)
  const out: MenuEntry[] = []
  if (type?.tabMenu) {
    const section = padSection
    padSection = undefined
    menuCapture = out
    try { type.tabMenu(id, 0, 0) } catch (err) { console.error('tabMenu', err) } finally { menuCapture = undefined; padSection = section }
  }
  let pinned = out.map(e => { if (e === SEP || 'heading' in e || e.pin) return e; const pin = commonPinOf(e); return pin ? { ...e, pin } : e })
  // Every tab can be peeked at, as with Alt+click (the hint names it): the same card for any type. It sits in the
  // see/open group, before the floor (the close is always the last act).
  if (!pinned.some(e => e !== SEP && 'label' in e && isActionRow(e, PEEK_ID, PEEK_LABEL))) {
    const peek: MenuEntry = { id: PEEK_ID, icon: 'eye', label: PEEK_LABEL, pin: 'icon', trail: Object.assign(document.createElement('kbd'), { textContent: peekKey(IS_MAC) }), run: menuPeekRun(peekPane, id) }
    pinned = withRowBeforeFloor<MenuEntry>(pinned, SEP, peek)
  }
  return withTabMenuBasics<MenuEntry>(pinned, SEP, {
    link: { id: LINK_ID, icon: 'link', label: LINK_LABEL, pin: 'icon', run: () => copyPaneLink(id) },
    close: { id: TAB_CLOSE_ID, icon: 'x', label: CLOSE_LABEL, pin: 'primary', run: () => closeGuide(id) },
  })
}

/** The manager's primaries on a pane's menu. */
const FOCUS_GUIDE_LABEL = 'Focar guia'
const CLOSE_GUIDE_LABEL = 'Fechar guia'

/** "Renomear…" anywhere: the tab's own field (brought forward when out of view), else the pane type's own rename. */
async function renamePaneGesture(id: string): Promise<void> {
  if (!(await startTabRename(id))) liveTypeOf(paneTypes, id)?.rename?.(id)
}

/**
 * The "Identidade" block of a pane or an agent (identity-menu-rules.ts): "Renomear…" (`rename`, else the tab's field),
 * "Emblema…" and, for an agent, "Cor…" (both through `set-slot-identity` for a slot). Popovers open at `at()`, read when
 * the row runs. `only` keeps some of the rows. None for an unknown id.
 */
function identityRows(id: string, opts: { rename?: () => void; at?: () => { x: number; y: number }; only?: readonly IdentityKind[] } = {}): MenuItem[] {
  const live = !!findPanel(id)
  const isSlot = slots.has(id)
  const at = opts.at ?? focusedPoint
  const run: Record<Exclude<IdentityKind, 'labels'>, () => void> = {
    rename: opts.rename ?? (() => { void renamePaneGesture(id) }),
    emblem: () => { const p = at(); openEmblemMenu(id, p.x, p.y) },
    hue: () => { const p = at(); openHueMenu(id, p.x, p.y) },
  }
  return identityKinds({ canRename: live || isSlot, hasEmblem: live || isSlot, isSlot })
    .filter(k => !afar || (isSlot && k === 'rename')) // the emblem, the colour and the labels are kept in the PC's own files
    .filter(k => !opts.only || opts.only.includes(k))
    .map((k): MenuItem => {
      const row = { id: IDENTITY_IDS[k], icon: IDENTITY_ICONS[k], label: IDENTITY_LABELS[k] }
      return k === 'labels' ? labelsMenuRow(id, row, at) : { ...row, run: run[k] }
    })
}

/** The manager's `goLast` emblem, labels and colour rows, from the identity block. */
function identityParts(id: string, at: () => { x: number; y: number }): { emblem?: MenuEntry; labels?: MenuEntry; hue?: MenuEntry } {
  const rows = identityRows(id, { at, only: ['emblem', 'labels', 'hue'] })
  const emblem = rows.find(r => r.id === IDENTITY_IDS.emblem)
  const hue = rows.find(r => r.id === IDENTITY_IDS.hue)
  const labels = rows.find(r => r.id === IDENTITY_IDS.labels)
  return { ...(emblem ? { emblem } : {}), ...(labels ? { labels } : {}), ...(hue ? { hue } : {}) }
}

/** Which row of the identity block a menu entry is, by id (or `sameAs`) or, for a row without one, its label. */
function identityKindOfEntry(e: MenuEntry): IdentityKind | undefined {
  if (e === SEP || 'heading' in e) return undefined
  return (Object.keys(IDENTITY_IDS) as IdentityKind[]).find(k => isActionRow(e, IDENTITY_IDS[k], IDENTITY_LABELS[k]))
}

/**
 * The menu of a pane as its tab shows it, or as a view that lists panes apart from their tabs shows it (TabMenuOptions
 * 'manager'): the same menu after "Focar guia" and "Fechar guia", which are then its only primaries ("Fechar painel…"
 * stays in the menu without a pin). A pane that is not live has no menu (a closed owner's frame is mounted first:
 * TetherUi.pads.panelFrames.mount).
 */
function paneMenuEntries(id: string, opts: TabMenuOptions = {}, at: () => { x: number; y: number } = focusedPoint): MenuEntry[] {
  if (!findPanel(id)) return []
  const base = basePaneEntries(id, opts.from === 'manager')
  if (opts.from !== 'manager') return base
  const owner = framePadOf(id)?.panelId
  const canFocus = !owner || !!findPanel(owner) || !!liveTypeOf(paneTypes, owner)?.closedEntry?.(owner)
  const focus: MenuItem = { id: 'tab.focus', icon: 'arrow-right', label: FOCUS_GUIDE_LABEL, pin: 'primary', run: () => focusGuide(id), ...(canFocus ? {} : { disabled: true, tip: 'O painel dono desta guia não existe mais: mova a guia para outro lugar' }) }
  const close: MenuItem = { id: TAB_CLOSE_ID, icon: 'x', label: CLOSE_GUIDE_LABEL, pin: 'primary', run: () => closeGuide(id) }
  const rest = base.map((e): MenuEntry => {
    if (e === SEP || 'heading' in e || e.pin !== 'primary') return e
    const { pin: _pin, ...unpinned } = e
    return unpinned
  })
  if (!opts.rename && !opts.extra?.length && !opts.goLast) return [focus, close, SEP, ...rest]
  // A pane type with its own rename (the note renames its file) keeps its row.
  const renameRun = opts.rename && !hasOwnRename(liveTypeOf(paneTypes, id), slots.has(id)) ? opts.rename : undefined
  const renameRow = renameRun ? { id: 'pane.rename', icon: 'pencil-simple' as const, label: 'Renomear…', run: () => renameRun() } : undefined
  const full = opts.goLast ? {
    go: { ...focus, id: 'tab.go', label: GO_PANE_LABEL },
    close: { id: TAB_CLOSE_ID, icon: 'x' as const, label: CLOSE_GUIDE_LABEL, run: () => closeGuide(id) },
    ...(asleepPanes.has(id) && slots.has(id) ? { wake: { id: 'tab.wake', icon: 'sun' as const, label: WAKE_PANE_LABEL, run: () => { void startSlot(id).then(a => opts.onWake?.(a)) } } } : {}),
    // The identity block's emblem, labels and colour (identity-menu-rules.ts); its rename is the menu's own row (renameRow).
    ...identityParts(id, at),
  } : undefined
  if (full && opts.groups) {
    const g = opts.groups
    // The ownership rows come apart from the pane's own (basePaneEntries puts them on top), for their own block.
    const top = fromExtMenu(door.paneMenuTop(describePane(id), true).map(r => (r !== 'sep' && !('heading' in r) && r.pin === 'primary' ? { ...r, pin: 'icon' as const } : r)))
    const own = basePaneEntries(id, true, false).map((e): MenuEntry => {
      if (e === SEP || 'heading' in e || e.pin !== 'primary') return e
      const { pin: _pin, ...unpinned } = e
      return unpinned
    })
    const peekRow: MenuEntry | undefined = g.peek ? { id: PEEK_ID, icon: 'eye', label: PEEK_LABEL, pin: 'icon', ...(g.peekHint ? { trail: Object.assign(document.createElement('kbd'), { textContent: g.peekHint }) } : {}), run: () => g.peek?.() } : undefined
    return managerGroupedEntries<MenuEntry>(own, top, {
      ...(renameRow ? { rename: renameRow } : {}),
      extra: fromExtMenu(opts.extra ?? []),
      goLast: full,
    }, {
      heading: text => ({ heading: text }),
      headingOf: e => (e !== SEP && 'heading' in e ? e.heading : undefined),
      owner: g.owner,
      ...(g.agent !== undefined ? { agent: g.agent } : {}),
      ...(peekRow ? { peek: peekRow } : {}),
    }, SEP, itemOfEntry)
  }
  return managerPaneEntries<MenuEntry>(rest, [focus, close], {
    ...(renameRow ? { rename: renameRow } : {}),
    extra: fromExtMenu(opts.extra ?? []),
    ...(full ? { goLast: full } : {}),
  }, SEP, itemOfEntry)
}

/**
 * A pane's own menu as its tab shows it: the slot's, the empty pane's or the pane type's, with the extensions' rows
 * (TetherUi.panes.tabMenu) before its floor.
 */
function basePaneEntries(id: string, forManager = false, withTop = true): MenuEntry[] {
  const slot = slots.get(id)
  // An agent's tab menu is in groups; a manager's keeps the flat rows its rules reshape by id (manager-menu-rules.ts).
  if (slot && !forManager) return slotGroupedEntries(slot)
  // Any other pane type's tab menu is in the same groups (its own rows with no group stay in the root).
  if (!slot && !forManager && !empties.has(id)) return typeGroupedEntries(id)
  const own = slot ? slotMenuEntries(slot) : empties.has(id) ? emptyMenuEntries(id) : typeMenuEntries(id)
  const pane = describePane(id)
  // In a manager an extension's `primary` is an icon: the two primaries of its bar are the guide's own (and a `highlight`).
  const ext = (rows: ContextMenuRow[]): MenuEntry[] => fromExtMenu(forManager ? rows.map(r => (r !== 'sep' && !('heading' in r) && r.pin === 'primary' ? { ...r, pin: 'icon' as const } : r)) : rows)
  const withFloor = withPaneMenuItems<MenuEntry>(own, ext(door.paneMenuItems(pane, forManager)), SEP, e => e !== SEP && 'label' in e && (isLinkRow(e) || isCloseRow(e)))
  return withTop ? withPaneMenuTop<MenuEntry>(withFloor, ext(door.paneMenuTop(pane, forManager)), SEP) : withFloor
}

/**
 * An extension's menu rows (items, separators, headings, submenus at any depth) as the core's menu entries, each with its id.
 * `ext`: the extension that gave the rows, when the caller knows it: a row without an id gets one derived from it and its
 * label (menu-row-ids.ts). Rows that went through the door's providers have theirs already.
 */
function fromExtMenu(rows: readonly ContextMenuRow[], ext?: string): MenuEntry[] {
  const entries = ext ? withExtRowIds(rows, ext) : rows
  return entries.map((e): MenuEntry => {
    if (e === 'sep') return SEP
    if ('heading' in e) return { heading: String(e.heading) }
    const { children, hint, agent, ...item } = e
    // The row's own mark of state wins over the gesture's hint.
    const trail = item.trail ?? (hint ? Object.assign(document.createElement('kbd'), { textContent: hint }) : undefined)
    // A row drawn by a character (glyph) shows it between its icon (none) and its label; the pin draws it as its icon.
    const lead = agent !== undefined ? leadOf(agent) : item.glyph ? { lead: glyphMark(item.glyph, 'ctx-glyph') } : {}
    return { ...item, icon: item.icon as IconName, ...(trail ? { trail } : {}), ...lead, ...(Array.isArray(children) ? { children: fromExtMenu(children) } : {}) }
  })
}

/** The core's menu entries as an extension reads them (headings left out), submenus included. */
function toExtEntries(entries: readonly MenuEntry[]): ContextMenuEntry[] {
  return entries.flatMap((e): ContextMenuEntry[] => {
    if (e === SEP) return ['sep']
    if ('heading' in e) return []
    return [e.children ? { ...e, children: toExtEntries(e.children) } : e]
  })
}

/** An entry's action id (none for a separator, a heading or a row without one). */
function idOfEntry(e: MenuEntry): string | undefined {
  return e === SEP || 'heading' in e ? undefined : e.id
}

/** An entry's row as it is (its id, its label, the mark of a derived id), or none for a separator or a heading. */
function itemOfEntry(e: MenuEntry): MenuItem | undefined {
  return e === SEP || 'heading' in e ? undefined : e
}

/**
 * The rows `showTabMenu` shows, as data: the pane's menu with the identity block's emblem and colour in, as the tab's menu
 * draws them (an extension's bar "⋯" that shows these rows gets the same layout). A manager's menu has its own.
 */
function tabMenuData(id: string, opts?: TabMenuOptions): MenuEntry[] {
  const rows = paneMenuEntries(id, opts)
  if (opts?.from === 'manager' || rows.length === 0) return rows
  return withIdentityBlock<MenuEntry>(rows, identityRows(id, { only: ['emblem', 'labels', 'hue'] }), SEP, identityKindOfEntry, e => PANE_MENU_OPS.identityOf(e) === 'peek')
}

/** `tabMenuData` as an extension's rows (headings left out): what `ui.panes.tabMenuEntries` gives, and a guide's bar reads. */
function tabMenuRowsOf(id: string, opts?: TabMenuOptions): ContextMenuEntry[] {
  return tabMenuData(id, opts).flatMap((e): ContextMenuEntry[] => e === SEP ? ['sep'] : 'heading' in e ? [] : [e])
}

/** The menu of `paneMenuEntries` at page coordinates; it does not activate the pane (the view that asked keeps its state). */
function showPaneMenu(id: string, x: number, y: number, opener?: HTMLElement, opts?: TabMenuOptions): void {
  const items = paneMenuEntries(id, opts, () => ({ x, y }))
  if (items.length) showContextMenu(x, y, items, opener)
}

/** The rows an agent's extensions put in its tab menu (`agents.tabMenu`), a provider at a time; none for a shell. */
function agentProviderRows(slot: SlotState): { name: string; rows: MenuEntry[] }[] {
  if (slot.kind === 'shell') return []
  return [...agentTabMenuProviders].map(p => {
    try { return { name: p.name, rows: fromExtMenu(p.fn(slot.slotId), p.ext) } } catch (err) { console.error('agents.tabMenu', err); return { name: p.name, rows: [] } }
  })
}

/** The rows of a slot pane's tab menu by what they are: the flat menu (a manager's) and the grouped one (the tab's) are made of the same rows. */
function slotMenuRows(slot: SlotState) {
  const { slotId } = slot
  const panel = findPanel(slotId)
  return {
    newPanel: [
      { id: 'pane.new', icon: 'plus', label: NEW_PANEL_LABEL, run: () => { void openNewDialog({ reference: slotId }) } },
      { id: 'pane.duplicate.pane.right', icon: 'copy', label: `${DUPLICATE_LABEL} ${PLACEMENT_LABEL.right}`, run: () => { void duplicatePanel(slotId, { level: 'pane', placement: 'right' }) } },
      { id: 'pane.duplicate.pane.below', icon: 'copy', label: `${DUPLICATE_LABEL} ${PLACEMENT_LABEL.below}`, run: () => { void duplicatePanel(slotId, { level: 'pane', placement: 'below' }) } },
      { id: 'pane.new-at-frame-edge', icon: 'square-half', label: 'Novo painel na borda do quadro…', run: () => { void openNewDialog({ reference: slotId, target: { level: 'frame', placement: 'right' } }) } },
      { id: 'frame.new', icon: 'columns', label: `${NEW_FRAME_LABEL}…`, run: () => { void openNewDialog({ reference: slotId, target: { level: 'desk', placement: 'right' } }) } },
    ] as MenuEntry[],
    rename: { id: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run: () => { void startTabRename(slotId) } } as MenuEntry,
    profile: { id: 'pane.switch-profile', icon: 'sliders-horizontal', label: 'Trocar perfil…', standalone: true, run: () => { void switchProfile(slotId) } } as MenuEntry,
    restart: restartMenuEntry(slotId),
    suspend: suspendMenuEntry(slotId),
    noSuspend: noSuspendMenuEntry(slotId),
    hibernate: hibernateMenuEntry(slotId),
    unread: unreadMenuEntry(slotId),
    details: { id: 'pane.details', icon: 'rows', label: detailsLabel(detailsOpen(panel?.params)), run: () => togglePaneDetails(slotId) } as MenuEntry,
    folder: [
      { id: LINK_ID, icon: 'link', label: LINK_LABEL, pin: 'icon', standalone: true, run: () => copyPaneLink(slotId) },
      { id: 'pane.copy-folder', icon: 'copy', label: 'Copiar pasta', standalone: true, run: () => copyFolder(slotId) },
      { id: 'pane.open-folder', icon: 'folder-open', label: 'Abrir pasta no Explorer', standalone: true, run: () => openFolder(slotId) },
    ] as MenuEntry[],
    // The same gesture as Alt+click on the tab (the hint names it): every key has a menu row. With the navigation row "Mover…".
    peek: { id: PEEK_ID, icon: 'eye', label: PEEK_LABEL, pin: 'icon', trail: Object.assign(document.createElement('kbd'), { textContent: peekKey(IS_MAC) }), run: () => { if (findPanel(slotId)) menuPeekRun(peekPane, slotId)(); else peek(slotId) } } as MenuEntry,
    move: { id: 'pane.move', icon: 'arrow-square-out', label: MOVE_LABEL, run: () => { void openMove(slotId) } } as MenuEntry,
    close: { id: 'pane.close', icon: 'x', label: CLOSE_PANEL_LABEL, pin: 'primary', run: () => { void closePanel(slotId) } } as MenuEntry,
  }
}

/** A slot pane's tab menu (agent, terminal), whether its tab is open or closed, flat: what a manager's menu reshapes by label. */
function slotMenuEntries(slot: SlotState): MenuEntry[] {
  const r = slotMenuRows(slot)
  const fromExtensions = agentProviderRows(slot).flatMap(p => p.rows)
  if (fromExtensions.length > 0) fromExtensions.push(SEP)
  return [
    ...r.newPanel, SEP,
    r.rename, r.profile, ...r.restart, ...r.suspend, ...r.noSuspend, ...r.hibernate, ...r.unread, SEP,
    r.details, ...r.folder, SEP,
    r.peek, r.move, SEP,
    ...fromExtensions,
    r.close,
  ]
}

/** What the tab menu's groups need to know of its rows. */
const TAB_MENU_OPS: TabMenuOps<MenuEntry> = {
  sep: SEP,
  isSep: e => e === SEP,
  isHeading: e => e !== SEP && 'heading' in e,
  isSubmenu: e => e !== SEP && 'children' in e && !!e.children,
  groupOf: e => (e !== SEP && 'label' in e ? e.group : undefined),
  submenu: (label, icon, children) => ({ id: groupId(label), icon: icon as IconName, label, run: () => {}, children }),
}

/** What a pane type's menu in groups needs to know of its rows besides TAB_MENU_OPS: the core's actions, by id or `sameAs`. */
const PANE_MENU_OPS: PaneMenuOps<MenuEntry> = {
  ...TAB_MENU_OPS,
  identityOf: e => {
    if (e === SEP || 'heading' in e) return undefined
    if (isActionRow(e, 'pane.rename', 'Renomear…')) return 'rename'
    if (isActionRow(e, PEEK_ID, PEEK_LABEL)) return 'peek'
    return isActionRow(e, 'pane.move', MOVE_LABEL) ? 'move' : undefined
  },
  isLink: e => e !== SEP && 'label' in e && isLinkRow(e),
  isLast: e => e !== SEP && 'label' in e && (isCloseRow(e) || e.danger === true),
}

/**
 * A pane type's tab menu (note, channel, browser, previews…) in groups (tab-menu-groups.ts groupedPaneMenu): the type's rows
 * with the core's floor, the extensions' rows by provider. None for a pane that is not live.
 */
function typeGroupedEntries(id: string): MenuEntry[] {
  const rows = typeMenuEntries(id)
  if (rows.length === 0) return []
  const pane = describePane(id)
  return groupedPaneMenu<MenuEntry>({
    top: tidyRows(fromExtMenu(door.paneMenuTop(pane))),
    rows,
    providers: door.paneMenuSources(pane).map(p => ({ name: p.name, rows: fromExtMenu(p.rows) })),
    ...(liveTypeOf(paneTypes, id)?.keepsMenuSeparators ? { keepSeparators: true } : {}),
  }, PANE_MENU_OPS)
}

/** The pad's rows (padMenuEntries) as one submenu named for the pad, with a stable id; none when the pad has no rows. */
function padSubmenu(id: string): MenuItem | undefined {
  const rows = tidyRows(padMenuEntries(id).filter(e => e === SEP || !('heading' in e)))
  if (rows.length === 0) return undefined
  const pad = padRegistry.get(id)
  // The app pins the group in the bar of a pad that holds panes (tab-strip.ts): there it says which pad this is.
  return { id: groupId(`pad:${id}`), icon: (pad?.icon ?? 'sidebar-simple') as IconName, label: sidebars?.padTitle(id) ?? id, pin: 'icon', run: () => {}, children: rows }
}

/**
 * A slot pane's tab menu in groups (tab-menu-groups.ts): a few rows and submenus instead of a column of thirty. The extensions'
 * rows of an agent tab (`panes.tabMenu` and `agents.tabMenu`) go to the group they ask for, else to a submenu of their own.
 */
function slotGroupedEntries(slot: SlotState): MenuEntry[] {
  const r = slotMenuRows(slot)
  const pane = describePane(slot.slotId)
  const stopNow: MenuEntry[] = offersStopNow(isNarrow(), slot)
    ? [{ id: 'phone.stop-agent', icon: 'stop-circle', label: 'Parar agora', run: () => { void stopAgent(stopHost(), slot.slotId, panelTitle(slot)) } }]
    : []
  return groupedTabMenu<MenuEntry>({
    top: [...stopNow, ...tidyRows(fromExtMenu(door.paneMenuTop(pane)))],
    identity: [r.rename, r.peek, r.move, ...r.restart, ...r.unread],
    core: {
      new: r.newPanel,
      sleep: [...r.suspend, ...r.hibernate, ...r.noSuspend],
      folder: r.folder,
      settings: [r.profile, r.details],
    },
    providers: [...agentProviderRows(slot), ...door.paneMenuSources(pane).map(p => ({ name: p.name, rows: fromExtMenu(p.rows) }))],
    close: [r.close],
  }, TAB_MENU_OPS)
}

/** Leading, trailing and doubled separators of `rows` removed. */
function tidyRows(rows: readonly MenuEntry[]): MenuEntry[] {
  const out: MenuEntry[] = []
  for (const e of rows) if (!(e === SEP && (out.length === 0 || out[out.length - 1] === SEP))) out.push(e)
  while (out[out.length - 1] === SEP) out.pop()
  return out
}

/** The empty pane's tab menu: new things next to it, where it lives, close. */
function emptyMenuEntries(id: string): MenuEntry[] {
  return [
    { id: 'pane.new', icon: 'plus', label: NEW_PANEL_LABEL, run: () => { void openNewDialog({ reference: id }) } },
    { id: 'pane.split-empty.pane.right', icon: 'plus', label: `${SPLIT_EMPTY_LABEL} ${PLACEMENT_LABEL.right} ${EMPTY_SUFFIX}`, run: () => { void splitEmpty({ level: 'pane', placement: 'right' }, 'layout', id) } },
    { id: 'pane.split-empty.pane.below', icon: 'plus', label: `${SPLIT_EMPTY_LABEL} ${PLACEMENT_LABEL.below} ${EMPTY_SUFFIX}`, run: () => { void splitEmpty({ level: 'pane', placement: 'below' }, 'layout', id) } },
    SEP,
    { id: 'pane.move', icon: 'arrow-square-out', label: MOVE_LABEL, run: () => { void openMove(id) } },
    SEP,
    { id: TAB_CLOSE_ID, icon: 'x', label: 'Fechar', run: () => { const p = findPanel(id); if (p) removeAnyPanel(p) } },
  ]
}

// ---------- empty panes (F5) ----------
// An empty pane is a reserved place with the chooser inside (app/renderer/empty-panel.ts). It is born beside a
// pane (the chord, the palette), at a frame's or the desk's edge (the palette, the chooser's "Vazio"), or in a new
// desk; it lives in layout.json like any pane and comes back after a restart. Picking something in it replaces it
// in the same group and at the same index.

/** An empty pane relative to `reference` (the active pane when absent), suggesting that pane's folder. `add`: born from a "+" (Esc closes it). */
function addEmptyPanel(target?: Target, reference?: string, cwd = paneCwdOf(reference), origin: EmptyOrigin = 'layout', blank = target?.level === 'desk'): IDockviewPanel {
  const panel = addPaneOptions(emptyPanelOptions(cwd, origin, blank), target, reference)
  scheduleSave()
  requestAnimationFrame(() => focusPane(panel.id))
  return panel
}

/** The "+" of a group's tab strip: an empty pane as a new tab beside `reference`, a request in progress (origin `add`). */
function newTabBeside(reference: string): IDockviewPanel | undefined {
  const own = systemNewTabOf(desks.deskOf(reference), systemDeskNewTab)
  if (own) { own(); return undefined }
  return addEmptyPanel({ level: 'pane', placement: 'within' }, reference, paneCwdOf(reference), 'add')
}

/** Ctrl+N (pane.new-tab): a new empty tab in the active group; with no pane at all, simply the first pane (still a request: Esc closes it). */
function newTab(): void {
  const own = systemNewTabOf(desks.activeDeskId, systemDeskNewTab)
  if (own) { own(); return }
  const reference = currentDesk().activePanel?.id
  if (reference && findPanel(reference)) newTabBeside(reference)
  else addEmptyPanel(undefined, undefined, undefined, 'add')
}

/** The keyboard/palette/menu form: an empty pane relative to the active pane (with none, simply the first). `add` from the chord (a request), `layout` otherwise. */
function splitEmpty(target: Target, origin: EmptyOrigin = 'layout', reference = currentDesk().activePanel?.id): void {
  const stillThere = reference && findPanel(reference) ? reference : undefined
  addEmptyPanel(stillThere ? target : undefined, stillThere, paneCwdOf(stillThere), origin)
}

/** Afar: a new desk is born on the PC, at the end of the row, and the person goes to it once it is told here. */
let goingTo: string | undefined
async function createOnPc(go: boolean): Promise<void> {
  const r = await pc!.act({ act: 'desks.create', name: nextDeskName(desks.desks), color: nextDeskColor(desks.desks) }, 'A mesa não foi criada.')
  if (!r.ok || r.deskId === undefined || !go) return
  goingTo = r.deskId
  goToBorn()
}
function goToBorn(): void {
  if (goingTo === undefined || !desks.desks.some(d => d.id === goingTo)) return
  const id = goingTo
  goingTo = undefined
  desks.switchTo(id)
}

/** "Nova mesa vazia": a desk after the current one with one empty pane (the active pane's folder suggested). */
function newEmptyDesk(): void {
  createBlankDesk('after')
}

/** A new desk whose one frame starts blank ("Abrir algo aqui"): the layout is being drawn, what opens there comes later. */
function createBlankDesk(side: 'before' | 'after', relativeTo?: string, opts?: { stay?: boolean }): string {
  if (pc) { void createOnPc(opts?.stay !== true); return '' }
  const cwd = paneCwdOf(currentDesk().activePanel?.id)
  // `stay`: a manager creates it beside a desk it lists; the person stays where she is (no switch, no focus).
  if (opts?.stay) {
    const created = desks.create(side, relativeTo, { activate: false })
    desks.desk(created)?.addPanel(emptyPanelOptions(cwd, 'layout', true))
    scheduleSave()
    renderStrip()
    return created
  }
  const id = desks.create(side, relativeTo)
  setFocusedPad(undefined)
  const panel = desks.active.addPanel(emptyPanelOptions(cwd, 'layout', true))
  panel.api.setActive()
  scheduleSave()
  requestAnimationFrame(() => focusPane(panel.id))
  return id
}

/**
 * Resolves what the person picked in a chooser into the pane to add: a slot created by the daemon, an empty pane, or
 * what an extension's item resolves into (a note file prepared or picked). `undefined` when nothing is to be added (a file dialog cancelled, a note
 * already open and now focused); `{ error }` with the message to show in the chooser.
 */
async function resolveChoice(choice: Choice, cwd: string, destination?: ChooserDestination, name?: string, ext?: SlotCreateExt, deskId?: string, grid?: Grid, call?: string): Promise<ChoiceResolution> {
  if (choice.profile) {
    // "Abrir com ajuste" (chooser-adjust.ts): saved as a new profile first and opened by it, or opened by the profile with
    // the edited args in place of its own for this slot only (`launchArgs`: tetherd keeps the profile's env and engine).
    // The profile picked is never changed.
    const adjusted = choice.adjusted
    let profileId = choice.profile.id
    if (adjusted?.save) {
      const saved = await window.tether.saveProfile(adjusted.save)
      if (!saved.ok) return { error: `O perfil novo não foi salvo: ${saved.message}` }
      await loadProfiles()
      profileId = saved.profile.id
    }
    const once = adjusted && !adjusted.save ? { launchArgs: adjusted.args } : {}
    const reply = await window.tether.request({ t: 'create', kind: choice.profile.agent, cwd, start: true, profileId, ...once, ...(name ? { name } : {}), ...(ext ? { ext } : {}), ...gridFields(grid), ...(call !== undefined ? { call } : {}) })
    if (reply.t === 'error' || !reply.slot) return { error: reply.t === 'error' ? reply.message : 'o daemon não devolveu o slot' }
    await noteHabit(deskId, cwd, profileId)
    recentProfiles = rememberProfile(recentProfiles, profileId)
    notifyCreateItems()
    slots.set(reply.slot.slotId, reply.slot)
    return { options: slotPanelOptions(reply.slot) }
  }
  if (choice.kind === 'empty') {
    if (cwd) await noteHabit(deskId, cwd)
    return { options: emptyPanelOptions(cwd || undefined) }
  }
  if (choice.kind === ACCOUNT_KIND) {
    const agent = await yourAgents.launch(choice.ref, choice.allowed)
    if ('error' in agent) return agent
    const reply = await window.tether.request({ t: 'create', kind: agent.kind, cwd, start: true, name: agent.name, args: agent.args, ...(ext ? { ext } : {}), ...gridFields(grid), ...(call !== undefined ? { call } : {}) })
    if (reply.t === 'error' || !reply.slot) return { error: reply.t === 'error' ? reply.message : 'o daemon não devolveu o slot' }
    await noteHabit(deskId, cwd)
    slots.set(reply.slot.slotId, reply.slot)
    return { options: slotPanelOptions(reply.slot) }
  }
  // An item an extension contributes (the note's "Nova nota", "Abrir nota…"): its own resolver.
  const resolve = chooserResolvers.get(choice.kind)
  if (!resolve) return { error: 'Este item vem de uma extensão que não está ligada.' }
  const r = await resolve(cwd, destination, deskId !== undefined ? { deskId } : undefined)
  if (r && !('error' in r) && cwd) await noteHabit(deskId, cwd)
  return r
}

// ---------- making panes in another desk (TetherUi.create) ----------
// The same rows and the same resolveChoice as "Novo painel…"; only the placing differs: placeOnDesk, never focusPane.

const createItemListeners = new Set<() => void>()
function notifyCreateItems(): void {
  for (const l of [...createItemListeners]) { try { l() } catch (err) { console.error('create.onDidChange', err) } }
}

/** Why `deskId` cannot receive a new pane (only awake queue desks do), in Portuguese; undefined when it can. */
function createTargetRefusal(deskId: string): string | undefined {
  const d = desks.desks.find(x => x.id === deskId)
  if (!d) return desks.systemDesks.some(x => x.id === deskId) ? 'Uma mesa de sistema não recebe guias novas.' : 'Essa mesa não existe mais.'
  if (d.asleep) return `A mesa está ${PANE_STATE_TEXT.asleep}: desperte-a antes de criar nela.`
  return undefined
}

/** A resolved choice into its desk; the item's `after` (the note's .gitignore question) runs without taking the keyboard. */
function placeCreated(r: { options: AddPanelOptions; after?: () => Promise<void> }, deskId: string, front: boolean | undefined, where?: { target?: Target; reference?: string }): CreateResult | { error: string } {
  // The desk may have gone (or fallen asleep) while the daemon answered.
  const refused = createTargetRefusal(deskId)
  const reference = where?.reference && desks.desk(deskId)?.getPanel(where.reference) ? where.reference : undefined
  const panel = refused ? undefined : where?.target ? placeAside(r.options, deskId, where.target, reference) : placeOnDesk(r.options, deskId, front === true, reference ? { reference } : undefined)
  if (!panel) return { error: refused ?? 'Essa mesa não existe mais.' }
  scheduleSave()
  if (r.after) r.after().catch(err => console.error('create: after', err))
  return { paneId: panel.id, deskId }
}

async function createSlotOn(spec: { deskId: string; kind: string; cwd: string; profileId?: string; name?: string; front?: boolean; ext?: SlotCreateExt; where?: { target?: Target; reference?: string }; call?: string }): Promise<CreateResult | { error: string }> {
  const refused = createTargetRefusal(spec.deskId)
  if (refused) return { error: refused }
  // No profile asked: the one the desk's habits suggest (core/desk-habits: its habit, the overall one, the engine's default, its first).
  const suggested = spec.profileId ? undefined : suggestProfile({ habits: await habitsFor(spec.deskId), profiles, engine: spec.kind })
  const profile = spec.profileId
    ? profiles.find(p => p.id === spec.profileId)
    : profiles.find(p => p.id === suggested)
  if (!profile) return { error: spec.profileId ? 'Esse perfil não existe mais.' : `Nenhum perfil de ${spec.kind}.` }
  if (profile.agent !== spec.kind) return { error: 'O perfil é de outro motor.' }
  const choice = choiceOf(profile.id, profiles)
  if (!choice) return { error: 'Esse perfil não existe mais.' }
  const name = spec.name?.trim()
  const r = await resolveChoice(choice, spec.cwd, undefined, name || undefined, spec.ext, spec.deskId, spec.where?.reference || spec.where?.target ? gridBeside(spec.where.reference, spec.where.target) : gridOnDesk(desks.desk(spec.deskId)), spec.call)
  if (!r) return { error: 'o daemon não devolveu o slot' }
  if ('error' in r) return r
  if (!('options' in r)) return { error: 'o daemon não devolveu o slot' }
  return placeCreated(r, spec.deskId, spec.front, spec.where)
}

async function createItemOn(spec: { deskId: string; itemId: string; cwd: string; destination?: ChooserDestination; front?: boolean }): Promise<CreateResult | { error: string } | undefined> {
  const refused = createTargetRefusal(spec.deskId)
  if (refused) return { error: refused }
  const choice = choiceOf(`${CHOICE_PREFIX}${spec.itemId}`, profiles)
  if (!choice || choice.profile) return { error: 'Este item vem de uma extensão que não está ligada.' }
  const r = await resolveChoice(choice, spec.cwd, spec.destination, undefined, undefined, spec.deskId)
  if (!r) return undefined
  if ('error' in r) return r
  if (!('options' in r)) return undefined
  return placeCreated(r, spec.deskId, spec.front)
}

/** A new queue desk that the person does not switch to (TetherUi.desks.create): one blank frame, named and coloured when asked. */
/**
 * A new agent desk (ext-api AgentDesks.create): empty, marked, after the last desk and not brought forward; it opens later
 * over the desk the person is on. Named "Mesa de <agent>".
 */
function createAgentDesk(agentName: string): string {
  const name = cleanDeskName(`Mesa de ${agentName}`) ?? 'Mesa de agente'
  const id = desks.create('after', desks.desks.at(-1)?.id, { activate: false, agent: true, name })
  scheduleSave()
  renderStrip()
  return id
}

function createDeskStaying(spec?: { after?: string; name?: string; color?: string }): string {
  if (afar) return ''
  // An unknown `after` (or a system desk in view) appends it at the end of the queue.
  const id = createBlankDesk('after', spec?.after ?? desks.activeDeskId, { stay: true })
  if (spec?.name) renameDeskTo(id, spec.name)
  if (spec?.color) desks.recolor(id, readDeskColor(spec.color))
  return id
}

// ---------- the rail's types: the sources' rows, a recognized path or address ----------

const isRailChoice = (c: Choice): boolean => c.kind.startsWith(SOURCE_PREFIX) || c.kind.startsWith(PASTE_PREFIX)

/** A file picked or pasted in the chooser: with its viewer (file-open.ts), as a tab of the place's group. */
async function openFileHere(path: string, place: ChooserPlace): Promise<ChoiceResolution> {
  const target = await window.tether.inspectFile(path)
  if (target.kind === 'missing') return { error: `O arquivo não existe: ${path}` }
  if (target.kind === 'folder') return { error: `É uma pasta, não um arquivo: ${path}` }
  await openFile(fileOpenHost, path, { side: false, root: dirName(path), ...(place.reference ? { reference: place.reference } : {}) })
  // A tab of it now: it took the place. None (the system's program opened it): nothing to put here.
  return panelOfFile(path) ? { placed: true } : { done: true }
}

/** A row of the rail's types: the source that gave it resolves it; a file row and a pasted path the core opens; a pasted address the browser. */
async function resolveRail(choice: Choice, place: ChooserPlace): Promise<ChoiceResolution> {
  const ref = choice.ref ?? ''
  if (choice.kind === `${PASTE_PREFIX}file`) return openFileHere(ref, place)
  if (choice.kind === `${PASTE_PREFIX}web`) {
    const web = (chooserSources.get('web') ?? []).find(src => src.openUrl)
    return web?.openUrl ? web.openUrl(ref, place) : { error: 'O Navegador está desligado: ligue a extensão para abrir endereços.' }
  }
  const scope = choice.kind.slice(SOURCE_PREFIX.length) as ChooserSourceScope
  for (const src of chooserSources.get(scope) ?? []) {
    // The row is looked up with the text that produced it (a source that answers by query lists other rows for another text).
    let rows: readonly { id: string; path?: string }[]
    try { rows = await src.items(choice.query ?? '') } catch (err) { return { error: `A fonte de ${scope} não respondeu (${err instanceof Error ? err.message : String(err)}): tente de novo.` } }
    const item = rows.find(i => i.id === ref)
    if (!item) continue
    if (item.path) return openFileHere(item.path, place)
    return src.open ? src.open(ref, place) : undefined
  }
  return { error: 'Este item não está mais disponível.' }
}

/** The core's own rows: "Escolher arquivo…" (the OS picker) and the app's screens that open as a tab. */
addChooserSource('file', {
  items: () => [{ id: 'pick', name: 'Escolher arquivo…', hint: 'qualquer arquivo; o tipo decide o visualizador', icon: 'folder-open', section: { label: 'Abrir', icon: 'file' }, primary: true, action: true, keywords: ['arquivo', 'file', 'abrir', 'pdf', 'imagem', 'codigo', 'html', 'caminho'], button: { verb: 'open', name: 'arquivo…' } }],
  open: async (_id, place) => {
    const picked = await window.tether.pickFile(place.cwd || undefined)
    return picked ? openFileHere(picked, place) : undefined
  },
})
addChooserSource('screen', {
  items: () => CHOOSER_SCREENS.filter(sc => paneTypes.get(sc.type)).map(sc => ({ id: sc.type, name: sc.name, hint: sc.hint, icon: sc.icon, keywords: sc.keywords, section: { label: 'Telas do tether', icon: 'gear-six' } })),
  open: async id => {
    const type = paneTypes.get(id)
    if (!type) return { error: 'Esta tela não está ligada.' }
    // A screen is one: an open tab of it is brought forward instead of a second.
    const tab = allPanes().find(p => typeOfPane(p.id) === type)
    if (tab) { revealPane(tab.id); return { done: true } }
    return { options: type.optionsOf({ id: `${type.idPrefix}${Date.now().toString(36)}` }) }
  },
})

/** "Seus agentes": one account for every chooser. What its conversations run on is turned on by the person's own click. */
const yourAgents = new YourAgents(window.tether, async bySignIn => {
  const error = await turnOnHere(ACCOUNT_ENGINE, bySignIn)
  for (const p of extensionsPanels.values()) void p.refresh()
  return error
})

/** What every chooser (inside a pane, in the popup) needs from the renderer. */
const chooserHost: ChooserHost = {
  profiles: () => yourAgents.offered(profiles),
  recentProfiles: () => recentProfiles,
  habits: deskId => habitsFor(deskId),
  pickFolder: initial => window.tether.pickFolder(initial),
  openProfiles: id => openProfiles(id),
  destinations: kind => chooserDestinations.get(kind),
  types: () => presentTypes(scope => (chooserSources.get(scope as ChooserSourceScope)?.length ?? 0) > 0),
  sources: () => [...chooserSources].flatMap(([scope, list]) => list.map(source => ({ scope, source }))),
  account: yourAgents,
}

/** What the empty panes need from the renderer. */
const emptyHost: EmptyHost = {
  ...chooserHost,
  deskOf: panel => desks.deskOf(panel.id),
  fill: async (panel, choice, cwd, destination) => {
    const deskId = desks.deskOf(panel.id)
    const r = isRailChoice(choice)
      ? await resolveRail(choice, { ...(deskId ? { deskId } : {}), reference: panel.id, target: { level: 'pane', placement: 'within' }, cwd })
      : await resolveChoice(choice, cwd, destination, undefined, undefined, deskId, gridInGroup(findPanel(panel.id)))
    if (!r) return undefined
    if ('error' in r) return r.error
    // The source put its own tab beside this pane: the place is taken, the empty pane goes.
    if ('placed' in r) { const p = findPanel(panel.id); if (p) removeAnyPanel(p); scheduleSave(); return undefined }
    // It acted elsewhere (an open tab brought forward, its own dialog): a "+" pane is withdrawn, a laid-out one stays.
    if ('done' in r) { const p = findPanel(panel.id); if (p && panel.origin === 'add') { removeAnyPanel(p); scheduleSave() } return undefined }
    const old = findPanel(panel.id)
    // The pane went away while the daemon answered: what was chosen still opens, where the person is.
    // The pane is replaced where it lives: a pad's frames, the drawer, or a desk.
    const holder = framePadOf(panel.id)?.desk ?? (inDrawer(panel.id) ? desks.desk(desks.deskOf(panel.id)!) ?? desks : desks)
    // A screen that lives only in a desk's main area is not put in a pad or the drawer: it opens in the desk (addPaneOptions).
    const confined = deskOnly(r.options.id, r.options.component) && (framePadOf(panel.id) !== undefined || inDrawer(panel.id))
    const replaced = old && !confined ? holder.replacePanel(panel.id, r.options) : undefined
    const added = replaced ?? addPaneOptions(r.options)
    added.api.setActive()
    scheduleSave()
    requestAnimationFrame(() => focusPane(added.id))
    if (r.after) { await r.after(); focusPane(added.id) }
    return undefined
  },
  cancel: (panel, origin) => {
    const p = findPanel(panel.id)
    if (!p) return
    if (origin === 'add') {
      // A request in progress is withdrawn: the pane goes, the keyboard lands on what the group shows next.
      removeAnyPanel(p)
      requestAnimationFrame(() => { const a = currentDesk().activePanel; if (a) focusPane(a.id) })
      return
    }
    // Laid out on purpose: the pane stays; the keyboard goes back to the pane that had it before.
    const back = activeHistory.find(id => id !== panel.id && findPanel(id))
    if (back) { findPanel(back)?.api.setActive(); focusPane(back) }
    else (document.activeElement as HTMLElement | null)?.blur()
  },
  expand: (panel, state) => { void openNewDialog({ context: { panel, state } }) },
  suggestFolder: panel => { const pad = framePadOf(panel.id); return pad ? padTargetCwd(pad) : undefined },
  onBlankChange: panel => {
    findPanel(panel.id)?.api.updateParameters(withEmpty(panel.cwd || undefined, panel.origin, panel.blank))
    scheduleSave()
  },
  onCwdChange: panel => {
    const p = findPanel(panel.id)
    if (!p) return
    p.api.updateParameters(withEmpty(panel.cwd || undefined, panel.origin, panel.blank))
    scheduleSave()
  },
}

/**
 * What following a link means, for every surface (app/renderer/link-open.ts): http(s) goes to the browser, a folder opens
 * in the Explorer, a file opens the way Ctrl+P opens it — from a terminal in the clicked pane's tab group (from a pad's
 * terminal in the Foco de Mesa), at the line and column the link names.
 */
function followLink(target: LinkTarget, origin: LinkOrigin): void {
  // A plain click on an address in text rendered to be read takes the row the person starred in its menu.
  if (origin.plain === true) {
    const { plain: _plain, ...rest } = origin
    const action = plainClickOf(target, linkMenuFacts(target, rest))
    if (action !== 'follow') { runLinkRow(action, target, rest); return }
    // "Abrir em guia, nesta mesa" starred by her own hand is that row: it wins over the quick view and the default desk.
    const starred = target.kind === 'external' && rest.plainOpens === true && plainClickChosen() === 'follow'
    origin = starred ? { ...rest, thisDesk: true } : rest
  }
  const how = howOf(origin)
  if (how === 'external') { openOutside(target); return }
  // `peek` / `view`: the target's quick view, small or large (link-preview-rules.ts decides which); none, it opens in a tab.
  const size = previewSizeOf(how)
  const preview = linkPreviewOf(target, linkPreviewFacts())
  if (preview && size) { showLinkPreview(preview, target, origin, size); return }
  // A link followed with the plain open gesture is seen first in the large quick view, with no desk (link-preview-rules.ts).
  if (preview && opensInQuickViewFirst(target, { ...origin, how }, preview, linkTargetNow(preview))) { showLinkPreview(preview, target, origin, 'large', true); return }
  openLinkInTab(target, origin)
}
setLinkHandler(followLink)
// Read ahead: the first plain click already knows the row she starred.
plainClickPref()

/** Whether the target of a preview already has a tab (its link then reveals it, as ever), or is a pane with nothing to show. */
function linkTargetNow(preview: LinkPreview): LinkTargetNow {
  switch (preview.kind) {
    case 'pane': {
      const hasTab = findPanel(preview.paneId) !== undefined
      const s = slots.get(preview.paneId)
      return { hasTab, ended: !hasTab && !(s && isLiveSlot(s)) }
    }
    case 'file': return { hasTab: panelOfFile(preview.path) !== undefined }
    case 'channel': return { hasTab: channelPaneOf(preview.channelId) !== undefined }
    default: return { hasTab: false }
  }
}

/**
 * `open`: an address in a tab of the tether's browser (the system's browser without it), a pane, note or channel in its tab, a
 * file the way Ctrl+P opens it. `desk`: the desk a file or a channel is born in, said by who asks ("Abrir em <desk>").
 */
function openLinkInTab(target: LinkTarget, origin: LinkOrigin, desk?: string): void {
  if (target.kind === 'external') {
    const browser = tetherBrowserOpener()
    if (!browser) { window.tether.openExternal(target.url); return }
    const originPane = origin.slotId ?? currentDesk().activePanel?.id
    // A followed link goes to the default desk, when there is one; else it opens in this desk (a tab in the group of the pane
    // the link is in). "Abrir ao lado" opens beside that pane, and a "nesta mesa" row in this desk.
    const home = linkHome({ side: origin.side, thisDesk: origin.thisDesk, navigation: origin.navigation, from: origin.slotId })
    browser.open(target.url, { ...browserPlacement(origin.side === true ? 'browser-side' : 'follow'), ...(originPane ? { originPane } : {}), ...(home ? { deskId: home } : {}) })
    return
  }
  if (target.kind === 'tether') { void followTetherLink(target.url, origin); return }
  if (target.kind === 'channel') {
    const home = channelPaneOf(target.id) ? undefined : desk ?? linkHome({ navigation: origin.navigation, from: origin.slotId })
    openChannelLink(target.id, home ? { deskId: home, front: true } : undefined)
    return
  }
  // An agent: its tab (a live one with no tab, its own card); a slot the app does not have live goes the tether://tab way (its dialogs).
  if (target.kind === 'agent') { if (!focusAgentPane(target.id)) void followTetherLink(tabUrl(target.id)); return }
  if (target.kind === 'speech') {
    const home = channelPaneOf(target.channel) ? undefined : desk ?? linkHome({ navigation: origin.navigation, from: origin.slotId })
    if (!home) { openSpeechLink(target.channel, target.seq); return }
    showSpeechNext(target.channel, target.seq)
    openChannelLink(target.channel, { deskId: home, front: true })
    return
  }
  const registered = registeredKindOf(target)
  // An issue goes through the one door of the kinds an extension serves; an effort stays as it was (its handler opens it, none: plain text).
  if (registered?.kind === 'issue') { void followRegisteredLink('issue', registered.id, registered.item, {}, origin); return }
  if (registered?.kind === 'board') { void followRegisteredLink('board', registered.id, undefined, {}, origin); return }
  if (registered?.kind === 'workflow') { void followRegisteredLink('workflow', registered.id, undefined, {}, origin); return }
  if (registered) { linkKindHandler(registered.kind)?.open(registered.id, origin); return }
  if (target.kind !== 'file') return
  if (target.isDirectory) {
    void window.tether.openPath(target.path).then(r => { if (!r.ok) void askDialog(fileOpenFailedSituation(r.message)) })
    return
  }
  const options = linkFileOptions(target, origin)
  const home = panelOfFile(target.path) ? undefined : desk ?? linkHome({ side: origin.side, navigation: origin.navigation, from: origin.slotId })
  if (!home) { void openFile(fileOpenHost, target.path, options); return }
  const { reference: _, ...elsewhere } = options
  void openFile(fileOpenHost, target.path, { ...elsewhere, deskId: home, front: true })
}

/** How a file link opens: from a terminal in the clicked pane's tab group (from a pad's terminal in the Foco de Mesa), at the line and column the link names. */
function linkFileOptions({ position, fragment }: { position?: LineColumn; fragment?: string }, origin: LinkOrigin): OpenFileOptions {
  const slotId = origin.slotId
  const reference = fileReferenceOf(origin, slotId !== undefined && framePadOf(slotId) !== undefined)
  const root = (slotId ? paneCwdOf(slotId) : undefined) ?? origin.baseDir ?? ''
  return { side: origin.side === true, root, ...(reference ? { reference } : {}), ...(position ? { position } : {}), ...(fragment ? { fragment } : {}) }
}

/** The pane type of the channels extension (its manifest's `paneTypes`): a channel's quick view builds one of it. */
const CHANNEL_PANE_TYPE = 'channel'

/** What link-preview-rules.ts needs to know about the app now. */
function linkPreviewFacts(): LinkPreviewFacts {
  return {
    paneLive: id => slots.has(id) || !!findPanel(id),
    channels: paneTypes.get(CHANNEL_PANE_TYPE) !== undefined,
    tetherBrowser: tetherBrowserOpener()?.peek !== undefined,
    kindPreview: kind => linkKindHandler(kind)?.preview !== undefined,
  }
}

/** Where a link's card docks: over the pane it was clicked in, growing over that pane's desk; undefined (modal) when unknown or gone. */
function linkDock(origin: LinkOrigin): { over: HTMLElement; quick: QuickFrame } | undefined {
  const over = origin.over
  if (!over?.isConnected) return undefined
  const area = over.closest<HTMLElement>('.desk') ?? over
  return { over, quick: { area, abilities: () => quickAbilities('desktop', false) } }
}

/**
 * The quick view of a link at that size (docked over the link's pane when known, else modal). `first`: the link was followed,
 * not espied ("Espiar" / "Visualizar"): the card's button that keeps it goes to the default desk (offerLink).
 */
function showLinkPreview(preview: LinkPreview, target: LinkTarget, origin: LinkOrigin, size: QuickSize, first = false): void {
  const dock = linkDock(origin)
  const offer = (paneId: string): void => { if (first) offerLink(paneId, preview, target, origin) }
  switch (preview.kind) {
    case 'pane': quickPane(preview.paneId, dock, size); offer(preview.paneId); return
    case 'url': {
      void tetherBrowserOpener()?.peek?.(preview.url).then(paneId => { if (paneId) { quickPane(paneId, dock, size); offer(paneId) } })
      return
    }
    case 'channel': {
      const type = paneTypes.get(CHANNEL_PANE_TYPE)
      const channel = channelRefs().find(c => c.id === preview.channelId)
      // A channel the extension does not know: opening says so.
      if (!type || !channel) { openLinkInTab(target, origin); return }
      // A speech link: the view the card lends or builds shows that speech.
      if (preview.seq !== undefined) showSpeechNext(channel.id, preview.seq)
      const shown = quickScreen(CHANNEL_PANE_TYPE, { id: `${type.idPrefix ?? ''}${channel.id}`, title: `#${channel.name}` }, dock, size)
      if (shown) offer(shown)
      return
    }
    case 'file': void quickFile(preview, target, origin, dock, size, offer, first); return
    case 'registered': linkKindHandler(preview.linkKind)?.preview?.(preview.id, { size, ...(dock ? { over: dock.over } : {}) })
  }
}

/**
 * A followed link's card: with a default desk its button says "Abrir em <desk>" and sends the target there. An address got a
 * tab of its own in the Browser desk for the card: that one moves to the desk picked, and closes if the card lets go of it unkept.
 */
function offerLink(paneId: string, preview: LinkPreview, target: LinkTarget, origin: LinkOrigin): void {
  const born = preview.kind === 'url' ? desks.deskOf(paneId) : undefined
  peekCard?.setLink({
    id: paneId,
    desk: () => defaultDesk(desks.desks),
    open: deskId => {
      if (born !== undefined) { moveLinkTab(paneId, deskId); return }
      if (preview.kind === 'pane') { openSlotOnDesk(paneId, deskId); return }
      // The desk on the screen needs no saying, unless the link's pane is elsewhere (a pad, the drawer) and would keep the tab.
      const onScreen = deskId === desks.activeDeskId && (origin.slotId === undefined || desks.deskOf(origin.slotId) === deskId)
      openLinkInTab(target, origin, onScreen ? undefined : deskId)
    },
    // A file or a channel keeps its line or speech, and its place beside the link's pane.
    ...(preview.kind === 'file' || preview.kind === 'channel' ? { here: () => openLinkInTab(target, origin) } : {}),
    ...(born === undefined ? {} : {
      tab: {
        places: { desks: () => desks.desks, currentDesk: () => desks.activeDeskId, openOnDesk: moveLinkTab, choosePlace: id => { void openMove(id) } },
        gone: () => closeUnkeptLinkTab(paneId, born),
      },
    }),
  })
}

/** The tab of an address kept in a desk: it leaves the Browser desk for that one, in front there; the person stays where she is. */
function moveLinkTab(paneId: string, deskId: string): void {
  if (!moveKeepingWork(liveTypeOf(paneTypes, paneId)?.work, () => paneContentOf(paneId), () => movePaneToDesk(paneId, deskId))) return
  scheduleSave()
  if (deskId === desks.activeDeskId) revealPane(paneId)
}

/**
 * The tab born for an address's card closes (as its ×, into the closed history) once the card let go of it and nothing kept it.
 * Looked at a turn later: kept is a tab moved elsewhere, brought to the screen, or back in the card.
 */
function closeUnkeptLinkTab(paneId: string, born: string): void {
  setTimeout(() => {
    const panel = findPanel(paneId)
    if (!panel || peekCard?.paneId === paneId || framePadOf(paneId) || desks.deskOf(paneId) !== born || tabInView(tabPlaceOf(paneId, panel))) return
    void closePanel(paneId)
  }, 0)
}

/** A pane in the card: docked over `dock` at `size`, or in the modal card (an agent with no tab: its own card, as always). */
function quickPane(paneId: string, dock: { over: HTMLElement; quick: QuickFrame } | undefined, size: QuickSize): void {
  if (!dock) { peekPane(paneId); return }
  peekPane(paneId, { over: dock.over, quick: dock.quick })
  if (peekCard?.paneId === paneId) peekCard.resize(size)
}

/** A pane of a slot-less type built for the card from a spec (peekNew; a tab with that id is lent instead). */
function quickScreen(typeId: string, spec: { id: string; title?: string; params?: Record<string, unknown> }, dock: { over: HTMLElement; quick: QuickFrame } | undefined, size: QuickSize): string | undefined {
  return peekNew(typeId, { ...spec, ...(dock ? { over: dock.over, quick: dock.quick, size } : {}) })
}

/**
 * A file's quick view: the pane "Abrir em guia" would show it in (the file openers' `paneFor`), its open tab lent or a copy
 * built, at the line and column of the link. A file with no such pane (binary, too large, gone, no opener) opens as Ctrl+click.
 */
async function quickFile(file: { path: string; position?: LineColumn; fragment?: string }, target: LinkTarget, origin: LinkOrigin, dock: { over: HTMLElement; quick: QuickFrame } | undefined, size: QuickSize, offer: (paneId: string) => void, first: boolean): Promise<void> {
  const pane = await filePaneFor(file.path, linkFileOptions(file, origin))
  // A followed link to a file whose tab turns out to exist reveals it, as ever.
  if (!pane || (first && pane.existing && findPanel(pane.existing))) { openLinkInTab(target, origin); return }
  let shown: string | undefined
  if (pane.existing && findPanel(pane.existing)) { quickPane(pane.existing, dock, size); shown = pane.existing }
  else shown = quickScreen(pane.typeId, { id: pane.id, ...(pane.title !== undefined ? { title: pane.title } : {}), ...(pane.params !== undefined ? { params: pane.params } : {}) }, dock, size)
  if (shown) { pane.reveal?.(shown); offer(shown) }
}

/** Which pane the openers would show a file in, without opening it: text, an image or a PDF only (the rest goes to the system's program). */
async function filePaneFor(path: string, opts: OpenFileOptions): Promise<FilePane | undefined> {
  const kind = (await window.tether.inspectFile(path)).kind
  const shows = kind === 'text' || (hasBinaryViewer(path) && kind !== 'missing' && kind !== 'folder')
  if (!shows) return undefined
  return fileOpeners.find(o => o.canOpen(path, opts))?.paneFor?.(path, opts)
}

/**
 * "Abrir fora do tether" (the middle button): an address in the system's browser, a file in the system's default program, a
 * folder in the system's file manager. A pane, a channel or a note has no outside: nothing happens.
 */
function openOutside(target: LinkTarget): void {
  if (target.kind === 'external') { window.tether.openExternal(target.url); return }
  if (target.kind !== 'file') return
  void window.tether.openPath(target.path).then(r => { if (!r.ok) void askDialog(fileOpenFailedSituation(r.message)) })
}

/** The context menu of a link (link-menu-rules.ts has the rows; each one calls the same opener Ctrl+click calls). */
function linkMenuEntries(target: LinkTarget, origin: LinkOrigin): MenuEntry[] {
  const plan = linkMenuPlan(target, linkMenuFacts(target, origin))
  // The stars of an address's rows: the row in force filled, the footer naming it; a star moves the default with the menu open.
  const starred = plan.filter((l): l is LinkMenuRow => typeof l === 'object' && 'action' in l && l.star !== undefined)
  const stars = starred.length ? plainClickStars(starred.find(r => r.star!.on)?.action, new Map(starred.map(r => [r.action, r.star!.long])), a => setPlainClickPref(normalizePlainClick(a))) : undefined
  return plan.map((line): MenuEntry => {
    if (line === 'sep') return SEP
    if ('heading' in line) return { heading: line.heading }
    // The footer: a line that acts on nothing; its text follows the star.
    if ('note' in line) return { id: 'link.plain-click', dynamic: true, icon: 'star' as IconName, label: '', inert: true, trail: stars?.note ?? Object.assign(document.createElement('span'), { textContent: line.note }), run: () => {} }
    const trail = line.hint ? Object.assign(document.createElement('kbd'), { textContent: line.hint }) : undefined
    // The star goes before the label, outside the slot of the menu's own marks (which the pointer swaps for them).
    const lead = line.star && stars ? stars.star(line) : undefined
    return { id: `link.${line.action}`, icon: line.icon as IconName, label: line.label, run: () => runLinkRow(line.action, target, origin), ...(trail ? { trail } : {}), ...(lead ? { lead } : {}) }
  })
}

/** What the plan needs to know about where the link came from: the folder of its tab and whether the explorer can show a file. */
function linkMenuFacts(target: LinkTarget, origin: LinkOrigin): LinkMenuFacts {
  const baseDir = (origin.slotId ? paneCwdOf(origin.slotId) : undefined) ?? origin.baseDir
  const bridgeBrowser = target.kind === 'external' ? bridgeOpener()?.browser() : undefined
  const preview = linkPreviewOf(target, linkPreviewFacts())
  const { navigation, side, thisDesk } = origin
  const quickFirst = !!preview && opensInQuickViewFirst(target, { how: 'open', navigation, side, thisDesk }, preview, linkTargetNow(preview))
  const starred = plainClickChosen()
  return {
    ...(bridgeBrowser ? { bridgeBrowser } : {}),
    ...(target.kind === 'external' && tetherBrowserOpener() ? { tetherBrowser: true } : {}),
    ...(registeredKindOf(target) && linkKindHandler(registeredKindOf(target)!.kind) ? { registered: true } : {}),
    ...(starred ? { plainClick: starred } : {}),
    ...(quickFirst ? { quickFirst: true } : {}),
    ...(origin.plainOpens ? { plainOpens: true } : {}),
    peekable: preview !== undefined, mac: IS_MAC, caseInsensitive: CASE_INSENSITIVE,
    ...(commands.all().some(c => c.id === 'explorer.reveal') ? { explorerRoots: projectFolders.map(f => f.path) } : {}),
    ...(baseDir ? { baseDir } : {}),
  }
}

function runLinkRow(action: LinkMenuAction, target: LinkTarget, origin: LinkOrigin): void {
  if (action === 'copy') {
    const registered = registeredKindOf(target)
    const own = registered ? linkKindHandler(registered.kind)?.copy?.(registered.id) : undefined
    const text = own ?? linkCopyText(target)
    if (text !== undefined) window.tether.writeClipboard(text)
    return
  }
  if (action === 'copy-relative') { const text = relativeCopyText(target, linkMenuFacts(target, origin)); if (text !== undefined) window.tether.writeClipboard(text); return }
  if (target.kind === 'external' && action === 'bridge') { bridgeOpener()?.open(target.url); return }
  if (target.kind === 'external' && (action === 'browser' || action === 'browser-side')) {
    const originPane = origin.slotId ?? currentDesk().activePanel?.id
    tetherBrowserOpener()?.open(target.url, { ...browserPlacement(action), ...(originPane ? { originPane } : {}) })
    return
  }
  if (target.kind === 'file' && action === 'reveal') { void commands.run('explorer.reveal', 'menu', target.path); return }
  if (target.kind === 'file' && action === 'show-in-folder') {
    void window.tether.showInFolder(target.path).then(r => { if (!r.ok) void askDialog(fileOpenFailedSituation(r.message)) })
    return
  }
  const how = action === 'peek' || action === 'view' || action === 'external' ? action : 'open'
  // An address's "Abrir em guia" row sits under "Nesta mesa": it names its place (the default desk is for the link itself).
  // A menu row "Abrir em guia" asks for a tab: no quick view first.
  const asked: AppLinkOrigin = { ...origin, ...(action === 'follow-side' ? { side: true } : {}), ...(action === 'follow' ? { asTab: true } : {}), ...(action === 'follow' && target.kind === 'external' ? { thisDesk: true } : {}), how }
  openLink(target, asked)
}

/** The same rows for a surface with a menu of its own (the note editor's Monaco menu): link-menu.ts linkMenuRows. */
setLinkMenuRowsProvider((target, origin) => {
  return linkMenuPlan(target, linkMenuFacts(target, origin)).filter(line => line === 'sep' || 'action' in line).map((line): LinkMenuAct =>
    line === 'sep' || !('action' in line) ? 'sep' : { id: `link.${line.action}`, label: line.label, ...(line.hint ? { hint: line.hint } : {}), run: () => runLinkRow(line.action, target, origin) })
})

function showLinkMenuAt(x: number, y: number, target: LinkTarget, origin: LinkOrigin): void {
  const entries = linkMenuEntries(target, origin)
  if (entries.length) showContextMenu(x, y, entries, undefined, undefined, 'link')
}
setLinkMenuHandler(showLinkMenuAt)
installMonacoLinks()

/** The extensions' bits in a text to read (`ui.links.provideBits`): the issues' quote of `issue#12`, a workflow's chip (link-bits.ts). */
const linkBits = createLinkBits()
/** `ui.links.linkify`: links in a text to read, over the one link element; paths asked once per text while fresh (linkify-dom.ts). */
const linkifyText = createLinkify({
  bits: linkBits,
  element: linkElement,
  resolve: cachedPathResolver(candidate => window.tether.resolveTerminalLink(undefined, [candidate]).catch(() => null)),
  channels: () => channelRefs(),
  os: /Windows/.test(navigator.userAgent) ? 'windows' : 'posix',
})
// The corner card reads its texts as every surface does: a link, an issue, a pane or a file in a notice is said and opened the same way.
askCarousel().setLinkify(text => linkifyText(text, { plainOpens: true }))

// ---------- opening a file ----------
// Ctrl+P (the quick-open extension), a terminal link and the extensions' "abrir o arquivo-fonte" open a file through the
// openers extensions register (TetherUi.openers; the note's: an .html as its preview, any other text file as a note).
const fileOpeners: FileOpener[] = []
const openedListeners = new Set<(path: string) => void>()
/** Who follows a rename made by an extension (a note whose file moved). */
const renameListeners = new Set<(e: { from: string; to: string }) => void>()

function openWithOpeners(path: string, opts: OpenFileOptions): void {
  const opener = fileOpeners.find(o => o.canOpen(path, opts))
  if (opener) {
    const reference = opts.reference ?? fileTargetDesk().activePanel?.id
    openingFile = true
    try { opener.open(path, { ...opts, ...(reference ? { reference } : {}) }) } finally { openingFile = false }
    return
  }
  void askDialog(fileOpenFailedSituation(`Nenhuma extensão ligada abre este arquivo: ${path}. A extensão Nota abre arquivos de texto; veja em Extensões.`))
}

const fileOpenHost = {
  openText: openWithOpeners,
  notify: (message: string) => { void askDialog(fileOpenFailedSituation(message)) },
  opened: (path: string) => { for (const l of openedListeners) l(path) },
}

/** What the box shows for text without `>`: the quick-open extension's mode, when it is on. */
let paletteMode: PaletteModeProvider | undefined
/** Who answers for each prefix of the box: `@` is the core's, the others are the extensions' that are on. */
const prefixProviders = new Map<string, PalettePrefixProvider>([[AGENTS_PREFIX, {
  prefix: AGENTS_PREFIX, placeholder: 'Digite o nome de um agente ou de uma mesa.', emptyText: 'Nenhum agente aberto.',
  rows: () => agentRows(paletteAgents()),
  open: id => { if (findPanel(id) || !revealSavedFramePane(id)) focusAgentPane(id) },
  onDidChange: listener => { agentPaneListeners.add(listener); return toDisposable(() => { agentPaneListeners.delete(listener) }) },
}]])

/** The agents with a pane, the ones of pad frames not mounted yet included, and the live ones with none. */
function paletteAgents(): PaletteAgent[] {
  const saved = new Map(savedFrameTabs().map(p => [p.id, placeOfSaved(p) ?? 'Prancheta']))
  const iconOf = (kind: string): string => KIND_ICON[kind] ?? 'terminal-window'
  const shown = agentPanes().map((a): PaletteAgent => ({ id: a.paneId, name: a.name, icon: iconOf(a.kind), alive: a.alive, place: placeOf(a.paneId) ?? saved.get(a.paneId) ?? 'Sem guia' }))
  const known = new Set(shown.map(a => a.id))
  const kept = [...saved].flatMap(([id, place]): PaletteAgent[] => {
    const slot = known.has(id) ? undefined : slots.get(id)
    return slot && slot.kind !== 'shell' ? [{ id, name: panelTitle(slot), icon: iconOf(slot.kind), alive: false, place }] : []
  })
  return [...shown, ...kept]
}

/** Closes a pane with no slot behind it (a note, a preview, a screen): remembered for "reabrir", then removed. */
function closeSlotless(id: string): void {
  const panel = findPanel(id)
  rememberClosed(id)
  if (panel) { closedByPerson.add(id); removeAnyPanel(panel) }
}

/** How long a pane's content has to be saved; shorter than the daemon's wait (SLEEP_ANSWER_MS), so no pane closes after 'no-app'. */
const SETTLE_MS = 5_000

/** Whether what is typed in a pane is safe now (saved in time, or nothing to lose), as its type's `work` says (pane-work.ts). */
async function settledContent(id: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), SETTLE_MS) })
  const safe = await Promise.race([settleForOwner(liveTypeOf(paneTypes, id)?.work, paneShells.get(id)?.content), late])
  clearTimeout(timer)
  return safe
}

/** `closeSlotless` for an owner (the door): the pane's content is saved first, and the pane stays open when it cannot be. */
async function closeSlotlessSettled(id: string): Promise<'closed' | 'no-pane' | 'unsaved'> {
  if (slots.has(id)) return 'no-pane'
  if (!findPanel(id)) {
    // A pane kept in a pad frame never shown: its view is built (hidden), so it closes like any other.
    const saved = savedFrameTabs().find(p => p.id === id)
    if (!saved || !mountFrame(saved.key) || !findPanel(id)) return 'no-pane'
  }
  if (!(await settledContent(id))) return 'unsaved'
  if (!findPanel(id)) return 'no-pane'
  closeSlotless(id)
  return 'closed'
}

// ---------- reopen the last closed pane (Ctrl+Shift+T) ----------
// What closing leaves behind, newest last: a slot (it stays in the tetherd, "Rodando sem painel" / "Encerrados", and
// reopening RESUMES it, as the closed-slots menu does) or what another pane type keeps (a note's file). Reopening takes
// the newest that still makes sense (the slot still exists and has no pane; the note is not open).
// Each pane type says what it leaves (PaneType.closedEntry).
const closedPanes: Array<ClosedEntry & { paneId: string }> = []

function rememberClosed(id: string): void {
  closingRecord(id)()
}

/** What closing pane `id` leaves (its desk, its way back), read while it is open; the function registers it once it closed. */
function closingRecord(id: string): () => void {
  const from = rememberedDesk(desks.deskOf(id), deskInfos())
  const entry = liveTypeOf(paneTypes, id)?.closedEntry?.(id)
  return () => {
    if (from) { closedFrom.delete(id); closedFrom.set(id, from); if (closedFrom.size > 200) closedFrom.delete(closedFrom.keys().next().value!) }
    if (!entry) return
    const i = closedPanes.findIndex(c => c.key === entry.key)
    if (i !== -1) closedPanes.splice(i, 1)
    closedPanes.push({ ...entry, paneId: id })
    if (closedPanes.length > 50) closedPanes.shift()
  }
}

function reopenClosed(): void {
  while (closedPanes.length) {
    const entry = closedPanes.pop()!
    if (reopenBack(entry.paneId, () => entry.reopen())) return
  }
}

/** Runs a reopen as a pane that comes back: it is born in the desk it left, and the person goes there. */
function reopenBack(paneId: string, reopen: () => boolean): boolean {
  const from = closedFrom.get(paneId)
  returning = from ? { from } : {}
  try { return reopen() } finally { returning = undefined }
}

// ---------- profiles ----------

/** The slot's profile for a new slot that should launch the same way; nothing when the profile is gone. */
function profileOf(slot: SlotState): { profileId?: string } {
  return slot.profileId && profiles.some(p => p.id === slot.profileId) ? { profileId: slot.profileId } : {}
}

/** TetherUi.profiles.onDidChange: told after every setProfiles. */
const profileListeners = new Set<() => void>()

function setProfiles(list: Profile[], problem: string | undefined): void {
  profiles = list
  profilesProblem = problem
  if (manager.open) manager.refresh()
  popupChooser?.render()
  for (const e of empties.values()) e.renderProfiles()
  notifyCreateItems()
  for (const l of [...profileListeners]) { try { l() } catch (err) { console.error('profiles.onDidChange', err) } }
}

async function loadProfiles(): Promise<void> {
  const r = await window.tether.listProfiles()
  setProfiles(r.profiles, r.problem)
}

type DerivedList = Awaited<ReturnType<typeof window.tether.listDerivedAgents>>

/** A list that does not come is logged and answers nothing: it never stops the start. */
async function fetchDerivedAgents(): Promise<DerivedList | undefined> {
  try {
    return await window.tether.listDerivedAgents()
  } catch (err) {
    console.error('derived agents', err)
    return undefined
  }
}

/** The derived agents (src/agents/derived.ts) as agents of the app: registered after the extensions' own, before any pane draws. */
function registerDerivedAgents(r: DerivedList | undefined): void {
  if (!r) return
  try {
    applyDerivedAgents(r.agents, r.originals)
  } catch (err) {
    console.error('derived agents', err)
  }
}

async function loadDerivedAgents(): Promise<void> {
  registerDerivedAgents(await fetchDerivedAgents())
}

function openProfiles(id?: string, opts?: { duplicate?: boolean }): void {
  const dlg = $<HTMLDialogElement>('dlg-new')
  if (dlg.open) dlg.close()
  manager.show(id, opts)
}

// ---------- "Novo painel…" in focus mode: the chooser in a popup ----------

/**
 * `reference`: the pane the "Onde" row is relative to (the active one when absent); `target`: what the row starts
 * on (a tab in the reference's group by default). Without any pane there is nothing to be relative to: no row, and
 * the new pane is simply the first. `context`: opened from an empty pane's ⤢; the popup shows the pane as a chip,
 * has no "Onde" (the pane IS the place), and hands the pick, or the state on cancel, back to that pane. `call`: of the
 * command an agent ran: what is picked is recorded as made by it.
 */
interface NewPanelOptions { kind?: SlotKind; profileId?: string; cwd?: string; reference?: string; target?: Target; context?: { panel: EmptyPanel; state: ChooserState }; call?: string }

let popupChooser: Chooser | undefined
let popupCancel: (() => void) | undefined

/** The reference as its tab reads: the slot's title, a note's file name, "Vazio"; never an internal id. */
function paneDisplayName(id: string): string {
  const slot = slots.get(id)
  return slot ? panelTitle(slot) : findPanel(id)?.api.title ?? id
}

function closeNewDialog(): void {
  const dlg = $<HTMLDialogElement>('dlg-new')
  if (dlg.open) dlg.close()
  popupChooser?.dispose()
  popupChooser = undefined
  popupCancel = undefined
}

async function openNewDialog(opts: NewPanelOptions = {}): Promise<void> {
  const dlg = $<HTMLDialogElement>('dlg-new')
  if (profiles.length === 0) await loadProfiles()
  popupChooser?.dispose()
  const ctx = opts.context
  const chip = $('new-context')
  chip.hidden = !ctx
  if (ctx) {
    const ctxPad = framePadOf(ctx.panel.id)
    const where = inDrawer(ctx.panel.id) ? deskName(desks.deskOf(ctx.panel.id)!) : ctxPad ? padRegistry.get(ctxPad.padId)?.title ?? 'Prancheta' : deskName(desks.deskOf(ctx.panel.id) ?? desks.activeDeskId)
    $('new-context-name').textContent = ctx.state.folder ? `${where} · ${folderName(ctx.state.folder)}` : where
  }
  // The reference is fixed when the popup opens: the active pane may change underneath (a slot exits) but the
  // person chose "where" looking at this one.
  const reference = ctx ? undefined : opts.reference && findPanel(opts.reference) ? opts.reference : currentDesk().activePanel?.id
  const wanted = opts.profileId ? profiles.find(p => p.id === opts.profileId && !isRetiredProfile(p)) : undefined
  // The folder pointed at (the one of the tab it came from, the asked one); the habits of the desk the pane will be born in come after it.
  const folder = ctx ? ctx.state.folder : opts.cwd ?? paneCwdOf(reference) ?? ''
  const bornIn = ctx ? desks.deskOf(ctx.panel.id) : drawer.isOpen || (reference && framePadOf(reference)) ? undefined : personBirthOf(reference ? desks.deskOf(reference) : undefined)?.deskId
  // A profile asked for by name is there, offered to the others or not.
  const chooser = new Chooser(wanted ? { ...chooserHost, profiles: () => { const offered = chooserHost.profiles(); return profiles.filter(p => p.id === wanted.id || offered.includes(p)) } } : chooserHost, {
    mode: 'popup',
    origin: 'add',
    folder,
    ...(bornIn ? { deskId: bornIn } : {}),
    ...(!ctx && reference ? { where: { refName: paneDisplayName(reference), initial: opts.target ?? { level: 'pane', placement: 'within' } } } : {}),
    offerEmpty: !ctx,
    state: ctx ? ctx.state : { ...(wanted ? { highlight: wanted.id } : {}), touched: !!opts.cwd },
    onOpen: async (choice, cwd, where, destination) => {
      if (ctx) {
        const error = await ctx.panel.fill(choice, cwd, destination)
        if (error) return error
        closeNewDialog()
        return undefined
      }
      const deskId = reference ? desks.deskOf(reference) : desks.activeDeskId
      const r = isRailChoice(choice)
        ? await resolveRail(choice, { ...(deskId ? { deskId } : {}), ...(reference ? { reference, ...(where ? { target: where } : {}) } : {}), cwd })
        : await resolveChoice(choice, cwd, destination, undefined, undefined, deskId, reference ? gridBeside(reference, where) : gridOfNoReference(), opts.call)
      if (!r) return undefined // a file dialog cancelled (the chooser stays), or a note already open (now focused)
      if ('error' in r) return r.error
      closeNewDialog()
      if (!('options' in r)) return undefined // the source placed its tab, or acted elsewhere
      const stillThere = reference && findPanel(reference) ? reference : undefined
      const added = addPaneOptions(r.options, stillThere ? where : undefined, stillThere)
      scheduleSave()
      requestAnimationFrame(() => focusPane(added.id))
      if (r.after) { await r.after(); focusPane(added.id) }
      return undefined
    },
    // "Deixar vazia": from a pane's ⤢, that pane becomes a truly empty tab; contextless, a blank pane is added where "Onde" says.
    onKeepEmpty: (cwd, where) => {
      closeNewDialog()
      if (ctx) {
        if (!findPanel(ctx.panel.id)) return
        findPanel(ctx.panel.id)?.api.setActive()
        ctx.panel.keepEmpty()
        return
      }
      const stillThere = reference && findPanel(reference) ? reference : undefined
      const added = addPaneOptions(emptyPanelOptions(cwd || undefined, 'layout', true), stillThere ? where : undefined, stillThere)
      scheduleSave()
      requestAnimationFrame(() => focusPane(added.id))
    },
    onCancel: () => {
      const state = popupChooser?.snapshot()
      closeNewDialog()
      // Back to the pane's own chooser, where it was.
      if (ctx && state && findPanel(ctx.panel.id)) { ctx.panel.setState({ query: state.query, highlight: state.highlight, folder: state.folder, touched: state.touched, scope: state.scope ?? 'all', folderEdit: state.folderEdit }); findPanel(ctx.panel.id)?.api.setActive(); ctx.panel.focus() }
    },
  })
  popupChooser = chooser
  popupCancel = () => chooser.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  $('new-chooser').replaceChildren(chooser.element)
  if (!dlg.open) dlg.showModal()
  chooser.focus()
}

// ---------- "Duplicar painel" ----------

/**
 * A new panel launched like `slotId` (agent, profile, folder), placed beside it. It is a new session: the
 * daemon's `create` carries no binding, so Claude/soul start a fresh conversation in the same folder with
 * the same profile. When the daemon refuses (folder gone, profile gone…), the chooser opens prefilled in
 * the same place so the user can still get a panel there.
 */
async function duplicatePanel(slotId: string, target: Target, call?: string): Promise<void> {
  const slot = slots.get(slotId)
  if (!slot || !findPanel(slotId)) return
  const reply = await window.tether.request({ ...duplicateRequest(slot, profiles), ...gridFields(gridBeside(slotId, target)), ...(call !== undefined ? { call } : {}) })
  if (reply.t === 'error' || !reply.slot) {
    await askNewPanel({ kind: slot.kind, profileId: slot.profileId, cwd: slot.cwd, reference: slotId, target, ...(call !== undefined ? { call } : {}) })
    return
  }
  if (!findPanel(slotId)) { addPanel(reply.slot).api.setActive(); return } // the source went away meanwhile
  addPanel(reply.slot, target, slotId).api.setActive()
}

/** The keyboard/toolbar form: duplicates the focused panel; with no panel there is nothing to duplicate, so the chooser opens. */
async function duplicateActive(target: Target, call?: string): Promise<void> {
  const active = currentDesk().activePanel
  if (!active || !slots.has(active.id)) { await askNewPanel({ target, ...(call !== undefined ? { call } : {}) }); return }
  await duplicatePanel(active.id, target, call)
}

// ---------- builder mode ----------

/**
 * The builder mode (builder-mode.ts) for the window: the toolbar button shows it (aria-pressed). Entering takes the
 * keyboard out of a pane (the content is inert: keys must not reach a terminal behind the dim). The mode belongs to the
 * window, not to a desk: a desk switch, the drawer or a pad keeps it on, so several places can be built in one go.
 */
function setupBuilder(): void {
  onBuilderChange(on => {
    topBar?.refresh()
    builderPill?.dispose()
    builderPill = on ? new BuilderPill({
      parent: $('dock'),
      read: readPillBoards,
      toggle: i => { const t = boardPillTargets[i]; if (t) t.desk.boards.setCollapsed(t.frameId, t.groupId, !t.desk.boards.isCollapsed(t.frameId, t.groupId)) },
      leaveInto: i => { const t = boardPillTargets[i]; if (!t) { leaveBuilder(); return } t.panel?.api.setActive(); leaveBuilderInto(t.el) },
      done: () => leaveBuilder(),
    }) : undefined
    const active = document.activeElement
    if (on && active instanceof HTMLElement && active.closest('.frame')) active.blur()
  })
  installBuilderGuard({ onFrameDoubleClick: frame => leaveBuilderInto(frame) })
}

/** The top bar's tooltips that read the key table (painted by paintKeyHints), by the pin's element id. */
const topBarTitles: Record<string, string> = {}
let topBar: ActionBar | undefined

/**
 * The top bar's actions as the common action bar: the pin strip of the ≡ menu (surface "app-menu", level `fixo`: the pins
 * are the app's preset). The ≡ button is the bar's "⋮" (it keeps its own menu, setupMenu). Each pin keeps the id the page
 * and its tests know; the sessions, the desk switch and the popovers stay beside it.
 */
function setupTopBar(): void {
  const PIN_IDS = { 'pane.new': 'btn-new', 'pane.duplicate.pane.right': 'btn-duplicate', 'desk.builder': 'btn-builder', 'profiles.manage': 'btn-profiles', 'extensions.show': 'btn-extensions' } as const
  topBar = createActionBar({
    label: 'Ações',
    surface: { id: 'app-menu', label: 'Menu do app', level: 'fixo' },
    elementIds: PIN_IDS,
    titles: id => topBarTitles[PIN_IDS[id as keyof typeof PIN_IDS] ?? ''],
    moreButton: $('btn-menu'),
    entries: () => [
      { id: 'pane.new', icon: 'plus', label: 'Novo painel…', pin: 'icon', run: () => { void openNewDialog() } },
      { id: 'pane.duplicate.pane.right', icon: 'copy', label: 'Duplicar painel', pin: 'icon', run: () => { void duplicateActive({ level: 'pane', placement: 'right' }) } },
      { id: 'desk.builder', icon: 'square-split-horizontal', label: 'Montar a mesa', pin: 'icon', checked: isBuilder(), run: () => commandHost.toggleBuilder() },
      { id: 'profiles.manage', icon: 'sliders-horizontal', label: 'Perfis de lançamento', pin: 'icon', run: () => openProfiles() },
      { id: 'extensions.show', icon: 'puzzle-piece', label: 'Extensões', pin: 'icon', run: () => openExtensions() },
    ],
    openMenu: () => {},
  })
  topBar.element.classList.add('tb-bar')
  const left = document.querySelector('#toolbar .tb-left')!
  left.insertBefore(topBar.element, left.firstChild)
}

/** The builder's pill (builder-pill.ts), only while the mode is on. */
let builderPill: BuilderPill | undefined
/** The boards of the pill's last read, in its blocks' order. */
let boardPillTargets: { desk: Desk; frameId: string; groupId: string; el: HTMLElement; panel: IDockviewPanel | undefined }[] = []

/** One read pass over the visible desk's boards for the pill: each group as seen (clipped by its frame's card). */
function readPillBoards(): { desk: { x: number; y: number; width: number; height: number }; boards: PillBoard[]; blocked: { x: number; y: number; width: number; height: number }[] } | undefined {
  const desk = desks.active
  const d = desk.element.getBoundingClientRect()
  boardPillTargets = []
  if (d.width < 2 || d.height < 2) return undefined
  const boards: PillBoard[] = []
  const activeFrame = desk.activeFrame
  for (const frame of desk.frames.values()) {
    const card = frame.dockEl.getBoundingClientRect()
    for (const group of frame.dock.groups) {
      const r = group.element.getBoundingClientRect()
      const x = Math.max(r.x, card.x), y = Math.max(r.y, card.y)
      const width = Math.min(r.right, card.right) - x, height = Math.min(r.bottom, card.bottom) - y
      if (width <= 2 || height <= 2) continue
      const c = group.element.classList
      boardPillTargets.push({ desk, frameId: frame.id, groupId: group.id, el: group.element, panel: group.activePanel })
      boards.push({
        rect: { x, y, width, height },
        collapsed: c.contains('board-collapsed') || c.contains('board-rail'),
        active: frame === activeFrame && frame.dock.activeGroup === group,
        attention: group.element.querySelector(':scope > .dv-tabs-and-actions-container.board-attention') !== null,
        title: group.activePanel?.title ?? 'Quadro',
      })
    }
  }
  const blocked = [...desk.element.querySelectorAll('.edge-plus.frame[data-side="top"]')].map(e => e.getBoundingClientRect())
  return { desk: { x: d.x, y: d.y, width: d.width, height: d.height }, boards, blocked }
}

/** Leaves the builder mode; the keyboard goes back to the current place's active pane. */
function leaveBuilder(): void {
  if (!isBuilder()) return
  setBuilder(false)
  const id = currentDesk().activePanel?.id
  if (id) requestAnimationFrame(() => focusPane(id))
}

/** A double click on a frame in the builder mode: leaves it with that frame in focus (its active pane takes the keyboard). */
function leaveBuilderInto(frame: HTMLElement): void {
  const places = [...desks.mountedDesks, ...[...framePads].map(p => p.desk)]
  for (const desk of places) {
    const frameId = desk?.frameIdAt(frame)
    if (!desk || !frameId) continue
    const pad = [...framePads].find(p => p.desk === desk)
    if (pad) setFocusedPad(pad)
    else setFocusedPad(undefined)
    desk.focusFrame(frameId)
    setBuilder(false)
    const id = desk.frames.get(frameId)?.dock.activePanel?.id
    if (id) requestAnimationFrame(() => focusPane(id))
    return
  }
  leaveBuilder()
}

/** Esc for the builder mode, once nothing above it (a dialog, a menu, a popup) wants the key. True when it left the mode. */
function builderEscape(): boolean {
  if (!isBuilder() || escBlocked()) return false
  leaveBuilder()
  return true
}

/**
 * A "+" at a border (builder mode): the frame's active pane (or the desk's) is the reference. A click ADDS an empty pane there
 * (the chooser inside it, the reference's folder suggested; Esc closes it). The right-click menu: the same, duplicate
 * the reference there (the one place that still clones without asking, and the name says so), the chooser in focus mode.
 */
function onEdge(target: Target, op: 'add' | 'menu', frameId: string | undefined, at: { x: number; y: number }, scope: Desk = currentDesk()): void {
  const reference = (frameId ? scope.frames.get(frameId)?.dock.activePanel?.id : undefined) ?? scope.activePanel?.id
  const add = (): void => {
    // A pad's frames with no pane left: the new pane goes into them, not where the user was.
    if (!reference && scope !== currentDesk() && [...framePads].some(p => p.desk === scope)) {
      const panel = scope.addPanel(emptyPanelOptions(paneCwdOf(currentDesk().activePanel?.id), 'add'), target)
      panel.api.setActive(); scheduleSave(); requestAnimationFrame(() => focusPane(panel.id))
      return
    }
    addEmptyPanel(target, reference, paneCwdOf(reference), 'add')
  }
  if (op === 'add') { add(); return }
  const slot = reference ? slots.get(reference) : undefined
  const items: MenuEntry[] = [{ id: 'desk.edge-new', icon: 'plus', label: target.level === 'desk' ? 'Novo quadro aqui' : 'Novo painel aqui', run: add }]
  if (slot && reference) items.push({ id: 'desk.edge-duplicate', icon: 'copy', label: `Duplicar ${panelTitle(slot)} aqui`, run: () => { void duplicatePanel(reference, target) } })
  items.push(SEP, { id: 'desk.edge-new-focused', icon: 'arrows-out-simple', label: `${NEW_PANEL_LABEL} (modo foco)`, run: () => { void openNewDialog({ reference, target }) } })
  showContextMenu(at.x, at.y, items)
}

// ---------- in-app menu ----------
// The native menu bar is hidden (autoHideMenuBar) and Alt does not reach it from a terminal: the same commands
// live behind the toolbar's menu button. Theme and "voltar a perguntar" talk to main; quit-all asks through onAsk.

/** What the app's commands do (app/renderer/app-commands.ts declares them over this host). */
/** Settles when a dialog on screen closes; at once when it is not open. */
const dialogEnd = (dlg: HTMLDialogElement | null): Promise<void> => new Promise(resolve => {
  if (dlg?.open) dlg.addEventListener('close', () => resolve(), { once: true })
  else resolve()
})

/** The chooser in its popup, until it closes: what was picked is made by then. */
async function askNewPanel(opts?: NewPanelOptions): Promise<void> {
  await openNewDialog(opts)
  await dialogEnd($<HTMLDialogElement>('dlg-new'))
}

/** One step along the queue, or to an end; at the edge it does nothing. */
function placeDesk(id: string, where: DeskPlace): void {
  const last = desks.commonDesks.length - 1
  const at = desks.commonDesks.findIndex(d => d.id === id)
  if (at < 0) return
  const to = where === 'left' ? at - 1 : where === 'right' ? at + 1 : where === 'first' ? 0 : last
  if (to !== at && to >= 0 && to <= last) desks.move(id, to)
}

/** Hibernates one pane that runs (or is suspended) and is not on its way to sleep. */
async function hibernateOne(id: string, ask = true): Promise<void> {
  const s = slots.get(id)
  if (s && (isLiveSlot(s) || suspended.has(id)) && !hibernations.has(id)) await hibernatePanes([id], `da guia "${panelTitle(s)}"`, undefined, ask)
}

/** "Duplicar painel" with nothing brought forward and no chooser when tetherd refuses. */
async function duplicateAside(paneId: string, deskId: string, target: Target, call?: string): Promise<Placed> {
  const slot = slots.get(paneId)
  if (!slot) return { error: `não há processo na guia ${paneId}` }
  const reply = await window.tether.request({ ...duplicateRequest(slot, profiles), ...gridFields(gridBeside(paneId, target)), ...(call !== undefined ? { call } : {}) })
  if (reply.t === 'error' || !reply.slot) return { error: reply.t === 'error' ? reply.message : 'o daemon não devolveu o slot' }
  slots.set(reply.slot.slotId, reply.slot)
  return placeCreated({ options: slotPanelOptions(reply.slot) }, deskId, false, { target, reference: paneId })
}

/** Makes a pane the active one of its desk: the desk in front stays, and so does the keyboard (a pane that takes it when it becomes active does so on the next frame). */
function activateAside(deskId: string, paneId: string): void {
  const desk = desks.desk(deskId)
  const panel = desk?.getPanel(paneId)
  const frame = desk?.frameOf(paneId)
  if (!desk || !panel || !frame) return
  const el = document.activeElement
  const back = (): void => { if (el instanceof HTMLElement && el !== document.body && el.isConnected && document.activeElement !== el) el.focus() }
  panel.api.setActive()
  desk.focusFrame(frame.id)
  back()
  requestAnimationFrame(back)
  scheduleSave()
}

/** The board of a pane's group in the desk that holds it; none in a pad. */
function boardPlace(paneId: string): { desk: Desk; frame: string; group: string } | undefined {
  const id = desks.deskOf(paneId)
  const desk = id !== undefined ? desks.desk(id) : undefined
  const frame = desk?.frameOf(paneId)
  const panel = frame?.dock.getPanel(paneId)
  return desk && frame && panel && { desk, frame: frame.id, group: panel.group.id }
}

/** The commands' acts by id (command-acts.ts), over the same steps the boxes run. */
const commandActs = createCommandActs({
  pane: id => {
    const panel = findPanel(id)
    return panel && {
      desk: desks.deskOf(id), kind: slots.get(id)?.kind, asleep: asleepPanes.has(id), suspended: suspended.has(id), waiting: waitingOf(id) !== undefined,
      group: panel.group.panels.map(p => p.id),
    }
  },
  desk: id => desks.desk(id) && {
    kind: desks.isDrawer(id) ? 'drawer' : desks.isSystem(id) ? 'system' : desks.isAgent(id) ? 'agent' : 'queue',
    asleep: desks.desks.find(d => d.id === id)?.asleep === true,
  },
  activeDesk: () => desks.activeDeskId,
  inView: id => id === desks.activeDeskId || id === desks.underDeskId,
  activePane: id => desks.desk(id)?.activePanel?.id,
  activate: activateAside,
  neighbour: (deskId, paneId, side) => {
    const desk = desks.desk(deskId)
    const from = desk?.getPanel(paneId)
    return desk && from && neighbourOf(from, desk.panels, side)?.id
  },
  board: id => {
    const at = boardPlace(id)
    return at && !at.desk.host.singleFrame ? { collapsed: at.desk.boards.isCollapsed(at.frame, at.group), maximized: at.desk.boards.isMaximized(at.frame, at.group) } : undefined
  },
  setBoard: (id, what, on) => {
    const at = boardPlace(id)
    if (what === 'collapsed') at?.desk.boards.setCollapsed(at.frame, at.group, on)
    else at?.desk.boards.setMaximized(at.frame, at.group, on)
  },
  setGroupView: (id, view) => {
    const at = boardPlace(id)
    at?.desk.groupViews.set(at.frame, at.group, view)
  },
  setNoSuspend,
  detailsShown: id => detailsOpen(findPanel(id)?.params),
  showDetails: id => togglePaneDetails(id),
  pads: () => (sidebars ? offeredPads().map(p => ({ id: p.id, title: p.title, side: sidebars!.sideOf(p.id) ?? p.defaultSide, defaultSide: p.defaultSide })) : []),
  placePad: (id, side) => sidebars?.place(id, side),
  project: folder => projectFolders.find(f => pathKey(f.path, CASE_INSENSITIVE) === pathKey(folder, CASE_INSENSITIVE)),
  toggleProjectPin: path => setWorkspace(togglePin(workspaceState, path, CASE_INSENSITIVE)),
  commonDesks: () => desks.commonDesks.length,
  open: async ({ deskId, cwd, profileId, engine, name, reference, target, call }) => {
    if (profiles.length === 0) await loadProfiles()
    const kind = engine ?? profiles.find(p => p.id === profileId)?.agent
    if (!kind) return { error: `não há perfil ${profileId}; há: ${profiles.map(p => `${p.id} (${p.name})`).join(', ')}` }
    return createSlotOn({ deskId, cwd, kind, ...(profileId ? { profileId } : {}), ...(name ? { name } : {}), where: { ...(target ? { target } : {}), ...(reference ? { reference } : {}) }, ...(call !== undefined ? { call } : {}) })
  },
  duplicate: duplicateAside,
  settled: settledContent,
  close: async (id, process) => { if (slots.has(id)) await closeGuideQuiet(id, process); else closeSlotless(id) },
  closeAsking: id => closePanel(id),
  suspend: suspendPane,
  hibernate: hibernateOne,
  wake: async id => { const a = await startSlot(id); return a.ok ? undefined : a.message ?? 'it did not start' },
  profiles: async () => { if (profiles.length === 0) await loadProfiles(); return profiles.filter(p => !isRetiredProfile(p)) },
  setProfile: async (id, profileId, restart) => (await requestProfile(id, profileId, restart))?.message,
  move: movePaneQuiet,
  renameDesk: renameDeskTo,
  recolorDesk: (id, color) => recolorDeskTo(id, color),
  placeDesk,
  closeDesk,
  closeDeskAsking: async id => { await closeDesk(id) },
  drawerPanes: id => deskPanes(id).map(p => p.id),
  drawerFull: drawerConvertible,
  convertDrawer: (id, name) => convertDrawer(id, convertedDeskName(name ?? ''), true),
  peek: id => peekPane(id),
  setTheme: async value => window.tether.settingsSet('theme', value),
  setTerminalLook: async change => {
    // A font chosen with nothing said of ligatures takes its own default, as in the dialog.
    const ligatures = change.font !== undefined && change.ligatures === undefined ? { ligatures: fontOf(change.font).ligaturesByDefault } : {}
    await changeAppearance(normalizeAppearance({ ...appearance, ...ligatures, ...change }))
    return { ...appearance }
  },
  pause: async (slotIds, deadlineMs, release) => {
    const r = await window.tether.request({ t: 'pause-start', slotIds, ...(deadlineMs !== undefined ? { deadlineMs } : {}), ...(release ? { release } : {}) })
    if (r.t === 'error') return { error: r.message }
    const over = ['removed', 'resumed', 'resume-skipped']
    return { paused: (r.pause?.entries ?? []).filter(e => !over.includes(e.state)).map(e => e.slotId) }
  },
  associateLinks: async () => { const after = await window.tether.associateLinks(); return { isMine: after.isMine, current: after.current } },
  pathKind: async path => (await window.tether.inspectFile(path)).kind,
  openProject,
  search: text => searchTabs(text, searchableTabs()).map(h => {
    const place = describePane(h.id)?.place
    return { pane: h.id, title: h.label, ...(place ? { place } : {}), ...(h.ended ? { ended: true as const } : {}) }
  }),
})

const commandHost: CommandHost = {
  acts: commandActs,
  newPanel: opts => askNewPanel(opts),
  newTab: () => newTab(),
  duplicateActive: (target, call) => duplicateActive(target, call),
  splitEmpty: (target, origin) => splitEmpty(target, origin),
  newEmptyDesk: () => newEmptyDesk(),
  activePane: scope => { const id = scope === 'desk' ? currentDesk().activePanel?.id : commandPaneId(); return id && (slots.has(id) || liveTypeOf(paneTypes, id)) ? id : undefined },
  renamePane: id => renamePaneGesture(id),
  renamePaneAs: async (id, name) => (slots.has(id) || findPanel(id) ? renamePaneTo(id, name) : undefined),
  switchProfile: id => (slots.has(id) ? switchProfile(id) : undefined),
  restartAgent: id => (slots.has(id) ? restartAgent(id) : undefined),
  asleepMenu: () => {
    const ids = deskPanes(desks.activeDeskId).map(p => p.id).filter(id => asleepPanes.has(id))
    const items: MenuEntry[] = ids.length
      ? ids.map(id => ({ id: dynamicRowId('tab.wake', id), dynamic: true, icon: (slots.get(id) ? KIND_ICON[slots.get(id)!.kind] : undefined) ?? 'terminal-window', label: findPanel(id)?.api.title ?? id, ...tabListParts(id, findPanel(id)?.api.title ?? id, 'asleep'), run: () => { findPanel(id)?.api.setActive(); void startSlot(id) } }))
      : [{ id: 'tab.wake.none', dynamic: true, icon: 'moon' as const, label: 'Nenhuma guia hibernada nesta mesa', run: () => {} }]
    showContextMenu(Math.round(innerWidth / 2) - 120, 80, [{ heading: 'Guias hibernadas' }, ...items])
  },
  toggleUnread: id => { const s = slots.get(id); return s && setUnread(id, !s.attentionHeld) },
  suspendPane: id => suspendPane(id),
  toggleNoSuspend: id => setNoSuspend(id, !suspended.isNoSuspend(id)),
  hibernatePane: id => hibernateOne(id),
  toggleDetails: id => { if (slots.has(id)) togglePaneDetails(id) },
  openRequest: id => paneRequests.open(id, true),
  copyLink: id => copyPaneLink(id),
  copyFolder: id => { const f = liveTypeOf(paneTypes, id)?.folderOf?.(id); if (f) window.tether.writeClipboard(f); else if (slots.has(id)) copyFolder(id) },
  openFolder: async id => {
    const folder = liveTypeOf(paneTypes, id)?.folderOf?.(id) || slots.get(id)?.cwd
    const r = folder ? await window.tether.openPath(folder) : undefined
    if (r && !r.ok) throw new Error(`open folder: ${r.message}`)
  },
  movePane: id => openMove(id),
  toggleBoard: (id, what) => { actOnBoardOf(id, what === 'collapse' ? 'toggle-collapse' : 'toggle-maximize') },
  setGroupView: (id, view) => {
    const frame = deskHolding(id)?.frameOf(id)
    const panel = frame?.dock.getPanel(id)
    if (frame && panel) groupView(frame.dock.id, panel.group.id, view)
  },
  closePane: id => closePanel(id),
  createDesk: side => { createBlankDesk(side) },
  // Positions and the cycle are the capsule's (the common desks); from a system desk or an agent desk, they start at the way back.
  cycleDesk: step => desks.switchTo(cycleDesk(desks.commonDesks.filter(d => !d.asleep || d.id === desks.activeDeskId), desks.isSystem(desks.activeDeskId) || desks.isAgent(desks.activeDeskId) ? desks.returnDeskId : desks.activeDeskId, step)),
  moveActiveDesk: where => { placeDesk(desks.activeDeskId, where) },
  goToDesk: position => { const id = deskAt(desks.commonDesks, position); if (id) desks.switchTo(id) },
  toggleBuilder: () => { if (isBuilder()) leaveBuilder(); else setBuilder(true) },
  deskActions: () => { if (desks.isSystem(desks.activeDeskId)) return; const r = document.querySelector('#desk-switch .seg.on')?.getBoundingClientRect(); showDeskMenu(desks.activeDeskId, r?.left ?? 200, (r?.bottom ?? 40) + 4) },
  closeDesk: () => (desks.isSystem(desks.activeDeskId) ? undefined : closeDesk(desks.activeDeskId)),
  // With the card open the key closes the card and nothing else: the drawer under it stays as it is (a second press toggles it).
  toggleDrawer: () => { if (peekCard?.isOpen) peekCard.dismiss(); else toggleTarget(drawerIdOf(drawerPrefs.get().default)) },
  toggleDrawerNumber: n => { if (peekCard?.isOpen) peekCard.dismiss(); else toggleTarget(drawerIdOf(n)) },
  quickShell: call => quickShell(call),
  convertDrawer: () => convertDrawerGesture(drawer.id),
  closePeek,
  pickPeek,
  zoom: step => window.tether.setUi({ ...ui, zoom: step === 'reset' ? TEXT_SCALE_DEFAULT : stepTextScale(ui.zoom, step) }),
  chatTextScale: step => window.tether.setUi({ ...ui, chatTextScale: step === 'reset' ? TEXT_SCALE_DEFAULT : stepTextScale(ui.chatTextScale, step) }),
  openTerminalTheme: () => { themeDialog.show(); return dialogEnd($<HTMLDialogElement>('dlg-term-theme')) },
  fontSize: command => runFontSizeCommand(command),
  openProfiles: () => { openProfiles(); return dialogEnd($<HTMLDialogElement>('dlg-profiles')) },
  sessionsManage: () => { openPauseDialog(); return dialogEnd(document.querySelector<HTMLDialogElement>('dialog[data-dialog="sessions"]')) },
  sessionSearch: () => sessionSearch?.focus(),
  sessionsMenu: focusPause => { if (focusPause) sessionsMenu?.openOnPause(); else sessionsMenu?.setOpen(true) },
  restoreConfirmations: () => window.tether.command('restore-confirmations'),
  associateLinks: () => associateLinks(),
  closeWindow: () => window.tether.closeWindow(),
  quitAll: ask => window.tether.houseAct('quit-all', ask),
  restartDaemon: ask => window.tether.houseAct('restart-daemon', ask),
  reloadAll: ask => window.tether.houseAct('reload-all', ask),
  relaunchApp: () => window.tether.command('relaunch-app'),
  toggleDevTools: () => window.tether.command('toggle-devtools'),
  toggleFullscreen: () => window.tether.command('toggle-fullscreen'),
  showPalette: mode => palette.show(mode),
  editSetting: key => changeSettingByKey(key),
  reopenClosed: () => reopenClosed(),
  cycleTab: step => {
    const active = currentDesk().activePanel
    if (!active) return
    const list = active.group.panels
    const next = list[(list.indexOf(active) + step + list.length) % list.length]
    if (next && next !== active) { next.api.setActive(); requestAnimationFrame(() => focusPane(next.id)) }
  },
  goToTab: position => {
    const active = currentDesk().activePanel
    if (!active) return
    const list = active.group.panels
    const next = position === 'last' ? list[list.length - 1] : list[position - 1]
    if (next && next !== active) { next.api.setActive(); requestAnimationFrame(() => focusPane(next.id)) }
  },
  focusNeighbour: direction => focusNeighbour(direction),
  closeFrameTabs: async () => {
    const active = currentDesk().activePanel
    if (!active) return
    for (const p of [...active.group.panels]) await closePanel(p.id)
  },
  showExtensions: () => openExtensions(),
  toggleSideBar: side => sidebars?.toggleSide(side),
  moveCurrentPad: () => { const id = sidebars?.current(); if (id) sidebars!.move(id) },
  restoreCurrentPad: () => { const id = sidebars?.current(); if (id) sidebars!.restore(id) },
}

/** Something modal of ours is up: app chords stay quiet (the palette has its own keys). */
function modalOpen(): boolean {
  return $<HTMLDialogElement>('dlg-new').open || manager.open || themeDialog.open || dialogOpen() || palette.open
}

/** Ctrl+K Ctrl+arrows: the visible pane whose box is next to the active one's in that direction (across frames and the pads on screen). */
function focusNeighbour(direction: Direction): void {
  const desk = currentDesk()
  const active = desk.activePanel
  if (!active) return
  // Across the desk (the drawer is one) and the pads on screen: the boxes decide who is next.
  const pool = [...desks.active.panels, ...[...framePads].filter(p => p.isVisible).flatMap(p => p.desk.panels)]
  const next = neighbourOf(active, pool, direction)
  if (!next) return
  next.api.setActive()
  requestAnimationFrame(() => focusPane(next.id))
}

/** The pane shown by the group nearest to `from`'s on that side, by their boxes; a desk behind keeps its boxes. */
function neighbourOf(from: IDockviewPanel, pool: readonly IDockviewPanel[], direction: Direction): IDockviewPanel | undefined {
  const boxOf = (p: IDockviewPanel): DOMRect => p.group.element.getBoundingClientRect()
  return neighbourIn(boxOf(from), pool.filter(p => p.group !== from.group && p.group.activePanel === p).map(p => ({ item: p, box: boxOf(p) })), direction)
}

// ---------- keyboard shortcuts: the table, the file, the screen (F5, delivery 5) ----------
// The table in force is shortcuts.ts' defaults with <TETHER_HOME>/keybindings.json laid over (keybindings-rules.ts). Main
// hands the text over at start and on every change on disk; the screen writes the smallest file for what it changed
// and applies the table at once (the watcher's echo re-reads the same thing).

let keybindingsFile: KeybindingsFileInfo = { path: '', warnings: [] }
const keybindingsFileListeners = new Set<() => void>()

function applyKeybindingsFile(state: KeybindingsFileState): void {
  const file: typeof keybindingsFile = { path: state.path, warnings: [] }
  let entries: ReturnType<typeof parseKeybindingsFile> extends infer R ? (R extends { ok: true; entries: infer E } ? E : never) : never = []
  if (state.text !== null) {
    const parsed = parseKeybindingsFile(state.text)
    if (!parsed.ok) file.error = { message: parsed.message, ...(parsed.line ? { line: parsed.line } : {}) }
    else { entries = parsed.entries; file.warnings.push(...parsed.warnings) }
  }
  const known = new Set(commands.all().map(c => c.id))
  const merged = mergeKeybindings(entries, known)
  file.warnings.push(...merged.warnings)
  keybindingsFile = file
  setKeyTable(new KeyTable(merged.bindings))
  paintKeyHints()
  for (const l of [...keybindingsFileListeners]) { try { l() } catch (err) { console.error('onDidChangeFile', err) } }
}

/** The shortcuts screen (an extension) changed the table: in force now; it writes the file, and the watcher's echo re-reads it. */
function applyKeybindings(bindings: Keybinding[]): void {
  setKeyTable(new KeyTable(bindings))
  paintKeyHints()
}

/** The ≡ menu's shortcut hints, on the rows it is drawn with (painted when it opens, and again when the table changes under it). */
function paintMenuHints(): void {
  const menu = document.getElementById('app-menu')
  if (!menu) return
  for (const li of menu.querySelectorAll<HTMLElement>('li[data-command]')) {
    li.querySelector('kbd')?.remove()
    const hint = commands.hint(li.dataset.command!)
    if (hint) { const kbd = document.createElement('kbd'); kbd.textContent = hint; li.append(kbd) }
  }
}

/** The hints that read the table (menus, tooltips): painted at start and again when the table changes. */
function paintKeyHints(): void {
  paintMenuHints()
  const hint = (level: Target['level'], direction: Direction): string => shortcutHint(`pane.duplicate.${level}.${direction}`) || '—'
  const dupTitle = `${DUPLICATE_LABEL} ${PLACEMENT_LABEL.right} (${hint('pane', 'right')}): outro painel com o mesmo perfil e a mesma pasta, numa sessão nova. Setas com os mesmos modificadores duplicam para os outros lados; ${hint('frame', 'right')} na borda do quadro; ${hint('desk', 'right')} num quadro novo.`
  const builderKey = shortcutHint('desk.builder')
  topBarTitles['btn-builder'] = `Montar a mesa${builderKey ? ` (${builderKey})` : ''}: os "+" nas bordas dos quadros e da mesa; o conteúdo fica esmaecido e as abas só arrastam. Esc ou clique duplo num quadro saem.`
  const newTab = shortcutHint('pane.new-tab')
  topBarTitles['btn-new'] = `${NEW_PANEL_LABEL}: escolha o perfil, a pasta e onde abrir.${newTab ? ` ${newTab} abre uma aba vazia no grupo ativo, com o seletor dentro.` : ''}`
  topBarTitles['btn-duplicate'] = dupTitle
  topBar?.refresh()
  renderStrip()
  desks?.repaintHead()
}

/** Rows the screen lists but cannot change, from extensions (the note editor's own keys). */
const fixedBindingProviders: (() => FixedBinding[])[] = []

/** Every command of the registry (the editor's own actions left out) as the shortcuts screen lists it. */
const keybindingCommands = (): KbCommandInfo[] => commands.all().filter(c => !c.id.startsWith('editor.')).map(c => ({ id: c.id, title: c.title, ...(c.group ? { group: c.group } : {}), ...(c.danger ? { danger: true } : {}), ...(c.displayChord ? { displayChord: c.displayChord } : {}) }))

function allFixedBindings(): FixedBinding[] {
  const native: FixedBinding[] = commands.all().filter(c => c.displayChord).map(c => ({ command: c.id, title: c.title, group: c.group ?? 'App', keys: [chordOn({ chord: c.displayChord! })!], where: ['window', 'terminal', 'note'], source: 'nativo' }))
  const pane: FixedBinding[] = [
    { command: 'terminal.copy', title: 'Copiar (com seleção; sem ela é o ^C do programa)', group: 'Terminal', keys: [chordOn(PANE_SHORTCUTS[0]!) ?? chordOn(PANE_SHORTCUTS[1]!)!], where: ['terminal'], source: 'painel' },
    { command: 'terminal.copy-always', title: 'Copiar a seleção', group: 'Terminal', keys: [chordOn(PANE_SHORTCUTS[2]!)!], where: ['terminal'], source: 'painel' },
    { command: 'terminal.paste', title: 'Colar (Ctrl+V sem texto manda o ^V ao Claude Code: imagem)', group: 'Terminal', keys: [chordOn(PANE_SHORTCUTS[3]!) ?? chordOn(PANE_SHORTCUTS[4]!)!], where: ['terminal'], source: 'painel' },
    { command: 'terminal.paste-always', title: 'Colar', group: 'Terminal', keys: [chordOn(PANE_SHORTCUTS[5]!)!], where: ['terminal'], source: 'painel' },
    { command: 'terminal.newline', title: 'Nova linha sem enviar (Claude Code)', group: 'Terminal', keys: [chordOn(TERMINAL_INPUTS[0]!) ?? chordOn(TERMINAL_INPUTS[1]!)!], where: ['terminal'], source: 'painel' },
  ].filter(f => f.keys[0]) as FixedBinding[]
  const contributed: FixedBinding[] = []
  for (const provide of fixedBindingProviders) {
    try { contributed.push(...provide()) } catch (err) { console.warn(`fixed keybindings: ${err instanceof Error ? err.message : String(err)}`) }
  }
  return [...native, ...pane, ...contributed]
}

/**
 * The "Extensões" screen, in the peek card (one screen: a tab of it already open is brought forward and refreshed; the one
 * in the card gets the keyboard). "Abrir nesta mesa" in the card makes it a tab (openScreenTab).
 */
function openExtensions(): void {
  const id = peekScreen(extensionsLayout.id)
  if (id && findPanel(id)) void extensionsPanels.get(id)?.refresh()
}

const extensionsHost: ExtensionsHost = {
  rows: async () => {
    const [main, outside] = await Promise.all([window.tether.listMainExtensions(), window.tether.outsideExtensions.list()])
    const failed = [...rendererActivation.failed, ...main.failed, ...(main.daemonFailed ?? [])]
    // A dev-only extension is offered only while the app runs from a clone of the source (ExtensionManifest.devOnly).
    const offered = extensionCatalog().filter(m => !m.devOnly || main.fromSource !== false)
    const next = resolveExtensions(nextCatalog(extensionCatalog(), outside), main.choices, PRODUCT_EXTENSIONS)
    return extensionRows(offered, failed, next, runningStates, main.activeChoices && extensionStates(main.activeChoices), main.external, outside)
  },
  setEnabled: async (id, on) => {
    // One that turns on with no restart does it here; when it could not, the choice is written for the next start, as the others.
    if (on && uiExtensions.some(e => e.manifest.id === id && e.manifest.live) && !(await turnOnHere(id))) return {}
    return window.tether.setExtensionEnabled(id, on)
  },
  relaunch: () => window.tether.command('relaunch-app'),
  install: { api: window.tether.outsideExtensions, pickFolder: initial => window.tether.pickFolder(initial), ask: spec => askDialog(spec) },
  menu: (x, y, rows, opener, strip) => { showContextMenu(x, y, fromExtMenu(rows), opener, undefined, { ...OUTSIDE_SURFACE, strip, preset: true }) },
}

/**
 * Shows the card that installs (or updates) the extension of a folder, in the "Extensões" screen: what a link or an agent may
 * ask for. It never confirms: the answer is the person's, in the card.
 */
function proposeExtension(folder: string): void {
  openExtensions()
  const panel = [...extensionsPanels.values()][0]
  if (panel) void panel.install(folder)
}

const dispatcher = new ChordDispatcher({
  modalOpen,
  // The peek card open: only the palette and the card's own close keep their chords (peek-rules.ts PEEK_KEEPS). Docked, the
  // filter holds only while the keyboard is in the card: the conversation and the tree around it keep every chord.
  keeps: () => peekCard?.isOpen && (peekCard.isModal || peekCard.contains(document.activeElement)) ? peekChordKeeps : undefined,
  editorChord: (first, second) => { const id = commandPaneId(); return !!id && !!liveTypeOf(paneTypes, id)?.editorChord?.(id, first, second) },
})
let pill: ChordPill
/** The keydown the dispatcher let through to the terminal (Ctrl+K twice = ^K): the panel's own policy must not take it back. */
let letThrough: KeyboardEvent | undefined

/**
 * The ≡ menu: every item names a command; the hint, the greying and the run come from the registry. It is drawn by the
 * common context menu each time it opens (surface "app-menu", level `fixo`: the rows as given, no strip, no marks), so it
 * holds the registry as it is then: the extensions' items, the `when` of each, the live check of a checkbox.
 */
let appMenu: SelectMenu | undefined

function closeAppMenu(): void { if (appMenu?.element.isConnected) appMenu.close(); appMenu = undefined }

/** Whether the ≡ menu is up (it exists in the page only while open). */
const appMenuOpen = (): boolean => appMenu?.element.isConnected === true

/** The registry's ≡ rows as the drawer's entries: a row's id is its command, and it keeps `data-command` (a submenu row, `data-submenu`). */
function appMenuEntries(ctx: CommandContext): MenuEntry[] {
  const row = (r: AppMenuItem): MenuItem[] => {
    const command = commands.get(r.command)
    if (!command) { console.error(`menu item without a command: ${r.command}`); return [] }
    return [{
      id: r.command, icon: (r.icon ?? '') as IconName, label: r.label, data: { ...r.data, command: r.command },
      // Items whose command is unavailable now (no active pane, a single desk…) are greyed out, not hidden.
      disabled: !commands.isAvailable(command, ctx),
      ...(r.danger ? { danger: true } : {}), ...(r.kind ? { checked: r.checked === true, ...(r.kind === 'radio' ? { radio: true } : {}) } : {}),
      run: () => { void commands.run(r.command, 'menu') },
    }]
  }
  const rows = appMenuRows(menuRegistry.build(MenuId.App, ctx), id => commands.get(id)?.title).flatMap((r): MenuEntry[] => {
    if (r === 'sep') return [SEP]
    if ('heading' in r) return [r]
    if ('submenu' in r) return [{ icon: (r.icon ?? '') as IconName, label: r.label, data: { submenu: r.submenu }, children: r.children.flatMap(row), run: () => {} }]
    return row(r)
  })
  return withStopRow<MenuEntry>(rows, isNarrow(), e => e === SEP, () => ({ id: 'phone.stop-agents', icon: 'stop-circle', label: 'Parar agentes…', run: () => { openStopAgents(stopHost()) } }))
}

function setupMenu(): void {
  const btn = $('btn-menu')
  // The menu's own click-away closing runs (capture) before this button's handler: what it was before the click says whether this click toggles it off.
  let wasOpen = false
  window.addEventListener('click', ev => { wasOpen = btn.getAttribute('aria-expanded') === 'true' && btn.contains(ev.target as Node) }, true)
  btn.addEventListener('click', ev => {
    ev.stopPropagation()
    if (wasOpen) { wasOpen = false; closeAppMenu(); return }
    const at = btn.getBoundingClientRect()
    appMenu = showContextMenu(at.right, at.bottom + 2, appMenuEntries(commandContext()), btn, undefined, { id: 'app-menu', level: 'fixo', elementId: 'app-menu', alignRight: true })
    paintMenuHints()
  })
}

// ---------- toolbar: theme menu and connection popover ----------

/** The theme icon's menu (Claro · Automático · Escuro): a choice list drawn by the common context menu (surface "theme", level `fixo`). */
let themeMenu: SelectMenu | undefined

function closeThemeMenu(): void { themeMenu?.close(); themeMenu = undefined }

/** Every setting Ctrl+P shows: the registry's and the terminal's look. */
async function listSettings(): Promise<SettingEntry[]> {
  return [...(await window.tether.settingsList()).entries, ...terminalEntries(appearance)]
}

async function changeSetting(entry: SettingEntry): Promise<void> {
  if (entry.key === TERMINAL_THEME_KEY) { themeDialog.show(); return }
  if (entry.key === TERMINAL_FONT_KEY) { themeDialog.show('font'); return }
  await editSetting(entry, {
    pick: spec => door.pickList(spec),
    set: (key, value) => window.tether.settingsSet(key, value),
    reset: key => window.tether.settingsReset(key),
    fail: message => showToast({ text: message, ms: 8000 }),
  })
}

async function changeSettingByKey(key: string): Promise<void> {
  const entry = (await listSettings()).find(e => e.key === key)
  if (entry) await changeSetting(entry)
}

function setupThemeMenu(): void {
  const btn = $('btn-theme')
  const rows: { id: string; setting: ThemeState['setting']; icon: IconName }[] = [
    { id: 'theme.light', setting: 'light', icon: 'sun' },
    { id: 'theme.auto', setting: 'auto', icon: 'circle-half' },
    { id: 'theme.dark', setting: 'dark', icon: 'moon' },
  ]
  // The menu's own click-away closing runs (capture) before this button's handler: what it was before the click says whether this click toggles it off.
  let wasOpen = false
  window.addEventListener('click', ev => { wasOpen = btn.getAttribute('aria-expanded') === 'true' && btn.contains(ev.target as Node) }, true)
  btn.addEventListener('click', ev => {
    ev.stopPropagation()
    if (wasOpen) { wasOpen = false; closeThemeMenu(); return }
    const at = btn.getBoundingClientRect()
    themeMenu = showContextMenu(at.left, at.bottom + 2, rows.map((r): MenuEntry => ({
      id: r.id, icon: r.icon, label: THEME_LABEL[r.setting], checked: theme.setting === r.setting,
      run: () => window.tether.setTheme(normalizeTheme(r.setting)),
    })), btn, undefined, { id: 'theme', level: 'fixo' })
    themeMenu?.element.querySelector<HTMLElement>('li[aria-checked="true"]')?.focus()
  })
}

/** The connection popover while it is in the phone's drawer; undefined from 700 px up. */
let connHosted: HostedPopup | undefined

/** The connection icon's popover: shows on hover, and stays open on click until a click outside or Esc. */
function setupConnectionPopover(): void {
  const wrap = $('conn-wrap')
  const btn = $('conn')
  wrap.addEventListener('mouseenter', () => renderConnection())
  btn.addEventListener('click', ev => {
    ev.stopPropagation()
    const open = !wrap.classList.contains('pinned')
    renderConnection()
    wrap.classList.toggle('pinned', open)
    btn.setAttribute('aria-expanded', String(open))
    if (!open) { connHosted?.close(); return }
    statusBar?.close()
    connHosted = hostPopup($('conn-pop'), { title: 'Conexão', key: 'connection', opener: btn, closed: () => { connHosted = undefined; wrap.classList.remove('pinned'); btn.setAttribute('aria-expanded', 'false') } })
  })
  // In the drawer, the click outside and Esc are the drawer's.
  document.addEventListener('click', ev => { if (!connHosted && !wrap.contains(ev.target as Node)) { wrap.classList.remove('pinned'); btn.setAttribute('aria-expanded', 'false') } })
  btn.setAttribute('aria-controls', 'conn-pop')
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' || connHosted || !wrap.classList.contains('pinned')) return
    const inside = wrap.contains(document.activeElement) && document.activeElement !== btn
    wrap.classList.remove('pinned'); btn.setAttribute('aria-expanded', 'false')
    if (inside) btn.focus() // the focus was on a button inside the popover, which is about to disappear
  }, true)
  $('conn-restart').hidden = !offers('daemon.restart')
  $('conn-restart').addEventListener('click', ev => { ev.stopPropagation(); closeToolbarPopups(); window.tether.command('restart-daemon') })
}

let bell: { close(): void } | undefined
let updateNotice: { paintBadge(): void } | undefined
let sessionSearch: SessionSearch | undefined
/** The sources of the top bar's search, in registration order (TetherUi.search). */
const searchSources: SearchSource[] = []
function addSearchSource(source: SearchSource): () => void {
  searchSources.push(source)
  sessionSearch?.sourcesChanged()
  return () => {
    const i = searchSources.indexOf(source)
    if (i === -1) return
    searchSources.splice(i, 1)
    sessionSearch?.sourcesChanged()
  }
}

function closeToolbarPopups(): void {
  connHosted?.close()
  statusBar?.close()
  bell?.close()
  $('conn-wrap').classList.remove('pinned')
  $('conn').setAttribute('aria-expanded', 'false')
  closeThemeMenu()
}

/** Fills the connection popover from the last connection state and the slots. */
function renderConnection(): void {
  const state = connection
  if (!state) return
  $('conn-pipe').textContent = state.pipe
  $('conn').title = state.connected ? `tetherd conectado (${state.pipe})` : `tetherd desconectado (${state.pipe})`
  $('conn-state').textContent = state.connected ? 'tetherd · conectado' : `tetherd · desconectado (${state.error})`
  $('conn-pid').textContent = state.connected ? String(state.pid) : '—'
  $('conn-version').textContent = state.connected ? state.version : '—'
  const all = [...slots.values()]
  const running = all.filter(isLiveSlot).length
  const waiting = all.filter(s => s.attention === 'waiting').length
  $('conn-agents').textContent = state.connected ? `${running} rodando · ${waiting} aguardando` : '—'
}

// ---------- wiring ----------

function setupUi(): void {
  // Static icons: <span data-icon="name"> in index.html becomes the inline SVG.
  for (const el of document.querySelectorAll<HTMLElement>('[data-icon]')) el.replaceChildren(icon(el.dataset.icon as IconName))
  sessionSearch = setupSessionSearch($('session-search'), {
    sessions: searchableTabs,
    placeOf: id => placeOf(id) ?? savedFramePlace(id),
    jump: jumpToTab,
    sources: () => searchSources,
  })
  setupToolbarOverflow($('toolbar'))
  bell = setupBell({
    openSlot: slotId => openSlot(slotId, true, true),
    openUpdate: () => { if (settingsRevealer) settingsRevealer(UPDATE_CHANNEL_KEY); else void commands.run('settings.show', 'menu') },
    showSettings: key => { if (settingsRevealer) settingsRevealer(key); else void commands.run('settings.show', 'menu') },
    closeOthers: () => { connHosted?.close(); statusBar?.close(); $('conn-wrap').classList.remove('pinned'); closeThemeMenu() },
  })
  // A ⚡: to its drawer, and the same click back to the desk the person came from (toggleTarget). The arrow: the drawers' menu.
  const drawerArrow = $('btn-drawer-menu')
  let drawerMenuWasOpen = false
  drawerArrow.addEventListener('pointerdown', () => { drawerMenuWasOpen = drawerArrow.getAttribute('aria-expanded') === 'true' })
  $('drawer-split').addEventListener('contextmenu', ev => {
    const bolt = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.drawer-bolt') : null
    if (!bolt?.dataset.drawer) return
    ev.preventDefault()
    openDrawerPillMenu(bolt.dataset.drawer, ev.clientX, ev.clientY, bolt)
  })
  $('drawer-split').addEventListener('click', ev => {
    const bolt = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.drawer-bolt') : null
    const more = ev.target instanceof Element ? ev.target.closest<HTMLElement>('.drawer-more') : null
    if (more && bolt?.dataset.drawer) { ev.stopPropagation(); const r = more.getBoundingClientRect(); openDrawerPillMenu(bolt.dataset.drawer, r.left, r.bottom + 4, bolt); return }
    if (bolt?.dataset.drawer) { toggleTarget(bolt.dataset.drawer); return }
    if (ev.target instanceof Element && ev.target.closest('#btn-drawer-menu')) {
      // A click on the arrow while its menu is open closes it (the menu's own outside click already did).
      if (drawerMenuWasOpen) { drawerMenuWasOpen = false; return }
      openDrawersMenu()
    }
  })
  commands.register(...appCommands(commandHost))
  commands.register(...workspaceCommands({
    pickAndOpen: async () => { const f = await window.tether.pickFolder(currentProject); if (f) openProject(f) },
    open: folder => commandActs.openProject({ folder }),
    pin: ask => commandActs.pinProject(ask),
    toggleTarget: () => folderOf(projectFolders, paneCwdOf(currentDesk().activePanel?.id), CASE_INSENSITIVE) ?? projectFolders.find(f => f.path === currentProject),
    togglePin: path => setWorkspace(togglePin(workspaceState, path, CASE_INSENSITIVE)),
  }))
  palette = new CommandPalette($<HTMLDialogElement>('palette'), commands, () => paletteMode, {
    list: listSettings,
    edit: changeSetting,
  }, {
    all: () => palettePrefixes(extensionCatalog()),
    provider: prefix => prefixProviders.get(prefix),
    visited: () => paneVisits.list(),
    noteVisit: paneId => paneVisits.note(paneId),
  })
  setupMenu()
  setupBuilder()
  setupTopBar()
  paintKeyHints() // the tooltips and the menu hints that read the key table (painted again when the table changes)
  $('btn-retry').addEventListener('click', () => window.tether.reconnect())
  setupThemeMenu()
  setupConnectionPopover()
  if (offers('app.update')) updateNotice = setupUpdateNotice()
  statusBar = new StatusBar($('status-area'), statusRegistry, { contextMenu: (x, y, entries, ext) => showContextMenu(x, y, fromExtMenu(entries, ext), undefined, undefined, ext ? { id: `ext:${ext}:status`, label: `${extDisplayName(ext)}: barra de status` } : undefined) })
  statusBar.render()
  // The popup's Esc (the dialog's own `cancel`, when the focus is outside the chooser), its × and a click on the backdrop all cancel the way the chooser does.
  const dlgNew = $<HTMLDialogElement>('dlg-new')
  dlgNew.addEventListener('cancel', ev => { ev.preventDefault(); popupCancel?.() })
  dlgNew.addEventListener('mousedown', ev => { if (ev.target === dlgNew) { ev.preventDefault(); popupCancel?.() } })
  $('btn-new-close').addEventListener('click', () => popupCancel?.())
  setupSessionsMenu()
  document.addEventListener('click', ev => {
    if (sessionsMenu?.isOpen() && !sessionsMenu.contains(ev.target as Node)) sessionsMenu.setOpen(false)
  })

  // The keyboard dispatch (chord-dispatch.ts): a key in a scope (terminal, note, window) resolves through the key
  // table to a command id, or opens a two-key chord (the pill shows it). It runs in the CAPTURE phase so a key that
  // is the app's never reaches xterm or Monaco; what is not the app's passes untouched. Inside a note, a chord on an
  // arrow key stays the editor's (key-capture.ts editorKeyOwner), and the second key of a chord goes to the editor
  // first (monaco-chords.ts). The screen's own capture boxes (recording a key, searching by key) take every key.
  pill = new ChordPill({ titleOf: id => commands.get(id)?.title, groupOf: id => commands.get(id)?.group, showKeybindings: () => { void commands.run('keybindings.show', 'cli') } })
  document.addEventListener('keydown', ev => {
    const target = ev.target instanceof Element ? ev.target : undefined
    if (target?.closest('.kb-veil, .kb-live')) { if (dispatcher.waiting) { dispatcher.cancel(); pill.hide() } return }
    // A widget that handles a plain key itself says so (data-own-keys="F2 Delete": the explorer's tree renames and trashes
    // its row): the key is the widget's, unless a chord is pending or a modifier is held.
    const owner = target?.closest<HTMLElement>('[data-own-keys]')
    if (owner && !dispatcher.waiting && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && (owner.dataset.ownKeys ?? '').split(' ').includes(ev.key)) return
    // A widget that owns Ctrl chords (data-own-chords="= + - 0": the image viewer's zoom) keeps them instead of the terminal font's.
    const chordOwner = target?.closest<HTMLElement>('[data-own-chords]')
    if (chordOwner && !dispatcher.waiting && ev.ctrlKey && !ev.altKey && !ev.metaKey && (chordOwner.dataset.ownChords ?? '').split(' ').includes(ev.key)) return
    // While a chord waits, the navigation keys scroll the pill's list (it is often taller than the window).
    if (dispatcher.waiting && pill.scrollKey(ev)) { ev.preventDefault(); ev.stopPropagation(); return }
    const where = keyScopeOf(target)
    if (where === 'note' && !dispatcher.waiting && /^Arrow(Up|Down|Left|Right)$/.test(ev.code)) return
    const action = dispatcher.press(ev, where)
    const take = (): void => { ev.preventDefault(); ev.stopPropagation() }
    switch (action.type) {
      case 'pass': return
      case 'wait': take(); return
      case 'cancel': take(); pill.hide(); return
      case 'pass-prefix-key': letThrough = ev; pill.hide(); return
      case 'prefix': take(); pill.wait(action.first, action.next, where === 'terminal'); return
      case 'editor': {
        take(); pill.hide()
        const id = commandPaneId()
        if (id) liveTypeOf(paneTypes, id)?.runEditorChord?.(id, action.keys[0]!, ev)
        return
      }
      case 'unknown': take(); pill.unknown(action.keys); return
      case 'run': {
        const command = commands.get(action.command)
        const chord = action.keys.length > 1
        // A binding to a command that does not exist (a feature not built yet, an old file): a chord is swallowed and
        // told; a single key passes as if unbound.
        if (!command) { if (chord) { take(); pill.unknown(action.keys) } return }
        if (!commands.isAvailable(command)) {
          if (command.keepKeyWhenUnavailable && !chord) return
          take(); pill.hide(); return
        }
        take()
        if (command.ignoreRepeat && ev.repeat) return // a held key is one toggle
        if (chord) pill.done(action.keys, command.id); else pill.hide()
        void commands.run(command.id, 'key')
      }
    }
  }, true)
  // Alt+click on the tab of any pane opens its quick view: a slot's as the agent's card (peek), any other as its pane (peekPane).
  // The pointerdown is stopped from activating the tab (dockview activates unless it is already defaultPrevented); the peek
  // runs on the click, so a drag that began on the tab never peeks. This runs before the tab's own buttons and the rename's
  // field, which keep their clicks (ownsPress).
  const peekTabOf = (ev: MouseEvent): string | undefined => {
    if (!isPeekClick(ev) || !(ev.target instanceof Element) || ownsPress(ev.target)) return undefined
    // dockview's own tab wraps the core's (`.tether-tab`).
    const tabEl = ev.target.closest('.dv-tab')
    return tabEl ? allPanels().find(p => p.view.tab.element === tabEl || p.view.tab.element.contains(tabEl) || tabEl.contains(p.view.tab.element))?.id : undefined
  }
  document.addEventListener('pointerdown', ev => { if (peekTabOf(ev)) ev.preventDefault() }, true)
  document.addEventListener('click', ev => {
    const id = peekTabOf(ev)
    if (!id) return
    ev.preventDefault(); ev.stopPropagation()
    if (slots.has(id)) peek(id); else peekPane(id, { from: ev.target instanceof HTMLElement ? ev.target : undefined })
  }, true)
  // Esc outside a terminal closes the peek card (the dispatcher left it alone: no chord was pending); after it, the builder
  // mode's (a lower priority: an Esc the card, a popup, a menu or a dialog took never leaves the builder). The drawer is a
  // desk: Esc there is the programs', as on any desk.
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && peekCard?.isOpen) peekEscapeOutside(ev) })
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' || ev.defaultPrevented || ev.ctrlKey || ev.altKey || ev.shiftKey || ev.metaKey) return
    if (builderEscape()) ev.preventDefault()
  })
  // Last: an Esc nobody took (the quick view, the builder mode, a dialog or menu) closes the open popup, outside its content.
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape') return
    const open = desks.isPopup(desks.activeDeskId)
    if (!open) return
    const closes = popupEscCloses({
      open, taken: ev.defaultPrevented || escBlocked() || (peekCard?.isOpen ?? false),
      modifiers: ev.ctrlKey || ev.altKey || ev.shiftKey || ev.metaKey, at: popupEscPlace(ev.target),
    })
    if (!closes) return
    ev.preventDefault()
    closePopupDesk()
  })
  // A pending prefix does not survive a click or the window losing the focus.
  document.addEventListener('mousedown', () => { if (dispatcher.waiting) { dispatcher.cancel(); pill.hide() } }, true)
  window.addEventListener('blur', () => { dispatcher.cancel(); pill.hide() })
  window.tether.onKeybindingsChanged(applyKeybindingsFile)
  void window.tether.keybindingsRead().then(applyKeybindingsFile)
  // Back to the window: the pane in front of the user is seen.
  window.addEventListener('focus', () => markSeenIfWatched())
  document.addEventListener('visibilitychange', () => markSeenIfWatched())
}

// Test hooks (Playwright reads these through page.evaluate).
declare global {
  interface Window {
    __tether: {
      /** What each extension exposes (TetherUi.test.expose); a name no core hook has is also set flat here. */
      ext: Record<string, Record<string, unknown>>
      /** The core notice on screen (TetherUi.toast) and its action's label. */
      uiToast(): { text: string; action?: string } | undefined
      /** The status registry (e2e declares and registers a test icon through it). */
      status: StatusRegistry
      /** The layout as it would be saved (v3: desks → frames → panes, the side bars). */
      layout(): Layout
      /** The side bars (F10): each side's strip, open pad and widths; the live pad views. */
      sidebars(): ReturnType<SideBars['snapshot']> | undefined
      toggleSideBar(side: 'left' | 'right'): void
      togglePad(id: string): void
      /** Shows the card of the extension in a folder (what a link will ask for); it installs nothing. */
      proposeExtension(folder: string): void
      /** Sets how a pad opens ('sticky' | 'float'); the menu that sets it comes later. */
      setPadMode(id: string, mode: 'sticky' | 'float'): void
      /** Opens a file the way the explorer and the extensions do (TetherUi.openers.open): the core's file opening. */
      openFile(path: string): Promise<void>
      /** The live frames of the pads (F10b): which pad, which desk, its panes, shown or not. */
      padFrames(): { pad: string; desk?: string; panes: string[]; shown: boolean }[]
      /** Opens a slot as a pane in the shown frames of a pad (the active desk's, for a desk pad). */
      focusablePanel(): string | undefined
      activatePanel(id: string): void
      openSlotInPad(slotId: string, padId: string): void
      movePad(id: string): void
      restorePad(id: string): void
      /** A frame's dockview JSON (the active frame when no id is given). */
      frameLayout(frameId?: string): SerializedDockview | undefined
      frameIds(): string[]
      activeFrameId(): string | undefined
      /** The builder mode (builder-mode.ts): on or off, and switching it (leaving gives the keyboard back as the button does). */
      builder(): boolean
      setBuilder(on: boolean): void
      frameOf(slotId: string): string | undefined
      panelIds(): string[]
      /** The JSON language service's diagnostics of an open file (Monaco markers; severity 8 error, 4 warning). */
      modelMarkers(path: string): { severity: number; message: string; line: number }[]
      activeId(): string | undefined
      /** The pane new panes and the shortcuts act on: the drawer's, the focused pad's or the visible desk's active pane. */
      currentPane(): string | undefined
      /** The pane the pane's commands and chords aim at now: the tab lent to the peek card while the keyboard is in it, else currentPane (peek-rules.ts cardHoldsKeys). */
      commandPane(): string | undefined
      slots(): SlotState[]
      text(slotId: string): string
      connection(): ConnectionState | undefined
      activate(slotId: string): void
      /** Opens a panel for a slot the daemon already has (as the "closed slots" menu does). */
      openSlot(slotId: string): void
      /** Feeds a slot state as if the daemon had sent it (screenshots of states the daemon cannot produce on demand). */
      applyState(slot: SlotState): void
      /** The theme state painted right now (setting + scheme). */
      theme(): ThemeState
      /** The xterm palette a panel is using (its `theme.background`, etc). */
      termTheme(slotId: string): Record<string, string | undefined> | undefined
      /** The xterm font options a panel is using, which renderer it got and whether its ligatures addon is loaded. */
      termOptions(slotId: string): { fontFamily: string; fontWeight: number | string; fontWeightBold: number | string; fontSize: number; lineHeight: number; letterSpacing: number; minimumContrastRatio: number; renderer: string; ligatures: boolean } | undefined
      /** The path link under the pointer in a terminal: underlined, hand pointer, and the pane's tooltip (empty without one). */
      linkHover(slotId: string): { underline: boolean; hand: boolean; title: string } | undefined
      /** The terminal appearance in force. */
      terminalAppearance(): TerminalAppearance
      /** Opens "Tema do tether…" as the menu does. */
      openTerminalTheme(): void
      /** Whether the browser has the font face loaded (`document.fonts.check`). */
      fontLoaded(spec: string): boolean
      /** The dialog's sample terminal: its buffer text, options and whether its ligatures addon is loaded (undefined while the dialog is closed). */
      sample(): { text: string; fontFamily: string; background: string | undefined; ligatures: boolean } | undefined
      /**
       * What a terminal canvas (WebGL renderer) actually painted: the top-left `maxW`×`maxH` CSS px as a PNG data
       * URL and how many of those pixels differ from the corner one. A window capture does not see a WebGL
       * canvas in the offscreen (hidden) window, so this is how tests look at the rendering.
       */
      paint(selector: string, maxW: number, maxH: number): { png: string; painted: number; width: number; height: number } | undefined
      /** Remembered dialog answers as the renderer sees them. */
      confirmations(): Confirmations
      /** The capsule: visible desks, the ones behind the "+N", the active one. */
      switchState(): { visible: string[]; hidden: string[]; active: string }
      /** The desk colour line: on/off (settings `ui.deskLine`). */
      deskLine(): boolean
      /** The other two signal modes: the folder-shaped outline on the focused pane and the dim of unfocused frames. */
      signals(): { tabBorder: boolean; dimUnfocused: boolean; dimLevel: string }
      /** Asks to close a panel exactly as the tab's × does (dialog included). */
      closePanel(slotId: string): void
      /** The projects (F8): the folders, the pinned roots, the current one. */
      workspace(): { folders: readonly ProjectFolder[]; pinned: { path: string }[]; current: string | undefined }
      openFolder(path: string): void
      unpinProject(path: string): void
      toggleProjectPin(path: string): void
      /** A known slot's pane on the visible desk, without starting it (an agent created with start:false stays still). */
      addSlotPane(slotId: string): void
      /** What the action bars did since `reset` (app/renderer/action-bar.ts barStats), with the searches of where panes live (desk.ts placeStats); `reset` zeroes them first. */
      actionBars(reset?: boolean): typeof barStats & { placeScans: number }
      /**
       * A bar on `surface` with these rows, in the element `host` (a selector): mounts it, or redraws it with new rows when one
       * is mounted; `null` disposes it. Its ⋮ opens the surface's menu without the strip. Test only.
       */
      testBar(host: string, surface: string, rows: { id: string; slot?: string; label: string; icon: string; pin?: MenuPin; checked?: boolean; disabled?: boolean }[] | null): void
      /** Closes a pane without asking (the slot stays, in "Slots fechados"). */
      detachPane(slotId: string): void
      describePane(id: string): PaneInfo | undefined
      /** The terminal font size in use (appearance.fontSize). */
      fontSize(): number
      /** Opens the tab's inline rename, as a double click does. */
      startRename(slotId: string): void
      /** The launch profiles as the renderer sees them. */
      profiles(): Profile[]
      /** Opens the profile manager (on a profile, or 'new'). */
      openProfiles(id?: string): void
      /** Opens "Trocar perfil…" for a panel, as the header pill does. */
      switchProfile(slotId: string): void
      /** "Duplicar painel" relative to a panel (pane / frame / desk level), as the menus and the "+" do. */
      duplicate(slotId: string, direction: Direction, level?: Target['level']): void
      /** The terminal's current selection text ('' when none). */
      selection(slotId: string): string
      /** The terminal's grid as xterm sized it (rows grow when the pane header collapses). */
      termSize(slotId: string): { cols: number; rows: number } | undefined
      /** Selects the first occurrence of `needle` in the terminal buffer (as a user would with the mouse); false when absent. */
      selectText(slotId: string, needle: string): boolean
      /** Cell size in CSS px (to aim the mouse at a given row/column). */
      cellSize(slotId: string): { width: number; height: number } | undefined
      /** Where the first occurrence of `needle` is on screen (viewport row/column), or undefined when absent or scrolled out. */
      screenPos(slotId: string, needle: string): { row: number; col: number } | undefined
      /** The mouse tracking mode the program asked for ('none' when it did not). */
      mouseMode(slotId: string): string | undefined
      /** Writes to the xterm as if the program had (tests: ConPTY does not forward every DECSET). */
      inject(slotId: string, data: string): void
      /** Whether the pane has an xterm right now (a parked pane out of view releases it). Never mounts one. */
      termMounted(slotId: string): boolean
      /** How many terminal panes have an xterm right now. */
      termsMounted(): number
      /** The row of desks with each desk's panes and attention counts, and the active desk. */
      desks(): { id: string; name: string; color: string; panes: string[]; attention: DeskAttention }[]
      activeDesk(): string
      /** Declares a system desk (a desk outside the queue, with a pill in the capsule); returns the function that removes its command. */
      declareSystemDesk(decl: { id: string; title: string; icon?: IconName }): () => void
      toggleSystemDesk(id: string): void
      /** Takes back everything an extension registered (what a failed activation does): its badges and seals go with it. */
      disposeExtension(id: string): void
      systemDesks(): { id: string; name: string; panes: string[]; active: boolean }[]
      deskOf(slotId: string): string | undefined
      switchDesk(id: string): void
      createDesk(side: 'before' | 'after', relativeTo?: string): string
      /** What an extension's `ui.create.slot` does: a pane of a profile born in a desk (not switched to). */
      createSlotOn(spec: { deskId: string; kind: string; cwd: string; profileId?: string }): Promise<{ paneId: string } | { error: string }>
      renameDesk(id: string, name: string): void
      recolorDesk(id: string, color: string): void
      moveDesk(id: string, to: number): void
      /** Closes a desk exactly as its menu does (the dialog included when it has panes). */
      closeDesk(id: string): void
      movePaneToDesk(slotId: string, deskId: string): void
      /** Opens the "Mover…" dialog for a pane. */
      openMove(slotId: string, mode?: MoveMode): void
      /** The dialog's destination tree as it would be built now. */
      moveTree(): ScopeModel[]
      moveFrameToDesk(slotId: string, deskId: string): void
      /** The drawer: open or not, its panes, the attention counts of its panes. */
      drawer(): { open: boolean; panes: string[]; frames: string[]; attention: DeskAttention }
      /** The surface freeze: what holds the signal, the pictures on screen, the last freeze/thaw times. */
      freeze(): { reasons: string[]; pictures: number; timings: FreezeTiming[] }
      toggleDrawer(): void
      openDrawer(): void
      closeDrawer(): void
      inDrawer(slotId: string): boolean
      movePaneToDrawer(slotId: string): void
      movePaneFromDrawer(slotId: string): void
      moveFrameToDrawer(slotId: string): void
      moveFrameFromDrawer(slotId: string): void
      /** The command registry as the palette sees it: every command with its hint and whether it is available now. */
      commands(): { id: string; title: string; hint: string; available: boolean }[]
      /** Runs a command by id, as the CLI will (`tether run <id>`). */
      runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
      /** Passes over a desk's boards and their constraint writes since the start (boards.ts boardStats). */
      boardStats(): { passes: number; writes: number }
      builderPill(): { draws: number } | undefined
      /** TetherUi `panes.peek`, and the card's state: open, the slot it shows, whether its terminal is the routed one. */
      peek(slotId: string): void
      peekState(): {
        open: boolean; slotId?: string; routed: boolean; lent: boolean; screen?: string; screenType?: string; under?: string; underRouted?: boolean
        /** The quick view of a pane: the pane shown, whether its content is in the card, why not, and modal or docked. */
        pane?: string; paneLent?: boolean; refusal?: LendRefusal; mode?: 'modal' | 'docked'
      }
      /** TetherUi `panes.peekPane`, modal (docked: `over` is the element of that selector). */
      peekPane(paneId: string, over?: string): void
      /** The quick view's lending (lendPane) into a test host fixed over the window (`.pane-loan-test-host`): 'ok' or why not. */
      lendPane(paneId: string): 'ok' | LendRefusal
      /** Gives back a pane the hook lent; false when the hook holds no loan of it. */
      giveBackPane(paneId: string): boolean
      /** A pane's loan: its shell's state (absent = no shell), whether the hook holds it, how many times its loan was lost. */
      paneLoan(paneId: string): { state?: LoanState; held: boolean; lost: number }
      /** "Hibernar mesa" without the dialog (the desk's agents stop, its panes stay mounted); "Despertar". */
      hibernateDesk(id: string): Promise<void>
      wakeDesk(id: string): string[]
      /** The palette: open or not, its mode, the ids on screen in order, the field's text. */
      palette(): { open: boolean; mode?: PaletteInputMode; shown: string[]; input: string }
      /** Opens the palette as the chord does. */
      showPalette(mode?: PaletteMode): void
      /** The "Atalhos de teclado" screens, the chord pill and the key table (keys as the file writes them). */
      pill(): { state: string; text: string; continuations: number }
      keyTable(): { keys: string; command: string; where: string[]; source: string }[]
      closedPanes(): number
      paneRequests(): ReturnType<PaneRequests['snapshot']>
      /** The empty panes: id, the folder the chooser shows, the radio selected, focus, error. */
      empties(): EmptySnapshot[]
      empty(id: string): EmptySnapshot | undefined
      /** The popup's chooser ("Novo painel…" / focus mode), while open. */
      chooser(): ChooserSnapshot | undefined
      /** Ctrl+Shift+T: an empty tab (origin add) in the active group. */
      newTab(): void
      /** The tab index of a pane inside its group and the group's id (where a replacement must land). */
      tabIndex(id: string): number | undefined
      groupOf(id: string): string | undefined
    }
  }
}

/** The bar of the test hook `testBar`, with the rows it shows. */
let testBarOf: { bar: ActionBar; rows: ContextMenuRow[] } | undefined

/** The loans the test hook `lendPane` holds, and how many times a pane's loan was lost (closed while lent). */
const testLoans = new Map<string, { loan: ShellLoan; done(): void }>()
const testLost = new Map<string, number>()

function setupTestHooks(): void {
  window.__tether = {
    ext: extTestHooks,
    /** The core notice on screen (toast.ts) and its action's label. */
    uiToast: () => toastSnapshot(),
    freeze: () => ({ reasons: surfaceHosts.freezes.reasons(), pictures: surfaceHosts.pictures(), timings: surfaceHosts.freezeTimings() }),
    status: statusRegistry,
    layout: () => layoutJSON(),
    sidebars: () => sidebars?.snapshot(),
    toggleSideBar: side => sidebars?.toggleSide(side),
    togglePad: id => sidebars?.toggle(id),
    proposeExtension,
    setPadMode: (id, mode) => sidebars?.setMode(id, mode),
    openFile: path => openFile(fileOpenHost, path, { side: false, root: '' }),
    padFrames: () => [...framePads].map(p => ({ pad: p.padId, ...(p.deskId ? { desk: p.deskId } : {}), panes: p.desk.panels.map(x => x.id), shown: p.isVisible })),
    openSlotInPad: (slotId, padId) => {
      const s = slots.get(slotId)
      const descriptor = padRegistry.get(padId)
      const owner = descriptor ? padOwner(descriptor) : undefined
      const pad = sidebars?.viewOf(padId, owner?.deskId ?? owner?.panelId)
      if (!s || !(pad instanceof FramesPad) || findPanel(slotId)) return
      const ref = pad.desk.activePanel?.id
      const panel = addPanel(s, undefined, ref)
      panel.api.setActive()
    },
    focusablePanel: () => focusablePanelId(),
    activatePanel: id => { findPanel(id)?.api.setActive() },
    movePad: id => sidebars?.move(id),
    restorePad: id => sidebars?.restore(id),
    frameLayout: frameId => (frameId ? desks.frames.get(frameId) : desks.activeFrame)?.dock.toJSON(),
    frameIds: () => desks.frameIds,
    builder: () => isBuilder(),
    setBuilder: on => { if (!on) leaveBuilder(); else setBuilder(true) },
    activeFrameId: () => desks.activeFrame?.id,
    frameOf: slotId => desks.frameOf(slotId)?.id,
    panelIds: () => desks.panels.map(p => p.id),
    /** The JSON language service's diagnostics of an open file (Monaco markers; severity 8 error, 4 warning). */
    modelMarkers: (path: string) => monaco.editor.getModelMarkers({ resource: monaco.Uri.file(path) }).map(m => ({ severity: m.severity, message: m.message, line: m.startLineNumber })),
    activeId: () => desks.activePanel?.id,
    currentPane: () => currentDesk().activePanel?.id,
    commandPane: () => commandPaneId(),
    slots: () => [...slots.values()],
    text: slotId => {
      const t = panels.get(slotId)?.terminal()
      if (!t) return ''
      const buf = t.buffer.active
      const lines: string[] = []
      for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '')
      return lines.join('\n').replace(/\n+$/, '')
    },
    connection: () => connection,
    activate: slotId => findPanel(slotId)?.api.setActive(),
    openSlot,
    applyState,
    theme: () => theme,
    termTheme: slotId => panels.get(slotId)?.terminal()?.options.theme as Record<string, string | undefined> | undefined,
    termOptions: slotId => {
      const p = panels.get(slotId)
      const t = p?.terminal()
      if (!p || !t) return undefined
      const o = t.options
      return { fontFamily: o.fontFamily!, fontWeight: o.fontWeight!, fontWeightBold: o.fontWeightBold!, fontSize: o.fontSize!, lineHeight: o.lineHeight!, letterSpacing: o.letterSpacing!, minimumContrastRatio: o.minimumContrastRatio!, renderer: p.renderer, ligatures: p.ligaturesActive }
    },
    linkHover: slotId => {
      const t = panels.get(slotId)?.terminal()
      if (!t) return undefined
      // xterm keeps the hovered link's state in its (private) linkifier; a test is the only reader.
      type Decorations = { underline: boolean; pointerCursor: boolean }
      type Linkifier = { _currentLink?: { state?: { decorations?: Decorations } } }
      const holder = (t as unknown as { _core?: { _linkifier?: Linkifier & { value?: Linkifier } } })._core?._linkifier
      const d = (holder?.value ?? holder)?._currentLink?.state?.decorations
      return { underline: !!d?.underline, hand: !!d?.pointerCursor, title: t.element?.getAttribute('title') ?? '' }
    },
    terminalAppearance: () => appearance,
    openTerminalTheme: () => themeDialog.show(),
    fontLoaded: spec => document.fonts.check(spec),
    sample: () => {
      const t = themeDialog.sampleTerminal
      if (!t) return undefined
      const buf = t.buffer.active
      const lines: string[] = []
      for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '')
      return { text: lines.join('\n').replace(/\n+$/, ''), fontFamily: t.options.fontFamily!, background: t.options.theme?.background, ligatures: themeDialog.sampleLigatures }
    },
    paint: (selector, maxW, maxH) => {
      // The WebGL addon appends its canvas after its 2D link layer: the last canvas is the one with the glyphs.
      const canvases = document.querySelectorAll<HTMLCanvasElement>(`${selector} canvas`)
      const src = canvases[canvases.length - 1]
      if (!src) return undefined
      const scale = src.width / Math.max(1, src.clientWidth)
      const width = Math.min(src.width, Math.round(maxW * scale))
      const height = Math.min(src.height, Math.round(maxH * scale))
      const out = document.createElement('canvas')
      out.width = width; out.height = height
      const ctx = out.getContext('2d')!
      ctx.drawImage(src, 0, 0, width, height, 0, 0, width, height)
      const px = ctx.getImageData(0, 0, width, height).data
      let painted = 0
      for (let i = 4; i < px.length; i += 4) if (px[i] !== px[0] || px[i + 1] !== px[1] || px[i + 2] !== px[2]) painted++
      return { png: out.toDataURL('image/png'), painted, width, height }
    },
    confirmations: () => confirmations,
    switchState: () => strip.state(),
    deskLine: () => ui.deskLine,
    signals: () => ({ tabBorder: ui.tabBorder, dimUnfocused: ui.dimUnfocused, dimLevel: ui.dimLevel }),
    closePanel: slotId => { void closePanel(slotId) },
    workspace: () => ({ folders: projectFolders, pinned: workspaceState.pinned, current: currentProject }),
    openFolder: path => openProject(path),
    unpinProject: path => setWorkspace(unpinFolder(workspaceState, path, CASE_INSENSITIVE)),
    toggleProjectPin: path => setWorkspace(togglePin(workspaceState, path, CASE_INSENSITIVE)),
    addSlotPane: slotId => { const s = slots.get(slotId); if (s && !findPanel(slotId)) addPanel(s).api.setActive() },
    testBar: (host, surface, rows) => {
      if (rows === null) { testBarOf?.bar.dispose(); testBarOf?.bar.element.remove(); testBarOf = undefined; return }
      const items: ContextMenuRow[] = rows.map(r => ({ ...r, run: () => {} }))
      if (testBarOf) { testBarOf.rows = items; testBarOf.bar.refresh(); return }
      const own: { bar?: ActionBar; rows: ContextMenuRow[] } = { rows: items }
      own.bar = createActionBar({
        entries: () => own.rows.filter((r): r is ContextMenuEntry => r === 'sep' || !('heading' in r)),
        label: 'Barra de teste',
        surface: { id: surface },
        openMenu: (x, y, opener, sub) => { showContextMenu(x, y, fromExtMenu(sub ?? own.rows), opener, undefined, { id: surface, preset: true, strip: false }) },
      })
      document.querySelector(host)?.append(own.bar.element)
      testBarOf = own as { bar: ActionBar; rows: ContextMenuRow[] }
    },
    actionBars: reset => { const out = { ...barStats, placeScans: placeStats.scans }; if (reset) { resetBarStats(); placeStats.scans = 0 } return out },
    detachPane: slotId => { void closePanel(slotId, { ask: false }) },
    describePane: id => describePane(id),
    fontSize: () => appearance.fontSize,
    startRename: slotId => { void startTabRename(slotId) },
    profiles: () => profiles,
    openProfiles,
    switchProfile: slotId => { void switchProfile(slotId) },
    duplicate: (slotId, direction, level = 'pane') => { void duplicatePanel(slotId, { level, placement: direction }) },
    selection: slotId => panels.get(slotId)?.terminal()?.getSelection() ?? '',
    termSize: slotId => { const t = panels.get(slotId)?.terminal(); return t ? { cols: t.cols, rows: t.rows } : undefined },
    selectText: (slotId, needle) => {
      const term = panels.get(slotId)?.terminal()
      if (!term) return false
      const buf = term.buffer.active
      for (let row = 0; row < buf.length; row++) {
        const col = (buf.getLine(row)?.translateToString(true) ?? '').indexOf(needle)
        if (col < 0) continue
        term.select(col, row, needle.length)
        return true
      }
      return false
    },
    screenPos: (slotId, needle) => {
      const term = panels.get(slotId)?.terminal()
      if (!term) return undefined
      const buf = term.buffer.active
      for (let row = 0; row < buf.length; row++) {
        const col = (buf.getLine(row)?.translateToString(true) ?? '').indexOf(needle)
        if (col < 0) continue
        const screenRow = row - buf.viewportY
        return screenRow >= 0 && screenRow < term.rows ? { row: screenRow, col } : undefined
      }
      return undefined
    },
    mouseMode: slotId => panels.get(slotId)?.terminal()?.modes.mouseTrackingMode,
    inject: (slotId, data) => panels.get(slotId)?.terminal()?.write(data),
    termMounted: slotId => panels.get(slotId)?.term !== undefined,
    termsMounted: () => { let n = 0; for (const p of panels.values()) if (p.term) n++; return n },
    desks: () => desks.desks.map(d => ({ ...d, panes: desks.panesOf(d.id).map(p => p.id), attention: deskAttention(d.id) })),
    activeDesk: () => desks.activeDeskId,
    declareSystemDesk,
    disposeExtension: id => { contributionStores.get(id)?.dispose() },
    toggleSystemDesk: id => desks.toggleSystem(id),
    systemDesks: () => desks.systemDesks.map(d => ({ id: d.id, name: d.name, panes: desks.panesOf(d.id).map(p => p.id), active: d.id === desks.activeDeskId })),
    deskOf: slotId => desks.deskOf(slotId),
    switchDesk: id => desks.switchTo(id),
    createDesk: (side, relativeTo) => desks.create(side, relativeTo),
    createSlotOn: spec => createSlotOn(spec),
    renameDesk: (id, name) => desks.rename(id, name),
    recolorDesk: (id, color) => desks.recolor(id, readDeskColor(color)),
    moveDesk: (id, to) => desks.move(id, to),
    closeDesk: id => { void closeDesk(id) },
    movePaneToDesk,
    openMove: (slotId, mode) => { void openMove(slotId, mode) },
    moveTree,
    moveFrameToDesk,
    drawer: () => ({ open: drawer.isOpen, panes: drawer.desk.panels.map(p => p.id), frames: drawer.desk.frameIds, attention: drawerAttention() }),
    toggleDrawer: () => toggleTarget(drawer.id),
    openDrawer: () => setDrawerOpen(true),
    closeDrawer: () => setDrawerOpen(false),
    inDrawer,
    movePaneToDrawer,
    movePaneFromDrawer,
    moveFrameToDrawer,
    moveFrameFromDrawer,
    commands: () => { const ctx = commandContext(); return commands.all().map(c => ({ id: c.id, title: c.title, hint: commands.hint(c), available: commands.isAvailable(c, ctx) })) },
    runCommand: id => commands.run(id, 'cli'),
    boardStats: () => ({ ...boardStats }),
    builderPill: () => builderPill ? { draws: builderPill.draws } : undefined,
    peek: slotId => peek(slotId),
    peekState: () => {
      const slotId = peekCard?.slotId
      const screen = peekCard?.screenId
      const under = peekCard?.underSlot
      const pane = peekCard?.paneId
      const refusal = peekCard?.paneRefusal
      return {
        open: !!peekCard?.isOpen, ...(slotId ? { slotId } : {}), routed: !!slotId && panels.get(slotId) === peekCard?.panel, lent: !!peekCard?.lentSlot,
        ...(screen ? { screen, screenType: peekCard!.screenType! } : {}), ...(under ? { under, underRouted: !!panels.get(under) } : {}),
        ...(pane ? { pane, paneLent: peekCard?.lentPane === pane } : {}), ...(refusal ? { refusal } : {}),
        ...(peekCard?.isOpen ? { mode: peekCard.isModal ? 'modal' as const : 'docked' as const } : {}),
      }
    },
    peekPane: (paneId, over) => {
      const el = over ? document.querySelector<HTMLElement>(over) ?? undefined : undefined
      peekPane(paneId, el ? { over: el } : {})
    },
    lendPane: paneId => {
      const host = document.createElement('div')
      host.className = 'pane-loan-test-host'
      host.dataset.pane = paneId
      host.style.cssText = 'position:fixed;left:24px;top:24px;width:640px;height:420px;z-index:90;background:var(--frame-bg);'
      document.body.append(host)
      const done = (): void => { host.remove(); testLoans.delete(paneId) }
      const loan = lendPane(paneId, host, () => { done(); testLost.set(paneId, (testLost.get(paneId) ?? 0) + 1) })
      if (typeof loan === 'string') { host.remove(); return loan }
      testLoans.set(paneId, { loan, done })
      return 'ok'
    },
    giveBackPane: paneId => {
      const held = testLoans.get(paneId)
      if (!held) return false
      held.loan.giveBack()
      held.done()
      return true
    },
    paneLoan: paneId => {
      const state = paneShells.get(paneId)?.loanState
      return { ...(state ? { state } : {}), held: testLoans.has(paneId), lost: testLost.get(paneId) ?? 0 }
    },
    hibernateDesk: id => hibernateDesk(id, false),
    wakeDesk: id => wakeDesk(id),
    palette: () => ({ open: palette.open, mode: palette.mode, shown: palette.shown(), input: $<HTMLInputElement>('palette-input').value }),
    showPalette: (mode = 'commands') => palette.show(mode),
    pill: () => pill.snapshot(),
    keyTable: () => keyTable().bindings.map(b => ({ keys: formatKeys(b.keys), command: b.command, where: [...b.where], source: b.source })),
    closedPanes: () => closedPanes.length,
    paneRequests: () => paneRequests.snapshot(),
    empties: () => [...empties.values()].map(e => e.snapshot()),
    empty: id => empties.get(id)?.snapshot(),
    chooser: () => popupChooser?.snapshot(),
    newTab,
    tabIndex: id => { const p = findPanel(id); const i = p ? p.group.panels.indexOf(p) : -1; return i >= 0 ? i : undefined },
    groupOf: id => findPanel(id)?.group.id,
    cellSize: slotId => {
      const term = panels.get(slotId)?.terminal() as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } } } } | undefined
      return term?._core?._renderService?.dimensions?.css?.cell
    },
  }
  // The extensions' hooks also sit flat on window.__tether (the e2e called them there before they moved), unless the core has the name.
  const flat = window.__tether as unknown as Record<string, unknown>
  for (const hooks of Object.values(extTestHooks)) for (const [name, value] of Object.entries(hooks)) if (!(name in flat)) flat[name] = value
}

// ---------- pane types (F9) ----------
// Every kind of pane registers here (app/renderer/pane-registry.ts): dockview's component factories, moving a pane,
// the restore's slotless rule, the tab strip's icon, the opening folder, the context flags and "reopen the last closed
// pane" all read the registry. Extensions register theirs through TetherUi.panes (app/renderer/ext-api.ts).

/** Keeps `map` in step with a pane's life: set on init (dockview gives the id there), removed on dispose. */
function tracked<T extends M & { init(params: never): void; dispose(): void }, M = T>(pane: T, map: Map<string, M>, key: () => string): T {
  const init = pane.init.bind(pane) as (params: never) => void
  pane.init = ((params: never) => { init(params); map.set(key(), pane) }) as T['init']
  const dispose = pane.dispose.bind(pane)
  pane.dispose = () => { dispose(); const k = key(); if (map.get(k) === pane) map.delete(k) }
  return pane
}

function registerCorePaneTypes(): void {
  const live = (layout: PaneLayout, type: Omit<PaneType, keyof PaneLayout>): PaneType => ({ ...layout, ...type })
  paneTypes.register(live(emptyPaneLayout, {
    icon: 'plus',
    create: () => { const p: EmptyPanel = tracked(new EmptyPanel(emptyHost), empties, () => p.id); return p },
    work: 'content',
    tab: emptyTab(id => { const p = findPanel(id); if (p) removeAnyPanel(p) }),
    has: id => empties.has(id),
    cwdOf: id => empties.get(id)?.cwd || undefined,
  }))
  paneTypes.register(live(extensionsLayout, {
    icon: 'puzzle-piece',
    create: () => { const p: ExtensionsPanel = tracked(new ExtensionsPanel(extensionsHost), extensionsPanels, () => p.id); return p },
    work: { none: 'each switch is written as soon as it is clicked' },
    tab: extensionsTab(id => { void closePanel(id) }),
    has: id => extensionsPanels.has(id),
  }))
  paneTypes.register(live(terminalLayout, {
    icon: 'terminal',
    create: () => { const p: TerminalPanel = peekYieldsTo(tracked(new TerminalPanel(host), panels, () => p.slotId)); return p },
    work: { none: 'what runs in it lives in the daemon, and the terminal asks its own question before it stops' },
    tab: terminalTab({
      stateOf: id => ({ slot: slots.get(id), daemonReady: daemonIsReady, waiting: waitingTipOf(id), asleep: asleepPanes.has(id), suspended: isSuspendedPane(id), noSuspend: suspended.isNoSuspend(id), pause: pauseTabMark(pauseBatch, id) }),
      close: id => { void closePanel(id) },
      rename: (id, name) => { void renameSlot(id, name) },
    }),
    has: id => slots.has(id),
    cwdOf: id => slots.get(id)?.cwd,
    // Reopening a slot resumes it, as the closed-slots menu does; it makes sense while the slot exists without a pane.
    closedEntry: id => slots.has(id) ? { key: `slot:${id}`, reopen: () => { if (!slots.has(id) || findPanel(id)) return false; openSlot(id); return true } } : undefined,
    // Lent to the quick view, the terminal moves only its body (TerminalPanel.lend, as the peek card does): the status bar stays.
    lend: (id, notice, lost) => {
      const p = tabTerminal(id)
      if (!p) throw new Error(`no tab terminal for ${id}`)
      return p.lend(notice, lost)
    },
    takeBack: id => tabTerminal(id)?.takeBack(),
  }))
  if (!afar) return
  paneTypes.register(live(afarPaneLayout, {
    icon: 'monitor-fill',
    create: () => { const p: AfarPane = tracked(new AfarPane(), placeholders, () => p.id); return p },
    work: { none: 'a sentence, with no fields' },
    has: id => placeholders.has(id) && afarWhyOf(findPanel(id)?.params) !== undefined,
    focus: id => placeholders.get(id)?.focus(),
  }))
}

/** The extensions' renderer side (extensions/index.renderer.ts): activated once at startup, after the core types. */
// Their settings come from settings.json `extensions` (read synchronously once: activation cannot wait) and follow
// main's broadcasts; only the ones that are on activate (app/shared/ext-state.ts; a choice takes effect at the next start).
const extensionStore = new DisposableStore()
const configuration = new ConfigurationRegistry()
let extSettings: ExtensionsSettings = { enabled: [], disabled: [], values: {} }
const extSettingListeners = new Map<string, Set<(value: SettingValue) => void>>()
/** The ≡ menu: the core's items and groups, plus what extensions contribute (read each time the menu opens, appMenuEntries). */
const menuRegistry = coreMenuRegistry()
/** Every extension's state with `choices`, as every process resolves it. */
const extensionStates = (choices: ExtensionChoices): ExtensionStates => resolveExtensions(extensionCatalog(), choices, PRODUCT_EXTENSIONS)
/** The states this window activated with. */
let runningStates: ExtensionStates = new Map()
let rendererActivation: ActivationResult = { active: [], disabled: [], failed: [] }
/** The API an extension gets in this window; set when they activate. */
let extensionApi: ((id: string) => TetherUi) | undefined
// Declared before the extensions activate (a handler is registered during activation); a toast's click reads it (onOpenTarget below).
const toastHandlers = new Map<ToastTarget['kind'], (target: ToastTarget) => boolean | void>()

/** The JSON schema of the user's settings.json for the Monaco editor (app/shared/settings-schema.ts): re-generated whenever the registry changes. */
let settingsFilePath: string | undefined
function syncSettingsSchema(): void {
  const push = (path: string): void => setSettingsSchema(path, generateSettingsSchema([CORE_SETTINGS, ...configuration.getConfigurationNodes()]))
  if (settingsFilePath) push(settingsFilePath)
  else void window.tether.settingsFile().then(f => { settingsFilePath = f.path; push(f.path) }, () => {})
}
function onExtSetting(change: { id: string; key: string; value: SettingValue }): void {
  extSettings = withSetting(extSettings, change.id, change.key, change.value)
  for (const l of extSettingListeners.get(`${change.id}.${change.key}`) ?? []) l(configuration.read(extSettings, change.id, change.key) ?? change.value)
}

/** What each extension registered, so a failed activation takes its declarative contributions back too. */
const contributionStores = new Map<string, DisposableStore>()
/** What extensions expose for the e2e (TetherUi.test.expose), merged into window.__tether by setupTestHooks. */
const extTestHooks: Record<string, Record<string, unknown>> = {}
/** Panes' host elements tied to their native surfaces (TetherUi.surfaces). */
const surfaceHosts = new SurfaceHosts({
  place: msg => window.tether.surfacePlace(msg),
  release: msg => window.tether.surfaceRelease(msg),
  onEvent: listener => window.tether.onSurfaceEvent(listener),
  capture: msg => window.tether.surfaceCapture(msg),
  freeze: msg => window.tether.surfaceFreeze(msg),
})
// The core's overlays hold the freeze signal (the list and its rule live in overlay-freeze.ts).
watchOverlays(surfaceHosts.freezes)

/** The manifest's data the core needs before `activate`: default keys, ≡ items, chooser items. */
function contributeDeclared(manifest: ExtensionManifest, store: DisposableStore): void {
  const c = manifest.contributes
  if (!c) return
  if (c.keybindings?.length) {
    store.add(toDisposable(contributeKeybindings(keybindingEntries(c.keybindings))))
  }
  for (const m of c.menus?.app ?? []) {
    const toggled = m.toggled
    store.add(menuRegistry.appendMenuItem(MenuId.App, menuItemOf(m, toggled ? () => configuration.read(extSettings, manifest.id, toggled) === true : undefined)))
  }
  if (c.chooser) {
    const withdraw = contributeChooser(c.chooser)
    notifyCreateItems()
    store.add(toDisposable(() => { withdraw(); notifyCreateItems() }))
  }
  // Pads: the strip draws them from the manifest; each gets its own toggle command (VS Code registers an "open" command per view container).
  for (const s of c.status ?? []) store.add(statusRegistry.declare({ ...s, extension: manifest.id }))
  // System desks: declared in the registry; the dock mirrors them into the DeskSet (and takes them back with the store).
  for (const d of c.systemDesks ?? []) {
    if (d.toggleTitle) systemToggleTitles.set(d.id, d.toggleTitle) // before the declaration, which may register the command
    store.add(systemDeskRegistry.declare({ ...d, extension: manifest.id }))
  }
  for (const p of c.panePills ?? []) store.add(panePillRegistry.declare(manifest.id, p))
  if (c.procRecipes?.length) store.add(procRecipeRegistry.declare(manifest.id, c.procRecipes))
  for (const p of c.pads ?? []) {
    store.add(padRegistry.register({ ...p, extension: manifest.id }))
    if (offers(p.id)) store.add(toDisposable(commands.register({
      id: padToggleCommand(p.id), title: `${p.title}: abrir ou fechar`, group: 'Barras laterais', scope: 'house', icon: p.icon, ignoreRepeat: true,
      run: () => sidebars?.toggle(p.id),
    })))
  }
}

/**
 * The pane types of an extension that is off, failed, was taken out or left out, or that its installed build no longer has: a placeholder
 * keeps each saved pane of them in its place, with its id and params untouched, so the layout loses nothing and the pane comes back when the extension is on again.
 */
function registerPlaceholders(manifest: ExtensionManifest, why: StandInWhy): void {
  const placeholderHost: DisabledPaneHost = {
    extension: () => ({ name: manifest.displayName, why }),
    showExtensions: () => openExtensions(),
  }
  for (const t of standInTypes(paneTypes, manifest.contributes?.paneTypes ?? [], why)) {
    standInTypeIds.add(t.id)
    paneTypes.register({
      ...t, hasSlot: false, icon: 'puzzle-piece',
      create: () => { const p: DisabledPane = tracked(new DisabledPane(placeholderHost), placeholders, () => p.id); return p },
      work: { none: 'a message and a button, with no fields; the saved id and params stay as they are' },
      tab: disabledTab(id => closeGuide(id), why),
      has: id => placeholders.has(id) && (!t.owns || paneTypes.bySaved({ id, params: findPanel(id)?.params }) === paneTypes.get(t.id)),
      focus: id => placeholders.get(id)?.focus(),
      tabMenu: (id, x, y) => showContextMenu(x, y, [
        { id: 'extensions.show', icon: 'puzzle-piece', label: 'Abrir Extensões', run: () => openExtensions() },
        SEP,
        { id: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => { void openMove(id) } },
        SEP,
        { id: TAB_CLOSE_ID, icon: 'x', label: 'Fechar', run: () => closeGuide(id) },
      ]),
    })
  }
}

/** This window's entries: the index, then the installed extensions with a renderer side. */
let uiExtensions: readonly ExtensionEntry<TetherUi>[] = extensions

interface InstalledInWindow extends Blockable { source: WindowExtension }
/** The installed extensions, on or off, as main read them. */
let installedExtensions: readonly InstalledInWindow[] = []
/** What stays of the ones taken out, and of the ones left out: the identity of their panes. They are in no catalog. */
let absentExtensions: readonly { manifest: ExtensionManifest; why: StandInWhy }[] = []
const runsHere = (id: string): boolean => runningStates.get(id)?.state === 'on'

/** Imports a host file of an installed extension from main's scheme; its style.css goes to the page once the code loaded. */
async function importExternal({ manifest, source }: InstalledInWindow, file: string): Promise<unknown> {
  const mod: unknown = await import(externalUrl(manifest.id, source.digest, file))
  if (source.style) {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = externalUrl(manifest.id, source.digest, STYLE_FILE)
    document.head.append(link)
  }
  return mod
}

/**
 * What the activation needs first: the whole catalog, the person's choices and the states they ask for. Answers the import of
 * the installed extensions that are on, to wait for; nothing when there is none, so the start goes on in the same turn.
 */
function prepareRendererExtensions(): Promise<void> | undefined {
  const sources = window.tether.externalExtensionsSync()
  const isAbsent = (x: WindowExtension): boolean => x.removed === true || x.apart === true
  absentExtensions = sources.filter(isAbsent).map(x => ({ manifest: wholeManifest(x.manifest), why: x.apart ? 'apart' : 'removed' }))
  const installed = sources.filter(x => !isAbsent(x)).map((source): InstalledInWindow => ({ manifest: wholeManifest(source.manifest), source, ...(source.blocked !== undefined ? { blocked: source.blocked } : {}) }))
  installedExtensions = installed
  addToCatalog([...testManifests, ...installed.map(x => x.manifest)])
  // main hands over the parsed settings; reading them back through the file's own shape keeps the values (not just the choices).
  extSettings = readExtensionsSettings(writeExtensionsSettings(window.tether.extSettingsSync()))
  runningStates = extensionStates(extSettings)
  window.tether.onExtSetting(onExtSetting)
  window.tether.onExtensionTurnedOn(({ id, ids }) => { void activateHere(id, ids).then(why => { if (why) console.error(`extensão ${id}: ${why}`) }) })
  // main gives this start a time to end, and blames the extension named last when it does not (app/main/external-boot.ts).
  const { entries, loaded } = externalEntries<TetherUi, InstalledInWindow>(installed, 'renderer', runsHere, importExternal, {
    step: (phase, ids) => window.tether.externalStep(phase, ids),
    activating: id => { void window.tether.externalStep('activate', [id]) },
  })
  uiExtensions = [...extensions, ...entries]
  if (loaded) logExternalErrors()
  return loaded
}

/** The loose errors of the installed extensions go to main's log, with their name. */
function logExternalErrors(): void {
  const errors = createExternalErrors({
    places: installedExtensions.filter(x => runsHere(x.manifest.id)).map(x => ({ id: x.manifest.id, at: `${EXTERNAL_EXT_SCHEME}://${x.manifest.id}/` })),
    log: text => window.tether.externalError(text),
  })
  externalErrors = errors
  window.addEventListener('error', e => { errors.take(e.error, 'uncaught exception') })
  window.addEventListener('unhandledrejection', e => { errors.take(e.reason, 'unhandled rejection') })
}

/**
 * Turns on, with no restart, an extension of the house marked `live` (ExtensionManifest.live): main writes the choice and has
 * tetherd activate it, then this window does. Answers why not, for the person; undefined once it is on everywhere.
 */
async function turnOnHere(id: string, bySignIn = false): Promise<string | undefined> {
  const ask = (): Promise<ExtensionTurnedOn> => window.tether.turnOnExtension(id, bySignIn)
  const r = bySignIn ? await yourAgents.turningOn(!rendererActivation.active.includes(id), ask) : await ask()
  return r.ok ? activateHere(id, r.ids) : turnOnText(r.why)
}

/** The window's side of an extension that main and tetherd just turned on, and of `ids`, what came along. Answers why not, for the person. */
async function activateHere(id: string, ids: readonly string[]): Promise<string | undefined> {
  const on = new Set([id, ...ids])
  const states = new Map(runningStates)
  for (const x of on) { const was = states.get(x); states.set(x, { level: was?.level ?? 'none', wanted: true, state: 'on' }) }
  const waiting = uiExtensions.filter(e => on.has(e.manifest.id) && e.manifest.live && !rendererActivation.active.includes(e.manifest.id))
  if (extensionApi && waiting.length) {
    const now = activateExtensions(waiting, extensionApi, extensionStore, states, undefined, reportActivationFault)
    for (const f of now.failed) contributionStores.get(f.id)?.dispose()
    const tried = (x: string): boolean => waiting.some(e => e.manifest.id === x)
    rendererActivation = {
      active: [...rendererActivation.active, ...now.active],
      disabled: rendererActivation.disabled.filter(x => !tried(x)),
      failed: [...rendererActivation.failed.filter(f => !tried(f.id)), ...now.failed],
    }
  }
  runningStates = states
  if (!rendererActivation.active.includes(id)) return turnOnText('window')
  // tetherd has a default profile for the agent now.
  if (waiting.length || ids.length) await loadProfiles()
  return undefined
}

function activateRendererExtensions(): void {
  for (const e of uiExtensions) {
    const settings = e.manifest.contributes?.settings
    if (settings && runningStates.get(e.manifest.id)?.state === 'on') extensionStore.add(configuration.registerConfiguration({ id: e.manifest.id, title: e.manifest.displayName, properties: settings }))
  }
  syncSettingsSchema()
  extensionStore.add(configuration.onDidChange(syncSettingsSchema))
  const apiFor = (id: string): TetherUi => {
    const manifest = uiExtensions.find(e => e.manifest.id === id)!.manifest
    const own = extensionStore.add(new DisposableStore())
    contributionStores.set(id, own)
    contributeDeclared(manifest, own)
    // What the API hands to the extension (the same object) leaves `own` when it is disposed, so the store holds only
    // what is live; disposing the store still disposes every remaining one, each exactly once.
    const add = <T extends IDisposable>(d: T): T => addSelfRemoving(own, d)
    // What the extension put on the UI goes with it.
    add(toDisposable(() => { const a = badges.removeOwner(id); const b = seals.removeOwner(id); if (a && !b) refreshSeals(); door.removeOwner(id); paneRequests.removeOwner(id); paneRequests.removeOwner(bannerOwner(id)); paneFeet.removeOwner(id) }))
    const ownSystemDesk = (deskId: string): void => {
      if (!manifest.contributes?.systemDesks?.some(d => d.id === deskId)) throw new Error(`mesa de sistema não declarada no manifesto de ${id}: ${deskId}`)
    }
    /** The surface of a menu of this extension, as the core keeps it; none given: its plain floating menu. */
    const extSurface = (menu?: ContextMenuSurface): { id: string; label: string } =>
      ({ id: `ext:${manifest.id}:${menu?.menu ?? 'context'}`, label: menu?.label ?? `${manifest.displayName}: menu` })
    /** This extension's floating menu (`menus.context`, and a row's menu in its boxes). */
    const extContextMenu = (x: number, y: number, entries: readonly ContextMenuRow[], opener?: HTMLElement, menu?: ContextMenuSurface): void => {
      // `plain`: no surface, so the rows are drawn as given (no marks, no strip, no "Ações rápidas…").
      const shown = showContextMenu(x, y, fromExtMenu(entries, manifest.id), opener, undefined, menu?.plain ? undefined : { ...extSurface(menu), ...(menu?.strip === false ? { strip: false } : {}), ...(menu?.preset ? { preset: true } : {}) })
      // `above`: the menu's bottom just above `y` (the opener's top edge), kept inside the window.
      if (shown && menu?.above) shown.element.style.top = `${Math.max(4, y - shown.element.getBoundingClientRect().height - 2)}px`
    }
    /** The bar and the menu of a row in a box of this extension (`PickSpec.rowMenu`): its context menu, opened inside the box, on its surfaces. */
    const extRowMenus: PickRowMenus = { open: extContextMenu, surface: extSurface }
    return {
      id,
      brand: BRAND,
      kit: createKit({ id, name: manifest.displayName }, extContextMenu, add),
      panes: {
        register: type => add(paneTypes.register(type)),
        open: (options, where) => addPaneOptions(options, where?.target, where?.reference),
        find: paneId => findPanel(paneId),
        // The tab lent to the peek card while the keyboard is in it (Ctrl+S saves the note in the card), else the desk's.
        activeId: () => openingFile ? fileTargetDesk().activePanel?.id : commandPaneId(),
        deskActiveId: () => fileTargetDesk().activePanel?.id,
        cwdOf: paneId => paneCwdOf(paneId),
        focus: paneId => focusPane(paneId),
        reveal: paneId => revealPane(paneId),
        byLabel: panesWearing,
        moveToDesk: (paneId, deskId) => moveKeepingWork(liveTypeOf(paneTypes, paneId)?.work, () => paneContentOf(paneId), () => movePaneToDesk(paneId, deskId)),
        deskOf: paneId => { const pad = framePadOf(paneId); return pad ? padOwnerDesk(pad, id => desks.deskOf(id)) : desks.deskOf(paneId) },
        // A queue desk, or a system desk this extension declares (as systemDesks.addPane); never another extension's.
        openOnDesk: (options, deskId, opts) => {
          const queue = desks.desks.some(d => d.id === deskId)
          if (!queue && !(desks.systemDesks.some(d => d.id === deskId) && manifest.contributes?.systemDesks?.some(d => d.id === deskId))) return undefined
          // A `position` beside a pane of that desk is a split: the desk's active pane, the screen and the keyboard stay as they were.
          const { position, ...rest } = options as AddPanelOptions & { position?: { referencePanel?: unknown; direction?: string } }
          const side = DIRECTIONS.find(d => d === position?.direction)
          const beside = side && typeof position?.referencePanel === 'string' ? position.referencePanel : undefined
          if (side && beside !== undefined && !desks.desk(deskId)?.getPanel(beside)) return undefined
          const panel = side && beside !== undefined
            ? placeAside(rest as AddPanelOptions, deskId, { level: 'pane', placement: side }, beside)
            : placeOnDesk(options, deskId, opts?.front === true, opts?.reference ? { reference: opts.reference, ...(opts.index !== undefined ? { index: opts.index } : {}) } : undefined)
          if (panel) scheduleSave()
          return panel
        },
        // An agent with a tab opens the quick view's card of that tab; one with none, its own card.
        peek: slotId => { if (findPanel(slotId)) peekPane(slotId); else peek(slotId) },
        peekPane: (paneId, opts) => peekPane(paneId, { ...(opts?.over ? { over: opts.over } : {}), ...(opts?.over && opts.quick ? { quick: opts.quick } : {}), ...(opts?.focus === false ? { focus: false } : {}), ...(opts?.lendVisible ? { lendVisible: true } : {}) }),
        peekScreen: typeId => peekScreen(typeId),
        peekNew: (typeId, spec) => peekNew(typeId, spec),
        peekedScreen: () => peekCard?.screenId,
        copyLink: paneId => copyPaneLink(paneId),
        attention: paneId => drawAttention(paneId),
        // The screen in the peek card has no tab: closing it closes the card's screen, its menu is the card's "⋯".
        close: paneId => { if (peekCard?.screenId === paneId) peekCard.dismiss(); else closeGuide(paneId) },
        showTabMenu: (paneId, x, y, opener, opts) => {
          if (peekCard?.screenId === paneId) peekCard.showMenuAt(x, y)
          else if (opts?.from) showPaneMenu(paneId, x, y, opener, opts)
          else showTabMenu(paneId, x, y, opener)
        },
        tabMenuEntries: tabMenuRowsOf,
        newPanelDialog: (reference, opts) => { void openNewDialog({ reference, ...(opts?.cwd ? { cwd: opts.cwd } : {}) }) },
        newPanelLabel: NEW_PANEL_LABEL,
        move: paneId => { void openMove(paneId) },
        beginDrag: (paneId, ev) => !afar && beginPaneDrag(paneId, ev),
        beginDragOf: (options, ev) => !afar && beginDragOf(options, ev),
        all: () => allPanes().map(p => describePane(p.id)).filter((x): x is PaneInfo => x !== undefined),
        describe: paneId => describePane(paneId),
        onDidChangeActive: listener => { activePaneListeners.add(listener); return add(toDisposable(() => { activePaneListeners.delete(listener) })) },
        setEmblem: (paneId, emblem) => door.setEmblem(id, paneId, emblem),
        setEmblems: (paneId, emblems) => door.setEmblems(id, paneId, emblems),
        setTabLine: (paneId, hue) => door.setTabLine(id, paneId, hue),
        setHeadItem: (paneId, item) => door.setHeadItem(id, paneId, item),
        headItems: paneId => door.headItems(paneId),
        setRequests: (paneId, requests) => paneRequests.set(id, paneId, requests),
        setBanner: (paneId, banner) => paneRequests.set(bannerOwner(id), paneId, banner && [{ id: 'banner', text: banner.text, actions: banner.actions ?? [] }]),
        registerFace: (faceId, face) => add(registerPaneFace(id, faceId, face)),
        setFace: (paneId, faceId) => setPaneFace(paneId, faceId),
        faceOf: paneId => paneFaceOf(paneId),
        setFoot: (paneId, foot) => paneFeet.set(id, paneId, foot),
        onDidUse: listener => { paneUseListeners.add(listener); return add(toDisposable(() => { paneUseListeners.delete(listener) })) },
        emblems: paneId => door.emblemsOf(paneId),
        tabLine: paneId => door.tabLineOf(paneId),
        onDidChangeMarks: listener => add(door.onMarksChange(listener)),
        slotFacts: paneId => door.slotFacts(paneId),
        personEmblem: paneId => (hasPane(paneId) || slots.has(paneId) ? emblemOfPanel(paneId) : undefined),
        emblemMenu: (paneId, x, y) => { if (findPanel(paneId) || slots.has(paneId)) openEmblemMenu(paneId, x, y) },
        identityMenu: (paneId, opts) => toExtEntries(identityRows(paneId, {
          ...(opts?.rename ? { rename: opts.rename } : {}),
          ...(opts?.at ? { at: typeof opts.at === 'function' ? opts.at : (p => () => p)(opts.at) } : {}),
        })),
        rename: (paneId, name) => renamePaneTo(paneId, name),
        refreshTab: paneId => paneTabs.get(paneId)?.refresh(),
        startRename: paneId => startTabRename(paneId),
        closeGuide: (paneId, opts) => door.closeGuide(paneId, opts?.process),
        closeSlotless: paneId => door.closeSlotless(paneId),
        moveQuiet: (paneId, from, to) => door.moveQuiet(paneId, from, to),
        relabel: (paneId, change) => door.relabel(paneId, change),
        hibernate: paneId => door.hibernate(paneId),
        suspend: paneId => door.suspend(paneId),
        tabMenu: (provider, opts) => add(door.paneMenu(id, provider, opts, manifest.displayName)),
      },
      desks: {
        list: () => deskViews(),
        drawers: () => drawerNames(),
        activeId: () => desks.activeDeskId,
        onDidChange: listener => add(door.onDesksChange(listener)),
        placeForAgent: slotId => door.agentDesks.placeForAgent(slotId),
        agentOpened: (slotId, deskId) => door.agentDesks.agentOpened(slotId, deskId),
        tree: () => deskTree(),
        onDidChangeTree: listener => add(door.onTreeChange(listener)),
        setSeal: (deskId, seal) => door.setSeal(id, deskId, seal),
        menu: provider => add(door.deskMenu(id, provider)),
        hibernate: (deskId, opts) => door.hibernateDesk(deskId, opts?.spare),
        wake: (deskId, opts) => door.wakeDesk(deskId, opts?.spare),
        showMenu: (deskId, x, y, opener, opts) => { if (desks.desks.some(d => d.id === deskId)) showDeskMenu(deskId, x, y, opener, opts) },
        menuEntries: (deskId, opts) => desks.desks.some(d => d.id === deskId) ? toExtEntries(deskMenuEntries(deskId, focusedPoint, opts)) : [],
        reveal: deskId => revealDesk(deskId),
        rename: (deskId, name) => renameDeskTo(deskId, name),
        create: spec => createDeskStaying(spec),
        recolor: (deskId, color) => {
          if (!desks.desks.some(d => d.id === deskId)) return false
          desks.recolor(deskId, readDeskColor(color))
          return true
        },
        close: async (deskId, opts) => {
          if (!desks.desks.some(d => d.id === deskId)) return 'no-desk'
          if (!desks.isAgent(deskId) && desks.commonDesks.length <= 1) return 'last-desk'
          if (desks.activeDeskId === deskId) return 'in-view'
          if ((await closeDesk(deskId, opts.panes)) === 'unsaved') return 'unsaved'
          return desks.desks.some(d => d.id === deskId) ? 'refused' : 'closed'
        },
        agent: {
          create: spec => createAgentDesk(spec.agentName),
          toggle: deskId => { if (!desks.isAgent(deskId)) return false; toggleTarget(deskId); return true },
          setMarked: (deskId, marked) => desks.setAgent(deskId, marked),
          openId: () => desks.openAgentDeskId,
          lastId: () => desks.lastAgentDeskId,
          setIcon: (deskId, glyph) => desks.setPopupIcon(deskId, glyph),
          setEmptyState: (deskId, draw) => {
            if (!desks.isAgent(deskId)) throw new Error(`não é uma mesa de agente: ${deskId}`)
            return add(toDisposable(setOwnEmptyState(systemDeskEmpty, deskId, draw, repaintEmptyDesk)))
          },
          mount: element => {
            $('agent-desk-slot').append(element)
            return add(toDisposable(() => { element.remove() }))
          },
        },
      },
      create: {
        items: deskId => createItemsOf(chooserItems(yourAgents.offered(profiles), { empty: true }), mergeProfiles(habitsNow(deskId))),
        onDidChange: listener => { createItemListeners.add(listener); return add(toDisposable(() => { createItemListeners.delete(listener) })) },
        slot: spec => createSlotOn(spec),
        item: spec => createItemOn(spec),
      },
      pick: {
        list: spec => door.pickList(spec, extRowMenus),
        steps: (first, second) => door.pickSteps(first, second, extRowMenus),
        many: spec => door.pickMany(spec, extRowMenus),
      },
      objects: door.objectsFor(id),
      daemon: door.daemonFor(id),
      workspace: {
        folders: () => projectFolders,
        onDidChange: listener => { workspaceListeners.add(listener); return add(toDisposable(() => { workspaceListeners.delete(listener) })) },
        open: path => openProject(path),
        unpin: path => setWorkspace(unpinFolder(workspaceState, path, CASE_INSENSITIVE)),
        togglePin: path => setWorkspace(togglePin(workspaceState, path, CASE_INSENSITIVE)),
        move: (path, dir) => moveProject(path, dir),
        current: () => currentProject,
        setCurrent: path => { currentProject = path === undefined ? undefined : folderOf(projectFolders, path, CASE_INSENSITIVE)?.path },
        folderOf: absPath => folderOf(projectFolders, absPath, CASE_INSENSITIVE),
      },
      folders: {
        recent: deskId => habitsFor(deskId).then(mergeFolders),
        suggest: spec => habitsFor(spec?.deskId).then(habits => suggestFolder({ habits, ...(spec?.pointed ? { pointed: spec.pointed } : {}) })),
        pickFolder: initial => window.tether.pickFolder(initial),
        remember: path => { void noteHabit(undefined, path) },
      },
      habits: {
        noteDestination: deskId => habitsFor(deskId).then(suggestNoteDestination),
        rememberNoteDestination: async (note, deskId) => {
          const ok = await door.habits.note({ ...(deskId ? { deskId } : {}), note })
          if (ok && deskId) deskHabits.delete(deskId)
          return ok
        },
        adoptNoteDestination: async note => {
          const kept = await door.habits.habits()
          if (!kept) return false
          return kept.global.note ? true : door.habits.note({ note })
        },
      },
      commands: {
        register: (...list) => add(toDisposable(commands.register(...list))),
        registerCommand: (command, run) => {
          const declared = manifest.contributes?.commands?.find(c => c.command === command)
          if (!declared) throw new Error(`comando não declarado no manifesto de ${id}: ${command}`)
          return add(toDisposable(commands.register(commandFromContribution(declared, run))))
        },
        ids: () => commands.all().map(c => c.id),
        run: (commandId, arg, ctx) => commands.run(commandId, 'menu', arg, ctx),
      },
      ipc: () => uiIpc(id, window.tether.ext),
      extensions: { on: () => extensionCatalog().filter(m => runsHere(m.id)) },
      settings: {
        get: <T extends SettingValue>(key: string) => configuration.read(extSettings, id, key) as T | undefined,
        set: (key, value) => {
          const schema = configuration.schemaOf(id, key)
          const v = schema ? configuration.read({ enabled: [], disabled: [], values: { [id]: { [key]: value } } }, id, key)! : value
          window.tether.setExtSetting(id, key, v)
        },
        onChange: (key, listener) => {
          const full = `${id}.${key}`
          let set = extSettingListeners.get(full)
          if (!set) { set = new Set(); extSettingListeners.set(full, set) }
          set.add(listener)
          return add(toDisposable(() => { set.delete(listener) }))
        },
      },
      configuration: {
        all: () => window.tether.settingsList(),
        set: (key, value) => window.tether.settingsSet(key, value),
        reset: key => window.tether.settingsReset(key),
        onDidChange: listener => {
          const offKeys = window.tether.onSettingsChanged(keys => listener({ keys }))
          const offErrors = window.tether.onSettingsErrors(errors => listener({ keys: [], errors }))
          return add(toDisposable(() => { offKeys(); offErrors() }))
        },
        fileState: () => window.tether.settingsFile(),
        openFile: async () => {
          const r = await window.tether.settingsOpen()
          if (r.ok) await openFile(fileOpenHost, r.path, { side: false, root: '', source: true })
          else console.error(`settings.json: ${r.message}`)
        },
        reveal: key => { if (settingsRevealer) settingsRevealer(key); else console.error(`configurações: nenhuma tela para mostrar ${key}`) },
        onReveal: handler => { settingsRevealer = handler; return add(toDisposable(() => { if (settingsRevealer === handler) settingsRevealer = undefined })) },
      },
      menus: {
        app: (item: RegistryMenuItem<CommandContext>) => add(menuRegistry.appendMenuItem(MenuId.App, item as RegistryMenuItem)),
        context: extContextMenu,
      },
      links: {
        follow: (target, origin) => openLink(target, origin),
        element: (target, opts) => linkElement(target, opts),
        resolvePath: candidate => window.tether.resolveTerminalLink(undefined, [candidate]).catch(() => null),
        showMenu: (x, y, target, origin) => showLinkMenu(x, y, target, origin),
        provideChannels: source => add(toDisposable(setChannelSource(source).dispose)),
        linkify: (text, opts) => linkifyText(text, opts),
        provideBits: provider => add(toDisposable(linkBits.provide(provider).dispose)),
        findBits: text => linkBits.find(text),
        drawBit: (token, slot) => linkBits.draw(token, slot),
        registerKind: (kind, handler) => add(toDisposable(registerLinkKind(kind, handler).dispose)),
        provideBridge: source => add(toDisposable(setBridgeOpener(source).dispose)),
        provideBrowser: source => add(toDisposable(setBrowserOpener(source).dispose)),
      },
      layout: { scheduleSave: () => scheduleSave() },
      dialogs: { ask: spec => askDialog(spec) },
      toast: { show: spec => showToast(spec) },
      theme: {
        scheme: () => theme.scheme,
        onChange: listener => { themeListeners.add(listener); return add(toDisposable(() => { themeListeners.delete(listener) })) },
        appearance: () => appearance,
        onAppearance: listener => { appearanceListeners.add(listener); return add(toDisposable(() => { appearanceListeners.delete(listener) })) },
      },
      openers: {
        register: opener => { fileOpeners.push(opener); return add(toDisposable(() => { const i = fileOpeners.indexOf(opener); if (i !== -1) fileOpeners.splice(i, 1) })) },
        open: (path, opts) => openFile(fileOpenHost, path, opts),
        onOpened: listener => { openedListeners.add(listener); return add(toDisposable(() => { openedListeners.delete(listener) })) },
      },
      palette: {
        registerMode: provider => { paletteMode = provider; return add(toDisposable(() => { if (paletteMode === provider) paletteMode = undefined })) },
        registerPrefix: provider => {
          const { prefix } = provider
          if (!manifest.contributes?.palettePrefixes?.some(p => p.prefix === prefix)) throw new Error(`prefixo da paleta não declarado no manifesto de ${id}: ${prefix}`)
          if (prefixProviders.has(prefix)) throw new Error(`prefixo da paleta já em uso: ${prefix}`)
          prefixProviders.set(prefix, provider)
          return add(toDisposable(() => { if (prefixProviders.get(prefix) === provider) prefixProviders.delete(prefix) }))
        },
        showMode: () => palette.show('default'),
      },
      agents: {
        register: ui => add(registerAgentUi(ui)),
        list: () => agentPanes(),
        get: slotId => agentPaneFor(slotId),
        nameOf: slotId => agentNames.nameOf(slotId),
        onDidChange: listener => { agentPaneListeners.add(listener); return add(toDisposable(() => { agentPaneListeners.delete(listener) })) },
        focus: slotId => focusAgentPane(slotId),
        tabMenu: fn => { const entry = { name: manifest.displayName, ext: manifest.id, fn }; agentTabMenuProviders.add(entry); return add(toDisposable(() => { agentTabMenuProviders.delete(entry) })) },
        setRonda: async (slotId, change) => rondaAnswerOf(await window.tether.request(rondaSetRequest(slotId, change))),
        offRonda: async (slotId, opts) => rondaAnswerOf(await window.tether.request({ t: 'ronda-off', slotId, ...(opts?.force ? { force: true } : {}) })),
      },
      sessions: {
        hold: provider => { sessionHolds.add(provider); refreshSessions(); return add(toDisposable(() => { sessionHolds.delete(provider); refreshSessions() })) },
        closed: limit => closedSessions(limit),
        onDidChange: listener => { closedListeners.add(listener); closedSeen = closedSignature(closedSessions()); return add(toDisposable(() => { closedListeners.delete(listener) })) },
        reopen: (slotId, deskId) => reopenEndedOnDesk(slotId, deskId),
        reopenInNewDesk: slotId => reopenClosedInNewDesk(slotId),
        forget: slotId => forgetClosed(slotId),
      },
      procs: {
        list: () => procsStore.list(),
        get: name => procsStore.get(name),
        onDidChange: listener => add(procsStore.onDidChange(listener)),
        start: name => procsStore.start(name),
        create: (name, recipe, opts) => procsStore.create(name, recipe, opts),
        recipes: () => procRecipeRegistry.all(),
        onDidChangeRecipes: listener => add(procRecipeRegistry.onDidChange(listener)),
        stop: (name, opts) => procsStore.stop(name, opts),
        restart: (name, opts) => procsStore.restart(name, opts),
        forget: (name, opts) => procsStore.forget(name, opts),
        use: (name, duration, purpose) => procsStore.use(name, duration, purpose),
        release: name => procsStore.release(name),
        seen: name => procsStore.seen(name),
        info: name => procsStore.info(name),
        ports: () => procsStore.ports(),
        memory: () => procsStore.memory(),
        resources: () => procsStore.resources(),
        reserved: () => procsStore.reserved(),
        restore: name => procsStore.restore(name),
        empty: names => procsStore.empty(names),
        problems: () => procsStore.problems(),
        answerProblem: (problem, act) => procsStore.answerProblem(problem, act),
        attach: (name, onData) => procsStore.attach(name, onData),
      },
      profiles: {
        registerOption: option => add(registerProfileOption(id, option)),
        list: () => profileViewsOf(shownProfiles(profiles, appMotors)),
        onDidChange: listener => { profileListeners.add(listener); return add(toDisposable(() => { profileListeners.delete(listener) })) },
        edit: (profileId, opts) => openProfiles(profileId, opts?.duplicate ? { duplicate: true } : undefined),
      },
      chooser: {
        resolve: (itemId, fn) => {
          if (!manifest.contributes?.chooser?.items.some(i => i.id === itemId)) throw new Error(`item do seletor não declarado no manifesto de ${id}: ${itemId}`)
          chooserResolvers.set(itemId, fn)
          return add(toDisposable(() => { if (chooserResolvers.get(itemId) === fn) chooserResolvers.delete(itemId) }))
        },
        destinations: (itemId, d) => {
          if (!manifest.contributes?.chooser?.items.some(i => i.id === itemId)) throw new Error(`item do seletor não declarado no manifesto de ${id}: ${itemId}`)
          chooserDestinations.set(itemId, d)
          return add(toDisposable(() => { if (chooserDestinations.get(itemId) === d) chooserDestinations.delete(itemId) }))
        },
        source: (scope, source) => add(toDisposable(addChooserSource(scope, source))),
      },
      search: {
        source: source => add(toDisposable(addSearchSource(source))),
      },
      status: {
        register: item => {
          if (!manifest.contributes?.status?.some(s => s.id === item.id)) throw new Error(`status não declarado no manifesto de ${id}: ${item.id}`)
          return add(statusRegistry.register(item))
        },
        items: () => statusViewsOf(statusRegistry.all()),
        onDidChange: listener => add(statusRegistry.onDidChange(() => listener())),
        show: statusId => statusBar?.show(statusId) ?? false,
      },
      osToast: {
        show: req => window.tether.osToast(req),
        report: line => window.tether.toastReport(line),
        onOpen: (kind, handler) => {
          toastHandlers.set(kind, handler)
          return add(toDisposable(() => { if (toastHandlers.get(kind) === handler) toastHandlers.delete(kind) }))
        },
      },
      attention: {
        raise: opts => {
          const paneId = opts.paneId ?? opts.slotId
          if (!paneId || !(hasPane(paneId) || slots.has(paneId))) throw new Error(`painel desconhecido: ${String(paneId)}`)
          const seal = seals.raise(id, paneId, opts.message, opts.sticky === true)
          markSeenIfWatched()
          const gone = (): void => { sealActivations.delete(seal.id) }
          const handle: AttentionHandle = {
            id: seal.id,
            update: patch => { if (patch.message !== undefined) seals.update(seal.id, patch.message) },
            resolve: () => { seals.resolve(seal.id); gone() },
            dispose: () => { seals.resolve(seal.id); gone() },
            onDidActivate: listener => {
              const set = sealActivations.get(seal.id) ?? new Set<() => void>()
              set.add(listener); sealActivations.set(seal.id, set)
              return toDisposable(() => { set.delete(listener) })
            },
          }
          return add(handle)
        },
      },
      panePills: {
        toggle: pillId => {
          if (!manifest.contributes?.panePills?.some(p => p.id === pillId)) throw new Error(`ícone de guia não declarado no manifesto de ${id}: ${pillId}`)
          toggleTarget(pillId)
        },
      },
      systemDesks: {
        setBadge: (deskId, badge) => { ownSystemDesk(deskId); if (badges.set(id, deskId, badge)) renderStrip() },
        toggle: deskId => { ownSystemDesk(deskId); desks.toggleSystem(deskId) },
        setEmptyState: (deskId, draw) => {
          ownSystemDesk(deskId)
          return add(toDisposable(setOwnEmptyState(systemDeskEmpty, deskId, draw, repaintEmptyDesk)))
        },
        setNewTab: (deskId, run) => {
          ownSystemDesk(deskId)
          systemDeskNewTab.set(deskId, run)
          return add(toDisposable(() => { if (systemDeskNewTab.get(deskId) === run) systemDeskNewTab.delete(deskId) }))
        },
        isActive: deskId => { ownSystemDesk(deskId); return desks.activeDeskId === deskId },
        addPane: (deskId, options, where) => {
          ownSystemDesk(deskId)
          const desk = desks.desk(deskId)
          if (!desk) throw new Error(`mesa de sistema não montada: ${deskId}`)
          const ref = where?.reference && desk.getPanel(where.reference) ? where.reference : undefined
          const position = ref ? { referencePanel: ref, direction: 'within', ...(where?.index !== undefined ? { index: where.index } : {}) } : undefined
          return desk.addPanel({ ...options, inactive: true, ...(position ? { position } : {}) } as AddPanelOptions, undefined, ref)
        },
        onDidChangeActive: listener => { systemDeskListeners.add(listener); return add(toDisposable(() => { systemDeskListeners.delete(listener) })) },
      },
      surfaces: {
        attach: (surfaceId, element) => add(surfaceHosts.attach(id, surfaceId, element)),
        freezeWhile: reason => {
          const release = surfaceHosts.freezes.hold(`${id}:${String(reason).slice(0, 64)}`)
          return add(toDisposable(release))
        },
      },
      pads: {
        register: type => {
          if (!manifest.contributes?.pads?.some(p => p.id === type.id)) throw new Error(`prancheta não declarada no manifesto de ${id}: ${type.id}`)
          padTypes.set(type.id, type)
          sidebars?.render()
          return add(toDisposable(() => { if (padTypes.get(type.id) === type) padTypes.delete(type.id) }))
        },
        open: padId => sidebars?.open(padId),
        setBadge: (padId, badge) => {
          if (!manifest.contributes?.pads?.some(p => p.id === padId)) throw new Error(`prancheta nao declarada no manifesto de ${id}: ${padId}`)
          if (badges.set(id, padId, badge)) { sidebars?.render(); narrow?.refresh() }
        },
        frames: host => {
          if (!manifest.contributes?.pads?.some(p => p.id === host.padId && p.frames)) throw new Error(`prancheta sem quadros no manifesto de ${id}: ${host.padId}`)
          return newFramesPad(host)
        },
        panelFrames: {
          tree: () => frameTree(),
          onDidChange: listener => { framesListeners.add(listener); return add(toDisposable(() => { framesListeners.delete(listener) })) },
          onDidLoose: listener => { looseListeners.add(listener); return add(toDisposable(() => { looseListeners.delete(listener) })) },
          revivable: key => frameRevivable(key),
          revive: key => reviveFrame(key),
          close: keys => closeFramesLive(keys),
          restore: snap => restoreFramesLive(snap),
          show: key => showFrame(key),
          mount: key => mountFrame(key),
        },
      },
      keybindings: {
        fixed: () => allFixedBindings(),
        commands: () => keybindingCommands(),
        table: () => keyTable(),
        apply: bindings => applyKeybindings(bindings),
        defaults: () => mergeKeybindings([], new Set(commands.all().map(c => c.id))).bindings,
        file: () => keybindingsFile,
        onDidChangeFile: listener => { keybindingsFileListeners.add(listener); return add(toDisposable(() => { keybindingsFileListeners.delete(listener) })) },
        fixedBindings: provider => { fixedBindingProviders.push(provider); return add(toDisposable(() => { const i = fixedBindingProviders.indexOf(provider); if (i !== -1) fixedBindingProviders.splice(i, 1) })) },
      },
      files: {
        didRename: (from, to) => { for (const l of [...renameListeners]) { try { l({ from, to }) } catch (err) { console.error('onDidRename', err) } } },
        onDidRename: listener => { renameListeners.add(listener); return add(toDisposable(() => { renameListeners.delete(listener) })) },
      },
      shell: {
        writeClipboard: text => window.tether.writeClipboard(text),
        openPath: path => window.tether.openPath(path),
        openExternal: url => window.tether.openExternal(url),
      },
      test: {
        expose: (name, value) => {
          (extTestHooks[id] ??= {})[name] = value
          const hooks = window.__tether as unknown as Record<string, unknown> | undefined
          if (hooks && !(name in hooks)) hooks[name] = value
        },
      },
    }
  }
  extensionApi = apiFor
  rendererActivation = activateExtensions(uiExtensions, apiFor, extensionStore, runningStates, undefined, reportActivationFault)
  // A failed extension takes back what it declared (its keys, ≡ items, chooser items); a disabled or failed one leaves
  // placeholders for its saved panes.
  for (const f of rendererActivation.failed) contributionStores.get(f.id)?.dispose()
  for (const e of uiExtensions) {
    const failed = rendererActivation.failed.some(f => f.id === e.manifest.id)
    if (failed || rendererActivation.disabled.includes(e.manifest.id)) registerPlaceholders(e.manifest, failed ? 'failed' : 'off')
  }
  for (const { manifest, why } of absentExtensions) registerPlaceholders(manifest, why)
  for (const { source } of installedExtensions) if (source.former !== undefined) registerPlaceholders(wholeManifest(source.former), 'former')
}

registerCorePaneTypes()
const externalLoaded = prepareRendererExtensions()
if (externalLoaded) await externalLoaded
// Fetched first: an await after the activation would run the extensions' microtasks before setupDock makes the desks.
const [derivedList] = await Promise.all([fetchDerivedAgents(), yourAgents.load()])
activateRendererExtensions()
if (!afar) offerCommands(commands, window.tether, deskInHand, { boxes: openBoxes }) // the window's functions are the PC's: agents act there
// Applied after it: a derived agent's base may be an extension's.
registerDerivedAgents(derivedList)
if (externalLoaded) window.tether.externalReady(ownFaults(installedExtensions, runsHere, rendererActivation.failed))
setupDock()
if (!afar) void paintGeometry()
manager = new ProfileManager({
  // The person's view: profiles of an agent whose extension is off stay in profiles.json, out of the editor.
  profiles: () => shownProfiles(profiles, appMotors),
  problem: () => profilesProblem,
  slots: () => [...slots.values()],
  pickFolder: initial => window.tether.pickFolder(initial),
  save: input => window.tether.saveProfile(input),
  delete: id => window.tether.deleteProfile(id),
  reload: loadProfiles,
  pickFile: initial => window.tether.pickFile(initial),
  saveAgent: input => window.tether.saveDerivedAgent(input),
  deleteAgent: id => window.tether.deleteDerivedAgent(id),
  saveOriginal: edit => window.tether.saveOriginalAgent(edit),
  reloadAgents: loadDerivedAgents,
  account: yourAgents,
})
setSelectMenu((x, y, rows, opener, onClose) => showContextMenu(x, y, fromExtMenu(rows), opener, onClose))
// The pin's menu is drawn as given: no strip, no marks on its rows (the fixed level).
setPinMenuHost((x, y, entries, opener) => { showContextMenu(x, y, entries.map((e): MenuEntry => (e === 'sep' ? SEP : { ...e, icon: e.icon as IconName })), opener) })
themeDialog = new TerminalThemeDialog({
  appearance: () => appearance,
  scheme: () => theme.scheme,
  apply: a => { void changeAppearance(a) },
})
setupUi()
setupTestHooks()
void loadProfiles()
window.tether.onOpenProfiles(() => openProfiles())
window.tether.onOpenTerminalTheme(() => themeDialog.show())
window.tether.onTerminalAppearance(a => { void onAppearance(a) })
window.tether.onEvent(onDaemonEvent)
if (!afar) installPerfCollector({ panels: () => panels, kindOf: id => (slots.get(id)?.kind ?? 'shell') === 'shell' ? 'shell' : 'agent', send: r => window.tether.perfReport(r) })
/** The push (first load) and the boot pull (a page reloaded after the last push) can both deliver the same state: handle it once. */
function acceptConnection(state: ConnectionState): void {
  if (connection && connection.connected === state.connected && (!state.connected || connection.pid === state.pid)) return
  void onConnection(state)
}
window.tether.onConnection(acceptConnection)
void window.tether.getConnection().then(acceptConnection)
window.tether.onTheme(applyTheme)
void window.tether.getTheme().then(applyTheme)
window.tether.onFontSizeCommand(runFontSizeCommand)
window.tether.onUi(applyUi)
void window.tether.getUi().then(applyUi)
window.tether.onConfirmations(c => { confirmations = c })
void window.tether.getConfirmations().then(c => { confirmations = c })
window.tether.onAsk(req => { void onAsk(req) })
// The tray menu picked a pane: wait for the layout to be restored (the window may have just been made), then focus it.
window.tether.onOpenDrawer(() => {
  void (async () => {
    for (let i = 0; i < 100 && !layoutRestored; i++) await new Promise(r => setTimeout(r, 100))
    setDrawerOpen(true)
  })()
})
// A toast's click (app/main/main.ts): the window is back; wait for the layout and the extension's handler, then go to the target.
window.tether.onOpenTarget(target => {
  void (async () => {
    const what = `${target.kind} ${target.id} #${target.seq}`
    window.tether.toastReport(`open-target ${what} received (layoutRestored=${layoutRestored})`)
    // A handler answering false does not know the target yet (the channel list is still loading): a few tries, then it is let go.
    for (let i = 0; i < 50; i++) {
      if (layoutRestored) {
        const handler = toastHandlers.get(target.kind)
        if (handler && handler(target) !== false) { window.tether.toastReport(`open-target ${what} handled after ${i + 1} tr${i ? 'ies' : 'y'}`); return }
      }
      await new Promise(r => setTimeout(r, 200))
    }
    window.tether.toastReport(`open-target ${what} given up (handler ${toastHandlers.has(target.kind) ? 'kept answering false' : 'missing'}, layoutRestored=${layoutRestored})`)
  })()
})
window.tether.targetsReady()
window.tether.onFocusSlot(slotId => {
  void (async () => {
    for (let i = 0; i < 100 && !(layoutRestored && slots.has(slotId)); i++) await new Promise(r => setTimeout(r, 100))
    openSlot(slotId)
  })()
})
