// The browser extension's renderer side (E2): the pad "Browser" (the tabs' resources, design §5.3) and the `web` pane, the
// frame of one tab: a thin bar with the tab's real title and address (from main, never from the page), its state, and the
// area its surface is tied to (`ui.surfaces.attach`). A new tab enters the Browser desk as a tab behind the others, never
// the active one (§5.2), next to its owner's other tabs. After a restart the panes come back from layout.json without loading
// ("Não carregada desde que o tether reabriu") and load when the person shows them (§7.3); a tab whose address carried a
// credential was saved without it and is not reloaded.
// E4: the local-network question (design §4.1): main asks, this side shows the core's dialog (modal: it freezes the surfaces
// while open), one question at a time, and answers. Open questions are fetched at start, so a reload does not lose them; a
// question whose tab closed is dropped from the queue, or, when on screen, dismissed as a refusal.
// E7: who has the tab (design §6, §12a). The bar shows the control ("‹Agente› usando", "Com você", "Pausada") and its action
// ("Assumir o controle", "Devolver ao ‹agente›", "Retomar"); a strip under it answers a click on the shield ("O ‹agente› está
// usando esta página. Assumir o controle?"), carries a help request ("‹Agente› pede sua ajuda: ‹mensagem›" with "Pronto,
// devolver ao ‹agente›"), its timeout, and, after a manual take, the scripts warning with "Recarregar limpo". A help request
// raises a sticky seal on the agent's pane and on the tab's pane, and the Browser pill and the pad's icon carry the attention
// badge: none goes away by focusing, only when the tab is handed back. Taking maximizes the pane and handing back restores it (E9).
// E9: the bar (history buttons, the real address read-only and cut, loading, the owner chip with a colour derived from the slot id,
// cookies of the site, logins not kept) and the tab (icon, title, owner chip, activity); the page area is the letterbox (the native
// view sits at the fitted rectangle, the bands show the interface).
// The bar now has three zones (bar-rules.ts decides what each shows): navigation; the owner pill (the owner's colour and what
// goes on, in one phrase; a click goes to the agent) with the address, whose ⓘ opens a popover with the tab's facts (cookies,
// logins in memory, debug mode, an address not kept); and the action bar, fed by the tab menu with the bar's pins. The notices
// stack under it, one discreet line each. An open help request shows the "Sua vez" card in a dock (a band with the bar's
// background, pointing at the owner pill) between the bar and the page (the page
// is a native view: nothing in the interface can draw over it), with the agent's message, an optional note for the agent, and
// "Não consigo ajudar" / "Pronto, devolver"; the pane gets a frame in the attention colour. Collapsed (per request), the card
// disappears and the owner pill ("▾ ver pedido" / "▴") brings it back.
// E11, R3: the pad "Browser" wears the agent-resources mold (app/renderer/resource-pad.ts, resource-adapter.ts): every tab by
// agent, open ones first, then the closed history, the reserve; a click goes to where an open tab is (its desk) or
// reopens a closed one, a right-click gives the tab's (or the agent group's) menu; the header's menu keeps the controls (pause /
// resume all, the ended agents' tabs, logins), the number on the icon, and "Ver guias do ‹agente›" in the agent pane's tab menu.
// The tab is the core's: renderer/web-tab.ts says what it shows (the favicon, the owner, the activity); its menu (also the
// right-click of an open tab's row in the pad) offers the per-tab actions (tab-actions.ts), run by `runTabAction`.
import type { GroupPanelPartInitParameters, IContentRenderer, IDockviewPanel } from 'dockview-core'
import { type ActionBar, createActionBar } from '../../app/renderer/action-bar.ts'
import type { Target } from '../../app/renderer/create.ts'
import type { AttentionHandle, ContextMenuEntry, ContextMenuSurface, PadHost, PadView, SurfaceBinding, TetherUi } from '../../app/renderer/ext-api.ts'
import { icon, type IconName } from '../../app/renderer/icons.ts'
import { hostPopup, type HostedPopup } from '../../app/renderer/phone-popup.ts'
import { identityMark, ownerMarkOf } from '../../app/renderer/agent-identity.ts'
import { engineOf } from '../../app/renderer/agent-ui.ts'
import { createResourcePad, type ResourcePad } from '../../app/renderer/resource-pad.ts'
import { createRowPins, type RowPins } from '../../app/renderer/resource-pad-pins.ts'
import type { PadRequest, ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import { type LeaseShow, leaseOpenEnded, leaseRowText, type PersonLeaseOp } from '../../app/shared/resource-lease.ts'
import { type AskingTab, BROWSER_REQUEST_KINDS, browserRequests, countAsk, groupSummaryText, type GroupAsks, noAsks, tabIdOfRequest } from './pad-requests.ts'
import { RETENTION_KEY, retentionDaysOf, type ResourceCounts } from '../../app/shared/resource-life.ts'
import { identityOf, type Identity } from '../../app/renderer/agent-identity-rules.ts'
import { factsOf } from '../../app/renderer/surface-host.ts'
import { hostVisible } from '../../app/shared/surface-panel-rules.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { ControlView } from './control.ts'
import { ASK_NOTE_MAX, helpLine } from './control-rules.ts'
import { type AskCard, type TabNotice, type TabView, barOpensQuickview, tabFacts, tabView } from './bar-rules.ts'
import type { BrowserChannels } from './ipc.ts'
import { LOCAL_NETWORK_SITUATION, localNetworkDialog, type LocalNetworkAsk } from './local-network-rules.ts'
import { FILE_FOLDER_SITUATION, fileFolderDialog, type FileFolderAsk } from './file-folder-rules.ts'
import {
  type DownloadEntry, downloadGroups, formatBytes, PAD_DOWNLOADS, PAD_SHOW_IN_FOLDER, UPLOAD_SITUATION, type UploadAsk, uploadDialog, whenText,
} from './files-rules.ts'
import type { DialogSpec } from '../../app/shared/dialog.ts'
import {
  ACTION_FRESH_MS as PAD_ACTION_FRESH_MS, brakeableIds, buildPad, withPersonAgent, type LastAction, logoutDialog, type MainAgentView, oldestAsking,
  PAD_ENDED_MARK, PAD_NONE_OF_AGENT, PAD_WITH_YOU, type PadAgentInfo, padBadge, type PadGroup, type PadGroupMenuId, padGroupMenu,
  padGroupMenuRowId, padMenu, type PadMenuId, type PadModel, padOnlyAgent, padSeeAgent, type PadTab,
  paneInBrowserDesk, pillBadgeCount, resolveAgent, shortAddress,
} from './pad-rules.ts'
import { type ClosedTab, PAD_REOPEN } from './closed-rules.ts'
import { padGroupActions, padRowAct } from './pad-row-actions.ts'
import {
  BROWSER_ROW_ACTIONS, BROWSER_USE, BROWSER_WORDS, browserAdapter, closedRecord, leaseDeadline, openRecord, openRecordId, PEEK_ID, RecordSync, tabIdOfRecord,
} from './resource-adapter.ts'
import { DESK_ID, DESK_TITLE, NEW_TAB_COMMAND_ID, OPEN_FILE_COMMAND_ID, PAGE_STATE_COMMAND_ID, PAD_ID, REOPEN_LAST_COMMAND_ID, REOPEN_LAST_LABEL, WEB_COMPONENT, WEB_PANE_PREFIX, WEB_TAB, manifest } from './manifest.ts'
import { EMPTY_DESK_ADDRESS_HINT, EMPTY_DESK_ADDRESS_LABEL, EMPTY_DESK_NEW_TAB, EMPTY_DESK_SUBMIT, EMPTY_DESK_SUBTITLE, EMPTY_DESK_TITLE, emptyDeskNote, type EmptyDeskResult, submitFromEmptyDesk } from './empty-rules.ts'
import { BAD_ADDRESS, EDIT_ADDRESS, EDIT_ADDRESS_HINT, NEW_TAB, PERSON_TITLE } from './rules.ts'
import { BACK, CRASH_BROWSER, CRASH_GONE, CRASH_HUNG, CRASH_PAUSED, CRED_NOT_KEPT, debugOn, displayUrl, EMPTY_HELP, EMPTY_TITLE, FORWARD, LOADING, NOT_LOADED, OFF_ACTION, offHelpFor, ownerChip, ownerHue, PROFILE_ACTION, PROFILE_OPEN, SETTINGS_ENTRY, PROFILE_OPTION, PROFILE_OPTION_HINT, PROFILE_OPTION_LABEL, READ_ONLY_ADDRESS, RELOAD, REOPEN, serveModeOf, shortName, type ServeMode, TAB_FACTS, TAB_INFO_BUTTON, TAB_INFO_NONE, TAB_INFO_TITLE, type TabFactId } from './rules.ts'
import { withInput } from '../command-input.ts'
import { beingIdentity } from '../for-agents/renderer/owner-name.ts'
import { FILE_REACH_REQUEST, type FileReach, newTabAct, type OpenedTab, openFileAct, type OpenFileDeps, pageStateAct } from './agent-acts.ts'
import { browserEmbeds, type NewTabOutcome } from './renderer/embed.ts'
import { ownerLabelOf, webTab } from './renderer/web-tab.ts'
import { AddressDraft, addressTyped, fieldText, joinNotes, NoteDraft } from './renderer/web-work.ts'
import { type PaneWork, type Pending, type PendingItem, sumWork } from '../../app/renderer/pane-work.ts'
import { textLeft, WorkLog } from '../channels/renderer/channel-work.ts'
import { addressText, beingNameOf, insertIndex, isBeingOwned, isPersonOwned, PERSON_OWNER, savedOf, savedTabOf, tabPlaceBesideOwner, TABS_PER_OWNER, type SavedTab, type TabGroup, type TabInfo } from './tab-rules.ts'
import { browserTabDesk } from '../../app/renderer/door/agent-birth-rules.ts'
import { PAGE_DIALOG_CANCEL, PAGE_DIALOG_FIELD, PAGE_DIALOG_OK, type PageDialogAsk, pageDialogHead } from './page-rules.ts'
import {
  agentUsing, canGive, CLOSE_TAB, giveFailedDialog, GIVE_PICK, GIVE_TAB, GIVE_TAB_ICON, giveItems, giveTabDialog, type TabAction, type TabActionId,
  TAB_ACTION_MENU_ID, type TabActionState, tabActions,
} from './tab-actions.ts'

export { manifest }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const paneIdOf = (tabId: string): string => `${WEB_PANE_PREFIX}${tabId}`
/** How long the tab's dot stays lit after the agent's last command. */
const ACTIVE_MS = 1500
/** The plain names of the browser's bars, by their menu (the quick-actions screen lists the surfaces by these). */
const BAR_NAMES: Readonly<Record<string, string>> = {
  nav: 'Navegador: navegação',
  bar: 'Navegador: ações',
}
/** The menu of an action bar's "⋮" (and of its pinned groups): the bar's surface, without the strip, the rows' pins as the preset. */
const barMenu = (menu: string): ContextMenuSurface => ({ menu, label: BAR_NAMES[menu] ?? 'Navegador: ações', strip: false, preset: true })
const ownerOfPanel = (p: IDockviewPanel): string | undefined => (p.params as { ownerSlotId?: string } | undefined)?.ownerSlotId

export function activate(ui: TetherUi): IDisposable[] {
  const ipc = ui.ipc<BrowserChannels>()
  /** The mode as the settings page stores it (a stored boolean reads through the manifest's fromBoolean). */
  const serveMode = (): ServeMode => serveModeOf(ui.settings.get<string>('serveToAgents'))
  /** The agent's name as the texts use it. */
  const agentName = (slotId: string | undefined): string => (slotId ? agentOf(slotId)?.name : undefined) || 'agente'
  /** E12: the agents' real life, as main's slots say it (a closed pane does not end an agent); `known` after the first answer. */
  const slots = new Map<string, MainAgentView>()
  let slotsKnown = false
  /** The beings that opened a tab in this run, by the name tetherd gave. */
  const beingNames = new Map<string, string>()
  /** The agent as the interface tells it: the pane's name, main's word on whether it lives. */
  /** The person's own tabs answer "Você", alive (never ended: no slot stands behind them). */
  const agentOf = withPersonAgent((slotId: string): PadAgentInfo | undefined => {
    // A being has no slot: its tab never says it ended.
    if (isBeingOwned(slotId)) return { name: beingNames.get(slotId) ?? beingNameOf(slotId), alive: true }
    const pane = ui.agents.get(slotId)
    return resolveAgent(pane ? { name: pane.name, alive: pane.alive } : undefined, slots.get(slotId), slotsKnown)
  })
  /** The identity of a tab's owner (its engine and emblem or letter); the person's own tabs have none: they say "Você". */
  const ownerIdentity = (slotId: string | undefined): Identity | undefined => {
    if (!slotId || isPersonOwned(slotId)) return undefined
    const pane = ui.agents.get(slotId)
    return identityOf({ kind: pane?.kind ?? '', name: pane?.name ?? agentName(slotId), seed: slotId, emblem: ui.panes.personEmblem(slotId), type: beingIdentity(slotId)?.type })
  }
  /** Who has each tab (main's views, kept as they come). */
  const controls = new Map<string, ControlView>()
  /** F3: the open JavaScript dialog of each page she holds, by tab: shown in its pane's band, never in the agents' question queue. */
  const pageDialogs = new Map<string, PageDialogAsk>()
  let persistentLogins = true

  /**
   * The pad's empty state while no tab is open: the classic centered block (icon in a box, title, one line), above the list of
   * closed tabs when there are any. Mode `off` keeps its message and the one button that turns the browser on; `perProfile`
   * adds the hint and a button that opens the profiles; `all` shows neither.
   */
  const drawEmpty = (root: HTMLElement): void => {
    const box = el('div', 'br-empty')
    box.dataset.state = 'empty'
    const art = el('div', 'br-empty-art')
    art.append(icon('globe-simple'))
    box.append(art, el('h3', 'br-empty-title', EMPTY_TITLE), el('p', 'br-empty-help', EMPTY_HELP))
    const mode = serveMode()
    const offHelp = offHelpFor(mode)
    if (offHelp) {
      const off = el('p', 'br-empty-off', offHelp)
      off.dataset.role = 'off'
      off.dataset.mode = mode
      const go = el('button', 'br-empty-go', mode === 'off' ? OFF_ACTION : PROFILE_OPEN)
      go.type = 'button'
      go.dataset.action = mode === 'off' ? 'open-settings' : 'open-profiles'
      go.addEventListener('click', () => { void ui.commands.run(mode === 'off' ? 'settings.show' : 'profiles.manage') })
      box.append(off, go)
    }
    root.replaceChildren(box)
  }

  // ---- E11: the pad's tabs ----
  /** The agent whose tabs the pad shows alone ("Ver guias do ‹agente›"); undefined: all. */
  let padFilter: string | undefined
  /** The agents' last action per tab, from the gatekeeper's activity events. */
  const actions = new Map<string, LastAction>()
  const agentInfo = (slotId: string): PadAgentInfo | undefined => agentOf(slotId)
  /** The tabs in the order their panes are on screen. */
  const padTabs = (): PadTab[] => {
    const order = ui.panes.all().map(p => p.id).filter(id => panels.has(id))
    for (const id of panels.keys()) if (!order.includes(id)) order.push(id)
    return order.map(id => panels.get(id)!.padTab()).filter((t): t is PadTab => !!t)
  }
  const padModel = (only?: string): PadModel => buildPad(padTabs(), agentInfo, only)
  /**
   * Closes tabs: the live ones in main, and every pane (one back from layout.json has no tab in main yet: its saved address goes
   * with the close, for the closed history). `by` 'cleanup': the ended agents' "Fechar todas".
   */
  const closeTabsNow = (tabIds: readonly string[], by: 'user' | 'cleanup' = 'user'): Promise<number> => {
    const jobs: Promise<unknown>[] = []
    for (const id of tabIds) {
      const saved = panels.get(paneIdOf(id))?.saved
      jobs.push(Promise.resolve(ipc.invoke('close', id, by, saved)).catch(() => {}))
      if (ui.panes.find(paneIdOf(id))) ui.panes.close(paneIdOf(id))
    }
    return Promise.all(jobs).then(() => tabIds.length)
  }
  const closeTabs = (tabIds: readonly string[], by: 'user' | 'cleanup' = 'user'): void => { void closeTabsNow(tabIds, by) }

  /** What a tab's actions depend on (tab-actions.ts), from main's control view, the pane and the agent's life. */
  const actionState = (tabId: string): TabActionState => {
    const p = panels.get(paneIdOf(tabId))
    const v = controls.get(tabId)
    const owner = p?.saved?.ownerSlotId
    return {
      holder: v?.holder ?? 'agent', paused: v?.paused ?? false, loaded: !!p?.loaded(), agentAlive: owner ? agentOf(owner)?.alive ?? false : false,
      asking: v?.holder === 'user' && !!v.ask, expired: v?.holder === 'user' && !v.ask && !!v.askExpired,
      ...(isPersonOwned(owner) || v?.why === 'own' ? { own: true } : {}),
    }
  }
  const ownerName = (tabId: string): string => agentName(panels.get(paneIdOf(tabId))?.saved?.ownerSlotId)
  /**
   * Runs one action on one tab: the tab menu, the tab's ×, the pad's rows, the bar, its notices and the card all come here. A
   * hand-back or a decline carries the note the person wrote on the card, wherever it was clicked.
   */
  const runTabAction = async (id: TabActionId, tabId: string): Promise<void> => {
    const note = (): string | undefined => panels.get(paneIdOf(tabId))?.askNote() || undefined
    if (id === 'take') void ipc.invoke('take', tabId)
    else if (id === 'give-back') {
      const answer = ipc.invoke('giveBack', tabId, note())
      const p = panels.get(paneIdOf(tabId))
      void (p ? p.handingBack(id, answer) : answer)
      // "Entrar uma vez": the login she made here serves the other agents that asked the same site (one partition).
      const others = loginOnce.get(tabId)
      loginOnce.delete(tabId)
      for (const o of others ?? []) if (controls.get(o)?.ask?.kind === 'login') void ipc.invoke('giveBack', o)
    }
    else if (id === 'decline') {
      const answer = ipc.invoke('decline', tabId, note())
      const p = panels.get(paneIdOf(tabId))
      void (p ? p.handingBack(id, answer) : answer)
    }
    else if (id === 'pause') void ipc.invoke('pause', tabId)
    else if (id === 'resume') void ipc.invoke('resume', tabId)
    else if (id === 'clean-reload') void ipc.invoke('cleanReload', tabId)
    else await closeFromElsewhere(tabId)
  }
  /** An agent acts on the tab now: it holds it (unpaused, alive, loaded) and its last action is fresh (the pad's "em uso"). */
  const usingNow = (tabId: string): boolean => {
    const a = actions.get(tabId)
    return !!a && Date.now() - a.at <= PAD_ACTION_FRESH_MS && !isPersonOwned(panels.get(paneIdOf(tabId))?.saved?.ownerSlotId) && agentUsing(actionState(tabId))
  }
  /**
   * Closes a tab from the tab's own bar or menu. While an agent acts on it the question is the pad's mold (one confirm for every
   * close): the pad opens, without taking her to a pending request, and the mold asks in its box and offers Desfazer.
   */
  const closeFromElsewhere = async (tabId: string): Promise<void> => {
    if (!usingNow(tabId)) { closeTabs([tabId]); return }
    ownOpen = true
    setTimeout(() => { ownOpen = false }, 300)
    ui.pads.open(PAD_ID)
    let pad: Pad | undefined
    for (let i = 0; i < 20 && !(pad = [...pads].find(p => p.element.isConnected)); i++) await new Promise(r => setTimeout(r, 50))
    if (!pad) { closeTabs([tabId]); return }
    pad.syncNow()
    await pad.mold.closeItem(openRecordId(tabId))
  }
  /**
   * The tab's menu: who has it, the brake, the clean reload; the link and the address; where it lives; close (the core's order).
   * The tab's right-click, the strip's "⋯", the pad's row bar and the tab's own bar all read it; the bar passes its actions with
   * the bar's pins (bar-rules.ts), the others take tab-actions.ts's.
   */
  const AGENT_GROUP_ACTIONS: ReadonlySet<TabActionId> = new Set<TabActionId>(['take', 'give-back', 'decline', 'pause', 'resume'])
  const tabMenuEntries = (paneId: string, barActions?: TabAction[]): ContextMenuEntry[] => {
    const p = panels.get(paneId)
    const tabId = p?.saved?.tabId
    if (!p || !tabId) {
      return [{ id: 'browser.copy-pane-link', sameAs: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', run: () => ui.panes.copyLink(paneId) }, { id: 'browser.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(paneId) }, 'sep', { id: 'browser.close-tab', sameAs: 'pane.close', icon: 'x', label: CLOSE_TAB, run: () => ui.panes.close(paneId) }]
    }
    const acts = barActions ?? tabActions(actionState(tabId), ownerName(tabId))
    const entry = (a: TabAction): ContextMenuEntry => ({ id: TAB_ACTION_MENU_ID[a.id], ...(a.id === 'close' ? { sameAs: 'pane.close' as const } : {}), ...(AGENT_GROUP_ACTIONS.has(a.id) ? { group: 'agent' as const } : {}), icon: a.icon, label: a.label, ...(a.danger ? { danger: true } : {}), ...(a.pin ? { pin: a.pin } : {}), run: () => { void runTabAction(a.id, tabId) } })
    const url = p.padTab()?.url ?? ''
    const owner = p.saved?.ownerSlotId
    const give: ContextMenuEntry[] = canGive(actionState(tabId)) ? [{ id: 'browser.give-tab', group: 'agent' as const, icon: GIVE_TAB_ICON, label: GIVE_TAB, run: () => { void giveTab(tabId) } }] : []
    return [
      ...give,
      ...acts.filter(a => a.id !== 'close').map(entry),
      ...leaseEntries(tabId),
      'sep',
      ...(owner && !isPersonOwned(owner) && agentOf(owner) ? [{ id: 'browser.see-agent', group: 'agent' as const, icon: 'globe-simple', label: padSeeAgent(agentName(owner)), run: () => seeAgent(owner) }] : []),
      { id: 'browser.copy-pane-link', sameAs: 'pane.copy-link', group: 'folder' as const, icon: 'link', label: 'Copiar link do painel', run: () => ui.panes.copyLink(paneId) },
      ...(url ? [{ id: 'browser.copy-address', group: 'folder' as const, icon: 'copy', label: 'Copiar endereço', run: () => ui.shell.writeClipboard(url) }] : []),
      'sep',
      { id: 'browser.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run: () => ui.panes.move(paneId) },
      'sep',
      ...acts.filter(a => a.id === 'close').map(entry),
    ]
  }
  /**
   * The "⋯" of a tab's bar: the menu the tab's own context menu shows (the type's rows and the core's, in the same groups);
   * a pane with no menu of its own yet keeps the bar's rows.
   */
  const wholeTabMenu = (paneId: string, entries: () => ContextMenuEntry[]): ContextMenuEntry[] => {
    const all = ui.panes.tabMenuEntries(paneId)
    return all.length > 0 ? all : entries()
  }
  const showWebMenu = (paneId: string, x: number, y: number): void => { ui.menus.context(x, y, tabMenuEntries(paneId)) }
  /** The leases of the agents' open tabs as main last sent them (a use moves the sliding window: the activity events say it). */
  const leaseShows = new Map<string, LeaseShow>()
  /** The person's hand on an agent tab's lease: 30 min more, or no deadline (the person's own tabs have no lease). */
  const leaseEntries = (tabId: string): ContextMenuEntry[] => {
    const s = leaseShows.get(tabId)
    if (!s) return []
    const set = (op: PersonLeaseOp): void => { void ipc.invoke('setLease', tabId, op).catch(() => {}) }
    return [
      { id: 'browser.lease-extend', group: 'agent', icon: 'clock', label: 'Prorrogar 30 min', run: () => set('extend') },
      { id: 'browser.lease-none', group: 'agent', icon: 'hourglass', label: 'Deixar sem prazo', run: () => set('none'), ...(leaseOpenEnded(s) ? { disabled: true } : {}) },
    ]
  }
  /** The newest closed tab of hers (Ctrl+Shift+T, the pad's "Reabrir a última sua"), if any. */
  const lastOwnClosed = (): ClosedTab | undefined => closedList.find(c => isPersonOwned(c.ownerSlotId))
  const reopenLastOwn = async (): Promise<void> => {
    const c = lastOwnClosed()
    if (c) await reopenClosed(c.id)
  }

  /**
   * "Entregar a um agente…" on her own tab: the agent picker (the core's list, the rows the tether uses to give a pane), then one
   * question; main reloads the page clean before the agent sees it. Taking it back is the agent tab's own "Assumir".
   */
  /** The agent's new tab of a give in flight (its pane id) -> her tab's pane it takes the place of. */
  const replacing = new Map<string, string>()
  const giveTab = async (tabId: string): Promise<void> => {
    const p = panels.get(paneIdOf(tabId))
    const title = p?.padTab()?.title || shortAddress(p?.padTab()?.url ?? '') || 'Guia'
    const to = await ui.pick.list<string>({
      title: GIVE_PICK.title(title), placeholder: GIVE_PICK.placeholder, emptyText: GIVE_PICK.empty,
      items: giveItems(ui.agents.list(), ownerHue, id => ui.panes.personEmblem(id)),
    })
    if (to === undefined || !canGive(actionState(tabId))) return
    const agent = shortName(ui.agents.get(to)?.name || 'o agente')
    const a = await ui.dialogs.ask(giveTabDialog(agent, title, engineOf(ui.agents.get(to)?.kind ?? 'shell').icon)).catch(() => undefined)
    if (a?.choice !== 'give') return
    // The agent's tab is a new one (main opens it at the same address and closes hers once it loaded): named here, so its pane
    // is drawn where hers is.
    const newTabId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
    const from = paneIdOf(tabId)
    const wasActive = activeWebPane === from
    replacing.set(paneIdOf(newTabId), from)
    const outcome = await ipc.invoke('give', tabId, to, newTabId).catch(() => 'failed' as const)
    replacing.delete(paneIdOf(newTabId))
    // In front only now: main answers 'ok' once the new tab's shield is up (never a click of hers into the agent's page).
    if (outcome === 'ok') { if (wasActive && ui.panes.find(paneIdOf(newTabId))) ui.panes.reveal(paneIdOf(newTabId)); return }
    console.error(`browser: guia não entregue (${outcome})`)
    await ui.dialogs.ask(giveFailedDialog(agent, outcome)).catch(() => undefined)
  }

  /** "Sair de todas as contas" (design §12a): asks first; the answer clears every login of every agent. */
  const confirmLogout = async (): Promise<void> => {
    const a = await ui.dialogs.ask(logoutDialog()).catch(() => undefined)
    if (a?.choice === 'logout') await ipc.invoke('logoutAll').catch(() => {})
  }

  /** The pad panel's menu (its header bar shows the pinned items): the items of padMenu, run over every tab. */
  const padMenuEntries = (): ContextMenuEntry[] => {
    const tabs = padTabs()
    const run = (id: PadMenuId): void => {
      if (id === 'show-all') showAll()
      else if (id === 'pause-all') void ipc.invoke('pauseTabs', brakeableIds(tabs, agentInfo))
      else if (id === 'resume-all') void ipc.invoke('resumeTabs', tabs.filter(t => t.control === 'paused').map(t => t.tabId))
      else void confirmLogout()
    }
    const entries = padMenu(buildPad(tabs, agentInfo), padFilter !== undefined).map((i): ContextMenuEntry => i === 'sep' ? i : {
      id: `browser.${i.id}`, icon: i.icon, label: i.label, run: () => run(i.id),
      ...(i.slot ? { slot: `browser.${i.slot}` } : {}), ...(i.tip ? { tip: i.tip } : {}),
      ...(i.pin ? { pin: i.pin } : {}), ...(i.disabled ? { disabled: true } : {}), ...(i.danger ? { danger: true } : {}),
    })
    // "+": a tab of the person's own, pinned on the panel's header.
    entries.unshift({ id: 'browser.new-tab', icon: 'plus', label: NEW_TAB, pin: 'icon', run: () => { void newTab() } })
    entries.push('sep', { id: 'browser.reopen-last', icon: 'arrow-counter-clockwise', label: REOPEN_LAST_LABEL, tip: 'Ctrl+Shift+T', run: () => { void reopenLastOwn() }, ...(lastOwnClosed() ? {} : { disabled: true }) })
    // The empty state no longer carries these buttons: they live here.
    entries.push(
      'sep',
      { id: 'settings.show', icon: 'gear-six', label: SETTINGS_ENTRY, run: () => { void ui.commands.run('settings.show') } },
      { id: 'profiles.manage', icon: 'sliders-horizontal', label: PROFILE_ACTION, run: () => { void ui.commands.run('profiles.manage') } },
    )
    return entries
  }
  /** What the pad's header shows from menu(): each row's id, name and enabled state. */
  const headSignature = (): string => padMenuEntries().map(e => (e === 'sep' ? '-' : `${e.id}:${e.label}:${e.disabled ? 0 : 1}`)).join('|')
  /** An agent group's menu: the brake and close act on every tab of the agent (the ones with the person included). */
  const groupMenuEntries = (g: PadGroup): ContextMenuEntry[] => {
    const own = (): string[] => padTabs().filter(t => t.ownerSlotId === g.slotId).map(t => t.tabId)
    const run = (id: PadGroupMenuId): void => {
      if (id === 'pause-agent') void ipc.invoke('pauseTabs', own())
      else if (id === 'resume-agent') void ipc.invoke('resumeTabs', own())
      else if (id === 'see-agent') seeAgent(g.slotId)
      else closeTabs(own())
    }
    const own_ = padGroupMenu(g).map((i): ContextMenuEntry => i === 'sep' ? i : {
      id: padGroupMenuRowId(i.id), icon: i.icon, label: i.label, run: () => run(i.id), ...(i.pin ? { pin: i.pin } : {}), ...(i.danger ? { danger: true } : {}),
    })
    // "Fechar tudo" is the mold's (it asks when an agent is using one of them, and offers Desfazer).
    const mold = [...pads].find(p => p.element.isConnected)?.mold.groupMenuEntries(g.slotId) ?? []
    return mold.length ? [...own_, 'sep', ...mold] : own_
  }

  // ---- the pad "Browser": the agent-resources mold (app/renderer/resource-pad.ts) over the tabs' lifecycle ----
  // The open tabs are `active` records, the closed history `closed` ones, the reserve the deleted ones (resource-adapter.ts).
  // Cost: the mold holds only the rows in view, and a change reaches it as one record (it leaves a record that shows the same
  // alone). The closed records are rebuilt only when the history changes (or the agent filter), the open ones (a few dozen) at
  // each refresh; a hidden pad gets nothing and catches up once when it shows. Clicks and right-clicks are delegated: one
  // listener per pad, none per row.

  // ---- E13: "Baixados" (design §4.3, §12a): by agent, name, size, when, and "Mostrar na pasta" ----
  let downloadsList: DownloadEntry[] = []
  const drawDownloads = (host: HTMLElement): void => {
    const shown = padFilter === undefined ? downloadsList : downloadsList.filter(d => d.slotId === padFilter)
    if (shown.length === 0) { host.replaceChildren(); return }
    const now = Date.now()
    const sec = el('section', 'br-pad-downloads')
    sec.dataset.section = 'downloads'
    sec.append(el('h4', 'br-pad-head', `${PAD_DOWNLOADS} (${shown.length})`))
    for (const g of downloadGroups(shown)) {
      const group = el('div', 'br-pad-dgroup')
      group.dataset.agent = g.slotId
      group.append(el('div', 'br-pad-dagent', agentName(g.slotId)))
      for (const f of g.files) {
        const r = el('div', 'br-pad-drow')
        r.dataset.name = f.name
        const text = el('span', 'br-pad-dtext')
        text.append(el('span', 'br-pad-title', f.name), el('span', 'br-pad-addr', `${formatBytes(f.bytes)} · ${whenText(f.at, now)}`))
        const show = el('button', 'br-pad-btn', PAD_SHOW_IN_FOLDER)
        show.type = 'button'
        show.dataset.action = 'show-in-folder'
        show.addEventListener('click', () => { void ipc.invoke('showDownload', f.slotId, f.name).catch(() => {}) })
        r.append(text, show)
        group.append(r)
      }
      sec.append(group)
    }
    host.replaceChildren(sec)
  }
  const downloadsSignature = (): string => {
    const now = Date.now()
    return JSON.stringify([padFilter, downloadsList.map(d => [d.slotId, d.name, d.bytes, whenText(d.at, now)])])
  }

  // ---- the records ----
  let closedList: ClosedTab[] = []
  let closedRecords: ResourceRecord[] = []
  /** Bumped when the closed records change (the history, the filter): a pad pushes them again only then. */
  let closedVersion = 0
  /** Bumped when an agent's name or life changes: a pad relabels its groups only then. */
  let labelsVersion = 0
  /** When the pad first knew each open tab: its place among the open ones (a tab has no time of its own). */
  const seenAt = new Map<string, number>()
  /** The owners' names the closed history kept (an agent may be gone when the person reads it). */
  const keptNames = new Map<string, string>()
  const ownerEnded = (slotId: string): boolean => { const a = agentInfo(slotId); return a ? !a.alive : slotsKnown }
  /** A group's name: the agent's short name, "· encerrado" when it ended; "Com você" for the person's own tabs (first). */
  const ownerLabel = (slotId: string): string => {
    if (isPersonOwned(slotId)) return PAD_WITH_YOU
    const name = shortName(ui.agents.get(slotId)?.name || slots.get(slotId)?.name || keptNames.get(slotId) || agentInfo(slotId)?.name || 'Agente')
    return ownerEnded(slotId) ? `${name} · ${PAD_ENDED_MARK}` : name
  }
  const setClosed = (list: ClosedTab[]): void => {
    closedList = list
    for (const c of list) if (c.ownerName) keptNames.set(c.ownerSlotId, c.ownerName)
    closedRecords = list.map(closedRecord)
    closedVersion++
    refreshPad()
  }
  const shownClosed = (): ResourceRecord[] => (padFilter === undefined ? closedRecords : closedRecords.filter(r => r.owner === padFilter))
  /** The open tabs the pad knows (every pane, loaded or not): the header's active count. */
  const openTotal = (): number => { let n = 0; for (const p of panels.values()) if (p.saved) n++; return n }
  /** What each agent's group says (its asks, what it does now) and what the tabs ask of her, from the last pass over the tabs. */
  const summaries = new Map<string, string>()
  let padRequests: PadRequest[] = []
  let requestsSig = ''
  /** The web pane she had in front last (her tab in view is lit in "Suas"). */
  let frontWebPane: string | undefined
  /** One pass over the open tabs: their records, the groups' summaries and the requests (every tab, whatever the filter). */
  const openRecords = (): ResourceRecord[] => {
    const now = Date.now()
    const out: ResourceRecord[] = []
    const live = new Set<string>()
    const asking: AskingTab[] = []
    const asks = new Map<string, GroupAsks>()
    const doing = new Map<string, { at: number; text: string }>()
    for (const p of panels.values()) {
      const t = p.padTab()
      if (!t) continue
      live.add(t.tabId)
      let at = seenAt.get(t.tabId)
      if (at === undefined) seenAt.set(t.tabId, at = now)
      const dialog = isPersonOwned(t.ownerSlotId) ? undefined : pageDialogs.get(t.tabId)
      const a: AskingTab = { tabId: t.tabId, ownerSlotId: t.ownerSlotId, title: t.title, url: t.url, ...(t.ask ? { ask: t.ask } : {}), ...(dialog ? { dialog: { message: dialog.message } } : {}) }
      if (a.ask || a.dialog) {
        asking.push(a)
        let g = asks.get(t.ownerSlotId)
        if (!g) asks.set(t.ownerSlotId, g = noAsks())
        countAsk(g, a)
      }
      const action = actions.get(t.tabId)
      const rec = openRecord(t, {
        seenAt: at, ownerName: agentName(t.ownerSlotId), ended: ownerEnded(t.ownerSlotId), ...(action ? { action } : {}), now,
        ...(t.place && t.place !== DESK_TITLE ? { where: t.place } : {}),
        ...(leaseShows.has(t.tabId) ? { lease: leaseRowText(leaseShows.get(t.tabId)!, action?.at), ...(leaseDeadline(leaseShows.get(t.tabId)!, action?.at) !== undefined && leaseDeadline(leaseShows.get(t.tabId)!, action?.at)! < now ? { leaseExpired: true } : {}) } : {}),
        loaded: p.loaded(),
        ...(p.favicon() ? { icon: p.favicon()! } : {}), ...(frontWebPane === paneIdOf(t.tabId) ? { current: true } : {}), ...(dialog ? { dialog: true } : {}),
      })
      if (action && rec.badge && !a.ask && !a.dialog) {
        const d = doing.get(t.ownerSlotId)
        if (!d || action.at > d.at) doing.set(t.ownerSlotId, { at: action.at, text: rec.badge })
      }
      if (padFilter !== undefined && t.ownerSlotId !== padFilter) continue
      out.push(rec)
    }
    for (const id of seenAt.keys()) if (!live.has(id)) seenAt.delete(id)
    summaries.clear()
    for (const owner of new Set([...asks.keys(), ...doing.keys()])) {
      const s = groupSummaryText(asks.get(owner) ?? noAsks(), doing.get(owner)?.text)
      if (s) summaries.set(owner, s)
    }
    padRequests = browserRequests(asking)
    requestsSig = padRequests.map(r => `${r.id}\u0000${r.title}\u0000${r.sub ?? ''}`).join('\u0001')
    return out
  }
  /** Several agents asked to log in to one site: she logs in on the first tab, and handing it back hands back the others. */
  const loginOnce = new Map<string, string[]>()
  /** The person answered requests in the queue: a login or a help goes to the tab; a batch of confirmations refuses them all. */
  const onPadRequest = (ids: readonly string[], kind: string, batch: boolean): void => {
    const tabIds = ids.map(tabIdOfRequest).filter((x): x is string => !!x && ui.panes.find(paneIdOf(x)) !== undefined)
    if (tabIds.length === 0) return
    if (kind === 'confirm' && batch) {
      for (const id of tabIds) { const d = pageDialogs.get(id); if (d) { pageDialogs.delete(id); void ipc.invoke('pageDialogAnswer', d.id, false).catch(() => {}); panels.get(paneIdOf(id))?.paintPageDialog() } }
      refreshPad()
      return
    }
    if (kind === 'login' && !batch && tabIds.length > 1) loginOnce.set(tabIds[0]!, tabIds.slice(1))
    // A batch opens every tab, the last one in front; a row opens its first.
    for (const id of batch ? tabIds : tabIds.slice(0, 1)) ui.panes.reveal(paneIdOf(id))
  }
  /** The main's numbers of the lifecycle (closed, reserved), from its `resources` event; the active one is the pad's own. */
  let mainCounts: ResourceCounts | undefined
  const setMainCounts = (c: ResourceCounts): void => { mainCounts = c; for (const p of pads) p.setCounts(c) }
  const adapter = browserAdapter(ipc.proxy(), openTotal, {
    closeTabs: tabIds => closeTabsNow(tabIds),
    reopen: closedId => reopenClosed(closedId),
  })

  // ---- the gestures ----
  const reopenClosed = async (id: string): Promise<string | undefined> => {
    const info = await ipc.invoke('reopenClosed', id).catch(() => null)
    if (!info) return undefined
    // The tab event opened its pane (or will, at once): it is shown, with the person holding it.
    const show = (tries: number): void => {
      if (ui.panes.find(paneIdOf(info.tabId))) ui.panes.reveal(paneIdOf(info.tabId))
      else if (tries > 0) setTimeout(() => show(tries - 1), 50)
    }
    show(20)
    return info.tabId
  }
  /** An open tab shown where it lives (its desk), in front, the row lit: the click on its row and the bar's 👁 Espiar. */
  const peekTab = (tabId: string): void => { ui.panes.reveal(paneIdOf(tabId)); frontWebPane = paneIdOf(tabId); refreshPad() }
  /**
   * A click (or Enter) on an open tab's row shows it where it is. The row's bar (✕ Fechar, 👁 Espiar, ⋯ the tab's menu) is the
   * mold's (`manage` below): its ✕ asks first when an agent acts on the tab, and Desfazer brings it back.
   */
  const activateRecord = (r: ResourceRecord): boolean => {
    const tabId = tabIdOfRecord(r.id)
    if (!tabId) return false
    peekTab(tabId)
    return true
  }
  /** An agent's group as the menus see it (its open tabs); none for the person's own or an agent with no open tab. */
  const padGroupOf = (owner: string): PadGroup | undefined => (isPersonOwned(owner) ? undefined : buildPad(padTabs(), agentInfo).groups.find(x => x.slotId === owner))
  /** A click on a group's header: its "⋯" opens the agent's menu, its name goes to the agent; elsewhere the group folds. */
  const activateGroup = (owner: string, target: EventTarget | null): boolean => {
    const hit = padRowAct(target)
    if (hit?.act === 'group-menu') {
      const g = padGroupOf(owner)
      if (g) { const b = hit.el.getBoundingClientRect(); ui.menus.context(b.left, b.bottom, groupMenuEntries(g), hit.el) }
      return true
    }
    if ((target as Element | null)?.closest?.('.rpad-owner') && !isPersonOwned(owner) && ui.agents.get(owner)) { ui.agents.focus(owner); return true }
    return false
  }
  const groupActions = padGroupActions({ agentName, known: owner => ui.agents.get(owner) !== undefined })
  /** The right-click of a row: an open tab's own menu, a closed tab's "Reabrir", an agent group's menu. */
  const onPadContext = (ev: MouseEvent): void => {
    const key = (ev.target as Element).closest<HTMLElement>('.rpad-row')?.dataset.key
    if (!key) return
    if (key.startsWith('g:')) {
      const owner = key.slice(2)
      const g = padGroupOf(owner)
      if (!g) return
      ev.preventDefault()
      ui.menus.context(ev.clientX, ev.clientY, groupMenuEntries(g))
    } else if (key.startsWith('r:')) {
      ev.preventDefault()
      const id = key.slice(2)
      const tabId = tabIdOfRecord(id)
      if (tabId) ui.panes.showTabMenu(paneIdOf(tabId), ev.clientX, ev.clientY)
      else ui.menus.context(ev.clientX, ev.clientY, [{ id: 'browser.reopen-closed', icon: 'arrow-counter-clockwise', label: PAD_REOPEN, run: () => { void reopenClosed(id) } }])
    }
  }

  const pads = new Set<Pad>()
  let lastBadge: ReturnType<typeof padBadge>
  let refreshQueued = false
  /** The pad's views and the icon's number follow what changed (coalesced: many events arrive together). */
  function refreshPad(): void {
    if (refreshQueued) return
    refreshQueued = true
    setTimeout(() => {
      refreshQueued = false
      const badge = padBadge(padModel())
      lastBadge = badge
      ui.pads.setBadge(PAD_ID, badge)
      for (const p of pads) p.refresh()
    }, 0)
  }
  const relabelPads = (): void => { labelsVersion++; refreshPad() }
  /** Set while the extension itself opens the pad ("Ver guias do ‹agente›"): that opening is not a click on the icon. */
  let ownOpen = false
  /** "Ver guias do ‹agente›": the pad opens with that agent's tabs alone, its group open. */
  function seeAgent(slotId: string): void {
    padFilter = slotId
    closedVersion++
    ownOpen = true
    setTimeout(() => { ownOpen = false }, 300)
    ui.pads.open(PAD_ID)
    for (const p of pads) p.expand(slotId)
    refreshPad()
  }
  function showAll(): void {
    padFilter = undefined
    closedVersion++
    refreshPad()
  }

  class Pad implements PadView {
    readonly element = el('div', 'br-pad')
    /** Above the list: the empty state, or the agent filter's line. */
    private readonly top = el('div', 'br-pad-top')
    private readonly downloads = el('div', 'br-pad-files')
    readonly mold: ResourcePad
    /** The person's pins on the row bar (the quick-actions setting). */
    private readonly rowPins: RowPins
    private readonly openSync: RecordSync
    private readonly closedSync: RecordSync
    private readonly sub: IDisposable
    private readonly host: PadHost
    private visible = true
    private stale = true
    private closedSeen = -1
    private labelsSeen = 0
    private openSeen = -1
    private requestsSeen = ''
    private topSig = ''
    private filesSig = ''
    /** What the header last drew from menu(): it redraws only when a pin's face, name or enabled state changed. */
    private headSig: string
    constructor(host: PadHost) {
      this.host = host
      this.element.dataset.pad = PAD_ID
      this.rowPins = createRowPins('browser', 'Navegador: linha', () => this.mold.restyleRows())
      this.rowPins.note(BROWSER_ROW_ACTIONS)
      this.mold = createResourcePad({
        adapter, ownerLabel, ownerMark: ownerMarkOf(ownerIdentity), words: BROWSER_WORDS, initial: host.state, className: 'br-rpad',
        onStateChange: () => host.persist(),
        onActivate: activateRecord,
        onGroupActivate: activateGroup,
        groupExtra: groupActions,
        groupSummary: owner => summaries.get(owner) ?? '',
        requestKinds: BROWSER_REQUEST_KINDS,
        onRequest: onPadRequest,
        icons: true,
        personOwner: PERSON_OWNER,
        // The Browser has no detail of its own: a row's gesture goes to the tab (onActivate).
        renderDetail: () => undefined,
        manage: {
          ...BROWSER_USE,
          layout: 'standard',
          actions: () => BROWSER_ROW_ACTIONS,
          pinned: () => this.rowPins.pinned(),
          onAction: (r, id) => { const tabId = tabIdOfRecord(r.id); if (tabId && id === PEEK_ID) peekTab(tabId) },
          // What did not fit in the bar goes to the tab's own menu (take, pause, give, move…), under the ⋯. Read in the click, before any write.
          onMore: (r, el) => { const tabId = tabIdOfRecord(r.id); if (tabId) { const b = el.getBoundingClientRect(); ui.panes.showTabMenu(paneIdOf(tabId), b.left, b.bottom) } },
        },
        onMenuChange: () => host.menuChanged(),
        retentionDays: () => retentionDaysOf(ui.settings.get<number>(RETENTION_KEY)),
        setCrumb: c => host.setCrumb?.(c),
        setContext: t => host.setContext(t),
        filterId: 'browser.pad-filter',
        onMode: m => { this.element.classList.toggle('is-inner', m !== 'list') },
      })
      this.openSync = new RecordSync(this.mold)
      this.closedSync = new RecordSync(this.mold)
      this.element.append(this.top, this.mold.element, this.downloads)
      this.element.addEventListener('contextmenu', onPadContext)
      this.sync()
      // The first draw of the header is the core's own, right after the view is created.
      this.headSig = headSignature()
      this.sub = ui.settings.onChange('serveToAgents', () => { this.topSig = ''; this.refresh() })
      pads.add(this)
    }
    /** The mold's records now, hidden or not (a close asked from the tab's bar needs the row's current use). */
    syncNow(): void { this.sync() }
    refresh(): void {
      if (!this.visible) { this.stale = true; return }
      this.sync()
      const sig = headSignature()
      if (sig === this.headSig) return
      this.headSig = sig
      this.host.menuChanged()
    }
    private sync(): void {
      this.stale = false
      const open = openRecords()
      this.openSync.sync(open)
      if (this.requestsSeen !== requestsSig) { this.requestsSeen = requestsSig; this.mold.setRequests(padRequests) }
      if (this.closedSeen !== closedVersion) {
        this.closedSeen = closedVersion
        this.closedSync.sync(shownClosed())
      }
      if (this.labelsSeen !== labelsVersion) {
        this.labelsSeen = labelsVersion
        const owners = new Set<string>()
        for (const r of open) owners.add(r.owner)
        for (const c of closedList) owners.add(c.ownerSlotId)
        for (const o of owners) this.mold.relabel(o)
      }
      const total = openTotal()
      if (mainCounts && total !== this.openSeen) { this.openSeen = total; this.mold.setCounts({ ...mainCounts, active: total }) }
      this.drawTop(open.length, total)
      const files = downloadsSignature()
      if (files !== this.filesSig) { this.filesSig = files; drawDownloads(this.downloads) }
    }
    /** The empty state while no tab is open (and no filter is on), or the filter's line; the mold's own empty line yields to them. */
    private drawTop(shownOpen: number, total: number): void {
      const filtered = padFilter !== undefined
      // Nothing open: the empty state (the closed ones are in the footer).
      const nothing = shownOpen === 0
      const sig = filtered ? `f:${padFilter}:${agentName(padFilter)}:${shownOpen}` : total === 0 ? `e:${serveMode()}` : ''
      this.element.classList.toggle('is-empty', nothing && !filtered)
      if (sig === this.topSig) return
      this.topSig = sig
      if (filtered) {
        const f = el('div', 'br-pad-filter', padOnlyAgent(agentName(padFilter)))
        f.dataset.role = 'filter'
        this.top.replaceChildren(f, ...(shownOpen === 0 ? [el('p', 'br-empty-help', PAD_NONE_OF_AGENT)] : []))
      } else if (total === 0) drawEmpty(this.top)
      else this.top.replaceChildren()
    }
    setCounts(c: ResourceCounts): void { this.openSeen = openTotal(); this.mold.setCounts({ ...c, active: this.openSeen }) }
    expand(owner: string): void { this.mold.expand(owner) }
    menu(): ContextMenuEntry[] { return [...padMenuEntries(), ...this.mold.menuEntries()] }
    /** The open groups, the sort and the filter (layout.json: they survive reopening the pad and the app). */
    serialize(): unknown { return this.mold.serialize() }
    setVisible(visible: boolean): void {
      this.visible = visible
      this.mold.setVisible(visible)
      if (visible && this.stale) this.refresh()
    }
    focus(): void {
      // The icon was clicked (or the pad opened from the keyboard) with a help request pending: straight to the tab that asks.
      if (!ownOpen && goToOldestAsk()) return
      this.mold.focus()
    }
    dispose(): void {
      this.rowPins.dispose()
      this.sub.dispose()
      this.element.removeEventListener('contextmenu', onPadContext)
      this.mold.dispose()
      pads.delete(this)
    }
  }

  /** The live `web` panes by pane id. */
  const panels = new Map<string, Panel>()
  let unloading = false
  window.addEventListener('beforeunload', () => { unloading = true })

  class Panel implements IContentRenderer, PaneWork {
    readonly element = el('div', 'br-web')
    private readonly log = new WorkLog()
    /** Disposed: whatever ends from here on touches nothing. */
    private gone = false
    /** What the address field opened with. */
    private editBase = ''
    /** The address typed and not opened, while the field is closed (never while it is open: it is in the field then). */
    private heldAddress: string | undefined
    /** Says that there is one, never which. */
    private readonly keptBtn = el('button', 'br-web-kept')
    /** The address main refused, and why (the tooltip): the field is marked while it holds it. */
    private refused: { text: string; why: string } | undefined
    /** Forgets the wait of `startEdit` for the keyboard. */
    private stopWaiting: (() => void) | undefined
    private openNote: (() => void) | undefined
    private handBacks = 0
    /** The note of the last hand-back of a request; `taken`: its card went away with it. */
    private sentNote: { askId: string; text: string; taken: boolean } | undefined
    /** What she wrote for requests that are over: read-only, never sent, until she discards it. */
    private leftNote = ''
    private readonly leftEl = el('section', 'br-web-jsdlg')
    private readonly leftText = el('textarea', 'br-web-jsdlg-input')
    private jsBase = ''
    // The bar has three zones: navigation; the owner pill and the address (its ⓘ keeps the tab's facts); the actions.
    private readonly bar = el('div', 'br-web-bar')
    private readonly navEl = el('div', 'br-web-navs')
    private readonly navBar: ActionBar
    /** What the navigation bar last drew: back, forward and reload answer only while the person holds the tab (U16). */
    private navState = { back: false, forward: false, reload: false }
    private navKey = ''
    private readonly ownerEl = el('button', 'br-web-owner')
    /** The agent that owns the tab: [engine icon] [emblem or letter] (empty for the person's own tab, which says "Você"). */
    private readonly ownerId = el('span', 'br-web-owner-id')
    private ownerIdKey = ''
    private readonly ownerText = el('span', 'br-web-owner-text')
    private readonly ownerLive = el('span', 'br-web-owner-live')
    private readonly ownerShort = el('span', 'br-web-owner-short')
    private readonly ownerToggle = el('span', 'br-web-owner-toggle')
    private readonly addrEl = el('div', 'br-web-addr')
    private readonly infoBtn = el('button', 'br-web-info')
    private readonly urlEl = el('span', 'br-web-url')
    /** The address the person types (shown in place of `urlEl` while she edits; only on a tab she holds). */
    private readonly urlInput = el('input', 'br-web-url-input')
    private readonly stateEl = el('span', 'br-web-state')
    private readonly spinner = el('span', 'br-web-spin')
    private readonly actionBar: ActionBar
    /** The tab's facts, behind the ⓘ (a popover over the page: the surfaces freeze while it is open). */
    private readonly popEl = el('div', 'br-web-pop')
    private readonly popFacts = new Map<TabFactId, HTMLElement>()
    private readonly popNone = el('p', 'br-web-pop-none', TAB_INFO_NONE)
    private popHold: IDisposable | undefined
    private popOff: (() => void) | undefined
    /** The ⓘ popover is in the phone's drawer. */
    private popHosted: HostedPopup | undefined
    /** The notices under the bar, one line each. */
    private readonly notesEl = el('div', 'br-web-notes')
    private notesDrawn = ''
    /** The "Sua vez" card of an open help request, between the bar and the page (the page is a native view: nothing draws over it). */
    private readonly turnEl = el('section', 'br-web-turn')
    /**
     * The dock that holds the card: a band with the bar's background between the bar (and notices) and the page. It owns its
     * height and pushes the page down; collapsed, the whole band goes. The card's arrow points at the owner pill.
     */
    private readonly dockEl = el('div', 'br-web-dock')
    private readonly dockRo = new ResizeObserver(() => this.placeTip())
    private turnAsk = ''
    private noteEl: HTMLTextAreaElement | undefined
    /**
     * F3: the page's JavaScript dialog while she holds the tab, a band of its own between the bar and the page (the page is a
     * native view: nothing draws over it). Built once per dialog, so what she types in a prompt survives repaints.
     */
    private readonly jsEl = el('section', 'br-web-jsdlg')
    private jsAsk = ''
    private jsInput: HTMLInputElement | undefined
    /** The request whose card the person collapsed (a new request opens expanded). */
    private collapsedAsk: string | undefined
    private actedAt = 0
    /** Set when this pane was maximized by taking the tab (so handing back restores only what we did). */
    maximizedByTake = false
    private ignoredUntil = 0
    private ignoredTimer: ReturnType<typeof setTimeout> | undefined
    readonly page = el('div', 'br-web-page')
    private paneId = ''
    private api: GroupPanelPartInitParameters['api'] | undefined
    saved: SavedTab | undefined
    private info: TabInfo | undefined
    private binding: SurfaceBinding | undefined
    private boundSurface = ''
    private readonly crashEl = el('div', 'br-web-crash')
    private readonly crashText = el('span', 'br-web-crash-text')
    private readonly crashBtn = el('button', 'br-web-crash-act', REOPEN)
    /** A file tab with no page to show: why, in place of the page. */
    private readonly problemEl = el('div', 'br-web-crash br-web-problem')
    private readonly problemTitle = el('strong', 'br-web-problem-title')
    private readonly problemText = el('span', 'br-web-problem-text')
    private reopening = false
    private restoring = false
    private readonly subs: IDisposable[] = []
    private ro: ResizeObserver | undefined
    private checkQueued = false

    constructor() {
      this.navBar = createActionBar({
        label: 'Navegação da guia', moreLabel: 'Mais ações da guia', surface: { id: 'ext:browser:nav', label: 'Navegador: navegação' },
        entries: () => this.navEntries(),
        actions: { 'browser.nav-back': 'back', 'browser.nav-forward': 'forward', 'browser.nav-reload': 'reload' },
        // One "⋯" per guide carries the tab menu: the actions bar's. This one lists only the navigation's rows.
        openMenu: (x, y, opener, rows) => ui.menus.context(x, y, rows ?? this.navEntries(), opener, barMenu('nav')),
      })
      this.navEl.append(this.navBar.element)
      this.ownerEl.type = 'button'
      this.ownerEl.dataset.role = 'owner'
      this.ownerLive.hidden = true
      this.ownerLive.title = 'O agente está agindo'
      this.ownerToggle.hidden = true
      // The long phrase and the short one are both in the pill; the pane's width (a container query) shows one.
      this.ownerEl.append(el('span', 'br-web-owner-dot'), this.ownerId, this.ownerText, this.ownerShort, this.ownerLive, this.ownerToggle)
      // During a help request the pill opens and collapses the card; otherwise it goes to the agent.
      this.ownerEl.addEventListener('click', () => {
        if (this.turnAsk) { this.toggleTurn(); return }
        const o = this.saved?.ownerSlotId
        // Her own tab's pill leads nowhere, nor does a being's: there is no pane.
        if (o && !isPersonOwned(o) && !isBeingOwned(o)) ui.agents.focus(o)
      })
      this.infoBtn.type = 'button'
      this.infoBtn.dataset.role = 'info'
      this.infoBtn.title = TAB_INFO_BUTTON
      this.infoBtn.setAttribute('aria-label', TAB_INFO_BUTTON)
      this.infoBtn.setAttribute('aria-haspopup', 'dialog')
      this.infoBtn.setAttribute('aria-expanded', 'false')
      this.infoBtn.append(icon('info'))
      this.infoBtn.addEventListener('click', ev => { ev.stopPropagation(); this.togglePop() })
      this.urlEl.dataset.role = 'address'
      this.urlEl.setAttribute('aria-label', READ_ONLY_ADDRESS)
      // While she holds the tab the address is hers to type: a click (or Enter on it, or Ctrl+L) opens the field.
      this.urlEl.addEventListener('click', () => { if (this.editable()) this.startEdit() })
      this.urlEl.addEventListener('keydown', ev => { if (ev.key === 'Enter' && this.editable()) { ev.preventDefault(); this.startEdit() } })
      this.urlInput.type = 'text'
      this.urlInput.hidden = true
      this.urlInput.spellcheck = false
      this.urlInput.autocomplete = 'off'
      this.urlInput.dataset.role = 'address-input'
      this.urlInput.setAttribute('aria-label', EDIT_ADDRESS)
      this.urlInput.placeholder = EDIT_ADDRESS_HINT
      this.urlInput.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); void this.submitAddress() }
        else if (ev.key === 'Escape') {
          ev.preventDefault()
          ev.stopPropagation()
          if (this.submitting) this.submitting.left = false
          this.endEdit()
        }
      })
      this.urlInput.addEventListener('input', () => { this.refused = undefined; this.markRefused() })
      // Also when the app's window loses the keyboard: the browser blurs the field then, though it is still the active element.
      this.urlInput.addEventListener('blur', () => this.leaveField())
      this.keptBtn.type = 'button'
      this.keptBtn.hidden = true
      this.keptBtn.append(icon('pencil-simple'), el('span', 'br-web-kept-text', 'Não aberto'))
      this.keptBtn.addEventListener('click', () => this.startEdit())
      this.spinner.dataset.role = 'loading'
      this.spinner.hidden = true
      this.addrEl.append(this.infoBtn, this.urlEl, this.urlInput, this.keptBtn, this.stateEl, this.spinner)
      this.actionBar = createActionBar({
        label: 'Ações da guia', moreClass: 'br-web-more', surface: { id: 'ext:browser:bar', label: 'Navegador: ações' },
        entries: () => this.barEntries(),
        tabRows: () => (this.paneId ? ui.panes.tabMenuEntries(this.paneId) : []),
        openMenu: (x, y, opener, rows) => ui.menus.context(x, y, rows ?? wholeTabMenu(this.paneId, () => this.barEntries()), opener, barMenu('bar')),
      })
      this.actionBar.element.classList.add('br-web-actions')
      // The ⤢ lives in the pane's header (peek-header-rules.ts), like every tab's; a double click on the bar's background does the same (one click there does nothing, as before).
      this.bar.addEventListener('dblclick', ev => {
        const t = ev.target instanceof Element ? ev.target : null
        this.openQuickview({ onControl: !!t?.closest('button, input, a'), inAddress: !!t?.closest('.br-web-addr') })
      })
      this.bar.append(this.navEl, this.ownerEl, this.addrEl, this.actionBar.element)
      this.popEl.hidden = true
      this.popEl.setAttribute('role', 'dialog')
      this.popEl.setAttribute('aria-label', TAB_INFO_TITLE)
      const list = el('ul', 'br-web-pop-list')
      for (const id of Object.keys(TAB_FACTS) as TabFactId[]) {
        const f = TAB_FACTS[id]
        const li = el('li', 'br-web-pop-fact')
        li.dataset.fact = id
        li.hidden = true
        const text = el('span', 'br-web-pop-text')
        text.append(el('strong', 'br-web-pop-head', f.title), el('span', 'br-web-pop-body', f.text))
        li.append(icon(f.icon as IconName), text)
        this.popFacts.set(id, li)
        list.append(li)
      }
      this.popEl.append(el('h4', 'br-web-pop-title', TAB_INFO_TITLE), list, this.popNone)
      this.notesEl.dataset.role = 'notices'
      this.turnEl.dataset.role = 'turn'
      this.dockEl.hidden = true
      this.dockEl.append(this.turnEl)
      this.jsEl.hidden = true
      this.jsEl.dataset.role = 'page-dialog'
      this.jsEl.setAttribute('role', 'alertdialog')
      this.leftEl.dataset.role = 'left-note'
      this.leftText.readOnly = true
      this.leftText.rows = 2
      this.leftText.setAttribute('aria-label', 'Recado que não foi enviado')
      const leftBody = el('div', 'br-web-jsdlg-body')
      leftBody.append(el('strong', 'br-web-jsdlg-head', 'Este recado não foi enviado: o pedido do agente já terminou.'), this.leftText)
      const leftFoot = el('div', 'br-web-jsdlg-foot')
      const discard = el('button', 'br-web-jsdlg-btn', 'Descartar')
      discard.type = 'button'
      discard.addEventListener('click', () => { this.leftNote = ''; this.leftEl.remove() })
      leftFoot.append(discard)
      this.leftEl.append(leftBody, leftFoot)
      this.element.append(this.bar, this.notesEl, this.dockEl, this.jsEl, this.page, this.popEl)
      // The pill moves when the bar reflows (pane resized, narrow layout, phrase changed): the arrow follows it.
      this.dockRo.observe(this.bar)
      this.dockRo.observe(this.ownerEl)
      this.crashEl.dataset.role = 'crash'
      this.crashEl.hidden = true
      this.crashBtn.type = 'button'
      this.crashBtn.dataset.action = 'reopen'
      this.crashEl.append(this.crashText, this.crashBtn)
      this.page.append(this.crashEl)
      this.problemEl.dataset.role = 'problem'
      this.problemEl.hidden = true
      this.problemEl.append(this.problemTitle, this.problemText)
      this.page.append(this.problemEl)
      this.crashBtn.addEventListener('click', () => {
        const tabId = this.info?.tabId
        if (!tabId || this.reopening) return
        this.reopening = true
        this.crashBtn.disabled = true
        void ipc.invoke('reopen', tabId).then(info => { if (info && panels.get(this.paneId) === this) this.bind(info) })
          .finally(() => { this.reopening = false; this.crashBtn.disabled = false })
      })
    }

    private tabId(): string | undefined { return this.info?.tabId ?? this.saved?.tabId }

    /** The bar's actions: the tab menu, with the pins of the bar's state (bar-rules.ts). */
    /** The tab, alive and unreloaded, in the quick view's large card (the core lends the pane whole, even in view); inside the card it opens nothing. */
    private openQuickview(g: { onControl: boolean; inAddress: boolean }): void {
      if (!this.paneId || !barOpensQuickview({ ...g, inCard: this.bar.closest('.peek-pane') !== null })) return
      ui.panes.peekPane(this.paneId, { lendVisible: true })
    }

    private barEntries(): ContextMenuEntry[] { return tabMenuEntries(this.paneId, this.view().actions) }

    /** What the bar shows now, from main's control view, the pane and the agent's life (bar-rules.ts). */
    view(): TabView {
      const tabId = this.tabId()
      const owner = this.saved ? agentOf(this.saved.ownerSlotId) : undefined
      return tabView({
        ...(tabId && controls.get(tabId) ? { control: controls.get(tabId)! } : {}),
        loaded: !!this.info,
        agent: { name: agentName(this.saved?.ownerSlotId), alive: owner?.alive ?? false },
        ignored: Date.now() < this.ignoredUntil,
        popupsRefused: this.info?.popupsRefused ?? 0,
        ...(this.collapsedAsk ? { collapsedAsk: this.collapsedAsk } : {}),
        acting: this.activity() === 'agent',
        ...(this.own() ? { own: true } : {}),
      })
    }

    /** The person's note on the open request's card ('' when none). */
    askNote(): string { return this.noteEl?.value ?? '' }

    /** The person's own tab (owner PERSON_OWNER). */
    own(): boolean { return isPersonOwned(this.saved?.ownerSlotId) }

    /** She may type an address: her own tab, or an agent's she holds, once main has it. */
    editable(): boolean { return !!this.info && (this.own() || this.view().nav) }

    /** The address main is opening; `left`: she left the field with it there, so it is kept if main refuses it. */
    private submitting: { text: string; left: boolean } | undefined

    // ---- What would be lost (PaneWork), one part for each field ----

    /** The page's address as the field shows it (a file page by its path). */
    private pageAddress(): string { return addressText(this.info?.url ?? this.saved?.url ?? '') }

    /** What is kept or in the field, when it is something she typed ('' otherwise); the address main is opening counts here. */
    private fieldAddress(): string {
      const url = this.pageAddress()
      if (this.heldAddress !== undefined) return addressTyped(this.heldAddress, '', url) ? this.heldAddress : ''
      return !this.urlInput.hidden && addressTyped(this.urlInput.value, this.editBase, url) ? this.urlInput.value : ''
    }

    /** The address she typed and did not open; '' when there is none. */
    private typedAddress(): string {
      const text = this.fieldAddress()
      return text === this.submitting?.text ? '' : text
    }

    /** What is on the open request's card and no hand-back is taking. */
    private cardNote(): string {
      const text = this.askNote()
      return this.handBacks > 0 && this.sentNote && this.sentNote.askId === this.turnAsk ? textLeft(this.sentNote.text, text, 0) : text
    }

    private jsTyped(): PendingItem[] {
      const text = this.jsInput?.value ?? ''
      // The question lives in main, with the page: the answer cannot be put back in another band.
      return this.log.field('answer', text, this.jsInput && text !== this.jsBase ? 'resposta não enviada' : undefined).map(i => ({ ...i, movable: false }))
    }

    private readonly parts = sumWork(() => [
      {
        key: 'address',
        work: {
          pending: () => {
            const text = this.typedAddress()
            return this.log.field('address', text, text === '' ? undefined : 'endereço não aberto')
          },
          capture: () => new AddressDraft(this.tabId() ?? '', this.typedAddress()),
          restore: draft => {
            if (!(draft instanceof AddressDraft) || draft.tabId !== this.tabId()) return false
            if (this.heldAddress !== undefined || !this.urlInput.hidden || this.submitting !== undefined) return false
            this.heldAddress = draft.text
            this.paintKept()
            return true
          },
        },
      },
      {
        key: 'note',
        work: {
          pending: () => {
            const card = this.cardNote()
            return this.log.field('note', JSON.stringify([card, this.leftNote]), joinNotes(card, this.leftNote) === '' ? undefined : 'recado não enviado')
          },
          capture: () => new NoteDraft(this.tabId() ?? '', this.turnAsk, this.cardNote(), this.leftNote),
          restore: draft => {
            if (!(draft instanceof NoteDraft) || draft.tabId !== this.tabId()) return false
            this.paintTurn(this.view().ask)
            const note = draft.text.trim() !== '' && draft.askId === this.turnAsk ? this.noteEl : undefined
            if (note && note.value.trim() !== '') return false
            if (note) { note.value = draft.text; this.openNote?.() }
            this.keepNote(joinNotes(draft.left, note ? '' : draft.text))
            return true
          },
        },
      },
      { key: 'rest', work: { pending: () => [...this.jsTyped(), ...this.log.operations()] } },
    ])

    pending(): Pending { return this.parts.pending() }
    capture(): unknown { return this.parts.capture!() }
    restore(draft: unknown): boolean { return this.parts.restore!(draft) }

    /** The only way an open field is left: what she typed is kept, and the bar shows the page's address. */
    private leaveField(): void {
      if (this.urlInput.hidden) return
      const text = this.fieldAddress()
      const sent = this.submitting
      if (sent) sent.left = text !== '' && text === sent.text
      if (text !== '' && !sent?.left) this.heldAddress = text
      this.endEdit()
    }

    /** An open field without the keyboard (its blur may never come: a pane taken out and put back) is left. */
    private checkField(): void {
      if (document.activeElement !== this.urlInput || !document.hasFocus()) this.leaveField()
    }

    /** The mark beside the page's address: an address is kept, and why it cannot be gone back to now. */
    private paintKept(): void {
      this.keptBtn.hidden = !this.urlInput.hidden || this.typedAddress() === ''
      const editable = this.editable()
      const what = editable ? 'Clique para continuar.' : this.info ? 'A guia não está com você.' : 'A guia ainda não carregou.'
      this.keptBtn.setAttribute('aria-disabled', String(!editable))
      this.keptBtn.title = `Endereço digitado e não aberto. ${what}`
      this.keptBtn.setAttribute('aria-label', this.keptBtn.title)
    }

    private markRefused(): void {
      const refused = this.urlInput.value === this.refused?.text ? this.refused : undefined
      if (refused) this.urlInput.dataset.invalid = 'true'; else delete this.urlInput.dataset.invalid
      this.urlInput.title = refused?.why ?? ''
    }

    /** A hand-back or a decline in progress, with the note on the card (if a request is open). */
    async handingBack(id: 'give-back' | 'decline', answer: Promise<unknown>): Promise<void> {
      const end = id === 'decline' ? this.log.begin('decline', 'recusa em andamento') : this.log.begin('give-back', 'devolução em andamento')
      const sent = this.turnAsk ? { askId: this.turnAsk, text: this.askNote(), taken: false } : undefined
      if (sent) this.sentNote = sent
      this.handBacks++
      const ok = await answer.then(() => true, () => false)
      this.handBacks--
      end()
      if (this.gone || ok || !sent || this.sentNote !== sent) return
      this.sentNote = undefined
      if (sent.taken) this.keepNote(sent.text)
    }

    /** The card goes away. With the tab out of her hands, the note of a hand-back went along; while she holds it, nothing was sent. */
    private cardGone(): void {
      const text = this.askNote()
      const tabId = this.tabId()
      const sent = this.sentNote && this.sentNote.askId === this.turnAsk && tabId && controls.get(tabId)?.holder !== 'user' ? this.sentNote : undefined
      if (sent) sent.taken = true
      this.noteEl = undefined
      this.openNote = undefined
      this.keepNote(sent ? textLeft(sent.text, text, 0) : text)
    }

    /** Shows a note whose request is over apart from the card, so no other request takes it. */
    private keepNote(text: string): void {
      if (this.gone || text.trim() === '') return
      this.leftNote = joinNotes(this.leftNote, text)
      this.leftText.value = this.leftNote
      if (!this.leftEl.isConnected) this.jsEl.after(this.leftEl)
    }

    /**
     * Opens the address field, selected, with what is kept, the address being opened that she left there, or the current one
     * (empty on the blank page; a file page by its path). It is on screen only with the focus: while the keyboard is elsewhere
     * (in the page, which gives it back a moment after Ctrl+L), the field waits for it.
     */
    startEdit(): void {
      this.stopWaiting?.()
      if (this.gone || !this.editable()) return
      if (!document.hasFocus()) { this.editWhenFocused(); return }
      if (this.urlInput.hidden) {
        this.editBase = fieldText(addressText(this.info?.url ?? ''))
        this.urlInput.value = this.heldAddress ?? (this.submitting?.left ? this.submitting.text : this.editBase)
        this.urlInput.hidden = false
        this.heldAddress = undefined
        this.urlEl.hidden = true
        this.markRefused()
        this.paintKept()
      }
      this.urlInput.focus()
      this.checkField()
      if (!this.urlInput.hidden) this.urlInput.select()
    }

    /** Opens the field once, when the window gets the keyboard, unless something else took the focus meanwhile. */
    private editWhenFocused(): void {
      const active = document.activeElement
      const open = (): void => {
        this.stopWaiting?.()
        if (document.activeElement === active) this.startEdit()
      }
      this.stopWaiting = () => { window.removeEventListener('focus', open); this.stopWaiting = undefined }
      window.addEventListener('focus', open)
    }

    /**
     * An address typed elsewhere (the empty desk's box) that the bar's own check refused: it is the field's text, marked, as
     * after Enter here (kept, with its mark, while the keyboard is elsewhere).
     */
    showRejected(raw: string): void {
      this.refused = { text: raw, why: BAD_ADDRESS }
      this.startEdit()
      if (this.urlInput.hidden) {
        if (this.editable()) { this.heldAddress = raw; this.paintKept() }
        return
      }
      this.urlInput.value = raw
      this.markRefused()
      this.urlInput.select()
    }

    /** Closes the field and lets its text go (Esc, the address opened; `leaveField` keeps it first). */
    private endEdit(): void {
      if (this.urlInput.hidden) return
      this.urlInput.hidden = true // first: the blur finds it closed
      this.urlInput.blur() // in a window without the keyboard it would still be the active element
      this.urlInput.value = ''
      this.urlEl.hidden = false
      this.markRefused()
      this.paintKept()
    }

    /** Enter: main checks the address and navigates; a refused one keeps the field open, marked. */
    private async submitAddress(): Promise<void> {
      const tabId = this.tabId()
      if (!tabId || this.submitting !== undefined) return
      const sent = { text: this.urlInput.value, left: false }
      this.submitting = sent
      this.refused = undefined
      this.markRefused()
      const end = this.log.begin('go', 'abertura do endereço em andamento')
      const outcome = await ipc.invoke('go', tabId, sent.text).catch(() => 'no-tab' as const)
      this.submitting = undefined
      end()
      if (this.gone) return
      // What she typed meanwhile stays, in the field or kept; opened again, the field holds the address sent.
      if (outcome === 'ok') {
        if (this.urlInput.value === sent.text) this.endEdit()
        return
      }
      this.refused = { text: sent.text, why: outcome === 'bad-url' ? BAD_ADDRESS : '' }
      if (this.urlInput.hidden) { if (sent.left) this.heldAddress = sent.text } else this.markRefused()
      this.paintKept()
    }

    /** The address as the field reads it now (test hook). */
    addressField(): { editing: boolean; value: string; invalid: boolean; editable: boolean } {
      return { editing: !this.urlInput.hidden, value: this.urlInput.value, invalid: this.urlInput.dataset.invalid === 'true', editable: this.editable() }
    }

    init(p: GroupPanelPartInitParameters): void {
      this.paneId = p.api.id
      this.api = p.api
      this.saved = savedTabOf(p.params)
      panels.set(this.paneId, this)
      refreshPad()
      if (!this.saved) { this.paint(); return }
      this.element.dataset.tab = this.saved.tabId
      this.subs.push(p.api.onDidVisibilityChange(() => this.queueCheck()))
      this.subs.push(ui.systemDesks.onDidChangeActive(() => this.queueCheck()))
      this.subs.push(ui.panes.onDidChangeActive(() => this.queueCheck()))
      this.ro = new ResizeObserver(() => this.queueCheck())
      this.ro.observe(this.page)
      const tabId = this.saved.tabId
      void ipc.invoke('get', tabId).then(info => {
        if (panels.get(this.paneId) !== this) return
        if (info) this.bind(info)
        else { this.paint(); this.queueCheck() }
      })
    }

    /** The tab's surface is tied to the page area; the frame shows main's title and address. */
    bind(info: TabInfo): void {
      // A crashed tab lets its surface go (nothing to draw); "Reabrir" brings the tab back with a new surface.
      // A file tab with a problem has no page to draw either: the problem shows in its place.
      if (this.binding && (info.crashed || info.problem || this.boundSurface !== info.surfaceId)) { this.binding.dispose(); this.binding = undefined }
      if (!this.binding && !info.crashed && !info.problem) {
        this.boundSurface = info.surfaceId
        this.binding = ui.surfaces.attach(info.surfaceId, this.page)
        // The person's click or key on the shield (the agent has the tab): a notice answers, with the way to take it.
        this.subs.push(this.binding.onShieldInput(i => { if (i.kind === 'down' || i.kind === 'key' || i.kind === 'wheel') this.ignored() }))
      }
      this.show(info)
    }

    show(info: TabInfo): void {
      this.info = info
      const saved = savedOf(info)
      this.saved = saved
      this.api?.updateParameters({ ...saved })
      if (info.title) this.api?.setTitle(info.title)
      ui.layout.scheduleSave()
      this.paint()
    }

    private ignored(): void {
      this.ignoredUntil = Date.now() + 6000
      clearTimeout(this.ignoredTimer)
      this.ignoredTimer = setTimeout(() => this.paintControl(), 6100)
      this.paintControl()
    }

    /** The owner pill, the actions, the notices and the card, from tabView (design §12a). */
    paintControl(): void {
      const tabId = this.tabId()
      const v = tabId ? controls.get(tabId) : undefined
      // A tab not loaded yet can be paused (E12): its state waits in main and applies when it loads.
      const control = this.own() ? 'user' : this.info ? (v?.control ?? 'agent') : v?.paused ? 'paused' : undefined
      const view = this.view()
      this.element.dataset.control = control ?? ''
      this.element.dataset.attn = view.ask ? 'true' : 'false'
      this.paintOwner(view)
      this.paintNav(view.nav)
      const editable = this.editable()
      this.urlEl.dataset.editable = String(editable)
      this.urlEl.tabIndex = editable ? 0 : -1
      this.urlEl.setAttribute('aria-label', editable ? EDIT_ADDRESS : READ_ONLY_ADDRESS)
      if (editable) this.checkField(); else this.leaveField()
      this.paintKept()
      // It reads the whole tab menu now: out of view it only marks itself stale and pays when seen.
      this.actionBar.changed()
      this.paintNotices(view.notices)
      this.paintTurn(view.ask)
      this.paintPageDialog()
    }

    /** F3: the band of the page's dialog (OK, Cancelar, a prompt's field); Enter answers OK, Esc cancels. */
    paintPageDialog(): void {
      const tabId = this.tabId()
      const ask = tabId ? pageDialogs.get(tabId) : undefined
      this.jsEl.hidden = !ask
      if (!ask) {
        if (this.jsAsk) { this.jsAsk = ''; this.jsInput = undefined; this.jsEl.replaceChildren() }
        return
      }
      if (this.jsAsk === ask.id) return
      this.jsAsk = ask.id
      this.jsInput = undefined
      this.jsEl.dataset.kind = ask.kind
      const answer = (accept: boolean): void => {
        const text = this.jsInput?.value
        if (pageDialogs.get(ask.tabId)?.id === ask.id) pageDialogs.delete(ask.tabId)
        this.paintPageDialog()
        void ipc.invoke('pageDialogAnswer', ask.id, accept, text).catch(() => {}).finally(this.log.begin('answer-sent', 'resposta em andamento'))
      }
      const body = el('div', 'br-web-jsdlg-body')
      body.append(el('strong', 'br-web-jsdlg-head', pageDialogHead(ask.origin)), el('p', 'br-web-jsdlg-msg', ask.message))
      if (ask.kind === 'prompt') {
        const input = el('input', 'br-web-jsdlg-input')
        input.type = 'text'
        input.spellcheck = false
        input.autocomplete = 'off'
        input.value = this.jsBase = ask.defaultText ?? ''
        input.setAttribute('aria-label', PAGE_DIALOG_FIELD)
        this.jsInput = input
        body.append(input)
      }
      const foot = el('div', 'br-web-jsdlg-foot')
      const button = (accept: boolean, label: string): HTMLButtonElement => {
        const b = el('button', `br-web-jsdlg-btn${accept ? ' br-web-jsdlg-ok' : ''}`, label)
        b.type = 'button'
        b.dataset.action = accept ? 'ok' : 'cancel'
        b.addEventListener('click', () => answer(accept))
        return b
      }
      const ok = button(true, PAGE_DIALOG_OK)
      foot.append(...(ask.kind === 'alert' ? [] : [button(false, PAGE_DIALOG_CANCEL)]), ok)
      this.jsEl.onkeydown = ev => {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); answer(ask.kind === 'alert') }
        else if (ev.key === 'Enter' && ev.target === this.jsInput) { ev.preventDefault(); answer(true) }
      }
      this.jsEl.replaceChildren(body, foot)
      // The keyboard goes to the band only when her pane is the active one (nothing is taken from where she is typing).
      if (activeWebPane === this.paneId) (this.jsInput ?? ok).focus()
    }

    /** What the band shows now (test hook). */
    pageDialog(): { kind: string; head: string; message: string; value: string | null; buttons: string[] } | null {
      if (this.jsEl.hidden || !this.jsAsk) return null
      return {
        kind: this.jsEl.dataset.kind ?? '', head: this.jsEl.querySelector('.br-web-jsdlg-head')?.textContent ?? '',
        message: this.jsEl.querySelector('.br-web-jsdlg-msg')?.textContent ?? '', value: this.jsInput ? this.jsInput.value : null,
        buttons: [...this.jsEl.querySelectorAll<HTMLButtonElement>('.br-web-jsdlg-btn')].map(b => b.textContent ?? ''),
      }
    }

    /** Answers the band the way she would: types the prompt's text, then clicks OK or Cancelar (test hook). */
    answerPageDialog(accept: boolean, text?: string): boolean {
      if (this.jsEl.hidden) return false
      if (text !== undefined && this.jsInput) this.jsInput.value = text
      this.jsEl.querySelector<HTMLButtonElement>(`.br-web-jsdlg-btn[data-action="${accept ? 'ok' : 'cancel'}"]`)?.click()
      return true
    }

    /** Redraws the owner's pair only when what it shows changed (the pill repaints on every state change of the tab). */
    private paintOwnerId(ident: Identity | undefined): void {
      const m = ident?.mark
      const key = ident ? `${ident.type}|${ident.kind}|${m!.type === 'emblem' ? `e${m!.emblem.name}${m!.emblem.color}${m!.emblem.icon}` : `l${m!.letter}${m!.hue}`}` : ''
      if (key === this.ownerIdKey) return
      this.ownerIdKey = key
      if (ident) this.ownerId.replaceChildren(identityMark(ident)); else this.ownerId.replaceChildren()
    }

    /** The pill: the owner's colour and name, and what goes on, in one phrase; a click goes to the agent (or toggles the card). */
    private paintOwner(view: TabView): void {
      const slotId = this.saved?.ownerSlotId
      const agent = slotId ? agentOf(slotId) : undefined
      const c = ownerChip(agent)
      this.ownerEl.hidden = !slotId
      this.ownerEl.dataset.tone = view.owner.tone
      this.ownerEl.dataset.chip = slotId ? c.text : ''
      this.ownerEl.dataset.ended = c.ended ? 'true' : 'false'
      this.ownerEl.dataset.person = this.own() ? 'true' : 'false'
      this.ownerEl.dataset.being = isBeingOwned(slotId) ? 'true' : 'false'
      this.ownerEl.style.setProperty('--br-hue', String(slotId ? ownerHue(slotId) : 0))
      const toggle = view.owner.toggle
      this.ownerEl.title = toggle ? toggle.title : this.own() ? PERSON_TITLE : agent && !isBeingOwned(slotId) ? `Ver o agente: ${agent.name}` : ''
      if (toggle) this.ownerEl.setAttribute('aria-expanded', String(!view.ask?.collapsed)); else this.ownerEl.removeAttribute('aria-expanded')
      this.paintOwnerId(this.own() ? undefined : ownerIdentity(slotId))
      this.ownerText.textContent = view.owner.text
      this.ownerShort.textContent = view.owner.short
      this.ownerLive.hidden = !view.owner.live
      this.ownerToggle.hidden = !toggle
      this.ownerToggle.replaceChildren(toggle?.mark ?? '', ...(toggle?.word ? [el('span', 'br-web-owner-word', ` ${toggle.word}`)] : []))
    }

    /** Collapses the open request's card (it disappears) or brings it back. */
    private toggleTurn(): void {
      this.collapsedAsk = this.collapsedAsk === this.turnAsk ? undefined : this.turnAsk
      this.paintControl()
    }

    private paintNotices(notices: TabNotice[]): void {
      const sig = JSON.stringify(notices)
      if (sig === this.notesDrawn) return
      this.notesDrawn = sig
      this.notesEl.replaceChildren(...notices.map(n => {
        const line = el('div', 'br-web-note')
        line.dataset.kind = n.kind
        line.append(icon('info'), el('span', 'br-web-note-text', n.text))
        if (n.action) {
          const b = el('button', 'br-web-note-act', n.action.label)
          b.type = 'button'
          b.dataset.action = n.action.id
          const id = n.action.id
          b.addEventListener('click', () => { const t = this.tabId(); if (t) void runTabAction(id, t) })
          line.append(b)
        }
        return line
      }))
      this.notesEl.hidden = notices.length === 0
    }

    /**
     * The "Sua vez" card, in the flow between the bar and the page (the page area shrinks; nothing covers the page). Built once
     * per request, so her note survives repaints; collapsed, it disappears entirely (kept, with the note) and the pill brings it back.
     */
    private paintTurn(ask: AskCard | undefined): void {
      this.dockEl.hidden = !ask || ask.collapsed
      if (!ask) {
        if (this.turnAsk) { this.cardGone(); this.turnAsk = ''; this.turnEl.replaceChildren() }
        return
      }
      if (this.turnAsk !== ask.id) {
        if (this.turnAsk) this.cardGone()
        this.turnAsk = ask.id
        const head = el('header', 'br-web-turn-head')
        const toggle = el('button', 'br-web-turn-toggle')
        toggle.type = 'button'
        toggle.dataset.action = 'toggle'
        toggle.textContent = ask.collapse
        toggle.addEventListener('click', () => this.toggleTurn())
        head.append(el('span', 'br-web-turn-tag', ask.tag), el('h3', 'br-web-turn-title', ask.title), toggle)
        const body = el('div', 'br-web-turn-body')
        const quote = el('blockquote', 'br-web-turn-msg', ask.message)
        // The note box stays closed: writing to the agent is secondary, opened by the footer's discreet link.
        const say = el('label', 'br-web-turn-say')
        say.hidden = true
        const note = el('textarea', 'br-web-turn-note')
        note.rows = 2
        note.maxLength = ASK_NOTE_MAX
        note.placeholder = ask.placeholder
        this.noteEl = note
        say.append(el('span', 'br-web-turn-say-text', ask.say), note)
        const write = el('button', 'br-web-turn-write', ask.write)
        write.type = 'button'
        write.dataset.action = 'write'
        const openNote = (): void => { say.hidden = false; write.hidden = true }
        this.openNote = openNote
        write.addEventListener('click', () => { openNote(); note.focus() })
        const foot = el('footer', 'br-web-turn-foot')
        const button = (id: 'decline' | 'give-back', label: string): HTMLButtonElement => {
          const b = el('button', `br-web-turn-btn${id === 'give-back' ? ' br-web-turn-done' : ''}`, label)
          b.type = 'button'
          b.dataset.action = id
          b.addEventListener('click', () => { const t = this.tabId(); if (t) void runTabAction(id, t) })
          return b
        }
        foot.append(write, button('decline', ask.decline), button('give-back', ask.done))
        body.append(quote, el('p', 'br-web-turn-hint', ask.hint), say, foot)
        this.turnEl.replaceChildren(head, body)
      }
      this.turnEl.dataset.collapsed = ask.collapsed ? 'true' : 'false'
      if (!ask.collapsed) this.placeTip()
    }

    /** The card's arrow sits under the owner pill: its offset from the card's left edge, kept inside the card. */
    private placeTip(): void {
      if (this.dockEl.hidden) return
      const pill = this.ownerEl.getBoundingClientRect()
      const card = this.turnEl.getBoundingClientRect()
      if (card.width === 0) return
      const tip = Math.min(Math.max(16, pill.left - card.left + 24), Math.max(16, card.width - 28))
      this.turnEl.style.setProperty('--br-tip', `${Math.round(tip)}px`)
    }

    /** Opens or closes the ⓘ popover. It lies over the page area, so the surfaces freeze while it is open (the person opened it). */
    private togglePop(open = this.popEl.hidden): void {
      if (open === !this.popEl.hidden) return
      if (!open && this.popHosted) { this.popHosted.close(); return }
      this.popEl.hidden = !open
      this.infoBtn.setAttribute('aria-expanded', String(open))
      if (!open) {
        this.popOff?.(); this.popOff = undefined
        this.popHold?.dispose(); this.popHold = undefined
        return
      }
      this.popHold = ui.surfaces.freezeWhile('browser-tab-info')
      this.popHosted = hostPopup(this.popEl, { title: TAB_INFO_TITLE, key: 'browser-info', opener: this.infoBtn, closed: () => { this.popHosted = undefined; this.togglePop(false) } })
      if (this.popHosted) return
      const r = this.infoBtn.getBoundingClientRect()
      const host = this.element.getBoundingClientRect()
      this.popEl.style.left = `${Math.max(4, r.left - host.left)}px`
      this.popEl.style.top = `${r.bottom - host.top + 4}px`
      const down = (ev: PointerEvent): void => { if (!this.popEl.contains(ev.target as Node) && !this.infoBtn.contains(ev.target as Node)) this.togglePop(false) }
      const key = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') { this.togglePop(false); this.infoBtn.focus() } }
      document.addEventListener('pointerdown', down, true)
      document.addEventListener('keydown', key, true)
      this.popOff = () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true) }
    }

    private paint(): void {
      this.paintControl()
      const s = this.saved
      // A file page shows its path, never its internal address.
      const url = addressText(this.info?.url ?? s?.url ?? '')
      this.urlEl.textContent = displayUrl(url)
      this.urlEl.title = url.length <= 2048 && !/^data:/i.test(url) ? url : ''
      const crash = this.info?.crashed
      this.crashEl.hidden = !crash
      this.crashText.textContent = crash === 'suspect' ? CRASH_PAUSED : crash === 'browser' ? CRASH_BROWSER : crash === 'unresponsive' ? CRASH_HUNG : crash ? CRASH_GONE : ''
      const problem = crash ? undefined : this.info?.problem
      this.problemEl.hidden = !problem
      this.problemTitle.textContent = problem?.title ?? ''
      this.problemText.textContent = problem?.text ?? ''
      const state = crash ? 'crashed' : problem ? 'problem' : this.info ? (this.info.loading ? 'loading' : 'live') : s?.url ? 'not-loaded' : 'no-address'
      this.element.dataset.state = state
      this.stateEl.textContent = state === 'loading' ? LOADING : state === 'not-loaded' ? NOT_LOADED : state === 'no-address' ? CRED_NOT_KEPT : ''
      this.spinner.hidden = state !== 'loading'
      this.paintFacts()
      ui.panes.refreshTab(this.paneId)
      refreshPad()
    }

    /** The navigation as menu rows: the bar shows their pins. */
    private navEntries(): ContextMenuEntry[] {
      const go = (action: 'back' | 'forward' | 'reload'): void => { const id = this.info?.tabId; if (id) void ipc.invoke(action, id) }
      return [
        { id: 'browser.nav-back', icon: 'arrow-left', label: BACK, pin: 'icon', disabled: !this.navState.back, run: () => go('back') },
        { id: 'browser.nav-forward', icon: 'arrow-right', label: FORWARD, pin: 'icon', disabled: !this.navState.forward, run: () => go('forward') },
        { id: 'browser.nav-reload', icon: 'arrow-clockwise', label: RELOAD, pin: 'icon', disabled: !this.navState.reload, run: () => go('reload') },
      ]
    }

    /** History and reload answer only while the person holds the tab (U16). */
    private paintNav(on: boolean): void {
      const next = { back: !!(on && this.info?.canGoBack), forward: !!(on && this.info?.canGoForward), reload: on }
      const key = `${next.back}|${next.forward}|${next.reload}`
      if (key === this.navKey) return
      this.navKey = key
      this.navState = next
      this.navBar.refresh()
    }

    /** The facts behind the ⓘ, and its dot while any of them applies. */
    paintFacts(): void {
      const facts = tabFacts({
        cookies: this.info?.cookies ?? 0, persistentLogins, debug: debugOn(ui.settings), addressLost: this.element.dataset.state === 'no-address',
      })
      for (const [id, li] of this.popFacts) li.hidden = !facts.includes(id)
      this.popNone.hidden = facts.length > 0
      this.infoBtn.dataset.flag = facts.length > 0 ? 'true' : 'false'
    }

    repaintOwner(): void { this.paintControl() }

    /** What the pad knows of this tab. */
    padTab(): PadTab | undefined {
      const s = this.saved
      if (!s) return undefined
      const v = controls.get(s.tabId)
      return {
        tabId: s.tabId, ownerSlotId: s.ownerSlotId, title: this.info?.title || s.title, url: this.info?.url ?? s.url ?? '',
        control: isPersonOwned(s.ownerSlotId) ? 'user' : this.info ? (v?.control ?? 'agent') : v?.paused ? 'paused' : 'agent', asking: !!v?.ask, expired: !!v?.askExpired && v.holder === 'user',
        ...(v?.ask ? { ask: { kind: v.ask.kind, message: v.ask.message } } : {}),
        ...(ui.panes.describe(this.paneId)?.place !== undefined ? { place: ui.panes.describe(this.paneId)!.place! } : {}),
      }
    }

    favicon(): string | undefined { return this.info?.favicon }

    /** Main has the tab (a pane back from layout.json has none until it is shown). */
    loaded(): boolean { return !!this.info }

    /** What the tab's dot says: the page loads, the agent just acted, or nothing. */
    activity(): 'loading' | 'agent' | 'idle' {
      if (this.info?.loading) return 'loading'
      return Date.now() - this.actedAt < ACTIVE_MS ? 'agent' : 'idle'
    }

    acted(): void {
      this.actedAt = Date.now()
      this.paintLive()
      ui.panes.refreshTab(this.paneId)
      setTimeout(() => { ui.panes.refreshTab(this.paneId); this.paintLive() }, ACTIVE_MS + 50)
    }

    /** The pill's live dot follows the agent's last command without redrawing the rest of the bar. */
    private paintLive(): void { this.ownerLive.hidden = !this.view().owner.live }

    /** The letterbox: what main reports of the fitted page (the bands are the page area's own background). */
    letterbox(): { host: { width: number; height: number }; effective: { x: number; y: number; width: number; height: number } | undefined; scale: number; visibility: string } | undefined {
      const st = this.binding?.state()
      if (!st) return undefined
      const r = this.page.getBoundingClientRect()
      return { host: { width: r.width, height: r.height }, effective: st.effective, scale: st.scale, visibility: st.visibility }
    }

    /** A pane back from layout.json loads when it is on screen (the person showed it). */
    private queueCheck(): void {
      this.checkField()
      if (this.checkQueued || this.info || this.restoring) return
      this.checkQueued = true
      setTimeout(() => {
        this.checkQueued = false
        if (this.info || this.restoring || !this.saved?.url || panels.get(this.paneId) !== this) return
        if (!hostVisible(factsOf(this.page))) return
        this.restoring = true
        void ipc.invoke('restore', this.saved).then(info => { if (info && panels.get(this.paneId) === this) this.bind(info) }).finally(() => { this.restoring = false })
      }, 0)
    }

    closed(): void { this.binding?.dispose(); this.binding = undefined; clearTimeout(this.ignoredTimer); this.togglePop(false) }

    dispose(): void {
      this.gone = true
      this.stopWaiting?.()
      this.togglePop(false)
      this.actionBar.dispose()
      this.navBar.dispose()
      this.binding?.dispose()
      this.ro?.disconnect()
      this.dockRo.disconnect()
      for (const s of this.subs) s.dispose()
      if (panels.get(this.paneId) === this) { panels.delete(this.paneId); refreshPad() }
      // The person closed the pane (a move re-creates it at once under the same id): closing the pane closes the tab.
      // A pane back from layout.json and never loaded closes too: its saved address goes with it, for the closed history.
      const tabId = this.info?.tabId ?? this.saved?.tabId
      const saved = this.saved
      const paneId = this.paneId
      if (tabId) setTimeout(() => { if (!unloading && !ui.panes.find(paneId)) void ipc.invoke('close', tabId, 'user', saved) }, 0)
    }
  }

  /** The tab of a pane, as data (renderer/web-tab.ts); the core draws it. */
  const tabSpec = webTab({
    pageOf: paneId => {
      const p = panels.get(paneId)
      if (!p) return undefined
      const s = p.saved
      const t = p.padTab()
      return { tabId: s?.tabId, ownerSlotId: s?.ownerSlotId, title: t?.title, url: t?.url, favicon: p.favicon(), activity: p.activity() }
    },
    agentOf,
    engineOf: slotId => ui.agents.get(slotId)?.kind ?? '',
    shotAt: tabId => browserEmbeds.shotAt(tabId),
    closeTab: tabId => { void runTabAction('close', tabId) },
    closePane: paneId => ui.panes.close(paneId),
  })
  /** An agent's name, life, engine or emblem changed: any tab may be its. */
  const refreshTabs = (): void => { for (const id of panels.keys()) ui.panes.refreshTab(id) }

  /** A new tab: a pane in the Browser desk, behind, next to its owner's tabs (each agent's tabs together, in order of arrival). */
  /** The pane a link's "Abrir ao lado" was clicked in, until the person's tab it asked for is drawn. */
  let sideOrigin: string | undefined
  /** How the tab goes next to `sideOrigin`: split to its right ("Abrir ao lado"), or a tab in its group ("Abrir em guia", in this desk). */
  let sidePlacement: 'right' | 'within' = 'right'
  /** The pane id of a tab asked for on a given desk -> that desk, until main answered. */
  const wantDesk = new Map<string, string>()
  /** Those of them that are born as their desk's tab in front (a followed link). */
  const wantFront = new Set<string>()
  const openTab = (info: TabInfo): void => {
    const paneId = paneIdOf(info.tabId)
    if (ui.panes.find(paneId)) return
    // The agent's new tab of a give: in her tab's place (its desk, its group, next to it); brought in front by `giveTab` once main answered (its shield is up).
    const swap = replacing.get(paneId)
    const old = swap ? ui.panes.find(swap) : undefined
    if (swap && old) {
      const options = { id: paneId, component: WEB_COMPONENT, tabComponent: WEB_TAB, title: info.title || 'Guia', params: { ...savedOf(info) } }
      if (ui.panes.describe(old.id)?.place === DESK_TITLE) ui.systemDesks.addPane(DESK_ID, options, { reference: old.id, index: old.group.panels.indexOf(old) + 1 })
      else {
        // Opening a pane outside the Browser desk brings it in front: hers goes back in front until the give is answered.
        ui.panes.open(options, { target: { level: 'pane', placement: 'within' } as Target, reference: old.id })
        ui.panes.reveal(old.id)
      }
      return
    }
    // Asked for a given desk (the Regency's "+ Novo"): drawn there, behind, the person where she is.
    const wanted = wantDesk.get(paneId)
    if (wanted) {
      ui.panes.openOnDesk({ id: paneId, component: WEB_COMPONENT, tabComponent: WEB_TAB, title: info.title || 'Guia', params: { ...savedOf(info) } }, wanted, wantFront.has(paneId) ? { front: true } : undefined)
      return
    }
    // "Abrir ao lado" of a link: the person's new tab goes beside the pane the link was clicked in, not to the Browser desk.
    const beside = isPersonOwned(info.ownerSlotId) ? sideOrigin : undefined
    if (beside && ui.panes.find(beside)) {
      sideOrigin = undefined
      ui.panes.open({
        id: paneId, component: WEB_COMPONENT, tabComponent: WEB_TAB, title: info.title || 'Guia', params: { ...savedOf(info) },
      }, { target: { level: 'pane', placement: sidePlacement } as Target, reference: beside })
      return
    }
    // An agent's tab is born where the daemon places that agent's panes (its own desk), else in the Browser desk.
    if (info.ownerSlotId && !isPersonOwned(info.ownerSlotId)) { arrivingTab(info, info.ownerSlotId); return }
    inBrowserDesk(info)
  }

  /** A tab in the Browser desk, behind, next to its owner's tabs (each agent's tabs together, in order of arrival). */
  const inBrowserDesk = (info: TabInfo): void => {
    const inDesk = [...panels.keys()].map(id => ui.panes.find(id)).filter((p): p is IDockviewPanel => !!p && ui.panes.describe(p.id)?.place === DESK_TITLE)
    const home = inDesk.find(p => ownerOfPanel(p) === info.ownerSlotId) ?? inDesk[0]
    const group = home?.group.panels
    const where = group && group.length > 0 ? { reference: group[0]!.id, index: insertIndex(group.map(ownerOfPanel), info.ownerSlotId) } : undefined
    ui.systemDesks.addPane(DESK_ID, {
      id: paneIdOf(info.tabId), component: WEB_COMPONENT, tabComponent: WEB_TAB, title: info.title || 'Guia', params: { ...savedOf(info) },
    }, where)
  }

  /** The tabs of agents waiting for the daemon's answer: pane id -> the latest word about the tab (an update meanwhile is kept); `closed` drops it. */
  const arriving = new Map<string, TabInfo>()
  const arrivingTab = (info: TabInfo, owner: string): void => {
    const id = paneIdOf(info.tabId)
    const waiting = arriving.has(id)
    arriving.set(id, info)
    if (waiting) return
    void ui.desks.placeForAgent(owner).then(answer => {
      const latest = arriving.get(id)
      arriving.delete(id)
      if (!latest || ui.panes.find(id)) return // closed meanwhile, or drawn by another way
      const deskId = browserTabDesk(answer, ui.desks.list().map(d => d.id))
      if (!deskId || !openOnAgentDesk(latest, owner, deskId)) inBrowserDesk(latest)
    })
  }
  /** The tab behind in the agent's desk, beside that agent's tabs already there; false when the desk refused. */
  const openOnAgentDesk = (info: TabInfo, owner: string, deskId: string): boolean => {
    const groups = new Map<string, TabGroup>()
    for (const pid of panels.keys()) {
      const p = ui.panes.find(pid)
      if (!p || ui.panes.deskOf(pid) !== deskId) continue
      groups.set(p.group.id, { ids: p.group.panels.map(x => x.id), owners: p.group.panels.map(ownerOfPanel) })
    }
    const where = tabPlaceBesideOwner([...groups.values()], owner)
    const options = { id: paneIdOf(info.tabId), component: WEB_COMPONENT, tabComponent: WEB_TAB, title: info.title || 'Guia', params: { ...savedOf(info) } }
    if (!ui.panes.openOnDesk(options, deskId, where)) return false
    ui.desks.agentOpened(owner, deskId)
    return true
  }

  /** The tab's pane to the front once it is drawn and bound, then `then`. */
  const frontOnceDrawn = (paneId: string, then?: (p: Panel) => void, tries = 60): void => {
    const p = panels.get(paneId)
    if (p && p.loaded() && ui.panes.find(paneId)) { ui.panes.reveal(paneId); then?.(p) }
    else if (tries > 0) setTimeout(() => frontOnceDrawn(paneId, then, tries - 1), 50)
  }
  /**
   * A tab of the person's own (the palette's "Navegador: nova guia", the pad's "+", Ctrl+T in the Browser desk): main opens it,
   * the tab event draws its pane, and here it comes to the front with the address field in focus.
   */
  const newTab = async (url?: string, then?: (p: Panel) => void): Promise<string | undefined> => {
    const info = await ipc.invoke('openForPerson', url).catch(() => null)
    sideOrigin = undefined
    if (!info) return undefined
    frontOnceDrawn(paneIdOf(info.tabId), p => { if (then) then(p); else if (!url) p.startEdit() })
    return info.tabId
  }
  /**
   * The chooser's pick: her tab as a tab of the chooser's place (`reference`, the empty pane), the same way a link's "Abrir em
   * guia" does; with no place, in the Browser desk. Answers once the pane is drawn, so the core can take the empty pane away.
   */
  const openForChooser = async (url: string | undefined, place: { reference?: string }): Promise<{ placed: true } | { done: true } | { error: string }> => {
    if (place.reference) { sideOrigin = place.reference; sidePlacement = 'within' }
    const tabId = await newTab(url, url ? () => {} : p => p.startEdit())
    if (!tabId) return { error: url ? `Não deu para abrir “${url}”: só endereços http e https.` : 'O navegador não abriu a guia.' }
    if (!place.reference) return { done: true }
    for (let tries = 60; tries > 0 && !ui.panes.find(paneIdOf(tabId)); tries--) await new Promise(r => setTimeout(r, 50))
    return ui.panes.find(paneIdOf(tabId)) ? { placed: true } : { error: 'O navegador não abriu a guia.' }
  }
  /** The Browser desk's empty state: the same blank tab as the "+", then the same `go` as the address bar for what was typed. */
  const openFromEmptyDesk = async (text: string): Promise<EmptyDeskResult> => {
    const typed = text.trim() !== ''
    const r = await submitFromEmptyDesk(text, {
      // Typed text: no bar editing on the new tab (the go decides); an empty box: the blank tab with its field open, as the "+".
      openBlank: () => newTab(undefined, typed ? () => {} : p => p.startEdit()),
      // A process that answered nothing (it went away between the two calls) is a tab that closed.
      go: (tabId, raw) => ipc.invoke('go', tabId, raw).then(o => o ?? 'no-tab' as const, () => 'no-tab' as const),
    })
    // A refused address stays in the new tab's field, marked, as after Enter in the bar.
    if (r.kind === 'went' && r.outcome === 'bad-url') {
      const paneId = paneIdOf(r.tabId)
      const show = (tries: number): void => {
        const p = panels.get(paneId)
        if (p && p.loaded()) p.showRejected(text)
        else if (tries > 0) setTimeout(() => show(tries - 1), 50)
      }
      show(60)
    }
    return r
  }
  /** The desk is still settling when the box first shows (focus is refused for a moment): try again every 100 ms, up to 10 s, until the field has it. */
  const takeKeyboard = (field: HTMLInputElement, tries: number): void => {
    if (!field.isConnected) return
    field.focus({ preventScroll: true })
    if (document.activeElement !== field && tries > 0) setTimeout(() => takeKeyboard(field, tries - 1), 100)
  }
  const drawEmptyDesk = (): HTMLElement => {
    const box = el('div', 'br-empty-desk')
    box.dataset.role = 'empty-desk'
    const title = el('h2', 'br-empty-desk-title', EMPTY_DESK_TITLE)
    const sub = el('p', 'br-empty-desk-sub', EMPTY_DESK_SUBTITLE)
    const bar = el('div', 'br-empty-desk-bar')
    const make = el('button', 'br-empty-desk-new', EMPTY_DESK_NEW_TAB)
    make.type = 'button'
    make.dataset.action = 'new-tab'
    make.addEventListener('click', () => { void newTab() })
    const field = el('input', 'br-empty-desk-address')
    field.type = 'text'
    field.spellcheck = false
    field.autocomplete = 'off'
    field.placeholder = EMPTY_DESK_ADDRESS_HINT
    field.setAttribute('aria-label', EMPTY_DESK_ADDRESS_LABEL)
    field.dataset.role = 'empty-desk-address'
    const note = el('p', 'br-empty-desk-note')
    note.hidden = true
    note.setAttribute('role', 'alert')
    // The text stays in the box when it did not open, with the reason under it: a path that goes nowhere is never silent.
    const submit = async (): Promise<void> => {
      note.hidden = true
      delete bar.dataset.invalid
      const said = emptyDeskNote(await openFromEmptyDesk(field.value))
      if (said && field.isConnected) { note.textContent = said; note.hidden = false; bar.dataset.invalid = 'true' }
    }
    field.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); void submit() } })
    const send = el('button', 'br-empty-desk-send')
    send.type = 'button'
    send.dataset.action = 'open-address'
    send.title = EMPTY_DESK_SUBMIT
    send.setAttribute('aria-label', EMPTY_DESK_SUBMIT)
    send.append(icon('arrow-right'))
    send.addEventListener('click', () => { void submit() })
    bar.append(field, send)
    box.append(title, sub, bar, note, make)
    // The box takes the keyboard each time it comes on screen: drawn and shown, or hidden with its desk and shown again.
    let shown = false
    const watch = new ResizeObserver(() => {
      if (!box.isConnected) { watch.disconnect(); return }
      const now = box.offsetParent !== null
      if (now && !shown) takeKeyboard(field, 100)
      shown = now
    })
    watch.observe(box)
    return box
  }
  const newTabId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
  /** A tab drawn: on its desk, or not (the desk does not exist: the tab main opened is closed, no orphan). */
  const settleOnDesk = async (tabId: string): Promise<NewTabOutcome> => {
    if (ui.panes.find(paneIdOf(tabId))) return { ok: true, tabId }
    await ipc.invoke('close', tabId, 'cleanup').catch(() => {})
    return { ok: false, why: 'no-desk' }
  }
  /**
   * The Regency's gestures: a tab on `deskId` with no desk switch, no reveal and no keyboard move. Hers (the address optional), or
   * born an agent's (main raises its shield before anything navigates; refused or failed, nothing is left open).
   */
  const newTabOnDesk = async (url: string | undefined, deskId: string, front = false): Promise<NewTabOutcome> => {
    const tabId = newTabId()
    wantDesk.set(paneIdOf(tabId), deskId)
    if (front) wantFront.add(paneIdOf(tabId))
    try {
      const info = await ipc.invoke('openForPerson', url, tabId).catch(() => null)
      if (!info) return { ok: false, why: 'failed' }
      return await settleOnDesk(info.tabId)
    } finally { wantDesk.delete(paneIdOf(tabId)); wantFront.delete(paneIdOf(tabId)) }
  }
  const hasDesk = (id: string): boolean => id === DESK_ID || ui.desks.list().some(d => d.id === id)
  /** The person's tab an agent asked for: on `desk`, behind, or in front of her in the Browser desk. */
  const openAsked = async (url: string, desk: string | undefined): Promise<OpenedTab> => {
    const tabId = newTabId()
    const paneId = paneIdOf(tabId)
    if (desk === undefined) sideOrigin = undefined
    else wantDesk.set(paneId, desk)
    try {
      // Main answers null when it refused; no answer at all is a browser that is not running.
      const info = await ipc.invoke('openForPerson', url, tabId).catch(() => undefined)
      if (info === undefined) return { why: 'off' }
      if (info === null) {
        const open = await ipc.invoke('list').catch(() => [])
        return { why: open.filter(t => isPersonOwned(t.ownerSlotId)).length >= TABS_PER_OWNER ? 'full' : 'failed' }
      }
      for (let tries = 20; tries > 0 && !ui.panes.find(paneId); tries--) await new Promise(r => setTimeout(r, 50))
      const settled = await settleOnDesk(tabId)
      if (!settled.ok) return { why: 'no-desk' }
      if (desk === undefined) frontOnceDrawn(paneId)
      return { tab: tabId, pane: paneId }
    } finally { wantDesk.delete(paneId) }
  }
  /** A being's file, in a tab of its own behind on `desk`. */
  const openFile: OpenFileDeps['open'] = async ({ id, name, reach }, path, desk) => {
    const tabId = newTabId()
    const paneId = paneIdOf(tabId)
    beingNames.set(id, name)
    wantDesk.set(paneId, desk)
    try {
      const outcome = await ipc.invoke('openFile', id, tabId, path, reach).catch(() => undefined)
      if (outcome === undefined) return { why: 'off' }
      if (outcome !== 'ok') return { why: outcome }
      for (let tries = 20; tries > 0 && !ui.panes.find(paneId); tries--) await new Promise(r => setTimeout(r, 50))
      return (await settleOnDesk(tabId)).ok ? { tab: tabId, pane: paneId } : { why: 'no-desk' }
    } finally { wantDesk.delete(paneId) }
  }
  const newTabForAgent = async (slotId: string, deskId: string): Promise<NewTabOutcome> => {
    const tabId = newTabId()
    wantDesk.set(paneIdOf(tabId), deskId)
    try {
      const outcome = await ipc.invoke('openForAgent', slotId, tabId).catch(() => 'failed' as const)
      if (outcome !== 'ok') return { ok: false, why: outcome }
      return await settleOnDesk(tabId)
    } finally { wantDesk.delete(paneIdOf(tabId)) }
  }
  /** The active pane when it is a tab's (Ctrl+L focuses its address). */
  let activeWebPane: string | undefined
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.defaultPrevented || !ev.ctrlKey || ev.shiftKey || ev.altKey || ev.metaKey || ev.repeat) return
    const key = ev.key.toLowerCase()
    if (key === 't' && ui.systemDesks.isActive(DESK_ID)) { ev.preventDefault(); void newTab() }
    else if (key === 'l') {
      const p = activeWebPane ? panels.get(activeWebPane) : undefined
      if (p?.editable()) { ev.preventDefault(); p.startEdit() }
    }
  }
  document.addEventListener('keydown', onKey)

  /** The sticky seals of the tabs whose agent asks for help (the agent's pane and the tab's pane), until handed back. */
  const seals = new Map<string, AttentionHandle[]>()
  const sealText = (v: ControlView, owner: string | undefined): string => {
    let host = ''
    try { const url = panels.get(paneIdOf(v.tabId))?.saved?.url; host = url ? new URL(url).host : '' } catch { /* no address */ }
    return helpLine(agentName(owner), host, v.ask)
  }
  /** When each pending help request was first seen: the pill and the pad's icon lead to the oldest. */
  const askedAt = new Map<string, number>()
  const syncSeals = (v: ControlView): void => {
    if (v.holder === 'user' && (v.ask || v.askExpired)) { if (!askedAt.has(v.tabId)) askedAt.set(v.tabId, Date.now()) } else askedAt.delete(v.tabId)
    const owner = panels.get(paneIdOf(v.tabId))?.saved?.ownerSlotId
    const wanted = v.holder === 'user' && (!!v.ask || !!v.askExpired)
    const have = seals.get(v.tabId)
    if (!wanted) {
      if (have) { for (const h of have) h.resolve(); seals.delete(v.tabId) }
    } else {
      const message = sealText(v, owner)
      if (have) for (const h of have) h.update({ message })
      else {
        const handles: AttentionHandle[] = []
        // The agent's pane may be gone (the agent closed): the tab's own seal and the badges still carry the request.
        const raise = (o: { slotId?: string; paneId?: string }): void => { try { handles.push(ui.attention.raise({ ...o, message, sticky: true })) } catch { /* no such pane */ } }
        if (owner) raise({ slotId: owner })
        if (ui.panes.find(paneIdOf(v.tabId))) raise({ paneId: paneIdOf(v.tabId) })
        for (const h of handles) h.onDidActivate(() => ui.panes.reveal(paneIdOf(v.tabId)))
        seals.set(v.tabId, handles)
      }
    }
    const waiting = [...controls.values()].filter(c => c.holder === 'user' && (c.ask || c.askExpired))
    const inDesk = (c: ControlView): boolean => paneInBrowserDesk(ui.panes.deskOf, paneIdOf(c.tabId))
    const badge = waiting.length ? { count: pillBadgeCount(waiting.map(c => ({ paneInBrowserDesk: inDesk(c) }))), attention: true, tooltip: sealText(waiting[0]!, panels.get(paneIdOf(waiting[0]!.tabId))?.saved?.ownerSlotId) } : undefined
    ui.systemDesks.setBadge(DESK_ID, badge)
    refreshPad()
  }
  /** Takes the person to the tab that has waited longest for her help; false when no request is pending. */
  const goToOldestAsk = (): boolean => {
    const tabId = oldestAsking([...askedAt].map(([id, at]) => ({ tabId: id, at })))
    if (!tabId || !ui.panes.find(paneIdOf(tabId))) return false
    ui.panes.reveal(paneIdOf(tabId))
    return true
  }
  /**
   * Taking the tab maximizes its pane and handing it back restores the earlier size (design §6.1). Only a take by the person
   * ("Assumir") does it: a help request does not rearrange her screen. Only what we maximized is restored.
   */
  const followMaximize = (v: ControlView): void => {
    const p = panels.get(paneIdOf(v.tabId))
    const panel = p ? ui.panes.find(paneIdOf(v.tabId)) : undefined
    if (!p || !panel) return
    if (v.holder === 'user' && v.why === 'taken') {
      if (!panel.api.isMaximized()) { panel.api.maximize(); p.maximizedByTake = true }
    } else if (v.holder === 'agent' && p.maximizedByTake) {
      p.maximizedByTake = false
      if (panel.api.isMaximized()) panel.api.exitMaximized()
    }
  }
  const onControl = (v: ControlView): void => {
    controls.set(v.tabId, v)
    panels.get(paneIdOf(v.tabId))?.paintControl()
    followMaximize(v)
    syncSeals(v)
  }
  void ipc.invoke('agents').then(list => {
    for (const a of list) slots.set(a.slotId, a)
    slotsKnown = true
    for (const p of panels.values()) p.repaintOwner()
    refreshTabs(); relabelPads()
  }).catch(() => {})
  void ipc.invoke('controls').then(list => { for (const v of list) onControl(v) }).catch(() => {})

  // The questions main puts to the person (the local network, E4; an upload, E13): one dialog at a time, in arrival order. Every
  // one is the core's modal dialog, which freezes the surfaces while it is open (design §2.3).
  interface Question { id: string; situation: string; spec: DialogSpec; answer(choice: string): Promise<unknown> }
  const asks: Question[] = []
  let asking: Question | undefined
  const nextAsk = (): void => {
    if (asking !== undefined) return
    const q = asks.shift()
    if (!q) return
    asking = q
    void ui.dialogs.ask(q.spec).then(a => a.choice, () => 'deny')
      .then(choice => q.answer(choice))
      .catch(() => {})
      .finally(() => { asking = undefined; nextAsk() })
  }
  const enqueueQuestion = (q: Question): void => {
    if (q.id === asking?.id || asks.some(a => a.id === q.id)) return
    asks.push(q)
    nextAsk()
  }
  const enqueue = (ask: LocalNetworkAsk): void => enqueueQuestion({
    id: ask.id, situation: LOCAL_NETWORK_SITUATION, spec: localNetworkDialog(ask), answer: choice => ipc.invoke('localNetworkAnswer', ask.id, choice),
  })
  const enqueueFolder = (ask: FileFolderAsk): void => enqueueQuestion({
    id: ask.id, situation: FILE_FOLDER_SITUATION, spec: fileFolderDialog(ask), answer: choice => ipc.invoke('fileFolderAnswer', ask.id, choice),
  })
  const enqueueUpload = (ask: UploadAsk): void => enqueueQuestion({
    id: ask.id, situation: UPLOAD_SITUATION, spec: uploadDialog(ask), answer: choice => ipc.invoke('uploadAnswer', ask.id, choice),
  })
  const withdraw = (id: string): void => {
    const i = asks.findIndex(a => a.id === id)
    if (i >= 0) { asks.splice(i, 1); return }
    // On screen: the dialog's own Esc path (a refusal; main already settled it and ignores the answer).
    if (id === asking?.id) document.querySelector(`dialog[data-dialog="${asking.situation}"]`)?.dispatchEvent(new Event('cancel', { cancelable: true }))
  }
  void ipc.invoke('localNetworkOpen').then(list => { for (const a of list) enqueue(a) }).catch(() => {})
  void ipc.invoke('uploadOpen').then(list => { for (const a of list) enqueueUpload(a) }).catch(() => {})
  void ipc.invoke('fileFolderOpen').then(list => { for (const a of list) enqueueFolder(a) }).catch(() => {})
  // F3: her pages' dialogs, each in its pane's band (a queue of their own, apart from the agents' questions above).
  const onPageDialog = (ask: PageDialogAsk): void => {
    pageDialogs.set(ask.tabId, ask)
    panels.get(paneIdOf(ask.tabId))?.paintPageDialog()
    refreshPad()
  }
  const onPageDialogClosed = (id: string): void => {
    for (const [tabId, a] of pageDialogs) {
      if (a.id !== id) continue
      pageDialogs.delete(tabId)
      panels.get(paneIdOf(tabId))?.paintPageDialog()
      refreshPad()
    }
  }
  void ipc.invoke('pageDialogOpen').then(list => { for (const a of list) onPageDialog(a) }).catch(() => {})
  void ipc.invoke('downloads').then(list => { downloadsList = list; refreshPad() }).catch(() => {})
  void ipc.invoke('closedList').then(setClosed).catch(() => {})
  void ipc.invoke('leases').then(list => { for (const [id, s] of list) leaseShows.set(id, s); refreshPad() }).catch(() => {})
  void ipc.invoke('resourceCounts').then(setMainCounts).catch(() => {})

  void ipc.invoke('status').then(s => { persistentLogins = s.persistentLogins; refreshPad(); for (const p of panels.values()) p.paintFacts() })
  ui.test.expose('browserPanes', () => [...panels].map(([id, p]) => {
    const q = <T extends HTMLElement = HTMLElement>(sel: string): T | null => p.element.querySelector<T>(sel)
    const owner = q('.br-web-owner')
    const notes = [...p.element.querySelectorAll<HTMLElement>('.br-web-note')].map(n => ({
      kind: n.dataset.kind ?? '', text: n.querySelector('.br-web-note-text')?.textContent ?? '', action: n.querySelector('.br-web-note-act')?.textContent ?? '',
    }))
    const turn = q('.br-web-turn')
    const fact = (id: TabFactId): HTMLElement | null => q(`.br-web-pop-fact[data-fact="${id}"]`)
    return {
    id, tabId: p.saved?.tabId, owner: p.saved?.ownerSlotId, state: p.element.dataset.state,
    title: p.padTab()?.title ?? '', url: q('.br-web-url')?.textContent ?? '',
    stateText: q('.br-web-state')?.textContent ?? '',
    // The owner pill: its tone and phrase ("‹Agente› usando", "Com você · pedido do ‹agente›", "Pausada"...).
    control: p.element.dataset.control ?? '', controlText: owner?.hidden ? '' : q('.br-web-owner-text')?.textContent ?? '', tone: owner?.dataset.tone ?? '',
    // The bar's highlighted action, and every action shown on the bar.
    action: q('.br-web-actions .ab-act[data-pin="highlight"]')?.dataset.label ?? '',
    actions: [...p.element.querySelectorAll<HTMLButtonElement>('.br-web-actions .ab-act[data-label]')].map(b => ({ pin: b.dataset.pin ?? '', label: b.dataset.label ?? '' })),
    notices: notes,
    notice: notes[0]?.text ?? '', noticeKind: notes[0]?.kind ?? '', noticeAction: notes[0]?.action ?? '',
    attention: p.element.dataset.attn === 'true',
    // The open request's card, also while collapsed (then hidden: `collapsed` says so); the pill's toggle text.
    ownerToggle: (q('.br-web-owner-toggle')?.hidden ? '' : q('.br-web-owner-toggle')?.textContent) ?? '',
    ask: turn && turn.childElementCount > 0 ? {
      title: turn.querySelector('.br-web-turn-title')?.textContent ?? '', message: turn.querySelector('.br-web-turn-msg')?.textContent ?? '',
      collapsed: turn.dataset.collapsed === 'true', buttons: [...turn.querySelectorAll<HTMLButtonElement>('.br-web-turn-btn')].map(b => b.textContent ?? ''),
    } : null,
    group: ui.panes.find(id)?.group.panels.map(x => x.id) ?? [], front: ui.panes.find(id)?.group.activePanel?.id === id,
    place: ui.panes.describe(id)?.place,
    // E9: the bar and the tab
    chip: owner?.dataset.chip ?? '',
    ownerEnded: owner?.dataset.ended === 'true',
    ownerHue: owner?.style.getPropertyValue('--br-hue') ?? '',
    address: q('.br-web-url')?.textContent ?? '',
    nav: Object.fromEntries([...p.element.querySelectorAll<HTMLButtonElement>('.br-web-navs .ab-act[data-action]')].map(b => [b.dataset.action, !b.disabled])),
    loadingShown: q('.br-web-spin')?.hidden === false,
    // The ⓘ's facts (shown in its popover) and its dot.
    infoFlag: q('.br-web-info')?.dataset.flag === 'true',
    cookiesShown: fact('cookies')?.hidden === false,
    memoryShown: fact('memory')?.hidden === false,
    memoryText: fact('memory')?.querySelector('.br-web-pop-head')?.textContent ?? '',
    debugShown: fact('debug')?.hidden === false,
    tab: tabInfoOf(id),
    maximized: ui.panes.find(id)?.api.isMaximized() ?? false,
    letterbox: p.letterbox(),
    // The person's own tab, the person mark on the pill, and the address field.
    own: p.own(),
    person: owner?.dataset.person === 'true',
    addressField: p.addressField(),
    // A file tab's state in place of its page (a missing file, a refused folder).
    problem: q('.br-web-problem')?.hidden === false ? { title: q('.br-web-problem-title')?.textContent ?? '', text: q('.br-web-problem-text')?.textContent ?? '' } : null,
  }
  }))
  /** The person's "Nova guia", as the palette runs it: the new tab's id. */
  ui.test.expose('browserNewTab', (url?: string) => newTab(url))
  ui.test.expose('browserNewTabOn', (url: string | undefined, deskId: string) => browserEmbeds.newTab({ ...(url ? { url } : {}), deskId }))
  ui.test.expose('browserNewTabFor', (slotId: string, deskId: string) => browserEmbeds.newTabFor(slotId, { deskId }))
  /** The pane's tab strip element as the person sees it. */
  const tabInfoOf = (paneId: string): { title: string; owner: string; ownerHue: string; ownerEnded: boolean; icon: boolean; activity: string } | undefined => {
    const t = document.querySelector<HTMLElement>(`.tether-tab[data-pane-type="web"][data-slot="${CSS.escape(paneId)}"]`)
    if (!t) return undefined
    const mark = t.querySelector<HTMLElement>('.tab-owner')
    const dot = t.querySelector('.dot')?.classList
    return {
      title: t.querySelector('.text')?.textContent ?? '', owner: ownerLabelOf(mark?.title ?? '', mark?.dataset.mark === 'person'),
      ownerHue: mark?.style.getPropertyValue('--owner-hue') ?? '', // empty on the person's mark: its colour is the accent
      ownerEnded: mark?.dataset.ended === 'true', icon: !!t.querySelector('.kind img'),
      activity: dot?.contains('loading') ? 'loading' : dot?.contains('acting') ? 'agent' : 'idle',
    }
  }
  ui.test.expose('browserReveal', (id: string) => { ui.panes.reveal(id) })
  /** F3: the band of a tab's page dialog as she sees it, and her answer to it. */
  ui.test.expose('browserPageDialog', (tabId: string) => panels.get(paneIdOf(tabId))?.pageDialog() ?? null)
  ui.test.expose('browserPageDialogAnswer', (tabId: string, accept: boolean, text?: string) => panels.get(paneIdOf(tabId))?.answerPageDialog(accept, text) ?? false)
  /**
   * Clicks a control of a tab's pane the way the person would: 'bar' (the bar's highlighted action), 'notice' (the first notice's
   * action), 'done' / 'decline' / 'toggle' (the card), 'owner', 'info', or a history button.
   */
  ui.test.expose('browserClick', (tabId: string, where: string) => {
    const p = panels.get(paneIdOf(tabId))
    const sel = where === 'notice' ? '.br-web-note-act'
      : where === 'back' || where === 'forward' || where === 'reload' ? `.br-web-navs .ab-act[data-action="${where}"]`
        : where === 'owner' ? '.br-web-owner' : where === 'info' ? '.br-web-info'
          : where === 'done' ? '.br-web-turn [data-action="give-back"]' : where === 'decline' ? '.br-web-turn [data-action="decline"]'
            : where === 'toggle' ? '.br-web-turn-toggle' : '.br-web-actions .ab-act[data-pin="highlight"]'
    p?.element.querySelector<HTMLButtonElement>(sel)?.click()
  })
  /** Opens the note box of a tab's open request ("Escrever ao ‹agente›") and types the person's note. */
  ui.test.expose('browserAskNote', (tabId: string, text: string) => {
    const root = panels.get(paneIdOf(tabId))?.element
    root?.querySelector<HTMLButtonElement>('.br-web-turn-write')?.click()
    const note = root?.querySelector<HTMLTextAreaElement>('.br-web-turn-note')
    if (note) note.value = text
    return !!note
  })
  /**
   * The pad as the person sees it: the empty state or the filter's line, the mold's header and the rows it has in the DOM (in
   * order: a group's name and summary, a record's state, title, address and badge; each row's visible buttons, `acts`), the
   * icon's number and the downloads.
   * `resetStats`: the mold's counts of rows created, bound and moved start again from zero after this read.
   */
  ui.test.expose('browserPad', (resetStats?: boolean) => {
    const pad = [...pads].find(p => p.element.isConnected)
    if (!pad) return undefined
    const text = (e: Element | null | undefined): string => e?.textContent ?? ''
    const view = pad.mold.testView(resetStats)
    const acts = (r: HTMLElement | null): string[] => [...(r?.querySelectorAll<HTMLElement>('[data-act]:not([hidden]), [data-ract]') ?? [])].map(b => b.dataset.act ?? b.dataset.ract ?? '')
    const rows = view.keys.map(key => {
      const r = pad.element.querySelector<HTMLElement>(`.rpad-row[data-key="${CSS.escape(key)}"]`)
      return key.startsWith('g:')
        ? { key, kind: 'group', owner: key.slice(2), name: text(r?.querySelector('.rpad-owner')), count: text(r?.querySelector('.rpad-n')), summary: text(r?.querySelector('.rpad-summary')), open: r?.classList.contains('is-open') ?? false, agentLink: r?.classList.contains('is-agent') ?? false, acts: acts(r) }
        : { key, kind: 'item', id: key.slice(2), state: r?.dataset.state ?? '', title: text(r?.querySelector('.rpad-title')), sub: text(r?.querySelector('.rpad-sub')), badge: text(r?.querySelector('.rpad-badge')), acts: acts(r), use: r?.dataset.use ?? '', current: r?.classList.contains('is-current') ?? false, fav: r?.querySelector('.rpad-fav img') ? 'img' : text(r?.querySelector('.rpad-fav')) }
    })
    return {
      state: pad.element.querySelector('.br-pad-top [data-state="empty"]') ? 'empty' : 'list',
      emptyText: text(pad.element.querySelector('.br-pad-top .br-empty-help')),
      offShown: !!pad.element.querySelector('[data-role="off"]'),
      filter: text(pad.element.querySelector('[data-role="filter"]')),
      noneOfAgent: !!pad.element.querySelector('.br-pad-top > .br-empty-help'),
      header: view.header,
      footer: view.footer,
      view,
      rows,
      badge: lastBadge ?? null,
      downloads: [...pad.element.querySelectorAll<HTMLElement>('[data-section="downloads"] .br-pad-dgroup')].map(g => ({
        slotId: g.dataset.agent ?? '', agent: text(g.querySelector('.br-pad-dagent')),
        files: [...g.querySelectorAll<HTMLElement>('.br-pad-drow')].map(r => ({ name: r.dataset.name ?? '', meta: text(r.querySelector('.br-pad-addr')) })),
      })),
    }
  })
  /** Opens an agent's group in the pad, as a click on its header would. */
  ui.test.expose('browserPadExpand', (owner: string) => { for (const p of pads) p.expand(owner) })
  /** Clicks "Mostrar na pasta" on a downloaded file of the pad, the way the person would. */
  ui.test.expose('browserShowDownload', (name: string) => {
    const pad = [...pads].find(p => p.element.isConnected)
    const row = [...(pad?.element.querySelectorAll<HTMLElement>('.br-pad-drow') ?? [])].find(r => r.dataset.name === name)
    row?.querySelector<HTMLButtonElement>('[data-action="show-in-folder"]')?.click()
    return !!row
  })
  ui.test.expose('browserPadOpen', () => { ui.pads.open(PAD_ID) })
  ui.test.expose('browserSeals', () => [...seals].map(([tabId, hs]) => ({ tabId, count: hs.length })))

  return [
    ui.profiles.registerOption({ key: PROFILE_OPTION, label: PROFILE_OPTION_LABEL, hint: PROFILE_OPTION_HINT }),
    ui.pads.register({ id: PAD_ID, create: host => new Pad(host) }),
    ui.panes.register({
      id: 'web', idPrefix: WEB_PANE_PREFIX, component: WEB_COMPONENT, tabComponent: WEB_TAB, hasSlot: false, icon: 'globe-simple', remote: manifest.contributes!.paneTypes![0]!.remote,
      optionsOf: p => ({ id: p.id, component: WEB_COMPONENT, tabComponent: WEB_TAB, title: p.title ?? 'Guia', params: p.params ?? {} }),
      create: () => new Panel(), tab: tabSpec, has: id => panels.has(id),
      // What is typed in the page lives only in it; its content does not answer for it yet (pane-work.ts).
      work: 'content',
      tabMenu: showWebMenu,
      // Ctrl+Shift+T ("Reabrir o último painel fechado"): a tab of hers comes back from the closed history; an agent's leaves nothing.
      closedEntry: id => {
        const owner = panels.get(id)?.saved?.ownerSlotId
        if (owner !== undefined && !isPersonOwned(owner)) return undefined
        const tabId = id.slice(WEB_PANE_PREFIX.length)
        return { key: `web:${tabId}`, reopen: () => { const c = closedList.find(x => x.id === tabId && isPersonOwned(x.ownerSlotId)); if (!c) return false; void reopenClosed(c.id); return true } }
      },
      searchTextOf: id => panels.get(id)?.padTab()?.url || undefined,
      // The quick view lends the pane whole (the default): the page is a native surface placed by `.br-web-page`'s rectangle,
      // so it follows the pane into the card, and the modal card's freeze spares it (app/renderer/overlay-freeze.ts). An
      // agent's tab keeps its shield and its rules there: the person sees the page and acts only by taking the tab.
    }),
    // The chooser's Navegador (@): a blank tab or an address, as a tab of the chooser's place; her open tabs, brought forward.
    ui.chooser.source('web', {
      items: () => [
        { id: 'blank', name: 'Nova guia em branco', hint: 'navegador do tether, sem endereço ainda', icon: 'globe-simple', section: { label: 'Abrir', icon: 'globe-simple' }, primary: true, keywords: ['navegador', 'browser', 'site', 'web', 'internet', 'guia'], button: { verb: 'create', name: 'guia' } },
        ...padTabs().filter(t => isPersonOwned(t.ownerSlotId)).map(t => ({
          id: `tab:${t.tabId}`, name: t.title || t.url || 'Guia', hint: t.url, icon: 'globe-simple',
          section: { label: 'Suas guias abertas', icon: 'clock-counter-clockwise' }, keywords: [t.url], button: { verb: 'open' as const, name: t.title || 'guia' },
        })),
      ],
      open: async (id, place) => {
        if (id === 'blank') return openForChooser(undefined, place)
        const paneId = paneIdOf(id.slice('tab:'.length))
        if (!ui.panes.find(paneId)) return { error: 'Essa guia já foi fechada.' }
        ui.panes.reveal(paneId)
        return { done: true }
      },
      openUrl: (url, place) => openForChooser(url, place),
    }),
    ui.links.provideBrowser({
      open: (url, opts) => {
        if (opts.deskId) { void newTabOnDesk(url, opts.deskId, true); return }
        sideOrigin = opts.side || opts.here ? opts.originPane : undefined
        sidePlacement = opts.here && !opts.side ? 'within' : 'right'
        void newTab(url)
      },
      // The quick view of an address: the person's tab drawn behind in the Browser desk (openTab), its pane id once it exists.
      peek: async url => {
        sideOrigin = undefined
        const info = await ipc.invoke('openForPerson', url).catch(() => null)
        if (!info) return undefined
        const paneId = paneIdOf(info.tabId)
        for (let tries = 60; tries > 0 && !ui.panes.find(paneId); tries--) await new Promise(r => setTimeout(r, 50))
        return ui.panes.find(paneId) ? paneId : undefined
      },
    }),
    ipc.on('tab', info => {
      const p = panels.get(paneIdOf(info.tabId))
      if (p) p.bind(info)
      else openTab(info)
    }),
    ipc.on('localNetworkAsk', enqueue),
    ipc.on('control', onControl),
    ipc.on('activity', (tabId, kind) => {
      panels.get(paneIdOf(tabId))?.acted()
      actions.set(tabId, { kind, at: Date.now() })
      refreshPad()
      setTimeout(refreshPad, PAD_ACTION_FRESH_MS + 100)
    }),
    // A move re-creates the pane (init above), but the desk a pane is in also changes with the desk coming and going.
    ui.panes.onDidChangeActive(info => { activeWebPane = info && panels.has(info.id) ? info.id : undefined; if (activeWebPane) frontWebPane = activeWebPane; refreshPad() }),
    ipc.on('lease', (tabId, s) => { leaseShows.set(tabId, s); refreshPad() }),
    ui.commands.registerCommand(REOPEN_LAST_COMMAND_ID, () => reopenLastOwn()),
    // An agent gives its input (agent-acts.ts). Run with no argument (palette, chord): the tab of hers that comes to the front.
    // With `{ url?, deskId? }`: on that desk, behind.
    ui.commands.registerCommand(NEW_TAB_COMMAND_ID, withInput(newTabAct({
      hasDesk,
      open: openAsked,
    }), (_source, arg) => {
      const a = (arg && typeof arg === 'object' ? arg : {}) as { url?: unknown; deskId?: unknown }
      const url = typeof a.url === 'string' && a.url !== '' ? a.url : undefined
      return typeof a.deskId === 'string' ? newTabOnDesk(url, a.deskId) : newTab(url)
    })),
    ui.commands.registerCommand(PAGE_STATE_COMMAND_ID, withInput(pageStateAct(async pane => {
      if (!pane.startsWith(WEB_PANE_PREFIX)) return undefined
      const s = await ipc.invoke('pageState', pane.slice(WEB_PANE_PREFIX.length)).catch(() => null)
      return s ?? (ui.panes.find(pane) ? null : undefined)
    }), () => {})),
    ui.commands.registerCommand(OPEN_FILE_COMMAND_ID, withInput(openFileAct({
      hasDesk,
      reachOf: call => ui.daemon.request<FileReach | null>(FILE_REACH_REQUEST, {}, { call }),
      open: openFile,
    }), () => {})),
    ui.systemDesks.setEmptyState(DESK_ID, drawEmptyDesk),
    ui.systemDesks.setNewTab(DESK_ID, () => { void newTab() }),
    browserEmbeds.publish({
      newTab: ({ url, deskId }) => newTabOnDesk(url, deskId),
      newTabFor: (slotId, { deskId }) => newTabForAgent(slotId, deskId),
      shot: (tabId, person) => ipc.invoke('shot', tabId, person),
    }),
    { dispose: () => document.removeEventListener('keydown', onKey) },
    // A photo taken from afar lights the tab's phone mark (the Regency's line reads the same feed).
    browserEmbeds.onShot(tabId => ui.panes.refreshTab(paneIdOf(tabId))),
    ui.systemDesks.onDidChangeActive(e => { if (e.id === DESK_ID && e.active) goToOldestAsk(); refreshPad() }),
    ui.agents.tabMenu(slotId => {
      if (!padTabs().some(t => t.ownerSlotId === slotId)) return []
      return [{ id: 'browser.see-agent', icon: 'globe-simple', label: padSeeAgent(agentName(slotId)), run: () => seeAgent(slotId), group: 'agent' }]
    }),
    // The agent's name or life changed (it exited): every chip is dressed again.
    ipc.on('agent', a => { slots.set(a.slotId, a); for (const p of panels.values()) p.repaintOwner(); refreshTabs(); relabelPads() }),
    ui.agents.onDidChange(() => { for (const p of panels.values()) p.repaintOwner(); refreshTabs(); relabelPads() }),
    ui.settings.onChange('debug', () => { for (const p of panels.values()) p.paintFacts() }),
    ipc.on('localNetworkCancelled', withdraw),
    ipc.on('uploadAsk', enqueueUpload),
    ipc.on('uploadCancelled', withdraw),
    ipc.on('fileFolderAsk', enqueueFolder),
    ipc.on('fileFolderCancelled', withdraw),
    ipc.on('pageDialog', onPageDialog),
    ipc.on('pageDialogClosed', onPageDialogClosed),
    // Ctrl+T / Ctrl+L typed in a page she holds: main kept them from the page and put the keyboard back on the interface.
    ipc.on('pageKey', (tabId, key) => {
      if (key === 'new-tab') { void newTab(); return }
      panels.get(paneIdOf(tabId))?.startEdit()
    }),
    ipc.on('downloads', list => { downloadsList = list; refreshPad() }),
    ipc.on('closedHistory', setClosed),
    ipc.on('resources', setMainCounts),
    ipc.on('closed', tabId => {
      const id = paneIdOf(tabId)
      controls.delete(tabId)
      actions.delete(tabId)
      leaseShows.delete(tabId)
      loginOnce.delete(tabId)
      syncSeals({ tabId, control: 'agent', holder: 'agent', paused: false })
      arriving.delete(id)
      panels.get(id)?.closed()
      if (ui.panes.find(id)) ui.panes.close(id)
    }),
  ]
}
