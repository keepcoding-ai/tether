// The dialog "Nova issue": what it is about, the vision, and low lines for who runs it, who it is for, its channel and its workflow. A
// modal <dialog> on the page's body, so no repaint under it touches what is being written; the app's pickers are modal too and stack over
// it. The vision is written with the same piece as on the issue's tab (vision-edit.ts), which has no listener of its own: this file hands
// it the presses, the keys and the typing. One dialog at a time; nothing of it outlives its closing.
import type { PickSpec } from '../../../app/renderer/ext-api.ts'
import { icon } from '../../../app/renderer/icons.ts'
import { USER } from '../rules.ts'
import type { ArgsOf } from '../schema.ts'
import { NEW_ISSUE } from '../words.ts'
import { channelWord, type ChannelInfo } from './channel-rules.ts'
import { refusalWords, workflowRows } from './chooser.ts'
import type { ActResult } from './client.ts'
import { agentName, agentRows, askable, channelRows, createArgs, NOTHING, titleOf, type NewIssueAgent, type NewIssueGiven } from './new-issue-rules.ts'
import { personMark } from './prop-bar.ts'
import { nameOf } from './view-rules.ts'
import { VisionEdit, type VisionEditPorts } from './vision-edit.ts'
import { topicHint, wantLine } from './vision-edit-rules.ts'
import type { SharedInfo } from './wf-rules.ts'

export interface NewIssueHost {
  create(args: ArgsOf<'create'>): Promise<ActResult>
  agents(): readonly NewIssueAgent[]
  channels(): readonly ChannelInfo[]
  workflows(): Promise<readonly SharedInfo[]>
  /** The app's list picker. */
  pick<T>(spec: PickSpec<T>): Promise<T | undefined>
  /** The identity badge of an agent, with its name. */
  chip(id: string, name: string): HTMLElement
  /** Holds the shown web surfaces still under the dialog, until disposed. */
  freeze(): { dispose(): void }
  /**
   * The conversation of the issue just made, with the request for a draft written and not sent. The promise of `openNewIssue` resolves
   * with it, and who opens the issue should do it first: the host waits a turn. `at` is where the person was, for a menu to hang from.
   */
  askDraft(issue: string, at: HTMLElement): void
}

export interface NewIssue { id: string; number: number; title: string }

type Line = 'owner' | 'to' | 'channel' | 'workflow'
/** The most chips a line of agents shows before the rest goes behind "Outro…". */
const CHIP_CAP = 6
const LINES: readonly Line[] = ['owner', 'to', 'channel', 'workflow']

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (act: string, className: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.nw = act
  return b
}

class NewIssueDialog {
  private readonly host: NewIssueHost
  private readonly end: (made: NewIssue | undefined) => void
  private readonly el = make('dialog', 'is-nw')
  private readonly title = make('input', 'is-in is-nw-t')
  private readonly titleError = make('p', 'is-nw-e')
  private readonly ask = button('ask', 'is-ac is-nw-ask')
  private readonly askNote = make('p', 'is-nw-n')
  private readonly ports: VisionEditPorts
  private readonly edit: VisionEdit
  /** `chips`: the always-visible choices of the lines of agents (the line's `button` is then its "Outro…"). */
  private readonly lines: Record<Line, { el: HTMLElement; button: HTMLButtonElement; chips?: HTMLElement }>
  private readonly failure = make('p', 'is-nw-e')
  private readonly cancel = button('cancel', 'is-ac quiet', NEW_ISSUE.cancel)
  private readonly go = button('create', 'is-ac pri', NEW_ISSUE.create)
  private readonly chosen: Record<Line, string>
  private readonly givenTitle: string
  /** Where the keyboard was. */
  private readonly opener: HTMLElement | undefined
  private readonly frozen: { dispose(): void }
  private shared: readonly SharedInfo[] = []
  /** The field the writing of the vision wants the keyboard in, once its drawing is done. */
  private next: HTMLElement | undefined
  private asking = false
  /** With a draft asked, the fields are in sight all the same: what is in them was refused. */
  private unfolded = false
  private busy = false
  /** A picker is over the dialog. */
  private picking = false
  /** The dim line under the lines: the issue is born tied to the chosen channel. */
  private readonly born = make('div', 'is-nw-dim')
  private done = false

  constructor(host: NewIssueHost, given: NewIssueGiven, end: (made: NewIssue | undefined) => void) {
    this.host = host
    this.end = end
    this.givenTitle = titleOf(given.title ?? '')
    this.chosen = { owner: given.owner ?? NOTHING, to: given.to || USER, channel: given.channel ?? NOTHING, workflow: given.workflow ?? NOTHING }
    const at = document.activeElement as HTMLElement | null
    this.opener = at && at !== document.body ? at : undefined
    this.ports = { want: '', hint: '', steady: (draw) => { this.draw(draw) }, focus: (el) => { this.next = el } }
    this.edit = new VisionEdit(this.ports, { vision: undefined, deliverables: [], closed: false })
    this.lines = { owner: this.line('owner'), to: this.line('to'), channel: this.line('channel'), workflow: this.line('workflow') }
    this.build()
    for (const l of LINES) this.paintLine(l)
    document.body.append(this.el)
    this.frozen = host.freeze()
    this.el.showModal()
    this.title.focus()
    // The line of the workflow comes when there is one to choose; a list that cannot be read takes nothing from the creation.
    void host.workflows().then((shared) => { if (!this.done) { this.shared = shared; this.paintLine('workflow') } }, () => {})
  }

  private build(): void {
    const d = this.el
    d.setAttribute('aria-modal', 'true')
    d.setAttribute('aria-label', NEW_ISSUE.name)
    // A press on an empty place of the dialog leaves the keyboard in it, so Esc is still answered here.
    d.tabIndex = -1
    this.title.type = 'text'
    this.title.value = this.givenTitle
    this.title.placeholder = NEW_ISSUE.titleHint
    this.title.setAttribute('aria-label', NEW_ISSUE.title)
    this.title.setAttribute('aria-required', 'true')
    this.titleError.id = 'is-nw-title-error'
    this.askNote.setAttribute('role', 'status')
    for (const e of [this.titleError, this.failure]) e.setAttribute('role', 'alert')
    for (const e of [this.titleError, this.failure, this.askNote]) e.hidden = true
    this.go.title = 'Ctrl+Enter'
    d.append(
      make('h2', 'is-nw-h', NEW_ISSUE.name),
      // `is-pane`: the fields and the writing of the vision look as they do on the issue's tab.
      make('div', 'is-pane is-nw-b',
        make('div', 'is-nw-f', make('b', 'is-nw-l', NEW_ISSUE.title), this.title, this.titleError),
        make('div', 'is-nw-f', make('div', 'is-nw-vh', make('b', 'is-nw-l', NEW_ISSUE.vision), this.ask), this.askNote, this.edit.element),
        make('div', 'is-nw-ls', ...LINES.map((l) => this.lines[l].el)),
        this.born),
      make('div', 'is-nw-g', this.failure, this.cancel, this.go),
    )
    d.addEventListener('keydown', (e) => { this.key(e) })
    d.addEventListener('click', (e) => { this.press(e.target as HTMLElement) })
    d.addEventListener('input', (e) => { this.typed(e.target as HTMLElement) })
    // Esc is answered by `key`: the dialog never closes by itself.
    d.addEventListener('cancel', (e) => { e.preventDefault() })
  }

  // ---- the gestures -----------------------------------------------------------------------------

  private key(e: KeyboardEvent): void {
    if (this.picking || e.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (!this.busy && !this.written) this.close(undefined)
      return
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (e.target === this.title && !e.shiftKey && !e.altKey))) {
      e.preventDefault()
      e.stopPropagation()
      // The Enter that opened the dialog, still held down, creates nothing.
      if (!e.repeat) void this.submit()
      return
    }
    if (e.key === 'Tab') { this.wrap(e); return }
    if (this.busy || !this.edit.element.contains(e.target as Node)) return
    const draw = this.edit.key(e)
    if (draw) this.draw(draw)
  }

  /** The keyboard stays in the dialog: past the last goes to the first, before the first to the last. */
  private wrap(e: KeyboardEvent): void {
    const all = ([...this.el.querySelectorAll('button, input, textarea')] as HTMLButtonElement[]).filter((x) => !x.disabled && !x.closest('[hidden]'))
    const at = document.activeElement
    const edge = e.shiftKey ? all[0] : all[all.length - 1]
    if (at !== edge && at !== this.el && this.el.contains(at)) return
    e.preventDefault()
    ;(e.shiftKey ? all[all.length - 1] : all[0])?.focus()
  }

  private press(target: HTMLElement): void {
    if (this.busy || this.picking) return
    const act = (target.closest('[data-nw]') as HTMLElement | null)?.dataset.nw
    switch (act) {
      case 'cancel': this.close(undefined); return
      case 'create': void this.submit(); return
      case 'ask': this.asking = !this.asking; this.unfolded = false; this.paintAsk(); return
      case 'pick': {
        const chip = (target.closest('[data-nw]') as HTMLElement).dataset
        this.pickChip(chip.line as Line, chip.v ?? '')
        return
      }
      case 'owner': case 'to': case 'channel': case 'workflow': void this.choose(act); return
    }
    const draw = this.edit.press(target)
    if (draw) this.draw(draw)
  }

  private typed(target: HTMLElement): void {
    this.failure.hidden = true
    if (target === this.title) this.wrongTitle(false)
    else { this.edit.input(); this.paintNote() }
  }

  /** The person wrote something that closing would lose. */
  private get written(): boolean {
    const t = titleOf(this.title.value)
    return (t !== '' && t !== this.givenTitle) || this.edit.dirty
  }

  /** A drawing of the vision's writing, then the keyboard where it asked. */
  private draw(run: () => void): void {
    run()
    this.paintNote()
    const el = this.next as HTMLTextAreaElement | undefined
    this.next = undefined
    if (!el) return
    el.focus()
    if (el.value) el.setSelectionRange?.(el.value.length, el.value.length)
  }

  // ---- the lines --------------------------------------------------------------------------------

  private line(which: Line): { el: HTMLElement; button: HTMLButtonElement; chips?: HTMLElement } {
    const b = button(which, 'is-nw-v')
    b.setAttribute('aria-haspopup', 'dialog')
    const { label, hint } = NEW_ISSUE.lines[which]
    const k = make('span', 'is-nw-k', make('b', '', label), ...(hint ? [make('span', '', hint)] : []))
    if (which === 'owner' || which === 'to') {
      const chips = make('div', 'is-nw-cs')
      chips.setAttribute('role', 'group')
      chips.setAttribute('aria-label', label)
      return { el: make('div', 'is-nw-r is-nw-rc', k, chips), button: b, chips }
    }
    return { el: make('div', 'is-nw-r', k, b), button: b }
  }

  /** A press on a chip: the line takes it; on the owner's, pressing the chosen one takes it back (the drawing has no "nobody" chip). */
  private pickChip(which: Line, value: string): void {
    this.chosen[which] = which === 'owner' && this.chosen.owner === value ? NOTHING : value
    this.paintLine(which)
    this.lines[which].chips?.querySelectorAll<HTMLElement>('.is-nw-ch').forEach((c) => { if (c.dataset.v === this.chosen[which]) c.focus() })
  }

  /** The chips of a line of agents: who can be chosen (the person too, for "to"), the chosen one marked; past the cap, "Outro…". */
  private paintChips(which: 'owner' | 'to'): void {
    const { chips, button: more } = this.lines[which]
    if (!chips) return
    const id = this.chosen[which]
    const all = agentRows(which, this.host.agents(), id).filter((r) => r.value !== NOTHING)
    const over = all.length > CHIP_CAP
    let shown = over ? all.slice(0, CHIP_CAP - 1) : all
    const kept = over ? all.find((r) => r.value === id) : undefined
    if (kept && !shown.includes(kept)) shown = [...shown, kept]
    const made = shown.map((r) => {
      const name = r.value === USER ? nameOf(USER, undefined) : r.label
      const on = r.value === id
      const c = button('pick', `is-nw-ch${on ? ' on' : ''}`, r.value === USER ? personMark(name) : this.host.chip(r.value, name))
      c.dataset.line = which
      c.dataset.v = r.value
      c.setAttribute('aria-pressed', String(on))
      c.title = name
      return c
    })
    more.className = 'is-nw-ch is-nw-more'
    more.replaceChildren(NEW_ISSUE.other)
    more.setAttribute('aria-label', `${NEW_ISSUE.lines[which].label}: ${NEW_ISSUE.other}`)
    more.hidden = !over
    chips.replaceChildren(...made, more)
  }

  private paintLine(which: Line): void {
    const { el, button: b } = this.lines[which]
    const id = this.chosen[which]
    let name: string
    if (which === 'owner' || which === 'to') {
      name = id === NOTHING ? NEW_ISSUE.nobody : id === USER ? nameOf(USER, undefined) : agentName(this.host.agents(), id)
      this.paintChips(which)
    } else {
      name = id === NOTHING ? NEW_ISSUE.none
        : which === 'channel' ? channelWord(id, this.host.channels().find((c) => c.id === id))
          : this.shared.find((w) => w.name === id || w.id === id)?.name ?? id
      b.replaceChildren(make('span', id === NOTHING ? 'is-nw-no' : '', name), icon('caret-down'))
      b.setAttribute('aria-label', `${NEW_ISSUE.lines[which].label}: ${name}`)
    }
    if (which === 'channel') {
      const c = this.host.channels().find((x) => x.id === id)
      this.born.hidden = id === NOTHING
      this.born.textContent = id === NOTHING ? '' : NEW_ISSUE.inChannel(c?.name ?? id)
    }
    if (which === 'workflow') el.hidden = this.shared.length === 0 && id === NOTHING
    if (which === 'owner') this.paintAsk()
    if (which === 'to') this.paintWant(id, name)
  }

  /** The questions of the vision's fields name who the issue is for. */
  private paintWant(to: string, name: string): void {
    this.ports.want = wantLine(to, name)
    this.ports.hint = topicHint(to, name)
    const phrase = this.edit.fieldOf()
    for (const t of this.edit.element.querySelectorAll('textarea')) t.placeholder = t === phrase ? this.ports.want : this.ports.hint
  }

  private paintAsk(): void {
    const name = askable(this.host.agents(), this.chosen.owner)
    if (name === undefined) this.asking = false
    this.ask.hidden = name === undefined
    this.ask.replaceChildren(icon('chat-circle-dots'), NEW_ISSUE.ask(name ?? ''))
    this.ask.setAttribute('aria-pressed', String(this.asking))
    this.askNote.hidden = !this.asking
    this.edit.element.hidden = this.asking && !this.unfolded
    this.paintNote()
  }

  /** What happens on creating with a draft asked: said again only when it changes, since it is read aloud. */
  private paintNote(): void {
    const text = NEW_ISSUE.askNote(this.edit.dirty)
    if (this.askNote.textContent !== text) this.askNote.textContent = text
  }

  private async choose(which: Line): Promise<void> {
    const current = this.chosen[which]
    const { pick, empty } = NEW_ISSUE.lines[which]
    const items = which === 'channel' ? channelRows(this.host.channels(), current)
      : which === 'workflow' ? workflowRows(this.shared).map((r) => ({ ...r, icon: 'flag' }))
        : agentRows(which, this.host.agents(), current)
    this.picking = true
    let got: string | undefined
    try { got = await this.host.pick<string>({ title: pick, placeholder: NEW_ISSUE.search, emptyText: empty, items }) } catch { /* the picker did not open: the choice stays */ }
    this.picking = false
    if (this.done) return
    if (got !== undefined) { this.chosen[which] = got; this.paintLine(which) }
    const back = this.lines[which].button
    if (back.hidden) this.lines[which].chips?.querySelectorAll<HTMLElement>('.is-nw-ch').forEach((c) => { if (c.dataset.v === this.chosen[which]) c.focus() })
    else back.focus()
  }

  // ---- creating ---------------------------------------------------------------------------------

  private wrongTitle(wrong: boolean): void {
    this.titleError.textContent = wrong ? NEW_ISSUE.noTitle : ''
    this.titleError.hidden = !wrong
    if (wrong) { this.title.setAttribute('aria-invalid', 'true'); this.title.setAttribute('aria-describedby', this.titleError.id) }
    else { this.title.removeAttribute('aria-invalid'); this.title.removeAttribute('aria-describedby') }
  }

  private async submit(): Promise<void> {
    if (this.busy || this.done) return
    this.failure.hidden = true
    const title = titleOf(this.title.value)
    this.wrongTitle(title === '')
    if (title === '') { this.title.focus(); return }
    const w = this.edit.written()
    // Refused under the request for a draft: the fields come back, for the keyboard to have where to go.
    if ('wrong' in w && this.asking) { this.unfolded = true; this.paintAsk() }
    this.draw(() => {})
    if ('wrong' in w) return
    const at = document.activeElement as HTMLElement | null
    this.lock(true)
    let made: NewIssue
    try {
      const { summary } = await this.host.create(createArgs({ title, vision: w.text, ...this.chosen }))
      made = { id: summary.id, number: summary.number, title: summary.title }
    } catch (e) {
      if (this.done) return
      this.lock(false)
      this.failure.textContent = refusalWords(e)
      this.failure.hidden = false
      ;(at && this.el.contains(at) ? at : this.title).focus()
      return
    }
    this.close(made)
  }

  private lock(busy: boolean): void {
    this.busy = this.edit.busy = busy
    // The button with the keyboard is about to be disabled: the keyboard stays in the dialog.
    if (busy) this.el.focus()
    this.el.setAttribute('aria-busy', String(busy))
    this.title.readOnly = busy
    for (const t of this.edit.element.querySelectorAll('textarea')) t.readOnly = busy
    for (const b of [this.ask, this.cancel, this.go, ...LINES.map((l) => this.lines[l].button), ...this.el.querySelectorAll<HTMLButtonElement>('.is-nw-ch')]) b.disabled = busy
    this.go.textContent = busy ? NEW_ISSUE.creating : NEW_ISSUE.create
  }

  /** Closes the dialog and gives the keyboard back; then says what was made. */
  close(made: NewIssue | undefined): void {
    if (this.done) return
    this.done = true
    if (this.el.open) this.el.close()
    this.el.remove()
    this.frozen.dispose()
    const back = this.opener?.isConnected ? this.opener : undefined
    back?.focus({ preventScroll: true })
    this.end(made)
    if (made && this.asking) this.host.askDraft(made.id, back ?? document.body)
  }
}

let current: NewIssueDialog | undefined

/** Opens the dialog; the issue made, or undefined when the person left (or one is already open). Who calls decides where it opens. */
export function openNewIssue(host: NewIssueHost, given: NewIssueGiven = {}): Promise<NewIssue | undefined> {
  if (current) return Promise.resolve(undefined)
  return new Promise((resolve) => { current = new NewIssueDialog(host, given, (made) => { current = undefined; resolve(made) }) })
}

/** Takes away the dialog that is open (the extension is leaving). */
export function closeNewIssue(): void { current?.close(undefined) }
