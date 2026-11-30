// The Regency's tab in the app's dockview: fixed (no close), the pin says so. The pane (pane.ts) does not know it.
import type { ITabRenderer, TabPartInitParameters } from 'dockview-core'
import { icon } from '../../../app/renderer/icons.ts'
import { REGENCY_TITLE } from '../manifest.ts'
import { el } from './columns.ts'

export class RegencyTab implements ITabRenderer {
  readonly element: HTMLElement
  private readonly onMenu: ((paneId: string, x: number, y: number) => void) | undefined

  constructor(onMenu?: (paneId: string, x: number, y: number) => void) {
    this.onMenu = onMenu
    this.element = el('div', 'tether-tab regency')
    const kind = el('span', 'kind')
    kind.append(icon('tree-view'))
    kind.title = REGENCY_TITLE
    const pin = el('span', 'kind rg-pin')
    pin.append(icon('push-pin'))
    pin.title = 'Guia fixa da Regência'
    this.element.append(kind, el('span', 'text', REGENCY_TITLE), pin)
    this.element.title = `${REGENCY_TITLE}\nQuem espera você, os canais e todas as mesas`
  }

  init(p: TabPartInitParameters): void {
    const paneId = p.api.id
    const open = this.onMenu
    // Right-click opens the common tab menu, as the core's own tabs do.
    if (open) this.element.addEventListener('contextmenu', ev => { ev.preventDefault(); ev.stopPropagation(); open(paneId, ev.clientX, ev.clientY) })
  }

  dispose(): void {}
}
