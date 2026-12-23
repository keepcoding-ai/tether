// The "Falhas" screen: the list of recorded faults and, beside it, the report of the selected one exactly as an agent
// would receive it. It reads the registry when it comes into view (no timer). Error text is untrusted: textContent only.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneTabSpec, TetherUi } from '../../app/renderer/ext-api.ts'
import { faultReport } from '../../app/shared/fault-report.ts'
import { FAULTS_TITLE } from '../../app/shared/faults-screen.ts'
import type { Fault } from '../../src/core/faults.ts'
import { faultRow, maskedParts, type FaultRow } from './faults-rules.ts'

export interface FaultsHost {
  kit: TetherUi['kit']
  faults(): Promise<Fault[]>
  names(): ReadonlyMap<string, string>
  /** Opens the choice of agent under `anchor`. */
  choose(sig: string, anchor: HTMLElement, panel: FaultsPanel): void
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export class FaultsPanel implements IContentRenderer {
  readonly element = el('div', 'fl-pane')
  id = ''
  private readonly host: FaultsHost
  private readonly main = el('div', 'fl-main')
  private readonly list = el('div', 'fl-list')
  private readonly detail = el('div', 'fl-detail')
  private readonly empty = el('div', 'fl-empty')
  private readonly disposers: Array<() => void> = []
  private faults: Fault[] = []
  private selected: string | undefined
  private error = ''
  private busy = false
  private disposed = false

  constructor(host: FaultsHost) {
    this.host = host
    this.element.dataset.faults = 'pane'
    this.empty.append(host.kit.icon('bug', 'fl-empty-icon'), el('b', '', 'Nenhuma falha guardada'), el('span', '', 'Quando algo der errado no tether ou numa extensão, aparece aqui.'))
    this.empty.hidden = true
    this.detail.hidden = true
    this.main.append(this.list, this.detail)
    this.element.append(this.main, this.empty, el('div', 'fl-foot', 'Senhas e chaves são removidas do texto. Nada é enviado sem o seu clique.'))
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    // The peek card hands a stub api (always visible, no event): the optional call keeps it working there.
    const api = params.api as Partial<typeof params.api>
    const sub = api.onDidVisibilityChange?.(e => { if (e.isVisible) void this.refresh() })
    if (sub) this.disposers.push(() => sub.dispose())
    const onWindow = (): void => { if (document.visibilityState === 'visible') void this.refresh() }
    document.addEventListener('visibilitychange', onWindow)
    this.disposers.push(() => document.removeEventListener('visibilitychange', onWindow))
    void this.refresh()
  }

  focus(): void { this.list.querySelector<HTMLElement>('.fl-row[aria-selected="true"], .fl-row')?.focus() }

  dispose(): void {
    this.disposed = true
    for (const undo of this.disposers.splice(0)) undo()
  }

  async refresh(): Promise<void> {
    let faults: Fault[]
    try { faults = await this.host.faults() } catch { return }
    // While a hand-over is under way the text on screen stays the one being sent.
    if (this.disposed || this.busy) return
    this.faults = faults
    if (!faults.some(f => f.sig === this.selected)) { this.selected = undefined; this.error = '' }
    this.paint()
  }

  /** The fault as the screen has it painted. */
  shown(sig: string): Fault | undefined { return this.faults.find(f => f.sig === sig) }

  /** While a hand-over is being confirmed or sent the button is off. */
  setBusy(busy: boolean): void {
    this.busy = busy
    const button = this.detail.querySelector<HTMLButtonElement>('.fl-send')
    if (button) button.disabled = busy
  }

  /** The failure of a hand-over, as it came. */
  fail(sig: string, message: string): void {
    if (this.selected !== sig) return
    this.error = message
    this.paint()
  }

  private select(sig: string): void {
    this.selected = sig
    this.error = ''
    this.paint()
    this.focus()
  }

  private paint(): void {
    const none = this.faults.length === 0
    this.empty.hidden = !none
    this.main.hidden = none
    const now = Date.now()
    const names = this.host.names()
    const rows = this.faults.map(f => faultRow(f, names, now))
    const head = el('div', 'fl-head')
    head.append(...['Erro', 'De onde veio', 'Vezes', 'Última vez'].map(t => el('span', '', t)))
    this.list.replaceChildren(head, ...rows.map(r => this.rowElement(r)))
    const fault = this.faults.find(f => f.sig === this.selected)
    this.detail.hidden = !fault
    if (fault) this.paintDetail(fault, rows.find(r => r.sig === fault.sig)!)
    else this.detail.replaceChildren()
  }

  private rowElement(row: FaultRow): HTMLElement {
    const button = el('button', 'fl-row')
    button.type = 'button'
    button.dataset.sig = row.sig
    button.setAttribute('aria-selected', String(row.sig === this.selected))
    const what = el('span', 'fl-what')
    what.append(el('span', 'fl-title', row.title), el('span', 'fl-frame', row.detail))
    button.append(what, el('span', 'fl-source', row.source), el('span', 'fl-count', String(row.count)), el('span', 'fl-last', row.last))
    button.addEventListener('click', () => this.select(row.sig))
    return button
  }

  private paintDetail(fault: Fault, row: FaultRow): void {
    const top = el('div', 'fl-top')
    const about = el('div', 'fl-about')
    about.append(el('b', '', row.title), el('span', '', `${row.source} · ${row.count} ${row.count === 1 ? 'vez' : 'vezes'} · ${row.last}`))
    const send = el('button', 'fl-send')
    send.type = 'button'
    send.disabled = this.busy
    send.append(this.host.kit.icon('paper-plane-tilt'), el('span', '', 'Mandar para um agente'), this.host.kit.icon('caret-down'))
    send.addEventListener('click', () => this.host.choose(fault.sig, send, this))
    top.append(about, send)
    const report = el('pre', 'fl-report')
    report.append(...maskedParts(faultReport(fault)).map(p => p.masked ? el('mark', '', p.text) : document.createTextNode(p.text)))
    const error = el('div', 'fl-error', this.error)
    error.setAttribute('role', 'alert')
    error.hidden = !this.error
    this.detail.replaceChildren(top, error, el('div', 'fl-label', 'O que o agente vai receber, exatamente assim'), report)
  }
}

/** The screen's tab (data only, the core draws it): the title and the ×. */
export function faultsTab(close: (id: string) => void): PaneTabSpec {
  return {
    describe: () => ({ icon: 'bug', title: FAULTS_TITLE, tooltip: `${FAULTS_TITLE}\nOs erros que o tether guardou` }),
    close: { label: 'Fechar', aria: 'Fechar falhas', run: close },
  }
}
