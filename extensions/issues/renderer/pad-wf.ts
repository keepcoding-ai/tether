// The "workflows" side of the pad Issues: the shared workflows as a short list (search over the name, the line and each rule; Aplicar,
// Renomear, Duplicar and Apagar on a row; "Novo workflow" when there are none). A workflow opens as a detail of the pad (pad.ts).
//
// What it costs: a pad that never shows this side asks for nothing. The first show reads the list once (it carries how many open
// issues use each workflow); an event of a shared workflow, or of an issue that joined or left one, only marks the list old and it is read
// again when it is in sight. The rules of each workflow are read (one `read` each) the first time a word is typed, kept until a workflow
// event, and then the search sees them. A row is rebuilt only when what it says changed, so one workflow's event repaints one row. No
// timer, no polling; the dispose clears the inputs.
import type { ContextMenuEntry } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import type { IssuesClient } from './client.ts'
import { highlight, parseTerms } from './pad-rules.ts'
import { foundWords, nameOk, NO_LINE, useLine, wfHits, type WfCard } from './pad-wf-rules.ts'
import { NEW_TEXT, readEdit } from './swf-rules.ts'
import { MOVING, TRAVEL } from './travel-rules.ts'
import { TextEdit } from './workflow-pane.ts'

/** What the side asks of the pad. */
export interface WfSideDeps {
  client: Pick<IssuesClient, 'workflowList' | 'workflowRead' | 'workflowRename' | 'workflowDuplicate' | 'workflowRemove' | 'workflowSaveText'>
  /** Opens the workflow as the pad's detail. */
  open(id: string): void
  /** The pick that puts a workflow in an issue (the one the issue's own menu uses). */
  apply(w: { id: string; name: string }): void
  /** The question "Apagar" asks; true to go on. */
  confirmRemove(name: string): Promise<boolean>
  menuAt(x: number, y: number, rows: ContextMenuEntry[], opener: HTMLElement): void
  say(text: string): void
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const btn = (className: string, action: string, text?: string, title?: string): HTMLButtonElement => {
  const b = el('button', className, text)
  b.type = 'button'
  b.dataset.a = action
  if (title) { b.title = title; b.setAttribute('aria-label', title) }
  return b
}
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e))

interface RowEl extends HTMLElement { _sig?: string; _name?: HTMLElement }

export class WorkflowSide {
  readonly element = el('div', 'ip-wside')
  private readonly deps: WfSideDeps
  private readonly input = el('input', 'ip-q')
  private readonly clear = btn('ip-qx', 'wclearq', undefined, 'Limpar a busca (Esc)')
  private readonly kbd = el('kbd', '', '/')
  private readonly find = el('div', 'ip-top')
  private readonly stat = el('div', 'ip-cst')
  private readonly list = el('div', 'ip-wlist')
  private readonly renBox = el('div', 'ip-wren')
  private readonly renInput = el('input', 'ip-wren-in')
  private readonly renBad = el('p', 'ip-wbad')

  private cards: WfCard[] = []
  private loaded = false
  private loading = false
  private again = false
  private old = true
  private active = false
  private failed: string | undefined
  /** The failure is only that the issues are being carried: the list comes by itself when they open. */
  private moving = false
  private q = ''
  /** The rules of each workflow, read once a word is typed; dropped by any event of a shared workflow. */
  private readonly rules = new Map<string, string[]>()
  private rulesOut = false
  private renaming: string | undefined
  private creating: TextEdit | undefined
  private disposed = false
  private readonly rows = new Map<string, RowEl>()
  private statText = ''

  /** Counts for the tests: lists read, rules read, rows built, rows bound. */
  readonly stats = { lists: 0, rulesRead: 0, built: 0, bound: 0 }

  constructor(deps: WfSideDeps) {
    this.deps = deps
    this.input.type = 'text'
    this.input.setAttribute('role', 'searchbox')
    this.input.autocomplete = 'off'
    this.input.spellcheck = false
    this.input.placeholder = 'Buscar workflow'
    this.input.setAttribute('aria-label', 'Buscar nos workflows')
    this.clear.append(icon('x'))
    this.clear.hidden = true
    const srch = el('label', 'ip-srch')
    srch.append(icon('magnifying-glass'), this.input, this.kbd, this.clear)
    this.find.append(srch)
    this.find.hidden = true
    this.stat.hidden = true
    this.stat.setAttribute('role', 'status')
    this.renInput.type = 'text'
    this.renInput.spellcheck = false
    this.renInput.autocomplete = 'off'
    this.renInput.setAttribute('aria-label', 'Novo nome')
    this.renBad.setAttribute('role', 'alert')
    this.renBox.append(this.renInput, this.renBad)
    this.list.className = 'ip-wlist ip-scroll'
    this.list.tabIndex = -1
    this.element.append(this.find, this.stat, this.list)
    this.element.addEventListener('click', this.onClick)
    this.element.addEventListener('keydown', this.onKey)
    this.input.addEventListener('input', this.onInput)
    this.paint()
  }

  // ---- reading ------------------------------------------------------------------------------

  /** The side is the one on screen (the pad is shown, in its list, on this side). The first time, and when it is old, it reads. */
  setActive(on: boolean): void {
    if (this.active === on || this.disposed) return
    this.active = on
    if (on && this.old) void this.load()
  }

  /** A shared workflow was saved, renamed or removed, by anyone: the list and the rules read are old. */
  workflowsChanged(): void {
    this.rules.clear()
    this.mark()
  }

  /** What the counts of uses depend on may have changed (an issue joined or left a workflow): read again when in sight. */
  mark(): void {
    if (this.disposed) return
    this.old = true
    if (this.active) void this.load()
  }

  private async load(): Promise<void> {
    if (this.loading) { this.again = true; return }
    this.loading = true
    this.old = false
    this.stats.lists++
    try {
      const list = await this.deps.client.workflowList()
      if (this.disposed) return
      this.cards = list.map((w) => ({ id: w.id, name: w.name, line: w.line, rules: w.rules, ...(w.uses === undefined ? {} : { uses: w.uses }) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt'))
      this.failed = undefined
      this.loaded = true
    } catch (e) {
      if (this.disposed) return
      this.failed = said(e)
      this.moving = (e as { code?: unknown } | null)?.code === MOVING
      this.old = true
    } finally {
      this.loading = false
    }
    if (this.disposed) return
    this.paint()
    if (this.again) { this.again = false; if (this.old && this.active) void this.load() }
    if (this.q.trim() !== '') void this.readRules()
  }

  /** The rules of every workflow the search has not seen yet, one `read` each, in parallel; the list is drawn again when they are here. */
  private async readRules(): Promise<void> {
    if (this.rulesOut || this.disposed) return
    const missing = this.cards.filter((c) => !this.rules.has(c.id))
    if (missing.length === 0) return
    this.rulesOut = true
    try {
      await Promise.all(missing.map(async (c) => {
        try {
          const got = (await this.deps.client.workflowRead(c.id)).data?.workflow
          this.stats.rulesRead++
          if (got) this.rules.set(c.id, got.rules)
        } catch { /* a workflow that went away between the list and the read: the next list drops it */ }
      }))
    } finally { this.rulesOut = false }
    if (!this.disposed && this.q.trim() !== '') this.paint()
  }

  // ---- drawing ------------------------------------------------------------------------------

  private paint(): void {
    if (this.disposed) return
    const q = this.q.trim()
    const hits = wfHits(this.cards, q, (id) => this.rules.get(id))
    const showFind = this.cards.length > 0
    if (this.find.hidden === showFind) this.find.hidden = !showFind
    const hasQ = this.q !== ''
    if (this.clear.hidden === hasQ) { this.clear.hidden = !hasQ; this.kbd.hidden = hasQ }
    const stat = showFind && q !== '' ? foundWords(hits.length, this.cards.length) : ''
    if (stat !== this.statText) {
      this.statText = stat
      this.stat.hidden = stat === ''
      if (stat !== '') {
        const [n, ...rest] = stat.split(' ')
        this.stat.replaceChildren(el('b', '', n), document.createTextNode(` ${rest.join(' ')}`))
      }
    }
    const out: Node[] = []
    if (this.creating) out.push(this.creating.box)
    if (!this.loaded) {
      out.push(el('p', 'ip-empty', this.failed ? (this.moving ? `${TRAVEL.tab} ${TRAVEL.tabNext}` : `Não consegui ler os workflows: ${this.failed}`) : 'Lendo os workflows…'))
      this.dropRows()
    } else if (this.cards.length === 0) {
      this.dropRows()
      if (!this.creating) out.push(this.nil('list-bullets', 'Nenhum workflow ainda', 'Um workflow é um texto com as regras que uma issue segue do começo ao fim. Escreva um, ou peça a um agente para escrever do que vocês conversaram.', 'wnew', 'Novo workflow'))
    } else if (hits.length === 0) {
      this.dropRows()
      out.push(this.nil('magnifying-glass', `Nada com “${q}”`, 'Procurei no nome, no que cada um diz e em cada regra.', 'wclearq', 'Limpar'))
    } else {
      const els: HTMLElement[] = []
      const keep = new Set<string>()
      for (const h of hits) {
        const c = this.cards.find((x) => x.id === h.id)!
        keep.add(c.id)
        let row = this.rows.get(c.id)
        if (!row) { row = this.build(c.id); this.rows.set(c.id, row) }
        this.bind(row, c, h.rule)
        els.push(row)
      }
      for (const [id, row] of this.rows) if (!keep.has(id)) { row.remove(); this.rows.delete(id) }
      out.push(...els)
    }
    this.place(out)
  }

  /** Puts `nodes` in the list in order, touching only what is not already where it belongs (an event of one workflow moves nothing else). */
  private place(nodes: Node[]): void {
    const cur = this.list.childNodes
    let same = cur.length === nodes.length
    if (same) for (let i = 0; i < nodes.length; i++) if (cur[i] !== nodes[i]) { same = false; break }
    if (same) return
    let at: ChildNode | null = this.list.firstChild
    for (const n of nodes) {
      if (at === n) { at = at.nextSibling; continue }
      this.list.insertBefore(n, at)
    }
    while (at) { const next: ChildNode | null = at.nextSibling; at.remove(); at = next }
  }

  private dropRows(): void { for (const r of this.rows.values()) r.remove(); this.rows.clear() }

  private nil(ic: 'list-bullets' | 'magnifying-glass', title: string, text: string, action: string, label: string): HTMLElement {
    const box = el('div', 'ip-nil')
    const b = btn(action === 'wnew' ? 'ip-btn pri' : 'ip-btn', action)
    if (action === 'wnew') b.append(icon('plus'))
    b.append(document.createTextNode(label))
    box.append(icon(ic), el('h4', '', title), el('p', '', text), b)
    return box
  }

  private build(id: string): RowEl {
    const r = el('div', 'ip-wi') as RowEl
    r.dataset.id = id
    const l1 = el('div', 'ip-wl1')
    const name = btn('ip-wt', 'wopen')
    const acts = el('span', 'ip-wacts')
    const apply = btn('ip-ic tx', 'wapply', 'Aplicar', 'Dar este workflow a uma issue')
    apply.tabIndex = -1
    const more = btn('ip-ic', 'wmenu', undefined, 'Mais ações do workflow')
    more.setAttribute('aria-haspopup', 'menu')
    more.tabIndex = -1
    more.append(icon('dots-three'))
    acts.append(apply, more)
    l1.append(name, acts)
    r._name = name
    r.append(l1, el('p', 'ip-wlt'), el('p', 'ip-wn'), el('p', 'ip-wh'))
    this.stats.built++
    return r
  }

  private bind(r: RowEl, c: WfCard, rule: string): void {
    const ren = this.renaming === c.id
    const terms = parseTerms(this.q).filter((t) => !t.k)
    const sig = [c.name, c.line, c.rules, c.uses ?? 0, rule, ren, this.q].join('\u0001')
    if (r._sig === sig) return
    r._sig = sig
    this.stats.bound++
    const [l1, line, count, hit] = Array.from(r.children) as HTMLElement[]
    const nameBtn = r._name!
    // The one field of renaming lives in the row being renamed; the name button waits outside while it does.
    if (ren) {
      if (l1!.firstElementChild !== this.renBox) { if (l1!.contains(nameBtn)) nameBtn.replaceWith(this.renBox); else l1!.prepend(this.renBox) }
    } else if (!l1!.contains(nameBtn)) {
      const first = l1!.firstElementChild
      if (first === this.renBox) first.replaceWith(nameBtn); else l1!.prepend(nameBtn)
    }
    if (!ren) { this.lit(nameBtn, c.name, terms); nameBtn.title = c.name }
    r.classList.toggle('renaming', ren)
    if (c.line === '') { line!.className = 'ip-wlt dim'; line!.textContent = NO_LINE } else { line!.className = 'ip-wlt'; this.lit(line!, c.line, terms); line!.title = c.line }
    count!.textContent = useLine(c.rules, c.uses)
    hit!.hidden = rule === ''
    if (rule !== '') this.lit(hit!, `regra: ${rule}`, terms)
    l1!.querySelector<HTMLElement>('.ip-wacts')!.hidden = ren
  }

  private lit(node: HTMLElement, text: string, terms: Parameters<typeof highlight>[1]): void {
    const runs = highlight(text, terms)
    if (runs.every((x) => !x.on)) { if (node.textContent !== text) node.textContent = text; return }
    node.replaceChildren(...runs.map((x) => (x.on ? el('mark', '', x.text) : document.createTextNode(x.text))))
  }

  // ---- gestures -----------------------------------------------------------------------------

  private readonly onInput = (): void => {
    this.q = this.input.value
    this.paint()
    if (this.q.trim() !== '') void this.readRules()
  }

  private readonly onClick = (e: MouseEvent): void => {
    const t = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-a]')
    const row = (e.target as HTMLElement | null)?.closest<HTMLElement>('.ip-wi')
    const id = row?.dataset.id
    if (!t) {
      if (id && this.renaming !== id) this.deps.open(id)
      return
    }
    switch (t.dataset.a) {
      case 'wopen': if (id) this.deps.open(id); break
      case 'wapply': { const c = this.card(id); if (c) this.deps.apply({ id: c.id, name: c.name }); break }
      case 'wmenu': if (id) this.menu(id, t); break
      case 'wnew': this.startCreate(); break
      case 'wclearq': this.q = ''; this.input.value = ''; this.paint(); this.input.focus({ preventScroll: true }); break
      case 'wsave': void this.submitCreate(); break
      case 'wcancel': this.creating = undefined; this.paint(); break
    }
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement
    if (t === this.renInput) {
      if (e.key === 'Enter') { e.preventDefault(); void this.submitRename() }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.stopRename() }
      return
    }
    if (e.key === 'Escape' && t === this.input && this.q !== '') { e.preventDefault(); e.stopPropagation(); this.q = ''; this.input.value = ''; this.paint(); return }
    if (e.key === 'Escape' && this.creating && this.creating.box.contains(t)) { e.preventDefault(); e.stopPropagation(); this.creating = undefined; this.paint(); return }
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !(t instanceof HTMLInputElement) && !(t instanceof HTMLTextAreaElement)) { e.preventDefault(); this.input.focus({ preventScroll: true }) }
  }

  /** The "Novo workflow" of the header's menu and of the empty state. */
  startCreate(): void {
    if (this.creating) { this.creating.input.focus(); return }
    this.creating = new TextEdit(NEW_TEXT)
    this.creating.save.dataset.a = 'wsave'
    this.creating.cancel.dataset.a = 'wcancel'
    this.paint()
    this.creating.input.focus()
    this.creating.input.select()
  }
  get creatingNow(): boolean { return this.creating !== undefined }

  private async submitCreate(): Promise<void> {
    const e = this.creating
    if (!e || e.busy) return
    const read = readEdit(e.input.value)
    if (!read.ok) { e.say(read.say); return }
    e.busy = true
    e.save.disabled = true
    try {
      const done = await this.deps.client.workflowSaveText(e.input.value)
      if (this.creating === e) { this.creating = undefined; this.mark(); this.paint() }
      const id = done.data?.workflow?.id
      if (id !== undefined) this.deps.open(id)
    } catch (err) {
      e.say(said(err))
    } finally {
      e.busy = false
      e.save.disabled = false
    }
  }

  private card(id: string | undefined): WfCard | undefined { return id === undefined ? undefined : this.cards.find((c) => c.id === id) }

  private menu(id: string, opener: HTMLElement): void {
    const c = this.card(id)
    if (!c) return
    const r = opener.getBoundingClientRect()
    this.deps.menuAt(r.left, r.bottom, [
      // The row's hover button "Aplicar" is a row here too (a button of a row is never the only way to the act).
      { id: 'issues.wf-row-apply', icon: 'checks', label: 'Aplicar numa issue', run: () => { this.deps.apply({ id: c.id, name: c.name }) } },
      'sep',
      // "…": it opens a field to write the new name.
      { id: 'issues.pad-wf-rename', icon: 'pencil-simple', label: 'Renomear…', run: () => { this.startRename(c.id) } },
      { id: 'issues.pad-wf-duplicate', icon: 'files', label: 'Duplicar', run: () => { void this.duplicate(c) } },
      'sep',
      { id: 'issues.pad-wf-remove', icon: 'trash', label: 'Apagar', danger: true, run: () => { void this.remove(c) } },
    ], opener)
  }

  private startRename(id: string): void {
    const c = this.card(id)
    if (!c) return
    const prev = this.renaming
    this.renaming = id
    this.renInput.value = c.name
    this.renBad.textContent = ''
    if (prev && prev !== id) { const r = this.rows.get(prev); if (r) r._sig = undefined }
    const row = this.rows.get(id)
    if (row) row._sig = undefined
    this.paint()
    this.renInput.focus({ preventScroll: true })
    this.renInput.select()
  }

  private stopRename(): void {
    const id = this.renaming
    if (id === undefined) return
    this.renaming = undefined
    const row = this.rows.get(id)
    if (row) row._sig = undefined
    this.paint()
    ;(row?.querySelector<HTMLElement>('.ip-wt') ?? this.list).focus({ preventScroll: true })
  }

  /** Sends the name; a name taken (or empty) is said under the field, in the daemon's words, and the field stays. */
  private async submitRename(): Promise<void> {
    const id = this.renaming
    const c = this.card(id)
    if (!id || !c) return
    const name = this.renInput.value.trim()
    if (name === c.name) { this.stopRename(); return }
    if (!nameOk(name)) { this.renBad.textContent = 'O workflow precisa de um nome: escreva o nome novo e confirme com Enter.'; return }
    try {
      await this.deps.client.workflowRename(id, name)
      if (this.renaming === id) this.stopRename()
      this.workflowsChanged()
    } catch (e) {
      this.renBad.textContent = said(e)
    }
  }

  private async duplicate(c: WfCard): Promise<void> {
    try {
      const done = await this.deps.client.workflowDuplicate(c.id)
      this.deps.say(`Workflow duplicado como “${done.data?.workflow?.name ?? c.name}”.`)
      this.workflowsChanged()
    } catch (e) { this.deps.say(said(e)) }
  }

  private async remove(c: WfCard): Promise<void> {
    if (!await this.deps.confirmRemove(c.name) || this.disposed) return
    try {
      await this.deps.client.workflowRemove(c.id)
      this.deps.say(`Workflow “${c.name}” apagado.`)
      this.workflowsChanged()
    } catch (e) { this.deps.say(said(e)) }
  }

  /** The keyboard into the side: the search, or the "Novo workflow" when there is nothing to search. */
  focus(): void {
    if (!this.find.hidden) this.input.focus({ preventScroll: true })
    else (this.element.querySelector<HTMLElement>('button') ?? this.list).focus({ preventScroll: true })
  }

  /** What the tests read. */
  view(): { names: string[]; hits: string[]; stat: string; loaded: boolean; q: string; creating: boolean; renaming: string | undefined; rules: number; stats: WorkflowSide['stats'] } {
    return {
      names: this.cards.map((c) => c.name), hits: [...this.list.querySelectorAll<HTMLElement>('.ip-wi')].map((r) => r.dataset.id ?? ''), stat: this.statText, loaded: this.loaded, q: this.q,
      creating: this.creating !== undefined, renaming: this.renaming, rules: this.rules.size, stats: { ...this.stats },
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.element.removeEventListener('click', this.onClick)
    this.element.removeEventListener('keydown', this.onKey)
    this.input.removeEventListener('input', this.onInput)
    this.rows.clear()
    this.rules.clear()
    this.element.remove()
  }
}
