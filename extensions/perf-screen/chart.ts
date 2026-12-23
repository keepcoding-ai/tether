// The memory chart of the "Desempenho" screen: stacked bands, and under them a lane with one mark per freeze. The drawing
// changes only with its model or its width; the reading under the mouse (or the arrows) is a layer of its own, so moving over
// the chart never redraws it. Every text here comes from perf-rules.ts's fixed words and numbers, never from a person.
import { CHART_BANDS, clockText, isYesterday, memText, secsText, totalOf, type ChartModel } from './perf-rules.ts'

const HEIGHT = 190
const LEFT = 48
const RIGHT = 6
const TOP = 20
const LANE = 30
const LANE_GAP = 8
const FOOT = 20
const BASE = TOP + HEIGHT
const LANE_BASE = BASE + LANE_GAP + LANE
const BOTTOM = LANE_BASE + FOOT
/** A freeze this long fills the lane. */
const TALLEST_MS = 2600
/** The least width a stretch needs to carry its word. */
const WORD_PX = 92

export const swatch = (band: string): HTMLElement => {
  const i = document.createElement('i')
  i.className = 'perf-key'
  i.dataset.band = band
  return i
}

const axisText = (mb: number): string => (mb === 0 ? '0' : mb < 1024 ? `${mb} MB` : `${(mb / 1024).toFixed(1).replace('.0', '').replace('.', ',')} GB`)

export class PerfChart {
  readonly element: HTMLElement
  private readonly plot: HTMLElement
  private readonly line: HTMLElement
  private readonly tip: HTMLElement
  private readonly observer: ResizeObserver
  private model: ChartModel | null = null
  private drawn = ''
  private width = 0
  /** Index in the series under the reading; null: none. */
  private at: number | null = null

  constructor() {
    this.element = document.createElement('div')
    this.element.className = 'perf-chart'
    this.element.tabIndex = 0
    this.element.setAttribute('role', 'img')
    this.element.innerHTML = '<div class="perf-plot"></div><div class="perf-line" hidden></div><div class="perf-tip" hidden></div>'
    this.plot = this.element.querySelector('.perf-plot')!
    this.line = this.element.querySelector('.perf-line')!
    this.tip = this.element.querySelector('.perf-tip')!
    this.element.addEventListener('pointermove', e => this.read(this.indexAt(e.clientX)))
    this.element.addEventListener('pointerleave', () => this.read(null))
    this.element.addEventListener('blur', () => this.read(null))
    this.element.addEventListener('keydown', e => {
      const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
      if (!d || !this.model) return
      e.preventDefault()
      const last = this.model.series.length - 1
      this.read(Math.max(0, Math.min(last, (this.at ?? last) + d * Math.max(1, Math.round(last / 60)))))
    })
    this.observer = new ResizeObserver(() => { if (this.element.clientWidth !== this.width) this.draw() })
    this.observer.observe(this.element)
  }

  dispose(): void { this.observer.disconnect() }

  paint(model: ChartModel): void {
    const key = JSON.stringify(model)
    if (key === this.drawn) return
    const held = this.at !== null && this.model ? this.model.series[this.at]?.t : undefined
    this.drawn = key
    this.model = model
    this.element.setAttribute('aria-label', model.aria)
    this.draw()
    // The reading stays on its instant when the series walks.
    if (held !== undefined) this.read(Math.max(0, model.series.findLastIndex(p => p.t <= held)))
  }

  private x(t: number): number {
    const m = this.model!
    return LEFT + (this.width - LEFT - RIGHT) * Math.max(0, Math.min(1, (t - m.from) / (m.to - m.from)))
  }

  private indexAt(clientX: number): number | null {
    const m = this.model
    if (!m || m.series.length === 0) return null
    const px = clientX - this.element.getBoundingClientRect().left
    let best = 0
    m.series.forEach((p, i) => { if (Math.abs(this.x(p.t) - px) < Math.abs(this.x(m.series[best]!.t) - px)) best = i })
    return best
  }

  private draw(): void {
    this.width = this.element.clientWidth
    const m = this.model
    const W = this.width
    if (!m || W < LEFT + RIGHT + 40) return // hidden or not laid out yet: the observer calls again
    const y = (mb: number): number => TOP + HEIGHT * (1 - mb / m.axis.top)
    let s = `<svg height="${BOTTOM}" viewBox="0 0 ${W} ${BOTTOM}" aria-hidden="true">`
    for (let g = 0; g <= m.axis.top; g += m.axis.step) s += `<line class="grid" x1="${LEFT}" x2="${W - RIGHT}" y1="${y(g)}" y2="${y(g)}"/><text x="${LEFT - 7}" y="${y(g) + 4}" text-anchor="end">${axisText(g)}</text>`
    const low = m.series.map(() => 0)
    for (const { id } of CHART_BANDS) {
      const up: string[] = []
      const down: string[] = []
      m.series.forEach((p, i) => {
        const x = this.x(p.t).toFixed(1)
        down.unshift(`${x} ${y(low[i]!).toFixed(1)}`)
        low[i]! += p[id]
        up.push(`${x} ${y(low[i]!).toFixed(1)}`)
      })
      s += `<path data-band="${id}" d="M${[...up, ...down].join('L')}Z"/>`
    }
    for (const q of m.quiet) {
      const x1 = this.x(q.from), x2 = this.x(q.to)
      if (x2 - x1 >= WORD_PX) s += `<text x="${(x1 + x2) / 2}" y="${TOP + HEIGHT / 2}" text-anchor="middle">${q.text}</text>`
    }
    const top = m.series[m.peak]
    if (top) {
      const px = this.x(top.t)
      s += `<text class="peak" x="${px}" y="${y(totalOf(top)) - 7}" text-anchor="${px > W - 90 ? 'end' : px < LEFT + 70 ? 'start' : 'middle'}">pico ${memText(totalOf(top))}</text>`
    }
    s += `<line class="grid" x1="${LEFT}" x2="${W - RIGHT}" y1="${LANE_BASE}" y2="${LANE_BASE}"/><text x="${LEFT - 7}" y="${LANE_BASE - 3}" text-anchor="end">travadas</text>`
    for (const f of m.freezes) {
      const h = Math.max(6, Math.min(1, f.ms / TALLEST_MS) * (LANE - 4))
      s += `<rect class="freeze" x="${(this.x(f.at) - 1.5).toFixed(1)}" y="${LANE_BASE - h}" width="3" height="${h}" rx="1.5"/>`
    }
    const parts = m.hours === 1 || W < 700 ? 4 : 6
    for (let i = 0; i <= parts; i++) {
      const t = m.from + (m.to - m.from) * i / parts
      s += `<text x="${this.x(t)}" y="${BOTTOM - 4}" text-anchor="${i === 0 ? 'start' : i === parts ? 'end' : 'middle'}">${i === parts ? 'agora' : clockText(t)}</text>`
    }
    this.plot.innerHTML = `${s}</svg>`
    if (this.at !== null) this.read(Math.min(this.at, m.series.length - 1))
  }

  private read(i: number | null): void {
    const m = this.model
    const p = i === null ? undefined : m?.series[i]
    this.at = p ? i : null
    this.element.classList.toggle('reading', p !== undefined)
    this.line.hidden = this.tip.hidden = p === undefined
    if (!m || !p) return
    const x = this.x(p.t)
    this.line.style.left = `${x}px`
    const right = x > this.width / 2
    this.tip.style.left = right ? '' : `${x + 10}px`
    this.tip.style.right = right ? `${this.width - x + 10}px` : ''
    const row = (label: string, value: string, cls = '', band?: string): HTMLElement => {
      const d = document.createElement('div')
      const a = document.createElement('span'), b = document.createElement('span')
      d.className = cls
      if (band) a.append(swatch(band))
      a.append(label)
      b.textContent = value
      d.append(a, b)
      return d
    }
    const near = m.freezes.filter(f => Math.abs(f.at - p.t) <= (m.to - m.from) / 120).sort((a, b) => b.ms - a.ms)[0]
    const when = i === m.series.length - 1 ? 'agora' : (isYesterday(p.t, m.to) ? 'ontem, ' : '') + clockText(p.t)
    this.tip.replaceChildren(row(when, memText(totalOf(p)), 't'), ...CHART_BANDS.map(b => row(b.name, memText(p[b.id]), '', b.id)),
      ...(near ? [row(`Travada, ${near.who}`, secsText(near.ms), 'f')] : []))
  }
}
