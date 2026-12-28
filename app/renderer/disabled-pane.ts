// The stand-in for a pane whose extension is off, failed to activate, was taken out, was left out or no longer has that pane: layout.json still has the pane (its
// component, id and params), so it keeps its place with this inside instead of being dropped or taken for a slot.
// The params are never touched: when the extension is back on, the pane opens as it was. Built from the manifest's
// `contributes.paneTypes` (extensions/types.ts), registered by main.ts for every extension that is not active.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { AFAR_TEXT, afarWhyOf } from './afar.ts'
import { icon } from './icons.ts'
import type { StandInWhy } from './pane-registry.ts'
import type { PaneTabSpec } from './pane-tab-rules.ts'

export interface DisabledPaneHost {
  /** The extension's name ("Nota") and why none of its panes open. */
  extension(): { name: string; why: StandInWhy }
  /** Opens the "Extensões" screen. */
  showExtensions(): void
}

const TITLE: Readonly<Record<StandInWhy, (name: string) => string>> = {
  off: name => `A extensão ${name} está desligada.`,
  failed: name => `A extensão ${name} não conseguiu iniciar.`,
  removed: name => `A extensão ${name} foi tirada.`,
  former: name => `A versão instalada da extensão ${name} não tem mais esta guia.`,
  apart: name => `A extensão ${name} ficou de fora.`,
}
const RESTART = 'e use "Reiniciar o app" para abri-lo de novo.'
const WAY: Readonly<Record<StandInWhy, string>> = {
  off: `Ligue a extensão em Extensões ${RESTART}`,
  failed: `Ligue a extensão em Extensões ${RESTART}`,
  removed: `Instale a extensão de novo em Extensões ${RESTART}`,
  former: `Em Extensões, volte à versão anterior ou instale uma que tenha esta guia, ${RESTART}`,
  apart: 'O motivo está em Extensões.',
}
const TAB: Readonly<Record<StandInWhy, string>> = { off: 'extensão desligada', failed: 'extensão desligada', removed: 'extensão tirada', former: 'fora desta versão da extensão', apart: 'extensão que ficou de fora' }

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
    title.textContent = TITLE[why](name)
    const text = document.createElement('p')
    text.className = 'ext-off-text'
    text.textContent = `Este painel continua guardado no lugar. ${WAY[why]}`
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

/** The stand-in of a pane that cannot open on a screen away from the PC (afar.ts): its title and one quiet sentence. */
export class AfarPane implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly title: HTMLElement
  private readonly text: HTMLElement

  constructor() {
    this.element = document.createElement('div')
    this.element.className = 'ext-off-pane'
    this.title = document.createElement('p')
    this.title.className = 'ext-off-title'
    this.text = document.createElement('p')
    this.text.className = 'ext-off-text'
    this.element.append(this.title, this.text)
    this.element.tabIndex = 0
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    this.title.textContent = params.title
    const why = afarWhyOf(params.params) ?? 'off'
    this.text.textContent = AFAR_TEXT[why]
    this.element.dataset.afarPane = why
  }

  focus(): void { this.element.focus({ preventScroll: true }) }

  dispose(): void { }
}

/** The stand-in's tab: the saved title; `close` is its ×. */
export function disabledTab(close: (id: string) => void, why: StandInWhy = 'off'): PaneTabSpec {
  return {
    describe: pane => ({ tooltip: `${pane.title ?? pane.id} (${TAB[why]})` }),
    close: { label: 'Fechar', aria: 'Fechar painel', run: close },
  }
}
