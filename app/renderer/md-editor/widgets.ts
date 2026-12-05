// The DOM widgets of the rich mode: bullet glyph, task box, fence language label, rendered table, frontmatter fold.
// Every widget is built from text alone (never innerHTML), and a task box writes exactly one character.
import { EditorSelection } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'
import type { WidgetKit } from './decorate.ts'
import { taskToggle, type MdFrontmatterModel, type MdInline, type MdLinkTarget, type MdTableModel } from './syntax.ts'

export interface WidgetHost {
  /** A mouse event on a link of a rendered table; true: the host took it (a link gesture), else it is the table's own. */
  link(target: MdLinkTarget, ev: MouseEvent): boolean
  /** The one-line tip of a link, shown as the browser's title when the pointer rests on it. */
  tip?(target: MdLinkTarget): string | undefined
  /** A press on the frontmatter fold: `collapsed` is the state asked for (the inverse of the one shown). */
  toggleFrontmatter?(collapsed: boolean): void
}

const BULLETS = ['•', '◦', '▪']

class BulletWidget extends WidgetType {
  readonly depth: number
  constructor(depth: number) {
    super()
    this.depth = depth
  }
  override toDOM(view: EditorView): HTMLElement {
    const s = view.dom.ownerDocument.createElement('span')
    s.className = 'md-bullet'
    s.textContent = BULLETS[this.depth % BULLETS.length]!
    return s
  }
  override eq(o: BulletWidget): boolean {
    return o.depth === this.depth
  }
}

class TaskWidget extends WidgetType {
  readonly checked: boolean
  constructor(checked: boolean) {
    super()
    this.checked = checked
  }
  override toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument
    const wrap = doc.createElement('span')
    wrap.className = 'md-task'
    const input = doc.createElement('input')
    input.type = 'checkbox'
    input.checked = this.checked
    input.tabIndex = -1
    input.setAttribute('aria-label', this.checked ? 'Tarefa feita' : 'Tarefa a fazer')
    // mousedown, not click: the editor must not move the selection (or lose focus) for a toggle.
    input.addEventListener('mousedown', e => {
      e.preventDefault()
      if (e.button !== 0 || view.state.readOnly) return
      const change = taskToggle(view.state, view.posAtDOM(wrap))
      if (change) view.dispatch({ changes: change, userEvent: 'input.toggle' })
    })
    input.addEventListener('click', e => e.preventDefault())
    wrap.append(input)
    return wrap
  }
  override eq(o: TaskWidget): boolean {
    return o.checked === this.checked
  }
  override ignoreEvent(): boolean {
    return true
  }
}

class FenceLabelWidget extends WidgetType {
  readonly lang: string
  constructor(lang: string) {
    super()
    this.lang = lang
  }
  override toDOM(view: EditorView): HTMLElement {
    const s = view.dom.ownerDocument.createElement('span')
    s.className = 'md-fence-label'
    s.textContent = this.lang
    return s
  }
  override eq(o: FenceLabelWidget): boolean {
    return o.lang === this.lang
  }
}

function renderInline(doc: Document, parts: readonly MdInline[], into: HTMLElement): void {
  for (const p of parts) {
    if (typeof p === 'string') {
      into.append(p)
      continue
    }
    let el: HTMLElement
    switch (p.t) {
      case 'strong': el = doc.createElement('strong'); el.className = 'md-strong'; renderInline(doc, p.c, el); break
      case 'em': el = doc.createElement('em'); el.className = 'md-em'; renderInline(doc, p.c, el); break
      case 'strike': el = doc.createElement('s'); el.className = 'md-strike'; renderInline(doc, p.c, el); break
      case 'code': el = doc.createElement('code'); el.className = 'md-code'; el.textContent = p.text; break
      case 'link': el = doc.createElement('span'); el.className = 'md-link'; el.dataset.href = p.href; el.title = p.href; renderInline(doc, p.c, el); break
      case 'wikilink': el = doc.createElement('span'); el.className = 'md-wikilink'; el.dataset.wikilink = p.target; el.textContent = p.text; break
    }
    into.append(el)
  }
}

class TableWidget extends WidgetType {
  readonly model: MdTableModel
  readonly host: WidgetHost
  constructor(model: MdTableModel, host: WidgetHost) {
    super()
    this.model = model
    this.host = host
  }
  override toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument
    const box = doc.createElement('div')
    box.className = 'md-table-widget'
    const table = doc.createElement('table')
    const [head, ...rows] = this.model.rows
    const fill = (tr: HTMLTableRowElement, cells: MdTableModel['rows'][number], tag: 'th' | 'td') => {
      cells.forEach((c, i) => {
        const cell = doc.createElement(tag)
        const align = this.model.align[i]
        if (align) cell.style.textAlign = align
        cell.dataset.offset = String(c.from)
        renderInline(doc, c.inline, cell)
        tr.append(cell)
      })
    }
    if (head) fill(table.createTHead().insertRow(), head, 'th')
    const body = table.createTBody()
    for (const r of rows) fill(body.insertRow(), r, 'td')
    box.append(table)
    this.drawLoose(doc, box)
    // A click puts the cursor in the clicked cell's source, which turns the table back into text; a link gesture (Ctrl+click,
    // the middle button, the context menu) goes to the host as everywhere else in the editor.
    const linkOf = (e: MouseEvent): MdLinkTarget | undefined => {
      const link = (e.target instanceof Element ? e.target : null)?.closest<HTMLElement>('[data-href],[data-wikilink],[data-found]')
      if (!link) return undefined
      if (link.dataset.found !== undefined) {
        const loose = this.model.loose?.[Number(link.dataset.found)]
        return loose ? { kind: 'found', value: loose.text, ref: loose.ref } : undefined
      }
      const w = link.dataset.wikilink
      const href = link.dataset.href ?? ''
      return w !== undefined ? { kind: 'wikilink', value: w } : { kind: /^[a-z][a-z0-9+.-]*:/i.test(href) ? 'url' : 'path', value: href }
    }
    const take = (e: MouseEvent): boolean => {
      const link = linkOf(e)
      if (!link || !this.host.link(link, e)) return false
      e.preventDefault()
      e.stopPropagation()
      return true
    }
    box.addEventListener('mousedown', e => {
      if (e.button === 1) { if (linkOf(e)) e.preventDefault(); return }
      if (e.button !== 0) return
      e.preventDefault()
      if (take(e)) return
      const target = e.target instanceof Element ? e.target : null
      const cell = target?.closest<HTMLElement>('[data-offset]')
      const base = view.posAtDOM(box)
      const pos = Math.min(view.state.doc.length, base + (cell ? Number(cell.dataset.offset) : 0))
      view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true, userEvent: 'select.pointer' })
      view.focus()
    })
    box.addEventListener('auxclick', e => { if (e.button === 1) take(e) })
    box.addEventListener('contextmenu', e => { take(e) })
    return box
  }
  /** Draws each loose link of the model as a link in the cell that holds it (the first unclaimed occurrence of its text). */
  private drawLoose(doc: Document, box: HTMLElement): void {
    const loose = this.model.loose ?? []
    if (loose.length === 0) return
    const cells = [...box.querySelectorAll<HTMLElement>('[data-offset]')]
    loose.forEach((l, i) => {
      let cell: HTMLElement | undefined
      for (const c of cells) if (Number(c.dataset.offset) <= l.offset) cell = c
      if (!cell) return
      const walker = doc.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n.parentElement)?.closest('.md-link,.md-wikilink,.md-code')) continue
        const text = n as Text
        const at = text.data.indexOf(l.text)
        if (at < 0) continue
        const target = text.splitText(at)
        target.splitText(l.text.length)
        const span = doc.createElement('span')
        span.className = 'md-link'
        span.dataset.found = String(i)
        const tip = this.host.tip?.({ kind: 'found', value: l.text, ref: l.ref })
        if (tip) span.title = tip
        target.replaceWith(span)
        span.append(target)
        return
      }
    })
  }
  override eq(o: TableWidget): boolean {
    const a = this.model.loose ?? [], b = o.model.loose ?? []
    return o.model.source === this.model.source && a.length === b.length && a.every((l, i) => l.offset === b[i]!.offset && l.text === b[i]!.text && l.ref === b[i]!.ref)
  }
  override get estimatedHeight(): number {
    return 16 + this.model.rows.length * 30
  }
  override ignoreEvent(): boolean {
    return true
  }
}

/** The name the header bar gives the frontmatter. */
export const FRONTMATTER_LABEL = 'Propriedades'

/**
 * The frontmatter's header bar, one block widget in both states: a chevron (▸ the option folds, ▾ it does not), the
 * label and, folded, the names of the top-level keys. The whole bar is the press target. It never changes the editor's
 * state: the press only asks the host (WidgetHost.toggleFrontmatter) for the inverse of the option, and the host decides.
 */
class FrontmatterWidget extends WidgetType {
  readonly model: MdFrontmatterModel
  readonly host: WidgetHost
  constructor(model: MdFrontmatterModel, host: WidgetHost) {
    super()
    this.model = model
    this.host = host
  }
  override toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument
    const { collapsed, keys, alone } = this.model
    const bar = doc.createElement('button')
    bar.type = 'button'
    bar.tabIndex = -1
    bar.className = alone ? 'md-fm-bar' : 'md-fm-bar md-fm-bar-open'
    bar.setAttribute('aria-expanded', String(!collapsed))
    bar.title = collapsed ? 'Expandir propriedades' : 'Recolher propriedades'
    const chevron = doc.createElement('span')
    chevron.className = 'md-fm-chevron'
    chevron.textContent = collapsed ? '▸' : '▾'
    const label = doc.createElement('span')
    label.className = 'md-fm-label'
    label.textContent = FRONTMATTER_LABEL
    bar.append(chevron, label)
    if (keys && keys.length) {
      const names = doc.createElement('span')
      names.className = 'md-fm-keys'
      names.textContent = keys.join(' · ')
      bar.append(names)
    }
    // mousedown, not click: the editor must not move the selection (which could unfold the block) for a toggle.
    bar.addEventListener('mousedown', e => {
      e.preventDefault()
      e.stopPropagation()
      if (e.button === 0) this.host.toggleFrontmatter?.(!collapsed)
    })
    return bar
  }
  override eq(o: FrontmatterWidget): boolean {
    return o.model.collapsed === this.model.collapsed && o.model.alone === this.model.alone && o.model.keys?.join('\n') === this.model.keys?.join('\n')
  }
  override get estimatedHeight(): number {
    return 30
  }
  override ignoreEvent(): boolean {
    return true
  }
}

export function createWidgetKit(host: WidgetHost): WidgetKit {
  return {
    bullet: depth => new BulletWidget(depth),
    task: checked => new TaskWidget(checked),
    fenceLabel: lang => new FenceLabelWidget(lang),
    table: model => new TableWidget(model, host),
    frontmatter: model => new FrontmatterWidget(model, host),
  }
}
