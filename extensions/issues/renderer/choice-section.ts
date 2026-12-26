// "Duas versões": what two machines changed at once in this issue, one card for each part, for the person to choose. It is there only
// while something waits, before the other sections, and has its own element and listeners: the list (sections.ts) knows nothing of it.
// The list of conflicts is asked only when the summary counts some, again when the issue moves meanwhile, and one reading at a time.
// A card stays the same element while its conflict waits: what she writes to join the two lives in its field, and no reading, refusal or
// change of the versions touches it. Nothing is ever chosen for her: a version that changed is drawn again and said so.
import { icon } from '../../../app/renderer/icons.ts'
import type { Choice, Conflict, ConflictField } from '../conflict-rules.ts'
import type { Summary } from '../schema.ts'
import { CHOICE } from '../words.ts'
import { buttonName, CHOICE_OF, doneLine, joinText, moreLine, partingOf, pickText, sideLine, waitingCount, type SideKey } from './choice-rules.ts'
import { CHOICE_REFUSED } from './client.ts'
import { LongAnswers } from './long-answer.ts'
import { isLongAnswer } from './view-rules.ts'

export interface ChoicePorts {
  linkify(text: string): Node
  now(): number
  /** The choices that wait, read now. */
  load(): Promise<Conflict[]>
  /** Resolves once the tab has read the issue again; rejects with the cause in words and the daemon's `code`. */
  choose(c: Conflict, choice: Choice, text?: string): Promise<unknown>
  /** Runs a drawing with the page held where it is; `hold`: what must not move. */
  steady(draw: () => void, hold?: HTMLElement): void
  /** The writing of a joined text ended. */
  ended(): void
  /** What became of a choice, where it is not the activity of an issue that keeps the version that goes. */
  done?(choice: Choice, c: Conflict): string
}

const SIDES: readonly SideKey[] = ['standing', 'written']

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (act: string, className: string, name: string | undefined, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.cx = act
  if (name !== undefined) b.setAttribute('aria-label', name)
  return b
}
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code
/** The keyboard is in `el`, or nowhere: a button that was disabled or left the page lost it. */
const mayFocus = (el: HTMLElement): boolean => {
  const at = document.activeElement
  return !at || at === document.body || !at.isConnected || el.contains(at)
}

/** One conflict on the page. */
class Card {
  readonly el = make('div', 'is-cx')
  c: Conflict
  /** The version that stands changed under her eyes. */
  changed = false
  error = ''
  /** The conflict waits no more, but she was writing: only her text is here, until she closes it. */
  gone = false
  /** The editor of the joined text is open. */
  writing = false
  /** The field, kept with what she wrote when the editor closes; `base`: what it opened with. */
  field: HTMLTextAreaElement | undefined
  base = ''
  private sig = ''
  private readonly folds = new Set<string>()

  constructor(c: Conflict) {
    this.c = c
    this.el.tabIndex = -1
    this.el.dataset.conflict = c.id
    this.el.setAttribute('role', 'group')
  }

  get dirty(): boolean { return this.writing && this.field !== undefined && this.field.value !== this.base }

  take(c: Conflict): void {
    if (c.shown !== this.c.shown) this.changed = true
    this.c = c
    this.gone = false
    // Untouched, the field follows the two texts.
    if (this.field && this.field.value === this.base && c.join) this.field.value = this.base = joinText(c.join)
  }

  /** Opens the editor; what she wrote before and left by "Cancelar" is there again. */
  write(): void {
    if (!this.c.join) return
    if (!this.field) {
      const f = this.field = make('textarea', 'is-in is-grow')
      f.rows = 6
      f.value = this.base = joinText(this.c.join)
      f.setAttribute('aria-label', `${CHOICE.joinField}: ${this.c.label}`)
    }
    this.writing = true
  }

  /** Each part is made again only when the card says something else; the field is moved never, only put in and taken out. */
  paint(long: LongAnswers, linkify: (text: string) => Node, now: number, busy: boolean): void {
    const { c } = this
    const sig = JSON.stringify([c, this.changed, this.error, this.gone, this.writing, SIDES.map((k) => sideLine(k, c[k], now))])
    if (sig !== this.sig) {
      this.sig = sig
      this.release(long)
      const held = this.el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.cx : undefined
      this.el.setAttribute('aria-label', `${CHOICE.title}: ${c.label}`)
      const field = this.writing ? this.field : undefined
      // What is around the field is made again; the field itself stays in the page, with the keyboard and the cursor.
      for (const n of [...this.el.children]) if (n !== field) n.remove()
      const [above, below] = [this.above(long, linkify, now), this.below()]
      if (field) {
        if (!this.el.contains(field)) this.el.append(field)
        for (const n of above) this.el.insertBefore(n, field)
      } else this.el.append(...above)
      this.el.append(...below)
      if (held !== undefined) (this.buttons().find((b) => b.dataset.cx === held) ?? this.el).focus({ preventScroll: true })
    }
    for (const b of this.buttons()) b.disabled = busy
    if (this.field) this.field.readOnly = busy
  }

  buttons(): HTMLButtonElement[] { return [...this.el.querySelectorAll<HTMLButtonElement>('[data-cx]')] }

  release(long: LongAnswers): void {
    for (const k of this.folds) long.release(k)
    this.folds.clear()
  }

  private above(long: LongAnswers, linkify: (text: string) => Node, now: number): HTMLElement[] {
    const { c } = this
    const out: HTMLElement[] = [make('h4', 'is-cx-t', c.label), ...(c.about ? [make('p', 'is-cx-a', linkify(c.about))] : [])]
    if (this.gone) return [...out, this.say('is-cx-n', 'status', CHOICE.gone)]
    if (this.changed) out.push(this.say('is-cx-n', 'status', CHOICE_REFUSED['conflict-changed']!))
    const partings = c.fields.map((f) => partingOf(f.standing, f.written))
    partings.forEach((p, i) => {
      if (!p) return
      const line = make('p', 'is-cx-h', c.fields.length > 1 ? `${c.fields[i]!.label}: ${CHOICE.sameStart}` : CHOICE.sameStart)
      line.dataset.parting = String(i)
      line.hidden = long.isOpen(foldKey(c.id, i, 'standing'))
      out.push(line)
    })
    out.push(this.sides(partings, long, linkify, now))
    if (c.note) out.push(this.say('is-cx-n', undefined, c.note))
    if (c.problem) out.push(this.say('is-cx-n', undefined, `${CHOICE.problem[c.problem.side]} ${c.problem.why}.${c.choices.length === 0 ? ` ${CHOICE.waitsProblem}` : ''}`))
    if (this.writing) out.push(make('p', 'is-cx-h', CHOICE.joinHint))
    return out
  }

  private below(): HTMLElement[] {
    const { c } = this
    const { label } = c
    const out: HTMLElement[] = []
    if (this.gone) return [make('div', 'is-fb', button('close', 'is-ac', `Fechar: ${label}`, 'Fechar'))]
    if (this.error) out.push(this.say('is-cx-e', 'alert', this.error))
    if (this.writing) out.push(make('div', 'is-fb', button('save', 'is-ac pri', `Gravar o texto juntado: ${label}`, 'Gravar'), button('cancel', 'is-ac', `Cancelar o texto juntado: ${label}`, 'Cancelar')))
    else if (c.join && c.choices.includes('join')) out.push(make('div', 'is-fb', button('join', 'is-ac', `${CHOICE.join}: ${label}`, CHOICE.join)))
    if (c.more > 0) out.push(make('p', 'is-cx-h', moreLine(c.more)))
    return out
  }

  /** What the card says besides the versions: with its sign, never by the colour alone. */
  private say(className: string, role: string | undefined, text: string): HTMLElement {
    const p = make('p', className, icon('warning'), make('span', '', text))
    if (role) p.setAttribute('role', role)
    return p
  }

  /** The two, each whole in its own element (so one goes under the other when narrow); the rows of both are the same grid lines when wide. */
  private sides(partings: readonly ReturnType<typeof partingOf>[], long: LongAnswers, linkify: (text: string) => Node, now: number): HTMLElement {
    const { c } = this
    const box = make('div', 'is-cx-ss')
    box.style.setProperty('--is-cx-n', String(c.fields.length + 2))
    for (const key of SIDES) {
      const s = c[key]
      const side = make('div', 'is-cx-s')
      side.dataset.side = key
      side.setAttribute('role', 'group')
      side.setAttribute('aria-label', CHOICE.side[key])
      side.append(make('div', 'is-cx-w', make('b', 'is-cx-st', CHOICE.side[key]), make('span', 'is-cx-by', sideLine(key, s, now)),
        ...(s.removed === undefined ? [] : [make('span', 'is-cx-rm', icon('trash'), c.fields.length > 0 ? `${s.removed}. ${CHOICE.before}` : `${s.removed}.`)])))
      c.fields.forEach((f, i) => { side.append(this.field1(f, i, key, partings[i]?.[key], long, linkify)) })
      // While she writes from both, neither is chosen by a slip: what she wrote would go with it.
      if (!this.writing && c.choices.includes(CHOICE_OF[key])) side.append(button(CHOICE_OF[key], 'is-ac', buttonName(key, c), pickText(key, c)))
      box.append(side)
    }
    return box
  }

  private field1(f: ConflictField, i: number, key: SideKey, folded: string | undefined, long: LongAnswers, linkify: (text: string) => Node): HTMLElement {
    const text = f[key]
    const out = make('div', 'is-cx-f', make('span', 'is-cx-l', f.label))
    if (!isLongAnswer(text)) { out.append(make('div', 'is-cx-v', linkify(text))); return out }
    const id = foldKey(this.c.id, i, key)
    this.folds.add(id)
    const [body, more] = long.make(id, text, 'is-cx-v', 0, folded) as [HTMLElement, HTMLButtonElement]
    nameFold(more, f.label, key)
    out.append(body, more)
    return out
  }
}

const foldKey = (id: string, i: number, key: SideKey): string => `${id}|${i}|${key}`
const nameFold = (more: HTMLButtonElement, label: string, key: SideKey): void => { more.setAttribute('aria-label', `${more.textContent}: ${label}, ${CHOICE.which[key]}`) }

export class ChoiceSection {
  readonly element = make('section', 'is-cxs')
  private readonly p: ChoicePorts
  private readonly long: LongAnswers
  private readonly head = make('div', 'is-cx-hd')
  private readonly title = make('h3', 'is-sh-t', CHOICE.title)
  private readonly count = make('span', 'is-cnt')
  private readonly lead = make('p', 'is-cx-h', CHOICE.lead)
  private readonly list = make('div', 'is-cx-ls')
  /** What became of the last choice, or why the list could not be read; it has the keyboard when no card is left. */
  private readonly line = make('div', 'is-cx-ok')
  private cards: Card[] = []
  private done = ''
  private failed = ''
  private busy = false
  private disposed = false
  /** The issue as it was when the list was last asked for. */
  private asked = ''
  private reading: Promise<void> | undefined
  private again = false
  /** Chosen here: a reading that left before that may still bring them. */
  private readonly settled = new Set<string>()
  private lineSig = ''
  private readonly onClick = (e: Event): void => { this.press(e.target as HTMLElement) }
  private readonly onKey = (e: Event): void => { this.key(e as KeyboardEvent) }
  private readonly onInput = (e: Event): void => { this.typed(e.target as HTMLElement) }

  constructor(p: ChoicePorts) {
    this.p = p
    this.long = new LongAnswers((t) => p.linkify(t))
    this.element.setAttribute('aria-label', CHOICE.title)
    this.element.hidden = true
    this.line.tabIndex = -1
    this.line.setAttribute('role', 'status')
    this.head.append(this.title, this.count)
    this.element.addEventListener('click', this.onClick)
    this.element.addEventListener('keydown', this.onKey)
    this.element.addEventListener('input', this.onInput)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.element.removeEventListener('click', this.onClick)
    this.element.removeEventListener('keydown', this.onKey)
    this.element.removeEventListener('input', this.onInput)
    this.long.dispose()
    this.element.remove()
  }

  /** The editor of a joined text is open (the form of the tab waits for it). */
  get editing(): boolean { return this.cards.some((c) => c.writing) }
  /** She wrote something that is not saved. */
  get hasDraft(): boolean { return this.cards.some((c) => c.dirty) }

  /** The issue as it is now: the list is read when something waits and the issue moved since. No summary with choices, no request. */
  sync(s: Pick<Summary, 'choices' | 'updated'>, rev: number): void {
    const n = s.choices ?? 0
    const now = n === 0 ? '' : `${n}|${rev}|${s.updated}`
    if (this.disposed || (now === this.asked && this.failed === '')) return
    this.asked = now
    // The end of a choice reads the list; a reading already out for it may be older than this.
    if (this.busy) { this.again = this.reading !== undefined; return }
    if (n > 0 || this.reading) { void this.read().then(() => { this.arrive() }); return }
    this.take([])
    this.failed = ''
    this.paint()
  }

  /** The tab went out of sight: what was only said is not said again. */
  left(): void {
    if (this.done === '') return
    this.done = ''
    this.paint()
  }

  /** Brings the section to her: its first card. False: nothing waits here. */
  reveal(): boolean {
    const first = this.cards[0]
    if (this.element.hidden || !first) return false
    this.element.scrollIntoView({ block: 'start' })
    first.el.focus({ preventScroll: true })
    return true
  }

  // ---- reading ----------------------------------------------------------------------------------

  private got: Conflict[] | undefined

  /** One reading at a time: asked during one, another follows it, and both resolve with the newest. */
  private read(): Promise<void> {
    if (this.reading) { this.again = true; return this.reading }
    this.reading = (async () => {
      do {
        this.again = false
        try { this.got = await this.p.load(); this.failed = '' } catch (e) { this.got = undefined; this.failed = words(e) }
      } while (this.again && !this.disposed)
      this.reading = undefined
    })()
    return this.reading
  }

  /** What was read goes to the page. During a choice it waits: the end of it reads again. */
  private arrive(): void {
    if (this.disposed || this.busy) return
    const { got } = this
    this.p.steady(() => { if (got) this.take(got); this.paint() }, this.held())
  }

  /** The cards as the list says; one she is writing in stays though its conflict is gone. */
  private take(list: readonly Conflict[]): void {
    const was = this.cards
    const next = list.filter((c) => !this.settled.has(c.id)).map((c) => {
      const card = was.find((x) => x.c.id === c.id)
      if (!card) return new Card(c)
      card.take(c)
      return card
    })
    was.forEach((card, i) => {
      if (next.includes(card)) return
      if (card.dirty) { card.gone = true; card.error = ''; next.splice(Math.min(i, next.length), 0, card) } else card.release(this.long)
    })
    this.cards = next
  }

  /** What she is on in here is what must not move. */
  private held(): HTMLElement | undefined {
    const at = document.activeElement as HTMLElement | null
    return at && at !== document.body && this.element.contains(at) ? at : undefined
  }

  // ---- the gestures -----------------------------------------------------------------------------

  private cardOf(target: HTMLElement): Card | undefined {
    const id = (target.closest('[data-conflict]') as HTMLElement | null)?.dataset.conflict
    return this.cards.find((c) => c.c.id === id)
  }

  private press(target: HTMLElement): void {
    const more = target.closest('[data-more]') as HTMLElement | null
    if (more) { this.fold(more); return }
    const b = target.closest('[data-cx]') as HTMLButtonElement | null
    if (!b || b.disabled) return
    const act = b.dataset.cx
    if (act === 'retry') { void this.read().then(() => { this.arrive() }); return }
    if (act === 'dismiss') { this.draw(() => { this.done = '' }); return }
    const card = this.cardOf(target)
    if (!card || this.busy) return
    switch (act) {
      case 'keep': case 'take': void this.choose(card, act); return
      case 'join': this.draw(() => { card.write() }); card.field?.focus(); return
      case 'save': this.save(card); return
      case 'cancel': case 'close': this.stop(card); return
    }
  }

  /** The two sides of a field open and fold together: they are there to be compared. */
  private fold(more: HTMLElement): void {
    const key = more.dataset.more!
    const at = key.lastIndexOf('|')
    const card = this.cardOf(more)
    this.p.steady(() => {
      for (const side of SIDES) this.long.toggle(`${key.slice(0, at)}|${side}`)
      for (const m of card?.el.querySelectorAll<HTMLButtonElement>('[data-more]') ?? []) {
        const [, i, side] = m.dataset.more!.split('|') as [string, string, SideKey]
        nameFold(m, card!.c.fields[Number(i)]!.label, side)
      }
      // Open, the texts are whole: "here" is no more where they part.
      for (const l of card?.el.querySelectorAll<HTMLElement>('[data-parting]') ?? []) l.hidden = this.long.isOpen(foldKey(card!.c.id, Number(l.dataset.parting), 'standing'))
    }, more)
  }

  private key(e: KeyboardEvent): void {
    const card = this.cardOf(e.target as HTMLElement)
    if (!card?.writing || e.isComposing || e.target !== card.field) return
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !card.gone) { e.preventDefault(); if (!this.busy) this.save(card) }
    // What was written leaves the page only by "Cancelar".
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!card.dirty && !this.busy) this.stop(card) }
  }

  private typed(target: HTMLElement): void {
    const card = this.cardOf(target)
    if (card?.error) this.draw(() => { card.error = '' })
  }

  private save(card: Card): void {
    if (card.gone) return
    const text = card.field?.value ?? ''
    if (text.trim() === '') { this.draw(() => { card.error = CHOICE_REFUSED['empty-text']! }); card.field?.focus(); return }
    void this.choose(card, 'join', text)
  }

  /** The editor closes. What she wrote stays with the card, for the next time it opens. */
  private stop(card: Card): void {
    const at = this.cards.indexOf(card)
    this.draw(() => {
      card.writing = false
      card.error = ''
      if (card.gone) { card.release(this.long); this.cards = this.cards.filter((x) => x !== card) }
    })
    if (card.gone) this.focusNear(at)
    else (card.buttons().find((b) => b.dataset.cx === 'join') ?? card.el).focus({ preventScroll: true })
    this.p.ended()
  }

  private async choose(card: Card, choice: Choice, text?: string): Promise<void> {
    const at = this.cards.indexOf(card)
    this.draw(() => { this.busy = true; this.done = ''; card.error = '' })
    let failure: unknown
    try { await this.p.choose(card.c, choice, text) } catch (e) { failure = e ?? new Error('?') }
    if (failure === undefined) this.settled.add(card.c.id)
    await this.read()
    if (this.disposed) return
    const mine = mayFocus(this.element)
    this.p.steady(() => {
      this.busy = false
      if (failure === undefined) {
        this.done = (this.p.done ?? doneLine)(choice, card.c)
        card.writing = false
        card.release(this.long)
        this.cards = this.cards.filter((x) => x !== card)
      }
      if (this.got) this.take(this.got)
      if (failure !== undefined) {
        const code = codeOf(failure)
        if (!this.cards.includes(card)) this.done = words(failure)
        else if (code === 'conflict-changed') card.changed = true
        else if (!card.gone) card.error = words(failure)
      }
      this.paint()
    })
    if (mine) {
      if (!this.cards.includes(card)) this.focusNear(at)
      else if (card.writing) card.field?.focus()
      else (card.changed ? card.el : card.buttons().find((b) => b.dataset.cx === choice) ?? card.el).focus({ preventScroll: true })
    }
    this.p.ended()
  }

  /** The card that took the place of the one that left, else the one before it, else the line in the section's place. */
  private focusNear(at: number): void {
    const el = this.cards[Math.min(at, this.cards.length - 1)]?.el ?? (this.element.hidden ? undefined : this.line)
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }

  // ---- drawing ----------------------------------------------------------------------------------

  private draw(change: () => void): void { this.p.steady(() => { change(); this.paint() }, this.held()) }

  private paint(): void {
    const some = this.cards.length > 0
    this.head.hidden = this.lead.hidden = this.list.hidden = !some
    this.element.hidden = !some && this.done === '' && this.failed === ''
    // Nothing of it is in the page while nothing waits.
    if (this.element.hidden) this.element.replaceChildren()
    else if (this.element.firstElementChild === null) this.element.append(this.head, this.lead, this.line, this.list)
    const n = String(waitingCount(this.cards.filter((c) => !c.gone).map((c) => c.c)))
    if (this.count.textContent !== n) this.count.textContent = n
    this.count.hidden = n === '0'
    this.count.setAttribute('aria-label', `${n} para escolher`)
    this.paintLine()
    const els: HTMLElement[] = this.cards.map((c) => c.el)
    for (const e of [...this.list.children]) if (!els.includes(e as HTMLElement)) e.remove()
    // Only what is out of place moves: the card with the keyboard in it stays in the page.
    els.forEach((e, i) => { if (this.list.children[i] !== e) this.list.insertBefore(e, this.list.children[i] ?? null) })
    for (const c of this.cards) c.paint(this.long, (t) => this.p.linkify(t), this.p.now(), this.busy)
  }

  private paintLine(): void {
    const text = this.failed || this.done
    const sig = `${this.failed !== ''}|${text}`
    this.line.hidden = text === ''
    if (sig === this.lineSig) return
    this.lineSig = sig
    if (text === '') { this.line.replaceChildren(); return }
    const act = this.failed ? button('retry', 'is-ac', undefined, 'Tentar de novo') : button('dismiss', 'is-ne-x', 'Dispensar o aviso', '×')
    this.line.replaceChildren(icon(this.failed ? 'warning' : 'check'), make('span', 'is-ne-t', text), act)
  }
}
