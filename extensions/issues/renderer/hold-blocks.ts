// "O que impede" drawn: one block per impeded step, from hold-rows.ts. A block lives as long as its step is held and each of its lines is
// written again only when what it says changes, so the keyboard, an answer being typed and the field of a new deadline stay where they
// are through any event. The question of a block is the list's own row (sections.ts makes it): here is only its place.
//
// It has no listener: the list that holds it (sections.ts) passes the clicks and the keys. The deadline is the one thing the person
// changes here; the rest are ways to the step, to the awaited issue and to who must act.
import { icon } from '../../../app/renderer/icons.ts'
import { dueWords } from '../hold-view.ts'
import { IMPEDE, issueNo } from '../words.ts'
import type { ActMenuEntry } from './acts.ts'
import { dueChoices, localField, readField, DUE_MAX_DAYS, STOPPED, type HoldBlock, type HoldLine, type HoldView, type Named } from './hold-rows.ts'
import type { ItemStrips } from './item-strip.ts'
import { holdKey } from './fold-rules.ts'
import { LineHead } from './line-head.ts'
import { ALARM, STATE_ICON, talkMark } from './marks.ts'
import { place } from './sections.ts'
import { dueEnd } from './view-rules.ts'

/** What the blocks ask of the tab. */
export interface HoldPort {
  now(): number
  /** Opens the awaited issue; absent: its number is plain text. */
  openIssue?(id: string): void
  menu(x: number, y: number, rows: readonly ActMenuEntry[], opener: HTMLElement): void
  /** Asks for the new deadline of a step; rejects with the refusal in words. */
  setReview(step: string, at: string): Promise<unknown>
  /** Says something to the agent, citing the step. */
  talk(agent: Named, step: string): void
  /** A passing notice. */
  say(text: string): void
  /** The tab is in sight: only then may the keyboard move. */
  visible(): boolean
}

export interface HoldBlocksOptions {
  port: HoldPort
  strips: ItemStrips
  linkify(text: string): Node
  who?(id: string, name: string): { key: string; build(): HTMLElement }
}

interface Line { dt: HTMLElement; dd: HTMLElement; sig: string }
interface Block {
  el: HTMLElement
  bar: HTMLElement
  late?: { el: HTMLElement; sig: string }
  /** Its line when no question is drawn in it: the question's own row has one. */
  head: LineHead
  text: HTMLElement
  strip?: HTMLElement
  sig: string
  dl: HTMLElement
  lines: Map<string, Line>
  view: HoldBlock
  /** The field of a new deadline, while it is open. */
  edit?: { box: HTMLElement; input: HTMLInputElement; save: HTMLButtonElement; note: HTMLElement }
  busy: boolean
  /** Why the last deadline was not taken. */
  refusal: string
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  if (className) e.className = className
  e.append(...children)
  return e
}
/** `hb`: what the click does. */
function button(className: string, hb: string, ...children: (Node | string)[]): HTMLButtonElement {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.hb = hb
  return b
}
/** The button of this gesture inside `at`. */
const doing = (at: HTMLElement, hb: string): HTMLElement | undefined => [...at.querySelectorAll<HTMLElement>('[data-hb]')].find((e) => e.dataset.hb === hb)

export class HoldBlocks {
  private readonly o: HoldBlocksOptions
  private readonly blocks = new Map<string, Block>()
  private hit: string | undefined
  private disposed = false

  constructor(options: HoldBlocksOptions) { this.o = options }

  /** The blocks of this view, in order. `row`: the list's row of a question; `shut`: whether a block is folded. Folding only hides: what is written in it stays. */
  update(view: HoldView, row: (question: string) => HTMLElement | undefined, shut: (b: HoldBlock) => boolean): HTMLElement[] {
    const keep = new Set(view.blocks.map((b) => b.key))
    for (const key of [...this.blocks.keys()]) if (!keep.has(key)) this.blocks.delete(key)
    return view.blocks.map((v) => this.draw(v, v.question === undefined ? undefined : row(v.question), shut(v)))
  }

  element(key: string): HTMLElement | undefined { return this.blocks.get(key)?.el }

  /** The block of a step; the one of an issue that stopped answers for the step the plan marks. */
  keyOf(step: string): string | undefined {
    if (this.blocks.has(step)) return step
    return this.blocks.get(STOPPED)?.view.step === step ? STOPPED : undefined
  }

  /** Scrolls to a block, flashes it and gives it the keyboard. */
  show(key: string): void {
    const b = this.blocks.get(key)
    if (!b) return
    if (this.hit !== undefined) this.blocks.get(this.hit)?.el.classList.remove('hit')
    this.hit = key
    b.el.classList.add('hit')
    b.el.scrollIntoView({ block: 'nearest' })
    b.el.querySelector<HTMLElement>('.is-ih')?.focus({ preventScroll: true })
  }

  clear(): void { this.blocks.clear(); this.hit = undefined }
  dispose(): void { this.disposed = true; this.clear() }

  // ---- drawing -----------------------------------------------------------------------------

  private draw(v: HoldBlock, row: HTMLElement | undefined, shut: boolean): HTMLElement {
    let b = this.blocks.get(v.key)
    if (!b) {
      const dl = make('dl', 'is-hd'), bar = make('div', 'is-hq')
      const el = make('div', 'is-hb', bar)
      el.dataset.hold = v.key
      el.setAttribute('role', 'group')
      const head = new LineHead()
      head.folds(holdKey({ key: v.key }), el)
      head.mark.append(STATE_ICON.blocked())
      head.el.tabIndex = 0
      b = { el, bar, head, text: make('p', 'is-p'), sig: '', dl, lines: new Map(), view: v, busy: false, refusal: '' }
      this.blocks.set(v.key, b)
    }
    b.view = v
    const { el, bar } = b
    const label = `${v.title}${v.step === undefined ? '' : `, ${v.lines.find((l) => l.key === 'step')?.label.toLowerCase() ?? ''}`}`
    if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label)
    bar.classList.toggle('you', v.mine)
    el.classList.toggle('shut', shut)
    b.head.mark.className = v.mine ? 'is-im you' : 'is-im blocked'
    const due = shut ? dueEnd(v) : undefined
    b.head.paint(shut, v.title)
    b.head.paintEnd(due ? { due } : {})

    const sig = JSON.stringify([v.title, v.text])
    if (b.sig !== sig) {
      b.sig = sig
      b.head.title.replaceChildren(this.o.linkify(v.title))
      b.text.replaceChildren(this.o.linkify(v.text ?? ''))
    }
    if (v.step !== undefined && !row) {
      if (b.strip?.dataset.item !== v.step) { b.strip = this.o.strips.make(v.step); this.o.strips.tab(b.strip, 0) } else this.o.strips.update(b.strip, v.step)
    } else delete b.strip
    this.drawLines(b)
    // The question says its own title and text; a reason that is not the question's comes under it.
    place(bar, [row ?? b.head.el, ...(b.strip ? [b.strip] : []), ...(v.text ? [b.text] : []), b.dl])
    place(el, [...this.lateOf(b), bar])
    return el
  }

  private lateOf(b: Block): HTMLElement[] {
    const late = b.view.late
    if (!late) { delete b.late; return [] }
    const sig = JSON.stringify(late)
    if (b.late?.sig !== sig) {
      const box = make('div', 'is-late', ALARM(), make('p', '', late.text))
      box.setAttribute('role', 'status')
      if (late.owner) box.append(button('is-ac', 'talk', talkMark(), `Falar com ${late.owner.name}`))
      b.late = { el: box, sig }
    }
    return [b.late!.el]
  }

  private drawLines(b: Block): void {
    const { lines } = b.view
    const keys = new Set<string>(lines.map((l) => l.key))
    for (const key of [...b.lines.keys()]) if (!keys.has(key)) { b.lines.delete(key); if (key === 'due') delete b.edit }
    for (const line of lines) {
      let at = b.lines.get(line.key)
      if (!at) { at = { dt: make('dt', ''), dd: make('dd', ''), sig: '' }; b.lines.set(line.key, at) }
      const who = line.key === 'who' && line.agent ? this.o.who?.(line.agent.id, line.agent.name) : undefined
      if (line.key === 'due' && line.review === undefined) delete b.edit
      // The field she writes the new deadline in is not touched by a new view.
      const editing = line.key === 'due' && b.edit !== undefined
      const sig = editing ? 'edit' : JSON.stringify([line, who?.key, line.key === 'due' ? [b.busy, b.refusal] : 0])
      if (at.sig === sig) continue
      at.sig = sig
      at.dt.textContent = line.label
      const had = at.dd.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.hb : undefined
      at.dd.replaceChildren(...(editing ? [b.edit!.box, b.edit!.note] : this.lineNodes(b, line, who)))
      if (had !== undefined) doing(at.dd, had)?.focus({ preventScroll: true })
    }
    place(b.dl, lines.flatMap((l) => { const at = b.lines.get(l.key)!; return [at.dt, at.dd] }))
  }

  private lineNodes(b: Block, line: HoldLine, who: { build(): HTMLElement } | undefined): HTMLElement[] {
    const ln = (...nodes: (Node | string)[]): HTMLElement => make('div', 'is-hln', ...nodes)
    const note = (text: string | undefined): HTMLElement[] => (text ? [make('small', '', this.o.linkify(text))] : [])
    switch (line.key) {
      case 'step': {
        const go = make('button', 'is-go', line.text)
        go.type = 'button'
        go.dataset.go = line.id
        go.title = IMPEDE.goStep
        go.setAttribute('aria-label', `${IMPEDE.goStep}: ${line.text}`)
        return [ln(STATE_ICON.blocked(), go)]
      }
      case 'who': {
        if (line.you !== undefined) return [ln(make('b', '', IMPEDE.you), ...(line.you ? [line.you] : [])), ...note(line.note)]
        if (!line.agent) return [ln(IMPEDE.nobody)]
        return [ln(who?.build() ?? make('b', '', line.agent.name)), ...note(line.note)]
      }
      case 'until': {
        const words = make('span', '', line.before)
        if (line.issue) {
          const no = issueNo(line.issue.number)
          if (this.o.port.openIssue) {
            const go = button('is-go', 'issue', no)
            go.dataset.issue = line.issue.id
            go.title = `Abrir a ${no}`
            go.setAttribute('aria-label', `abrir a issue ${line.issue.number}`)
            words.append(go)
          } else words.append(no)
          words.append(line.after ?? '')
        }
        return [ln(words), ...note(line.note)]
      }
      case 'due': {
        if (line.review === undefined) return [ln(make('b', '', line.text)), ...note(line.note)]
        const change = button('is-ac', 'due', IMPEDE.change)
        change.setAttribute('aria-haspopup', 'menu')
        change.disabled = b.busy
        return [ln(make('b', line.late ? 'late' : '', line.text), change), ...note(line.note), ...this.refused(b.refusal)]
      }
    }
  }

  private refused(text: string): HTMLElement[] {
    if (text === '') return []
    const p = make('p', 'is-ne', make('span', 'is-ne-t', text))
    p.setAttribute('role', 'status')
    return [p]
  }

  // ---- gestures ----------------------------------------------------------------------------

  private at(target: HTMLElement): Block | undefined {
    const key = target.closest<HTMLElement>('[data-hold]')?.dataset.hold
    return key === undefined ? undefined : this.blocks.get(key)
  }

  /** A click in a block that is not of its question's row nor a way to the plan; true: taken. */
  click(target: HTMLElement): boolean {
    const by = target.closest<HTMLElement>('[data-hb]')
    const b = by ? this.at(by) : undefined
    if (!by || !b) return false
    const { port } = this.o
    switch (by.dataset.hb) {
      case 'issue': if (by.dataset.issue) port.openIssue?.(by.dataset.issue); break
      case 'talk': if (b.view.late?.owner && b.view.step !== undefined) port.talk(b.view.late.owner, b.view.step); break
      case 'due': this.dueMenu(b, by); break
      case 'save': this.save(b); break
      case 'cancel': this.close(b, true); break
      default: return false
    }
    return true
  }

  /** Enter and Esc in the field of the deadline. */
  key(e: KeyboardEvent): boolean {
    const target = e.target as HTMLElement
    const b = this.at(target)
    if (!b?.edit || !b.edit.box.contains(target)) return false
    if (e.key === 'Escape') { e.preventDefault(); this.close(b, true); return true }
    if (e.key === 'Enter' && target === b.edit.input) { e.preventDefault(); this.save(b); return true }
    // The arrows of the field are its own; the rest goes on (Tab).
    return target === b.edit.input
  }

  private due(b: Block): Extract<HoldLine, { key: 'due' }> | undefined { return b.view.lines.find((l) => l.key === 'due') as Extract<HoldLine, { key: 'due' }> | undefined }

  private dueMenu(b: Block, opener: HTMLElement): void {
    const due = this.due(b)
    if (due?.review === undefined || b.busy) return
    const now = this.o.port.now()
    const r = opener.getBoundingClientRect()
    this.o.port.menu(r.left, r.bottom + 3, [
      { heading: IMPEDE.ask },
      ...dueChoices(now, due.review).map((c): ActMenuEntry => {
        const current = c.current && !due.late
        // Of this moment: the rows take no marks of the person's, as those of a live list.
        return { id: `issues.due-${c.id}`, dynamic: true, icon: 'clock', label: c.label, ...(current ? { hint: IMPEDE.current } : {}), run: () => { if (!current) void this.change(b, c.at) } }
      }),
      'sep',
      { id: 'issues.due-pick', dynamic: true, icon: 'pencil-simple', label: IMPEDE.pick, run: () => { this.open(b) } },
    ], opener)
  }

  private open(b: Block): void {
    const due = this.due(b)
    if (due?.review === undefined || this.disposed || this.blocks.get(b.view.key) !== b) return
    if (!b.edit) {
      const now = this.o.port.now()
      const input = make('input', 'is-in')
      input.type = 'datetime-local'
      input.setAttribute('aria-label', IMPEDE.field)
      input.min = localField(now + 60_000)
      input.max = localField(now + DUE_MAX_DAYS * 86_400_000)
      input.value = localField(Math.max(Date.parse(due.review), now + 3_600_000))
      const save = button('is-ac pri', 'save', IMPEDE.save)
      const note = make('p', 'is-ne')
      note.setAttribute('role', 'alert')
      note.hidden = true
      b.edit = { box: make('div', 'is-hln', input, save, button('is-ac quiet', 'cancel', IMPEDE.cancel)), input, save, note }
      b.refusal = ''
      this.drawLines(b)
    }
    b.edit.input.focus()
  }

  private close(b: Block, focus: boolean): void {
    delete b.edit
    this.drawLines(b)
    if (focus && this.o.port.visible()) this.focusDue(b)
  }

  private focusDue(b: Block): void { doing(b.dl, 'due')?.focus({ preventScroll: true }) }

  private save(b: Block): void {
    const { edit } = b
    if (!edit || b.busy) return
    const read = readField(edit.input.value, this.o.port.now())
    if ('at' in read) { void this.change(b, read.at); return }
    this.editNote(edit, read.refusal)
    edit.input.focus()
  }

  private editNote(edit: NonNullable<Block['edit']>, text: string): void {
    edit.note.hidden = false
    edit.note.replaceChildren(make('span', 'is-ne-t', text))
  }

  private async change(b: Block, at: string): Promise<void> {
    const { port } = this.o
    if (b.busy || b.view.step === undefined || this.disposed) return
    b.busy = true
    b.refusal = ''
    // The button was hers: locked, it lets the keyboard fall.
    const mine = document.activeElement === null || document.activeElement === document.body || b.el.contains(document.activeElement)
    if (b.edit) b.edit.save.disabled = true
    this.drawLines(b)
    try {
      await port.setReview(b.view.step, at)
      if (this.disposed) return
      delete b.edit
      port.say(`Prazo novo: ${dueWords(at, port.now()).text}`)
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      if (b.edit) this.editNote(b.edit, why)
      else b.refusal = why
    } finally {
      b.busy = false
      if (!this.disposed) {
        if (b.edit) b.edit.save.disabled = false
        this.drawLines(b)
        const held = document.activeElement
        if (mine && port.visible() && (held === null || held === document.body || b.el.contains(held))) { if (b.edit) b.edit.input.focus(); else this.focusDue(b) }
      }
    }
  }
}
