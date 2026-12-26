// An answer too long for its row: folded to three lines (line-clamp, in the CSS) with "ver tudo" / "ver menos" under it. The text stays
// text: links and selection work, and only the button folds. Which answer gets a block of its own is told by its words
// (view-rules.ts, `isLongAnswer`); whether three lines hold it depends on the width, and the one ResizeObserver says it when the row
// enters the page or the width changes: the layout is already made then, and every reading comes before the first writing.
type Part = { text: HTMLElement; more: HTMLButtonElement; /** Folded, it shows this passage and not its first lines. */ passage?: { folded: string; whole: string } }

export class LongAnswers {
  private readonly linkify: (text: string) => Node
  private readonly parts = new Map<string, Part>()
  /** The answers the person opened, by item: a row redone stays as she left it. */
  private readonly opened = new Set<string>()
  private observer: ResizeObserver | undefined

  private readonly words: { more: string; less: string }

  constructor(linkify: (text: string) => Node, words = { more: 'ver tudo', less: 'ver menos' }) { this.linkify = linkify; this.words = words }

  isOpen(id: string): boolean { return this.opened.has(id) }

  /** The block of the item's answer and its button, in the place of the ones it had. `folded`: the passage shown while folded. */
  make(id: string, answer: string, className: string, tab: number, folded?: string): HTMLElement[] {
    this.release(id)
    const text = document.createElement('b')
    text.className = `${className} is-cl`
    if (folded === undefined) text.append(this.linkify(answer))
    const more = document.createElement('button')
    more.type = 'button'
    more.className = 'is-vt'
    more.dataset.more = id
    more.tabIndex = tab
    const part: Part = { text, more, ...(folded === undefined ? {} : { passage: { folded, whole: answer } }) }
    this.parts.set(id, part)
    this.draw(id, part)
    // A passage always leaves something out: its button needs no measuring.
    if (folded === undefined && typeof ResizeObserver !== 'undefined') {
      more.hidden = !this.opened.has(id)
      this.observer ??= new ResizeObserver((entries) => { this.measured(entries.map((e) => e.target)) })
      this.observer.observe(text)
    }
    return [text, more]
  }

  toggle(id: string): void {
    const part = this.parts.get(id)
    if (!part) return
    if (!this.opened.delete(id)) this.opened.add(id)
    this.draw(id, part)
  }

  tab(id: string, tab: number): void { const p = this.parts.get(id); if (p) p.more.tabIndex = tab }

  release(id: string): void {
    const p = this.parts.get(id)
    if (!p) return
    this.observer?.unobserve(p.text)
    this.parts.delete(id)
  }

  dispose(): void {
    this.observer?.disconnect()
    this.parts.clear()
  }

  private draw(id: string, { text, more, passage }: Part): void {
    const open = this.opened.has(id)
    if (passage) text.replaceChildren(this.linkify(open ? passage.whole : passage.folded))
    text.classList.toggle('all', open)
    more.textContent = open ? this.words.less : this.words.more
    more.setAttribute('aria-expanded', String(open))
  }

  /** An open one keeps its button (it is the way back); one out of sight has no height and waits. */
  private measured(targets: readonly Element[]): void {
    const seen = new Set(targets)
    const read = [...this.parts].filter(([id, p]) => seen.has(p.text) && !this.opened.has(id)).map(([, p]) => ({ more: p.more, shown: p.text.clientHeight, whole: p.text.scrollHeight }))
    for (const r of read) if (r.shown > 0) r.more.hidden = r.whole <= r.shown + 1
  }
}
