// The issues extension in the app: the issue's tab (extensions/issues/renderer/), drawn from the daemon's requests and events, and
// the way a link `tether://issue/<id>?item=<item>` opens it (the CORE places the pane; this only names it and reveals the item).
// The gestures are renderer/acts.ts. Off unless the settings turn the extension on.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { createActionBar } from '../../app/renderer/action-bar.ts'
import { barStrip } from '../../app/renderer/bar-menu-rows.ts'
import { getMenuState, onMenuStateChange } from '../../app/renderer/menu-state.ts'
import { IS_MAC, openLink } from '../../app/renderer/link-open.ts'
import { copyAndTell } from './renderer/copy-link.ts'
import { everyDesk } from './renderer/desk-names.ts'
import { offsetOf } from './renderer/block-rules.ts'
import { EditorSlot, type EditorFactory } from './renderer/blocks.ts'
import type { ContextMenuEntry, ContextMenuRow, Disposable, PendingItem, TetherUi } from '../../app/renderer/ext-api.ts'
import { DESK_ISSUE_PAD_ID, ISSUE_COMPONENT, ISSUE_LAYOUT, ISSUE_TAB, ISSUE_TYPE, PAD_ID, PAD_OPEN_COMMAND, TAB_ISSUE_PAD_ID, WORKFLOW_COMPONENT, WORKFLOW_LAYOUT, WORKFLOW_LIST_ID, WORKFLOW_TAB } from './manifest.ts'
import { CLOSE_LABEL } from './renderer/tabs.ts'
import { isListPane, LIST_TITLE, REMOVE_GO, removeDialog, tabTitle, workflowIdOf, workflowPaneId, workflowParams } from './renderer/swf-rules.ts'
import { applyPicked } from './renderer/workflow-acts.ts'
import { WorkflowNames } from './renderer/workflow-names.ts'
import { WorkflowChips } from './renderer/workflow-chips.ts'
import { WorkflowListPane, WorkflowPane, type WorkflowHost } from './renderer/workflow-pane.ts'
import { IssuesClient, type IssueListPage, type ListArgs } from './renderer/client.ts'
import { IssuePane, type IssueHost } from './renderer/issue-pane.ts'
import { issueChooser, neighbourAgent, type ChooserHost } from './renderer/chooser.ts'
import { closeNewIssue, openNewIssue, type NewIssueHost } from './renderer/new-issue.ts'
import { channelMenuRows } from './renderer/channel-menu.ts'
import { openChannelBeside } from './renderer/beside.ts'
import { issueSearch, twinDetail } from './renderer/search.ts'
import { chipView } from './renderer/flip-rules.ts'
import { createPropMemory } from './renderer/prop-memory.ts'
import { agentMark } from './renderer/prop-bar.ts'
import { issueNo, issueTitled, TAB_MENU_NAME } from './words.ts'
import { issueIdOf, issueParams, issuePaneId, paneTitle } from './renderer/pane-rules.ts'
import type { ActMenuEntry, ActMenuRow } from './renderer/acts.ts'
import { gathered } from './renderer/menu-groups.ts'
import type { BatchAct } from './renderer/pad-batch-rules.ts'
import { tabRows } from './renderer/tab-rows.ts'
import { TravelWatch } from './renderer/travel-watch.ts'
import { issuesRow } from './renderer/travel-row.ts'
import { travelFeed } from '../sync/renderer/travel-feed.ts'
import { askPause } from './renderer/pause-flow.ts'
import { OpenTabs } from './renderer/open-tabs.ts'
import { IssuesPad, type OwnerChip, type PadDeps, type PadDetail, type PadVia } from './renderer/pad.ts'
import { OwnPads, OwnPadView, type OwnPadDeps } from './renderer/own-pad.ts'
import { identityMark, identityOf } from '../../app/renderer/agent-identity.ts'
import { PlanAccordion } from './renderer/plan-view.ts'
import { IssueSeals } from './renderer/seal.ts'
import { RailBadge } from './renderer/rail-badge.ts'
import { issueTab, TabWatch } from './renderer/tabs.ts'
import { createNewsMemory } from './renderer/news-memory.ts'
import { hasNews } from './renderer/news-rules.ts'
import { issueUrl, USER, workflowUrl } from './rules.ts'
import { agentLinkDeps, agentLinkKind, linkAgent, type AgentLinkDeps } from './renderer/agent-link.ts'
import { CHANNEL_COMPONENT, CHANNEL_TAB, channelPaneId } from '../channels/manifest.ts'
import { channelEmbeds } from '../channels/renderer/embed.ts'
import { discussIn, issueQuote } from './renderer/channel-rules.ts'
import { cardMenu, issueActs, runInPane } from './renderer/issue-acts-feed.ts'
import { ChannelDirectory } from './renderer/channel-directory.ts'
import { ChannelStrips } from './renderer/channel-strip.ts'
import { pageEnv, SpeechQuotes } from './renderer/speech-quote.ts'
import { AgentAsk } from './renderer/agent-ask.ts'

export { manifest } from './manifest.ts'

/** The editor of a block and of the description: the app's markdown editor in rich mode, as tall as its text, with the note's links. Its code is loaded when it is first asked for. */
const blockEditor: EditorFactory = async (parent, o) => {
  const [{ createMarkdownEditor }, { noteMdLinks }, { DEFAULT_APPEARANCE, terminalFontOptions }] = await Promise.all([
    import('../../app/renderer/md-editor/editor.ts'), import('../../app/renderer/note-md-links.ts'), import('../../app/shared/terminal-theme.ts'),
  ])
  const font = terminalFontOptions(DEFAULT_APPEARANCE)
  const mono = document.documentElement.style.getPropertyValue('--mono')
  let at = { line: 1, column: 1 }
  const md = createMarkdownEditor(parent, {
    text: o.text, mode: 'rich', appearance: { fontFamily: mono || font.fontFamily, fontSize: font.fontSize, fontWeight: font.fontWeight, lineHeight: font.lineHeight, ligatures: false },
    wordWrap: true, lineNumbers: false, fitContent: true, bigHeadings: false, richFont: 'ui', richWidth: null, fitNarrow: true,
    onChange: (change) => { if (change.origin === 'user') o.onChange() },
    onSelection: (sel) => { at = sel },
    onBlur: () => { o.onBlur() },
    links: noteMdLinks({ path: () => '', host: () => o.host }),
  })
  return {
    text: () => md.getText(),
    cursor: () => offsetOf(md.getText(), at.line, at.column),
    insert: (from, text) => { md.applyExternal([{ from, to: from, insert: text }]) },
    replace: (text) => { md.applyExternal({ fullText: text }) },
    focus: () => { md.focus() },
    dispose: () => { md.dispose() },
  }
}

/** The surface of the header's ⋯ (the action bar is the strip, so the menu has none). */
const ISSUE_MENU = { menu: 'issue', label: 'Issue', strip: false, preset: true } as const
/** The surface of an item's menu: its pins are the signs at the end of every item's row (renderer/item-strip.ts). */
const ITEM_MENU = { menu: 'item', label: 'Item da issue', preset: true } as const
const ITEM_SURFACE = 'ext:issues:item'

/** The most reveals kept for panes the core has not initialised yet. */
const MOST_ASKED = 20

/** The content the core creates before it knows the pane: it builds the issue's pane once `init` names the issue. */
class IssuePaneShell implements IContentRenderer {
  readonly element = document.createElement('div')
  private pane: IssuePane | undefined
  private readonly host: IssueHost
  private readonly live: Map<string, IssuePane>
  private readonly asked: Map<string, string | undefined>
  private readonly tabs: OpenTabs
  private issue: string | undefined

  constructor(host: IssueHost, live: Map<string, IssuePane>, asked: Map<string, string | undefined>, tabs: OpenTabs) {
    this.host = host
    this.live = live
    this.asked = asked
    this.tabs = tabs
    this.element.className = 'is-shell'
  }

  init(p: GroupPanelPartInitParameters): void {
    const id = issueIdOf(p.params, p.api.id)
    if (!id) return
    this.pane = new IssuePane(this.host, id)
    this.issue = id
    this.tabs.touched(id)
    this.live.set(p.api.id, this.pane)
    this.element.append(this.pane.element)
    this.pane.init(p)
    if (this.asked.has(p.api.id)) { const item = this.asked.get(p.api.id); this.asked.delete(p.api.id); this.pane.reveal(item) }
  }

  /** What closing or moving the issue would lose (pane-work.ts): an answer or a note being written in one of its fields. */
  pending(): readonly PendingItem[] {
    return this.pane?.hasDraft() ? [{ id: 'issue:draft', label: 'texto não enviado', movable: false }] : []
  }

  dispose(): void {
    if (this.pane) {
      for (const [k, v] of this.live) if (v === this.pane) this.live.delete(k)
      this.pane.dispose()
    }
    this.pane = undefined
    if (this.issue !== undefined) this.tabs.touched(this.issue)
    this.element.remove()
  }
}

type WorkflowLive = WorkflowPane | WorkflowListPane

/** The content the core creates before it knows the pane: a shared workflow's tab, or the list of them (`workflow:all`). */
class WorkflowPaneShell implements IContentRenderer {
  readonly element = document.createElement('div')
  private pane: WorkflowLive | undefined
  private readonly host: WorkflowHost
  private readonly live: Map<string, WorkflowLive>

  constructor(host: WorkflowHost, live: Map<string, WorkflowLive>) {
    this.host = host
    this.live = live
    this.element.className = 'is-shell'
  }

  init(p: GroupPanelPartInitParameters): void {
    const id = workflowIdOf(p.params, p.api.id)
    if (isListPane(p.api.id)) this.pane = new WorkflowListPane(this.host)
    else if (id) this.pane = new WorkflowPane(this.host, id)
    if (!this.pane) return
    this.live.set(p.api.id, this.pane)
    this.element.append(this.pane.element)
    this.pane.init(p)
  }

  /** What closing or moving the workflow would lose (pane-work.ts): a name or a rule being edited. */
  pending(): readonly PendingItem[] {
    return this.pane?.hasDraft() ? [{ id: 'workflow:draft', label: 'edição não salva', movable: false }] : []
  }

  dispose(): void {
    if (this.pane) {
      for (const [k, v] of this.live) if (v === this.pane) this.live.delete(k)
      this.pane.dispose()
    }
    this.pane = undefined
    this.element.remove()
  }
}

export function activate(ui: TetherUi): Disposable[] {
  const client = new IssuesClient(ui.daemon)
  const watch = new TabWatch()
  const news = createNewsMemory()
  news.onDidChange((issue) => { watch.told(issue) })
  const live = new Map<string, IssuePane>()
  const asked = new Map<string, string | undefined>()
  client.start()
  // The issues going to the folder that travels: once they open again, whoever shows them reads them again (nothing here runs with the setting off).
  const travel = new TravelWatch(ui.daemon)
  const directory = new ChannelDirectory(channelEmbeds)
  // The one live editor of the whole window, whichever issue's tab holds it.
  const slot = new EditorSlot()

  const copy = (issue: string, item: string | undefined): Promise<boolean> => copyAndTell(ui, issueUrl(issue, item))
  // The issue is read as its channel is: a plain click follows a link, in the tab, in the plan and in the pad.
  const linkify = (text: string): Node => ui.links.linkify(text, { plainOpens: true })
  /** What an agent's name needs to lead to its tab. */
  const agentLinks: AgentLinkDeps = agentLinkDeps(ui)
  /** The press on a citation's card: it alone turns a tab shown on its channel back to the issue; then the app's own link. */
  const openCited = (issue: string, item: string | undefined): void => { live.get(issuePaneId(issue))?.pressedCard(); ui.links.follow({ kind: 'issue', id: issue, ...(item ? { item } : {}) }) }
  // "Discutir" with an agent: the box at the foot of its tab (renderer/agent-ask.ts).
  const asks = new AgentAsk({
    setFoot: (agent, foot) => ui.panes.setFoot(agent, foot),
    hasTab: (agent) => { const a = ui.agents.get(agent); return !!a && a.alive && a.placed !== false && agentLinks.sleepingDesk?.(agent) === undefined },
    showAgent: (agent) => { ui.agents.focus(agent) },
    send: (issue, agent, item, text) => client.discuss(issue, agent, item, text),
    open: openCited,
    identity: (agent, name) => ownerChip(agent, name, false).build() ?? document.createElement('span'),
    say: (text) => { ui.toast.show({ text, ms: 4000 }) },
  })
  const host: IssueHost = {
    client,
    // Made below; the press comes long after.
    openIssue: (id) => { openIssue(id) },
    linkify,
    copyLink: copy,
    // The identity badge of the pad's rows (ownerChip, below), compact: one drawing of an agent in the list and in the issue's header.
    chip: (id, name) => ownerChip(id, name, false, true).build() ?? document.createElement('span'),
    chipKey: (id, name) => ownerChip(id, name, false, true).key,
    identity: (id, name) => ownerChip(id, name, false).build() ?? document.createElement('span'),
    agentLinks,
    agentChanged: (l) => ui.agents.onDidChange((pane) => { l(pane.slotId) }),
    openTag: (tag) => { ui.pads.open(PAD_ID); padLive?.showTag(tag) },
    props: createPropMemory(),
    news,
    channelMarks: channelEmbeds,
    chipChanged: (paneId) => { ui.panes.refreshTab(paneId) },
    headMenu: (x, y, rows) => { ui.menus.context(x, y, [...rows] as ContextMenuRow[], undefined, { ...ISSUE_MENU, strip: true }) },
    tabRows: (paneId) => ui.panes.tabMenuEntries(paneId),
    move: (paneId) => { ui.panes.move(paneId) },
    // `ownPads` is made below; a menu opens long after, so it is there by then.
    ownPads: { can: (k) => ownPads.canPut(k), put: (k, id) => { ownPads.put(k, id) } },
    menu: (x, y, rows, opener, surface) => { ui.menus.context(x, y, rows, opener, surface === 'item' ? ITEM_MENU : opener ? ISSUE_MENU : undefined) },
    itemPins: {
      of: (rows) => barStrip(rows as ContextMenuEntry[], getMenuState(), ITEM_SURFACE).strip.map((p) => p.item.id ?? p.id),
      onDidChange: (listener) => ({ dispose: onMenuStateChange((change) => { if (change.touches(ITEM_SURFACE)) listener() }) }),
    },
    channelInSight: (channel, quote, from) => {
      const here = ui.desks.activeId()
      const inSight = (paneId: string): boolean => ui.panes.find(paneId) !== undefined && ui.panes.deskOf(paneId) === here
      if (inSight(channelPaneId(channel))) return channelEmbeds.openWithQuote(channel, quote)
      for (const [id, pane] of live) if (id !== from && pane.shows(channel) && inSight(id)) { ui.panes.reveal(id); pane.quoteHere(quote); return true }
      return undefined
    },
    openChannelBeside: (channel, from) => openChannelBeside({
      find: (paneId) => !!ui.panes.find(paneId),
      reveal: (paneId) => { ui.panes.reveal(paneId) },
      open: (pane, ref) => { ui.panes.open({ id: pane.id, component: CHANNEL_COMPONENT, tabComponent: CHANNEL_TAB, title: pane.title, params: { channelId: pane.channelId } }, { target: { level: 'pane', placement: 'right' }, reference: ref }) },
      channels: () => channelEmbeds.list().map(c => ({ id: c.id, name: c.name, ...(c.closed !== undefined ? { closed: true } : {}) })),
      paneId: channelPaneId,
    }, channel, from),
    // The channel's own panel, on the desk she is at and showing (not a tab behind another): the asking in it is in sight of her.
    channelBeside: (channel) => {
      const id = channelPaneId(channel)
      const pane = ui.panes.find(id)
      return pane !== undefined && ui.panes.deskOf(id) === ui.desks.activeId() && pane.api.isVisible !== false
    },
    bar: (o) => createActionBar({
      entries: o.entries, ...(o.tabRows ? { tabRows: o.tabRows } : {}), ...(o.homes ? { homes: o.homes } : {}), ...(o.groupRows ? { groupRows: (id: string) => o.groupRows!(id) as ContextMenuRow[] | undefined } : {}), label: o.label, surface: { id: ISSUE_MENU.menu, label: ISSUE_MENU.label }, moreLabel: 'Mais ações da issue',
      // The pane's own openMenu decides what heads the menu (its ⋯ opens with the line over its rows); the host only draws it.
      openMenu: (x, y, opener, rows) => { o.openMenu(x, y, opener, rows as never) },
    }),
    pick: (spec) => ui.pick.list(spec),
    mountChannel: (host, channel, issue) => channelEmbeds.mount(host, channel, { within: issue }),
    channels: {
      list: () => channelEmbeds.list(),
      create: (name) => channelEmbeds.create(name),
      openWithQuote: (channel, quote) => channelEmbeds.openWithQuote(channel, quote),
      peek: (channel, quote) => channelEmbeds.peek(channel, quote),
    },
    onChannel: (id, listener) => directory.onDidChange(id, listener),
    desks: {
      list: () => ui.desks.list().map((d) => ({ id: d.id, name: d.name })),
      drawers: () => ui.desks.drawers(),
      // A queue desk is answered from the list; only a system desk (or an id that is no desk) asks the tree, which is built when asked.
      nameOf: (id) => everyDesk(ui.desks).find((d) => d.id === id)?.name ?? ui.desks.tree().desks.find((d) => d.id === id)?.name,
      onDidChange: (listener) => ui.desks.onDidChange(listener),
    },
    onClosed: (issue, listener) => {
      const set = closing.get(issue) ?? new Set<() => void>()
      closing.set(issue, set)
      set.add(listener)
      return { dispose: () => { set.delete(listener); if (set.size === 0) closing.delete(issue) } }
    },
    agents: () => ui.agents.list().map((a) => ({ id: a.slotId, name: a.name, kind: a.kind, alive: a.alive })),
    showAgent: (id) => { ui.agents.focus(id) },
    askAgent: (issue, agent, item, card) => asks.ask(agent, { issue, item, card }),
    say: (text) => { ui.toast.show({ text, ms: 4000 }) },
    workflows: { open: (id) => { openWorkflowInPad(id) }, openAll: () => { openWorkflowsInPad() } },
    mountPlan: (options) => new PlanAccordion(options),
    markdown: (onPress) => import('./renderer/description.ts').then((m) => m.createMarkdownReader(ui.theme, onPress)),
    editors: { slot, factory: blockEditor },
    files: {
      pickFile: () => window.tether.pickFile(),
      pathOf: (file) => window.tether.pathForFile(file),
      mac: IS_MAC,
      open: (path, how) => { openLink({ kind: 'file', path, isDirectory: false }, { how, navigation: true }) },
      openFolder: (path) => ui.shell.openPath(path),
    },
    freeze: () => ui.surfaces.freezeWhile('issue-folder'),
    saved: () => { ui.layout.scheduleSave() },
    now: () => Date.now(),
  }

  /** "#16 Título" of an issue the client holds. */
  const titledOf = (id: string): string | undefined => { const s = client.summary(id); return s && issueTitled(s) }
  const spec = (id: string): { id: string; component: string; tabComponent: string; title: string; params: Record<string, unknown> } =>
    ({ id: issuePaneId(id), component: ISSUE_COMPONENT, tabComponent: ISSUE_TAB, title: paneTitle(titledOf(id)), params: issueParams(id) })

  /** Opens the issue's tab (or brings it forward). */
  const openIssue = (id: string): void => {
    const s = spec(id)
    if (ui.panes.find(s.id)) ui.panes.reveal(s.id)
    else ui.panes.open(s)
  }

  // ---- the shared workflows: their tabs, the one small name map, the chips in channels ------------

  /** The names of the shared workflows, read lazily and kept old-marked by this window's writes and by the issue events (renderer/workflow-names.ts). */
  const names = new WorkflowNames(() => client.workflowList())
  const wlive = new Map<string, WorkflowLive>()
  const workflowSpec = (id: string): { id: string; component: string; tabComponent: string; title: string; params: Record<string, unknown> } =>
    ({ id: workflowPaneId(id), component: WORKFLOW_COMPONENT, tabComponent: WORKFLOW_TAB, title: tabTitle(names.nameOf(id)), params: workflowParams(id) })
  const listSpec = { id: WORKFLOW_LIST_ID, component: WORKFLOW_COMPONENT, tabComponent: WORKFLOW_TAB, title: LIST_TITLE, params: {} as Record<string, unknown> }
  const openSpec = (s: { id: string }, make: () => Parameters<typeof ui.panes.open>[0]): void => {
    if (ui.panes.find(s.id)) ui.panes.reveal(s.id)
    else ui.panes.open(make())
  }
  const openWorkflow = (id: string): void => { openSpec({ id: workflowPaneId(id) }, () => workflowSpec(id)) }
  const openWorkflowList = (): void => { openSpec(listSpec, () => listSpec) }
  const workflowHost: WorkflowHost = {
    client,
    bar: (o) => createActionBar({
      entries: o.entries, ...(o.tabRows ? { tabRows: o.tabRows } : {}), label: o.label, surface: { id: ISSUE_MENU.menu, label: ISSUE_MENU.label }, moreLabel: 'Mais ações do workflow',
      // The pane's own openMenu decides what heads the menu (its ⋯ opens with the line over its rows); the host only draws it.
      openMenu: (x, y, opener, rows) => { o.openMenu(x, y, opener, rows as never) },
    }),
    menu: (x, y, rows, opener) => { ui.menus.context(x, y, rows, opener, opener ? ISSUE_MENU : undefined) },
    tabRows: (paneId) => ui.panes.tabMenuEntries(paneId),
    pick: (spec) => ui.pick.list(spec),
    ask: (spec) => ui.dialogs.ask(spec).then((a) => a.choice, () => undefined),
    channels: { list: () => channelEmbeds.list(), peek: (channel, quote) => channelEmbeds.peek(channel, quote) },
    say: (text) => { ui.toast.show({ text, ms: 4000 }) },
    copyLink: (id) => { void copyAndTell(ui, workflowUrl(id)) },
    open: openWorkflow,
    openAll: openWorkflowList,
  }
  // A write of this window to the shared workflows: the map is old, and the names in sight (a tab's title) are read again. An issue event only marks it old.
  const wfWrites = client.onWorkflowsChanged(() => { names.invalidate(); if (wlive.size > 0) void names.refresh() })
  const wfSeen = client.onSeen(() => { names.invalidate() })
  const chips = new WorkflowChips(names, pageEnv(), { open: (id) => { ui.links.follow({ kind: 'workflow', id }) } })
  const chipsHandle = ui.links.provideBits(chips)
  ui.test.expose('workflowPane', (id: string) => { const p = wlive.get(id); return p instanceof WorkflowPane ? p.snapshot() : undefined })

  /** Brings the item into view in the pane: now when the pane is alive, else when it is born. */
  const reveal = (paneId: string, item: string | undefined): void => {
    const pane = live.get(paneId)
    if (pane) { pane.reveal(item); return }
    if (!item) return
    if (asked.size >= MOST_ASKED) asked.delete(asked.keys().next().value as string)
    asked.set(paneId, item)
  }

  ui.test.expose('issue', (id: string) => live.get(issuePaneId(id))?.snapshot())
  // The tests' doors to the gestures the system's own dialogs would give: the picker's answer and the person's press on a block.
  ui.test.expose('issueEditors', () => ({ slot: slot.live, holder: slot.holder, dom: document.querySelectorAll('.md-editor').length }))
  ui.test.expose('issueAttach', (id: string, paths: string[]) => live.get(issuePaneId(id))?.attachPaths(paths))
  ui.test.expose('issueBlock', (id: string, item: string, how: 'toggle' | 'write') => { const p = live.get(issuePaneId(id)); if (how === 'write') p?.writeBlock(item); else p?.toggleBlock(item) })
  const summaries = client.onSummary((id) => { watch.told(id) })
  // The issues a pause waits for: one listener of the client, a set of hearings per issue (only while some tab has such a pause).
  const closing = new Map<string, Set<() => void>>()
  const closedHeard = client.onSeen((id, s) => { if (s?.stage === 'closed') for (const f of [...closing.get(id) ?? []]) f() })

  // The seal on the owner's tab: one per issue that waits for the person while no tab of it is open (renderer/seal.ts).
  const seals = new IssueSeals({
    raise: (owner, message) => {
      const handle = ui.attention.raise({ slotId: owner, message, sticky: true })
      return { update: (m) => { handle.update({ message: m }) }, resolve: () => { handle.resolve() } }
    },
    tabOpen: (issue) => watch.has(issue),
  })
  const heard = client.onSeen((id, summary) => { seals.seen(id, summary) })
  const presence = watch.onPresence((id) => { seals.tab(id) })
  const placed = ui.agents.onDidChange((pane) => {
    seals.placed(pane.slotId)
    if (!ui.agents.get(pane.slotId)) asks.forget(pane.slotId)
  })
  // The number on the rail's icon: the seals and the badge ask the same first page, so the start-up reading is one request, shared.
  const railBadge = new RailBadge((badge) => { ui.pads.setBadge(PAD_ID, badge) })
  const railHeard = client.onSeen((id, summary) => { railBadge.seen(id, summary) })
  const startReads = new Map<string, { page: Promise<IssueListPage>; uses: number }>()
  const sharedRead = (args: ListArgs): Promise<IssueListPage> => {
    const key = JSON.stringify(args)
    let hit = startReads.get(key)
    if (!hit) { hit = { page: client.list(args), uses: 0 }; startReads.set(key, hit) }
    if (++hit.uses >= 2) startReads.delete(key)
    return hit.page
  }
  seals.start(sharedRead, ui.daemon.retrier(() => { void seals.reading((args) => client.list(args)) }))
  railBadge.start(sharedRead, ui.daemon.retrier(() => { void railBadge.reading((args) => client.list(args)) }))

  const reopened = travel.onOpened(() => {
    client.reread()
    void seals.reading(sharedRead)
    void railBadge.reading(sharedRead)
  })

  // The strip in the header of a channel the issue is tied to (renderer/channel-strip.ts): read when a channel's view asks, kept by events.
  const strips = new ChannelStrips(client, {
    open: openIssue,
    discuss: (issue, channel) => {
      if (!discussIn(channelEmbeds, channel, issueQuote(issue))) ui.toast.show({ text: `Não consegui levar a issue ao canal: ele pode estar fechado ou sem ninguém que ouça.`, ms: 4000 })
    },
  })
  const stripHandle = channelEmbeds.provideStrip(strips)
  const stripsAgain = travel.onOpened(() => { strips.again() })

  // `#12`, `issue#12` and the issue or item links in a channel's speeches, as a quote with the current state (renderer/speech-quote.ts). The click
  // is the person's own press: it alone turns a tab shown on its channel back to the issue (`pressedCard`); then the app's own link, where
  // the core places the pane and asks `reveal`, which unfolds the way to the item and scrolls to it.
  const quotes = new SpeechQuotes({ read: (ref) => client.readOnce(ref), sameNumber: (n) => client.sameNumber(n), onSeen: (l) => client.onSeen(l), activity: (issue) => client.activity(issue, { limit: 200 }), resolve: (issue, item, answer) => client.resolve(issue, item, answer) }, pageEnv(), {
    open: openCited,
    draft: (issue, item) => { for (const p of live.values()) { const t = p.issueId === issue ? p.answerDraft(item) : undefined; if (t) return t } return undefined },
    which: (number, issues) => {
      const now = Date.now()
      void chooserHost.pickIssue(`${issueNo(number)}: qual delas?`, issues.map((s) => ({ id: s.id, label: issueTitled(s), detail: twinDetail(s, now) }))).then((id) => { if (id !== undefined) openCited(id, undefined) })
    },
    say: (text) => { ui.toast.show({ text, ms: 6000 }) },
  })
  const quotesHandle = ui.links.provideBits(quotes)

  // The `+` (the chooser's type Issues, prefix `!`): create from the typed text, or open one that exists.
  const chooserHost: ChooserHost = {
    list: (args) => client.list(args),
    byNumber: (n) => client.readNumber(n),
    create: (title, owner) => openNewIssue(newIssueHost, { title, owner }),
    agentOf: (paneId) => { const a = ui.agents.get(paneId); return a && a.kind !== 'shell' ? a.slotId : undefined },
    groupOf: (paneId) => ui.panes.find(paneId)?.group.panels.map((p) => p.id) ?? [],
    reveal: (issue) => { const id = issuePaneId(issue); if (!ui.panes.find(id)) return false; ui.panes.reveal(id); return true },
    pickIssue: (title, rows) => host.pick<string>({ title, placeholder: 'Escolha uma issue', emptyText: 'Nenhuma issue aqui.', items: rows.map((r) => ({ value: r.id, label: r.label, detail: r.detail, icon: 'flag' })) }),
    now: () => Date.now(),
  }
  const chooser = ui.chooser.source('issue', issueChooser(chooserHost, titledOf))
  // `keep: false`: a search must not push its rows through the bounded summary cache and evict what the screen uses.
  const search = ui.search.source(issueSearch({ list: (args) => client.list(args, { keep: false }),byNumber: (n) => client.readNumber(n), links: ui.links, now: () => Date.now() }))

  // ---- the pad "Issues": the list on the left bar, an issue inside the pad (renderer/pad.ts) ------------

  /** The host of an issue inside the pad: the same as the tab's, with no tab menu (the pad has no tab). */
  const padIssueHost: IssueHost = { ...host, tabRows: () => [] }
  /** What a pane the core did not make is given for `init`: the issue, and a way to tell the title. */
  const paneInit = (id: string, visible: boolean, title: string, onTitle?: (t: string) => void): GroupPanelPartInitParameters =>
    ({ params: issueParams(id), api: { id: `${PAD_ID}:${id}`, title, isVisible: visible, setTitle: (t: string) => { onTitle?.(t) }, updateParameters: () => {} } }) as unknown as GroupPanelPartInitParameters
  /** The issue inside the pad, by its id. */
  const padPanes = new Map<string, IssuePane>()
  const padDetail = (id: string, box: HTMLElement, onTitle: (t: string) => void): PadDetail => {
    const shell = document.createElement('div')
    shell.className = 'is-shell in-pad'
    const pane = new IssuePane(padIssueHost, id)
    shell.append(pane.element)
    box.append(shell)
    pane.init(paneInit(id, true, paneTitle(titledOf(id)), onTitle))
    padPanes.set(id, pane)
    return { setVisible: (v) => { pane.setVisible(v) }, dispose: () => { if (padPanes.get(id) === pane) padPanes.delete(id); pane.dispose(); shell.remove() } }
  }

  /** A shared workflow inside the pad: the tab's own pane (text, Editar / Salvar / Cancelar, Aplicar, ⋯), with no tab menu and the pad's way to open another workflow. */
  const padWorkflowDetail = (id: string, box: HTMLElement, hooks: { onTitle(title: string): void; openAll(): void }): PadDetail => {
    const shell = document.createElement('div')
    shell.className = 'is-shell'
    const pane = new WorkflowPane({ ...workflowHost, tabRows: () => [], learned: (_id, name) => { hooks.onTitle(name) }, open: (w) => { padLive?.openWorkflow(w) }, openAll: hooks.openAll }, id)
    shell.append(pane.element)
    box.append(shell)
    // A pane in sight shows names: a write to the shared workflows reads the name map again (wfWrites), as it does for a tab. The key is not a workflow id: no tab's lookup meets it.
    const key = `${PAD_ID}:workflow:${id}`
    wlive.set(key, pane)
    pane.init({ params: workflowParams(id), api: { id: key, title: tabTitle(names.nameOf(id)), isVisible: true, setTitle: (t: string) => { hooks.onTitle(t) }, updateParameters: () => {} } } as unknown as GroupPanelPartInitParameters)
    return { setVisible: (v) => { pane.setVisible(v) }, dispose: () => { if (wlive.get(key) === pane) wlive.delete(key); pane.dispose(); shell.remove() } }
  }

  // The issue's menu from a row of the list: the tab's own rows when the issue has a tab; else an unseen pane (no DOM drawn) built from the
  // document the daemon sends, kept until the next menu so an act that is still asking is not cut off.
  let held: IssuePane | undefined
  const hold = (id: string): IssuePane => {
    held?.dispose()
    held = new IssuePane({ ...padIssueHost, unseen: true }, id)
    held.init(paneInit(id, false, paneTitle(titledOf(id))))
    return held
  }
  /** `then`, once the issue was read (`read` is false when it could not be); its document is kept until `then` is through. */
  const onceRead = async <T>(id: string, then: (read: boolean) => T | Promise<T>): Promise<T> => {
    const ref = client.open(id)
    try {
      const ready = (): boolean => ref.state().doc !== undefined || ref.state().status !== 'loading'
      if (!ready()) await new Promise<void>((resolve) => { const sub = ref.onDidChange(() => { if (ready()) { sub.dispose(); resolve() } }) })
      return await then(ref.state().doc !== undefined)
    } finally { ref.dispose() }
  }
  /** The acts the pad's batch bar also does go through the batch path with this one issue (the note and the undo come with it); the rest run as they were. */
  const ROW_ACT: Record<string, BatchAct> = { 'issues.resume': 'resume', 'issues.suspend': 'suspend', 'issues.hibernate': 'hibernate', 'issues.close': 'close', 'issues.reopen': 'reopen', 'issues.desk-out': 'desk' }
  const DESK_TO = 'issues.desk-to-'
  const rewire = (rows: ActMenuEntry[], via: PadVia): ActMenuEntry[] => rows.map((r): ActMenuEntry => {
    if (r === 'sep' || !('id' in r)) return r
    const kids = r.children ? { children: rewire([...r.children], via) } : {}
    const act = ROW_ACT[r.id]
    if (act) return { ...r, ...kids, run: () => { via(act, act === 'desk' ? '' : undefined) } }
    if (r.id.startsWith(DESK_TO)) return { ...r, ...kids, run: () => { via('desk', r.id.slice(DESK_TO.length)) } }
    return { ...r, ...kids }
  })
  const heldRows = (id: string): Promise<ActMenuEntry[]> => onceRead(id, () => hold(id).menuRows({ tab: false }))
  /** The issue's own rows with no tab around them: of its tab's pane when there is one, else of the held one. */
  const ownRows = async (id: string): Promise<ActMenuEntry[]> => live.get(issuePaneId(id))?.menuRows({ tab: false }) ?? await heldRows(id)
  const peekIssue = (id: string): string | undefined => { const s = spec(id); return ui.panes.peekNew(ISSUE_TYPE, { id: s.id, title: s.title, params: s.params }) }
  const discussIssue = (id: string, at?: HTMLElement): void => {
    void onceRead(id, (read) => {
      if (!read) { host.say('Não consegui ler a issue.'); return }
      void (live.get(issuePaneId(id)) ?? padPanes.get(id) ?? hold(id)).discuss(undefined, at)
    })
  }
  /** A card's row that draws inside the issue's pane: the pane is brought to her sight, then the row of that pane runs. */
  const runShown = (id: string, rowId: string): void => {
    const paneId = issuePaneId(id)
    void onceRead(id, (read) => runInPane({
      inFront: () => { const p = ui.panes.find(paneId); return p !== undefined && ui.panes.deskOf(paneId) === ui.desks.activeId() && p.api.isVisible !== false },
      show: () => { if (!peekIssue(id)) openIssue(id) },
      // A turn of the loop: the pane just made or lent draws the document before its row runs.
      read: async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }); return read },
      pane: () => live.get(paneId),
      say: (text) => { host.say(text) },
    }, rowId))
  }
  /** The acts on one issue for another extension (the boards' card): nothing is read before one of them is asked. */
  const acts = issueActs.publish({
    // Read first: a tab's pane that is still loading has no rows yet.
    menu: (id, at) => onceRead(id, async () => cardMenu(await ownRows(id) as ContextMenuRow[], {
      title: titledOf(id), open: () => { openIssue(id) }, peek: () => { peekIssue(id) }, copy: () => { copy(id, undefined) },
      discuss: () => { discussIssue(id, at) }, inPane: (rowId) => { runShown(id, rowId) },
    })),
    discuss: discussIssue,
    peek: (id) => { peekIssue(id) },
    copyLink: (id) => { copy(id, undefined) },
  })
  const padMenu = async (id: string, x: number, y: number, opener: HTMLElement, extra: readonly ActMenuRow[], via: PadVia): Promise<void> => {
    // The issue's own rows, gathered as a tab's menu gathers them (no tab here: no core rows, no "Mover…"). The row's own "Reabrir"
    // is in `extra` already: the issue's "Reabrir a issue" would be the same act twice.
    const own0 = await ownRows(id)
    const all = rewire(own0, via)
    const own = all.filter((r) => r === 'sep' || !('id' in r) || !(r.id === 'issues.reopen' && extra.some((e) => e !== 'sep' && e.id === 'issues.pad-reopen')))
    const below = [...extra, ...gathered(all)]
    // "Guia ›": what the issue's tab can do, read now (the tab's menu changes with its state), minus the acts already below. No tab: no rows, the core draws it dimmed.
    const tab: ActMenuRow = {
      id: 'issues.pad-tab', icon: 'sliders-horizontal', label: TAB_MENU_NAME, run: () => {},
      children: live.has(issuePaneId(id)) ? tabRows(ui.panes.tabMenuEntries(issuePaneId(id)), below as readonly ContextMenuRow[]) as unknown as ActMenuEntry[] : [],
    }
    const at = extra.findIndex((e) => e !== 'sep' && e.id === 'issues.pad-open-tab')
    const top = at < 0 ? [...extra, tab] : [...extra.slice(0, at + 1), tab, ...extra.slice(at + 1)]
    host.menu(x, y, [...top, ...gathered(own)], opener)
  }

  /**
   * The conversation about an issue just made, with the request for a draft of its vision written in the box. Who made the issue opens it
   * first (hence the turn of the loop): the pane that shows it is the place to talk. Opened nowhere, an unseen pane takes it to the quick view.
   */
  const askDraft = async (id: string, at: HTMLElement): Promise<void> => {
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    await onceRead(id, (read) => {
      const shown = live.get(issuePaneId(id)) ?? padPanes.get(id)
      if (!read) ui.toast.show({ text: 'A issue foi criada, mas não consegui abrir a conversa. Abra a issue e use "Pedir um rascunho".', ms: 6000 })
      else if (shown) void shown.askDraft()
      else void hold(id).askDraft(at)
    })
  }

  /** What the dialog "Nova issue" needs of the app: a way in calls `openNewIssue(newIssueHost, …)` and decides where the issue opens. */
  const newIssueHost: NewIssueHost = {
    create: (args) => client.create(args),
    agents: () => host.agents(),
    channels: () => channelEmbeds.list(),
    workflows: () => client.workflowList(),
    pick: (spec) => ui.pick.list(spec),
    chip: (id, name) => ownerChip(id, name, false, true, false).build() ?? document.createElement('span'),
    freeze: () => ui.surfaces.freezeWhile('new-issue'),
    askDraft: (issue, at) => { void askDraft(issue, at) },
  }

  /** "Nova issue" from the pad: the dialog, with the agent beside the active pane as the owner. */
  const padCreate = async (title: string | undefined): Promise<string | undefined> => {
    const active = ui.panes.activeId()
    const owner = neighbourAgent(active, active ? chooserHost.groupOf(active) : [], (pane) => chooserHost.agentOf(pane))
    return (await openNewIssue(newIssueHost, { title, owner }))?.id
  }

  // "Nova issue…" in the ⋯ of a channel and of an agent's tab: the issue opens by the pane it was asked from, at the right of a channel
  // (which stays in sight) and as a tab beside an agent's.
  const newIssueMenu = ui.panes.tabMenu((pane) => channelMenuRows(pane, {
    list: (args) => client.list(args, { keep: false }),
    focus: (channel) => strips.focusOf(channel),
    holds: (channel, issue) => strips.holds(channel, issue),
    pick: (spec) => ui.pick.list(spec),
    setChannel: (issue, channel) => client.setChannel(issue, channel),
    say: (text) => { ui.toast.show({ text, ms: 5000 }) },
    channels: () => channelEmbeds.list(),
    agents: () => host.agents(),
    agentOf: (id) => chooserHost.agentOf(id),
    make: (given, reference, placement) => {
      void openNewIssue(newIssueHost, given).then((made) => {
        if (!made) return
        // The pane was closed meanwhile (or never had a tab): the issue opens where any link would.
        if (ui.panes.find(reference)) ui.panes.open({ ...spec(made.id), title: paneTitle(issueTitled(made)) }, { target: { level: 'pane', placement }, reference })
        else openIssue(made.id)
      })
    },
  }))

  /** The owner's mark and name as the pad's rows draw them (the name is read by screen readers; the list shows the mark). */
  /** `link`: the badge leads to the agent's tab (agent-link.ts); the chooser of the new issue draws plain badges. */
  const ownerChip = (slot: string | undefined, name: string | undefined, bare: boolean, compact = false, link = true): ReturnType<OwnerChip> => {
    if (!slot) return { key: '', build: () => undefined }
    const pane = ui.agents.get(slot)
    // No pane to read: the same mark with the initial (agentMark), not the bare name.
    if (!pane) return { key: `x|${name ?? slot}`, build: () => agentMark(slot, name ?? slot) }
    const shown = pane ? ui.agents.nameOf(slot) : name ?? slot
    const identity = pane ? identityOf({ kind: pane.kind, name: shown, seed: slot, emblem: ui.panes.personEmblem(slot) }) : undefined
    const mark = identity?.mark
    const key = identity && mark ? `${identity.kind}|${mark.type === 'emblem' ? `e${mark.emblem.name}${mark.emblem.color}${mark.emblem.icon}` : `l${mark.letter}${mark.hue}`}|${shown}` : `x|${shown}`
    const kind = link ? agentLinkKind(slot, agentLinks) : 'person'
    return {
      key: link ? `${key}|${kind}` : key,
      build: () => {
        const box = document.createElement('span')
        box.className = 'aid-view'
        box.title = shown
        if (identity) box.append(identityMark(identity, { compact }))
        const label = document.createElement('span')
        label.className = bare && identity ? 'ip-vh' : 'aid-name'
        label.textContent = shown
        box.append(label)
        if (link) linkAgent(box, slot, shown, agentLinks)
        return box
      },
    }
  }
  // The quick view builds the same shell with no tab: `hasTab` decides, shells are not counted.
  // OpenTabs calls `later` as a method of its deps: called as `this.deps.later`, the browser refuses the native queueMicrotask ("Illegal invocation"), so it gets a plain arrow.
  const openTabs = new OpenTabs({ hasTab: (id) => ui.panes.find(issuePaneId(id)) !== undefined, later: (fn) => queueMicrotask(fn) })
  const padDeps: PadDeps = {
    client, travel,
    openTabs: { isOpen: (id) => openTabs.isOpen(id), onDidChange: (l) => openTabs.onDidChange(l) },
    linkify,
    desks: host.desks,
    agents: { onDidChange: (l) => ui.agents.onDidChange((pane) => { l(pane.slotId) }), chip: ownerChip },
    ...(ui.daemon.onConnected ? { onConnected: (l: () => void) => ui.daemon.onConnected!(l) } : {}),
    openTab: openIssue,
    beginDrag: (id, ev) => ui.panes.beginDragOf(spec(id), ev),
    menu: (id, x, y, opener, extra, via) => { void padMenu(id, x, y, opener, extra, via) },
    create: padCreate,
    askPause: (kind, title) => askPause({
      pick: (spec) => ui.pick.list(spec),
      issues: async () => (await client.list({ limit: 50 })).issues.map((i) => ({ id: i.id, label: issueTitled(i) })),
    }, kind, title),
    menuAt: (x, y, rows, opener) => { ui.menus.context(x, y, rows, opener, ISSUE_MENU) },
    detail: padDetail,
    workflows: {
      detail: padWorkflowDetail,
      apply: (w) => {
        const say = (text: string): void => { ui.toast.show({ text, ms: 5000 }) }
        void applyPicked({ client, pick: (spec) => ui.pick.list(spec), say, disposed: () => false }, w).catch((e: unknown) => { say(e instanceof Error ? e.message : String(e)) })
      },
      confirmRemove: (name) => ui.dialogs.ask(removeDialog(name)).then((a) => a.choice === REMOVE_GO, () => false),
    },
    say: (text) => { ui.toast.show({ text, ms: 5000 }) },
    // A delivery's file in a row opens through the same door as the tab's attachments.
    ...(host.files ? { files: host.files } : {}),
    // A delivery with no attachment: the issue at its item, in a tab by the app's own link (the core places it and asks `reveal`),
    // or in the quick view (the issue's pane lent or built in the card, then the item revealed in it).
    openItem: (issue, item, how) => {
      if (how === 'open') { ui.links.follow({ kind: 'issue', id: issue, item }); return }
      const pane = peekIssue(issue)
      if (pane) reveal(pane, item)
    },
    now: () => Date.now(),
  }

  /** The pad's view while it is made (the tests' door; cleared when the view is disposed). */
  let padLive: IssuesPad | undefined
  /** A workflow in the pad (the link, a chip, the origin of an issue's rules): the pad opens on it; where the pad cannot be made, the tab opens as it always did. */
  const openWorkflowInPad = (id: string): void => {
    ui.pads.open(PAD_ID)
    if (padLive) padLive.showWorkflow(id); else openWorkflow(id)
  }
  /** "Ver todos": the pad on its workflows side, or the list tab where the pad cannot be made. */
  const openWorkflowsInPad = (): void => {
    ui.pads.open(PAD_ID)
    if (padLive) padLive.showWorkflows(); else openWorkflowList()
  }
  ui.test.expose('issuesPad', () => padLive?.testView())
  const travelRow = travelFeed.provide(issuesRow({
    watch: travel,
    count: async () => { const p = await client.list({ closed: true, limit: 1 }, { keep: false }); return p.total + (p.hibernated ?? 0) },
    openTravel: () => { ui.pads.open(PAD_ID); padLive?.openTravel() },
    openIssues: () => { ui.pads.open(PAD_ID) },
    now: () => Date.now(),
  }))

  // ---- the pads "Issue da guia" and "Issue da mesa": ONE issue each (renderer/own-pad.ts). Nothing here runs until a view is made. ------------

  const ownDeps: OwnPadDeps = {
    client,
    // Read again on a new connection, and when the issues open again.
    onConnected: (l) => {
      const subs = [travel.onOpened(l), ...(ui.daemon.onConnected ? [ui.daemon.onConnected(l)] : [])]
      return { dispose: () => { for (const s of subs) s.dispose() } }
    },
    agentOf: (paneId) => chooserHost.agentOf(paneId),
    activePanel: () => ui.panes.deskActiveId(),
    activeDesk: () => ui.desks.activeId(),
    onFocus: (l) => {
      const subs = [ui.panes.onDidChangeActive(() => { l() }), ui.desks.onDidChange(l), ui.agents.onDidChange(() => { l() })]
      return { dispose: () => { for (const s of subs) s.dispose() } }
    },
    pick: (spec) => ui.pick.list(spec),
    openTab: openIssue,
    openPad: (id) => { ui.pads.open(id) },
    setBadge: (id, badge) => { ui.pads.setBadge(id, badge) },
    // The issue's own pane, as the Issues pad's detail builds it; the view mounts it only while it is shown.
    body: (id) => {
      const shell = document.createElement('div')
      shell.className = 'is-shell in-pad'
      const pane = new IssuePane(padIssueHost, id)
      shell.append(pane.element)
      pane.init(paneInit(id, false, paneTitle(titledOf(id))))
      return { element: shell, setVisible: (v) => { pane.setVisible(v) }, hasDraft: () => pane.hasDraft(), dispose: () => { pane.dispose(); shell.remove() } }
    },
  }
  const ownPads = new OwnPads(ownDeps)

  return [
    ui.pads.register({ id: PAD_ID, create: (padHost) => { const pad = new IssuesPad(padHost, padDeps, () => { if (padLive === pad) padLive = undefined }); padLive = pad; return pad } }),
    ui.pads.register({ id: TAB_ISSUE_PAD_ID, create: (padHost) => new OwnPadView('panel', padHost, ownPads, ownDeps) }),
    ui.pads.register({ id: DESK_ISSUE_PAD_ID, create: (padHost) => new OwnPadView('desk', padHost, ownPads, ownDeps) }),
    ui.commands.registerCommand(PAD_OPEN_COMMAND, () => ui.pads.open(PAD_ID)),
    { dispose: () => { acts.dispose(); closeNewIssue(); held?.dispose(); held = undefined } },
    { dispose: () => { openTabs.dispose() } },
    { dispose: () => { asks.dispose() } },
    summaries, heard, closedHeard, presence, placed, chooser, search, newIssueMenu, stripHandle, quotesHandle,
    { dispose: () => { quotes.dispose() } },
    { dispose: () => { strips.dispose(); directory.dispose() } },
    railHeard, reopened, stripsAgain,
    travelRow,
    { dispose: () => { travel.dispose() } },
    { dispose: () => { seals.dispose(); railBadge.dispose(); startReads.clear() } },
    { dispose: () => { client.dispose() } },
    wfWrites, wfSeen, chipsHandle,
    { dispose: () => { chips.dispose(); names.dispose() } },
    // A link opens the workflow in the pad (the pad's own detail); the tab is the way where the pad cannot be made.
    ui.links.registerKind('workflow', {
      open: (id) => { openWorkflowInPad(id) },
      label: (id) => names.nameOf(id),
      copy: (id) => workflowUrl(id),
    }),
    ui.panes.register({
      ...WORKFLOW_LAYOUT, hasSlot: false, icon: 'checks', peek: 'fresh',
      create: () => new WorkflowPaneShell(workflowHost, wlive) as unknown as IContentRenderer,
      tab: {
        describe: (pane) => ({ icon: 'checks', title: isListPane(pane.id) ? LIST_TITLE : tabTitle(names.nameOf(workflowIdOf(pane.params, pane.id) ?? '') ?? pane.title) }),
        onDidChange: (_id, changed) => names.onDidChange(changed),
        close: { label: CLOSE_LABEL, run: (id) => { ui.panes.close(id) } },
      },
      has: (id) => wlive.has(id),
      focus: (id) => { wlive.get(id)?.focus() },
      tabMenu: (id, x, y) => {
        const rows = wlive.get(id)?.menuRows()
        const wf = workflowIdOf(undefined, id)
        ui.menus.context(x, y, rows && rows.length > 0 ? rows : wf ? [{ id: 'issues.swf-copy', icon: 'link', label: 'Copiar link', run: () => { workflowHost.copyLink(wf) } }] : [])
      },
      // A half-written name or rule is not lost by someone else closing the tab (its content's `pending`).
      work: 'content',
    }),
    ui.links.registerKind('issue', {
      // The core places the pane (pad, the asking agent's desk, the quiet sign); this is only the way when it cannot.
      open: (id, _origin, item) => {
        openIssue(id)
        reveal(issuePaneId(id), item)
      },
      pane: (id) => { const s = spec(id); return { type: ISSUE_TYPE, id: s.id, title: s.title, params: s.params } },
      reveal,
      label: titledOf,
      copy: (id) => issueUrl(id),
    }),
    ui.panes.register({
      ...ISSUE_LAYOUT, hasSlot: false, icon: 'flag', peek: 'fresh',
      // The issue's menu has blocks of its own under the identity rows (to discuss | what is set on it): the core keeps the separators.
      keepsMenuSeparators: true,
      create: () => new IssuePaneShell(host, live, asked, openTabs) as unknown as IContentRenderer,
      tab: issueTab({ summary: (id) => client.summary(id), view: (params, summary) => chipView(params, summary, channelEmbeds.list()), watch: (id, changed) => watch.watch(id, changed), news: (s) => hasNews(s, s && news.of(s.id), USER), close: (id) => { ui.panes.close(id) } }),
      has: (id) => live.has(id),
      focus: (id) => { const e = live.get(id)?.element; if (e && !e.contains(document.activeElement)) e.focus({ preventScroll: true }) },
      // The same acts as the header's ⋯. A tab whose content is not alive (not read yet) has only the link.
      tabMenu: (id, x, y) => {
        const issue = issueIdOf(undefined, id)
        if (!issue) return
        const rows = live.get(id)?.menuRows()
        ui.menus.context(x, y, rows && rows.length > 0 ? rows : [{ id: 'issues.copy-link', icon: 'link', label: 'Copiar link', run: () => { copy(issue, undefined) } }])
      },
      // A half-written answer or return note is not lost by someone else closing the tab (its content's `pending`).
      work: 'content',
    }),
  ]
}
