// The sections of the tab, in reading: precisa de você, entregáveis, plano, seus. Each item is one row, made once and updated in
// place by the ids an event names; a row never leaves the page for a change of its own text, so the focus, the scroll and the
// folds stay where they were. The plan is the accordion of plan-view.ts, mounted in the plan's body.
//
// Seam for the gestures (4b): every row says which item it is (`data-id`), the list has ONE listener per event type (click,
// contextmenu, keydown) that finds the row by `closest`, and `fillRow` is the single place that decides what a row holds. A
// gesture adds its text link or its sign there and its case to `onClick`; nothing else here changes.
import { icon } from '../../../app/renderer/icons.ts'
import type { PlanView } from '../plan-walk.ts'
import type { IssueDocument } from '../schema.ts'
import type { PlanAccordion } from './plan-view.ts'
import { rowOf, type GroupView, type LayoutView, type RowView, type SectionKey, type SectionView } from './view-rules.ts'

/** What the sections ask of the plan's accordion. */
export type PlanLike = Pick<PlanAccordion, 'update' | 'reveal' | 'setVisible' | 'dispose'>

/** `s:<section>` and `g:<section>.<group>`: true = folded, false = open; what is absent is as the layout says. */
export type SectionFolds = Record<string, boolean>

export interface SectionsOptions {
  root: HTMLElement
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** The row's sign: copy the link of the item. */
  onCopyLink(id: string): void
  /** Right click on a row, at page coordinates. */
  onMenu(id: string, at: { x: number; y: number }): void
  /** Draws the plan in the body it is given. */
  mountPlan(root: HTMLElement): PlanLike
  folds?: SectionFolds
  onFolds?(folds: SectionFolds): void
  visible?: boolean
}

interface Row { el: HTMLElement; copy: HTMLButtonElement; sig: string }
interface Sec { key: SectionKey; el: HTMLElement; body: HTMLElement; head?: HTMLButtonElement; headSig: string; plan?: PlanLike }

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const btn = (className: string, label: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  return b
}

/** The `data-*` of the nearest element that matches (the row, the fold line, the head). */
const dataOf = (from: HTMLElement, selector: string): DOMStringMap | undefined => (from.closest(selector) as HTMLElement | null)?.dataset

/** Makes the children of `parent` exactly `nodes`, in order, moving only what is out of place. */
function place(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const wanted = new Set<Node>(nodes)
  for (const c of [...parent.children]) if (!wanted.has(c)) c.remove()
  nodes.forEach((n, i) => { const at = parent.children[i]; if (at !== n) parent.insertBefore(n, at ?? null) })
}

export class Sections {
  private readonly o: SectionsOptions
  private readonly rows = new Map<string, Row>()
  private readonly secs = new Map<SectionKey, Sec>()
  private readonly lines = new Map<string, HTMLElement>()
  private folds: SectionFolds
  private visible: boolean
  private last: { doc: IssueDocument; layout: LayoutView; walk: PlanView } | undefined
  /** The ids of the rows in the page, in order, and the one the Tab key stops at. */
  private order: string[] = []
  private active: string | undefined
  private hit: string | undefined
  private readonly empty = make('p', 'is-empty')
  private disposed = false
  private readonly handlers: [string, (e: Event) => void][]

  constructor(options: SectionsOptions) {
    this.o = options
    this.folds = options.folds ?? {}
    this.visible = options.visible ?? true
    this.handlers = [
      ['click', (e) => { this.onClick(e.target as HTMLElement) }],
      ['contextmenu', (e) => { this.onContext(e as MouseEvent) }],
      ['keydown', (e) => { this.onKey(e as KeyboardEvent) }],
      ['focusin', (e) => { const id = dataOf(e.target as HTMLElement, '[data-id]')?.id; if (id) this.stopAt(id) }],
      ['animationend', (e) => { const t = e.target as HTMLElement; if (t.classList.contains('hit')) { t.classList.remove('hit'); this.hit = undefined } }],
    ]
    for (const [type, on] of this.handlers) options.root.addEventListener(type, on)
  }

  /** The folds as they are (what the tab saves). */
  get state(): SectionFolds { return this.folds }

  /** The rows in the page, by id (for the tests and the shell's own checks). */
  rowEl(id: string): HTMLElement | undefined { return this.rows.get(id)?.el }

  /**
   * The document as it is now. `dirty`: the ids an event changed (or `all`, the first time or after a gap). Only their rows are
   * looked at; a deliverable still to be made also follows the plan, whose rows may have moved.
   */
  update(doc: IssueDocument, layout: LayoutView, walk: PlanView, dirty: ReadonlySet<string> | 'all'): void {
    if (this.disposed) return
    this.last = { doc, layout, walk }
    this.render(dirty)
  }

  /** The tab went out of sight or came back; the plan's accordion follows. */
  setVisible(visible: boolean): void {
    this.visible = visible
    for (const s of this.secs.values()) s.plan?.setVisible(visible && !this.shut(s.key))
  }

  /** Opens the way to an item (its section, its group, the plan's milestones), scrolls to it and flashes it. False when it is not here. */
  reveal(id: string): boolean {
    const last = this.last
    if (this.disposed || !last) return false
    const found = this.where(id, last.layout)
    if (!found) return false
    let changed = false
    const open = (key: string, folded: boolean): void => { if ((this.folds[key] ?? folded) !== false) { this.folds[key] = false; changed = true } }
    if (this.shut(found.section.key)) open(`s:${found.section.key}`, false)
    if (found.group?.folded) open(this.groupKey(found.section.key, found.group), true)
    if (changed) { this.o.onFolds?.({ ...this.folds }); this.render(new Set()) }
    if (found.section.key === 'plan') return this.secs.get('plan')?.plan?.reveal(id) ?? false
    const row = this.rows.get(id)
    if (!row) return false
    if (this.hit && this.hit !== id) this.rows.get(this.hit)?.el.classList.remove('hit')
    row.el.scrollIntoView({ block: 'center' })
    row.el.classList.add('hit')
    this.hit = id
    this.stopAt(id)
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const [type, on] of this.handlers) this.o.root.removeEventListener(type, on)
    for (const s of this.secs.values()) s.plan?.dispose()
    this.o.root.replaceChildren()
    this.rows.clear()
    this.secs.clear()
    this.lines.clear()
  }

  // ---- drawing -----------------------------------------------------------------------------

  private shut(key: SectionKey): boolean { return !this.last?.layout.light && (this.folds[`s:${key}`] ?? false) }
  private groupKey(section: SectionKey, group: GroupView): string { return `g:${section}.${group.kind}` }

  private where(id: string, layout: LayoutView): { section: SectionView; group?: GroupView } | undefined {
    for (const section of layout.sections) {
      if (section.key === 'plan') { if (id[0] === 'p') return { section }; continue }
      const group = section.groups.find((g) => g.ids.includes(id))
      if (group) return { section, group }
    }
    return undefined
  }

  private render(dirty: ReadonlySet<string> | 'all'): void {
    const { doc, layout, walk } = this.last!
    const { root } = this.o
    const planTouched = dirty !== 'all' && [...dirty].some((id) => id[0] === 'p')
    const seen = new Set<string>()
    const order: string[] = []
    root.classList.toggle('light', layout.light)
    root.classList.toggle('two', !layout.light && layout.sections.some((s) => s.key === 'yours'))

    const els: HTMLElement[] = []
    const keep = new Set<SectionKey>()
    for (const section of layout.sections) {
      keep.add(section.key)
      const sec = this.sec(section.key)
      const shut = this.shut(section.key)
      this.head(sec, section, layout.light, shut)
      sec.body.hidden = shut
      if (section.key === 'plan') {
        sec.plan ??= this.o.mountPlan(sec.body)
        sec.plan.update(walk, dirty === 'all' ? [] : [...dirty], layout.light)
        sec.plan.setVisible(this.visible && !shut)
      } else {
        const nodes: HTMLElement[] = []
        if (!shut) {
          for (const group of section.groups) {
            const open = group.folded ? this.folds[this.groupKey(section.key, group)] === false : true
            if (group.folded) nodes.push(this.line(section.key, group, open))
            if (!open) continue
            for (const id of group.ids) {
              const row = this.row(id, doc, walk, dirty, planTouched)
              if (!row) continue
              seen.add(id)
              order.push(id)
              nodes.push(row.el)
            }
          }
        }
        place(sec.body, nodes)
      }
      els.push(sec.el)
    }
    for (const [key, sec] of [...this.secs]) {
      if (keep.has(key)) continue
      sec.plan?.dispose()
      this.secs.delete(key)
    }
    for (const id of [...this.rows.keys()]) if (!seen.has(id)) this.rows.delete(id)
    this.empty.textContent = layout.empty ?? ''
    place(root, layout.empty !== undefined ? [...els, this.empty] : els)
    this.order = order
    if (this.active === undefined || !this.rows.has(this.active)) this.active = undefined
    this.stopAt(this.active ?? order[0])
  }

  private sec(key: SectionKey): Sec {
    let s = this.secs.get(key)
    if (!s) {
      const body = make('div', 'is-sb')
      const el = make('section', `is-sec ${key}`, body)
      el.dataset.sec = key
      s = { key, el, body, headSig: '' }
      this.secs.set(key, s)
    }
    return s
  }

  /** The head: only outside the light form, and redone only when what it says changed. */
  private head(sec: Sec, view: SectionView, light: boolean, shut: boolean): void {
    if (light) { sec.head?.remove(); sec.head = undefined; sec.headSig = ''; sec.el.setAttribute('aria-label', view.title); return }
    sec.el.removeAttribute('aria-label')
    const sig = JSON.stringify([view.title, view.count, view.summary, view.aside, shut])
    if (sec.head && sec.headSig === sig) return
    const head = sec.head ?? btn('is-sh', view.title)
    head.title = ''
    head.removeAttribute('title')
    head.setAttribute('aria-expanded', String(!shut))
    head.dataset.sec = view.key
    head.replaceChildren(
      icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-sh-t', view.title),
      ...(view.count ? [make('span', 'is-cnt', String(view.count))] : []),
      ...(view.summary ? [make('span', 'is-sum', view.summary)] : []),
      ...(view.aside ? [make('span', 'is-as', view.aside)] : []),
    )
    if (!sec.head) { sec.head = head; sec.el.insertBefore(head, sec.body) }
    sec.headSig = sig
  }

  /** The line of a folded group ("2 respondidas: …"); the person opens it to read them. */
  private line(section: SectionKey, group: GroupView, open: boolean): HTMLElement {
    const key = this.groupKey(section, group)
    let b = this.lines.get(key)
    if (!b) {
      b = btn('is-fl', group.label ?? '')
      b.removeAttribute('title')
      b.dataset.fold = key
      this.lines.set(key, b)
    }
    const sig = `${open}|${group.label}|${group.peek}`
    if (b.dataset.sig !== sig) {
      b.dataset.sig = sig
      b.setAttribute('aria-expanded', String(open))
      b.replaceChildren(icon(open ? 'caret-down' : 'caret-right', 'is-car'), make('span', 'is-fl-l', group.label ?? ''), ...(!open && group.peek ? [make('span', 'is-fl-pk', group.peek)] : []))
    }
    return b
  }

  private row(id: string, doc: IssueDocument, walk: PlanView, dirty: ReadonlySet<string> | 'all', planTouched: boolean): Row | undefined {
    let row = this.rows.get(id)
    if (row && dirty !== 'all' && !dirty.has(id) && !(planTouched && id[0] === 'd')) return row
    const view = rowOf(doc, id, walk)
    if (!view) return undefined
    const sig = JSON.stringify(view)
    if (row?.sig === sig) return row
    if (!row) {
      const copy = btn('is-lk', 'Copiar link', icon('link'))
      copy.tabIndex = -1
      const el = make('div', 'is-it', copy)
      el.dataset.id = id
      el.tabIndex = -1
      row = { el, copy, sig }
      this.rows.set(id, row)
    }
    row.sig = sig
    this.fillRow(row, view)
    return row
  }

  /** What a row holds: the mark (CSS, no node), the text in full, and the one sign on the right. */
  private fillRow(row: Row, view: RowView): void {
    const { el, copy } = row
    for (const c of [...el.childNodes]) if (c !== copy) c.remove()
    el.dataset.k = view.kind
    el.dataset.st = view.kind === 'question' ? (view.open ? 'open' : 'answered') : view.kind === 'yours' ? (view.done ? 'done' : 'todo') : view.kind === 'plan' ? view.state : view.state
    const text = (cls: string, label: string | undefined, body: string): HTMLElement => {
      const s = make('span', cls)
      if (label) s.append(`${label} `)
      s.append(this.o.linkify(body))
      return s
    }
    const out: Node[] = []
    switch (view.kind) {
      case 'question':
        out.push(make('b', 'is-ti', this.o.linkify(view.text)))
        if (view.detail) out.push(text('is-p', undefined, view.detail))
        if (view.suggestion) out.push(text('is-p', 'Sugestão:', view.suggestion))
        if (view.options.length > 0) out.push(make('span', 'is-p', `Opções: ${view.options.join(' · ')}`))
        if (view.answer) out.push(text('is-p is-an', 'Resposta:', view.answer))
        break
      case 'deliverable':
        out.push(make('b', 'is-ti', this.o.linkify(view.text), ...(view.round ? [make('span', 'is-n', ` ${view.round}`)] : [])))
        if (view.note) out.push(text('is-p', undefined, view.note))
        if (view.how) out.push(text('is-p', view.howLabel, view.how))
        if (view.acts.length === 0 && view.word) out.push(make('span', 'is-w', view.word))
        break
      case 'yours':
        out.push(make('span', 'is-ti', this.o.linkify(view.text)))
        break
      case 'plan':
        out.push(make('span', 'is-ti', this.o.linkify(view.text)))
        break
    }
    for (const n of out) el.insertBefore(n, copy)
  }

  // ---- the one listener of each kind -------------------------------------------------------

  private onClick(target: HTMLElement): void {
    const fold = dataOf(target, '[data-fold]')?.fold
    if (fold) { this.toggle(fold, true); return }
    const head = dataOf(target, '.is-sh')?.sec
    if (head) { this.toggle(`s:${head}`, false); return }
    if (target.closest('.is-lk')) {
      const id = dataOf(target, '[data-id]')?.id
      if (id) this.o.onCopyLink(id)
    }
  }

  private toggle(key: string, dflt: boolean): void {
    if (!this.last) return
    this.folds[key] = !(this.folds[key] ?? dflt)
    this.o.onFolds?.({ ...this.folds })
    this.render(new Set())
  }

  private onContext(e: MouseEvent): void {
    const id = dataOf(e.target as HTMLElement, '[data-id]')?.id
    if (!id) return
    e.preventDefault()
    this.o.onMenu(id, { x: e.clientX, y: e.clientY })
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const from = dataOf(e.target as HTMLElement, '[data-id]')?.id
    if (from === undefined) return
    const next = this.order[this.order.indexOf(from) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (next === undefined) return
    e.preventDefault()
    this.rows.get(next)?.el.focus({ preventScroll: false })
  }

  /** The row the Tab key stops at (its sign too): one in the whole list. */
  private stopAt(id: string | undefined): void {
    if (this.active !== undefined && this.active !== id) this.mark(this.active, -1)
    this.active = id
    if (id !== undefined) this.mark(id, 0)
  }

  private mark(id: string, tab: number): void {
    const r = this.rows.get(id)
    if (!r) return
    r.el.tabIndex = tab
    r.copy.tabIndex = tab
  }
}
