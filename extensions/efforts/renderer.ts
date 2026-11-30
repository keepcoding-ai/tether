// The efforts extension in the app: the Workbench pane (extensions/efforts/renderer/), drawn from the daemon's requests and events.
// The one screen so far; the effort's own pane and the label editor come in the next steps (`openEffort` below is where they plug).
import type { GroupPanelPartInitParameters, IContentRenderer, ITabRenderer } from 'dockview-core'
import type { Disposable, TetherUi, TreePane } from '../../app/renderer/ext-api.ts'
import { quickAbilities, type QuickFrame } from '../../app/renderer/quick-card-rules.ts'
import { channelEmbeds } from '../channels/renderer/embed.ts'
import { PANE_PILL_OPEN } from '../types.ts'
import { tierOf } from '../regency/renderer/layout-rules.ts'
import {
  CMD, EFFORT_COMPONENT, EFFORT_LAYOUT, EFFORT_TAB, EFFORT_TYPE, WORKBENCH_COMPONENT, WORKBENCH_LAYOUT, WORKBENCH_PANE_ID, WORKBENCH_PILL_ID, WORKBENCH_TAB, WORKBENCH_TITLE,
} from './manifest.ts'
import { EffortsClient } from './renderer/client.ts'
import { createLinkedChannels } from './renderer/linked.ts'
import { openCreateDialog } from './renderer/create-dialog.ts'
import { effortEmbeds, type WorkbenchPaneSpec } from './renderer/embed.ts'
import { createEffortSource } from './renderer/embed-source.ts'
import { el } from './renderer/dom.ts'
import { EffortPane } from './renderer/effort-pane.ts'
import { effortIdOf, effortPaneId, effortParams, gestureOf, paneTitle, peekSize, type PeekSize } from './renderer/effort-rules.ts'
import { glyph } from './renderer/glyphs.ts'
import type { EffortHost, OpenHow, WorkbenchHost } from './renderer/host.ts'
import { WorkbenchPane } from './renderer/workbench-pane.ts'
import { defaultState, stateParams } from './renderer/workbench-rules.ts'

export { manifest } from './manifest.ts'

/** How many opens the test hook remembers. */
const OPENED_MAX = 50

type TabMenuOpener = (paneId: string, x: number, y: number) => void

/** Right-click on a tab opens the common tab menu (close, move, copy link...); the core's own tabs do the same through `createTabHeader`. */
function wireTabMenu(element: HTMLElement, paneId: string, open: TabMenuOpener): void {
  element.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); open(paneId, ev.clientX, ev.clientY) })
}

class WorkbenchTab implements ITabRenderer {
  readonly element = el('div', 'ef-tab')
  private readonly close = el('button', 'close')
  private readonly onClose: (paneId: string) => void

  private readonly onMenu: TabMenuOpener

  constructor(onClose: (paneId: string) => void, onMenu: TabMenuOpener) { this.onClose = onClose; this.onMenu = onMenu }

  init(p: GroupPanelPartInitParameters): void {
    const paneId = p.api.id
    wireTabMenu(this.element, paneId, this.onMenu)
    // With a home given (the Regency's desk) the Workbench is a fixed tab there: the pin says so, there is no close.
    if (effortEmbeds.docked()) {
      const pin = el('span', 'ef-tab-pin')
      pin.title = 'Guia fixa da Regência'
      pin.append(glyph('push-pin'))
      this.element.append(glyph('squares-four'), el('span', 'ef-tab-title', WORKBENCH_TITLE), pin)
      return
    }
    this.close.title = 'Fechar painel'
    this.close.setAttribute('aria-label', 'Fechar painel')
    this.close.append(glyph('x'))
    this.close.addEventListener('pointerdown', ev => { ev.stopPropagation() })
    this.close.addEventListener('click', ev => { ev.stopPropagation(); this.onClose(paneId) })
    this.element.append(glyph('squares-four'), el('span', 'ef-tab-title', WORKBENCH_TITLE), this.close)
  }

  dispose(): void {}
}

/** The effort's tab: the flag, the effort's title (it follows the pane's title) and the close button. */
class EffortTab implements ITabRenderer {
  readonly element = el('div', 'ef-tab')
  private readonly title = el('span', 'ef-tab-title')
  private readonly close = el('button', 'close')
  private readonly onClose: (paneId: string) => void

  private readonly onMenu: TabMenuOpener

  constructor(onClose: (paneId: string) => void, onMenu: TabMenuOpener) { this.onClose = onClose; this.onMenu = onMenu }

  init(p: GroupPanelPartInitParameters): void {
    const paneId = p.api.id
    wireTabMenu(this.element, paneId, this.onMenu)
    this.close.title = 'Fechar painel'
    this.close.setAttribute('aria-label', 'Fechar painel')
    this.close.append(glyph('x'))
    this.close.addEventListener('pointerdown', ev => { ev.stopPropagation() })
    this.close.addEventListener('click', ev => { ev.stopPropagation(); this.onClose(paneId) })
    this.title.textContent = p.api.title ?? p.title ?? 'Frente'
    p.api.onDidTitleChange(() => { this.title.textContent = p.api.title ?? '' })
    this.element.append(glyph('flag'), this.title, this.close)
  }

  dispose(): void {}
}

/** The content the core creates before it knows the pane: it builds the effort's pane once `init` names the effort. */
class EffortPaneShell implements IContentRenderer {
  readonly element = el('div', 'ef-shell')
  private pane: EffortPane | undefined
  private readonly host: EffortHost
  private readonly live: Set<EffortPane>

  constructor(host: EffortHost, live: Set<EffortPane>) { this.host = host; this.live = live }

  init(p: GroupPanelPartInitParameters): void {
    const id = effortIdOf(p.params, p.api.id)
    if (!id) return
    this.pane = new EffortPane(this.host, id)
    this.live.add(this.pane)
    this.element.append(this.pane.element)
    this.pane.init(p)
  }

  dispose(): void {
    if (this.pane) { this.live.delete(this.pane); this.pane.dispose() }
    this.pane = undefined
    this.element.remove()
  }
}

export function activate(ui: TetherUi): Disposable[] {
  const client = new EffortsClient(ui.daemon)
  let live: WorkbenchPane | undefined
  const opened: string[] = []
  // The tab and agent facts, read once per change of the world (a card asks for its owner on every paint).
  let treeCache: Map<string, TreePane> | undefined
  const tree = (): Map<string, TreePane> => {
    if (treeCache) return treeCache
    const map = new Map<string, TreePane>()
    try { for (const d of ui.desks.tree().desks) for (const p of d.panes) map.set(p.id, p) } catch { /* the desks do not exist yet */ }
    treeCache = map
    return map
  }

  const effortPanes = new Set<EffortPane>()
  let lastPeek: PeekSize = 'docked'

  /**
   * The entry point of "open this effort": a click opens its tab on the current desk (one per effort: it is revealed again);
   * Alt peeks it over the card, Ctrl asks for the large peek, Space reuses the last size.
   */
  const openEffort = (id: string, how?: OpenHow, fromHome = false): void => {
    opened.push(id)
    if (opened.length > OPENED_MAX) opened.shift()
    const paneId = effortPaneId(id)
    const g = gestureOf(how)
    if (g === 'open') {
      if (ui.panes.find(paneId)) { ui.panes.reveal(paneId); return }
      const spec: WorkbenchPaneSpec = { id: paneId, component: EFFORT_COMPONENT, tabComponent: EFFORT_TAB, title: paneTitle(client.get(id)?.title), params: effortParams(id) }
      // Opened from the Workbench or the Regency, the tab is born on the Regency's desk (pointed at it); else the common affinity.
      if (fromHome && effortEmbeds.docked()?.openEffort(spec)) return
      ui.panes.open(spec)
      return
    }
    lastPeek = peekSize(g, lastPeek)
    const area = how?.over
    // The card grows over the board's area, as far as the tier allows (the Regency's rule); the size the person picks with the card's button is remembered.
    const quick: QuickFrame | undefined = area ? { area, abilities: () => quickAbilities(tierOf(window.innerWidth), false) } : undefined
    ui.panes.peekNew(EFFORT_TYPE, {
      id: paneId, title: paneTitle(client.get(id)?.title), params: effortParams(id),
      ...(area ? { over: area } : {}),
      ...(quick ? { quick, size: lastPeek, onSize: (s: PeekSize) => { lastPeek = s } } : {}),
    })
  }

  const host: WorkbenchHost = {
    client,
    agents: () => ui.agents.list().filter(a => a.alive).map(a => ({ id: a.slotId, name: a.name })),
    nameOf: slotId => ui.agents.nameOf(slotId),
    agentState: slotId => {
      const a = ui.agents.get(slotId)
      if (!a) return undefined
      const p = tree().get(a.paneId)
      return { alive: a.alive && p?.exited !== true, busy: p?.busy === true }
    },
    desks: () => ui.desks.list().map(d => ({ id: d.id, name: d.name })),
    currentDesk: () => ui.desks.activeId(),
    onDidChangeWorld: listener => {
      const fire = (): void => { treeCache = undefined; listener() }
      const subs = [ui.agents.onDidChange(fire), ui.desks.onDidChange(fire), ui.desks.onDidChangeTree(fire)]
      return { dispose: () => { for (const s of subs) s.dispose() } }
    },
    openEffort: (id, how) => { openEffort(id, how, true) },
  }

  let retries = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  // The daemon may not be reachable the moment the pane is restored: a few tries, then the pane's own "Tentar de novo".
  const watch = client.onDidChange(() => {
    if (client.loaded || client.error === undefined || retries >= 3 || retryTimer !== undefined) return
    retries++
    retryTimer = setTimeout(() => { retryTimer = undefined; void client.load() }, 2000)
  })

  const workbenchSpec = (): WorkbenchPaneSpec => ({
    id: WORKBENCH_PANE_ID, component: WORKBENCH_COMPONENT, tabComponent: WORKBENCH_TAB, title: WORKBENCH_TITLE, params: stateParams(defaultState()),
  })
  // With a home given (the Regency's desk), "Abrir a Workbench" reveals it there; else one on the current desk.
  const openLoose = (): void => {
    if (!ui.panes.find(WORKBENCH_PANE_ID)) ui.panes.open(workbenchSpec())
    ui.panes.reveal(WORKBENCH_PANE_ID) // opening alone does not give it the keyboard
  }
  let waitingHome: { dispose(): void } | undefined
  const open = (): void => {
    const home = effortEmbeds.docked()
    if (home) {
      if (home.reveal()) return
      // The Regency only takes the pane once the daemon answered: the person's act waits for that instead of
      // opening a loose pane (which, born without pointing, would be born behind on a queue desk).
      if (waitingHome) return
      client.start()
      const sub = client.onDidChange(() => {
        if (!client.loaded) return
        sub.dispose()
        waitingHome = undefined
        if (!effortEmbeds.docked()?.reveal()) openLoose()
      })
      waitingHome = sub
      return
    }
    openLoose()
  }

  /** "Novo effort" outside the Workbench (the Regency's "+"): the same dialog, over the window. */
  const createEffort = async (opener?: HTMLElement): Promise<void> => {
    client.start()
    const layer = el('div', 'ef-layer')
    document.body.append(layer)
    try {
      await openCreateDialog(layer, {
        agents: host.agents(), desks: host.desks(), labels: client.labels(), desk: host.currentDesk(),
        submit: async v => {
          try {
            await client.request('create', { title: v.title, owner: v.owner, ...(v.desk ? { desk: v.desk } : {}), ...(v.labels.length > 0 ? { labels: v.labels } : {}) })
            return undefined
          } catch (e) { return (e as Error).message || 'Não foi possível criar a frente.' }
        },
      }, opener)
    } finally { layer.remove() }
  }

  const source = createEffortSource({ client, open: (id, how) => { openEffort(id, how, true) }, create: createEffort, workbench: workbenchSpec })
  client.start()

  ui.test.expose('open', open)
  ui.test.expose('snapshot', () => live?.snapshot())
  ui.test.expose('opened', () => [...opened])
  ui.test.expose('request', (name: string, args?: unknown) => client.request(name, args))
  ui.test.expose('openEffort', openEffort)
  ui.test.expose('effort', (id: string) => [...effortPanes].find(p => p.effortId === id)?.snapshot())
  ui.test.expose('peekSize', () => lastPeek)
  const effortHost: EffortHost = {
    client: host.client, agents: host.agents, agentState: host.agentState, desks: host.desks, onDidChangeWorld: host.onDidChangeWorld,
    mountChannel: (div, channelId, opts) => channelEmbeds.mount(div, channelId, opts),
    openFile: p => ui.openers.open(p, { side: false, root: p.replace(/[\\/][^\\/]*$/, '') }),
    openTerminal: async cwd => {
      const r = await ui.create.slot({ deskId: ui.desks.activeId(), kind: 'shell', cwd, front: true })
      return 'error' in r ? r.error : undefined
    },
    copy: text => { ui.shell.writeClipboard(text) },
    openExternal: url => { ui.shell.openExternal(url) },
    pickFolder: () => ui.folders.pickFolder(),
    createDesk: name => ui.desks.create({ name, stay: true }),
  }

  // Tells the channels which of them are an effort's, from the feed already in memory (no request of its own).
  const linked = createLinkedChannels(client)
  const linkedHandle = channelEmbeds.provideLinked(linked)

  return [
    watch,
    linkedHandle,
    { dispose: () => { linked.dispose() } },
    effortEmbeds.publish(source),
    source,
    { dispose: () => { if (retryTimer !== undefined) clearTimeout(retryTimer); client.dispose() } },
    ui.commands.registerCommand(CMD.openWorkbench, (_source, arg) => { if (arg === PANE_PILL_OPEN) open(); else ui.panePills.toggle(WORKBENCH_PILL_ID) }),
    ui.panes.register({
      ...WORKBENCH_LAYOUT, hasSlot: false, icon: 'squares-four',
      create: () => {
        client.start()
        const pane = new WorkbenchPane(host, () => { if (live === pane) live = undefined })
        pane.element.tabIndex = -1 // takes the keyboard when revealed (`focus` below), outside the Tab order
        pane.element.style.outline = 'none'
        live = pane
        return pane as unknown as IContentRenderer
      },
      createTab: () => new WorkbenchTab(id => { ui.panes.close(id) }, (id, x, y) => { ui.panes.showTabMenu(id, x, y) }) as unknown as ITabRenderer,
      has: id => id === WORKBENCH_PANE_ID && live !== undefined,
      // A control of it that already has the keyboard keeps it.
      focus: () => { if (live && !live.element.contains(document.activeElement)) live.element.focus({ preventScroll: true }) },
      tabMenu: (_id, x, y) => {
        if (effortEmbeds.docked()) ui.menus.context(x, y, [{ icon: 'push-pin', label: 'A Bancada é uma guia fixa da Regência', disabled: true, run: () => {} }])
      },
    }),
    ui.panes.register({
      ...EFFORT_LAYOUT, hasSlot: false, icon: 'clipboard-text', peek: 'fresh',
      create: () => {
        client.start()
        return new EffortPaneShell(effortHost, effortPanes) as unknown as IContentRenderer
      },
      createTab: () => new EffortTab(id => { ui.panes.close(id) }, (id, x, y) => { ui.panes.showTabMenu(id, x, y) }) as unknown as ITabRenderer,
      has: id => [...effortPanes].some(p => effortPaneId(p.effortId) === id),
      // The body being edited and a note being written live only in the pane.
      settle: id => [...effortPanes].filter(p => effortPaneId(p.effortId) === id).map(p => p.snapshot()).every(s => !s.body.editing && s.activity.draft.trim() === ''),
      // The common tab menu plus the effort's own row: where its EFFORT.md is (worked out by the daemon when asked).
      tabMenu: (id, x, y) => {
        const effort = [...effortPanes].find(p => effortPaneId(p.effortId) === id)?.effortId
        if (!effort) return
        ui.menus.context(x, y, [{
          icon: 'copy', label: 'Copiar caminho',
          run: () => { void client.request<{ path: string }>('path', { effort }).then(r => { ui.shell.writeClipboard(r.path) }).catch(() => {}) },
        }])
      },
    }),
  ]
}
