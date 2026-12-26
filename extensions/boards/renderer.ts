// The boards extension in the app: the board's tab (extensions/boards/renderer/), drawn from the daemon's requests and its two
// events, the way a link `tether://board/<id>` opens it (the CORE places the pane; this only names it) and the `+`'s type
// Quadros. The pure rules the screen shares with the daemon are filter-rules.ts, which must stay free of zod
// (test/unit/arch.boards-renderer-no-zod.test.ts). Off unless the settings turn the extension on.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { createActionBar } from '../../app/renderer/action-bar.ts'
import { issueActs } from '../issues/renderer/issue-acts-feed.ts'
import type { Disposable, PendingItem, TetherUi } from '../../app/renderer/ext-api.ts'
import { boardUrl, issueUrl } from '../../app/shared/tether-url.ts'
import { BOARD_COMPONENT, BOARD_LAYOUT, BOARD_TAB, BOARD_TYPE } from './manifest.ts'
import { ownerLinks } from './renderer/agent-piece.ts'
import { BoardPane, type BoardHost } from './renderer/board-pane.ts'
import { bornInDesk } from './desk-rules.ts'
import { boardChooser } from './renderer/chooser.ts'
import { desksAndDrawers } from './renderer/desk-names.ts'
import { BoardsClient } from './renderer/client.ts'
import { PlaceDesks } from './renderer/place-desks.ts'
import { boardSearch } from './renderer/search.ts'
import { boardIdOf, boardParams, boardPaneId, boardTitle } from './renderer/pane-rules.ts'
import { boardTab } from './renderer/tabs.ts'
import { boardsRow } from './renderer/travel-row.ts'
import { travelFeed } from '../sync/renderer/travel-feed.ts'
import type { TravelState } from './daemon/travel.ts'

export { manifest } from './manifest.ts'

/** The surface of the header's ⋯ (the menu has no strip). */
const BOARD_MENU = { menu: 'board', label: 'Quadro', strip: false, preset: true } as const

/** The content the core creates before it knows the pane: it builds the board's pane once `init` names the board. */
class BoardPaneShell implements IContentRenderer {
  readonly element = document.createElement('div')
  private pane: BoardPane | undefined
  private readonly host: BoardHost
  private readonly live: Map<string, BoardPane>

  constructor(host: BoardHost, live: Map<string, BoardPane>) {
    this.host = host
    this.live = live
    this.element.className = 'bd-shell'
  }

  init(p: GroupPanelPartInitParameters): void {
    const id = boardIdOf(p.params, p.api.id)
    if (!id) return
    this.pane = new BoardPane(this.host, id)
    this.live.set(p.api.id, this.pane)
    this.element.append(this.pane.element)
    this.pane.init(p)
  }

  /** What closing or moving the board would lose (pane-work.ts): the name being typed in the renaming field. */
  pending(): readonly PendingItem[] {
    return this.pane?.hasDraft() ? [{ id: 'board:rename', label: 'nome do quadro não salvo', movable: false }] : []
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
  const client = new BoardsClient(ui.daemon)
  const live = new Map<string, BoardPane>()
  client.start()

  const copy = (board: string): void => {
    ui.shell.writeClipboard(boardUrl(board))
    ui.toast.show({ text: 'Link copiado', ms: 2500 })
  }
  const desks = new PlaceDesks({
    deskOf: (paneId) => ui.panes.deskOf(paneId),
    activeId: () => ui.desks.activeId(),
    onChange: (fn) => {
      const a = ui.desks.onDidChange(fn), b = ui.desks.onDidChangeTree(fn)
      return { dispose: () => { a.dispose(); b.dispose() } }
    },
  })
  const host: BoardHost = {
    client,
    copyLink: copy,
    tabRows: (paneId) => ui.panes.tabMenuEntries(paneId),
    menu: (x, y, rows, opener) => { ui.menus.context(x, y, rows, opener, BOARD_MENU) },
    bar: (o) => createActionBar({
      entries: o.entries, ...(o.tabRows ? { tabRows: o.tabRows } : {}), label: o.label, surface: { id: BOARD_MENU.menu, label: BOARD_MENU.label }, moreLabel: 'Mais ações do quadro',
      openMenu: (x, y, opener, rows) => { ui.menus.context(x, y, rows ?? o.entries(), opener, BOARD_MENU) },
    }),
    pick: (spec) => ui.pick.list(spec),
    agents: () => ui.agents.list().filter((a) => a.kind !== 'shell').map((a) => ({ slot: a.slotId, name: a.name })),
    nameOf: (slot) => ui.agents.nameOf(slot),
    agentLinks: ownerLinks(ui),
    onOwnerChange: (fn) => {
      const a = ui.agents.onDidChange((p) => { fn(p.slotId) }), b = ui.panes.onDidChangeMarks(fn)
      return { dispose: () => { a.dispose(); b.dispose() } }
    },
    say: (text) => { ui.toast.show({ text, ms: 4000 }) },
    issueActs,
    copyIssue: (issue) => {
      ui.shell.writeClipboard(issueUrl(issue))
      ui.toast.show({ text: 'Link copiado', ms: 2500 })
    },
    follow: (issue) => { ui.links.follow({ kind: 'issue', id: issue }, { navigation: true }) },
    close: (paneId) => { ui.panes.close(paneId) },
    move: (paneId) => { ui.panes.move(paneId) },
    now: () => Date.now(),
    desks,
    deskList: () => desksAndDrawers(ui.desks),
  }

  const spec = (id: string): { id: string; component: string; tabComponent: string; title: string; params: Record<string, unknown> } =>
    ({ id: boardPaneId(id), component: BOARD_COMPONENT, tabComponent: BOARD_TAB, title: boardTitle(client.board(id)?.name), params: boardParams(id) })

  ui.test.expose('boardStats', () => ({ ...client.stats, following: desks.following, listening: client.listening }))
  ui.test.expose('board', (id: string) => (live.get(id) ?? live.get(boardPaneId(id)))?.snapshot())
  // Every place of one board that is open now (a tab, a pad): the pane id and what each one holds.
  ui.test.expose('boardPlaces', (board: string) => [...live].filter(([paneId]) => boardIdOf(undefined, paneId) === board).map(([paneId, p]) => ({ paneId, ...p.snapshot() })))

  const chooser = ui.chooser.source('board', boardChooser({
    boards: () => (client.complete ? Promise.resolve(client.boards()) : client.list()),
    create: (args) => client.create(args),
    inDesk: (place) => bornInDesk(place, (paneId) => ui.panes.deskOf(paneId), ui.desks.list().map((d) => d.id)),
    ask: () => ui.pick.list<string>({
      title: 'Novo quadro', placeholder: 'Nome do quadro', emptyText: 'Digite o nome do quadro.', items: [],
      create: (q) => { const t = q.trim(); return t === '' ? undefined : { value: t, label: `Criar quadro: "${t}"`, icon: 'columns' } },
    }),
    reveal: (board) => { const id = boardPaneId(board); if (!ui.panes.find(id)) return false; ui.panes.reveal(id); return true },
    names: (slot) => (slot === 'user' ? 'você' : ui.agents.nameOf(slot)),
    desks: () => desksAndDrawers(ui.desks),
  }, (id) => client.board(id)?.name))
  const search = ui.search.source(boardSearch({ client, links: ui.links }))
  const travelRow = boardsRow({
    request: (name, args) => ui.daemon.request(name, args),
    onState: (l) => ui.daemon.onEvent<TravelState>('travel', l),
    nameOf: (id) => client.board(id)?.name,
    names: () => (client.complete ? Promise.resolve() : client.list()),
    open: (id) => { const s = spec(id); if (ui.panes.find(s.id)) ui.panes.reveal(s.id); else ui.panes.open(s) },
  })

  return [
    chooser,
    search,
    travelFeed.provide(travelRow), travelRow,
    { dispose: () => { client.dispose() } },
    ui.links.registerKind('board', {
      // The core places the pane (pad, the asking agent's desk, the quiet sign); this is only the way when it cannot.
      open: (id) => {
        const s = spec(id)
        if (ui.panes.find(s.id)) ui.panes.reveal(s.id)
        else ui.panes.open(s)
      },
      pane: (id) => { const s = spec(id); return { type: BOARD_TYPE, id: s.id, title: s.title, params: s.params, many: true } },
      label: (id) => client.board(id)?.name,
      copy: (id) => boardUrl(id),
    }),
    ui.panes.register({
      ...BOARD_LAYOUT, hasSlot: false, icon: 'columns', peek: 'fresh',
      create: () => new BoardPaneShell(host, live) as unknown as IContentRenderer,
      tab: boardTab({
        name: (id) => client.board(id)?.name,
        watch: (id, changed) => client.onBoard(id, () => { changed() }),
        close: (id) => { ui.panes.close(id) },
        rename: (id, name) => { client.set(id, { name }).catch((e: unknown) => { ui.toast.show({ text: e instanceof Error ? e.message : String(e), ms: 4000 }) }) },
      }),
      has: (id) => live.has(id),
      focus: (id) => { const e = live.get(id)?.element; if (e && !e.contains(document.activeElement)) e.focus({ preventScroll: true }) },
      tabMenu: (id, x, y) => {
        const board = boardIdOf(undefined, id)
        if (!board) return
        const rows = live.get(id)?.menuRows()
        ui.menus.context(x, y, rows && rows.length > 0 ? rows : [{ id: 'boards.copy-link', icon: 'link', label: 'Copiar link', run: () => { copy(board) } }])
      },
      // The renaming field lives only in the pane (its content's `pending`).
      work: 'content',
    }),
  ]
}
