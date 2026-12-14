// The vision being written, in the place of its reading (vision-section.ts): the phrase, the topics with their order, and the line of
// the buttons. The fields are made when the person opens them and live here: no drawing of the tab touches them, their focus or their
// cursor, and folding, flipping or hiding the tab only hides them. It has no listener of its own: the list hands it the presses, the
// keys and the typing. What is said meanwhile (a refusal, somebody's change) comes under the fields, so it never moves them.
import { icon } from '../../../app/renderer/icons.ts'
import type { Deliverable } from '../schema.ts'
import { coverVision, type Vision } from '../vision-rules.ts'
import { topicLabel } from '../words.ts'
import { cleanDraft, draftOf, isBlankDraft, leavingLine, sameDraft, takenLine, topicNumbers, writeDraft, wrongLine, type Taker, type VisionDraft } from './vision-edit-rules.ts'

/** What the edit reads of the issue now. */
export interface VisionNow { vision: Vision | undefined; deliverables: readonly Deliverable[]; /** Who carries the issue. */ owner?: string | undefined; closed: boolean }

export interface VisionEditPorts {
  /** Writes the vision ("" takes it away) and resolves once the tab has read it; rejects with the cause in words. */
  save?(text: string): Promise<void>
  /** Who changed the vision last; undefined when the activity does not say. */
  changedBy?(): Promise<Taker | undefined>
  /** The question of the phrase's field. */
  want: string
  /** The example in an empty topic. */
  hint: string
  /** Runs a drawing with the page held where it is. */
  steady(draw: () => void): void
  /** The edit ended (saved, cancelled, discarded): the reading comes back. */
  end?(): void
  /** Where the keyboard goes once the drawing is done: into a field, or onto a button. */
  focus(el: HTMLElement): void
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
/** A button of the edit; `label` is what a screen reader says when the words are only a sign. */
const button = (act: string, className: string, label: string | undefined, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.ve = act
  if (label !== undefined) b.setAttribute('aria-label', label)
  return b
}
const field = (rows: number, label: string, text: string, placeholder: string): HTMLTextAreaElement => {
  const t = make('textarea', 'is-in is-grow')
  t.rows = rows
  t.placeholder = placeholder
  t.setAttribute('aria-label', label)
  t.value = text
  return t
}
interface Row { id?: string | undefined; li: HTMLElement; num: HTMLElement; input: HTMLTextAreaElement; up: HTMLButtonElement; down: HTMLButtonElement; drop: HTMLButtonElement }
/** A topic of the vision taken out: its words stay in sight until the save, with the way back. */
interface Gone { id: string; text: string; at: number }

export class VisionEdit {
  readonly element = make('div', 'is-ve')
  private readonly p: VisionEditPorts
  private readonly phrase: HTMLTextAreaElement
  private readonly list = make('ol', 'is-ve-ts')
  private readonly outs = make('div', 'is-ve-outs')
  private readonly rest = make('div', 'is-ve-r')
  private readonly note = make('div', 'is-ve-n')
  private readonly foot = make('div', 'is-fb is-ve-go')
  private readonly add = button('add', 'is-ac quiet is-ve-add', undefined, icon('plus'), topicLabel())
  private rows: Row[] = []
  private gone: Gone[] = []
  private now: VisionNow
  /** What the fields started with. */
  private readonly base: VisionDraft
  /** Somebody changed the vision meanwhile: what it says now and who did it. */
  private taken: { now: VisionDraft; who: Taker | 'nobody' | undefined; seen: boolean } | undefined
  private error = ''
  /** She is asked before the rest of the text goes with the vision. */
  private asking = false
  private footSig = ''
  private restShown = ''
  busy = false

  constructor(p: VisionEditPorts, now: VisionNow) {
    this.p = p
    this.now = now
    this.base = draftOf(now.vision)
    this.phrase = field(2, 'A frase da visão', this.base.phrase, p.want)
    this.element.setAttribute('role', 'form')
    this.element.setAttribute('aria-label', 'Editar a visão')
    this.list.setAttribute('role', 'list')
    this.phrase.classList.add('is-ve-f')
    this.note.setAttribute('role', 'status')
    this.note.hidden = this.outs.hidden = this.rest.hidden = true
    this.element.append(
      make('div', 'is-ve-l', make('b', 'is-ve-h', 'A frase'), this.phrase),
      make('div', 'is-ve-l is-ve-tp', make('b', 'is-ve-h', 'Os tópicos'), this.list, this.outs, this.add),
      this.rest, this.note, this.foot,
    )
    const topics = now.vision?.topics ?? []
    for (const t of topics.length > 0 ? topics : [{ id: undefined, text: '' }]) this.place(this.makeRow(t.id, t.text), this.rows.length)
    this.number()
    this.paintRest()
    this.paintFoot()
  }

  private get draft(): VisionDraft { return cleanDraft({ phrase: this.phrase.value, topics: this.rows.map((r) => ({ id: r.id, text: r.input.value })) }) }
  /** The fields say something other than what they started with. */
  get dirty(): boolean { return !sameDraft(this.draft, this.base) }

  /** What may be in sight, from the top: the field she writes in, when there is one, is what stays. */
  anchors(): readonly HTMLElement[] {
    const at = document.activeElement
    const held = at === this.phrase ? this.phrase : this.rows.find((r) => r.li.contains(at))?.li
    return held ? [held] : [this.phrase, ...this.rows.map((r) => r.li), this.foot]
  }

  /** The field of a topic, or the phrase's. */
  fieldOf(topic?: string): HTMLTextAreaElement { return this.rows.find((r) => topic !== undefined && r.id === topic)?.input ?? this.phrase }

  // ---- what the issue says now ------------------------------------------------------------------

  /** The document moved. Her own save leaves everything for its end. */
  sync(now: VisionNow): void {
    if (this.busy) { this.now = now; return }
    const before = this.now
    this.now = now
    if (before.deliverables !== now.deliverables || before.vision !== now.vision) { this.number(); this.paintOuts() }
    this.paintRest()
    const is = draftOf(now.vision)
    if (sameDraft(is, this.base) || sameDraft(is, this.draft)) this.taken = undefined
    else if (!this.taken || !sameDraft(this.taken.now, is)) {
      const taken = this.taken = { now: is, who: undefined as Taker | 'nobody' | undefined, seen: this.taken?.seen ?? false }
      this.asking = false
      void (this.p.changedBy?.() ?? Promise.resolve(undefined)).catch(() => undefined).then((who) => {
        if (this.taken !== taken) return
        taken.who = who ?? 'nobody'
        this.p.steady(() => { this.paintFoot() })
      })
    }
    this.paintFoot()
  }

  // ---- the gestures -----------------------------------------------------------------------------

  /** What a press asks for, to be drawn with the page held; undefined: it was not on a button of the edit. */
  press(target: HTMLElement): (() => void) | undefined {
    const b = target.closest('[data-ve]') as HTMLElement | null
    if (!b) return undefined
    if (this.busy) return () => {}
    const at = this.rows.findIndex((r) => r.li.contains(b))
    switch (b.dataset.ve) {
      case 'save': return () => { this.submit(false) }
      case 'all': return () => { this.submit(true) }
      case 'cancel': return () => { this.p.end?.() }
      case 'keep': return () => { this.keep() }
      case 'see': return () => { if (this.taken) this.taken.seen = !this.taken.seen; this.paintFoot() }
      case 'add': return () => { this.insert(this.rows.length) }
      case 'up': return () => { this.move(at, -1, b) }
      case 'down': return () => { this.move(at, 1, b) }
      case 'drop': return () => { this.drop(at) }
      case 'back': return () => { this.bringBack(b.dataset.back!) }
      default: return undefined
    }
  }

  /** A key in the edit: what it does, or undefined when it is the field's own. */
  key(e: KeyboardEvent): (() => void) | undefined {
    if (e.isComposing) return undefined
    const take = (run: () => void): (() => void) => { e.preventDefault(); return this.busy ? () => {} : run }
    // What was written leaves only by "Cancelar" or "Descartar".
    if (e.key === 'Escape' && this.p.end) return take(() => { if (this.asking) this.keep(); else if (!this.dirty) this.p.end?.() })
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && this.p.save) return take(() => { if (!this.asking && !this.now.closed) this.submit(false) })
    const at = this.rows.findIndex((r) => r.input === (e.target as HTMLElement))
    if (at < 0) return undefined
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) return take(() => { this.insert(at + 1) })
    if (e.key === 'Backspace' && this.rows[at]!.input.value === '') return take(() => { this.drop(at) })
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return take(() => { this.move(at, e.key === 'ArrowUp' ? -1 : 1) })
    return undefined
  }

  /** Typing: what was said of the text before is no longer about it. */
  input(): void {
    if (this.error === '' && !this.asking) return
    this.error = ''
    this.asking = false
    this.paintFoot()
  }

  // ---- the topics -------------------------------------------------------------------------------

  private makeRow(id: string | undefined, text: string): Row {
    const num = make('span', 'is-vn')
    num.setAttribute('aria-hidden', 'true')
    const input = field(1, '', text, this.p.hint)
    const up = button('up', 'is-ve-b', undefined, icon('arrow-up'))
    const down = button('down', 'is-ve-b', undefined, icon('arrow-down'))
    const drop = button('drop', 'is-ve-b', undefined, icon('x'))
    up.title = 'Subir (Alt+↑)'
    down.title = 'Descer (Alt+↓)'
    drop.title = 'Tirar'
    return { id, li: make('li', 'is-ve-t', num, input, make('span', 'is-ve-mv', up, down, drop)), num, input, up, down, drop }
  }

  private place(row: Row, at: number): void {
    this.list.insertBefore(row.li, this.rows[at]?.li ?? null)
    this.rows.splice(at, 0, row)
  }

  /** Each topic by its number, in what is seen and in what is heard; the ends of the list cannot go further. */
  private number(): void {
    const numbers = topicNumbers(this.rows, [...this.base.topics, ...(this.now.vision?.topics ?? [])].flatMap((t) => (t.id === undefined ? [] : [{ id: t.id }])), this.now.deliverables)
    this.rows.forEach((r, i) => {
      const n = numbers[i]!
      const name = topicLabel(n)
      if (r.num.textContent !== n) {
        r.num.textContent = n
        r.input.setAttribute('aria-label', name)
        r.up.setAttribute('aria-label', `Subir o ${name.toLowerCase()}`)
        r.down.setAttribute('aria-label', `Descer o ${name.toLowerCase()}`)
        r.drop.setAttribute('aria-label', `Tirar o ${name.toLowerCase()}`)
      }
      r.up.disabled = this.busy || i === 0
      r.down.disabled = this.busy || i === this.rows.length - 1
      r.drop.disabled = this.busy
    })
  }

  private changed(): void {
    this.error = ''
    this.asking = false
    this.number()
    this.paintOuts()
    this.paintFoot()
  }

  private insert(at: number): void {
    const row = this.makeRow(undefined, '')
    this.place(row, at)
    this.changed()
    this.p.focus(row.input)
  }

  /** The neighbour goes to the other side: the row she moves stays in the page, and the keyboard with it. */
  private move(at: number, by: -1 | 1, pressed?: HTMLElement): void {
    const row = this.rows[at]
    const other = this.rows[at + by]
    if (!row || !other) return
    this.list.insertBefore(other.li, by < 0 ? row.li.nextSibling : row.li)
    this.rows[at] = other
    this.rows[at + by] = row
    this.changed()
    if (pressed && (pressed as HTMLButtonElement).disabled) (pressed === row.up ? row.down : row.up).focus({ preventScroll: true })
  }

  private drop(at: number): void {
    const row = this.rows[at]
    if (!row) return
    const was = row.id === undefined ? undefined : this.base.topics.find((t) => t.id === row.id)
    if (was) this.gone.push({ id: row.id!, text: row.input.value.trim() === '' ? was.text : row.input.value, at })
    this.rows.splice(at, 1)
    const next = this.rows[Math.max(0, at - 1)]
    this.p.focus(next?.input ?? this.add)
    row.li.remove()
    this.changed()
  }

  private bringBack(id: string): void {
    const g = this.gone.find((x) => x.id === id)
    if (!g) return
    this.gone = this.gone.filter((x) => x !== g)
    const row = this.makeRow(g.id, g.text)
    this.place(row, Math.min(g.at, this.rows.length))
    this.changed()
    this.p.focus(row.input)
  }

  // ---- saving -----------------------------------------------------------------------------------

  private keep(): void {
    this.asking = false
    this.paintFoot()
    this.p.focus(this.phrase)
  }

  private refuse(error: string, at: HTMLTextAreaElement): void {
    this.error = error
    this.paintFoot()
    this.p.focus(at)
  }

  /** The text for the verb ("" when blank); or, when the vision would read it as something else, the phrase of the error, the keyboard on the field, and { wrong: true }. */
  written(): { text: string } | { wrong: true } {
    const written = writeDraft(this.draft)
    if (!('wrong' in written)) return written
    const row = written.wrong === 'phrase' ? undefined : this.rows.filter((r) => r.input.value.trim() !== '')[written.wrong]
    this.refuse(wrongLine(row?.num.textContent ?? undefined), row?.input ?? this.phrase)
    return { wrong: true }
  }

  private submit(all: boolean): void {
    if (this.busy || this.now.closed) return
    const d = this.draft
    const stands = draftOf(this.now.vision)
    if (!this.taken && sameDraft(d, stands)) { this.p.end?.(); return }
    const written = this.written()
    if ('wrong' in written) return
    // Nothing left in the fields: the vision goes, and with it what is written around them, which she is told first.
    if (isBlankDraft(d) && !all && (this.now.vision?.rest ?? '') !== '') {
      this.asking = true
      this.paintFoot()
      this.first()
      return
    }
    void this.send(written.text)
  }

  private async send(text: string): Promise<void> {
    this.lock(true)
    let error = ''
    try { await this.p.save?.(text) } catch (e) { error = `${e instanceof Error ? e.message : String(e)} O seu texto continua aqui.` }
    this.p.steady(() => {
      this.lock(false)
      if (error === '') { this.p.end?.(); return }
      this.error = error
      // What came while it ran was left for now.
      this.sync(this.now)
      const at = document.activeElement
      if (!at || at === document.body || !at.isConnected || this.element.contains(at)) this.first()
    })
  }

  /** The keyboard on the first button of the line. */
  private first(): void { const b = this.foot.querySelector('[data-ve]') as HTMLElement | null; if (b) this.p.focus(b) }

  private lock(busy: boolean): void {
    this.busy = busy
    this.error = ''
    this.asking = false
    this.phrase.readOnly = busy
    for (const r of this.rows) r.input.readOnly = busy
    this.add.disabled = busy
    this.number()
    this.paintFoot()
  }

  // ---- drawing ----------------------------------------------------------------------------------

  private paintOuts(): void {
    this.outs.hidden = this.gone.length === 0
    const cover = this.gone.length === 0 ? undefined : coverVision(this.now.vision, this.now.deliverables)
    this.outs.replaceChildren(...this.gone.map((g) => {
      const back = button('back', 'is-ve-lk', undefined, 'Trazer de volta')
      back.dataset.back = g.id
      return make('div', 'is-ve-out', make('span', 'is-ve-ot', make('s', '', g.text), leavingLine(cover!.topics.find((t) => t.id === g.id)?.deliverables.length ?? 0)), back)
    }))
  }

  /** The text around the fields: there to be seen, and it stays as it is. */
  private paintRest(): void {
    const rest = this.now.vision?.rest ?? ''
    if (rest === this.restShown) return
    this.restShown = rest
    this.rest.hidden = rest === ''
    this.rest.replaceChildren(...(rest === '' ? [] : [make('b', 'is-ve-h', 'O resto do texto, que fica como está'), make('p', 'is-ve-rt', rest)]))
  }

  /** The line of the buttons and what is said over it; made again only when it says something else. */
  private paintFoot(): void {
    const { closed, owner } = this.now
    const t = this.taken
    const sig = JSON.stringify([this.busy, this.error, this.asking, closed, owner, t])
    if (sig === this.footSig) return
    this.footSig = sig
    const at = document.activeElement as HTMLElement | null
    const held = this.foot.contains(at) ? at?.dataset.ve : undefined
    const buttons = !this.p.save ? []
      : this.asking
      ? [button('all', 'is-ac pri', undefined, 'Tirar a visão'), button('keep', 'is-ac', undefined, 'Voltar')]
      : [
          ...(closed ? [] : [button('save', 'is-ac pri', undefined, t ? 'Salvar assim mesmo' : 'Salvar')]),
          ...(t && !isBlankDraft(t.now) ? [button('see', 'is-ac', undefined, t.seen ? 'Esconder a visão nova' : 'Ver a visão nova')] : []),
          button('cancel', t ? 'is-ac quiet' : 'is-ac', undefined, t || closed ? 'Descartar' : 'Cancelar'),
        ]
    for (const b of buttons) {
      b.disabled = this.busy
      if (b.dataset.ve === 'save') b.title = 'Ctrl+Enter'
      if (b.dataset.ve === 'see') b.setAttribute('aria-expanded', String(t!.seen))
    }
    const said = make('span', this.error ? 'is-ve-e' : 'is-ve-w', this.error
      || (this.asking ? 'Sem frase e sem tópicos, a visão sai inteira, com o resto do texto que está acima.'
        : !this.p.save ? ''
        : closed ? 'A issue foi encerrada enquanto você escrevia. Reabra-a para salvar; o seu texto continua aqui.'
          : owner ? `${owner} lê a visão quando você salvar.` : ''))
    this.foot.hidden = !this.p.save && !this.error
    if (this.error || this.asking) said.setAttribute('role', 'alert')
    this.foot.replaceChildren(...buttons, ...(said.textContent ? [said] : []))
    // The button she is on was made again: the keyboard stays on the one that does the same.
    if (held !== undefined && !this.busy) (buttons.find((b) => b.dataset.ve === held) ?? buttons[0])?.focus({ preventScroll: true })
    this.note.hidden = t === undefined
    if (!t) { this.note.replaceChildren(); return }
    const line = make('span', 'is-tl', icon('pencil-simple'), takenLine(this.base, t.now, t.who))
    const numbers = t.now.topics.map((x) => make('li', 'is-ve-nt', make('span', 'is-vn sm', x.id!.slice(1)), make('span', 'is-vx', x.text)))
    this.note.replaceChildren(line, ...(t.seen && !isBlankDraft(t.now) ? [make('div', 'is-ve-nv', ...(t.now.phrase ? [make('p', 'is-ve-nf', t.now.phrase)] : []), ...(numbers.length > 0 ? [make('ol', 'is-ve-ts', ...numbers)] : []))] : []))
  }
}
