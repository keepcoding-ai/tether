// The remote extension in the app (RR2.2): the state icon of the top bar (off / on with nobody / N devices connected; a
// click brings "Aparelhos" forward: the Regency's Sistema when it is on, else the extension's own screen), and the "Aparelhos" view the Regency embeds through the feed
// (renderer/embed.ts). The status is asked of the daemon half (`remote.status`): every few seconds, faster while the view
// is on screen, and right after each act. The pairing requests (pair.*) go only from this screen (E-7): the daemon refuses
// them from anything but the app.
import type { Disposable, TetherUi } from '../../app/renderer/ext-api.ts'
import { STATUS_ID } from './manifest.ts'
import { liveCount, remoteIcon, type RemoteIcon, type RemoteStatusInput } from './rules.ts'
import { afarIcon, type AfarIcon, type AfarPane } from './renderer/afar-icon.ts'
import { DevicesView } from './renderer/devices-view.ts'
import { remoteEmbeds } from './renderer/embed.ts'
import { DevicesPane, devicesTab } from './renderer/devices-pane.ts'
import { DEVICES_LAYOUT } from './layouts.ts'
import type { RemoteChannels } from './ipc.ts'
import { SHOW_DEVICES } from './manifest.ts'

export { manifest } from './manifest.ts'

const POLL_MS = 5_000
const POLL_SHOWN_MS = 1_500
const PAIR_TICK_MS = 500

export function activate(ui: TetherUi): Disposable[] {
  let status: RemoteStatusInput | undefined
  let shown = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let feed: { dispose(): void } | undefined
  let view: DevicesView | undefined
  let disposed = false
  const listeners = new Set<() => void>()
  const ipc = ui.ipc<RemoteChannels>()
  // A window that reloaded with the QR on screen comes back without it: the protection goes too.
  void ipc.invoke('shield', false).catch(() => undefined)
  const changed = (): void => { handle.update(); armAfar(); view?.paint(); for (const l of [...listeners]) l() }

  const refresh = async (): Promise<void> => {
    try {
      status = await ui.daemon.request<RemoteStatusInput>('remote.status')
      // The daemon half answers: the "Aparelhos" section exists from now on.
      feed ??= remoteEmbeds.publish(source)
    } catch {
      status = undefined
    }
    changed()
  }
  const loop = (): void => {
    clearTimeout(timer)
    if (disposed) return
    timer = setTimeout(() => { void refresh().finally(loop) }, shown ? POLL_SHOWN_MS : POLL_MS)
  }

  const viewOf = (): DevicesView => {
    view ??= new DevicesView({
      status: () => status,
      request: (name, args) => ui.daemon.request(name, args),
      refresh,
      webUrl: () => status?.webUrl,
      openExternal: url => { ui.shell.openExternal(url) },
      shield: on => ipc.invoke('shield', on),
      copy: text => { ui.shell.writeClipboard(text) },
      runCommand: id => { void ui.commands.run(id) },
      now: () => Date.now(),
      pairTickMs: PAIR_TICK_MS,
    })
    return view
  }

  const source = {
    summary: () => {
      const i = remoteIcon(status)
      return { on: status?.on === true, devices: (status?.devices ?? []).filter(d => d.state !== 'revoked').length, live: status ? liveCount(status) : 0, text: i.title }
    },
    element: () => { const v = viewOf(); v.paint(); return v.element },
    setShown: (on: boolean) => {
      if (shown === on) return
      shown = on
      if (on) void refresh().finally(loop)
    },
    onDidChange: (l: () => void) => { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
  }

  // Panes seen or typed into from afar (slotFacts().afar), wherever they live: the icon says it even when the pane is out of sight.
  const afarNow = (): AfarIcon => {
    const panes: AfarPane[] = []
    for (const d of ui.desks.tree().desks) {
      for (const p of d.panes) {
        const afar = ui.panes.slotFacts(p.id)?.afar
        if (afar) panes.push({ paneId: p.id, title: p.title, desk: d.name, afar })
      }
    }
    return afarIcon(panes, Date.now())
  }
  // The icon is the status' own unless somebody is afar (the slot's mark is the truth, whatever the status says): "typing" is the attention colour AND a dot
  // (a shape, not only colour; no animation), "watched" keeps the count of devices.
  const face = (): { icon: RemoteIcon; afar: AfarIcon } => {
    const icon = remoteIcon(status)
    return { icon, afar: afarNow() }
  }
  let afarTimer: ReturnType<typeof setTimeout> | undefined
  const armAfar = (): void => {
    clearTimeout(afarTimer)
    if (disposed) return
    const left = afarNow().typingLeft
    if (left !== undefined) afarTimer = setTimeout(() => { handle.update() ; armAfar() }, left + 50)
  }

  const closePopover = (): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }
  const handle = ui.status.register({
    id: STATUS_ID,
    title: () => { const s = face(); return s.afar.kind === 'none' ? s.icon.title : `${s.afar.tip}. ${s.icon.title}` },
    state: () => { const s = face(); return s.afar.kind === 'typing' ? 'warn' : s.icon.state },
    badge: () => { const s = face(); return s.afar.kind === 'typing' ? 'dot' : s.icon.badge },
    // A click goes to the one pane afar when there is exactly one; with several (or none) it goes to "Aparelhos" (the
    // Regency's Sistema when it is on, else the extension's own screen in the peek card).
    render: pop => {
      const s = face()
      pop.replaceChildren()
      const p = document.createElement('p')
      p.className = 'rr-pop'
      p.textContent = s.afar.kind === 'none' ? s.icon.title : `${s.afar.tip}. ${s.icon.title}`
      pop.append(p)
      if (s.afar.target !== undefined) { ui.panes.reveal(s.afar.target); queueMicrotask(closePopover); return }
      // The popover closes first: its Escape would close the peek card the screen opens in.
      queueMicrotask(() => { closePopover(); showDevices() })
    },
  })
  // "Aparelhos": the Regency's Sistema when it is on (it answers the reveal), else the extension's own screen in the peek
  // card, one at a time (a tab of it already open is brought forward; the card's "Abrir nesta mesa" makes it a tab).
  const panes = new Map<string, DevicesPane>()
  const showDevices = (): void => {
    if (remoteEmbeds.reveal()) return
    const id = ui.panes.peekScreen(DEVICES_LAYOUT.id)
    if (id) requestAnimationFrame(() => ui.panes.focus(id))
  }
  const paneHost = { element: () => source.element(), setShown: (on: boolean) => source.setShown(on) }
  const tracked = (pane: DevicesPane): DevicesPane => {
    const init = pane.init.bind(pane)
    pane.init = params => { init(params); panes.set(pane.id, pane) }
    const dispose = pane.dispose.bind(pane)
    pane.dispose = () => { const k = pane.id; dispose(); if (panes.get(k) === pane) panes.delete(k) }
    return pane
  }
  const paneType = ui.panes.register({
    ...DEVICES_LAYOUT, hasSlot: false, icon: 'device-mobile',
    create: () => tracked(new DevicesPane(paneHost)),
    tab: devicesTab(id => { ui.panes.close(id) }),
    has: id => panes.has(id),
    work: { none: 'the pairing state lives in tetherd; the screen only shows it' },
    focus: id => panes.get(id)?.focus(),
  })
  const showCmd = ui.commands.registerCommand(SHOW_DEVICES, () => showDevices())

  const marks = ui.panes.onDidChangeMarks(() => { handle.update(); armAfar() })

  ui.test.expose('devices', () => view?.snapshot())
  ui.test.expose('icon', () => remoteIcon(status))
  ui.test.expose('refresh', () => refresh())
  ui.test.expose('reveal', () => remoteEmbeds.reveal())
  ui.test.expose('showDevices', () => showDevices())
  ui.test.expose('devicesScreen', () => [...panes.keys()])

  void refresh().finally(loop)
  return [
    handle,
    marks,
    paneType,
    showCmd,
    { dispose: () => { disposed = true; clearTimeout(timer); clearTimeout(afarTimer); feed?.dispose(); view?.dispose() } },
  ]
}
