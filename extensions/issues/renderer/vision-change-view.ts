// The change an agent made to the vision, told to its owner inside the vision's section (vision-section.ts): the strip over the reading
// (who, when, why, the two answers and the way to see how it was) and the marks of before in the phrase and in the topics. The section
// holds it: it hands over the document's mark and the presses, and draws everything with the page held. The marks go into the elements
// the section already made and touch only what changed. Nothing here listens or counts time.
import { icon } from '../../../app/renderer/icons.ts'
import type { VisionChange } from '../schema.ts'
import type { Vision } from '../vision-rules.ts'
import { VISION_CHANGE } from '../words.ts'
import type { LongAnswers } from './long-answer.ts'
import { nameOf, whenText } from './view-rules.ts'
import { didLine, visionDiff, type VisionDiff } from './vision-change-rules.ts'

export interface VisionChangePorts {
  /** The badge of who changed it, with the name. `key` changes when the badge does. */
  who(id: string, name: string): { key: string; build(): HTMLElement }
  /** The long texts of the section: the reason folds in three lines like any other. */
  long: LongAnswers
  now(): number
  /** "Entendi" and "Voltar como estava", for the mark of `at`. They resolve, or reject with the cause in words, once the tab has read the issue again. */
  seen(at: string): Promise<void>
  restore(at: string): Promise<void>
  /** The section draws again after `run`, with the page held; `run` gives what takes the keyboard (`title`: the section's), if anything does. */
  redraw(run: () => HTMLElement | 'title' | undefined): void
}

/** Where the marks of before go: the elements of the reading. */
export interface Reading { phrase: HTMLElement; list: HTMLElement; topics: readonly { id: string; text: HTMLElement }[] }

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (act: string, className: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.vc = act
  return b
}
/** The text of before, struck; the words before it say so to who does not see the line. */
const wasOf = (text: string): HTMLElement => make('span', 'is-vw', VISION_CHANGE.was, make('s', '', text))

export class VisionChangeView {
  /** The strip. Only what changes in it is said again, not the whole of it. */
  readonly element = make('div', 'is-vc')
  private readonly p: VisionChangePorts
  private readonly said = make('span', 'is-vc-s')
  private readonly see = button('see', 'is-ve-lk')
  private readonly top: HTMLElement
  private readonly why = make('div', 'is-vc-y')
  private readonly told = make('p', 'is-vc-t')
  private readonly seenB = button('seen', 'is-ac', icon('check'), VISION_CHANGE.seen)
  private readonly backB = button('restore', 'is-ac', icon('arrow-u-up-left'), VISION_CHANGE.restore)
  private readonly foot: HTMLElement
  private readonly wrong = make('p', 'is-vc-e')
  private change: VisionChange | undefined
  private vision: Vision | undefined
  private closed = false
  private writing = false
  private open = false
  private busy = false
  /** What was refused. It outlives the mark: a gesture that did nothing is never silent. */
  private error = ''
  /** The mark already answered, which a document read before the answer may still bring. */
  private settled: string | undefined
  private saidSig = ''
  /** The key of the reason in the folding of long texts; '' when none is in the page. */
  private whyKey = ''
  private whyText = ''
  private compared: { before: string; now: Vision | undefined; diff: VisionDiff } | undefined
  /** What each element got, so it is made again only when it says something else. */
  private readonly marks = new WeakMap<HTMLElement, { sig: string; node: HTMLElement }>()
  private out: { sig: string; rows: HTMLElement[] } = { sig: '', rows: [] }

  constructor(p: VisionChangePorts) {
    this.p = p
    this.element.setAttribute('role', 'status')
    this.element.setAttribute('aria-atomic', 'false')
    this.element.hidden = true
    this.top = make('div', 'is-vc-h', this.said, this.see)
    this.foot = make('div', 'is-fb', this.seenB, this.backB)
    this.element.append(this.top, this.why, this.told, this.wrong, this.foot)
  }

  /** There is a change to be seen. */
  get on(): boolean { return this.change !== undefined }
  /** The strip has something to say: the change, or a refusal that outlived it. */
  get shown(): boolean { return !this.writing && (this.on || this.error !== '') }
  /** Moves when what the marks say of the reading may have moved, besides the description. */
  get key(): string { return this.open && this.change ? this.change.at : '' }
  /** Who changed it, and what that one did. */
  get who(): string { return this.change ? nameOf(this.change.by, this.change.byName) : '' }
  get did(): string { return didLine(this.vision) }

  /** The document as it is now. `writing`: the vision is being written, and the strip waits for the end of it. */
  update(change: VisionChange | undefined, vision: Vision | undefined, closed: boolean, writing: boolean): void {
    this.change = change && change.at !== this.settled ? change : undefined
    this.vision = vision
    this.closed = closed
    this.writing = writing
    if (writing) this.error = ''
    // The next change is born with its before folded.
    if (!this.change) this.open = false
    this.paint()
  }

  /** A press on the strip: what stays where it is meanwhile (undefined: the section) and the drawing. */
  press(target: HTMLElement): { el?: HTMLElement; draw(): void } | undefined {
    const more = target.closest('[data-more]') as HTMLElement | null
    if (more && this.whyKey !== '' && more.dataset.more === this.whyKey) return { el: more, draw: () => { this.p.long.toggle(this.whyKey) } }
    const b = target.closest('[data-vc]') as HTMLButtonElement | null
    if (!b) return undefined
    switch (b.dataset.vc) {
      case 'see': return { el: b, draw: () => { this.open = !this.open; this.paint() } }
      case 'restore': return { el: b, draw: () => { this.answer(b) } }
      // With no change left, it only takes the refusal away.
      case 'seen': return this.on ? { el: b, draw: () => { this.answer(b) } } : { draw: () => { this.error = ''; this.p.redraw(() => 'title') } }
      default: return undefined
    }
  }

  private answer(pressed: HTMLButtonElement): void {
    const at = this.change?.at
    if (at === undefined || this.busy) return
    this.busy = true
    this.error = ''
    this.paint()
    void this.send(at, pressed)
  }

  private async send(at: string, pressed: HTMLButtonElement): Promise<void> {
    let error = ''
    try { await (pressed === this.backB ? this.p.restore(at) : this.p.seen(at)) } catch (e) { error = e instanceof Error ? e.message : String(e) }
    const focus = document.activeElement
    // Unless she took the keyboard somewhere else meanwhile.
    const mine = !this.writing && (!focus || focus === document.body || !focus.isConnected || this.element.contains(focus))
    this.p.redraw(() => {
      this.busy = false
      if (error === '') this.settled = at
      else this.error = error
      this.paint()
      if (!mine) return undefined
      return error === '' ? 'title' : !this.foot.hidden ? (pressed.hidden ? this.seenB : pressed) : this.see
    })
  }

  // ---- drawing ----------------------------------------------------------------------------------

  private paint(): void {
    const c = this.change
    this.element.hidden = !this.shown
    this.top.hidden = this.why.hidden = this.see.hidden = c === undefined
    if (c) this.paintSaid(c)
    this.paintWhy(c)
    this.see.textContent = this.open ? VISION_CHANGE.hide : VISION_CHANGE.show
    this.see.setAttribute('aria-expanded', String(this.open))
    const told = this.diff()?.told.join(' ') ?? ''
    if (this.told.textContent !== told) this.told.textContent = told
    this.told.hidden = told === ''
    if (this.wrong.textContent !== this.error) this.wrong.textContent = this.error
    this.wrong.hidden = this.error === ''
    this.foot.hidden = this.closed && c !== undefined
    this.backB.hidden = c === undefined
    this.seenB.disabled = this.backB.disabled = this.busy
  }

  private paintSaid(c: VisionChange): void {
    const who = this.p.who(c.by, this.who)
    const when = whenText(c.at, this.p.now())
    const sig = JSON.stringify([c.by, this.who, who.key, this.did, when])
    if (sig === this.saidSig) return
    this.saidSig = sig
    this.said.replaceChildren(who.build(), ` ${this.did} `, make('span', 'is-vc-d', when))
  }

  /** The reason whole, in three lines with "mais". A new change starts folded again. */
  private paintWhy(c: VisionChange | undefined): void {
    const key = c ? `vision-why:${c.at}` : ''
    if (key === this.whyKey && this.whyText === (c?.why ?? '')) return
    if (this.whyKey !== '') this.p.long.release(this.whyKey)
    this.whyKey = key
    this.whyText = c?.why ?? ''
    this.why.replaceChildren(...(c ? this.p.long.make(key, c.why, 'is-vrt', 0) : []))
  }

  /** What changed, while she has the before open. */
  private diff(): VisionDiff | undefined {
    const before = this.open ? this.change?.before : undefined
    if (before === undefined) return undefined
    if (this.compared?.before !== before || this.compared.now !== this.vision) this.compared = { before, now: this.vision, diff: visionDiff(before, this.vision) }
    return this.compared.diff
  }

  /** Puts the before in the reading, or takes it out. True in each when there is something of before to show there. */
  mark(r: Reading): { phrase: boolean; list: boolean } {
    const d = this.diff()
    const phrase = d?.phrase
    this.put(r.phrase, phrase === undefined ? '' : `w${phrase}`, () => wasOf(phrase!))
    for (const t of r.topics) {
      const m = d?.topics.get(t.id)
      if (!m) this.put(t.text, '', () => t.text)
      else if ('was' in m) this.put(t.text, `w${m.was}`, () => wasOf(m.was))
      else this.put(t.text, 'n', () => make('span', 'is-vw-n', ' ', make('span', 'is-vtag', VISION_CHANGE.added)))
    }
    const gone = d?.gone ?? []
    const sig = gone.length === 0 ? '' : JSON.stringify(gone)
    if (sig !== this.out.sig || this.out.rows.some((x) => !r.list.contains(x))) {
      for (const x of this.out.rows) x.remove()
      this.out = { sig, rows: gone.map((t) => this.goneRow(t.text)) }
      r.list.append(...this.out.rows)
    }
    return { phrase: phrase !== undefined, list: gone.length > 0 }
  }

  private goneRow(text: string): HTMLElement {
    const n = make('span', 'is-vn no', '–')
    n.setAttribute('aria-hidden', 'true')
    return make('li', 'is-vli is-vg', n, make('span', 'is-vx', make('s', '', text)), make('span', 'is-vg-w', VISION_CHANGE.gone))
  }

  /** One mark at the end of an element's text; the text painted again takes it out, and it comes back. */
  private put(host: HTMLElement, sig: string, build: () => HTMLElement): void {
    const m = this.marks.get(host)
    if (sig === '' ? m === undefined : m?.sig === sig && host.contains(m.node)) return
    m?.node.remove()
    if (sig === '') { this.marks.delete(host); return }
    const node = build()
    host.append(node)
    this.marks.set(host, { sig, node })
  }
}
