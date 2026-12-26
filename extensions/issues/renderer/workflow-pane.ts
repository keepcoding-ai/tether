// The tabs of the SHARED workflows (the issues extension serves `tether://workflow/<id>`): one workflow's tab (its name, the line, the
// rules; Editar, Aplicar numa issue, Discutir, Copiar link, Apagar in the header's ⋯) and the list of all of them (opened by "Ver todos").
// A tab reads its workflow only when it is in sight: out of sight it marks itself old and pays when it comes back. No timer, no request
// at rest: a write of this window (the client's `onWorkflowsChanged`) is the only sign it hears. The rows of the ⋯ are swf-rules.ts's.
import type { GroupPanelPartInitParameters } from 'dockview-core'
import { icon } from '../../../app/renderer/icons.ts'
import type { ContextMenuEntry, PickSpec } from '../../../app/renderer/ext-api.ts'
import type { DialogSpec } from '../../../app/shared/dialog.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { ActMenuRow, ActsChannels } from './acts.ts'
import { discussIn } from './channel-rules.ts'
import { doneLine } from './choice-rules.ts'
import { ChoiceSection } from './choice-section.ts'
import type { IssuesClient } from './client.ts'
import type { IssueBar } from './issue-pane.ts'
import {
  EMPTY_LIST, editRows, GONE_NEXT, GONE_TEXT, LIST_TITLE, listEditRows, listRow, listRows, NEW_TEXT, readEdit, REMOVE_GO, removeDialog, rulesWord, sharedText, SWF_ROW,
  closingRow, swfRows, tabTitle, workflowQuote, type SharedView, type SwfRowSpec, type SwfState,
} from './swf-rules.ts'
import { applyPicked } from './workflow-acts.ts'
import { gathered, grouped } from './menu-groups.ts'
import { whenText } from './view-rules.ts'
import { PEEK_ID } from '../../../app/renderer/tab-menu-basics.ts'

/** What the tabs ask of the app. */
export interface WorkflowHost {
  client: Pick<IssuesClient, 'workflowRead' | 'workflowList' | 'workflowSaveText' | 'workflowRemove' | 'workflowApply' | 'conflicts' | 'choose' | 'list' | 'readOnce' | 'onWorkflowsChanged'>
  /** The header's ⋯: the app's action bar, whose menu is the tab's own rows then the tab menu's. */
  bar(o: { label: string; entries(): ActMenuRow[]; tabRows?(): readonly ContextMenuEntry[]; openMenu(x: number, y: number, opener: HTMLElement, rows?: readonly ActMenuRow[]): void }): IssueBar
  menu(x: number, y: number, rows: readonly ActMenuRow[], opener?: HTMLElement): void
  tabRows?(paneId: string): ContextMenuEntry[]
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** The app's dialog: the id of the choice the person made, undefined when she left. */
  ask(spec: DialogSpec): Promise<string | undefined>
  channels: Pick<ActsChannels, 'list' | 'peek'>
  say(text: string): void
  copyLink(id: string): void
  open(id: string): void
  openAll(): void
  /** The tab's saved params changed (never here), or its title: told to the core. */
  learned?(id: string, name: string): void
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

const rowOf = (s: SwfRowSpec, run: () => void): ActMenuRow => grouped<ActMenuRow>({ id: s.id, icon: s.icon, label: s.label, run, ...(s.danger ? { danger: true } : {}), ...(s.disabled ? { disabled: true } : {}), ...(s.pin ? { pin: s.pin } : {}) })

/** What the tests read of a tab. */
export interface WorkflowSnapshot { id: string | undefined; state: SwfState; name: string; rules: string[]; editing: boolean; visible: boolean; stale: boolean; reads: number; note: string }

/** The part of a tab that is the same in both: the element, the header (title and ⋯), the line, the visibility and the sign of this window's writes. */
abstract class Frame {
  readonly element = make('div', 'is-pane sw-pane')
  protected readonly head = make('header', 'is-head')
  protected readonly title = make('h1', 'is-t')
  protected readonly line = make('p', 'sw-line')
  protected readonly note = make('p', 'is-anote')
  protected readonly body = make('div', 'sw-body')
  protected bar: IssueBar | undefined
  /** The rows of the ⋯ now: the tab menu on a tab whose content is alive lists the same ones. */
  menuRows(): ActMenuRow[] { return this.rows() }
  protected visible = true
  protected stale = true
  protected disposed = false
  protected reads = 0
  protected busy = false
  private readonly subs: IDisposable[] = []
  protected readonly host: WorkflowHost

  protected constructor(host: WorkflowHost) {
    this.host = host
    this.element.tabIndex = -1
    const row = make('div', 'is-title')
    row.append(this.title)
    this.note.hidden = true
    this.note.setAttribute('role', 'status')
    this.head.append(row, this.line, this.note)
    this.element.append(this.head, this.body)
    this.titleRow = row
  }

  private readonly titleRow: HTMLElement

  /** The rows of the ⋯, for the bar and for the tab menu. */
  protected abstract rows(): ActMenuRow[]
  /** Reads and draws; called only while the tab is in sight. */
  protected abstract load(): Promise<void>

  /**
   * The rows of the bar and of its ⋯: the tab's menu as the core gathers it (or, with no tab, the same rows gathered here). The pins are
   * the ones the tab's own rows declare (edit and apply; save and cancel while editing) and Espiar's; the core's others are the person's.
   */
  private barRows(paneId: string): ActMenuRow[] {
    const own = this.rows()
    const tab = this.host.tabRows?.(paneId) ?? []
    // No tab (the pad's detail): the workflow's Apagar is the menu's close row, so "Ações rápidas…" stands before it.
    if (tab.length === 0) return gathered(closingRow(own, SWF_ROW.remove))
    const pins = new Map(own.flatMap((r) => (r !== 'sep' && r.pin ? [[r.id, r.pin] as const] : [])))
    const keep = (rows: readonly ContextMenuEntry[]): ActMenuRow[] => rows.map((r): ActMenuRow => {
      if (r === 'sep') return r
      const { pin: _pin, ...bare } = r as ActMenuRow & object
      const row = bare as Exclude<ActMenuRow, 'sep'>
      const pin = row.id === undefined ? undefined : row.id === PEEK_ID ? (r as { pin?: Exclude<ActMenuRow, 'sep'>['pin'] }).pin : pins.get(row.id)
      return { ...row, ...(row.children ? { children: keep(row.children as ContextMenuEntry[]) } : {}), ...(pin ? { pin } : {}) }
    })
    return keep(tab)
  }

  protected start(p: GroupPanelPartInitParameters, label: string): void {
    const paneId = p.api.id
    this.visible = p.api.isVisible !== false
    this.bar = this.host.bar({
      // The bar and its ⋯ read ONE list, the tab's menu (barRows), as the right click does: `tabRows` joins nothing.
      label, entries: () => this.barRows(paneId), tabRows: () => [],
      openMenu: (x, y, opener, rows) => { this.host.menu(x, y, rows ?? this.barRows(paneId), opener) },
    })
    this.titleRow.append(this.bar.element)
    const vis = p.api.onDidVisibilityChange?.((e) => { this.setVisible(e.isVisible) })
    if (vis) this.subs.push(vis)
    this.subs.push(this.host.client.onWorkflowsChanged(() => { this.changed() }))
    if (this.visible) void this.load(); else this.stale = true
  }

  /** A write of this window: a tab in sight reads again, one out of sight pays when it comes back. */
  protected changed(): void {
    if (this.disposed) return
    this.stale = true
    if (this.visible && !this.holdsEdit()) void this.load()
  }

  protected holdsEdit(): boolean { return false }

  setVisible(v: boolean): void {
    this.visible = v
    if (v && this.stale && !this.disposed) void this.load()
  }

  protected say(text: string | undefined): void {
    this.note.hidden = text === undefined || text === ''
    this.note.textContent = text ?? ''
  }

  protected barChanged(): void { this.bar?.changed?.() }

  focus(): void { this.element.focus({ preventScroll: true }) }

  /** A half-written text is not lost by someone else closing the tab. */
  hasDraft(): boolean { return false }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const s of this.subs) s.dispose()
    this.bar?.dispose()
    this.element.remove()
  }
}

/** An editor over the text form: a textarea, Salvar and Cancelar, and the line that says what is wrong. */
export class TextEdit {
  readonly box = make('div', 'sw-ed')
  readonly input = make('textarea', 'sw-in')
  readonly note = make('p', 'sw-ed-note', HELP)
  readonly save = make('button', 'is-ac', 'Salvar')
  readonly cancel = make('button', 'is-ac', 'Cancelar')
  readonly base: string
  busy = false

  /** `buttons: false` when the bar's rows (Salvar, Cancelar) are the editor's buttons; the pad's list side keeps its own form buttons. */
  constructor(text: string, buttons = true) {
    this.base = text
    this.input.value = text
    this.input.rows = Math.max(8, text.split('\n').length + 2)
    this.input.spellcheck = false
    this.input.setAttribute('aria-label', 'Texto do workflow')
    this.save.type = 'button'
    this.save.dataset.sw = 'save'
    this.cancel.type = 'button'
    this.cancel.dataset.sw = 'cancel'
    if (buttons) {
      const row = make('div', 'is-fb')
      row.append(this.save, this.cancel)
      this.box.append(this.input, row, this.note)
    } else this.box.append(this.input, this.note)
  }

  get dirty(): boolean { return this.input.value !== this.base }
  say(text: string): void { this.note.textContent = text }
}

const HELP = 'O título é o nome, a linha embaixo diz para que serve, e cada item da lista é uma regra. Mudar aqui não mexe nas issues que já usam.'

/** What a read says of a workflow beside its text, when the store that travels has it (SeenWorkflow, daemon/workflows.ts). */
interface Travelled { at?: string; choices?: number; problem?: { why: string }; before?: readonly { said: string; at: string; text: string }[] }
const BEFORE = 'Versões anteriores'

// ---- one workflow ------------------------------------------------------------------------------

export class WorkflowPane extends Frame {
  readonly workflowId: string
  private state: SwfState = 'loading'
  private w: SharedView | undefined
  private edit: TextEdit | undefined
  private drawn = ''
  private run = 0
  private more: Travelled = {}
  /** "Versões anteriores" is open. */
  private beforeOpen = false
  private readonly choices: ChoiceSection
  constructor(host: WorkflowHost, id: string) {
    super(host)
    this.workflowId = id
    this.element.dataset.workflow = id
    this.title.textContent = tabTitle(undefined)
    this.choices = new ChoiceSection({
      linkify: (t) => document.createTextNode(t), now: () => Date.now(),
      load: () => host.client.conflicts(id),
      choose: async (c, choice, text) => { await host.client.choose(id, c, choice, text); if (this.edit) this.stale = true; else await this.load() },
      steady: (draw) => { draw() }, ended: () => {},
      done: (choice, c) => (c.problem ? doneLine(choice, c) : c[choice === 'keep' ? 'standing' : 'written'].removed === undefined
        ? `Pronto. A outra ficou em “${BEFORE}”, nesta guia.` : `Pronto. O que ele dizia ficou guardado no arquivo dele, workflows/${id}.json, na pasta que viaja.`),
    })
    this.element.insertBefore(this.choices.element, this.body)
    this.element.addEventListener('click', this.click)
  }

  init(p: GroupPanelPartInitParameters): void { this.start(p, 'Ações do workflow'); this.paint() }

  override hasDraft(): boolean { return this.edit?.dirty ?? false }
  protected override holdsEdit(): boolean { return this.edit !== undefined }

  snapshot(): WorkflowSnapshot {
    return { id: this.workflowId, state: this.state, name: this.w?.name ?? '', rules: [...this.w?.rules ?? []], editing: this.edit !== undefined, visible: this.visible, stale: this.stale, reads: this.reads, note: this.note.textContent ?? '' }
  }

  protected rows(): ActMenuRow[] {
    const rows = swfRows(this.state, this.edit !== undefined, this.busy)
    if (this.edit && this.state !== 'gone') rows.unshift(...editRows(this.edit.busy))
    return rows.map((s) => rowOf(s, () => { this.act(s.id) }))
  }

  private act(id: string): void {
    if (id === SWF_ROW.save) void this.submit()
    else if (id === SWF_ROW.cancel) this.closeEdit()
    else if (id === SWF_ROW.edit) this.startEdit()
    else if (id === SWF_ROW.apply) void this.apply()
    else if (id === SWF_ROW.discuss) void this.discuss()
    else if (id === SWF_ROW.copy) this.host.copyLink(this.workflowId)
    else if (id === SWF_ROW.remove) void this.remove()
  }

  protected async load(): Promise<void> {
    if (this.disposed) return
    const run = ++this.run
    this.stale = false
    this.reads++
    try {
      const done = await this.host.client.workflowRead(this.workflowId)
      if (this.disposed || run !== this.run) return
      const w = done.data?.workflow
      if (w === undefined) throw new Error(`O tetherd não devolveu o workflow ${this.workflowId}; abra a guia de novo, ou veja a lista dos que existem.`)
      this.w = { id: w.id, name: w.name, line: w.line ?? '', rules: w.rules }
      this.more = w as typeof w & Travelled
      this.state = 'ready'
      this.say(this.more.problem && `${this.more.problem.why}. Até lá ele só se lê.`)
      this.choices.sync({ choices: this.more.choices ?? 0, updated: this.more.at ?? '' }, this.reads)
      this.host.learned?.(w.id, w.name)
    } catch (e) {
      if (this.disposed || run !== this.run) return
      const code = (e as { code?: unknown } | null)?.code
      if (code === 'no-workflow') { this.state = 'gone'; this.w = undefined; this.more = {}; this.choices.sync({ choices: 0, updated: '' }, this.reads); this.say(undefined) } else {
        // Offline or refused: what was on screen stays, and the next sight of the tab reads again.
        this.state = this.w ? 'ready' : 'failed'
        this.stale = true
        this.say(e instanceof Error ? e.message : String(e))
      }
    }
    this.paint()
    this.barChanged()
  }

  // ---- drawing -----------------------------------------------------------------------------

  private paint(): void {
    this.paintBody()
  }

  /** Redone only when what it says changed. */
  private paintBody(): void {
    if (this.disposed) return
    const w = this.w
    const sig = `${this.state}|${this.edit !== undefined}|${w ? `${w.name}|${w.line}|${w.rules.join('\n')}` : ''}|${this.more.before?.length ?? 0}`
    if (sig === this.drawn) return
    this.drawn = sig
    this.title.textContent = tabTitle(w?.name)
    this.line.textContent = w?.line ?? ''
    this.line.hidden = !w || w.line === ''
    if (this.state === 'gone') { this.paintGone(); return }
    if (this.state === 'loading' || (this.state === 'failed' && !w)) { this.body.replaceChildren(make('p', 'sw-dim', this.state === 'loading' ? 'Lendo o workflow…' : 'Não consegui ler o workflow; veja a linha acima e tente de novo pelo ⋯.')); return }
    if (this.edit) { this.body.replaceChildren(this.edit.box); return }
    const list = make('ol', 'sw-rules')
    for (const r of w?.rules ?? []) list.append(make('li', 'sw-rule', r))
    this.body.replaceChildren(list, make('p', 'sw-dim', w ? rulesWord(w.rules.length) : ''), ...this.kept())
  }

  /** The versions that gave way, the newest first, folded: the text is the one the editor takes. */
  private kept(): HTMLElement[] {
    const before = this.more.before ?? []
    if (before.length === 0) return []
    const box = make('section', 'sw-old')
    const head = make('button', 'is-sh')
    head.type = 'button'
    head.dataset.sw = 'before'
    head.setAttribute('aria-expanded', String(this.beforeOpen))
    head.append(icon(this.beforeOpen ? 'caret-down' : 'caret-right', 'is-car'), make('h3', 'is-sh-t', BEFORE), make('span', 'is-sum', String(before.length)))
    box.append(head)
    if (this.beforeOpen) for (const b of [...before].reverse()) box.append(make('p', 'sw-dim', `${whenText(b.at, Date.now())}: ${b.said}`), make('div', 'is-cx-v', b.text))
    return [box]
  }

  private paintGone(): void {
    const open = make('button', 'is-ac', 'Ver todos os workflows')
    open.type = 'button'
    open.dataset.sw = 'all'
    this.body.replaceChildren(make('p', 'sw-gone', GONE_TEXT), make('p', 'sw-dim', GONE_NEXT), open)
  }

  // ---- gestures ----------------------------------------------------------------------------

  private readonly click = (e: Event): void => {
    const kind = (e.target as HTMLElement).closest<HTMLElement>('[data-sw]')?.dataset.sw
    if (kind === 'all') this.host.openAll()
    if (kind === 'before') {
      this.beforeOpen = !this.beforeOpen
      this.drawn = ''
      this.paint()
      this.body.querySelector<HTMLElement>('[data-sw="before"]')?.focus({ preventScroll: true })
    }
  }

  private startEdit(): void {
    const w = this.w
    if (!w || this.edit) { this.edit?.input.focus(); return }
    this.edit = new TextEdit(sharedText(w), false)
    this.drawn = ''
    this.paint()
    this.barChanged()
    this.edit.input.focus()
  }

  private closeEdit(): void {
    this.edit = undefined
    this.drawn = ''
    this.paint()
    this.barChanged()
    if (this.stale && this.visible) void this.load()
  }

  /** Saves the text: the name taken, the missing name and the missing rules are said in the editor's own line (cause and next step), and nothing is written. */
  private async submit(): Promise<void> {
    const e = this.edit
    if (!e || e.busy) return
    const read = readEdit(e.input.value)
    if (!read.ok) { e.say(read.say); return }
    e.busy = true
    this.barChanged()
    try {
      await this.host.client.workflowSaveText(e.input.value, this.workflowId)
      if (this.edit === e) this.closeEdit()
    } catch (err) {
      e.say(err instanceof Error ? err.message : String(err))
    } finally {
      e.busy = false
      this.barChanged()
    }
  }

  private fail(e: unknown): void { if (!this.disposed) this.say(e instanceof Error ? e.message : String(e)) }

  /** Picks an open issue and puts the rules in it; an issue that has rules gets the Trocar / Juntar question the issue's own screen asks. */
  private async apply(): Promise<void> {
    const w = this.w
    if (!w || this.busy) return
    this.say(undefined)
    this.busy = true
    this.barChanged()
    try {
      await applyPicked({ client: this.host.client, pick: (spec) => this.host.pick(spec), say: (t) => { this.host.say(t) }, disposed: () => this.disposed }, w)
    } catch (e) {
      this.fail(e)
    } finally {
      this.busy = false
      this.barChanged()
    }
  }

  /** The same gesture the items have: takes the workflow, quoted, to a channel (its tab, else the quick view). */
  private async discuss(): Promise<void> {
    const w = this.w
    if (!w) return
    const channels = this.host.channels.list().filter((c) => !c.closed)
    const channel = await this.host.pick<string>({
      title: 'Discutir com quem?', placeholder: 'Escolha um canal', emptyText: 'Nenhum canal aberto. Abra um canal e use Discutir de novo.',
      items: channels.map((c) => ({ value: c.id, label: `#${c.name}`, icon: 'chats-circle' })),
    })
    if (channel === undefined || this.disposed) return
    if (!discussIn(this.host.channels, channel, workflowQuote(w))) {
      const room = channels.find((c) => c.id === channel)
      this.host.say(`Não consegui abrir o canal ${room ? `#${room.name}` : channel}: ele pode estar fechado ou sem ninguém que ouça. Reabra o canal, ou escolha outro.`)
    }
  }

  /** Asks first; the file goes to .removed and the issues that copied it keep their rules. */
  private async remove(): Promise<void> {
    const w = this.w
    if (!w || this.busy) return
    const choice = await this.host.ask(removeDialog(w.name))
    if (choice !== REMOVE_GO || this.disposed) return
    this.busy = true
    this.barChanged()
    try {
      await this.host.client.workflowRemove(w.id)
      this.host.say(`Workflow “${w.name}” apagado.`)
    } catch (e) {
      this.fail(e)
    } finally {
      this.busy = false
      this.barChanged()
    }
  }

  override dispose(): void {
    if (this.disposed) return
    this.element.removeEventListener('click', this.click)
    this.choices.dispose()
    super.dispose()
  }
}

// ---- the list ----------------------------------------------------------------------------------

export class WorkflowListPane extends Frame {
  private items: readonly { id: string; name: string; line: string; rules: number }[] | undefined
  private failed: string | undefined
  private edit: TextEdit | undefined
  private drawn = ''

  constructor(host: WorkflowHost) {
    super(host)
    this.element.dataset.workflow = 'all'
    this.title.textContent = LIST_TITLE
    this.line.hidden = true
    this.element.addEventListener('click', this.click)
  }

  init(p: GroupPanelPartInitParameters): void { this.start(p, 'Ações dos workflows'); this.paint() }

  override hasDraft(): boolean { return this.edit?.dirty ?? false }
  protected override holdsEdit(): boolean { return this.edit !== undefined }

  /** The names in the list, in order (for the tests). */
  get names(): string[] { return (this.items ?? []).map((w) => w.name) }
  get editing(): boolean { return this.edit !== undefined }
  get readings(): number { return this.reads }

  protected rows(): ActMenuRow[] {
    const rows = this.edit ? listEditRows(this.edit.busy) : listRows(false)
    return rows.map((s) => rowOf(s, () => {
      if (s.id === SWF_ROW.save) void this.submit()
      else if (s.id === SWF_ROW.cancel) this.closeEdit()
      else this.startEdit()
    }))
  }

  protected async load(): Promise<void> {
    if (this.disposed) return
    this.stale = false
    this.reads++
    try {
      this.items = await this.host.client.workflowList()
      this.failed = undefined
    } catch (e) {
      if (this.disposed) return
      this.stale = true
      this.failed = e instanceof Error ? e.message : String(e)
    }
    this.paint()
  }

  private paint(): void {
    if (this.disposed) return
    const sig = `${this.edit !== undefined}|${this.failed ?? ''}|${(this.items ?? []).map((w) => `${w.id}|${w.name}|${w.line}|${w.rules}`).join('\n')}|${this.items === undefined}`
    if (sig === this.drawn) return
    this.drawn = sig
    this.say(this.failed)
    if (this.edit) { this.body.replaceChildren(this.edit.box); return }
    if (this.items === undefined) { this.body.replaceChildren(make('p', 'sw-dim', this.failed ? 'Não consegui ler os workflows; tente de novo quando a conexão voltar.' : 'Lendo os workflows…')); return }
    if (this.items.length === 0) { this.body.replaceChildren(make('p', 'sw-dim', EMPTY_LIST)); return }
    this.body.replaceChildren(...this.items.map((w) => {
      const r = listRow(w)
      const b = make('button', 'sw-li')
      b.type = 'button'
      b.dataset.open = r.id
      b.append(make('span', 'sw-li-n', r.name), make('span', 'sw-li-l', r.line), make('span', 'sw-li-c', r.count))
      return b
    }))
  }

  private readonly click = (e: Event): void => {
    const t = e.target as HTMLElement
    const open = t.closest<HTMLElement>('[data-open]')?.dataset.open
    if (open !== undefined) this.host.open(open)
  }

  private startEdit(): void {
    if (this.edit) { this.edit.input.focus(); return }
    this.edit = new TextEdit(NEW_TEXT, false)
    this.drawn = ''
    this.paint()
    this.barChanged()
    this.edit.input.focus()
  }

  private closeEdit(): void {
    this.edit = undefined
    this.drawn = ''
    this.paint()
    this.barChanged()
    if (this.stale && this.visible) void this.load()
  }

  /** Creates the workflow from the text and opens its tab; a name taken or a missing name or rule is said in the editor's line. */
  private async submit(): Promise<void> {
    const e = this.edit
    if (!e || e.busy) return
    const read = readEdit(e.input.value)
    if (!read.ok) { e.say(read.say); return }
    e.busy = true
    this.barChanged()
    try {
      const done = await this.host.client.workflowSaveText(e.input.value)
      if (this.edit === e) this.closeEdit()
      const id = done.data?.workflow?.id
      if (id !== undefined) this.host.open(id)
    } catch (err) {
      e.say(err instanceof Error ? err.message : String(err))
    } finally {
      e.busy = false
      this.barChanged()
    }
  }

  override dispose(): void {
    if (this.disposed) return
    this.element.removeEventListener('click', this.click)
    super.dispose()
  }
}
