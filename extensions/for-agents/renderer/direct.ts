// The Direto on the PC (tether de bolso): every terminal agent whose engine declares the Direto (`contributes.remote` with
// `use: 'direct'`), or derived from one that does, gets a toggle on its pane, an icon of the pane's header (`PaneFace.toggle`) and a row of its menu ("Abrir o Direto" ↔ "Voltar ao
// terminal"), and the command `for-agents.direct`. The face is the channel's own view over the agent's conversation (one chat:
// channels/renderer/pair-host.ts, through the channels' feed `mountPair`), mounted by the app only while on screen; the
// conversation itself is direct-source.ts. The view is the channels' piece imported as is (pair-mount.ts), not their extension:
// with the Canais extension on, its mount is used (it attaches files through the channels' main side); off, the Direto mounts the
// same piece itself over the app's screen services (local-panes.ts `localPairPlace`), with no clip.
//
// Cost: the menu row is a Set lookup per pane asked; the daemon's feed (three event names) is heard only while at least one face
// is on screen, by one listener each, routed by slot through a Map; a face out of view holds nothing (the app disposes it).
import type { Disposable, TetherUi } from '../../../app/renderer/ext-api.ts'
import { offers } from '../../../app/renderer/afar-offer.ts'
import { derivedAgent } from '../../../app/renderer/derived-agents.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { channelEmbeds } from '../../channels/renderer/embed.ts'
import { localPairPlace } from '../../channels/renderer/local-panes.ts'
import { createPairMount, type MountedPair, type PairMount } from '../../channels/renderer/pair-mount.ts'
import { manifests } from '../../index.manifests.ts'
import type { ExtensionManifest } from '../../types.ts'
import { directSource, directStats, type DirectSource } from './direct-source.ts'
import { DIRECT_TEXT as T } from './texts.ts'

export const DIRECT_FACE = 'for-agents.direct'
export const DIRECT_COMMAND = 'for-agents.direct'
const EVENT = { events: 'direct.events', card: 'direct.card', reset: 'direct.reset', control: 'direct.control' } as const

/** The engines (agent kinds) that declare the Direto. */
export function directEngines(list: readonly ExtensionManifest[]): Set<string> {
  const out = new Set<string>()
  for (const m of list) for (const f of m.contributes?.remote ?? []) if (f.use === 'direct') out.add(f.id)
  return out
}

/**
 * Whether an agent kind has the Direto: an engine that declares it, or a derived agent (src/agents/derived.ts) whose base
 * does. `baseOf` is the derived agent's base, undefined for any other kind.
 */
export function hasDirect(engines: ReadonlySet<string>, kind: string | undefined, baseOf: (kind: string) => string | undefined): boolean {
  if (kind === undefined) return false
  if (engines.has(kind)) return true
  const base = baseOf(kind)
  return base !== undefined && engines.has(base)
}

export function direct(ui: TetherUi): Disposable[] {
  const engines = directEngines(ui.extensions.on())
  /** The faces on screen, by slot (one face per pane; a pane is one slot): the conversation and the view drawing it. */
  const faces = new Map<string, { source: DirectSource; view: MountedPair; stopped?: HTMLElement }>()
  let feed: IDisposable[] = []
  /** The Direto's own mount of the channel's view, made the first time one is mounted with the Canais extension off. */
  let own: PairMount | undefined

  /** The pane's agent kind as the pane knows it (its slot), else as the agents' view does; a derived agent goes by its base. */
  const offered = (paneId: string, kind = ui.panes.describe(paneId)?.agent ?? ui.agents.get(paneId)?.kind): boolean => hasDirect(engines, kind, k => derivedAgent(k)?.base)
  const isOn = (paneId: string): boolean => ui.panes.faceOf(paneId) === DIRECT_FACE
  const toggle = (paneId: string): void => {
    if (!offered(paneId) && !isOn(paneId)) return
    ui.panes.setFace(paneId, isOn(paneId) ? undefined : DIRECT_FACE)
  }

  const route = <P extends { slot?: unknown }>(run: (s: DirectSource, p: P) => void) => (p: P): void => {
    const f = typeof p?.slot === 'string' ? faces.get(p.slot) : undefined
    if (f) run(f.source, p)
  }
  /** The house let this conversation go to open another: it stays as it was, says so, and comes back at a click. */
  const stop = (slot: string): void => {
    const f = faces.get(slot)
    if (!f || f.stopped) return
    const bar = document.createElement('div'), words = document.createElement('span'), again = document.createElement('button')
    bar.className = 'fa-row fa-stopped'
    bar.setAttribute('role', 'status')
    words.className = 'fa-grow'
    words.textContent = T.stopped
    again.type = 'button'
    again.className = 'fa-btn'
    again.textContent = T.follow
    again.addEventListener('click', () => resume(slot, f))
    bar.append(words, again)
    f.stopped = bar
    f.view.element.prepend(bar)
  }
  /** Opens it again; a stopped one whose open does not happen says it is stopped again. */
  const resume = (slot: string, f: { source: DirectSource; stopped?: HTMLElement }): void => {
    const was = f.stopped !== undefined
    f.stopped?.remove()
    f.stopped = undefined
    f.source.reconnect(was ? () => { if (faces.get(slot) === f) stop(slot) } : undefined)
  }
  /** The feed is heard while a face is on screen, and only then. */
  const listen = (): void => {
    if (feed.length > 0) return
    feed = [
      ui.daemon.onEvent<{ slot?: unknown; events?: unknown[] }>(EVENT.events, route((s, p) => s.feed(Array.isArray(p.events) ? p.events : []))),
      ui.daemon.onEvent<{ slot?: unknown; card?: unknown }>(EVENT.card, route((s, p) => s.cardEvent(p.card))),
      ui.daemon.onEvent<{ slot?: unknown }>(EVENT.control, route((s, p) => s.controlEvent(p))),
      ui.daemon.onEvent<{ slot?: unknown; degraded?: unknown }>(EVENT.reset, route((s, p) => s.reset(p.degraded === true))),
      ...(ui.daemon.onConnected ? [ui.daemon.onConnected(() => { for (const [slot, f] of faces) resume(slot, f) })] : []),
    ]
  }
  const unlisten = (): void => { for (const d of feed) d.dispose(); feed = [] }

  const row = (paneId: string) => isOn(paneId)
    ? { id: 'for-agents.direct-close', slot: DIRECT_COMMAND, icon: 'terminal-window', label: T.close, tip: T.closeTip, pin: 'icon' as const, run: () => toggle(paneId) }
    : { id: 'for-agents.direct-open', slot: DIRECT_COMMAND, icon: 'chats-circle', label: T.open, tip: T.openTip, pin: 'icon' as const, run: () => toggle(paneId) }

  const face = ui.panes.registerFace(DIRECT_FACE, {
    mount: (host, paneId) => {
      const had = faces.get(paneId)
      if (had) { faces.delete(paneId); had.view.dispose() }
      const source = directSource(paneId, {
        request: (name, args) => ui.daemon.request(name, args),
        released: stop,
        name: () => ui.agents.nameOf(paneId),
        ...(offers(DIRECT_COMMAND) ? { back: { label: T.toTerminal, run: () => { ui.panes.setFace(paneId, undefined) } } } : {}),
        interrupts: true,
        controls: true,
        keys: true,
        replies: true,
      })
      const view = channelEmbeds.mountPair(host, source) ?? (own ??= createPairMount(localPairPlace(ui))).mount(host, source)
      view.element.classList.add('fa-direct')
      view.element.dataset.slot = paneId
      faces.set(paneId, { source, view })
      listen()
      let gone = false
      return {
        focus: () => view.focus(),
        dispose: () => {
          if (gone) return
          gone = true
          if (faces.get(paneId)?.view === view) faces.delete(paneId)
          view.dispose()
          if (faces.size === 0) unlisten()
        },
      }
    },
    toggle: paneId => (offered(paneId) || isOn(paneId) ? row(paneId) : undefined),
    standsForTerminal: paneId => offered(paneId),
  })

  /** What the tests read of a face: the conversation's state and what the view draws of it. */
  const probe = (f: { source: DirectSource; view: MountedPair }) => {
    const s = f.source.probe()
    const v = f.view.snapshot()
    const rows = (v?.rows ?? []).filter(r => r.kind === 'say' || r.kind === 'notice')
    return { ...s, loaded: s.loaded && v?.loaded === true, rows: rows.length, built: v?.built ?? 0, draft: v?.composer?.text ?? '', error: v?.composer?.error ?? '' }
  }
  ui.test.expose('direct', () => {
    const list = [...faces.values()]
    return { engines: [...engines], faces: list.map(probe), listening: feed.length > 0, stats: { ...directStats, rowsBuilt: list.reduce((n, f) => n + (f.view.snapshot()?.built ?? 0), 0) } }
  })
  return [
    face,
    ui.panes.tabMenu(p => (offered(p.id, p.agent) || isOn(p.id) ? [row(p.id)] : []), { place: 'top' }),
    ui.commands.registerCommand(DIRECT_COMMAND, (_s, arg) => {
      const o = arg as { kind?: unknown; id?: unknown } | undefined
      const id = o && o.kind === 'pane' && typeof o.id === 'string' ? o.id : ui.panes.activeId()
      if (id) toggle(id)
    }),
    toDisposable(() => { for (const f of [...faces.values()]) f.view.dispose(); faces.clear(); unlisten(); own?.dispose(); own = undefined }),
  ]
}
