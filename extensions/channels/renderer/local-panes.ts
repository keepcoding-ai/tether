// The channel's view in the app: the host the view runs on here (`TetherUi`, the extension's ipc with the main process and
// the marks, passed through as they are), its tab in the dockview, the pane type, the palette's commands and the test
// hooks. The view itself (channel-pane.ts) knows only the `ChannelHost`.
import { delayMsOf, SEND_DELAY_DEFAULT, SEND_DELAY_KEY } from './send-delay.ts'
import type { AddPanelOptions, IContentRenderer } from 'dockview-core'
import type { ContextMenuEntry, ContextMenuRow, Disposable, PaneTabSpec, PickItem, TetherUi } from '../../../app/renderer/ext-api.ts'
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { paneStateOf, type PaneState } from '../../../app/shared/pane-state.ts'
import type { TargetState } from '../rules.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import type { ChannelsIpc } from '../ipc.ts'
import { CHANNEL_COMPONENT, CHANNEL_PANE_PREFIX, CHANNEL_TAB, channelIdOfPane, channelPaneId, manifest } from '../manifest.ts'
import { POLL_COMMAND_ID, REACT_COMMAND, createChannelViews, type ChannelView, type PaneSnapshot } from './channel-pane.ts'
import { channelTabMarks } from './channel-tab-rules.ts'
import { BROADCAST_TEXT, channelLabel, packTagId, sealKey, STATE_WORDS, targetPage, targetTags, WAVES, type BroadcastAgent, type Seal } from './broadcast-rules.ts'
import { channelEmbeds, type EmbeddedChannel, type EmbedOptions, type OutsideQuote } from './embed.ts'
import { createBusyBoard } from './busy-board.ts'
import { createActionBar } from '../../../app/renderer/action-bar.ts'
import type { ChannelHost, ChannelHostBroadcast } from './host.ts'
import type { Marks } from './marks.ts'
import { readNotifyLevel, writeNotifyLevel } from './notify-rules.ts'
import { FIVE } from './reactions.ts'

export interface ChannelPanes {
  disposables: Disposable[]
  /** Opens the channel's pane, or brings the one that exists forward (P3). */
  open(channelId: string, name?: string): void
  /** The channel pane's options (the chooser puts it in an empty pane's place). */
  optionsOf(channelId: string, name?: string): AddPanelOptions
  /** Opens the channel as a tab on a desk out of view, without switching desks or taking the keyboard; false when refused (desk unknown, or the channel already has a tab). */
  openOn(channelId: string, deskId: string, name?: string): boolean
  /** "Abrir o canal da mesa X": born in X (here when X is gone) and the person goes there; an open channel is brought forward. */
  openAtDesk(channelId: string, deskId: string, name?: string): void
  snapshot(channelId: string): PaneSnapshot | undefined
  /** The channel's view outside the dockview (the Regency's centre): the same view as the tab, with no tab of its own. */
  mountEmbed(host: HTMLElement, channelId: string, opts?: EmbedOptions): EmbeddedChannel
  /** Goes to a speech of a channel (id or name); false when the channel is unknown. */
  openSpeech(channel: string, seq: number): boolean
  /** Shows a speech of a channel in the quick view (no tab made); false when the channel is unknown or the card cannot open. */
  peekSpeech(channel: string, seq: number): boolean
  /** Opens a channel (id or name) with an outside quote in its box, by the channel link's door; false when it could not. */
  openWithQuote(channel: string, quote: OutsideQuote): boolean
  /** Opens a channel with no tab in the quick view (with an outside quote in its box when given); one with a tab is gone to. */
  peek(channel: string, quote?: OutsideQuote): boolean
  /**
   * The member's menu of a channel's view, for the rows of its members' box: found once per box (the view of the channel, tab
   * first), then asked per row. Undefined when the channel has no view here (the box then draws no "⋯").
   */
  memberMenu(channelId: string): ((memberId: string, at?: { x: number; y: number }) => ContextMenuRow[] | undefined) | undefined
}

const windowStorage = (): Storage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

/** The broadcast's part of the host: the tree read once per call, the core's rich box and list. */
function broadcastHost(ui: TetherUi): ChannelHostBroadcast {
  const agents = (): BroadcastAgent[] => {
    const at = new Map<string, { desk: { id: string; name: string }; state: TargetState | undefined }>()
    for (const d of ui.desks.tree().desks) {
      for (const p of d.panes) {
        const v = paneStateOf({ attention: p.attention, busy: p.busy, asleep: p.asleep, suspended: p.suspended, exited: p.exited, deskAsleep: d.asleep })
        at.set(p.id, { desk: { id: d.id, name: d.name }, state: v.mark === 'ended' ? undefined : v.state === 'asleep' ? 'asleep' : v.state === 'suspended' ? 'suspended' : 'live' })
      }
    }
    return ui.agents.list().map((a): BroadcastAgent => {
      const f = at.get(a.slotId)
      const state = f ? f.state : a.alive ? 'live' : undefined
      return { id: a.slotId, name: a.name, kind: a.kind, ...(f ? { desk: f.desk } : {}), ...(state ? { state } : {}) }
    })
  }
  const PANE_OF: Record<TargetState, PaneState> = { live: 'idle', suspended: 'suspended', asleep: 'asleep' }
  const itemOf = (a: BroadcastAgent): PickItem<string> => {
    const emblem = ui.panes.personEmblem(a.id)
    return {
      value: a.id, label: `${a.name} · ${a.kind}`, engine: a.kind, letter: a.name.charAt(0).toUpperCase() || '?', hue: hueOf(a.id),
      detail: a.desk ? BROADCAST_TEXT.desk(a.desk.name) : BROADCAST_TEXT.noDesk, ...(a.state ? { state: PANE_OF[a.state] } : {}), ...(emblem ? { emblem } : {}),
    }
  }
  return {
    agents,
    pickTarget: o => {
      const byId = new Map(o.agents.map(a => [a.id, a] as const))
      return ui.pick.many<string>({
        title: o.title, placeholder: BROADCAST_TEXT.boxPlaceholder, emptyText: BROADCAST_TEXT.boxEmpty, items: [],
        confirmLabel: BROADCAST_TEXT.boxUse, confirmHint: BROADCAST_TEXT.boxUseHint,
        tags: targetTags(o.agents, o.packs), ...(o.packOn !== undefined ? { tagsOn: [packTagId(o.packOn)] } : {}),
        marked: o.marked.flatMap(id => { const a = byId.get(id); return a ? [itemOf(a)] : [] }),
        page: q => { const r = targetPage(o.agents, o.packs, q); return Promise.resolve({ items: r.items.map(itemOf), ...(r.next !== undefined ? { next: r.next } : {}) }) },
      })
    },
    pickSeal: async list => {
      const desks = new Map<string, string>()
      for (const a of list) if (a.desk && !desks.has(a.desk.id)) desks.set(a.desk.id, a.desk.name)
      const seals = new Map<string, Seal>()
      const items: PickItem<string>[] = []
      for (const [id, name] of desks) { const s: Seal = { kind: 'desk', id, name }; seals.set(sealKey(s), s); items.push({ value: sealKey(s), label: BROADCAST_TEXT.desk(name), icon: 'squares-four', group: BROADCAST_TEXT.sealGroups.desk }) }
      for (const st of WAVES) { const s: Seal = { kind: 'state', state: st }; seals.set(sealKey(s), s); items.push({ value: sealKey(s), label: STATE_WORDS[st], state: PANE_OF[st], group: BROADCAST_TEXT.sealGroups.state }) }
      for (const a of list) { const s: Seal = { kind: 'name', id: a.id, name: a.name }; seals.set(sealKey(s), s); items.push({ ...itemOf(a), value: sealKey(s), group: BROADCAST_TEXT.sealGroups.agent }) }
      const key = await ui.pick.list<string>({ title: BROADCAST_TEXT.sealPick.title, placeholder: BROADCAST_TEXT.sealPick.placeholder, emptyText: BROADCAST_TEXT.sealPick.empty, items })
      return key === undefined ? undefined : seals.get(key)
    },
  }
}

/** The app as the channel's view sees it: every member is the app's own call, unchanged. */
export function localChannelHost(ui: TetherUi, marks: Marks, channelList: () => readonly ChannelSummary[]): ChannelHost {
  // Attaching files (A1): main looks at the files and stages a pasted print; the daemon copies them on `say`.
  const filesIpc = ui.ipc<ChannelsIpc>()
  return {
    broadcast: broadcastHost(ui),
    request: (name, args) => ui.daemon.request(name, args),
    retrier: again => ui.daemon.retrier(again),
    onEvent: (name, listener) => ui.daemon.onEvent(name, listener),
    toast: spec => { ui.toast.show(spec) },
    marks,
    channels: channelList,
    notify: { get: id => readNotifyLevel(windowStorage(), id), set: (id, level) => writeNotifyLevel(windowStorage(), id, level) },
    star: (channelId, on) => channelEmbeds.star(channelId, on),
    strip: { of: id => channelEmbeds.stripOf(id), onDidChange: (id, listener) => channelEmbeds.onDidChangeStrip(id, listener) },
    bits: { find: text => channelEmbeds.findBits(text), draw: (token, slot) => channelEmbeds.drawBit(token, slot) },
    agent: id => ui.agents.get(id),
    busy: createBusyBoard(ui),
    personEmblem: id => ui.panes.personEmblem(id),
    onDidChangeEmblems: listener => ui.panes.onDidChangeMarks(listener),
    moderatorName: () => ui.settings.get<string>('moderatorName'),
    sendDelay: () => delayMsOf(ui.settings.get<string>(SEND_DELAY_KEY) ?? SEND_DELAY_DEFAULT),
    files: {
      inspect: paths => filesIpc.invoke('inspect', paths),
      pick: () => filesIpc.invoke('pick'),
      stageImage: name => filesIpc.invoke('stageImage', name),
      discard: paths => { void filesIpc.invoke('discard', paths).catch(() => undefined) },
      pathOf: file => window.tether.pathForFile(file),
      look: paths => filesIpc.invoke('look', paths),
      view: path => filesIpc.invoke('view', path),
    },
    follow: (target, opts) => ui.links.follow(target, opts),
    resolvePath: candidate => ui.links.resolvePath(candidate),
    linkMenu: (x, y, target) => { ui.links.showMenu(x, y, target) },
    linkElement: (target, opts) => ui.links.element(target, opts),
    menu: (x, y, entries, opener, surface) => ui.menus.context(x, y, entries, opener, surface),
    // The speech's hover bar is the core's action bar: its pins are the person's (and the preset the rows declare) on the surface.
    actionBar: o => createActionBar({
      entries: o.entries, label: o.label, moreLabel: o.moreLabel, surface: o.surface, openMenu: o.openMenu,
      ...(o.tabRows ? { tabRows: o.tabRows } : {}),
      ...(o.moreClass ? { moreClass: o.moreClass } : {}),
      ...(o.onRefresh ? { onRefresh: o.onRefresh } : {}),
      ...(o.moreButton ? { moreButton: o.moreButton } : {}),
      ...(o.actions ? { actions: o.actions } : {}),
    }),
    ask: spec => ui.dialogs.ask(spec),
    run: (command, args) => ui.commands.run(command, args),
    peek: paneId => ui.panes.peek(paneId),
    copyLink: paneId => ui.panes.copyLink(paneId),
    identityMenu: (paneId, at) => ui.panes.identityMenu(paneId, { at }),
    movePane: paneId => ui.panes.move(paneId),
    closePane: paneId => ui.panes.close(paneId),
    tabMenu: (paneId, x, y, opener) => ui.panes.showTabMenu(paneId, x, y, opener),
    tabRows: paneId => ui.panes.tabMenuEntries(paneId),
    writeClipboard: text => ui.shell.writeClipboard(text),
    keyTable: () => ui.keybindings.table(),
  }
}

export function createChannelPanes(ui: TetherUi, marks: Marks, channelList: () => readonly ChannelSummary[] = () => []): ChannelPanes {
  const views = createChannelViews(localChannelHost(ui, marks, channelList))
  const type = manifest.contributes!.paneTypes![0]!
  const { paneOf, tabOf } = views

  // The channel's tab is the core's: this gives it the title and the marks (the quiet ring for lines nobody has seen, the counter
  // for what waits for her); the core draws them, and the tab menu is the type's `tabMenu` below.
  const tab: PaneTabSpec = {
    describe: pane => {
      const channelId = channelIdOfPane(pane.id)
      const m = marks.of(channelId)
      return {
        icon: 'chats-circle',
        title: pane.title ?? `#${channelId}`,
        marks: channelTabMarks({ unread: m.unread, toMe: m.toMe, asks: marks.asksOf(channelId).length, owed: marks.owedOf(channelId).length }),
      }
    },
    onDidChange: (_id, changed) => marks.onDidChange(changed),
    close: { label: 'Fechar painel', run: id => { ui.panes.close(id) } },
  }

  // The tab says `!nome` for a broadcast and `#nome` for the rest (the directory knows the kind; one lookup per opening).
  const titleOf = (channelId: string, name?: string): string => {
    const c = channelList().find(x => x.id === channelId)
    return c ? channelLabel(c) : `#${name ?? channelId}`
  }
  const paneOptions = (channelId: string, name?: string) =>
    ({ id: channelPaneId(channelId), component: CHANNEL_COMPONENT, tabComponent: CHANNEL_TAB, title: titleOf(channelId, name), params: { channelId } })
  const open = (channelId: string, name?: string): void => {
    const id = channelPaneId(channelId)
    if (ui.panes.find(id)) { ui.panes.reveal(id); return }
    ui.panes.open(paneOptions(channelId, name))
  }
  const openOn = (channelId: string, deskId: string, name?: string): boolean => {
    if (ui.panes.find(channelPaneId(channelId))) return false
    return ui.panes.openOnDesk(paneOptions(channelId, name), deskId) !== undefined
  }

  const openAtDesk = (channelId: string, deskId: string, name?: string): void => {
    const id = channelPaneId(channelId)
    if (!ui.panes.find(id) && !ui.panes.openOnDesk(paneOptions(channelId, name), deskId, { front: true })) ui.panes.open(paneOptions(channelId, name))
    ui.panes.reveal(id)
  }

  // The palette's rows to react to the focused speech (what has a key has a menu): they act on the channel pane that is active.
  const activeChannelPane = (): ChannelView | undefined => {
    const id = ui.panes.activeId()
    return id !== undefined && id.startsWith(CHANNEL_PANE_PREFIX) ? tabOf(channelIdOfPane(id)) : undefined
  }

  const inChannel = (ctx: { paneType?: string }): boolean => ctx.paneType === type.id
  const reactRows = [
    { id: REACT_COMMAND, title: 'Reagir à fala focada…', run: (p: ChannelView) => p.reactFocused(undefined) },
    { id: `${REACT_COMMAND}.last`, title: 'Reagir à última fala…', run: (p: ChannelView) => p.reactFocused(undefined, true) },
    ...FIVE.map(f => ({
      id: `${REACT_COMMAND}.${f.name}`, title: `Reagir à fala focada: ${f.emoji} ${f.label}`, run: (p: ChannelView) => p.reactFocused(f.emoji),
    })),
  ]

  const disposables: Disposable[] = [
    // The palette's row to open a poll (what has a key has a menu): it acts on the channel pane that is active.
    ui.commands.register({
      id: POLL_COMMAND_ID, title: 'Abrir enquete…', group: 'Canais', icon: 'chats-circle', when: inChannel,
      run: (): void => { activeChannelPane()?.openPollForm() },
    }),
    ui.commands.register(...reactRows.map(r => ({
      id: r.id, title: r.title, group: 'Canais', icon: 'chats-circle', when: inChannel, ignoreRepeat: true,
      run: (): void => { const p = activeChannelPane(); if (p) r.run(p) },
    }))),
    ui.panes.register({
      ...type, hasSlot: false, icon: 'chats-circle',
      create: () => new views.View() as unknown as IContentRenderer,
      tab,
      has: id => id.startsWith(CHANNEL_PANE_PREFIX) && tabOf(channelIdOfPane(id)) !== undefined,
      // A speech or a poll being written lives only in the box.
      settle: id => {
        const box = tabOf(channelIdOfPane(id))?.snapshot().composer
        return !box || (box.text.trim() === '' && box.attach.chips.length === 0 && !box.poll.open)
      },
      // The channel's one menu, from `channelMenu` (texts.ts): the tab's right click and the bar's "⋯" both land here.
      // The menu takes headings (the core's `fromExtMenu`); only the declared parameter type of `context` leaves them out.
      tabMenu: (id, x, y) => ui.menus.context(x, y, (tabOf(channelIdOfPane(id))?.menuRows(id) ?? []) as ContextMenuEntry[]),
    }),
    ...views.disposables,
  ]

  // Test hooks: text and flags of a pane, plus the minimum to drive it (open, scroll, ask the daemon as the app does).
  // Read at window.__tether.ext.channels.<name>.
  ui.test.expose('open', open)
  ui.test.expose('view', (channelId: string): PaneSnapshot | undefined => paneOf(channelId)?.snapshot())
  // The embedded view of a channel (the Regency's centre), apart from its tab.
  ui.test.expose('embedView', (channelId: string): PaneSnapshot | undefined => views.embedOf(channelId)?.snapshot())
  ui.test.expose('wearEmblem', (paneId: string, emblemId: string | undefined): void => { ui.panes.find(paneId)?.api.updateParameters({ emblem: emblemId }) })
  ui.test.expose('kept', (channelId: string): boolean => views.isKept(channelId))
  ui.test.expose('scrollTo', (channelId: string, top: number): void => paneOf(channelId)?.scrollTo(top))
  ui.test.expose('loadOlder', (channelId: string): Promise<void> => paneOf(channelId)?.olderNow() ?? Promise.resolve())

  /** The quick view's view of a channel: built for the card (no tab), or the one the card already shows. */
  const peekView = (c: ChannelSummary): boolean => ui.panes.peekNew(type.id, { id: channelPaneId(c.id), title: channelLabel(c), params: { channelId: c.id } }) !== undefined
  return { disposables, open, optionsOf: paneOptions, openOn, openAtDesk, snapshot: channelId => paneOf(channelId)?.snapshot(), mountEmbed: views.mountEmbed, openSpeech: views.openSpeech, openWithQuote: views.openWithQuote,
    peekSpeech: (channel, seq) => views.peekSpeech(channel, seq, peekView),
    peek: (channel, quote) => views.peek(channel, quote, id => ui.panes.find(channelPaneId(id)) !== undefined, peekView),
    memberMenu: channelId => {
      const view = paneOf(channelId)
      return view ? (memberId, at) => view.memberMenuRows(memberId, at) : undefined
    },
  }
}
