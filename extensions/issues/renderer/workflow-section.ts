// The issue's workflow on its tab ("workflow"): the rules (r1, r2…) as rows, the deviations (dev1…) as rows, the line that says which
// model the rules came from, and the one text field where the person writes the rules. Each row is an item like the plan's: its own
// block (a trecho), the link to copy, the right-click menu. A deviation folds to what was done; a rule with a block opens it. Folding the
// section over the field hides it with its text. The section is drawn only when the issue has rules or deviations, or while
// the person writes; it is redone only when what it says changed (a signature), and the tab calls it only while the tab is in sight.
// No timer, no request of its own: the shared list is asked by the menu that needs it (workflow-acts.ts).
import { icon } from '../../../app/renderer/icons.ts'
import type { IssueDocument } from '../schema.ts'
import { andMore, SECTION_TITLE } from '../words.ts'
import { BlockFolds, type Blocks } from './blocks.ts'
import { localFolds, type ItemFolds } from './fold-memory.ts'
import { allButton, paintAll, type Foldable } from './fold-parts.ts'
import { itemKey } from './fold-rules.ts'
import type { IssueBar } from './issue-pane.ts'
import type { ItemStrips } from './item-strip.ts'
import { LineHead, lineNodes } from './line-head.ts'
import type { PlanRowHook } from './plan-view.ts'
import { place } from './sections.ts'
import { devLine, devsOf, editText, headCount, originParts, ruleLine, ruleLines, rulesOf, rulesTaken, sameRules, saveKind, showsWorkflow, wfTakenLine, type DevLine, type RuleLine, type WfTaker } from './wf-rules.ts'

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
  /** What she folded or opened of the rows (`i:<id>`), kept by the pane; absent, it lasts as long as the section. */
  folds?: ItemFolds
  /** The markdown blocks: a rule's opens and closes with its row. Absent, only its sign shows it. */
  blocks?: Pick<Blocks, 'show' | 'close' | 'elementOf' | 'onDidFold'>
  /** The writing of the rules ended (saved or cancelled): the pane may settle the form it held meanwhile. */
  ended?(): void
  /** Writes the rules of the person's text; rejects with the cause in words. */
  save(text: string): Promise<void>
  /** Who changed the rules last; undefined when the activity does not say. */
  changedBy?(): Promise<WfTaker | undefined>
  /** A line for what was refused or not needed. */
  say(text: string | undefined): void
  /** The identity badge of the agent who deviated (`key`: what it shows now, so the row is redone when that changes), as the rest of the issue draws an agent. */
  who(id: string, name: string): { key: string; build(): HTMLElement }
  /** The model's name in the origin line was pressed: opens that shared workflow's tab (a link only opens). */
  openModel(id: string): void
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** A deviation row also knows who made it: its badge is drawn before the words. */
type DevRow = DevLine & { by: string; byName: string }
type Line = RuleLine | DevRow
/** Somebody changed the rules while the person wrote: what they say now, who did it (undefined: not known yet), and whether she reads them. */
interface Taken { now: string; who: WfTaker | 'nobody' | undefined; seen: boolean }
interface Edit { box: HTMLElement; input: HTMLTextAreaElement; save: HTMLButtonElement; see: HTMLButtonElement; cancel: HTMLButtonElement; taken: HTMLElement; note: HTMLElement; base: string; busy: boolean; was?: Taken | undefined }

interface Row { el: HTMLElement; strip: HTMLElement; head: LineHead; sig: string }

/** What the folded section says while the field for the rules is open in it. */
export const WF_WRITING = 'Você está escrevendo as regras'
export const WF_FIELD_HELP = 'Uma regra por linha, do jeito que você falaria.'

const isRule = (id: string): boolean => id[0] === 'r'

export class WorkflowSection implements Foldable {
  readonly element = make('section', 'is-fs wf')
  private readonly p: WfSectionPorts
  private readonly head = make('button', 'is-fh')
  private readonly from = make('p', 'is-wf-from')
  private readonly body = make('div', 'is-fbd')
  private readonly rows = new Map<string, Row>()
  private readonly allBtn = allButton('workflow')
  private readonly line = make('button', 'is-sl')
  private readonly folds: ItemFolds
  private readonly rules: BlockFolds | undefined
  private bar: IssueBar | undefined
  private doc: IssueDocument | undefined
  private drawn: string | undefined
  private edit: Edit | undefined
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
    this.head.dataset.line = ''
    this.line.type = 'button'
    this.line.tabIndex = -1
    this.line.dataset.wf = 'head'
    this.folds = p.folds ?? localFolds()
    if (p.blocks) this.rules = new BlockFolds({ blocks: p.blocks, folds: this.folds, mine: isRule, painted: () => { this.paintFolds() } })
    this.from.hidden = true
    const bar = make('div', 'is-fhd')
    this.bar = p.bar()
    bar.append(this.head, this.bar.element, this.allBtn)
    this.element.append(bar, this.line, this.from, this.body)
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
    this.checkTaken(doc)
    this.paint()
  }

  // ---- folds -------------------------------------------------------------------------------

  /** The rows with something under their line: every deviation (its reason), and the rules with a block. */
  private foldable(): string[] {
    const { doc } = this
    if (!doc) return []
    return [...(this.rules ? rulesOf(doc).filter((r) => r.block).map((r) => r.id) : []), ...devsOf(doc).map((d) => d.id)]
  }
  private isOpen(id: string): boolean { return isRule(id) ? this.rules?.isOpen(id) === true : this.folds.of(itemKey(id)) !== true }
  hasFolds(): boolean { return this.foldable().length > 0 }
  anyOpen(): boolean { return this.foldable().some((id) => this.isOpen(id)) }
  foldAll(open: boolean): void {
    const ids = this.foldable()
    if (ids.length === 0) return
    this.folds.set(Object.fromEntries(ids.filter((id) => !isRule(id)).map((id) => [itemKey(id), !open])))
    this.rules?.setAll(ids.filter(isRule), open)
    this.paintFolds()
  }

  private toggleRow(id: string): void {
    if (isRule(id)) this.rules?.toggle(id)
    else { this.folds.set({ [itemKey(id)]: this.isOpen(id) }); this.paintFolds() }
  }

  /** The chevrons of the rows drawn, and the button of all of them. */
  private paintFolds(): void {
    const lines = this.doc ? new Map([...rulesOf(this.doc), ...devsOf(this.doc)].map((l) => [l.id, l])) : undefined
    const can = new Set(this.foldable())
    for (const [id, r] of this.rows) {
      const folds = can.has(id)
      const shut = folds && !this.isOpen(id)
      r.head.folds(folds ? itemKey(id) : undefined, r.el)
      // A rule is read whole, folded or not: only a deviation is cut to one line.
      r.head.paint(shut, isRule(id) ? '' : lines?.get(id)?.text ?? '')
      r.el.classList.toggle('shut', shut)
      if (isRule(id)) this.rules?.row(id, r.el, folds)
    }
    const has = can.size > 0 && !this.p.folded() && this.edit === undefined
    // Its room stays, so the count beside it does not move.
    this.allBtn.classList.toggle('off', !has)
    this.allBtn.disabled = !has
    if (has) paintAll(this.allBtn, this.anyOpen(), SECTION_TITLE.workflow)
  }

  private clearRows(): void {
    for (const id of this.rows.keys()) this.rules?.gone(id)
    this.rows.clear()
  }

  /** The folded state changed (the tab keeps it): drawn again. */
  refold(): void { this.drawn = undefined; this.paint() }

  /** Opens the field with the rules as they are; the one already open takes the focus. */
  write(): void {
    if (this.disposed || !this.doc) return
    if (this.p.folded()) this.p.toggle()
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
    const see = make('button', 'is-ac', 'Ver as regras novas')
    see.type = 'button'
    see.dataset.wf = 'see'
    see.hidden = true
    const taken = make('div', 'is-wf-tk')
    taken.setAttribute('role', 'status')
    taken.hidden = true
    const note = make('p', 'is-wf-note', WF_FIELD_HELP)
    const buttons = make('div', 'is-fb')
    buttons.append(save, see, cancel)
    box.append(input, buttons, taken, note)
    this.edit = { box, input, save, see, cancel, taken, note, base, busy: false }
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

  /** The rules moved under the field. Her own save leaves everything for its end; rules that say her base or her draft tell nothing. */
  private checkTaken(doc: IssueDocument): void {
    const e = this.edit
    if (!e || e.busy) return
    const now = editText(doc)
    if (!rulesTaken(e.base, e.input.value, now)) e.was = undefined
    else if (!e.was || !sameRules(e.was.now, now)) {
      const t: Taken = e.was = { now, who: undefined, seen: e.was?.seen ?? false }
      void (this.p.changedBy?.() ?? Promise.resolve(undefined)).catch(() => undefined).then((who) => {
        if (this.edit !== e || e.was !== t) return
        t.who = who ?? 'nobody'
        this.paintTaken()
      })
    }
    this.paintTaken()
  }

  /** The line over the field's buttons when the rules changed meanwhile, the new rules when she asks, and the buttons' words. */
  private paintTaken(): void {
    const e = this.edit
    if (!e) return
    const t = e.was
    e.save.textContent = t ? 'Salvar assim mesmo' : 'Salvar'
    e.cancel.textContent = t ? 'Descartar' : 'Cancelar'
    e.cancel.classList.toggle('quiet', t !== undefined)
    const lines = t ? ruleLines(t.now) : []
    e.see.hidden = lines.length === 0
    e.see.textContent = t?.seen ? 'Esconder as regras novas' : 'Ver as regras novas'
    e.see.setAttribute('aria-expanded', String(t?.seen === true))
    e.taken.hidden = t === undefined
    if (!t) { e.taken.replaceChildren(); return }
    const line = make('span', 'is-tl')
    line.append(icon('pencil-simple'), wfTakenLine(e.base, t.now, t.who))
    const list = make('ol', 'is-wf-new')
    list.append(...lines.map((l) => make('li', '', l)))
    e.taken.replaceChildren(line, ...(t.seen && lines.length > 0 ? [list] : []))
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
    return [...rulesOf(doc).map(ruleLine), ...devsOf(doc).map((d): DevRow => {
      const l = devLine(d, now)
      return { ...l, by: d.by, byName: d.byName, sig: `${l.sig}|${d.by}|${this.p.who(d.by, d.byName).key}` }
    })]
  }

  private paint(): void {
    const doc = this.doc
    if (!doc) return
    const open = showsWorkflow(doc, this.edit !== undefined)
    this.element.hidden = !open
    if (!open) { this.drawn = undefined; this.clearRows(); this.body.replaceChildren(); return }
    const shut = this.p.folded()
    const lines = this.lines(doc)
    const origin = originParts(doc)
    const sig = `${shut}|${this.edit !== undefined}|${headCount(doc)}|${origin ? origin.map((o) => `${o.workflow ?? ''}:${o.text}`).join('') : ''}|${lines.map((l) => l.sig).join('\n')}`
    if (sig === this.drawn) return
    this.drawn = sig
    this.head.setAttribute('aria-expanded', String(!shut))
    this.head.replaceChildren(icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-fh-t', SECTION_TITLE.workflow), make('span', 'is-fh-n', headCount(doc)))
    this.from.hidden = origin === undefined || shut
    const words = make('span', 'is-wf-fw')
    words.append(...(origin ?? []).map((o) => {
      if (o.workflow === undefined) return document.createTextNode(o.text)
      const link = make('button', 'is-wf-model', o.text)
      link.type = 'button'
      link.dataset.wfOpen = o.workflow
      link.title = 'Abrir o workflow compartilhado'
      return link
    }))
    this.from.replaceChildren(icon('list-checks'), words)
    this.body.hidden = shut
    this.body.setAttribute('role', 'list')
    this.line.hidden = !shut
    if (shut) this.line.replaceChildren(...lineNodes(this.edit ? [{ kind: 'text', text: WF_WRITING }] : [{ kind: 'text', text: lines[0]!.text }, ...(lines.length > 1 ? [{ kind: 'more' as const, text: andMore(lines.length - 1) }] : [])]))
    if (this.edit) {
      this.clearRows()
      // Already there, it is not moved: what she writes keeps its field, hidden or not.
      if (!this.body.contains(this.edit.box)) this.body.replaceChildren(this.edit.box)
      this.paintFolds()
      return
    }
    if (shut) { this.clearRows(); this.body.replaceChildren(); this.paintFolds(); return }
    const keep = new Set<string>()
    const nodes: HTMLElement[] = []
    for (const l of lines) {
      keep.add(l.id)
      let r = this.rows.get(l.id)
      if (!r) {
        const strip = this.p.strips.make(l.id)
        this.p.strips.tab(strip, 0)
        const el = make('div', 'is-it wf-it', undefined)
        const head = new LineHead()
        head.el.tabIndex = 0
        el.append(head.el, strip)
        el.dataset.id = l.id
        r = { el, strip, head, sig: '' }
        this.rows.set(l.id, r)
      }
      if (r.sig !== l.sig) { r.sig = l.sig; this.fill(r, l) }
      nodes.push(r.el)
    }
    for (const k of [...this.rows.keys()]) if (!keep.has(k)) { this.rows.delete(k); this.rules?.gone(k) }
    // Only what is out of place moves: a block being written in a row keeps the keyboard.
    place(this.body, nodes)
    this.paintFolds()
  }

  /** What a row holds: the words of the rule or of what was done, and under a deviation's line who and when, and why. What the tab owns in the row (the signs, `data-own`, and the block, `data-block`) stays. */
  private fill({ el, strip, head }: Row, l: Line): void {
    this.p.strips.update(strip, l.id)
    for (const c of [...el.childNodes]) { const d = (c as HTMLElement).dataset; if (c !== head.el && d?.own === undefined && d?.block === undefined) c.remove() }
    el.dataset.k = l.kind === 'rule' ? 'rule' : 'dev'
    el.setAttribute('role', 'listitem')
    head.title.replaceChildren(this.p.linkify(l.text))
    if (l.kind === 'dev') {
      // The badge stands for the name: the words go on after it ("fez diferente, <quando>").
      const who = make('small', 'is-dv-h')
      who.append(this.p.who(l.by, l.byName).build(), l.head.startsWith(l.byName) ? l.head.slice(l.byName.length) : ` ${l.head}`)
      const why = make('span', 'is-p is-dv-why')
      why.append('Porque: ', this.p.linkify(l.why))
      const stop = [...el.childNodes].find((c) => (c as HTMLElement).dataset?.own !== undefined) ?? strip
      for (const n of [who, why]) el.insertBefore(n, stop)
    }
    this.p.onRow({ id: l.id, element: el, actions: strip, block: l.block, mount: (node) => { el.append(node) } })
  }

  // ---- gestures ----------------------------------------------------------------------------

  private onClick(e: Event): void {
    const t = e.target as HTMLElement
    const model = t.closest<HTMLElement>('[data-wf-open]')?.dataset.wfOpen
    if (model !== undefined) { this.p.openModel(model); return }
    const kind = t.closest<HTMLElement>('[data-wf]')?.dataset.wf
    if (kind === 'head') { this.p.toggle(); if (t.closest('.is-sl')) this.head.focus({ preventScroll: true }); return }
    if (t.closest('.is-all')) { this.foldAll(!this.anyOpen()); return }
    if (kind === 'save') { void this.submit(); return }
    if (kind === 'cancel') { this.close(); return }
    if (kind === 'see') { const w = this.edit?.was; if (w) { w.seen = !w.seen; this.paintTaken() } return }
    if (this.p.strips.click(t)) return
    const row = t.closest('a') ? null : t.closest<HTMLElement>('[data-fold-item]')
    const id = row?.closest<HTMLElement>('[data-id]')?.dataset.id
    if (id !== undefined) this.toggleRow(id)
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
    this.rules?.dispose()
    this.element.remove()
    this.rows.clear()
  }
}
