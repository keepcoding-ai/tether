// The issue's tab, in reading: the header (title, the sign of the description, the properties bar and the "com você" line), the
// state of the reading in words, and the sections. It holds ONE reference to the issue's document (client.open) and redraws only
// what an event names: the rows by id (sections.ts), the header when the summary was replaced. A tab out of sight marks itself
// stale and does nothing; on show it applies what is pending once. No timers, no requests of its own: the document is the client's.
import type { GroupPanelPartInitParameters } from 'dockview-core'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { derivePlan, type PlanView } from '../plan-walk.ts'
import type { IssueDocument, Summary } from '../schema.ts'
import type { DocChange, DocRef, DocState, IssuesClient } from './client.ts'
import { foldsOf, issueParams, noticeOf, paneTitle, type Notice } from './pane-rules.ts'
import type { PlanFolds } from './plan-rows.ts'
import type { PlanViewOptions } from './plan-view.ts'
import { Sections, type PlanLike, type SectionFolds } from './sections.ts'
import { headerOf, layoutOf, propsOf, whenText, type HeaderPart } from './view-rules.ts'

/** The app's markdown for reading, in a frame (description.ts). */
export interface MarkdownReader { element: HTMLElement; set(text: string): void; dispose(): void }

/** What the tab asks of the app. */
export interface IssueHost {
  client: Pick<IssuesClient, 'open'>
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** Copies the link of the issue (or of one item) and says so. */
  copyLink(issue: string, item: string | undefined): void
  /** The menu of an item (right click): built when it opens. */
  itemMenu(issue: string, item: string, at: { x: number; y: number }): void
  mountPlan(options: PlanViewOptions): PlanLike
  /** The reading piece for the description; asked the first time the person opens it. */
  markdown(): Promise<MarkdownReader>
  /** The tab's saved params changed. */
  saved(): void
  now(): number
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** What changed while the tab could not look. */
interface Pending { all: boolean; ids: Set<string> }

/** What the tests read of a tab. */
export interface IssueSnapshot {
  issueId: string
  title: string
  notice: string | undefined
  light: boolean
  rows: string[]
  visible: boolean
  stale: boolean
  paints: number
  description: { open: boolean; sign: boolean }
}

export class IssuePane {
  readonly element = make('div', 'is-pane')
  readonly issueId: string
  private readonly host: IssueHost
  private api: GroupPanelPartInitParameters['api'] | undefined
  private ref: DocRef | undefined
  private readonly subs: IDisposable[] = []
  private visible = true
  private pending: Pending = { all: true, ids: new Set() }
  private stale = false
  private asked: string | undefined
  private drawn: IssueDocument | undefined
  private drawnSummary: Summary | undefined
  private walk: { plan: IssueDocument['plan']; view: PlanView } | undefined
  private light = false
  private paintCount = 0
  private disposed = false
  private folds: SectionFolds = {}
  private planFolds: PlanFolds = {}
  private noticeSig = ''

  private readonly notice = make('div', 'is-notice')
  private readonly miss = make('p', 'is-miss')
  private readonly head = make('header', 'is-head')
  private readonly title = make('h1', 'is-t')
  private readonly sign = make('button', 'is-dsc')
  private readonly props = make('div', 'is-props')
  private readonly line = make('div', 'is-line')
  private readonly strip = make('div', 'is-strip')
  private readonly desc = make('div', 'is-desc')
  private readonly secs = make('div', 'is-secs')
  private reader: MarkdownReader | undefined
  private readerAsked = false
  private descOpen = false
  private descShown: string | undefined
  private sections: Sections | undefined

  constructor(host: IssueHost, issueId: string) {
    this.host = host
    this.issueId = issueId
    this.element.tabIndex = -1
    this.sign.type = 'button'
    this.sign.title = 'Descrição'
    this.sign.setAttribute('aria-label', 'Descrição da issue')
    this.sign.setAttribute('aria-expanded', 'false')
    this.sign.hidden = true
    const titleRow = make('div', 'is-title')
    titleRow.append(this.title, this.sign)
    this.head.append(titleRow, this.props, this.line, this.strip)
    this.notice.setAttribute('role', 'status')
    this.miss.setAttribute('role', 'status')
    this.miss.hidden = true
    this.desc.hidden = true
    this.head.hidden = true
    this.secs.hidden = true
    this.element.append(this.notice, this.head, this.desc, this.miss, this.secs)
  }

  init(p: GroupPanelPartInitParameters): void {
    this.api = p.api
    const params = p.params as { folds?: unknown; plan?: unknown } | undefined
    this.folds = foldsOf(params?.folds)
    this.planFolds = foldsOf(params?.plan)
    this.visible = p.api.isVisible !== false
    this.sections = new Sections({
      root: this.secs, linkify: (t) => this.host.linkify(t),
      onCopyLink: (id) => { this.host.copyLink(this.issueId, id) },
      onMenu: (id, at) => { this.host.itemMenu(this.issueId, id, at) },
      mountPlan: (root) => this.host.mountPlan({
        root, scroller: this.element, linkify: (t) => this.host.linkify(t),
        onCopyLink: (id) => { this.host.copyLink(this.issueId, id) }, onMenu: (id, at) => { this.host.itemMenu(this.issueId, id, at) },
        folds: this.planFolds, onFolds: (f) => { this.planFolds = f; this.keep() }, visible: this.visible,
      }),
      folds: this.folds, onFolds: (f) => { this.folds = f; this.keep() }, visible: this.visible,
    })
    // One listener per kind for the whole header; the notice's "Tentar de novo" and the description's sign.
    const click = (e: Event): void => {
      const t = e.target as HTMLElement
      if (t.closest('[data-retry]')) void this.ref?.reload()
      else if (t.closest('.is-dsc')) this.toggleDescription()
    }
    this.element.addEventListener('click', click)
    this.subs.push({ dispose: () => { this.element.removeEventListener('click', click) } })
    this.ref = this.host.client.open(this.issueId)
    this.subs.push(this.ref.onDidChange((c) => { this.onChange(c) }))
    const vis = p.api.onDidVisibilityChange?.((e) => { this.setVisible(e.isVisible) })
    if (vis) this.subs.push(vis)
    this.title.textContent = paneTitle(this.api.title)
    this.onChange({ id: this.issueId, ids: [], summary: true, status: true, first: this.ref.state().doc !== undefined })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const s of this.subs) s.dispose()
    this.ref?.dispose()
    this.sections?.dispose()
    this.reader?.dispose()
    this.element.remove()
  }

  /** A link named an item: open the way to it, scroll, flash. Out of sight (or before the reading) it only marks it for later. */
  reveal(item: string | undefined): void {
    if (!item || this.disposed) return
    if (!this.visible || this.drawn === undefined) { this.asked = item; return }
    this.show(item)
  }

  snapshot(): IssueSnapshot {
    return {
      issueId: this.issueId, title: this.title.textContent ?? '', notice: this.noticeSig === '' ? undefined : this.noticeSig.split('|')[0],
      light: this.light, rows: [...this.element.querySelectorAll('.is-it')].map((e) => (e as HTMLElement).dataset.id ?? ''),
      visible: this.visible, stale: this.stale, paints: this.paintCount, description: { open: this.descOpen, sign: !this.sign.hidden },
    }
  }

  // ---- what changed ------------------------------------------------------------------------

  private keep(): void {
    this.api?.updateParameters({ ...issueParams(this.issueId), folds: this.folds, plan: this.planFolds })
    this.host.saved()
  }

  private onChange(c: DocChange): void {
    if (this.disposed) return
    const doc = this.ref?.state().doc
    // The title costs nothing and the tab shows it even when the content is not in sight.
    if (doc && (c.summary || c.first)) this.api?.setTitle?.(paneTitle(doc.summary.title))
    if (c.first || this.drawn === undefined) this.pending.all = true
    for (const id of c.ids) this.pending.ids.add(id)
    if (!this.visible) { this.stale = true; return }
    this.flush()
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible || this.disposed) return
    this.visible = visible
    if (visible && this.stale) this.flush()
    this.sections?.setVisible(visible)
    if (visible && this.asked !== undefined && this.drawn !== undefined) { const item = this.asked; this.show(item) }
  }

  private show(item: string): void {
    this.asked = undefined
    const ok = this.sections?.reveal(item) ?? false
    this.miss.hidden = ok
    if (!ok) this.miss.textContent = `O item ${item} não está nesta issue: pode ter sido removido, ou o link é de outra.`
  }

  /** Pays what is pending, once. */
  private flush(): void {
    const pending = this.pending
    this.pending = { all: false, ids: new Set() }
    this.stale = false
    this.paintCount++
    const state = this.ref!.state()
    this.paintNotice(state)
    const doc = state.doc
    const blocked = noticeOf(this.issueId, state)?.blocks ?? false
    this.head.hidden = this.secs.hidden = doc === undefined || blocked
    if (!doc || blocked) return
    if (doc !== this.drawn) {
      if (doc.summary !== this.drawnSummary) this.paintHead(doc)
      this.paintDescription(doc)
      if (this.walk?.plan !== doc.plan) this.walk = { plan: doc.plan, view: derivePlan(doc.plan) }
      const layout = layoutOf(doc, this.walk.view)
      this.light = layout.light
      this.sections?.update(doc, layout, this.walk.view, pending.all || this.drawn === undefined ? 'all' : pending.ids)
      this.drawn = doc
      this.drawnSummary = doc.summary
    }
    if (this.asked !== undefined && this.visible) this.show(this.asked)
  }

  // ---- the state of the reading ------------------------------------------------------------

  private paintNotice(state: DocState): void {
    const n: Notice | undefined = noticeOf(this.issueId, state)
    const sig = n ? `${n.kind}|${n.text}|${n.next}|${n.retry}` : ''
    if (sig === this.noticeSig) return
    this.noticeSig = sig
    this.notice.hidden = n === undefined
    this.notice.dataset.kind = n?.kind ?? ''
    if (!n) { this.notice.replaceChildren(); return }
    const out: HTMLElement[] = [make('p', 'is-nt', n.text)]
    if (n.next) out.push(make('p', 'is-nx', n.next))
    if (n.retry) {
      const b = make('button', 'is-retry', 'Tentar de novo')
      b.type = 'button'
      b.dataset.retry = '1'
      out.push(b)
    }
    this.notice.replaceChildren(...out)
  }

  // ---- the header --------------------------------------------------------------------------

  private paintHead(doc: IssueDocument): void {
    const head = headerOf(doc)
    const s = doc.summary
    this.title.textContent = head.title
    this.sign.hidden = !head.hasDescription
    if (!head.hasDescription && this.descOpen) { this.descOpen = false; this.desc.hidden = true; this.sign.setAttribute('aria-expanded', 'false') }
    const now = this.host.now()
    const bar: HTMLElement[] = []
    for (const p of propsOf(s)) {
      if (p.key === 'state' && p.value.kind === 'state') {
        const e = make('span', 'is-pr is-state', p.value.word)
        e.dataset.stage = p.value.stage
        e.title = p.value.tip
        bar.push(e)
      } else if (p.key === 'owner' && p.value.kind === 'agent') {
        const to = propsOf(s).find((x) => x.key === 'to')
        const toName = to?.value.kind === 'agent' ? to.value.name : ''
        bar.push(make('span', 'is-pr is-who', `${p.value.name} → ${toName}`))
      } else if (p.key === 'to' && p.value.kind === 'agent' && !s.owner) bar.push(make('span', 'is-pr is-who', `para ${p.value.name}`))
      else if (p.key === 'tags' && p.value.kind === 'tags') for (const tag of p.value.tags) bar.push(make('span', 'is-pr is-tag', tag))
    }
    const opened = propsOf(s).find((x) => x.key === 'openedBy')
    const when = make('span', 'is-pr is-when', `alterada ${whenText(s.updated, now)}`)
    when.title = `aberta ${whenText(s.created, now)}${opened?.value.kind === 'agent' ? ` por ${opened.value.name}` : ''}`
    bar.push(when)
    this.props.replaceChildren(...bar)
    this.line.replaceChildren(...head.parts.map(partEl))
    this.line.hidden = head.parts.length === 0
    this.strip.textContent = head.strip?.text ?? ''
    this.strip.hidden = head.strip === undefined
    this.head.classList.toggle('light', head.light)
  }

  // ---- the description ---------------------------------------------------------------------

  private toggleDescription(): void {
    this.descOpen = !this.descOpen
    this.sign.setAttribute('aria-expanded', String(this.descOpen))
    this.desc.hidden = !this.descOpen
    if (this.descOpen && this.drawn) this.paintDescription(this.drawn)
  }

  /** The text is given to the reader only while the person has it open: closed, a new body is only noted. */
  private paintDescription(doc: IssueDocument): void {
    if (!this.descOpen) { this.descShown = undefined; return }
    if (!this.reader) {
      if (this.readerAsked) return
      this.readerAsked = true
      void this.host.markdown().then((r) => {
        if (this.disposed) { r.dispose(); return }
        this.reader = r
        this.desc.append(r.element)
        if (this.drawn) this.paintDescription(this.drawn)
      })
      return
    }
    if (this.descShown !== doc.description) { this.descShown = doc.description; this.reader.set(doc.description) }
  }
}

function partEl(p: HeaderPart): HTMLElement {
  switch (p.kind) {
    case 'with-you': return make('span', 'is-part is-wy', p.text)
    case 'doing': { const e = make('span', 'is-part is-doing', `${p.who ? `${p.who} faz: ` : ''}${p.text}${p.more > 0 ? ` +${p.more}` : ''}`); e.title = p.title; return e }
    case 'checking': return make('span', 'is-part', p.text)
    case 'idle': return make('span', 'is-part is-dim', p.text)
    case 'closed': return make('span', 'is-part', `${p.text} ${p.aval}`)
  }
}
