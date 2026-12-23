// The "Desempenho" screen: what the tether uses now, the last hours of it, who froze and why, and the programs of the tabs. It
// asks for the history every 30 s ONLY while it is seen (its tab in front and the window showing), and for the ruler
// (`perf:get`, every 3 s) only while "Detalhes técnicos" is open too; hidden or closed it asks nothing. The model is built by
// perf-rules.ts (pure) and each block writes to the DOM only when its part of the model changed.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneTabSpec } from '../../app/renderer/ext-api.ts'
import type { PerfGet } from '../../app/shared/api.ts'
import { PERF_TITLE } from '../../app/shared/perf-screen.ts'
import { PerfChart, swatch } from './chart.ts'
import {
  buildPerfModel, buildScreen, CHART_BANDS, DEFAULT_RANGE, FREEZES_SHOWN, HISTORY_POLL_MS, historyBands, PERF_POLL_MS, PERF_WINDOW_MS, RANGES, sameModel, shouldPoll, TABS_SHOWN,
  slotName, type Band, type FreezeRow, type HistoryLite, type PartRow, type PerfModel, type RangeHours, type ScreenModel, type SlotLite, type TabRow,
} from './perf-rules.ts'

export interface PerfHost {
  history(hours: number): Promise<HistoryLite>
  perf(since: number): Promise<PerfGet>
  slots(): Promise<SlotLite[]>
  /** The last name seen of an agent that is gone. */
  nameOf(slotId: string): string | undefined
  /** "Claude", "Shell"… for a slot's kind. */
  kindName(kind: string): string
  now(): number
}

export interface PerfSnapshot {
  id: string
  /** The history: questions asked, whether another is due, and how many times the screen changed. */
  polls: number; polling: boolean; paints: number
  range: number
  model: ScreenModel | null
  tech: { open: boolean; polls: number; polling: boolean; model: PerfModel | null }
}

const setText = (el: HTMLElement, text: string): void => { if (el.textContent !== text) el.textContent = text }
const setAttr = (el: HTMLElement, name: string, value: string | undefined): void => {
  if (value === undefined) { if (el.hasAttribute(name)) el.removeAttribute(name) } else if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}
function make(tag: string, cls: string, ...children: Array<Node | string>): HTMLElement {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  el.append(...children)
  return el
}

/** A list whose rows are redrawn one by one, only where the row changed. */
class RowList<T> {
  private keys: string[] = []
  private readonly ul: HTMLElement
  private readonly draw: (row: T) => HTMLElement
  constructor(ul: HTMLElement, draw: (row: T) => HTMLElement) { this.ul = ul; this.draw = draw }
  paint(rows: readonly T[]): void {
    const keys = rows.map(r => JSON.stringify(r))
    while (this.ul.children.length > rows.length) this.ul.lastElementChild!.remove()
    rows.forEach((row, i) => {
      if (this.keys[i] === keys[i] && this.ul.children[i]) return
      const el = this.draw(row)
      if (this.ul.children[i]) this.ul.children[i]!.replaceWith(el)
      else this.ul.append(el)
    })
    this.keys = keys
  }
}

/** One band of "Detalhes técnicos": cells and a table whose rows are reused by index. */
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
    this.element.className = 'perf-band'
    this.element.dataset.perfBand = id
    this.element.innerHTML = '<h4></h4><div class="perf-cells"></div><div class="perf-scroll"><table class="perf-table"><thead><tr></tr></thead><tbody></tbody></table></div><div class="perf-empty"></div>'
    this.grid = this.element.querySelector('.perf-cells')!
    this.table = this.element.querySelector('table')!
    this.head = this.element.querySelector('thead tr')!
    this.body = this.element.querySelector('tbody')!
    this.empty = this.element.querySelector('.perf-empty')!
  }

  paint(band: Band): void {
    const key = JSON.stringify(band)
    if (key === this.last) return
    this.last = key
    setText(this.element.querySelector('h4')!, band.title)
    this.grid.hidden = band.cells.length === 0
    while (this.grid.children.length > band.cells.length) this.grid.lastElementChild!.remove()
    band.cells.forEach((c, i) => {
      let el = this.grid.children[i] as HTMLElement | undefined
      if (!el) { el = make('div', 'perf-cell', make('span', 'perf-l'), make('b', 'perf-v')); this.grid.append(el) }
      setText(el.children[0] as HTMLElement, c.label)
      const v = el.children[1] as HTMLElement
      setText(v, c.value)
      setAttr(v, 'data-tone', c.tone)
    })
    const t = band.table
    this.table.hidden = !t || t.rows.length === 0
    this.empty.hidden = !t || t.rows.length > 0
    if (!t) return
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
}

const partRow = (p: PartRow): HTMLElement => {
  const name = make('span', 'n', make('b', '', p.name), ...(p.tech ? [' ', make('span', 'perf-sub', `(${p.tech})`)] : []), document.createElement('br'), make('span', 'perf-sub', p.about))
  const bar = make('span', 'perf-bar')
  bar.style.width = `${p.share}%`
  const li = make('li', 'perf-row', name, make('b', 'perf-num', p.now), make('span', 'perf-num perf-sub', p.delta), bar)
  li.dataset.band = p.band
  li.dataset.part = p.id
  return li
}
const freezeRow = (f: FreezeRow): HTMLElement => {
  const when = make('span', 'when', ...(f.day ? [make('span', 'perf-sub', f.day), document.createElement('br')] : []), f.time)
  return make('li', 'perf-freeze', when, make('span', 'dur', f.duration), make('span', 'why', make('b', '', f.who), document.createElement('br'), make('span', 'perf-sub', f.cause)))
}
const tabRow = (withDelta: boolean) => (t: TabRow): HTMLElement => {
  const name = make('span', 'n', make('b', '', t.name), ' ', make('span', 'perf-sub', t.kind))
  return make('li', withDelta ? 'perf-row' : 'perf-row two', name, make('b', 'perf-num', t.now), ...(withDelta ? [make('span', 'perf-num perf-sub', t.delta)] : []))
}

const SKELETON = `<div class="perf-in">
  <div class="perf-top">
    <div class="perf-fact first"><div class="l">O tether usa agora</div><div class="hero" data-f="now"></div><div class="perf-sub" data-f="nowSub"></div></div>
    <div class="perf-fact"><div class="l">Quem mais gasta</div><div class="v" data-f="who"></div><div class="perf-sub" data-f="whoSub"></div></div>
    <div class="perf-fact"><div class="l">Última travada</div><div class="v" data-f="last"></div><div class="perf-sub" data-f="lastSub"></div></div>
  </div>
  <section class="perf-mem">
    <div class="perf-head"><h3>Memória e travadas</h3><span class="perf-seg" role="group" aria-label="Período"></span></div>
    <div class="perf-legend"></div>
    <div class="perf-wait" role="status"></div>
  </section>
  <div class="perf-cols">
    <section class="perf-parts"><h3>Partes do tether</h3><div class="perf-colhead"><span></span><span class="perf-num">Agora</span><span class="perf-num" data-delta></span></div><ul class="perf-list"></ul></section>
    <section class="perf-freezes"><h3>Travadas</h3><div class="perf-sub"></div><ul class="perf-list"></ul><button type="button" class="perf-more" hidden></button></section>
    <section class="perf-tabs"><h3>Programas nas suas guias</h3><div class="perf-sub"></div><div class="perf-colhead"><span></span><span class="perf-num">Agora</span><span class="perf-num" data-delta></span></div><ul class="perf-list"></ul><button type="button" class="perf-more" hidden></button></section>
  </div>
  <details class="perf-tech"><summary>Detalhes técnicos<span class="perf-sub">para investigar um problema</span></summary><div class="perf-note" hidden>O tetherd não respondeu: os números dele aparecem como “—”.</div><div class="perf-bands"></div></details>
  <p class="perf-foot">O tether anota a própria memória uma vez por minuto. Esta tela só lê essas anotações, e só enquanto está aberta.</p>
</div>`
const WAITING: Record<ScreenModel['state'], string> = {
  waiting: 'Lendo as anotações…',
  failed: 'Não deu para ler as anotações agora. A tela tenta de novo sozinha.',
  empty: 'Ainda não há anotações neste período. A primeira chega em um ou dois minutos.',
  ready: '',
}

export class PerfPanel implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly host: PerfHost
  private readonly chart = new PerfChart()
  private readonly bands = new Map<string, BandView>()
  private readonly disposers: Array<{ dispose(): void }> = []
  private readonly $: <T extends HTMLElement = HTMLElement>(selector: string) => T
  private readonly tech: HTMLDetailsElement
  private readonly parts: RowList<PartRow>
  private readonly freezes: RowList<FreezeRow>
  private readonly tabs: RowList<TabRow>
  private tabsWithDelta = false
  private disposed = false
  private paneVisible = true

  private range: RangeHours = DEFAULT_RANGE
  private allFreezes = false
  private allTabs = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private inFlight = false
  private polls = 0
  private paints = 0
  private failed = false
  private history: { hours: number; period: HistoryLite; recent: HistoryLite } | null = null
  private slots: SlotLite[] | null = null
  private model: ScreenModel | null = null

  private techTimer: ReturnType<typeof setTimeout> | undefined
  private techInFlight = false
  private techPolls = 0
  private get: PerfGet | null = null
  private techModel: PerfModel | null = null

  constructor(host: PerfHost) {
    this.host = host
    this.element = make('div', 'perf-pane')
    this.element.dataset.perf = 'pane'
    this.element.innerHTML = SKELETON
    this.$ = <T extends HTMLElement>(selector: string): T => this.element.querySelector<T>(selector)!
    this.$('.perf-mem').append(this.chart.element)
    this.$('.perf-legend').append(...CHART_BANDS.map(b => make('span', '', swatch(b.id), b.name)))
    this.parts = new RowList(this.$('.perf-parts .perf-list'), partRow)
    this.freezes = new RowList(this.$('.perf-freezes .perf-list'), freezeRow)
    this.tabs = new RowList(this.$('.perf-tabs .perf-list'), t => tabRow(this.tabsWithDelta)(t))
    for (const hours of RANGES) {
      const b = make('button', '', hours === 1 ? '1 hora' : `${hours} horas`) as HTMLButtonElement
      b.type = 'button'
      b.dataset.hours = String(hours)
      b.addEventListener('click', () => this.setRange(hours))
      this.$('.perf-seg').append(b)
    }
    this.$('.perf-freezes .perf-more').addEventListener('click', () => { this.allFreezes = !this.allFreezes; this.paintLists() })
    this.$('.perf-tabs .perf-more').addEventListener('click', () => { this.allTabs = !this.allTabs; this.paintLists() })
    this.tech = this.$<HTMLDetailsElement>('.perf-tech')
    this.tech.addEventListener('toggle', () => { this.paintTech(); this.sync() })
    this.paint()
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
    this.sync()
    this.chart.dispose()
    for (const d of this.disposers.splice(0)) d.dispose()
  }

  private seen(): boolean { return shouldPoll(this.paneVisible, this.disposed, document.visibilityState === 'visible') }

  /** Starts or stops both polls to match what the person sees. */
  private sync(): void {
    if (!this.seen()) this.stop()
    else if (this.timer === undefined && !this.inFlight) void this.poll()
    if (!this.seen() || !this.tech.open) this.stopTech()
    else if (this.techTimer === undefined && !this.techInFlight) void this.pollTech()
  }
  private stop(): void { clearTimeout(this.timer); this.timer = undefined }
  private stopTech(): void { clearTimeout(this.techTimer); this.techTimer = undefined }

  private setRange(hours: RangeHours): void {
    if (hours === this.range) return
    this.range = hours
    this.paintRange()
    if (!this.inFlight) void this.poll() // else the answer on its way sees the new period and asks again
  }

  private async poll(): Promise<void> {
    this.stop()
    this.inFlight = true
    this.polls++
    const hours = this.range
    try {
      const [period, recent, slots] = await Promise.all([
        this.host.history(hours),
        hours === 1 ? undefined : this.host.history(1),
        this.host.slots().catch(() => this.slots),
      ])
      if (this.disposed) return
      if (hours === this.range) { this.history = { hours, period, recent: recent ?? period }; this.slots = slots; this.failed = false }
    } catch { this.failed = true /* what is on screen stays, and it tries again */ } finally {
      this.inFlight = false
    }
    if (this.disposed) return
    this.paint()
    if (!this.seen()) return
    if (hours !== this.range) void this.poll()
    else this.timer = setTimeout(() => { this.timer = undefined; void this.poll() }, HISTORY_POLL_MS)
  }

  private async pollTech(): Promise<void> {
    this.stopTech()
    this.techInFlight = true
    this.techPolls++
    try {
      const get = await this.host.perf(this.host.now() - PERF_WINDOW_MS)
      if (this.disposed) return
      this.get = get
      this.paintTech()
    } catch { /* the ruler did not answer: keep what is on screen and try again */ } finally {
      this.techInFlight = false
    }
    if (this.seen() && this.tech.open) this.techTimer = setTimeout(() => { this.techTimer = undefined; void this.pollTech() }, PERF_POLL_MS)
  }

  private paintRange(): void {
    for (const b of this.$('.perf-seg').children) setAttr(b as HTMLElement, 'aria-pressed', String((b as HTMLElement).dataset.hours === String(this.range)))
  }

  private paint(): void {
    const h = this.history
    const model = buildScreen({
      hours: h?.hours ?? this.range, history: h?.period ?? null, recent: h?.recent ?? null, slots: this.slots,
      nameOf: id => this.nameOf(id), kindName: k => this.host.kindName(k), now: h?.period.to ?? this.host.now(), failed: this.failed,
    })
    if (sameModel(this.model, model)) return
    this.model = model
    this.paints++
    this.paintRange()
    for (const [field, text] of Object.entries(model.top)) setText(this.$(`[data-f="${field}"]`), text)
    setText(this.$('.perf-wait'), WAITING[model.state])
    this.$('.perf-wait').hidden = model.state === 'ready'
    this.$('.perf-cols').hidden = model.state === 'waiting' || model.state === 'failed'
    this.$('.perf-parts').hidden = model.parts.length === 0
    this.$('.perf-legend').hidden = this.chart.element.hidden = model.chart === null
    if (model.chart) this.chart.paint(model.chart)
    for (const d of this.element.querySelectorAll<HTMLElement>('[data-delta]')) setText(d, model.deltaHead)
    this.paintLists()
    this.paintTech()
  }

  private paintLists(): void {
    const m = this.model
    if (!m) return
    this.parts.paint(m.parts)
    setText(this.$('.perf-freezes .perf-sub'), m.freezeSub)
    this.freezes.paint(this.allFreezes ? m.freezes : m.freezes.slice(0, FREEZES_SHOWN))
    this.more('.perf-freezes', m.freezes.length, FREEZES_SHOWN, this.allFreezes, `Ver todas as ${m.freezes.length}`)
    setText(this.$('.perf-tabs .perf-sub'), m.tabSub)
    this.$('.perf-tabs .perf-colhead').hidden = !m.tabDelta || m.tabs.length === 0
    if (this.tabsWithDelta !== m.tabDelta) { this.tabsWithDelta = m.tabDelta; this.tabs.paint([]) }
    this.tabs.paint(this.allTabs ? m.tabs : m.tabs.slice(0, TABS_SHOWN))
    this.more('.perf-tabs', m.tabs.length, TABS_SHOWN, this.allTabs, `Ver as ${m.tabs.length} guias`)
  }

  private more(section: string, count: number, shown: number, all: boolean, text: string): void {
    const b = this.$<HTMLButtonElement>(`${section} .perf-more`)
    b.hidden = count <= shown
    setText(b, all ? 'Mostrar menos' : text)
    setAttr(b, 'aria-expanded', String(all))
  }

  /** "Detalhes técnicos": nothing is built nor drawn while it is closed. */
  private paintTech(): void {
    if (!this.tech.open) return
    const now = this.host.now()
    this.techModel = buildPerfModel(this.get, this.slots, now)
    this.$('.perf-note').hidden = !this.techModel.daemonMissing
    const { memory, waits } = historyBands(this.history?.period ?? null, this.model?.chart ?? null, now)
    const all = [memory, ...this.techModel.bands, waits]
    const box = this.$('.perf-bands')
    all.forEach((band, i) => {
      let view = this.bands.get(band.id)
      if (!view) { view = new BandView(band.id); this.bands.set(band.id, view) }
      if (box.children[i] !== view.element) box.insertBefore(view.element, box.children[i] ?? null)
      view.paint(band)
    })
  }

  private nameOf(slotId: string): string | undefined {
    const s = this.slots?.find(x => x.slotId === slotId)
    return s ? slotName(s) : this.host.nameOf(slotId)
  }

  snapshot(): PerfSnapshot {
    return {
      id: this.id, polls: this.polls, polling: this.timer !== undefined || this.inFlight, paints: this.paints, range: this.range, model: this.model,
      tech: { open: this.tech.open, polls: this.techPolls, polling: this.techTimer !== undefined || this.techInFlight, model: this.techModel },
    }
  }
}

/** The screen's tab (data only, the core draws it): the title and the ×. */
export function perfTab(close: (id: string) => void): PaneTabSpec {
  return {
    describe: () => ({ icon: 'clock', title: PERF_TITLE, tooltip: `${PERF_TITLE}\nQuanta memória o tether usa, quando travou e por quê` }),
    close: { label: 'Fechar', aria: 'Fechar desempenho', run: close },
  }
}
