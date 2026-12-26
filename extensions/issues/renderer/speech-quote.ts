// `#12`, `issue#12` and an issue or item link in a text to read (a channel's speech, the corner card, ui.links.linkify), drawn as the card
// of the drawing (issue title / part, the words, the CURRENT state) (the core's `ui.links.provideBits`, app/renderer/link-bits.ts). Cost follows what is seen:
//  - a quote asks the daemon only once its slot is in view (`env.watch`): a speech scrolled away, or a channel view hidden, reads nothing;
//  - the reading is kept per issue (`cache`), shared by every quote of it, and dropped on the issue's own event; the quotes in view
//    then read again, the ones out of view only mark "stale" and pay when they come back;
//  - there is no polling: the only subscription is the daemon's events, taken with the first quote and given back with the last;
//  - a link to a question alone in its line is the citation of that question: while it is open the person resolves it right there, and
//    once resolved it says with what (the issue's event redraws it, whoever resolved it);
//  - a `#12` is plain text until its issue is read, and stays so when there is none (it may be anything else with a number): no mark,
//    no repaint; the same key as `issue#12`, so it shares the reading, the bound and the event of an issue born later;
//  - a slot that left the page (`env.live` says no) is let go the next time something touches it.
import type { LinkBitProvider } from '../../../app/renderer/link-bits.ts'
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { IssueDocument, Summary } from '../schema.ts'
import type { PlanState } from '../schema.ts'
import listChecks from '@phosphor-icons/core/assets/regular/list-checks.svg'
import { issueNo, issueTitled } from '../words.ts'
import { own, STATE_ICON } from './marks.ts'
import { cardView, findIssueTokens, itemFacts, QUOTE_TEXT, quoteRef, type CardView, type QuoteRef } from './quote-rules.ts'

/** The part of the client the quotes read. */
export interface QuoteClient {
  /** One reading of an issue by number or id, kept nowhere (the quotes cache it themselves). */
  read(ref: string | number): Promise<IssueDocument>
  /** The issues that share a number, when `read` refused it as `ambiguous`. */
  sameNumber(number: number): Promise<readonly Summary[]>
  onSeen(listener: (id: string, summary: Summary | undefined) => void): IDisposable
  /** The issue's activity, newest first (one page): where an item taken out left its words. */
  activity(issue: string): Promise<ReadonlyArray<{ act: string; item?: string; text: string }>>
  /** Resolves a question as the person; rejects with the reason in words. */
  resolve(issue: string, item: string, answer: string | undefined): Promise<unknown>
}

/** The page under the quotes (a fake in the tests). */
export interface QuoteEnv {
  make(tag: 'span' | 'button'): HTMLElement
  /** Tells `cb(true|false)` as the element comes into view and goes out of it; the handle stops it. */
  watch(el: HTMLElement, cb: (visible: boolean) => void): IDisposable
  /** Whether the element is still in the page. */
  live(el: HTMLElement): boolean
  /** A card's icon: `flag`, `list-checks`, a plan state, or an icon name (a file's). */
  icon(name: string): Node
}

/** What the quotes of the issues ask of the page besides. */
export interface SpeechEnv extends QuoteEnv {
  /** Whether the element is all there is in its line. */
  alone(el: HTMLElement): boolean
  /** The mark of a question resolved, or that is about to be. */
  check(): Node
}

export interface QuoteHost {
  /** Opens (or brings forward) the issue's tab at the item, unfolding the way to it. */
  open(issue: string, item: string | undefined): void
  /** What the person left written in the question's answer field in the issue's tab: the answer, when she resolves it here. */
  draft(issue: string, item: string): string | undefined
  /** Several issues have the number: the person picks which one opens. */
  which(number: number, issues: readonly Summary[]): void
  /** A passing notice. */
  say(text: string): void
}

interface Entry {
  doc?: IssueDocument
  /** The number is of several issues: these. */
  many?: readonly Summary[]
  /** The daemon said there is no such issue. */
  missing?: true
  reading?: Promise<void>
  /** An event came while the reading was out: it may predate it. */
  dirty?: true
  /** The words of the items taken out, from the activity: read once per issue, only when a card finds its item gone with no words of its own. */
  removed?: ReadonlyMap<string, string>
  removing?: true
}

/** The words a removal's line carries: `removeu "<words>" de <part>` (daemon item-rules.ts / plan-rules.ts). */
const REMOVED_LINE = /^removeu "(.*)" d[eo] /s

/** Item id → its words when it was taken out: the newest removal of each (the lines come newest first). */
export function removedWords(lines: ReadonlyArray<{ act: string; item?: string; text: string }>): Map<string, string> {
  const out = new Map<string, string>()
  for (const l of lines) {
    if (l.act !== 'remove' || l.item === undefined || out.has(l.item)) continue
    const m = REMOVED_LINE.exec(l.text)
    if (m) out.set(l.item, m[1]!)
  }
  return out
}

const known = (e: Entry): boolean => e.doc !== undefined || e.many !== undefined || e.missing === true

interface Bit {
  readonly slot: HTMLElement
  readonly token: string
  readonly ref: QuoteRef
  visible: boolean
  /** What is drawn is not the cache's now (nothing yet, or an event dropped it while out of view). */
  stale: boolean
  watcher?: IDisposable
  /** The item's words as the card last showed them: an item taken out of the issue keeps them. */
  words?: string
}

/** The most readings kept (the oldest goes first; its quotes read again when next seen). */
export const MOST_QUOTED = 64

const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code

export class SpeechQuotes implements LinkBitProvider {
  private readonly client: QuoteClient
  private readonly env: SpeechEnv
  private readonly host: QuoteHost
  private readonly cache = new Map<string, Entry>()
  /** Issue id → the keys of the cache that hold it (`i_x` and `#12` both). */
  private readonly keysOf = new Map<string, Set<string>>()
  private readonly bits = new Map<string, Set<Bit>>()
  private sub: IDisposable | undefined
  private disposed = false

  constructor(client: QuoteClient, env: SpeechEnv, host: QuoteHost) {
    this.client = client
    this.env = env
    this.host = host
  }

  /** How many quotes are alive and how many readings are kept (for tests). */
  get alive(): number { let n = 0; for (const s of this.bits.values()) n += s.size; return n }
  get cached(): number { return this.cache.size }
  get listening(): boolean { return this.sub !== undefined }

  dispose(): void {
    this.disposed = true
    this.sub?.dispose()
    this.sub = undefined
    for (const set of this.bits.values()) for (const b of set) b.watcher?.dispose()
    this.bits.clear()
    this.cache.clear()
    this.keysOf.clear()
  }

  // ---- the channels' hook ------------------------------------------------------------------

  find(text: string): ReadonlyArray<{ start: number; end: number }> { return findIssueTokens(text) }

  draw(token: string, slot: HTMLElement): boolean {
    const ref = quoteRef(token)
    if (!ref || this.disposed) return false
    const bit: Bit = { slot, token, ref, visible: false, stale: true }
    slot.className = 'is-quote'
    this.paintPlain(bit)
    let set = this.bits.get(ref.key)
    if (!set) this.bits.set(ref.key, (set = new Set()))
    set.add(bit)
    this.sub ??= this.client.onSeen((id, summary) => { this.seen(id, summary) })
    bit.watcher = this.env.watch(slot, (visible) => { this.moved(bit, visible) })
    return true
  }

  // ---- seeing and reading ------------------------------------------------------------------

  private moved(bit: Bit, visible: boolean): void {
    if (!this.env.live(bit.slot)) { this.drop(bit); return }
    bit.visible = visible
    if (visible && bit.stale) this.resolve(bit)
  }

  private drop(bit: Bit): void {
    bit.watcher?.dispose()
    const set = this.bits.get(bit.ref.key)
    set?.delete(bit)
    if (set?.size === 0) this.bits.delete(bit.ref.key)
    if (this.bits.size === 0) { this.sub?.dispose(); this.sub = undefined }
  }

  /** The reading is in the cache: draw it; else read it (once per issue) and draw every quote of it that is in view. */
  private resolve(bit: Bit): void {
    const entry = this.cache.get(bit.ref.key)
    if (entry && known(entry)) { this.paint(bit, entry); return }
    void this.load(bit.ref)
  }

  private load(ref: QuoteRef): Promise<void> {
    let entry = this.cache.get(ref.key)
    if (!entry) { this.cache.set(ref.key, (entry = {})); this.trim(ref.key) }
    if (entry.reading) return entry.reading
    const mine = entry
    const read = async (): Promise<IssueDocument | readonly Summary[]> => {
      try { return await this.client.read(ref.ref) } catch (e) {
        if (codeOf(e) !== 'ambiguous' || typeof ref.ref !== 'number') throw e
        const many = await this.client.sameNumber(ref.ref)
        // Fewer than two: one of them left between the two readings; the next look reads again.
        if (many.length < 2) throw e
        return many
      }
    }
    mine.reading = read().then(
      (got) => {
        if (this.cache.get(ref.key) !== mine) return
        if ('summary' in got) mine.doc = got
        else mine.many = got
        for (const s of 'summary' in got ? [got.summary] : got) this.index(s, ref.key)
      },
      (e: unknown) => {
        if (this.cache.get(ref.key) !== mine) return
        if (codeOf(e) === 'no-issue') { mine.missing = true; return }
        // Offline or broken: nothing is kept, so the next time it is in view it asks again; the text stays a plain link.
        this.cache.delete(ref.key)
      },
    ).then(() => {
      mine.reading = undefined
      if (this.disposed || this.cache.get(ref.key) !== mine) { this.repaint(ref.key); return }
      if (mine.dirty) { mine.dirty = undefined; mine.doc = undefined; mine.many = undefined; mine.missing = undefined; void this.load(ref); return }
      this.repaint(ref.key)
    })
    return mine.reading
  }

  /** Keeps the cache to MOST_QUOTED: the oldest reading that is not out goes, and its quotes wait to be seen again. */
  private trim(keep: string): void {
    for (const [key, e] of this.cache) {
      if (this.cache.size <= MOST_QUOTED) return
      if (key === keep || e.reading) continue
      this.cache.delete(key)
      for (const b of this.bits.get(key) ?? []) b.stale = true
    }
  }

  private index(s: Summary, key: string): void {
    for (const k of new Set([key, s.id, ...(s.number > 0 ? [`#${s.number}`] : [])])) {
      let set = this.keysOf.get(s.id)
      if (!set) this.keysOf.set(s.id, (set = new Set()))
      set.add(k)
    }
  }

  /** The reading of this key changed: draw the quotes in view; the others wait. */
  private repaint(key: string): void {
    const entry = this.cache.get(key)
    for (const bit of [...(this.bits.get(key) ?? [])]) {
      if (!this.env.live(bit.slot)) { this.drop(bit); continue }
      if (!bit.visible) { bit.stale = true; continue }
      if (entry && known(entry)) this.paint(bit, entry)
      else this.paintPlain(bit)
    }
  }

  // ---- the daemon's events -----------------------------------------------------------------

  private seen(id: string, summary: Summary | undefined): void {
    const keys = new Set(this.keysOf.get(id))
    // An issue that was "not found" may have been born; a reading still out may predate the event.
    if (summary && summary.number > 0) keys.add(`#${summary.number}`)
    keys.add(id)
    for (const key of keys) {
      const entry = this.cache.get(key)
      if (!entry) continue
      if (entry.reading) { entry.dirty = true; continue }
      this.cache.delete(key)
      for (const bit of [...(this.bits.get(key) ?? [])]) {
        if (!this.env.live(bit.slot)) { this.drop(bit); continue }
        bit.stale = true
        if (bit.visible) this.resolve(bit)
      }
    }
    this.keysOf.delete(id)
  }

  // ---- drawing -----------------------------------------------------------------------------

  private paint(bit: Bit, entry: Entry): void {
    bit.stale = false
    const { item } = bit.ref
    if (entry.many) { this.paintMany(bit, entry.many); return }
    if (!entry.doc) { this.paintMissing(bit); return }
    const gone = item !== undefined && bit.words === undefined && itemFacts(entry.doc, item) === undefined
    // A card drawn fresh has no words of its own: the activity says what the item was, read once for the issue.
    if (gone && !entry.removed) { this.readRemoved(bit.ref.key, entry); bit.stale = true; return }
    const view = cardView(entry.doc, item, bit.words ?? (gone ? entry.removed?.get(item!) : undefined))
    if (!view) { this.paintMissing(bit); return }
    if (!view.gone && item !== undefined) bit.words = view.tip
    this.paintCard(bit, view, entry.doc, item)
  }

  /** Reads the issue's activity once for the entry; its quotes in view are drawn when it comes (no words found: "Item retirado"). */
  private readRemoved(key: string, entry: Entry): void {
    if (entry.removing || !entry.doc) return
    entry.removing = true
    void this.client.activity(entry.doc.summary.id).then(removedWords, () => new Map<string, string>()).then((words) => {
      entry.removing = undefined
      if (this.disposed || this.cache.get(key) !== entry) return
      entry.removed = words
      this.repaint(key)
    })
  }

  /** The number of several issues: one button that asks which. */
  private paintMany(bit: Bit, many: readonly Summary[]): void {
    const number = many[0]!.number
    const b = this.env.make('button') as HTMLButtonElement
    b.type = 'button'
    b.className = 'is-cite'
    b.title = `${many.map((s) => issueTitled(s)).join('\n')}\n${QUOTE_TEXT.which}`
    b.append(this.env.icon('flag'), this.span('is-cit-no', issueNo(number)), this.span('is-cite-ti', QUOTE_TEXT.many(many.length)))
    b.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); this.host.which(number, many) })
    bit.slot.dataset.state = 'many'
    bit.slot.replaceChildren(b)
  }

  private span(cls: string, ...kids: Array<Node | string>): HTMLElement { return span(this.env, cls, ...kids) }

  private paintCard(bit: Bit, view: CardView, doc: IssueDocument, item: string | undefined): void {
    const issue = doc.summary.id
    const b = citeButton(this.env, view, issue, item, () => { this.host.open(issue, item) })
    bit.slot.dataset.state = view.gone ? 'gone' : 'found'
    const acts = item !== undefined && !view.gone && bit.ref.fromLink && this.env.alone(bit.slot) ? this.questionActs(doc, item) : undefined
    bit.slot.replaceChildren(...(acts ? [b, acts] : [b]))
  }

  /** Under the citation of a question: the act that resolves it while it is open, else with what it was resolved. Undefined: not a question. */
  private questionActs(doc: IssueDocument, item: string): HTMLElement | undefined {
    const q = doc.questions.find((x) => x.id === item)
    if (!q) return undefined
    const issue = doc.summary.id
    const line = this.env.make('span')
    line.className = 'is-quote-acts'
    const e = this.env.make(q.state === 'open' ? 'button' : 'span')
    const word = this.env.make('span')
    word.textContent = q.state === 'open' ? QUOTE_TEXT.resolve : QUOTE_TEXT.resolved(q.answer)
    e.append(this.env.check(), word)
    e.className = q.state === 'open' ? 'is-quote-do' : 'is-quote-done'
    if (q.state === 'open') {
      const b = e as HTMLButtonElement
      b.type = 'button'
      b.addEventListener('click', (ev) => {
        ev.stopPropagation(); ev.preventDefault()
        if (b.disabled) return
        b.disabled = true
        // The issue's event draws it resolved; a refusal gives the button back.
        this.client.resolve(issue, item, this.host.draft(issue, item)).catch((err: unknown) => {
          b.disabled = false
          this.host.say(err instanceof Error ? err.message : String(err))
        })
      })
    }
    line.append(e)
    return line
  }

  /** The issue does not exist (any more): a quiet card that opens nothing. A bare `#12` stays plain text. */
  private paintMissing(bit: Bit): void {
    if (bit.ref.bare) { this.paintPlain(bit); return }
    bit.slot.dataset.state = 'missing'
    bit.slot.replaceChildren(this.span('is-cit is-cit-gone', this.span('is-cit-q', QUOTE_TEXT.issueGone)))
  }

  /** Before the reading (or when it could not be made): the token as a plain link. */
  private paintPlain(bit: Bit): void {
    if (bit.ref.bare) {
      if (bit.slot.dataset.state !== 'plain') bit.slot.replaceChildren(bit.token)
      bit.slot.dataset.state = 'plain'
      return
    }
    bit.slot.dataset.state = 'plain'
    const issue = typeof bit.ref.ref === 'string' ? bit.ref.ref : undefined
    bit.slot.replaceChildren(this.plain(bit, bit.ref.fromLink ? issue : undefined))
  }

  private plain(bit: Bit, issue: string | undefined): HTMLElement {
    if (issue === undefined) { const s = this.env.make('span'); s.className = 'is-quote-plain'; s.textContent = bit.token; return s }
    const b = this.env.make('button')
    b.className = 'is-quote-btn is-quote-plain'
    b.textContent = bit.token
    b.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); this.host.open(issue, bit.ref.item) })
    return b
  }
}

type CardEnv = Pick<QuoteEnv, 'make' | 'icon'>

function span(env: CardEnv, cls: string, ...kids: Array<Node | string>): HTMLElement {
  const s = env.make('span')
  s.className = cls
  s.append(...kids)
  return s
}

/** The state of now: its icon (when it has one) and its word, coloured by its tone. */
function stateOf(env: CardEnv, view: CardView): HTMLElement {
  const s = span(env, 'is-cit-st', ...(view.icon ? [env.icon(view.icon)] : []), view.state)
  if (view.tone) s.dataset.tone = view.tone
  return s
}

/**
 * The drawing's card, one button that opens the issue at the point: the issue's title and the part on top, the words in bold, the state
 * at the right. The issue itself is the short form: flag, title and its moment.
 */
export function citeButton(env: CardEnv, view: CardView, issue: string, item: string | undefined, open: () => void): HTMLElement {
  const b = env.make('button') as HTMLButtonElement
  b.type = 'button'
  b.title = `${view.tip}\n${QUOTE_TEXT.open(view.head)}`
  b.dataset.issue = issue
  if (item) b.dataset.item = item
  if (view.kind === 'issue') {
    b.className = 'is-cite'
    b.append(env.icon('flag'), span(env, 'is-cit-no', view.no), span(env, 'is-cite-ti', view.text), stateOf(env, view))
  } else {
    b.className = view.gone ? 'is-cit is-cit-old' : 'is-cit'
    b.append(
      span(env, 'is-cit-src', env.icon('flag'), span(env, 'is-cit-no', view.no), span(env, 'is-cit-ti', view.title), span(env, 'is-cit-pt', view.part)),
      span(env, 'is-cit-q', view.text),
      stateOf(env, view),
    )
  }
  b.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); open() })
  return b
}

/** The line of an element ends at this neighbour: there is none, it is a break, or its text has nothing more in the line. */
const ends = (n: Node | null, blank: RegExp): boolean => n === null || n.nodeName === 'BR' || (n.nodeType === Node.TEXT_NODE && blank.test(n.textContent ?? ''))

/** The real page: elements of the document, visibility by IntersectionObserver (one observer for every quote). */
export function pageEnv(): SpeechEnv {
  const watchers = new Map<Element, (visible: boolean) => void>()
  let io: IntersectionObserver | undefined
  const observer = (): IntersectionObserver => (io ??= new IntersectionObserver((entries) => {
    for (const e of entries) watchers.get(e.target)?.(e.isIntersecting)
  }))
  return {
    make: (tag) => document.createElement(tag),
    watch: (el, cb) => {
      watchers.set(el, cb)
      observer().observe(el)
      return { dispose: () => { watchers.delete(el); io?.unobserve(el) } }
    },
    live: (el) => el.isConnected,
    alone: (el) => ends(el.previousSibling, /(^|\n)\s*$/) && ends(el.nextSibling, /^\s*(\n|$)/),
    check: () => icon('check'),
    icon: (name) => (name in STATE_ICON ? STATE_ICON[name as PlanState]() : name === 'list-checks' ? own(listChecks) : icon(name as IconName)),
  }
}
