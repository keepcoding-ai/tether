// The "Aparelhos" screen as a pane (peek card or tab): a frame around the ONE DevicesView of the extension. It adopts the
// view's element when it is seen (the Regency's Sistema may have held it before) and tells the source only "shown or not",
// so the status is asked faster only while somebody looks.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneTabSpec } from '../../../app/renderer/ext-api.ts'
import { DEVICES_TITLE } from '../layouts.ts'

export interface DevicesPaneHost {
  /** The shared view's element, painted. */
  element(): HTMLElement
  setShown(on: boolean): void
}

export class DevicesPane implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly host: DevicesPaneHost
  private readonly subs: Array<{ dispose(): void }> = []
  private shown = false

  constructor(host: DevicesPaneHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'rr-screen'
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    const api = params.api as { isVisible?: boolean; onDidVisibilityChange?: (l: (e: { isVisible: boolean }) => void) => { dispose(): void } }
    const sub = api.onDidVisibilityChange?.(e => this.show(e.isVisible))
    if (sub) this.subs.push(sub)
    this.show(api.isVisible ?? true)
  }

  private show(on: boolean): void {
    if (on) {
      const el = this.host.element()
      if (el.parentElement !== this.element) this.element.replaceChildren(el)
    }
    if (this.shown === on) return
    this.shown = on
    this.host.setShown(on)
  }

  focus(): void { (this.element.querySelector<HTMLElement>('button:not([disabled]), input, [tabindex="0"]'))?.focus() }

  dispose(): void {
    for (const s of this.subs.splice(0)) s.dispose()
    if (this.shown) { this.shown = false; this.host.setShown(false) }
  }
}

export function devicesTab(close: (id: string) => void): PaneTabSpec {
  return {
    describe: () => ({ icon: 'device-mobile', title: DEVICES_TITLE, tooltip: `${DEVICES_TITLE}\nAcesso remoto: relay, pareamento e aparelhos` }),
    close: { label: 'Fechar', aria: 'Fechar aparelhos', run: close },
  }
}
