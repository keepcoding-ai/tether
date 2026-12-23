// The shell around every pane's content (the quick view's lending, V1). main.ts `createComponent` wraps what each pane type
// creates, at the one place dockview creates panes, so any pane of today or of the future can be lent alive to a host
// outside dockview (the quick view's card) with no code in its type. The rules are in pane-loan-rules.ts.
//
// Why a shell: dockview appends and removes the content's root element by itself (activating a tab appends it, hiding the
// tab removes it), so the root cannot leave. The shell is that root; the type's content lives inside it and is what leaves.
// While lent, the shell holds the "sendo espiada" notice in its place, and whatever dockview does to the shell (activate
// the tab, hide it, resize the group) never reaches into the host.
//
// What the shell forwards: `init`, `update`, `focus`, `toJSON` always; `layout`, `onShow`, `onHide` while the content is
// home. While lent, dockview's size and visibility are kept, the content is told it is shown and is sized by the host
// (`layout` follows the host's ResizeObserver, only for a content that has `layout`), and giving back tells it dockview's
// size and visibility again. A content that measures itself in the DOM (ResizeObserver, Monaco's automaticLayout, the
// terminal's fit) follows by itself. The shell is a plain block at 100% height (no position of its own), so the content's
// own `height: 100%` resolves as it did without it.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { icon } from './icons.ts'
import { loanStep, type LoanState } from './pane-loan-rules.ts'

type UpdateEvent = Parameters<NonNullable<IContentRenderer['update']>>[0]

/** A content with a header of its own puts the pane's request under it (the terminal's status bar); without it, the shell docks it on top. */
export interface DocksRequest { dockRequest(request: HTMLElement): void }

/** A type's own lending (plan `custom`): it moves a part of itself and puts `notice` in its place; `lost` if it is disposed meanwhile. */
export interface PaneLendHooks {
  lend(notice: HTMLElement, lost: () => void): HTMLElement
  takeBack(): void
}

/**
 * A loan in course: `part` is what sits in the host; `giveBack` puts it home (once; nothing after the pane is gone). A
 * `fresh` one is a copy (pane-fresh.ts): the tab was never touched, `giveBack` disposes the copy, and `focus` gives the
 * keyboard to the copy (the type's own focus aims at the tab's instance).
 */
export interface ShellLoan {
  readonly part: HTMLElement
  /** Who is in the host: the pane's id, or the copy's (`fresh`), never the pane's. */
  readonly id: string
  /** The type that built it (what a copy would lose is found by it: no type's `has` knows a copy). */
  readonly typeId: string
  /**
   * The live instance in the host: the pane's, or the copy's (`fresh`). Undefined from the moment the loan ends, before
   * anything else happens: the content moves back, or the pane or the copy is disposed.
   */
  readonly content: IContentRenderer | undefined
  readonly fresh?: boolean
  /** Only a `fresh` one: the copy's own (a lent pane's are its tab's). */
  readonly own?: OwnState
  focus?(): void
  giveBack(): void
}

/** The title and params of a content outside dockview, as it changed them (pane-fresh.ts `standInApi`). */
export interface OwnState {
  readonly title: string
  getParameters(): Readonly<Record<string, unknown>>
}

export interface LendRequest {
  /** The type that built the content. */
  typeId: string
  /** Where the content goes (the borrower mounts it there and owns the host). */
  host: HTMLElement
  /** What stands in the content's place in the tab meanwhile. */
  notice: HTMLElement
  /** The pane went away while lent (closed, moved to another desk, the window going): the content left the host, nothing comes back. */
  lost(): void
  /** The type's own hooks (plan `custom`); without them the whole content moves. */
  hooks?: PaneLendHooks | undefined
}

/**
 * Runs one step of letting something go, so its failure stops none of the others. The log says only `step`, a fixed text:
 * every field of the error (its `name` too) is the content's to write, and may hold what the person typed.
 */
export function letGoStep(step: string, run: () => void): boolean {
  try { run(); return true } catch { console.error(`${step} failed`); return false }
}

interface Loan {
  host: HTMLElement
  part: HTMLElement
  notice: HTMLElement
  lost: () => void
  hooks: PaneLendHooks | undefined
  observer: ResizeObserver | undefined
}

export class PaneShell implements IContentRenderer {
  readonly element: HTMLElement
  /** What the pane type created: the content dockview would have held without the shell. */
  readonly content: IContentRenderer
  private paneId = ''
  private state: LoanState = 'home'
  private loan: Loan | undefined
  /** dockview's last size for the pane (told to the content when it comes back). */
  private size: { width: number; height: number } | undefined
  /** dockview's last word on the pane's visibility (undefined = it never said: a pane not rendered yet, or an `always` one). */
  private shown: boolean | undefined
  /** What the content was last told (onShow / onHide), so it is never told twice the same. */
  private told: boolean | undefined
  /** Who hears the pane go away without holding its content (a `fresh` copy shown elsewhere). */
  private readonly goneL = new Set<() => void>()
  /** The pane's request docked over the content (pane-requests.ts), unless the content docked it itself. */
  private docked: HTMLElement | undefined
  /** Runs when the pane is born, lent, given back or disposed. */
  onChange: (() => void) | undefined

  constructor(content: IContentRenderer) {
    this.content = content
    this.element = document.createElement('div')
    this.element.className = 'pane-shell'
    this.element.append(content.element)
  }

  /** The pane's id (dockview gives it on `init`; '' before). */
  get id(): string { return this.paneId }
  get loanState(): LoanState { return this.state }

  init(params: GroupPanelPartInitParameters): void {
    this.paneId = params.api.id
    this.element.dataset.pane = this.paneId
    this.content.init(params)
    this.onChange?.()
  }

  /** Puts the pane's request between its header and its content, in the flow: the content gives it the room. `undefined` takes it out. */
  dock(request: HTMLElement | undefined): void {
    this.docked?.remove()
    this.docked = undefined
    const own = this.content as Partial<DocksRequest>
    if (request && own.dockRequest) own.dockRequest(request)
    else if (request) { this.docked = request; this.element.prepend(request) }
    this.element.classList.toggle('docked', this.docked !== undefined)
  }

  /** What stands in the content's place, under the docked request. */
  private place(part: HTMLElement): void { this.element.replaceChildren(...(this.docked ? [this.docked] : []), part) }

  update(event: UpdateEvent): void { this.content.update?.(event) }
  focus(): void { this.content.focus?.() }
  toJSON(): object { return this.content.toJSON?.() ?? {} }

  layout(width: number, height: number): void {
    this.size = { width, height }
    if (this.state !== 'lent') this.content.layout?.(width, height)
  }

  onShow(): void {
    this.shown = true
    if (this.state !== 'lent') this.tell(true)
  }

  onHide(): void {
    this.shown = false
    if (this.state !== 'lent') this.tell(false)
  }

  /**
   * Lends the content to `req.host`; undefined when it is lent already or the pane is gone (the caller checks the plan
   * first: pane-loan-rules.ts `lendRefusal`). The content is told it is shown and, when it takes `layout`, sized by the host;
   * one that fails at that goes home again, and its error goes on to the caller.
   */
  lend(req: LendRequest): ShellLoan | undefined {
    const step = loanStep(this.state, 'lend')
    if (step.act !== 'move-out') return undefined
    let part: HTMLElement
    if (req.hooks) {
      part = req.hooks.lend(req.notice, () => this.lost())
    } else {
      part = this.content.element
      this.place(req.notice)
    }
    this.state = step.state
    const loan: Loan = { host: req.host, part, notice: req.notice, lost: req.lost, hooks: req.hooks, observer: undefined }
    this.loan = loan
    req.host.append(part)
    this.onChange?.()
    if (!req.hooks) {
      try {
        this.tell(true)
        // Being told it is shown may have ended the loan.
        if (this.content.layout && this.loan === loan) {
          const fit = (): void => { if (this.loan === loan) this.content.layout?.(loan.host.clientWidth, loan.host.clientHeight) }
          loan.observer = new ResizeObserver(fit)
          loan.observer.observe(loan.host)
          fit()
        }
      } catch (e) {
        if (this.loan === loan) this.giveBack()
        throw e
      }
    }
    const live = (): IContentRenderer | undefined => (this.loan === loan ? this.content : undefined)
    return { part, id: this.paneId, typeId: req.typeId, get content() { return live() }, giveBack: () => { if (this.loan === loan) this.giveBack() } }
  }

  /** `gone` runs once when the pane is disposed (a copy of it shown elsewhere closes then); the returned function forgets it. */
  whenGone(gone: () => void): () => void {
    this.goneL.add(gone)
    return () => { this.goneL.delete(gone) }
  }

  dispose(): void {
    const step = loanStep(this.state, 'dispose')
    this.state = step.state
    const loan = this.loan
    this.loan = undefined
    loan?.observer?.disconnect()
    this.onChange?.()
    const gone = [...this.goneL]
    this.goneL.clear()
    for (const g of gone) letGoStep('pane-shell: a listener of the pane going', g)
    try {
      this.content.dispose?.()
    } finally {
      // Disposed while lent: the content leaves the host with the pane (nothing is left behind there) and the borrower hears it.
      if (loan && step.act === 'drop') {
        loan.part.remove()
        letGoStep('pane-shell: telling the borrower', loan.lost)
      }
    }
  }

  /** The content comes home in place of the notice, with dockview's size and visibility told again. */
  private giveBack(): void {
    const loan = this.loan
    const step = loanStep(this.state, 'give-back')
    if (!loan || step.act !== 'move-back') return
    this.state = step.state
    this.loan = undefined
    loan.observer?.disconnect()
    this.onChange?.()
    const { hooks, part, notice, host } = loan
    if (hooks) {
      const taken = letGoStep('pane-shell: taking the part back', () => { hooks.takeBack() })
      // The type failed before it moved its part: it goes where the notice stands.
      if (!taken && part.parentNode === host && notice.parentNode) notice.replaceWith(part)
      return
    }
    this.place(this.content.element)
    const { size } = this
    if (size) letGoStep('pane-shell: sizing the content', () => { this.content.layout?.(size.width, size.height) })
    letGoStep('pane-shell: telling the content', () => { this.tell(this.shown ?? false) })
  }

  /** The type's own part went away while lent (its hooks said so): the borrower hears it, nothing comes back. */
  private lost(): void {
    const loan = this.loan
    const step = loanStep(this.state, 'lost')
    if (!loan || step.act !== 'drop') return
    this.state = step.state
    this.loan = undefined
    loan.observer?.disconnect()
    loan.part.remove()
    this.onChange?.()
    loan.lost()
  }

  private tell(shown: boolean): void {
    if (this.told === shown) return
    this.told = shown
    if (shown) this.content.onShow?.()
    else this.content.onHide?.()
  }
}

/** The notice a lent pane shows in its place (screen 6 of the peek preview): the eye, the title, the sentence. */
export function lentNoticeElement(n: { title: string; text: string }): HTMLElement {
  // (The card sits over it: a button here could not be reached, so the notice is the icon, the title and the sentence.)
  const root = document.createElement('div'); root.className = 'peek-lent'; root.setAttribute('role', 'status')
  const ill = document.createElement('span'); ill.className = 'ill'; ill.append(icon('eye'))
  const t = document.createElement('p'); t.className = 't'; t.textContent = n.title
  const p = document.createElement('p'); p.className = 'mut'; p.textContent = n.text
  root.append(ill, t, p)
  return root
}
