// The screen "O que eu crio viaja" (#84): one row per kind of thing, drawn from what travels.ts knows; the words are travels-rules.ts.
// A row is made again only when it says something else, so a kind that is going does not take the button of another from under the
// pointer; the focus goes on in the same control. No text that looks like a secret comes here: the extensions never give it.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneTabSpec } from '../../../app/renderer/ext-api.ts'
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import { TRAVELS_TITLE } from '../layouts.ts'
import type { TravelRowKind, TravelWait } from './travel-feed.ts'
import type { RowNow, Travels } from './travels.ts'
import { lineOf, ROW, T, upper } from './travels-rules.ts'

/** Things of a row shown before she asks for the rest. */
const SHOWN = 5
const WAIT_ICON: Readonly<Record<TravelWait['kind'], IconName>> = { secret: 'lock-key', versions: 'files', missing: 'question', stopped: 'warning', stays: 'monitor' }

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}

/** A part of the screen that is made again only when `sig` changes. */
interface Part { sig: string; el: HTMLElement }

export class TravelsView {
  readonly element = make('div', 'sync-tv')
  private readonly travels: Travels
  private readonly head = make('header', 'sync-tv-head')
  private readonly list = make('div', 'sync-tv-rows')
  private readonly foot = make('footer', 'sync-tv-foot')
  /** Said to a screen reader; the same words are on the row. */
  private readonly spoken = make('p', 'sync-tv-spoken')
  private readonly parts = new Map<string, Part>()
  private readonly all = new Set<TravelRowKind>()
  private readonly sub: { dispose(): void }
  private said = ''

  constructor(travels: Travels) {
    this.travels = travels
    this.spoken.setAttribute('role', 'status')
    this.element.append(this.head, this.list, this.foot, this.spoken)
    this.sub = travels.onDidChange(() => { this.paint() })
    this.paint()
  }

  focus(): void { this.element.querySelector<HTMLElement>('button')?.focus() }
  dispose(): void { this.sub.dispose() }

  private paint(): void {
    const t = this.travels
    const rows = t.rows()
    const asks = rows.some((r) => r.view?.state === 'ask' && r.view.blocked === undefined)
    this.part('head', this.head, [t.on, t.linked, t.turning, t.turnFailure], () => this.headEls())
    if (rows.length === 0) this.part('none', this.list, [], () => [make('p', 'sync-tv-none', T.none)])
    else {
      this.parts.delete('none')
      const els = rows.map((r) => this.rowEl(r))
      if (els.length !== this.list.children.length || els.some((e, i) => this.list.children[i] !== e)) this.list.replaceChildren(...els)
      for (const k of [...this.parts.keys()]) if (k.startsWith('row ') && !rows.some((r) => `row ${r.kind}` === k)) this.parts.delete(k)
    }
    this.part('foot', this.foot, [t.on, asks, t.turning], () => this.footEls(asks))
    const failed = [t.turnFailure, ...rows.map((r) => r.failure && `${ROW[r.kind].title}: ${r.failure.text}`)].filter((x) => x !== undefined).join(' ')
    if (failed !== this.said) { this.said = failed; this.spoken.textContent = failed }
  }

  /** Fills `el` when what it shows changed, the focus going on in the control of the same name. */
  private part(key: string, el: HTMLElement, shows: unknown, make: () => (Node | string)[]): HTMLElement {
    const sig = JSON.stringify(shows) ?? ''
    const was = this.parts.get(key)
    if (was?.el === el && was.sig === sig) return el
    this.parts.set(key, { sig, el })
    const active = document.activeElement as HTMLElement | null
    const held = active && el.contains(active) ? active.dataset.f : undefined
    el.replaceChildren(...make())
    if (held !== undefined) {
      const controls = [...el.querySelectorAll<HTMLElement>('button')]
      ;(controls.find((b) => b.dataset.f === held) ?? controls[0] ?? el).focus()
    }
    return el
  }

  private button(f: string, label: string, run: () => unknown, o: { primary?: boolean; busy?: boolean; off?: boolean; aria?: string; expanded?: boolean } = {}): HTMLButtonElement {
    const b = make('button', o.primary ? 'primary' : '', label)
    b.type = 'button'
    b.dataset.f = f
    if (o.aria !== undefined) b.setAttribute('aria-label', o.aria)
    if (o.expanded !== undefined) b.setAttribute('aria-expanded', String(o.expanded))
    // Not `disabled`: the focus would be lost while it is being done.
    if (o.busy || o.off) b.setAttribute('aria-disabled', 'true')
    if (o.busy) b.setAttribute('aria-busy', 'true')
    b.addEventListener('click', () => { if (!o.busy && !o.off) void run() })
    return b
  }

  private headEls(): Node[] {
    const t = this.travels
    const out: Node[] = [make('h1', '', T.title), make('p', 'sync-tv-about', T.about)]
    if (t.linked === false) out.push(make('div', 'sync-tv-box warn', icon('link-break'), make('p', '', T.link), this.button('connect', T.connect, () => { t.connect() }, { primary: t.on })))
    if (!t.on) {
      out.push(make('div', 'sync-tv-box', icon('info'), make('p', '', make('strong', '', `${T.offTitle}.`), ` ${T.off} ${T.onMeans}`),
        this.button('on', T.turnOn, () => t.turn(true), { primary: t.linked !== false, busy: t.turning, aria: `Ligar “${T.title}”` })))
    }
    if (t.turnFailure !== undefined) out.push(make('p', 'sync-tv-fail', t.turnFailure))
    return out
  }

  private footEls(asks: boolean): Node[] {
    const t = this.travels
    return [
      ...(asks ? [make('p', '', T.everywhere), make('p', '', T.scan), make('p', '', T.later)] : []),
      ...(t.on ? [this.button('off', T.turnOff, () => t.turn(false), { busy: t.turning })] : []),
    ]
  }

  private rowEl(r: RowNow): HTMLElement {
    const key = `row ${r.kind}`
    let el = this.parts.get(key)?.el
    if (!el) {
      el = make('section', 'sync-tv-row')
      el.dataset.kind = r.kind
      el.setAttribute('aria-label', ROW[r.kind].title)
      el.tabIndex = -1
    }
    return this.part(key, el, [r.view, r.busy, r.failure, this.all.has(r.kind)], () => this.rowEls(r))
  }

  private rowEls(r: RowNow): Node[] {
    const { title, yours, icon: name } = ROW[r.kind]
    const v = r.view
    const line = v ? lineOf(v, r.source.count, r.kind) : { text: r.failure ? `Não consegui saber como estão ${yours}.` : T.reading, tone: r.failure ? 'warn' as const : 'dim' as const }
    const acts: Node[] = []
    if (v?.state === 'ask' && v.blocked === undefined) acts.push(this.button('carry', T.carry, () => this.travels.carry(r.kind), { primary: true, busy: r.busy === 'carry', aria: `${T.carry} ${yours}` }))
    if (v?.open) { const { label, run } = v.open; acts.push(this.button('open', label, run, { aria: `${label}: ${title}` })) }
    const text = make('div', 'sync-tv-text', make('h2', '', title), make('p', `sync-tv-line ${line.tone}`, line.text))
    if (line.part !== undefined) text.append(this.bar(line.part, line.text))
    if (v?.state === 'ask' && v.blocked === undefined && v.will !== undefined) text.append(make('p', 'sync-tv-will', v.will))
    const out: Node[] = [make('div', 'sync-tv-main', icon(name), text, make('div', 'sync-tv-acts', ...acts))]
    if (r.failure && r.failure.at === undefined) {
      out.push(make('div', 'sync-tv-fail', make('span', '', r.failure.text), ...(r.failure.again ? [this.button('again', T.retry, () => this.travels.look([r.kind]), { aria: `${T.retry}: ${title}` })] : [])))
    }
    if (v && v.waits.length > 0) out.push(...this.waitEls(r, v.waits, v.more ?? 0))
    return out
  }

  private waitEls(r: RowNow, waits: readonly TravelWait[], more: number): Node[] {
    const open = this.all.has(r.kind)
    const shown = open ? waits : waits.slice(0, SHOWN)
    const ul = make('ul', 'sync-tv-waits', ...shown.map((w) => this.waitEl(r, w)))
    const out: Node[] = [ul]
    if (open && more > 0) out.push(make('p', 'sync-tv-more', `E mais ${more}, que aparecem aqui quando estas saírem.`))
    if (waits.length > SHOWN) {
      const n = waits.length - SHOWN + more
      out.push(this.button('more', open ? T.less : `Ver mais ${n}`, () => { if (open) this.all.delete(r.kind); else this.all.add(r.kind); this.paint() }, { expanded: open, aria: `${open ? T.less : `Ver mais ${n}`}: ${ROW[r.kind].title}` }))
    }
    return out
  }

  private waitEl(r: RowNow, w: TravelWait): HTMLElement {
    const text = make('div', 'sync-tv-wait-text')
    const { open } = w
    if (w.name !== undefined) {
      const name = open ? this.button(`open ${w.id}`, w.name, open, { aria: `Abrir ${w.name}` }) : make('span', '', w.name)
      name.classList.add('sync-tv-name')
      name.title = w.name
      text.append(name)
    }
    text.append(make('p', '', upper(w.text)))
    if (r.failure?.at === w.id) text.append(make('p', 'sync-tv-fail', r.failure.text))
    const acts = make('div', 'sync-tv-acts', ...(w.acts ?? []).map((a, n) => this.button(`${w.id} ${n}`, a.label, () => this.travels.act(r.kind, w.id, n), {
      busy: r.busy === `${w.id} ${n}`, off: r.busy !== undefined, ...(w.name !== undefined ? { aria: `${a.label}: ${w.name}` } : {}),
    })))
    const li = make('li', '', icon(WAIT_ICON[w.kind]), text, acts)
    li.dataset.wait = w.kind
    return li
  }

  private bar(part: number, label: string): HTMLElement {
    const fill = make('i', '')
    const n = Math.round(part * 100)
    fill.style.width = `${n}%`
    const bar = make('div', 'sync-tv-bar', fill)
    for (const [k, v] of [['role', 'progressbar'], ['aria-label', label], ['aria-valuemin', '0'], ['aria-valuemax', '100'], ['aria-valuenow', String(n)]] as const) bar.setAttribute(k, v)
    return bar
  }
}

/** The screen as a pane, in the quick view or as a tab: each asks the rows again when it comes to her sight. */
export class TravelsPane implements IContentRenderer {
  readonly element = make('div', 'sync-tv-pane')
  id = ''
  shown = false
  private readonly travels: Travels
  private view: TravelsView | undefined
  private readonly subs: { dispose(): void }[] = []

  constructor(travels: Travels) { this.travels = travels }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    this.view = new TravelsView(this.travels)
    this.element.append(this.view.element)
    const api = params.api as { isVisible?: boolean; onDidVisibilityChange?: (l: (e: { isVisible: boolean }) => void) => { dispose(): void } }
    const sub = api.onDidVisibilityChange?.((e) => { this.show(e.isVisible) })
    if (sub) this.subs.push(sub)
    this.show(api.isVisible ?? true)
  }

  private show(on: boolean): void {
    if (on === this.shown) return
    this.shown = on
    if (on) void this.travels.look()
  }

  focus(): void { this.view?.focus() }

  dispose(): void {
    this.shown = false
    for (const s of this.subs.splice(0)) s.dispose()
    this.view?.dispose()
    this.view = undefined
  }
}

export const travelsTab = (close: (id: string) => void): PaneTabSpec => ({
  describe: () => ({ icon: 'arrows-left-right', title: TRAVELS_TITLE, tooltip: `${TRAVELS_TITLE}\nO que já foi, o que está indo e o que espera você` }),
  close: { label: 'Fechar', aria: 'Fechar O que eu crio viaja', run: close },
})
