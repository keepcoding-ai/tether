// The issue's workflow on its tab ("workflow"): the rules (r1, r2…) as rows, the deviations (dev1…) as rows, the line that says which
// model the rules came from, and the one text field where the person writes the rules. Each row is an item like the plan's: its own
// block (a trecho), the link to copy, the right-click menu. The section is drawn only when the issue has rules or deviations, or while
// the person writes; it is redone only when what it says changed (a signature), and the tab calls it only while the tab is in sight.
// No timer, no request of its own: the shared list is asked by the menu that needs it (workflow-acts.ts).
import { icon } from '../../../app/renderer/icons.ts'
import type { IssueDocument } from '../schema.ts'
import type { IssueBar } from './issue-pane.ts'
import type { ItemStrips } from './item-strip.ts'
import type { PlanRowHook } from './plan-view.ts'
import { place } from './sections.ts'
import { devLine, devsOf, editText, headCount, originParts, ruleLine, rulesOf, saveKind, showsWorkflow, type DevLine, type RuleLine } from './wf-rules.ts'

export interface WfSectionPorts {
  linkify(text: string): Node
  /** The signs at the end of every row: discuss it, copy its link, and what the person pinned. */
  strips: ItemStrips
  /** Right click on a row (or the menu key). */
  onMenu(id: string, at: { x: number; y: number }): void
  /** A row was made or redone: the block's sign goes in here. */
  onRow(h: PlanRowHook): void
  /** The section's ⋯ (the app's action bar), made once when the section is first drawn. */
  bar(): IssueBar
  now(): number
  folded(): boolean
  toggle(): void
  /** The writing of the rules ended (saved or cancelled): the pane may settle the form it held meanwhile. */
  ended?(): void
  /** Writes the rules of the person's text; rejects with the cause in words. */
  save(text: string): Promise<void>
  /** A line for what was refused or not needed. */
  say(text: string | undefined): void
  /** The model's name in the origin line was pressed: opens that shared workflow's tab (a link only opens). */
  openModel(id: string): void
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

type Line = RuleLine | DevLine

export const WF_FIELD_HELP = 'Uma regra por linha, do jeito que você falaria.'

export class WorkflowSection {
  readonly element = make('section', 'is-fs wf')
  private readonly p: WfSectionPorts
  private readonly head = make('button', 'is-fh')
  private readonly from = make('p', 'is-wf-from')
  private readonly body = make('div', 'is-fbd')
  private readonly rows = new Map<string, { el: HTMLElement; strip: HTMLElement; sig: string }>()
  private bar: IssueBar | undefined
  private doc: IssueDocument | undefined
  private drawn: string | undefined
  private edit: { box: HTMLElement; input: HTMLTextAreaElement; save: HTMLButtonElement; note: HTMLElement; base: string; busy: boolean } | undefined
  private disposed = false
  private readonly click = (e: Event): void => { this.onClick(e) }
  private readonly context = (e: Event): void => { this.onContext(e as MouseEvent) }
  private readonly input = (): void => { this.onInput() }

  constructor(p: WfSectionPorts) {
    this.p = p
    this.element.dataset.sec = 'workflow'
    this.element.hidden = true
    this.head.type = 'button'
    this.head.dataset.wf = 'head'
    this.from.hidden = true
    const bar = make('div', 'is-fhd')
    this.bar = p.bar()
    bar.append(this.head, this.bar.element)
    this.element.append(bar, this.from, this.body)
    this.element.addEventListener('click', this.click)
    this.element.addEventListener('contextmenu', this.context)
  }

  /** Brings the section's head into view. */
  reveal(): void { this.element.scrollIntoView({ block: 'start' }) }

  /** The person has text in the field that differs from what is saved. */
  get hasDraft(): boolean { return this.edit !== undefined && this.edit.input.value !== this.edit.base }
  get editing(): boolean { return this.edit !== undefined }

  /** The ids of the rows drawn, in order (for the tests). */
  get ids(): string[] { return [...this.rows.keys()] }

  /** The document as it is now: drawn only when it differs from what is on show (the caller calls this only while the tab is in sight). */
  update(doc: IssueDocument): void {
    if (this.disposed) return
    this.doc = doc
    this.paint()
  }

  /** The folded state changed (the tab keeps it): drawn again. */
  refold(): void { this.drawn = undefined; this.paint() }

  /** Opens the field with the rules as they are; the one already open takes the focus. */
  write(): void {
    if (this.disposed || !this.doc) return
    if (this.edit) { this.edit.input.focus(); return }
    const box = make('div', 'is-wf-ed')
    const input = make('textarea', 'is-wf-in')
    input.rows = Math.max(6, rulesOf(this.doc).length * 2 + 2)
    input.placeholder = WF_FIELD_HELP
    input.setAttribute('aria-label', 'Regras do workflow')
    input.spellcheck = true
    const base = editText(this.doc)
    input.value = base
    const save = make('button', 'is-ac', 'Salvar')
    save.type = 'button'
    save.dataset.wf = 'save'
    const cancel = make('button', 'is-ac', 'Cancelar')
    cancel.type = 'button'
    cancel.dataset.wf = 'cancel'
    const note = make('p', 'is-wf-note', WF_FIELD_HELP)
    const buttons = make('div', 'is-fb')
    buttons.append(save, cancel)
    box.append(input, buttons, note)
    this.edit = { box, input, save, note, base, busy: false }
    input.addEventListener('input', this.input)
    this.drawn = undefined
    this.paint()
    input.focus()
  }

  private close(): void {
    const e = this.edit
    if (!e) return
    e.input.removeEventListener('input', this.input)
    this.edit = undefined
    this.drawn = undefined
    this.paint()
    this.p.ended?.()
  }

  private onInput(): void {
    const e = this.edit
    if (e) e.note.textContent = WF_FIELD_HELP
  }

  private async submit(): Promise<void> {
    const e = this.edit
    const doc = this.doc
    if (!e || !doc || e.busy) return
    const kind = saveKind(e.input.value, doc)
    if (kind === 'empty') { e.note.textContent = `${WF_FIELD_HELP} Escreva ao menos uma regra.`; return }
    if (kind === 'same') { this.close(); return }
    e.busy = true
    e.save.disabled = true
    try {
      await this.p.save(e.input.value)
      if (this.edit === e) this.close()
    } catch (err) {
      e.note.textContent = err instanceof Error ? err.message : String(err)
    } finally {
      e.busy = false
      e.save.disabled = false
    }
  }

  // ---- drawing -----------------------------------------------------------------------------

  private lines(doc: IssueDocument): Line[] {
    const now = this.p.now()
    return [...rulesOf(doc).map(ruleLine), ...devsOf(doc).map((d) => devLine(d, now))]
  }

  private paint(): void {
    const doc = this.doc
    if (!doc) return
    const open = showsWorkflow(doc, this.edit !== undefined)
    this.element.hidden = !open
    if (!open) { this.drawn = undefined; this.rows.clear(); this.body.replaceChildren(); return }
    const shut = this.p.folded() && this.edit === undefined
    const lines = this.lines(doc)
    const origin = originParts(doc)
    const sig = `${shut}|${this.edit !== undefined}|${headCount(doc)}|${origin ? origin.map((o) => `${o.workflow ?? ''}:${o.text}`).join('') : ''}|${lines.map((l) => l.sig).join('\n')}`
    if (sig === this.drawn) return
    this.drawn = sig
    this.head.setAttribute('aria-expanded', String(!shut))
    this.head.replaceChildren(icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-fh-t', 'workflow'), make('span', 'is-fh-n', headCount(doc)))
    this.from.hidden = origin === undefined || shut
    this.from.replaceChildren(...(origin ?? []).map((o) => {
      if (o.workflow === undefined) return document.createTextNode(o.text)
      const link = make('button', 'is-wf-model', o.text)
      link.type = 'button'
      link.dataset.wfOpen = o.workflow
      link.title = 'Abrir o workflow compartilhado'
      return link
    }))
    this.body.hidden = shut
    if (shut) { this.rows.clear(); this.body.replaceChildren(); return }
    if (this.edit) { this.rows.clear(); this.body.replaceChildren(this.edit.box); return }
    const keep = new Set<string>()
    const nodes: HTMLElement[] = []
    for (const l of lines) {
      keep.add(l.id)
      let r = this.rows.get(l.id)
      if (!r) {
        const strip = this.p.strips.make(l.id)
        this.p.strips.tab(strip, 0)
        const el = make('div', 'is-it wf-it', undefined)
        el.append(strip)
        el.dataset.id = l.id
        el.tabIndex = -1
        r = { el, strip, sig: '' }
        this.rows.set(l.id, r)
      }
      if (r.sig !== l.sig) { r.sig = l.sig; this.fill(r, l) }
      nodes.push(r.el)
    }
    for (const k of [...this.rows.keys()]) if (!keep.has(k)) this.rows.delete(k)
    // Only what is out of place moves: a block being written in a row keeps the keyboard.
    place(this.body, nodes)
  }

  /** What a row holds: the words of the rule, or of the deviation (who and when, what, why). What the tab owns in the row (the signs, `data-own`, and the block, `data-block`) stays. */
  private fill(r: { el: HTMLElement; strip: HTMLElement }, l: Line): void {
    const { el, strip } = r
    this.p.strips.update(strip, l.id)
    for (const c of [...el.childNodes]) { const d = (c as HTMLElement).dataset; if (d?.own === undefined && d?.block === undefined) c.remove() }
    el.dataset.k = l.kind === 'rule' ? 'rule' : 'dev'
    const out: Node[] = []
    if (l.kind === 'rule') {
      const t = make('span', 'is-ti')
      t.append(this.p.linkify(l.text))
      out.push(t)
    } else {
      const text = make('span', 'is-ti')
      text.append(this.p.linkify(l.text))
      const why = make('span', 'is-p is-dv-why')
      why.append('Porque: ', this.p.linkify(l.why))
      out.push(make('small', 'is-dv-h', l.head), text, why)
    }
    const stop = [...el.childNodes].find((c) => (c as HTMLElement).dataset?.own !== undefined) ?? strip
    for (const n of out) el.insertBefore(n, stop)
    this.p.onRow({ id: l.id, element: el, actions: strip, block: l.block, mount: (node) => { el.append(node) } })
  }

  // ---- gestures ----------------------------------------------------------------------------

  private onClick(e: Event): void {
    const t = e.target as HTMLElement
    const model = t.closest<HTMLElement>('[data-wf-open]')?.dataset.wfOpen
    if (model !== undefined) { this.p.openModel(model); return }
    const kind = t.closest<HTMLElement>('[data-wf]')?.dataset.wf
    if (kind === 'head') { this.p.toggle(); return }
    if (kind === 'save') { void this.submit(); return }
    if (kind === 'cancel') { this.close(); return }
    this.p.strips.click(t)
  }

  private onContext(e: MouseEvent): void {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-id]')?.dataset.id
    if (id === undefined) return
    e.preventDefault()
    this.p.onMenu(id, { x: e.clientX, y: e.clientY })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.edit?.input.removeEventListener('input', this.input)
    this.element.removeEventListener('click', this.click)
    this.element.removeEventListener('contextmenu', this.context)
    this.bar?.dispose()
    this.element.remove()
    this.rows.clear()
  }
}
