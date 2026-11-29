// The sessions box's left column (DOM): the ready-made views with their counts (from the daemon's summary) and the filters
// with their counts (from the query result's facets). The views are radio buttons; a filter is a checkbox per bucket.
// Updating counts never rebuilds what the person is pointing at: a section is rebuilt only when its buckets change.
import type { SessionsSummary } from '../../../src/daemon/sessions-index.ts'
import type { ViewId } from '../../../src/daemon/sessions-query.ts'
import { BOX_VIEWS, viewCount, viewCountText, viewLabel, type FacetId, type FacetSection } from './rules.ts'

export interface FiltersHost {
  onView(view: ViewId): void
  onFilter(facet: FacetId, bucket: string, on: boolean): void
  onClear(): void
}

interface SectionEls { details: HTMLDetailsElement; sum: HTMLElement; body: HTMLElement; keys: string }

export class SessionsFilters {
  readonly element: HTMLElement
  private readonly views = new Map<ViewId, { b: HTMLButtonElement; n: HTMLElement }>()
  private readonly sections = new Map<FacetId, SectionEls>()
  private readonly facetsEl: HTMLElement
  private readonly clear: HTMLButtonElement

  constructor(host: FiltersHost) {
    this.element = document.createElement('nav')
    this.element.className = 'sb-left'
    this.element.setAttribute('aria-label', 'Vistas e filtros')
    const vh = document.createElement('div')
    vh.className = 'sb-lh'
    vh.textContent = 'Vistas'
    const views = document.createElement('div')
    views.setAttribute('role', 'radiogroup')
    views.setAttribute('aria-label', 'Vistas')
    for (const v of BOX_VIEWS) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'sb-vw'
      b.setAttribute('role', 'radio')
      b.dataset.view = v
      const l = document.createElement('span'); l.className = 'vl'; l.textContent = viewLabel(v)
      const n = document.createElement('span'); n.className = 'n'
      b.append(l, n)
      views.append(b)
      this.views.set(v, { b, n })
    }
    const fh = document.createElement('div')
    fh.className = 'sb-lh'
    fh.append('Filtros')
    this.clear = document.createElement('button')
    this.clear.type = 'button'
    this.clear.className = 'sb-link'
    this.clear.textContent = 'Limpar filtros'
    fh.append(this.clear)
    this.facetsEl = document.createElement('div')
    this.element.append(vh, views, fh, this.facetsEl)

    views.addEventListener('click', ev => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('.sb-vw')
      if (b?.dataset.view) host.onView(b.dataset.view as ViewId)
    })
    this.facetsEl.addEventListener('change', ev => {
      const i = ev.target as HTMLInputElement
      if (i.dataset.facet && i.dataset.bucket !== undefined) host.onFilter(i.dataset.facet as FacetId, i.dataset.bucket, i.checked)
    })
    this.clear.addEventListener('click', () => host.onClear())
  }

  setView(view: ViewId): void {
    for (const [v, e] of this.views) {
      e.b.setAttribute('aria-checked', String(v === view))
      e.b.tabIndex = v === view ? 0 : -1
    }
  }

  setSummary(s: SessionsSummary | undefined): void {
    for (const [v, e] of this.views) {
      const t = viewCountText(v, s)
      if (e.n.textContent !== t) e.n.textContent = t
      if (v === 'calling') e.b.classList.toggle('hot', (viewCount(v, s) ?? 0) > 0)
    }
  }

  setFacets(sections: readonly FacetSection[], active: boolean): void {
    this.clear.hidden = !active
    for (const s of sections) {
      let els = this.sections.get(s.facet)
      if (!els) {
        const details = document.createElement('details')
        details.className = 'sb-fc'
        details.dataset.facet = s.facet
        details.open = s.facet === 'state'
        const summary = document.createElement('summary')
        summary.append(s.label)
        const sum = document.createElement('span'); sum.className = 'fs'
        summary.append(sum)
        const body = document.createElement('div')
        details.append(summary, body)
        this.facetsEl.append(details)
        els = { details, sum, body, keys: '' }
        this.sections.set(s.facet, els)
      }
      const t = s.ticked ? `${s.ticked} marcado${s.ticked > 1 ? 's' : ''}` : ''
      if (els.sum.textContent !== t) els.sum.textContent = t
      const keys = s.items.map(i => i.bucket).join('\u0000')
      if (keys !== els.keys) {
        els.keys = keys
        els.body.replaceChildren(...s.items.map(i => {
          const lb = document.createElement('label')
          lb.className = `sb-fv${s.facet === 'state' ? ` st-${i.bucket}` : ''}`
          const inp = document.createElement('input')
          inp.type = 'checkbox'
          inp.dataset.facet = s.facet
          inp.dataset.bucket = i.bucket
          const name = document.createElement('span'); name.className = 'lb'; name.textContent = i.label; name.title = i.label
          const n = document.createElement('span'); n.className = 'n'
          lb.append(inp)
          if (s.facet === 'state') { const d = document.createElement('span'); d.className = 'dot'; lb.append(d) }
          lb.append(name, n)
          return lb
        }))
      }
      s.items.forEach((item, k) => {
        const lb = els.body.children[k] as HTMLElement
        const inp = lb.querySelector('input')!
        if (inp.checked !== item.checked) inp.checked = item.checked
        const n = lb.querySelector<HTMLElement>('.n')!
        const text = item.count.toLocaleString('pt-BR')
        if (n.textContent !== text) n.textContent = text
        lb.classList.toggle('zero', item.count === 0 && !item.checked)
      })
    }
  }
}
