// The "Extensões" screen (F9 decision 13): a tab listing the extensions (name, id, version, where they run), with
// a switch per extension that takes a choice and, when it differs from the switch, how it runs now. A change is written at once and takes effect at "Reiniciar o app" (decision 3):
// the row says so and the screen offers the restart. Registered through the pane registry like the shortcuts screen;
// one screen at a time.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { stateText, type ExtensionRow } from './extensions-list.ts'
import type { PaneTabSpec } from './pane-tab-rules.ts'
import { EXTENSIONS_TITLE } from '../shared/extensions-screen.ts'

export interface ExtensionsHost {
  /** The rows, gathered from every host (main answers over IPC). */
  rows(): Promise<ExtensionRow[]>
  /** The switch: on or off at the next start. */
  setEnabled(id: string, on: boolean): Promise<void>
  /** "Reiniciar o app" (the agents keep running). */
  relaunch(): void
}

const HOST_LABEL: Record<string, string> = { renderer: 'janela', main: 'app', daemon: 'tetherd' }
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export class ExtensionsPanel implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly host: ExtensionsHost
  private readonly list: HTMLElement
  private readonly restart: HTMLElement
  private last: ExtensionRow[] = []

  constructor(host: ExtensionsHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'ext-pane'
    this.element.dataset.extensions = 'pane'
    this.element.innerHTML = `<header><h2>${EXTENSIONS_TITLE}</h2><p class="dim">O que o Tether carrega além do núcleo. Ligar ou desligar uma extensão vale depois de "Reiniciar o app"; os agentes continuam rodando.</p></header><div class="ext-restart" role="status" hidden><span>Há mudanças que valem depois de reiniciar o app.</span><button type="button" class="ext-relaunch">Reiniciar o app</button></div><div class="ext-list" tabindex="0" role="list" aria-label="${EXTENSIONS_TITLE}"></div>`
    this.list = this.element.querySelector<HTMLElement>('.ext-list')!
    this.restart = this.element.querySelector<HTMLElement>('.ext-restart')!
    this.restart.querySelector('button')!.addEventListener('click', () => host.relaunch())
    this.list.addEventListener('click', ev => {
      const sw = (ev.target as HTMLElement).closest<HTMLButtonElement>('button.ext-toggle')
      if (!sw?.dataset.ext) return
      const ext = sw.dataset.ext
      void host.setEnabled(ext, sw.getAttribute('aria-checked') !== 'true').then(() => this.refresh(ext))
    })
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    this.element.dataset.extensionsId = this.id
    void this.refresh()
  }

  /** `switched`: the extension whose switch was used; the new one takes the keyboard when the old one had it. */
  async refresh(switched?: string): Promise<void> {
    this.last = await this.host.rows()
    const focused = document.activeElement
    const refocus = switched !== undefined && focused instanceof HTMLElement && this.list.contains(focused) && focused.dataset.ext === switched
    this.list.innerHTML = this.last.length === 0
      ? '<p class="ext-empty dim">Nenhuma extensão instalada ainda. Os recursos que virarem extensão aparecem aqui.</p>'
      : this.last.map(r => {
        const state = stateText(r)
        const describedBy = [state && this.textId(r, 'state'), r.reason && this.textId(r, 'reason'), r.pending && this.textId(r, 'pending')].filter(Boolean).join(' ')
        return `<div class="ext-row" role="listitem" data-ext="${esc(r.key)}" data-state="${r.state}">
  <div class="ext-main"><span class="ext-name">${esc(r.displayName)}</span> <code class="ext-id">${esc(r.id)}</code>${r.version ? ` <span class="ext-version dim">v${esc(r.version)}</span>` : ''}</div>
  ${r.description ? `<div class="ext-desc dim">${esc(r.description)}</div>` : ''}
  ${r.hosts.length ? `<div class="ext-meta dim">Roda em: ${r.hosts.map(h => HOST_LABEL[h] ?? h).join(', ')}</div>` : ''}
  ${state ? `<span class="ext-state" id="${esc(this.textId(r, 'state'))}">${esc(state)}</span>` : ''}
  ${r.choosable ? `<button type="button" class="ext-toggle" role="switch" data-ext="${esc(r.id)}" aria-checked="${r.wanted}" aria-label="${esc(r.displayName)}"${describedBy ? ` aria-describedby="${esc(describedBy)}"` : ''}>${r.wanted ? 'Ligada' : 'Desligada'}</button>` : ''}
  ${r.reason ? `<div class="ext-reason" id="${esc(this.textId(r, 'reason'))}">${esc(r.reason)}</div>` : ''}
  ${r.pending ? `<div class="ext-pending" id="${esc(this.textId(r, 'pending'))}">${esc(r.pending)}</div>` : ''}
</div>`
      }).join('')
    if (refocus) this.list.querySelector<HTMLElement>(`.ext-toggle[data-ext="${CSS.escape(switched)}"]`)?.focus()
    this.restart.hidden = !this.last.some(r => r.pending)
  }

  /** The id of one of the texts that describe the row's switch. */
  private textId(r: ExtensionRow, text: 'state' | 'reason' | 'pending'): string { return `ext-${text}-${this.id}-${r.key}` }

  /** What the e2e reads. */
  snapshot(): { id: string; rows: ExtensionRow[] } { return { id: this.id, rows: this.last } }

  focus(): void { this.list.focus() }

  dispose(): void { }
}

/** The screen's tab: its title and icon are the defaults; `close` is its ×. */
export function extensionsTab(close: (id: string) => void): PaneTabSpec {
  return { close: { label: 'Fechar', aria: 'Fechar extensões', run: close } }
}
