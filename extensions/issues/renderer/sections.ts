// The sections of the tab, in reading: the vision (vision-section.ts), precisa de você, entregáveis, plano, seus. Each item is one row,
// made once and updated in place by the ids an event names; a row never leaves the page for a change of its own text, so the focus, the scroll and the
// folds stay where they were. The plan is the accordion of plan-view.ts, mounted in the plan's body.
//
// Every section, group, item and passlist folds (fold-rules.ts says what, under which key and how it stands by itself). The arrows that walk
// the lines are not here: every line carries `data-line`, and whoever listens at the root finds them in the order of the page.
//
// Seam for the gestures (4b): every row says which item it is (`data-id`), the list has ONE listener per event type (click,
// contextmenu, keydown) that finds the row by `closest`, and `fillRow` is the single place that decides what a row holds. A
// gesture adds its text link or its sign there and its case to `onClick`; nothing else here changes.
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import type { LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import { fileIcon } from '../../../app/shared/quick-open.ts'
import { placeBlock } from './blocks.ts'
import { attachGesture, attachTip, isField } from './block-rules.ts'
import type { ItemStrips } from './item-strip.ts'
import { markVars, newsBadge, newsRing, packageMark } from './marks.ts'
import type { PlanView } from '../plan-walk.ts'
import type { IssueDocument } from '../schema.ts'
import type { PlanAccordion, PlanRowHook } from './plan-view.ts'
import { LongAnswers } from './long-answer.ts'
import { allButton, paintAll, type Foldable } from './fold-parts.ts'
import { byKey, foldTree, groupKey, holdKey, isShut, itemKey, passKey, sectionKey, setAll, type FoldLine, type SectionFolds } from './fold-rules.ts'
import { LineHead, lineNodes } from './line-head.ts'
import { HoldBlocks, type HoldPort } from './hold-blocks.ts'
import { answeredRow, endOf, heldRow, isLongAnswer, rowOf, SECTION_TITLE, shutLine, suggestionText, withHeld, type GroupView, type EmptyView, type HeldView, type LayoutView, type PasslistView, type CheckMark, type LinePart, type RowView, type SectionKey, type SectionView } from './view-rules.ts'
import type { VisionSection } from './vision-section.ts'
import { isTopicId } from '../rules.ts'
import { visionOf, type ServesView } from './vision-view-rules.ts'
import { OUTSIDE_VISION } from '../words.ts'
import { countNews, flashArrivals, newsMoves, newsWord, sameNews } from './news-rules.ts'

const NO_NEWS: ReadonlySet<string> = new Set()
/** A row of these sections: not the plan's ("p…") and not a file ("file:…"). */
const ownRow = (id: string): boolean => id[0] !== 'p' && !id.startsWith('file:')

/** What the sections ask of the plan's accordion. */
export type PlanLike = Pick<PlanAccordion, 'update' | 'reveal' | 'setVisible' | 'dispose'> & { shown?(): readonly string[]; focus?(id: string): void } & Partial<Foldable>

export type { SectionFolds }

/** What the gestures (acts.ts) add to the list: the row's own parts, the clicks and keys they take, the rows they keep in the page. */
export interface RowActs {
  /** The row's own parts (text links, note, open field, the box of what is yours), made or updated in place. `tab`: the Tab stop it has now. */
  mount(el: HTMLElement, view: RowView, strip: HTMLElement, tab: number): void
  tabStop(el: HTMLElement, tab: number): void
  /** A click that is not the list's own; true when it was taken. */
  click(e: Event): boolean
  /** A key; true when taken (the field's Enter and Esc, the menu key). */
  key(e: KeyboardEvent): boolean
  /** Typing in a field. */
  input(e: Event): void
  /** An open field or a note keeps its row in the page, even in a folded group. */
  pinned(id: string): boolean
  /** The row leaves by an act of hers: one that runs, or one whose event was still to come (said once). */
  takenByHer?(id: string): boolean
  /** The resolved questions that stay among the open ones because the person is still writing on them, by id. */
  held?(): ReadonlyMap<string, HeldView>
  /** The new-item field is open: the section `yours` exists for it. */
  adding(): boolean
  /** What closes a section's body (the new-item field of `yours`). */
  tail(section: SectionKey): HTMLElement | undefined
  /** The `+` of the head of `yours`: opens the new-item field. */
  add(): void
  /** The form of the newborn screen (what she wants, who runs it) as the view says, made once and kept; undefined when the view holds no gesture. */
  born?(view: EmptyView | undefined): HTMLElement | undefined
}

/** What the gestures ask of the list. */
export interface SectionsPort {
  /** Redoes the row's own parts only. */
  refresh(id: string): void
  /** Draws the list again (rows already made are not redone). */
  relayout(): void
  /** Focuses the row (the page moves only when it is out of sight, and the least it can); false when it is not in the page. */
  focusRow(id: string): boolean
  /** The other rows by how near they are to `from`: the ones after it, then the ones before it, from the nearest. Asked BEFORE an act: the act takes the row out of its place. */
  neighbours(from: string): readonly string[]
  /** Focuses the first of these still in the page; with `waiting`, first one that waits for the person. */
  focusNear(ids: readonly string[], waiting: boolean): boolean
  /** The keyboard is nobody else's: it is nowhere, on the tab itself or in this row. */
  mayFocus(id: string): boolean
  rowEl(id: string): HTMLElement | undefined
  /** Opens the line of an item she folded, and whatever is folded around it ('' : the section of her tasks); true when something opened. */
  unfold(id: string): boolean
}

export interface SectionsOptions {
  root: HTMLElement
  /** What scrolls the list: what is in sight in it stays where it is while the list is drawn again. */
  scroller: HTMLElement
  acts?: RowActs
  /** Where the focus goes when the row that held it left the page and no row can take it. */
  focusFallback?(): void
  /** The app's `ui.links.linkify`. */
  linkify(text: string): Node
  /** The signs at the end of every row: discuss it, copy its link, and what the person pinned. */
  strips: ItemStrips
  /** The vision, on top of the sections: drawn with them, so the page is held through its changes too. */
  vision?: VisionSection
  /** What the blocks of "O que impede" ask of the tab; absent, the section is not drawn. */
  holds?: HoldPort
  /** Right click on a row, at page coordinates. */
  onMenu(id: string, at: { x: number; y: number }): void
  /** An agent's whole identity, leading to its tab; `key` changes when the badge must be redrawn. Absent: the name alone. */
  who?(id: string, name: string): { key: string; build(): HTMLElement }
  /** Draws the plan in the body it is given. */
  mountPlan(root: HTMLElement): PlanLike
  folds?: SectionFolds
  onFolds?(folds: SectionFolds): void
  /** A section was folded or unfolded and is drawn: what is on show now may be seen. */
  onShown?(): void
  visible?: boolean
  /** The items whose block is being written: their rows stay in the page, even in a folded group. */
  writing?(): readonly string[]
  /** A row was made or redone: whoever adds a sign or a block to it does it here (the row's own parts of acts.ts stay where they are). */
  onRow?(row: PlanRowHook): void
  /** Opens the reading of an item's markdown block: a line that holds nothing else folds and opens with it. Absent: such a line does not fold. */
  showBlock?(id: string): void
  /** The buttons that fold a whole section were painted: whatever folds the whole issue follows. */
  onFoldable?(): void
  /** The file of a waiting delivery, opened as its attachment row opens it (`how`: the gesture's); absent, the row shows no file. `mac`: Cmd is the link key. */
  file?: { mac: boolean; open(name: string, how: LinkHow): void }
  /** The sections that are not the list's (the workflow, the attachments, `.is-fs`), in order: on a wide tab they go to the second column,
   *  under "Suas tarefas"; on a narrow one, after it. Their own clicks, keys and focus stay theirs. */
  side?(): readonly (HTMLElement | undefined)[]
}

interface Row { el: HTMLElement; head: LineHead; strip: HTMLElement; sig: string; /** How it stands folded; undefined: it does not fold, or is new. */ shut?: boolean | undefined; pass?: { el: HTMLElement; head: HTMLElement; shut?: boolean } | undefined; view?: RowView; held?: HeldView; /** It is drawn in "O que impede". */ inHold?: boolean }
interface Sec { key: SectionKey; el: HTMLElement; body: HTMLElement; bar: HTMLElement; head: HTMLButtonElement; plus?: HTMLButtonElement; aside?: HTMLElement; all: HTMLButtonElement; /** What the folded section still says. */ line: HTMLButtonElement; lineSig: string; headSig: string; plan?: PlanLike }

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const btn = (className: string, label: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label', label)
  return b
}

/** The file a delivery points to, as a button: its kind's icon and its name; the tip says the gestures, as an attachment's does. */
function fileButton(name: string, mac: boolean): HTMLButtonElement {
  const b = make('button', 'is-df', icon(fileIcon(name) as IconName), make('span', 'is-df-n', name))
  b.type = 'button'
  b.tabIndex = -1
  b.dataset.file = name
  b.title = attachTip(name, '', mac)
  return b
}

/** The summary's words; "N impedido(s)" is said in its own colour. */
function summaryText(text: string): HTMLElement {
  const out = make('span', 'is-sum-t')
  const found = /\d+ impedidos?/.exec(text)
  if (!found) { out.textContent = text; return out }
  out.append(text.slice(0, found.index), make('span', 'is-bl', found[0]), text.slice(found.index + found[0].length))
  return out
}

/** The milestones as a bar, as the plan's own head draws one. */
function progress(c: { done: number; doing: number; blocked: number; all: number }): HTMLElement {
  const bar = make('span', 'pa-bar')
  for (const s of ['done', 'doing', 'blocked'] as const) {
    if (c[s] === 0) continue
    const part = make('i', s)
    part.style.width = `${(c[s] / c.all) * 100}%`
    bar.append(part)
  }
  return bar
}

/** What a screen reader hears before a check: its mark is only drawn. */
const MARK_SAYS: Record<CheckMark, string> = { pass: 'Passada: ', wait: 'Falta passar: ', none: '' }

/**
 * The passlist: how many passed, then one line per check. The marks are drawn by the CSS and are no control: it is the agent who passes
 * a check. Its head folds it (`paintPass`).
 */
function passlistPart(id: string, v: PasslistView, linkify: (text: string) => Node): { el: HTMLElement; head: HTMLElement } {
  const full = v.of !== undefined && v.of.passed === v.of.all
  const head = make('button', 'is-dph', make('span', 'is-ic'), 'Passlist ', make('span', full ? 'is-dc full' : 'is-dc', v.count))
  head.type = 'button'
  head.dataset.line = ''
  head.dataset.up = itemKey(id)
  head.dataset.foldItem = passKey(id)
  head.tabIndex = -1
  if (v.of) {
    const bar = make('span', 'is-dbar', ...v.checks.map((_, i) => make('i', i < v.of!.passed ? 'on' : '')))
    bar.setAttribute('aria-hidden', 'true')
    head.append(bar)
  }
  const list = make('ul', 'is-cks', ...v.checks.map((c) => make('li', `is-ck ${c.mark}`, make('span', 'is-ck-t', ...(MARK_SAYS[c.mark] ? [make('span', 'is-vh', MARK_SAYS[c.mark])] : []), linkify(c.text)))))
  return { head, el: make('div', 'is-dp', head, ...(v.hint ? [make('p', 'is-dhint', v.hint)] : []), list) }
}

/** What a deliverable serves, beside its passlist (under it, narrow): each topic leads to its row in the vision; then the rest of its reason. */
function servesLines(v: ServesView, linkify: (text: string) => Node): HTMLElement[] {
  const topics = v.topics.map((t) => {
    const b = btn('is-svb', `Serve ao tópico ${t.n}: ${t.text}`, make('span', 'is-vn sm', t.n), make('span', 'is-sv-t', t.text))
    b.dataset.go = t.id
    b.tabIndex = -1
    return b
  })
  const none = (): HTMLElement => {
    const mark = make('span', 'is-vn sm no', '–')
    mark.setAttribute('aria-hidden', 'true')
    return make('span', 'is-svo', mark, OUTSIDE_VISION)
  }
  return [make('span', 'is-sv', ...(topics.length > 0 ? topics : [none()])), ...(v.reason ? [make('span', 'is-sv-w', linkify(v.reason))] : [])]
}

/** The `data-*` of the nearest element that matches (the row, the fold line, the head). */
const dataOf = (from: HTMLElement, selector: string): DOMStringMap | undefined => (from.closest(selector) as HTMLElement | null)?.dataset

/**
 * Makes the children of `parent` exactly `nodes`, in order, moving only what is out of place. One that goes further down (a delivery that
 * was decided) moves alone: the rows after it are never taken out and put back, which would cost them the keyboard and their frames.
 */
export function place(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const wanted = new Set<Node>(nodes)
  for (const c of [...parent.children]) if (!wanted.has(c)) c.remove()
  nodes.forEach((n, i) => {
    const at = parent.children[i]
    if (at === n) return
    if (at && at.nextElementSibling === n && !at.contains(document.activeElement)) at.remove()
    else parent.insertBefore(n, at ?? null)
  })
}

/** A target inside a side section (`.is-fs`): the workflow's and the attachments' own. */
const inSide = (t: EventTarget | Element | null): boolean => (t as HTMLElement | null)?.closest?.('.is-fs') != null

/** The keyboard is nowhere: what held it was taken out of the page. */
const fallen = (): boolean => !document.activeElement || document.activeElement === document.body || document.activeElement.isConnected === false

/** The vision as the way to an item finds it: its topics are rows of the list, in no group. */
const VISION: SectionView = { key: 'vision', title: SECTION_TITLE.vision, groups: [] }
const NONE: ReadonlyMap<string, HeldView> = new Map()

/** Something in sight and where it was. `st`: the state of its row, which says its group. */
interface Anchor { el: HTMLElement; top: number; st: string | undefined }

/** The first of these (one under the other) that ends below `edge`. */
function firstBelow(els: readonly HTMLElement[], edge: number): number {
  let lo = 0, hi = els.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (els[mid]!.getBoundingClientRect().bottom > edge) hi = mid; else lo = mid + 1 }
  return lo
}

export class Sections implements SectionsPort, Foldable {
  private readonly o: SectionsOptions
  private readonly long: LongAnswers
  private readonly holds: HoldBlocks | undefined
  private readonly rows = new Map<string, Row>()
  private readonly secs = new Map<SectionKey, Sec>()
  private readonly lines = new Map<string, HTMLElement>()
  private folds: SectionFolds
  private visible: boolean
  private news: ReadonlySet<string> = NO_NEWS
  /** The ids that just came into the news while the rows were on show: they flash once (the rule is news-rules `flashArrivals`, the plan's too). */
  private readonly flash = new Set<string>()
  /** The ringed ids that changed again, during one `update`: the plan is told too. */
  private again: ReadonlySet<string> | undefined
  private last: { doc: IssueDocument; layout: LayoutView; walk: PlanView } | undefined
  /** The ids of the rows in the page, in order, and the one the Tab key stops at. */
  private order: string[] = []
  private active: string | undefined
  private hit: string | undefined
  private form: boolean | undefined
  /** What folds in each section but the plan, as the document is now; every line by its key; the line of each item. */
  private tree: ReadonlyMap<SectionKey, FoldLine[]> = new Map()
  private foldable: ReadonlyMap<string, FoldLine> = new Map()
  /** Rows whose only content is their block, opened by the drawing in course. */
  private wantBlock: string[] = []
  private withVision = false
  /** The topics the deliverables were drawn with (`VisionRead.key`). */
  private topics: string | undefined
  /** The attachments the deliverables were drawn with. */
  private files: IssueDocument['attachments']
  private readonly empty = make('p', 'is-empty')
  /** The second column: "Suas tarefas" and then the side sections (`side`). */
  private readonly sideEl = make('div', 'is-side')
  private yoursEl: HTMLElement | undefined
  private disposed = false
  private steadying = false
  /** The part of a pixel the last held drawing could not give back, and the scroll it was left at: the next one pays it, unless the page scrolled. */
  private left = { at: -1, by: 0 }
  private readonly handlers: [string, (e: Event) => void][]

  constructor(options: SectionsOptions) {
    this.o = options
    this.long = new LongAnswers((t) => options.linkify(t))
    this.holds = options.holds && new HoldBlocks({ port: options.holds, strips: options.strips, linkify: (t) => options.linkify(t), ...(options.who ? { who: options.who } : {}) })
    this.folds = options.folds ?? {}
    this.visible = options.visible ?? true
    this.handlers = [
      ['click', (e) => { this.onClick(e) }],
      ['contextmenu', (e) => { this.onContext(e as MouseEvent) }],
      ['keydown', (e) => { this.onKey(e as KeyboardEvent) }],
      ['input', (e) => { this.o.vision?.input(e); this.o.acts?.input(e) }],
      // The middle button on a delivery's file (a click event never comes of it).
      ['auxclick', (e) => { if ((e as MouseEvent).button === 1) this.fileGesture(e as MouseEvent) }],
      ['focusin', (e) => { const id = dataOf(e.target as HTMLElement, '[data-id]')?.id; if (id) this.stopAt(id) }],
      ['animationend', (e) => { const t = e.target as HTMLElement; if (t.classList.contains('hit')) { t.classList.remove('hit'); this.hit = undefined } else if (t.classList.contains('flash')) t.classList.remove('flash') }],
    ]
    // A side section (workflow, attachments) takes its own events: the list does not read them as its rows'.
    this.handlers = this.handlers.map(([type, on]): [string, (e: Event) => void] => [type, (e) => { if (!inSide(e.target)) on(e) }])
    for (const [type, on] of this.handlers) options.root.addEventListener(type, on)
    for (const [name, url] of markVars()) options.root.style.setProperty(name, url)
  }

  /** The folds as they are (what the tab saves). */
  get state(): SectionFolds { return this.folds }

  /** The ids of the items on show, unfolded: the rows of the open sections and groups, and those of the plan's open milestones. */
  shown(): string[] {
    const out = [...this.order]
    for (const sec of this.secs.values()) if (sec.plan?.shown && !sec.body.hidden) out.push(...sec.plan.shown())
    return out
  }

  /** The rows in the page, by id (for the tests and the shell's own checks). */
  rowEl(id: string): HTMLElement | undefined { return this.rows.get(id)?.el }

  /**
   * The document as it is now. `dirty`: the ids an event changed (or `all`, the first time or after a gap). Only their rows are
   * looked at; a deliverable still to be made also follows the plan, whose rows may have moved.
   */
  update(doc: IssueDocument, layout: LayoutView, walk: PlanView, dirty: ReadonlySet<string> | 'all', news: ReadonlySet<string> = this.news, again?: ReadonlySet<string>): void {
    if (this.disposed) return
    if (!sameNews(news, this.news) || (again?.size ?? 0) > 0) {
      // The rows of the sections other than the plan (the plan has its own) and not the files; an id that left the news is drawn again to lose its ring.
      if (this.last) flashArrivals(this.flash, this.news, news, ownRow, again)
      if (dirty !== 'all') dirty = new Set([...dirty, ...newsMoves(this.news, news)])
      this.news = news
    }
    this.last = { doc, layout, walk }
    this.again = again
    this.render(dirty)
    this.again = undefined
  }

  /**
   * Draws with what is in sight held where it is: one reading of the page before, one after, and the scroll takes the difference. Out of
   * sight, or at the top of the page (what comes in there is to be seen), it only draws. A drawing inside another is part of it.
   * `hold`: what she pressed, which is what must not move. Without it, what has the keyboard; without that, the first row in sight that did not change.
   */
  steady(dirty: ReadonlySet<string> | 'all', draw: () => void, hold?: HTMLElement): void {
    const { scroller } = this.o
    if (this.steadying || !this.visible || !(scroller.scrollTop > 0)) { draw(); return }
    // Chromium's own anchoring answers at the end of the frame, and a scroll written here calls it off; but when nothing is to be written, it
    // would still follow the anchor IT chose (the first row in sight, even the one that changed). So it is off for this drawing, and on again
    // for what grows later by itself (a block that loads).
    scroller.style.overflowAnchor = 'none'
    const anchors = hold ? [{ el: hold, top: hold.getBoundingClientRect().top, st: hold.dataset.st }] : this.inSight(dirty)
    const typed = hold ? [] : this.withKeyboard()
    const owed = scroller.scrollTop === this.left.at ? this.left.by : 0
    this.steadying = true
    try {
      draw()
      const there = (a: Anchor): boolean => scroller.contains(a.el) && !a.el.hidden && a.el.dataset.st === a.st
      const keys = typed.find(there)
      // The row she settled leaves from above the keyboard: the next one takes its place, so what is above holds the page, not the keyboard.
      const gave = keys !== undefined && anchors.some((a) => a.top < keys.top && a.el.dataset.id !== undefined && !there(a) && this.o.acts?.takenByHer?.(a.el.dataset.id))
      const kept = keys && !gave ? keys : anchors.find(there)
      // The scroll lands on whole pixels and the rows are not whole: what is left over is owed, or many drawings in a row would add it up.
      const moved = kept ? kept.el.getBoundingClientRect().top - kept.top + owed : 0
      const from = scroller.scrollTop
      if (Math.abs(moved) >= 0.5) scroller.scrollTop += moved
      const at = scroller.scrollTop, by = moved - (at - from)
      // A pixel or more is the end of the page, not a rounding.
      this.left = { at, by: Math.abs(by) < 1 ? by : 0 }
    } finally {
      this.steadying = false
      scroller.style.overflowAnchor = ''
    }
  }

  /**
   * What has the keyboard, when it is in sight: the field she types in (the row around it may grow above it), then its row, or the line of a
   * section or of a group. A field that waits for its answer is not written in any more: the row alone. Never the plan's milestones (they stick).
   */
  private withKeyboard(): Anchor[] {
    const at = document.activeElement as HTMLElement | null
    if (!at || !this.o.root.contains(at)) return []
    const row = at.closest<HTMLElement>('[data-id], .pa-t, .is-hb, .is-fl, .is-shd')
    // A task's box is an input and nothing is typed in it.
    const typing = isField(at) && !(at as HTMLInputElement).readOnly && (at as HTMLInputElement).type !== 'checkbox'
    const page = this.o.scroller.getBoundingClientRect()
    return [...(typing ? [at] : []), ...(row ? [row] : [])].flatMap((el) => {
      const { top, bottom } = el.getBoundingClientRect()
      return bottom > page.top && top < page.bottom ? [{ el, top, st: el.dataset.st }] : []
    })
  }

  /** What is in sight, from the top: first what did not change, then what did, then the heads. */
  private inSight(dirty: ReadonlySet<string> | 'all'): Anchor[] {
    const page = this.o.scroller.getBoundingClientRect()
    const still: Anchor[] = [], changed: Anchor[] = [], heads: Anchor[] = []
    const vision = this.o.vision?.anchors() ?? []
    for (let i = firstBelow(vision, page.top); i < vision.length; i++) {
      const { top } = vision[i]!.getBoundingClientRect()
      if (top >= page.bottom) break
      still.push({ el: vision[i]!, top, st: undefined })
    }
    for (const s of this.secs.values()) {
      const box = s.el.getBoundingClientRect()
      if (box.bottom <= page.top || box.top >= page.bottom) continue
      // The plan's tasks and not its milestones: an open one sticks to the edge.
      const els = (s.body.hidden ? [] : s.key === 'plan' ? [...s.body.querySelectorAll('.pa-t')] : [...s.body.children]) as HTMLElement[]
      for (let i = firstBelow(els, page.top); i < els.length; i++) {
        const el = els[i]!
        const { top } = el.getBoundingClientRect()
        if (top >= page.bottom) break
        const id = el.dataset.id ?? el.dataset.key ?? el.dataset.hold
        ;(dirty === 'all' || (id !== undefined && dirty.has(id)) ? changed : still).push({ el, top, st: el.dataset.st })
      }
      if (s.bar) heads.push({ el: s.bar, top: s.bar.getBoundingClientRect().top, st: undefined })
    }
    return [...still, ...changed, ...heads]
  }

  /** The tab went out of sight or came back; the plan's accordion follows. */
  setVisible(visible: boolean): void {
    this.visible = visible
    for (const s of this.secs.values()) s.plan?.setVisible(visible && !this.shut(s.key))
  }

  /** Opens the way to an item (its section, its group, the plan's milestones), scrolls to it and flashes it. False when it is not here. */
  reveal(id: string): boolean {
    const last = this.last
    if (this.disposed || !last) return false
    const found = this.where(id, withHeld(last.layout, last.doc.questions, this.o.acts?.held?.() ?? NONE, last.layout.hold?.questions))
    if (!found) return false
    let changed = false
    const open = (key: string, folded: boolean): void => { if ((this.folds[key] ?? folded) !== false) { this.folds[key] = false; changed = true } }
    if (this.shut(found.section.key)) open(sectionKey(found.section.key), false)
    if (found.group?.folded) open(groupKey(found.section.key, found.group.kind), true)
    const line = this.foldable.get(itemKey(id))
    if (line && this.lineShut(line)) open(line.key, true)
    if (changed) { this.o.onFolds?.({ ...this.folds }); this.render(new Set()) }
    if (found.section.key === 'plan') return this.secs.get('plan')?.plan?.reveal(id) ?? false
    const row = this.rows.get(id)
    // A topic whose vision is being written is a field there.
    if (!row) return isTopicId(id) && (this.o.vision?.focusEdit(id) ?? false)
    if (this.hit && this.hit !== id) this.rows.get(this.hit)?.el.classList.remove('hit')
    row.el.scrollIntoView({ block: 'center' })
    row.el.classList.add('hit')
    this.hit = id
    this.stopAt(id)
    return true
  }

  /** From a step of the plan to what impedes it: opens the section and goes to its block. */
  private revealHold(step: string): void {
    if (!this.holds || !this.secs.has('hold')) return
    const key = this.holds.keyOf(step)
    const block = this.last?.layout.hold?.blocks.find((b) => b.key === key)
    if (!block) return
    const line = this.foldable.get(holdKey(block))
    if (this.shut('hold') || (line && this.lineShut(line))) {
      this.folds['s:hold'] = this.folds[holdKey(block)] = false
      this.o.onFolds?.({ ...this.folds })
      this.render(new Set())
    }
    this.holds.show(block.key)
  }

  /** Opens the writing of the vision, at a topic or at the phrase, with the section where it is. */
  editVision(topic?: string): void {
    const { vision } = this.o
    if (this.disposed || !this.last || !vision?.write(this.last.doc)) return
    if (this.shut('vision')) { this.folds['s:vision'] = false; this.o.onFolds?.({ ...this.folds }) }
    this.redrawVision(() => {})
    vision.focusEdit(topic)
  }

  /** Draws after `run`, which is what ends or changes by itself: the page is held by the vision's section while it is in sight, else by what is. */
  redrawVision(run: () => void): void {
    if (this.disposed) return
    const el = this.o.vision?.element
    const box = el?.getBoundingClientRect()
    const page = this.o.scroller.getBoundingClientRect()
    this.steadyVision(() => { run(); if (this.last) this.draw(new Set()) }, box && box.bottom > page.top && box.top < page.bottom ? el : undefined)
  }

  /** A drawing of the vision's own: the keyboard moves only after it. */
  private steadyVision(draw: () => void, hold: HTMLElement | undefined): void {
    this.steady(new Set(), draw, hold)
    if (!this.steadying) this.o.vision?.arrive()
  }

  /** Opens a section and brings its head into view. False when the issue does not have it. */
  revealSection(key: SectionKey): boolean {
    const sec = this.secs.get(key)
    if (this.disposed || !this.last || !sec) return false
    if (this.shut(key)) { this.folds[`s:${key}`] = false; this.o.onFolds?.({ ...this.folds }); this.render(new Set()) }
    sec.el.scrollIntoView({ block: 'start' })
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const [type, on] of this.handlers) this.o.root.removeEventListener(type, on)
    for (const s of this.secs.values()) s.plan?.dispose()
    this.o.vision?.dispose()
    this.long.dispose()
    this.holds?.dispose()
    this.o.root.replaceChildren()
    this.rows.clear()
    this.secs.clear()
    this.lines.clear()
  }

  // ---- drawing -----------------------------------------------------------------------------

  private shut(key: SectionKey): boolean { return this.folds[sectionKey(key)] ?? false }

  /** Something of the item is open for writing, waits for an answer or was refused. */
  private pinned(id: string): boolean { return (this.o.writing?.().includes(id) ?? false) || (this.o.acts?.pinned(id) ?? false) }

  private lineShut(line: FoldLine): boolean { return isShut(line, this.folds, line.id !== undefined && this.pinned(line.id)) }

  private where(id: string, layout: LayoutView): { section: SectionView; group?: GroupView } | undefined {
    if (isTopicId(id)) return visionOf(this.last!.doc.description).topics.has(id) ? { section: VISION } : undefined
    for (const section of layout.sections) {
      if (section.key === 'plan') { if (id[0] === 'p') return { section }; continue }
      const group = section.groups.find((g) => g.ids.includes(id))
      if (group) return { section, group }
    }
    return undefined
  }

  /** The layout, with the section `yours` there for the new-item field even when the issue has no item of the kind yet. */
  private withAdd(layout: LayoutView): LayoutView {
    if (!this.o.acts?.adding() || layout.sections.some((s) => s.key === 'yours')) return layout
    const yours: SectionView = { key: 'yours', title: SECTION_TITLE.yours, groups: [] }
    const { empty: _, ...rest } = layout
    return { ...rest, sections: [...layout.sections, yours] }
  }

  private render(want: ReadonlySet<string> | 'all', hold?: HTMLElement): void { this.steady(want, () => { this.draw(want) }, hold) }

  private draw(want: ReadonlySet<string> | 'all'): void {
    const dirty = want
    const { doc, walk } = this.last!
    const held = this.o.acts?.held?.() ?? NONE
    const { hold } = this.last!.layout
    const layout = withHeld(this.withAdd(this.last!.layout), doc.questions, held, hold?.questions)
    this.form = layout.light
    this.tree = foldTree(doc, layout, this.o.showBlock !== undefined)
    this.foldable = byKey(this.tree.values())
    const { root } = this.o
    // The row that holds the focus, and where it stood: if it leaves the page, the focus goes to a neighbour, never to nowhere.
    const focused = root.contains(document.activeElement) && !inSide(document.activeElement) ? dataOf(document.activeElement as HTMLElement, '[data-id]')?.id : undefined
    // A question that starts or stops holding a step changes section, and moving its row takes the keyboard from it.
    const typed = focused === undefined ? undefined : document.activeElement as HTMLElement
    const inHold = focused === undefined && root.contains(document.activeElement) && (document.activeElement as HTMLElement).closest('.is-hb') !== null
    const waited = focused !== undefined && this.waits(focused)
    const near = focused === undefined ? [] : this.neighbours(focused)
    const stop = this.active === undefined ? [] : this.neighbours(this.active)
    // A deliverable says its milestone's state and the words of its topics: it is looked at again when the plan or the topics moved.
    const topics = visionOf(doc.description).key
    // The attachments as well: a delivery shows its file only while the file is one of them.
    const aroundTouched = topics !== this.topics || doc.attachments !== this.files || (dirty !== 'all' && [...dirty].some((id) => id[0] === 'p'))
    this.topics = topics
    this.files = doc.attachments
    const seen = new Set<string>()
    const order: string[] = []
    root.classList.toggle('light', layout.light)

    const els: HTMLElement[] = []
    let yours: HTMLElement | undefined
    const keep = new Set<SectionKey>()
    const { vision } = this.o
    const withVision = vision?.update(doc, walk, this.shut('vision'), new Set((this.tree.get('vision') ?? []).flatMap((l) => (this.lineShut(l) ? [] : [l.id!])))) ?? false
    this.withVision = withVision
    root.classList.toggle('has-vision', withVision)
    if (vision && withVision) {
      els.push(vision.element)
      for (const r of vision.rows) { this.rows.set(r.id, r); seen.add(r.id); order.push(r.id) }
    }
    for (const section of layout.sections) {
      if (section.key === 'hold' && !this.holds) continue
      keep.add(section.key)
      const sec = this.sec(section.key)
      const shut = this.shut(section.key)
      this.head(sec, section, shut, shut ? countNews(section.key === 'plan' ? walk.nodes.map((n) => n.item.id) : section.groups.flatMap((g) => g.ids), this.news) : 0)
      sec.body.hidden = shut
      this.paintLine(sec, shut ? shutLine(section, doc, walk, hold) : [])
      if (section.key === 'plan') {
        sec.plan ??= this.o.mountPlan(sec.body)
        sec.plan.update(walk, dirty === 'all' ? [] : [...dirty], false, this.news, this.again, this.holds ? hold?.marks : undefined)
        sec.plan.setVisible(this.visible && !shut)
      } else if (section.key === 'hold') {
        // Folded, its blocks stay made: a deadline or an answer may be half written in one.
        const first: string[] = []
        place(sec.body, this.holds!.update(hold!, (id) => {
          const row = this.row(id, doc, walk, dirty, aroundTouched, held.get(id), true)
          if (row) { seen.add(id); first.push(id) }
          return row?.el
        }, (b) => this.lineShut(this.foldable.get(holdKey(b))!)))
        if (!shut) order.unshift(...first)
      } else {
        const nodes: HTMLElement[] = []
        for (const group of section.groups) {
          const open = !shut && (group.folded ? this.folds[groupKey(section.key, group.kind)] === false : true)
          if (group.folded && !shut) nodes.push(this.line(section.key, group, open))
          for (const id of group.ids) {
            // A folded group shows only the rows something is open on (a field, a note, a block being written): the person reads them there.
            // A folded section keeps them too, out of sight: an editor taken out of the page would lose its text.
            if (!open && !this.pinned(id)) continue
            const row = this.row(id, doc, walk, dirty, aroundTouched, held.get(id))
            if (!row) continue
            seen.add(id)
            if (!shut) order.push(id)
            nodes.push(row.el)
          }
        }
        const tail = this.o.acts?.tail(section.key)
        if (tail) nodes.push(tail)
        place(sec.body, nodes)
      }
      if (section.key === 'yours') yours = sec.el
      // What impedes the issue comes before everything, the vision too.
      else if (section.key === 'hold') els.unshift(sec.el)
      else els.push(sec.el)
    }
    if (!keep.has('hold')) this.holds?.clear()
    root.classList.toggle('has-hold', keep.has('hold'))
    for (const [key, sec] of [...this.secs]) {
      if (keep.has(key)) continue
      sec.plan?.dispose()
      this.secs.delete(key)
    }
    for (const id of [...this.rows.keys()]) if (!seen.has(id)) { this.rows.delete(id); this.long.release(id) }
    this.empty.textContent = layout.empty?.line ?? ''
    const form = this.o.acts?.born?.(layout.empty)
    this.empty.classList.toggle('with-form', form !== undefined)
    this.yoursEl = yours
    this.placeSide()
    place(root, [...els, ...(layout.empty !== undefined ? [this.empty, ...(form ? [form] : [])] : []), this.sideEl])
    this.order = order
    // The row that held the keyboard is gone: a neighbour takes it, where the page is; she may be reading somewhere else.
    if (focused !== undefined && !seen.has(focused)) {
      const id = this.nearest(near, waited)
      if (id !== undefined) this.rows.get(id)!.head.el.focus({ preventScroll: true })
      else this.o.focusFallback?.()
    } else if (typed && document.activeElement !== typed && root.contains(typed) && fallen()) typed.focus({ preventScroll: true })
    else if (inHold && fallen()) this.o.focusFallback?.()
    if (this.active === undefined || !this.rows.has(this.active)) this.active = this.nearest(stop, false)
    this.stopAt(this.active ?? order[0])
    this.flash.clear()
    this.paintAlls()
    for (const id of this.wantBlock.splice(0)) this.o.showBlock?.(id)
  }

  // ---- folding all at once -------------------------------------------------------------------

  /** Each section's button: there while the section is open and something in it folds. */
  private paintAlls(): void {
    const paint = (key: SectionKey, b: HTMLButtonElement, some: boolean, open: boolean): void => {
      // Its room stays, so the summaries beside it do not move.
      const off = this.shut(key) || !some
      b.classList.toggle('off', off)
      b.disabled = off
      paintAll(b, open, SECTION_TITLE[key])
    }
    for (const s of this.secs.values()) {
      const lines = this.tree.get(s.key) ?? []
      if (s.key === 'plan') paint('plan', s.all, s.plan?.hasFolds?.() ?? false, s.plan?.anyOpen?.() ?? false)
      else paint(s.key, s.all, lines.length > 0, lines.some((l) => !this.lineShut(l)))
    }
    const { vision } = this.o
    if (vision) {
      const lines = vision.rows.length > 0 ? this.tree.get('vision') ?? [] : []
      paint('vision', vision.all, lines.length > 0, lines.some((l) => !this.lineShut(l)))
    }
    this.o.onFoldable?.()
  }

  /** What folds outside the list's own hand (the plan's rows) moved. */
  refold(): void { if (!this.disposed && this.last) this.paintAlls() }

  private sections(): SectionKey[] { return [...(this.withVision ? ['vision' as const] : []), ...this.secs.keys()] }

  hasFolds(): boolean { return this.sections().length > 0 }
  /** An open section: what is open inside a folded one is not seen, and folding it would change nothing on the screen. */
  anyOpen(): boolean { return this.sections().some((k) => !this.shut(k)) }

  /** Every section and everything in them. */
  foldAll(open: boolean): void {
    for (const key of this.sections()) this.folds[sectionKey(key)] = !open
    this.foldSections(this.sections(), open)
  }

  private foldSections(keys: readonly SectionKey[], open: boolean, pressed?: HTMLElement): void {
    if (!this.last || this.disposed) return
    for (const key of keys) setAll(this.tree.get(key) ?? [], open, this.folds)
    this.o.onFolds?.({ ...this.folds })
    this.steady(new Set(), () => {
      if (keys.includes('plan')) this.secs.get('plan')?.plan?.foldAll?.(open)
      this.draw(new Set())
    }, pressed)
    this.o.onShown?.()
  }

  unfold(id: string): boolean {
    if (!this.last || this.disposed) return false
    const found = id === '' ? undefined : this.where(id, withHeld(this.last.layout, this.last.doc.questions, this.o.acts?.held?.() ?? NONE, this.last.layout.hold?.questions))
    const section = id === '' ? 'yours' : found?.section.key
    const line = this.foldable.get(itemKey(id))
    const keys = [...(section && this.shut(section) ? [sectionKey(section)] : []), ...(line && this.lineShut(line) ? [line.key] : [])]
    if (keys.length === 0) return false
    for (const key of keys) this.folds[key] = false
    this.o.onFolds?.({ ...this.folds })
    this.render(new Set())
    this.o.onShown?.()
    return true
  }

  /** The reading of an item's block was closed by its own sign: a line that holds nothing else folds with it. */
  blockClosed(id: string): void {
    const line = this.foldable.get(itemKey(id))
    if (!line?.block || this.lineShut(line)) return
    this.folds[line.key] = true
    this.o.onFolds?.({ ...this.folds })
    this.relayout()
  }

  /** The second column again (a side section came, went or showed): "Suas tarefas", then the side sections. Cheap: no row is looked at. */
  side(): void {
    if (this.disposed || !this.last) return
    this.placeSide()
    if (!this.o.root.contains(this.sideEl)) this.o.root.append(this.sideEl)
  }

  /** The column exists, on a wide tab and out of the light form, when any of its three is there to be seen. */
  private placeSide(): void {
    const extra = (this.o.side?.() ?? []).filter((e): e is HTMLElement => e !== undefined)
    place(this.sideEl, [...(this.yoursEl ? [this.yoursEl] : []), ...extra])
    const shown = extra.some((e) => !e.hidden)
    const filled = this.yoursEl !== undefined || shown
    this.sideEl.hidden = !filled
    const { classList } = this.o.root
    classList.toggle('two', this.form === false && filled)
    // What the CSS reads of the column (no `:has()` there): empty, with a workflow or attachments, and those at its head.
    classList.toggle('no-side', !filled)
    classList.toggle('with-fs', shown)
    classList.toggle('fs-first', shown && this.yoursEl === undefined)
  }

  private sec(key: SectionKey): Sec {
    let s = this.secs.get(key)
    if (!s) {
      const body = make('div', 'is-sb')
      const el = make('section', `is-sec ${key}`, body)
      el.dataset.sec = key
      const head = make('button', 'is-sh')
      head.type = 'button'
      head.dataset.sec = key
      head.dataset.line = ''
      const line = make('button', 'is-sl')
      line.type = 'button'
      line.tabIndex = -1
      line.hidden = true
      line.dataset.fold = sectionKey(key)
      const all = allButton(key), bar = make('div', 'is-shd', head, all)
      el.insertBefore(bar, body)
      el.insertBefore(line, body)
      s = { key, el, body, bar, head, all, line, lineSig: '', headSig: '' }
      this.secs.set(key, s)
    }
    return s
  }

  /** What a folded section still says; hidden when that is nothing. */
  private paintLine(sec: Sec, parts: readonly LinePart[]): void {
    sec.line.hidden = parts.length === 0
    const sig = JSON.stringify(parts)
    if (parts.length === 0 || sec.lineSig === sig) return
    sec.lineSig = sig
    sec.line.title = parts.map((p) => p.text).join(' ')
    sec.line.replaceChildren(...lineNodes(parts))
  }

  /** The head, redone only when what it says changed. */
  private head(sec: Sec, view: SectionView, shut: boolean, news = 0): void {
    const who = view.aside ? this.o.who?.(view.aside.id, view.aside.name) : undefined
    const sig = JSON.stringify([view.title, view.count, view.summary, view.bar, view.aside, who?.key, shut, news])
    if (sec.headSig === sig) return
    const { head } = sec
    head.setAttribute('aria-expanded', String(!shut))
    const bar = view.bar ? [progress(view.bar)] : []
    head.replaceChildren(
      icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-sh-t', view.title),
      ...(view.count ? [make('span', 'is-cnt', String(view.count))] : []),
      ...(news > 0 ? [newsBadge(newsWord(news))] : []),
      ...(view.summary || bar.length > 0 ? [make('span', 'is-sum', ...bar, ...(view.summary ? [summaryText(view.summary)] : []))] : []),
    )
    // `yours` has the new-item sign in its head, as the person's own list asks.
    if (view.key === 'yours') sec.plus ??= btn('is-pl', 'Nova tarefa sua', icon('plus'))
    // Who checks sits outside the head's button: the badge is a link of its own.
    if (view.aside) sec.aside = make('span', 'is-swho', `${view.aside.text} `, who ? who.build() : view.aside.name)
    else delete sec.aside
    place(sec.bar, [head, ...(sec.aside ? [sec.aside] : []), ...(sec.plus ? [sec.plus] : []), sec.all])
    sec.headSig = sig
  }

  /** The line of a folded group ("2 respondidas: …"); the person opens it to read them. */
  private line(section: SectionKey, group: GroupView, open: boolean): HTMLElement {
    const key = groupKey(section, group.kind)
    let b = this.lines.get(key)
    if (!b) {
      b = btn('is-fl', group.label ?? '')
      b.removeAttribute('title')
      b.dataset.fold = key
      b.dataset.line = ''
      this.lines.set(key, b)
    }
    const sig = `${open}|${group.label}|${group.peek}|${group.answer}`
    if (b.dataset.sig !== sig) {
      b.dataset.sig = sig
      b.setAttribute('aria-expanded', String(open))
      // One sentence, cut as one: "2 respondidas, a última: …", "1 aprovada: …"; open, the count alone.
      const more = !open && group.peek ? [group.kind === 'answered' ? ', ' : ': ', make('span', 'is-fl-pk', this.o.linkify(group.peek), ...(group.answer ? [' ', make('span', 'is-fl-a', this.o.linkify(group.answer))] : []))] : []
      b.replaceChildren(icon(open ? 'caret-down' : 'caret-right', 'is-car'), make('span', 'is-fl-s', make('span', 'is-fl-l', group.label ?? ''), ...more))
    }
    return b
  }

  private row(id: string, doc: IssueDocument, walk: PlanView, dirty: ReadonlySet<string> | 'all', aroundTouched: boolean, held: HeldView | undefined, inHold = false): Row | undefined {
    let row = this.rows.get(id)
    if (row && row.held === held && (row.inHold ?? false) === inHold && dirty !== 'all' && !dirty.has(id) && !(aroundTouched && id[0] === 'd')) { this.paintFold(row); return row }
    const own = rowOf(doc, id, walk)
    if (!own) return undefined
    const asked = inHold ? doc.questions.find((q) => q.id === id) : undefined
    const view = held ? heldRow(own, held) : asked ? answeredRow(own, asked) : own
    if (row) { row.held = held; row.inHold = inHold }
    const news = this.news.has(id)
    const flashing = this.flash.delete(id)
    const sig = JSON.stringify([view, this.foldable.has(itemKey(id))])
    if (row?.sig === sig) { this.paintFold(row); this.paintNews(row.el, news, flashing); return row }
    if (!row) {
      const strip = this.o.strips.make(id)
      const head = new LineHead()
      const el = make('div', 'is-it', head.el, strip)
      el.dataset.id = id
      row = { el, head, strip, sig, held, inHold }
      this.rows.set(id, row)
    }
    row.sig = sig
    this.fillRow(row, view)
    this.paintFold(row)
    this.paintNews(row.el, news, flashing)
    return row
  }

  /** The news ring, and the flash once when it arrived on show. */
  private paintNews(el: HTMLElement, news: boolean, flashing: boolean): void {
    el.classList.toggle('news', news)
    const title = el.querySelector<HTMLElement>('.is-ti')
    const ring = title?.querySelector('.is-ring')
    if (news && title && !ring) title.insertBefore(newsRing(), title.firstChild)
    else if (!news) ring?.remove()
    if (flashing) el.classList.add('flash')
  }

  /**
   * What a row holds: its line (line-head.ts), then what folds under it, each part a child of the row itself; the CSS hides them while the
   * row is folded (`.shut`), so a field or an editor in it keeps its text. It is made again only when its own view changes, as when one of
   * the checks of a deliverable passes.
   */
  private fillRow(row: Row, view: RowView): void {
    const { el, head, strip } = row
    row.view = view
    this.o.strips.update(strip, view.id)
    // A topic or the file of a deliverable is made again below: the keyboard that was on it goes to the new one (an agent may be passing checks meanwhile).
    const leadsTo = (d: DOMStringMap): string | undefined => d.go ?? d.file ?? d.foldItem
    const pressed = el.contains(document.activeElement) && document.activeElement !== head.el ? leadsTo((document.activeElement as HTMLElement).dataset) : undefined
    // What acts.ts owns in the row (`data-own`) and the block (`data-block`) stay where they are: a field with the focus is never taken out and put back.
    const owned = (c: ChildNode): boolean => { const d = (c as HTMLElement).dataset; return d?.own !== undefined || d?.block !== undefined }
    for (const c of [...el.childNodes]) if (!owned(c) && c !== head.el) c.remove()
    el.dataset.k = view.kind
    head.folds(this.foldable.has(itemKey(view.id)) ? itemKey(view.id) : undefined, el)
    head.title.replaceChildren(this.o.linkify(view.text), ...(view.kind === 'deliverable' && view.round ? [make('span', 'is-n', ` ${view.round}`)] : []))
    const you = (view.kind === 'question' && view.open) || (view.kind === 'deliverable' && view.mine)
    head.mark.className = you ? 'is-im you' : 'is-im'
    // A task's mark is its box (acts.ts), over this column.
    head.mark.replaceChildren(...(view.kind === 'question' ? [icon('question')] : view.kind === 'deliverable' ? [view.state === 'returned' ? icon('arrow-u-up-left') : packageMark()] : []))
    row.pass = undefined
    el.dataset.st = view.kind === 'question' ? (view.taken ? 'taken' : view.open ? 'open' : 'answered') : view.kind === 'yours' ? (view.done ? 'done' : 'todo') : view.state
    const text = (cls: string, body: string): HTMLElement => {
      const s = make('span', cls)
      s.append(this.o.linkify(body))
      return s
    }
    const out: HTMLElement[] = []
    this.long.release(view.id)
    const answer = (t: string, cls: string): HTMLElement[] => (isLongAnswer(t) ? this.long.make(view.id, t, cls, this.active === view.id ? 0 : -1) : [make('b', cls, this.o.linkify(t))])
    switch (view.kind) {
      case 'question':
        if (view.said !== undefined) {
          out.push(make('span', 'is-yr', view.said, ...(view.answer ? answer(view.answer, 'is-an') : [])))
          break
        }
        if (!view.open) {
          out.push(...answer(view.answer ?? '', 'is-an'))
          break
        }
        if (view.taken) {
          const line = make('span', 'is-tl', icon('check'), view.taken.line)
          line.setAttribute('role', 'status')
          out.push(line, ...(view.taken.answer ? answer(view.taken.answer, 'is-an') : []))
          break
        }
        if (view.why) out.push(text('is-p', view.why))
        if (view.detail) out.push(text('is-p is-dt', view.detail))
        if (view.suggestion) out.push(text('is-p is-sg', suggestionText(view.suggestion)))
        break
      case 'deliverable':
        out.push(...this.parts(row, view))
        break
      case 'yours':
        if (view.why) out.push(text('is-p', view.why))
        break
      case 'plan': break
    }
    const stop = [...el.childNodes].find((c) => owned(c) && (c as HTMLElement).dataset.own !== 'box') ?? strip
    // A returned delivery's block stays right after its line (blocks.ts `placeBlock`): the rest goes past it.
    const block = view.kind === 'deliverable' && view.state === 'returned' ? ([...el.childNodes] as HTMLElement[]).find((c) => c.dataset?.block !== undefined) : undefined
    // Read once: what follows the block, so the rest keeps its order. A block elsewhere in the row is placed by `placeBlock` afterwards.
    const rest = block && stop === block ? block.nextSibling : stop
    for (const n of out) el.insertBefore(n, rest)
    this.o.acts?.mount(el, view, strip, this.active === view.id ? 0 : -1)
    this.o.onRow?.({ id: view.id, element: el, actions: strip, block: view.block === true, mount: (node) => { placeBlock(el, node) } })
    if (pressed !== undefined) {
      const again = [...el.querySelectorAll<HTMLElement>('[data-go], [data-file], [data-fold-item]')].find((b) => leadsTo(b.dataset) === pressed)
      ;(again ?? head.el).focus({ preventScroll: true })
    }
  }

  /** How the row stands: folded or open, with what the end of its line says then, and the same of its passlist. */
  private paintFold(row: Row): void {
    const { view } = row
    if (!view) return
    const line = this.foldable.get(itemKey(view.id))
    const shut = line && this.lineShut(line)
    if (line?.block && shut === false && row.shut !== false) this.wantBlock.push(view.id)
    row.shut = shut
    row.el.classList.toggle('shut', shut === true)
    row.el.classList.toggle('open', shut === false)
    row.head.paint(shut === true, view.text)
    row.head.paintEnd(endOf(view, shut === true, row.inHold ? this.last?.layout.hold?.blocks.find((b) => b.question === view.id) : undefined))
    const { pass } = row
    const inner = pass && this.foldable.get(passKey(view.id))
    if (!inner) return
    const folded = this.lineShut(inner)
    if (pass.shut === folded) return
    pass.shut = folded
    pass.el.classList.toggle('shut', folded)
    pass.head.setAttribute('aria-expanded', String(!folded))
    pass.head.querySelector('.is-ic')!.replaceChildren(icon(folded ? 'caret-right' : 'caret-down', 'is-car'))
  }

  /** What a deliverable says under its name, the same in every state; a part it does not have leaves nothing behind. */
  private parts(row: Row, view: Extract<RowView, { kind: 'deliverable' }>): HTMLElement[] {
    const linkify = (t: string): Node => this.o.linkify(t)
    const out: HTMLElement[] = []
    if (view.description) out.push(make('span', 'is-p is-ds', linkify(view.description)))
    if (view.note) {
      // "Devolvida:" and "Você pediu:" are the label, the words of who returned it are what is to be read.
      const cut = view.note.indexOf(': ') + 1
      out.push(make('span', 'is-p is-dnote', make('span', 'is-n', view.note.slice(0, cut)), linkify(view.note.slice(cut))))
    }
    if (view.file && this.o.file) out.push(fileButton(view.file, this.o.file.mac))
    const body: HTMLElement[] = []
    if (view.passlist) { row.pass = passlistPart(view.id, view.passlist, linkify); body.push(row.pass.el) }
    if (view.serves) body.push(make('div', 'is-dv', make('p', 'is-dh', 'Atende na visão'), ...servesLines(view.serves, linkify)))
    if (body.length > 0) out.push(make('div', 'is-db', ...body))
    return out
  }

  // ---- the one listener of each kind -------------------------------------------------------

  private onClick(e: Event): void {
    const target = e.target as HTMLElement
    // A link in the words of a line that folds: the click is the link's.
    if (target.closest('a')) return
    const item = target.closest<HTMLElement>('[data-fold-item]')
    const line = item && this.foldable.get(item.dataset.foldItem!)
    if (line) { this.setFold(line.key, !this.lineShut(line), item); return }
    const all = dataOf(target, '[data-all]')?.all as SectionKey | undefined
    if (all) { this.pressAll(all, target.closest<HTMLElement>('[data-all]')!); return }
    const fold = dataOf(target, '[data-fold]')?.fold
    if (fold?.startsWith('g:')) { this.setFold(fold, this.folds[fold] === false, this.lines.get(fold)); return }
    if (target.closest('.is-pl')) { this.o.acts?.add(); return }
    const head = dataOf(target, '.is-sh')?.sec ?? fold?.slice(2)
    if (head) {
      const bar = (head === 'vision' ? this.o.vision?.element.querySelector<HTMLElement>('.is-sh') : this.secs.get(head as SectionKey)?.head) ?? undefined
      this.setFold(sectionKey(head), !this.shut(head as SectionKey), bar)
      // The line of the folded section left with the press: its head takes the keyboard.
      if (fold) bar?.focus({ preventScroll: true })
      return
    }
    const go = dataOf(target, '[data-go]')?.go
    if (go) {
      if (this.reveal(go)) { if (go[0] === 'p') this.secs.get('plan')?.plan?.focus?.(go); else this.rows.get(go)?.head.el.focus({ preventScroll: true }) }
      return
    }
    const see = dataOf(target, '[data-see]')?.see
    if (see) { this.revealHold(see); return }
    if (this.holds?.click(target)) return
    if (this.o.vision?.opens(target)) { this.editVision(); return }
    const own = this.o.vision?.press(target)
    if (own) { this.steadyVision(own.draw, own.el); return }
    const more = dataOf(target, '[data-more]')?.more
    if (more) { this.long.toggle(more); return }
    if (this.o.strips.click(target)) return
    if (this.fileGesture(e as MouseEvent)) return
    this.o.acts?.click(e)
  }

  /** A press on a delivery's file: the gesture an attachment's name takes. True when it was on one. */
  private fileGesture(e: MouseEvent): boolean {
    const name = dataOf(e.target as HTMLElement, '[data-file]')?.file
    if (name === undefined || !this.o.file) return false
    const how = attachGesture(e, this.o.file.mac)
    if (how === undefined) return true
    e.preventDefault()
    this.o.file.open(name, how)
    return true
  }

  /** The button of one section: something open in it, it folds it all; else it opens it all. */
  private pressAll(key: SectionKey, pressed: HTMLElement): void {
    const plan = this.secs.get('plan')?.plan
    const open = key === 'plan' ? plan?.anyOpen?.() ?? false : (this.tree.get(key) ?? []).some((l) => !this.lineShut(l))
    this.foldSections([key], !open, pressed)
  }

  private setFold(key: string, shut: boolean, pressed: HTMLElement | undefined): void {
    if (!this.last) return
    this.folds[key] = shut
    this.o.onFolds?.({ ...this.folds })
    this.render(new Set(), pressed)
    this.o.onShown?.()
  }

  private onContext(e: MouseEvent): void {
    const target = e.target as HTMLElement
    let id = dataOf(target, '[data-id]')?.id
    // In a block, out of its question: the menu of its step. An agent's name has a menu of its own, and a field the app's.
    if (id === undefined && !e.defaultPrevented && !isField(target)) id = this.heldStep(target)
    if (!id) return
    e.preventDefault()
    this.o.onMenu(id, { x: e.clientX, y: e.clientY })
  }

  /** The step of the block a target is in. */
  private heldStep(target: HTMLElement): string | undefined {
    const key = dataOf(target, '[data-hold]')?.hold
    return key === undefined ? undefined : this.last?.layout.hold?.blocks.find((b) => b.key === key)?.step
  }

  private onKey(e: KeyboardEvent): void {
    if (this.holds?.key(e)) return
    const written = this.o.vision?.key(e)
    if (written) { this.steadyVision(written, this.o.vision!.element); return }
    this.o.acts?.key(e)
  }

  /** The row the Tab key stops at (its sign too): one in the whole list. */
  private stopAt(id: string | undefined): void {
    if (this.active !== undefined && this.active !== id) this.mark(this.active, -1)
    this.active = id
    if (id !== undefined) this.mark(id, 0)
  }

  private mark(id: string, tab: number): void {
    const r = this.rows.get(id)
    if (!r) return
    r.head.el.tabIndex = tab
    this.o.strips.tab(r.strip, tab)
    this.long.tab(id, tab)
    for (const b of r.el.querySelectorAll<HTMLElement>('.is-dph, .is-vd-d, .is-svb')) b.tabIndex = tab
    this.o.acts?.tabStop(r.el, tab)
  }

  // ---- what the gestures ask of the list ---------------------------------------------------

  refresh(id: string): void {
    const r = this.rows.get(id)
    if (!r?.view) return
    this.o.acts?.mount(r.el, r.view, r.strip, this.active === id ? 0 : -1)
    const was = r.shut
    this.paintFold(r)
    if (r.shut !== was) this.paintAlls()
  }

  relayout(): void {
    if (this.last && !this.disposed) this.render(new Set())
  }

  focusRow(id: string): boolean {
    const el = this.order.includes(id) ? this.rows.get(id)?.head.el : undefined
    if (!el) return false
    el.focus({ preventScroll: true })
    const page = this.o.scroller.getBoundingClientRect(), r = el.getBoundingClientRect()
    if (r.bottom <= page.top || r.top >= page.bottom) el.scrollIntoView({ block: 'nearest' })
    return true
  }

  neighbours(from: string): readonly string[] {
    const at = this.order.indexOf(from)
    return at < 0 ? [] : [...this.order.slice(at + 1), ...this.order.slice(0, at).reverse()]
  }

  focusNear(ids: readonly string[], waiting: boolean): boolean {
    const id = this.nearest(ids, waiting)
    return id !== undefined && this.focusRow(id)
  }

  mayFocus(id: string): boolean {
    const held = document.activeElement
    return !held || held === document.body || held === this.o.scroller || !held.isConnected || (this.rows.get(id)?.el.contains(held) ?? false)
  }

  private nearest(ids: readonly string[], waiting: boolean): string | undefined {
    return (waiting ? ids.find((id) => this.waits(id)) : undefined) ?? ids.find((id) => this.rows.has(id))
  }

  /** It waits for the person: a question with no answer, a delivery she has not decided. */
  private waits(id: string): boolean {
    const d = this.rows.get(id)?.el.dataset
    return (d?.k === 'question' && d.st === 'open') || (d?.k === 'deliverable' && d.st === 'delivered')
  }
}
