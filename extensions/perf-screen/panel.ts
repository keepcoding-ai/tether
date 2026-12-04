// The "Desempenho" screen: four bands (Resumo, Renderer, Memória, Rótulos) over the ruler `perf:get` already answers. It polls
// every 3 s ONLY while it is seen (its tab in front and the window showing), stops when hidden or closed, and writes to the
// DOM only the cells and rows whose text changed. The model is built by perf-rules.ts (pure).
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneTabSpec } from '../../app/renderer/ext-api.ts'
import type { PerfGet } from '../../app/shared/api.ts'
import { PERF_TITLE } from '../../app/shared/perf-screen.ts'
import { buildPerfModel, PERF_POLL_MS, PERF_WINDOW_MS, sameModel, shouldPoll, SLOTS_EVERY_POLLS, type Band, type PerfModel, type SlotLite } from './perf-rules.ts'

export interface PerfHost {
  perf(since: number): Promise<PerfGet>
  slots(): Promise<SlotLite[]>
  now(): number
}

export interface PerfSnapshot { id: string; polls: number; polling: boolean; paints: number; model: PerfModel | null }

const setText = (el: HTMLElement, text: string): void => { if (el.textContent !== text) el.textContent = text }
const setAttr = (el: HTMLElement, name: string, value: string | undefined): void => {
  if (value === undefined) { if (el.hasAttribute(name)) el.removeAttribute(name) } else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

/** One band's DOM: cells and a table whose rows are reused by index. */
class BandView {
  readonly element: HTMLElement
  private readonly grid: HTMLElement
  private readonly table: HTMLTableElement
  private readonly head: HTMLTableRowElement
  private readonly body: HTMLTableSectionElement
  private readonly empty: HTMLElement
  private last = ''

  constructor(id: string) {
    this.element = document.createElement('section')
    this.element.className = 'pf-band'
    this.element.dataset.perfBand = id
    this.element.innerHTML = '<h3></h3><div class="pf-cells"></div><table class="pf-table"><thead><tr></tr></thead><tbody></tbody></table><div class="pf-empty"></div>'
    this.grid = this.element.querySelector('.pf-cells')!
    this.table = this.element.querySelector('table')!
    this.head = this.element.querySelector('thead tr')!
    this.body = this.element.querySelector('tbody')!
    this.empty = this.element.querySelector('.pf-empty')!
  }

  paint(band: Band): boolean {
    const key = JSON.stringify(band)
    if (key === this.last) return false
    this.last = key
    setText(this.element.querySelector('h3')!, band.title)
    this.grid.hidden = band.cells.length === 0
    while (this.grid.children.length > band.cells.length) this.grid.lastElementChild!.remove()
    band.cells.forEach((c, i) => {
      let el = this.grid.children[i] as HTMLElement | undefined
      if (!el) { el = document.createElement('div'); el.className = 'pf-cell'; el.innerHTML = '<span class="pf-l"></span><b class="pf-v"></b>'; this.grid.append(el) }
      setText(el.children[0] as HTMLElement, c.label)
      const v = el.children[1] as HTMLElement
      setText(v, c.value)
      setAttr(v, 'data-tone', c.tone)
    })
    const t = band.table
    this.table.hidden = !t || t.rows.length === 0
    this.empty.hidden = !t || t.rows.length > 0
    if (t) {
      setText(this.empty, t.empty)
      while (this.head.children.length > t.head.length) this.head.lastElementChild!.remove()
      t.head.forEach((h, i) => { let th = this.head.children[i] as HTMLElement | undefined; if (!th) { th = document.createElement('th'); this.head.append(th) } setText(th, h) })
      while (this.body.children.length > t.rows.length) this.body.lastElementChild!.remove()
      t.rows.forEach((row, r) => {
        let tr = this.body.children[r] as HTMLTableRowElement | undefined
        if (!tr) { tr = document.createElement('tr'); this.body.append(tr) }
        while (tr.children.length > row.length) tr.lastElementChild!.remove()
        row.forEach((text, c) => { let td = tr!.children[c] as HTMLElement | undefined; if (!td) { td = document.createElement('td'); tr!.append(td) } setText(td, text) })
      })
    }
    return true
  }
}

export class PerfPanel implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly host: PerfHost
  private readonly bands = new Map<string, BandView>()
  private readonly note: HTMLElement
  private readonly body: HTMLElement
  private readonly disposers: Array<{ dispose(): void }> = []
  private disposed = false
  private paneVisible = true
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight = false
  private ticks = 0
  private polls = 0
  private paints = 0
  private get: PerfGet | null = null
  private slots: SlotLite[] | null = null
  private model: PerfModel | null = null

  constructor(host: PerfHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'pf-pane'
    this.element.dataset.perf = 'pane'
    this.element.innerHTML = '<div class="pf-note" hidden></div><div class="pf-body"></div>'
    this.note = this.element.querySelector('.pf-note')!
    this.body = this.element.querySelector('.pf-body')!
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    this.element.dataset.perfId = this.id
    // The peek card hands a stub api (always visible, no event): the optional calls keep it working there.
    const api = params.api as Partial<typeof params.api>
    this.paneVisible = api.isVisible ?? true
    const sub = api.onDidVisibilityChange?.(e => { this.paneVisible = e.isVisible; this.sync() })
    if (sub) this.disposers.push(sub)
    const onWindow = (): void => this.sync()
    document.addEventListener('visibilitychange', onWindow)
    this.disposers.push({ dispose: () => document.removeEventListener('visibilitychange', onWindow) })
    this.sync()
  }

  focus(): void { /* a read-only screen: nothing to focus */ }

  dispose(): void {
    this.disposed = true
    this.stop()
    for (const d of this.disposers.splice(0)) d.dispose()
  }

  /** Starts or stops the poll to match what the person sees. */
  private sync(): void {
    const go = shouldPoll(this.paneVisible, this.disposed, document.visibilityState === 'visible')
    if (go && this.timer === undefined && !this.inFlight) void this.poll()
    else if (!go) this.stop()
  }

  private stop(): void { if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined } }

  private async poll(): Promise<void> {
    this.stop()
    this.inFlight = true
    this.polls++
    try {
      const wantSlots = this.slots === null || this.ticks++ % SLOTS_EVERY_POLLS === 0
      const [get, slots] = await Promise.all([
        this.host.perf(this.host.now() - PERF_WINDOW_MS),
        wantSlots ? this.host.slots().catch(() => this.slots) : Promise.resolve(this.slots),
      ])
      if (this.disposed) return
      this.get = get
      this.slots = slots
      this.paint()
    } catch { /* the ruler did not answer: keep what is on screen and try again */ } finally {
      this.inFlight = false
    }
    if (shouldPoll(this.paneVisible, this.disposed, document.visibilityState === 'visible')) this.timer = setTimeout(() => { this.timer = undefined; void this.poll() }, PERF_POLL_MS)
  }

  private paint(): void {
    const model = buildPerfModel(this.get, this.slots, this.host.now())
    if (sameModel(this.model, model)) return
    this.model = model
    this.paints++
    this.note.hidden = !model.daemonMissing
    setText(this.note, model.daemonMissing ? 'O tetherd não respondeu: os números dele aparecem como "—".' : '')
    for (const band of model.bands) {
      let view = this.bands.get(band.id)
      if (!view) { view = new BandView(band.id); this.bands.set(band.id, view) }
      if (view.element.parentElement !== this.body) this.body.append(view.element)
      view.paint(band)
    }
    // keep the bands in their order when one appears late (Memória shows before the first answer)
    for (const band of model.bands) this.body.append(this.bands.get(band.id)!.element)
  }

  snapshot(): PerfSnapshot {
    return { id: this.id, polls: this.polls, polling: this.timer !== undefined || this.inFlight, paints: this.paints, model: this.model }
  }
}

/** The screen's tab (data only, the core draws it): the title and the ×. */
export function perfTab(close: (id: string) => void): PaneTabSpec {
  return {
    describe: () => ({ icon: 'clock', title: PERF_TITLE, tooltip: `${PERF_TITLE}\nAtraso do laço, quadros longos, memória e custo por rótulo` }),
    close: { label: 'Fechar', aria: 'Fechar desempenho', run: close },
  }
}
