// The stand-in for a pane whose extension is off, failed to activate or was taken out: layout.json still has the pane (its
// component, id and params), so it keeps its place with this inside instead of being dropped or taken for a slot.
// The params are never touched: when the extension is back on, the pane opens as it was. Built from the manifest's
// `contributes.paneTypes` (extensions/types.ts), registered by main.ts for every extension that is not active.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { icon } from './icons.ts'
import type { PaneTabSpec } from './pane-tab-rules.ts'

export interface DisabledPaneHost {
  /** The extension's name ("Nota") and why none of its panes open. */
  extension(): { name: string; why: 'off' | 'failed' | 'removed' }
  /** Opens the "Extensões" screen. */
  showExtensions(): void
}

export class DisabledPane implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly button: HTMLButtonElement

  constructor(host: DisabledPaneHost) {
    const { name, why } = host.extension()
    this.element = document.createElement('div')
    this.element.className = 'ext-off-pane'
    this.element.dataset.extensionOff = 'pane'
    const title = document.createElement('p')
    title.className = 'ext-off-title'
    title.textContent = why === 'failed' ? `A extensão ${name} não conseguiu iniciar.` : why === 'removed' ? `A extensão ${name} foi tirada.` : `A extensão ${name} está desligada.`
    const text = document.createElement('p')
    text.className = 'ext-off-text'
    text.textContent = `Este painel continua guardado no lugar. ${why === 'removed' ? 'Instale a extensão de novo' : 'Ligue a extensão'} em Extensões e use "Reiniciar o app" para abri-lo de novo.`
    this.button = document.createElement('button')
    this.button.type = 'button'
    this.button.className = 'ext-off-open'
    this.button.append(icon('puzzle-piece'), document.createTextNode(' Abrir Extensões'))
    this.button.addEventListener('click', () => host.showExtensions())
    this.element.append(title, text, this.button)
    this.element.tabIndex = 0
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    this.element.dataset.extensionOffId = this.id
  }

  focus(): void { this.button.focus() }

  dispose(): void { }
}

/** The stand-in's tab: the saved title; `close` is its ×. */
export function disabledTab(close: (id: string) => void, removed = false): PaneTabSpec {
  return {
    describe: pane => ({ tooltip: `${pane.title ?? pane.id} (extensão ${removed ? 'tirada' : 'desligada'})` }),
    close: { label: 'Fechar', aria: 'Fechar painel', run: close },
  }
}
