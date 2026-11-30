// One dockview panel = one empty pane (app/shared/empty.ts): a place reserved in the layout, with the chooser
// (app/renderer/chooser.ts) inside it instead of a black screen. The pane IS the place, so the chooser has no
// "Onde" row; its ⤢ opens the same chooser in focus mode with the same state. When the person picks, the host
// replaces this pane, in the same group and at the same index, by what they chose. Cancelling depends on where
// the pane came from (`origin`): a "+" pane closes, a laid-out pane only gives the keyboard back. Nothing here
// talks to tetherd.
//
// A pane can start blank (`empty.blank` in its params): it then shows the blank view (blank-view.ts: a calm line and
// "Abrir algo aqui") instead of the chooser, and that action swaps the view for the chooser in the same pane. The
// pane is the same one before and after (same id, tab, place), only its content changes.
//
// What closing or moving the pane would lose (app/renderer/pane-work.ts): a folder the person typed (and only that: a
// suggested, remembered, fixed or listed folder is not theirs), and the opening of what was picked while the host answers.
// The text of the folder never goes into an id, a label or a log.
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { Choice } from './chooser-rules.ts'
import { Chooser, popupFolderEdit, type ChooserHost, type ChooserSnapshot, type ChooserState, type FolderEdit } from './chooser.ts'
import type { PaneWork, Pending, PendingItem } from './pane-work.ts'
import { createBlankView } from './blank-view.ts'
import type { ChooserDestination } from './ext-api.ts'
import type { PaneTabSpec } from './pane-tab-rules.ts'
import { EMPTY_TITLE, emptyOrigin, emptyParams, type EmptyOrigin } from '../shared/empty.ts'
import { followActive } from './focus-follow.ts'

export interface EmptyHost extends ChooserHost {
  /** The person picked: the host opens it in this pane's place. Resolves with an error message to show, or nothing. */
  fill(panel: EmptyPanel, choice: Choice, cwd: string, destination?: ChooserDestination): Promise<string | undefined>
  /** Esc / Cancelar with nothing left to undo: close the pane (`add`) or give the keyboard back (`layout`). */
  cancel(panel: EmptyPanel, origin: EmptyOrigin): void
  /** The ⤢: the same chooser as a popup, with this state; the popup hands the pick (or the state) back to the pane. */
  expand(panel: EmptyPanel, state: ChooserState): void
  /** The folder to suggest when the chooser takes the place of the blank view (a panel pad: its target panel's folder), asked at that moment. */
  suggestFolder?(panel: EmptyPanel): string | undefined
  /** The desk the pane lives in, whose habits suggest its folder and profile (undefined in the drawer or a pad). */
  deskOf?(panel: EmptyPanel): string | undefined
  /** The pane entered or left the blank state ("Deixar vazia", or its action was used): persist it with the layout. */
  onBlankChange(panel: EmptyPanel): void
  /** The pane's suggested folder changed (the person typed one): persist it with the layout. */
  onCwdChange(panel: EmptyPanel): void
}

/** What a test reads of an empty pane. */
export interface EmptySnapshot extends ChooserSnapshot { id: string; cwd: string; origin: EmptyOrigin; blank: boolean }

/** What `capture` takes: the typed folder and the folder the field started from. Its own class, so nothing else is taken for one. */
class FolderDraft {
  readonly text: string
  readonly base: string
  constructor(text: string, base: string) { this.text = text; this.base = base }
}

/** A typed folder is something to lose when it says something, and not what the field started with. */
const worthKeeping = (e: { text: string; base: string } | undefined): boolean => !!e && e.text.trim() !== '' && e.text.trim() !== e.base.trim()

const FOLDER_LABEL = 'pasta digitada'
const OPENING_LABEL = 'abertura em andamento'
/** What the person reads when the host fails with an error of its own (its message could quote the folder). */
const OPEN_FAILED = 'Não deu para abrir. Tente de novo.'

export class EmptyPanel implements IContentRenderer, PaneWork {
  readonly element: HTMLElement
  id = ''
  origin: EmptyOrigin = 'layout'
  /** Showing the blank view, not the chooser. */
  blank = false
  private blankView: HTMLElement | undefined
  private folder = ''
  private api: DockviewPanelApi | undefined
  private readonly host: EmptyHost
  private chooser: Chooser | undefined
  private disposed = false
  private readonly disposers: Array<{ dispose(): void }> = []
  /** The openings in progress (from "Abrir" to the host's answer), by number. */
  private readonly filling = new Set<number>()
  private fillCount = 0
  /** How many removals are suspending the folder's `change` (see `leaving`), and whether one was held back. */
  private leavers = 0
  private heldChange = false
  /** The state given to the popup (the ⤢) and not yet handed back: how its folder is read when it returns. */
  private expanded: ChooserState | undefined

  constructor(host: EmptyHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'empty-panel'
    this.element.dataset.empty = 'pane'
  }

  init(params: GroupPanelPartInitParameters): void {
    this.api = params.api
    this.id = params.api.id
    this.element.dataset.emptyId = this.id
    this.origin = emptyOrigin(params.params)
    this.element.dataset.origin = this.origin
    this.folder = emptyParams(params.params)?.cwd ?? ''
    this.blank = emptyParams(params.params)?.blank === true
    this.element.dataset.blank = String(this.blank)
    if (this.blank) this.mountBlank()
    else this.mount({ folder: this.folder })
    this.disposers.push(followActive(params.api, () => this.focus()))
  }

  private mountBlank(): void {
    this.blankView = createBlankView({ onAction: () => this.unblank() })
    // Esc means here what it means in the chooser: withdraw a request in progress (`add`), or give the keyboard back (`layout`).
    this.blankView.addEventListener('keydown', ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.host.cancel(this, this.origin) } })
    this.element.append(this.blankView)
  }

  /** The blank view's action: it leaves and the chooser enters in its place, with the keyboard. */
  private unblank(): void {
    if (!this.blank || this.disposed) return
    this.blank = false
    this.element.dataset.blank = 'false'
    this.blankView?.remove()
    this.blankView = undefined
    this.folder = this.host.suggestFolder?.(this) ?? this.folder
    this.mount({ folder: this.folder })
    this.host.onBlankChange(this)
    requestAnimationFrame(() => this.focus())
  }

  private mount(state: Partial<ChooserState>): void {
    this.chooser?.dispose()
    this.chooser = new Chooser(this.host, {
      mode: 'pane',
      origin: this.origin,
      deskId: () => this.host.deskOf?.(this),
      state,
      onOpen: (choice, cwd, _where, destination) => this.fill(choice, cwd, destination),
      onCancel: () => this.host.cancel(this, this.origin),
      onKeepEmpty: () => this.keepEmpty(),
      onExpand: s => { this.expanded = s; this.host.expand(this, s) },
    })
    this.element.append(this.chooser.element)
    // The folder typed here is the pane's state: it goes to the layout file.
    this.chooser.element.querySelector<HTMLInputElement>('.ch-path-input')?.addEventListener('change', () => this.folderChanged())
  }

  /** The pick, from "Abrir" until the host answers; the pane answers for it (`pending`) the whole time, whatever the answer. */
  private async fill(choice: Choice, cwd: string, destination: ChooserDestination | undefined): Promise<string | undefined> {
    const n = ++this.fillCount
    this.filling.add(n)
    try {
      return await this.host.fill(this, choice, cwd, destination)
    } catch {
      return OPEN_FAILED
    } finally {
      this.filling.delete(n)
    }
  }

  private folderChanged(): void {
    if (this.disposed) return
    if (this.leavers > 0) { this.heldChange = true; return }
    this.host.onCwdChange(this)
  }

  // ---------- what would be lost (PaneWork) ----------

  /** The typed folder that would be lost now. */
  private typedFolder(): FolderEdit | undefined {
    const edit = this.chooser?.folderEdit()
    return worthKeeping(edit) ? edit : undefined
  }

  pending(): Pending {
    if (this.disposed) return []
    // The folder in use is part of the opening, not also a draft: when it fails, the draft is back in the same step.
    if (this.filling.size > 0) return [...this.filling].map((n): PendingItem => ({ id: `open:${n}`, label: OPENING_LABEL, movable: false }))
    const edit = this.typedFolder()
    if (!edit) return []
    // A fixed folder hides the text, and `restore` would not show it: moving asks first.
    return [{ id: `folder:${edit.rev}`, label: FOLDER_LABEL, movable: !this.chooser?.folderLocked() }]
  }

  capture(): unknown {
    const edit = this.typedFolder()
    return edit && this.filling.size === 0 ? new FolderDraft(edit.text, edit.base) : undefined
  }

  /** Only memory: no host call, no layout, no focus, nothing of the search, the item or the destination. */
  restore(draft: unknown): boolean {
    const chooser = this.chooser
    if (this.disposed || !chooser || this.blank || this.filling.size > 0 || chooser.folderLocked()) return false
    if (!(draft instanceof FolderDraft) || !worthKeeping(draft)) return false
    const there = this.typedFolder()
    // What is typed already is the person's: the same text is the draft already there, another one is not replaced.
    if (there) return there.text === draft.text
    chooser.setFolderEdit({ text: draft.text, base: draft.base })
    return this.typedFolder() !== undefined
  }

  leaving(): () => void {
    this.leavers++
    let undone = false
    return () => {
      if (undone) return
      undone = true
      this.leavers--
      // The pane stayed: what the field's `change` would have written is written now, once.
      if (this.leavers === 0 && this.heldChange && !this.disposed) { this.heldChange = false; this.host.onCwdChange(this) }
    }
  }

  /**
   * "Deixar vazia": the chooser leaves and the blank view takes its place, a truly empty tab (Cancelar instead closes a "+"
   * pane). The pane was kept on purpose, so it is laid out from now on: Esc in the blank view only gives the keyboard back.
   */
  keepEmpty(): void {
    if (this.blank || this.disposed) return
    this.folder = this.cwd
    this.chooser?.dispose()
    this.chooser = undefined
    this.blank = true
    this.origin = 'layout'
    this.element.dataset.blank = 'true'
    this.element.dataset.origin = this.origin
    this.mountBlank()
    this.host.onBlankChange(this)
    requestAnimationFrame(() => this.focus())
  }

  /** The folder the chooser holds now (what the layout keeps). */
  get cwd(): string { return this.chooser ? this.chooser.snapshot().folder.trim() : this.folder }

  /** The profiles changed: the list is redrawn with the same state. */
  renderProfiles(): void { this.chooser?.render() }

  /** The popup gave its state back (cancelled): the pane's chooser continues from it. */
  setState(state: Partial<ChooserState>): void {
    const chooser = this.chooser
    if (this.disposed || !chooser) return
    const sent = this.expanded
    this.expanded = undefined
    const was = sent?.folder ?? chooser.snapshot().folder
    const prior = chooser.folderEdit()
    const base = prior?.base ?? chooser.snapshot().effectiveFolder
    chooser.setState(state)
    if (state.folder === undefined) return
    // Whose is the folder that came back? The popup's own chooser knows (a suggestion or a remembered folder also sets `touched` there).
    const popup = sent ? popupFolderEdit(sent) : { known: false, edit: undefined }
    if (popup.known) {
      if (popup.edit) chooser.setFolderEdit({ text: popup.edit.text, base })
      else if (state.folder !== was) chooser.setFolderEdit(undefined)
    } else if (state.folder !== was) {
      // Nobody says who wrote it: a changed folder with `touched` is read as typed (it may ask once too much, it never loses it).
      chooser.setFolderEdit(state.touched === true ? { text: state.folder, base } : undefined)
    }
  }

  setBusy(busy: boolean): void { this.chooser?.setBusy(busy) }

  /** The keyboard to the chooser's search field. */
  focus(): void {
    if (this.disposed) return
    if (this.blank) { this.blankView?.querySelector<HTMLElement>('.blank-action')?.focus(); return }
    this.chooser?.focus()
  }

  // ---------- tests ----------

  snapshot(): EmptySnapshot {
    const s = this.chooser?.snapshot()
    return { ...(s ?? { query: '', highlight: undefined, folder: '', touched: false, where: { level: 'pane', placement: 'within' }, busy: false, error: undefined, recentsOpen: false, shown: [], effectiveFolder: '', fromProfile: false, focused: false, teach: undefined, cheatOpen: false, adjust: undefined }), id: this.id, cwd: this.cwd, origin: this.origin, blank: this.blank }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.chooser?.dispose()
    for (const d of this.disposers.splice(0)) d.dispose()
  }
}

/** The empty pane's tab; `close` is its ×. */
export function emptyTab(close: (id: string) => void): PaneTabSpec {
  return {
    describe: () => ({ muted: true, tooltip: `${EMPTY_TITLE}\nUm lugar reservado: escolha dentro dele o que abrir` }),
    close: { label: 'Fechar', aria: 'Fechar painel vazio', run: close },
  }
}
