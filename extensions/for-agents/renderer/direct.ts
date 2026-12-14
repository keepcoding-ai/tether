// The Direto on the PC (tether de bolso): every terminal agent whose engine declares the Direto (`contributes.remote` with
// `use: 'direct'`) gets a toggle on its pane, an icon of the pane's header (`PaneFace.toggle`) and a row of its menu ("Abrir o Direto" ↔ "Voltar ao
// terminal"), and the command `for-agents.direct`. The face itself is direct-face.ts, mounted by the app only while on screen.
//
// Cost: the menu row is a Set lookup per pane asked; the daemon's feed (three event names) is heard only while at least one face
// is on screen, by one listener each, routed by slot through a Map; a face out of view holds nothing (the app disposes it).
import type { Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { extensionCatalog } from '../../../app/shared/ext-catalog.ts'
import type { ExtensionManifest } from '../../types.ts'
import { DirectFace, directStats } from './direct-face.ts'
import { DIRECT_TEXT as T } from './texts.ts'

export const DIRECT_FACE = 'for-agents.direct'
export const DIRECT_COMMAND = 'for-agents.direct'
const EVENT = { events: 'direct.events', card: 'direct.card', reset: 'direct.reset' } as const

/** The engines (agent kinds) that declare the Direto. */
export function directEngines(list: readonly ExtensionManifest[]): Set<string> {
  const out = new Set<string>()
  for (const m of list) for (const f of m.contributes?.remote ?? []) if (f.use === 'direct') out.add(f.id)
  return out
}

export function direct(ui: TetherUi): Disposable[] {
  const engines = directEngines(extensionCatalog())
  /** The faces on screen, by slot (one face per pane; a pane is one slot). */
  const faces = new Map<string, DirectFace>()
  /** What the person left in the box of a face that went out of view. Only slots she typed in. */
  const drafts = new Map<string, string>()
  let feed: IDisposable[] = []

  /** The pane's agent kind as the pane knows it (its slot), else as the agents' view does. */
  const offered = (paneId: string, kind = ui.panes.describe(paneId)?.agent ?? ui.agents.get(paneId)?.kind): boolean => kind !== undefined && engines.has(kind)
  const isOn = (paneId: string): boolean => ui.panes.faceOf(paneId) === DIRECT_FACE
  const toggle = (paneId: string): void => {
    if (!offered(paneId) && !isOn(paneId)) return
    ui.panes.setFace(paneId, isOn(paneId) ? undefined : DIRECT_FACE)
  }

  const route = <P extends { slot?: unknown }>(run: (f: DirectFace, p: P) => void) => (p: P): void => {
    const f = typeof p?.slot === 'string' ? faces.get(p.slot) : undefined
    if (f) run(f, p)
  }
  /** The feed is heard while a face is on screen, and only then. */
  const listen = (): void => {
    if (feed.length > 0) return
    feed = [
      ui.daemon.onEvent<{ slot?: unknown; events?: unknown[] }>(EVENT.events, route((f, p) => f.onEvents(Array.isArray(p.events) ? p.events : []))),
      ui.daemon.onEvent<{ slot?: unknown; card?: unknown }>(EVENT.card, route((f, p) => f.onCard(p.card))),
      ui.daemon.onEvent<{ slot?: unknown; degraded?: unknown }>(EVENT.reset, route((f, p) => f.onReset(p.degraded === true))),
      ...(ui.daemon.onConnected ? [ui.daemon.onConnected(() => { for (const f of faces.values()) f.reconnect() })] : []),
    ]
  }
  const unlisten = (): void => { for (const d of feed) d.dispose(); feed = [] }

  const row = (paneId: string) => isOn(paneId)
    ? { id: 'for-agents.direct-close', slot: DIRECT_COMMAND, icon: 'terminal-window', label: T.close, tip: T.closeTip, pin: 'icon' as const, run: () => toggle(paneId) }
    : { id: 'for-agents.direct-open', slot: DIRECT_COMMAND, icon: 'chats-circle', label: T.open, tip: T.openTip, pin: 'icon' as const, run: () => toggle(paneId) }

  const face = ui.panes.registerFace(DIRECT_FACE, {
    mount: (host, paneId) => {
      faces.get(paneId)?.dispose()
      listen()
      const f = new DirectFace(host, paneId, {
        ui,
        toTerminal: () => { ui.panes.setFace(paneId, undefined) },
        draftOf: slot => drafts.get(slot) ?? '',
        keepDraft: (slot, text) => { if (text.trim() === '') drafts.delete(slot); else drafts.set(slot, text) },
        gone: x => { if (faces.get(x.slot) === x) faces.delete(x.slot); if (faces.size === 0) unlisten() },
      })
      faces.set(paneId, f)
      return { focus: () => f.focus(), dispose: () => f.dispose() }
    },
    toggle: paneId => (offered(paneId) || isOn(paneId) ? row(paneId) : undefined),
  })

  ui.test.expose('direct', () => ({ engines: [...engines], faces: [...faces.values()].map(f => f.probe()), listening: feed.length > 0, stats: { ...directStats }, drafts: Object.fromEntries(drafts) }))
  return [
    face,
    ui.panes.tabMenu(p => (offered(p.id, p.agent) || isOn(p.id) ? [row(p.id)] : []), { place: 'top' }),
    ui.commands.registerCommand(DIRECT_COMMAND, (_s, arg) => {
      const o = arg as { kind?: unknown; id?: unknown } | undefined
      const id = o && o.kind === 'pane' && typeof o.id === 'string' ? o.id : ui.panes.activeId()
      if (id) toggle(id)
    }),
    toDisposable(() => { for (const f of [...faces.values()]) f.dispose(); unlisten(); drafts.clear() }),
  ]
}
