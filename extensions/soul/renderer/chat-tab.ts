// The Soul chat's pane type and its item of the "+" menu, over the app's services: one feed of tetherd's events for every tab, by
// the chat's id, and the close of a chat whose tab went for good.
import type { AttentionHandle, Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import { toDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { localPairPlace } from '../../channels/renderer/local-panes.ts'
import { createPairMount, type PairMount } from '../../channels/renderer/pair-mount.ts'
import { CHAT_EVENT, CHAT_REQUEST, type SoulChatView } from '../chat-protocol.ts'
import { CHAT_ITEM, CHAT_LAYOUT, CHAT_PREFIX } from '../manifest.ts'
import { ChatPane, type ChatPaneHost } from './chat-pane.ts'
import { chatParamsOf, folderName, type ChatParams } from './chat-source.ts'
import { CHAT_TEXT as T } from './texts.ts'

/** A tab that moves is taken down and built again elsewhere: how long after it went it is taken as closed. */
const GONE_MS = 2000

export function chatTab(ui: TetherUi): Disposable[] {
  /** The panes alive; during a move two may have the same id. */
  const live = new Set<ChatPane>()
  const leaving = new Map<string, ReturnType<typeof setTimeout>>()
  /** The seal of each chat that waits for the person, on its tab and its desk, and the card it is of. */
  const seals = new Map<string, { card: string; seal: AttentionHandle }>()
  let mount: PairMount | undefined
  const of = (id: string): ChatPane | undefined => [...live].find(p => p.id === id)
  const paramsOf = (id: string): ChatParams | undefined => of(id)?.source?.params() ?? chatParamsOf(ui.panes.find(id)?.params)

  /** Whether a tab with this id is anywhere: on a desk, in the drawer, in a pad, or kept in a pad that was not mounted. */
  const placed = (id: string): boolean => {
    if (of(id) || ui.panes.find(id)) return true
    const t = ui.pads.panelFrames.tree()
    return [...t.loose, ...t.elsewhere, ...t.desks.flatMap(d => d.panels)].some(f => f.panes.some(p => p.id === id))
  }

  const host: ChatPaneHost = {
    request: (name, args) => ui.daemon.request(name, args),
    mount: (where, source) => {
      // The other one is not an agent of a slot: the view asks only its kind, for its icon.
      const place = localPairPlace(ui)
      mount ??= createPairMount({ ...place, agent: id => (id.startsWith(CHAT_PREFIX) ? { kind: 'soul' } as ReturnType<typeof place.agent> : place.agent(id)) })
      return mount.mount(where, source)
    },
    left: pane => {
      live.delete(pane)
      const { id } = pane
      if (id === '') return
      clearTimeout(leaving.get(id))
      leaving.set(id, setTimeout(() => {
        leaving.delete(id)
        if (placed(id)) return
        seals.get(id)?.seal.resolve()
        seals.delete(id)
        void ui.daemon.request(CHAT_REQUEST.close, { chat: id }).catch(() => { /* tetherd away: it lets go of the chat by itself */ })
      }, GONE_MS))
    },
    changed: pane => {
      const waits = pane.waits()
      const had = seals.get(pane.id)
      if (had?.card === waits?.id) return
      had?.seal.resolve()
      seals.delete(pane.id)
      if (waits) seals.set(pane.id, { card: waits.id, seal: ui.attention.raise({ paneId: pane.id, message: waits.title }) })
    },
  }

  const route = <P extends { chat?: unknown }>(run: (p: P, pane: ChatPane) => void) => (p: P): void => {
    for (const pane of live) if (pane.id === p?.chat) run(p, pane)
  }

  const optionsOf = (params: ChatParams, id = `${CHAT_PREFIX}${crypto.randomUUID()}`) => CHAT_LAYOUT.optionsOf({ id, title: folderName(params.folder), params: { ...params } })

  ui.test.expose('soulChat', () => [...live].map(p => ({ id: p.id, ...p.snapshot() })))
  ui.test.expose('openChat', (folder: string): void => { ui.panes.open(optionsOf({ folder })) })
  return [
    ui.panes.register({
      ...CHAT_LAYOUT,
      hasSlot: false,
      icon: 'chats-circle',
      create: () => { const pane = new ChatPane(host); live.add(pane); return pane },
      has: id => id.startsWith(CHAT_PREFIX) && of(id) !== undefined,
      work: 'content',
      focus: id => { of(id)?.focusBox() },
      cwdOf: id => paramsOf(id)?.folder,
      tab: {
        describe: pane => ({ icon: 'chats-circle', title: pane.title ?? CHAT_LAYOUT.optionsOf({ id: pane.id }).title! }),
        close: { label: T.close, run: id => { ui.panes.close(id) } },
      },
      closedEntry: id => {
        const params = paramsOf(id)
        if (!params) return undefined
        // Another id: the chat of the old one is being closed.
        return { key: id, reopen: () => { ui.panes.open(optionsOf(params)); return true } }
      },
    }),
    ui.chooser.resolve(CHAT_ITEM, async cwd => (cwd ? { options: optionsOf({ folder: cwd }) } : { error: T.noFolder })),
    ui.daemon.onEvent<{ chat?: unknown; epoch?: unknown; events?: unknown }>(CHAT_EVENT.lines, route((p, pane) => { pane.source?.linesEvent(p) })),
    ui.daemon.onEvent<{ chat?: unknown; view: SoulChatView }>(CHAT_EVENT.view, route((p, pane) => { pane.source?.viewEvent(p.view) })),
    ui.daemon.onEvent<{ chat?: unknown; degraded?: unknown }>(CHAT_EVENT.reset, route((p, pane) => { pane.source?.resetEvent(p) })),
    ...(ui.daemon.onConnected ? [ui.daemon.onConnected(() => { for (const p of live) p.source?.reconnect() })] : []),
    toDisposable(() => { for (const t of leaving.values()) clearTimeout(t); leaving.clear(); mount?.dispose(); mount = undefined }),
  ]
}
