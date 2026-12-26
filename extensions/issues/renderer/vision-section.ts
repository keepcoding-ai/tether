// The issue's vision on its tab, the first section: the phrase, the topics with the deliverables that serve each one, and whatever else
// its text says. The pencil puts its writing there instead (vision-edit.ts), and an issue with no vision has a line that offers to write
// it or to ask the owner for a draft. A change an agent made is told over the reading (vision-change-view.ts). The list
// (sections.ts) holds it: it draws it inside its own steady(), counts its topics among the rows (focus, links, the signs of an item)
// and hands it the presses. This file makes the elements and touches only what changed: a topic keeps its element while its id is
// there, and opening one redoes that topic alone.
import { icon } from '../../../app/renderer/icons.ts'
import type { PlanView } from '../plan-walk.ts'
import type { Deliverable, IssueDocument } from '../schema.ts'
import { SECTION_TITLE, VISION_ACT, VISION_CHANGE, VISION_STATE } from '../words.ts'
import type { ItemStrips } from './item-strip.ts'
import { LongAnswers } from './long-answer.ts'
import { packageMark, STATE_ICON } from './marks.ts'
import { ownerHere } from '../away-rules.ts'
import { deliverableState, nameOf } from './view-rules.ts'
import { VisionChangeView, type VisionChangePorts } from './vision-change-view.ts'
import { VisionEdit, type VisionEditPorts, type VisionNow } from './vision-edit.ts'
import { topicHint, wantLine } from './vision-edit-rules.ts'
import { visionOf, visionView, type ShownState, type TopicDelivery, type TopicView } from './vision-view-rules.ts'

export interface VisionPorts {
  linkify(text: string): Node
  /** The signs at the end of every topic, as in any item. */
  strips: ItemStrips
  /** Whose vision it is: the badge the tab draws for a person or an agent. `key` changes when the badge does. */
  who(id: string, name: string): { key: string; build(): HTMLElement }
  save: NonNullable<VisionEditPorts['save']>
  changedBy: NonNullable<VisionEditPorts['changedBy']>
  /** The answers to a change an agent made, for the mark of that instant, and the clock its time is told by. */
  seen: VisionChangePorts['seen']
  restore: VisionChangePorts['restore']
  now(): number
  /** The list draws again after `run`, the page held by this section: what ended or failed by itself, with no press to draw it. */
  redraw(run: () => void): void
  visible(): boolean
  /** Whether this agent is running now (there is somebody to ask a draft of). */
  alive(agent: string): boolean
  /** The conversation with the owner, with the request for a draft written and not sent; `at`: the button pressed. */
  askDraft(at: HTMLElement): void
}

/** What the list knows of the issue's form. */
export interface VisionForm { /** The small issue, with no heads. */ light: boolean }

/** A topic in the page, as the list keeps its rows. */
export interface VisionRow { id: string; el: HTMLElement; strip: HTMLElement; sig: string }
interface Topic extends VisionRow { li: HTMLElement; num: HTMLElement; text: HTMLElement; toggle: HTMLButtonElement; list?: HTMLElement | undefined; textShown?: string }

/** The key of the rest of the text in the folding of long texts. */
const REST = 'vision-rest'
const EMPTY_TOPIC = 'Nenhuma entrega cuida deste tópico por enquanto.'

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (className: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  return b
}

function markOf(state: ShownState): Node {
  if (state === 'delivered') return packageMark()
  if (state === 'returned') return icon('arrow-u-up-left')
  return STATE_ICON[state === 'approved' ? 'done' : state]()
}

/** One deliverable of an open topic: pressing it goes to its row (the list takes `data-go`). */
function delivery(d: TopicDelivery): HTMLElement {
  const b = button('is-vd-d', markOf(d.state), make('span', 'is-vd-t', d.text), make('span', 'is-vd-w', d.word))
  b.dataset.go = d.id
  b.dataset.st = d.state
  b.title = 'Ir para a entrega'
  return b
}

export class VisionSection {
  readonly element = make('section', 'is-sec vision')
  private readonly p: VisionPorts
  private readonly long: LongAnswers
  private readonly head = button('is-sh')
  private readonly who = make('span', 'is-vwho')
  /** Folded, the phrase alone in one line; pressing it opens the section too. */
  private readonly line = button('is-v1')
  private readonly body = make('div', 'is-sb')
  private readonly phrase = make('p', 'is-vf')
  private readonly list = make('ol', 'is-vts')
  private readonly rest = make('div', 'is-vr')
  private readonly bar: HTMLElement
  private readonly pencil = button('is-ve-p', icon('pencil-simple'))
  /** There while the issue has no vision. */
  private readonly offer = make('div', 'is-v0')
  private offerSig = ''
  private readonly change: VisionChangeView
  private edit: VisionEdit | undefined
  private shut = false
  /** The reading was hidden behind the writing: it is drawn again whatever changed. */
  private stale = false
  /** Where the keyboard goes when the list is done drawing. */
  private next: HTMLElement | undefined
  private readonly topics = new Map<string, Topic>()
  private readonly opened = new Set<string>()
  /** What the section was drawn with. */
  private drawn: { description: string; deliverables: readonly Deliverable[]; walk: PlanView; shut: boolean; mark: string; summary: string } | undefined
  private headSig = ''
  private whoSig = ''
  private shown: { phrase?: string; line?: string; rest?: string } = {}
  private order: Topic[] = []

  constructor(p: VisionPorts) {
    this.p = p
    this.long = new LongAnswers((t) => p.linkify(t), { more: 'mais', less: 'menos' })
    this.change = new VisionChangeView({
      who: (id, name) => p.who(id, name), long: this.long, now: () => p.now(), seen: (at) => p.seen(at), restore: (at) => p.restore(at),
      redraw: (run) => { p.redraw(() => { const to = run(); if (to) this.next = to === 'title' ? this.head : to }) },
    })
    this.element.dataset.sec = 'vision'
    this.head.dataset.sec = 'vision'
    this.line.dataset.fold = 's:vision'
    this.line.tabIndex = -1
    // Without its marks a list is no list for some screen readers: the role says it again.
    this.list.setAttribute('role', 'list')
    this.list.setAttribute('aria-label', 'Tópicos da visão')
    this.pencil.dataset.vision = 'edit'
    this.pencil.title = VISION_ACT.edit
    this.pencil.setAttribute('aria-label', VISION_ACT.edit)
    this.offer.hidden = this.line.hidden = this.phrase.hidden = this.list.hidden = this.rest.hidden = true
    this.body.append(this.change.element, this.phrase, this.list, this.rest, this.offer)
    this.bar = make('div', 'is-shd', this.head, this.who, this.pencil)
    this.element.append(this.bar, this.line, this.body)
  }

  /** The topics in the page, in order; none while the section is folded or being written. */
  get rows(): readonly VisionRow[] { return this.edit || this.drawn === undefined || this.drawn.shut ? [] : this.order }

  /** The person wrote something that is not saved. */
  get hasDraft(): boolean { return this.edit?.dirty ?? false }

  /** What may be in sight, from the top, for the list to hold the page by. */
  anchors(): readonly HTMLElement[] {
    if (this.edit) return this.shut ? [] : this.edit.anchors()
    if (this.drawn === undefined || this.drawn.shut) return []
    return [...(this.phrase.hidden ? [] : [this.phrase]), ...this.order.map((t) => t.li)]
  }

  /** The document as it is now; false: there is nothing to show (no vision, and a closed issue offers no writing). Only what changed is written. */
  update(doc: IssueDocument, walk: PlanView, shut: boolean, form: VisionForm): boolean {
    this.shut = shut
    const { vision } = visionOf(doc.description)
    const closed = doc.summary.closedAt !== undefined
    // A closed issue is not written; what she had written waits there for her to take it or reopen the issue.
    if (this.edit && closed && !this.edit.dirty && !this.edit.busy) this.leave()
    this.body.classList.toggle('ed', this.edit !== undefined)
    const writing = this.edit !== undefined
    this.change.update(doc.visionChange, vision, closed, writing)
    const { shown } = this.change
    this.body.classList.toggle('marked', shown)
    this.pencil.hidden = writing || closed || !vision
    this.who.hidden = writing || !vision
    const offers = !writing && !vision && !closed
    const bare = offers && form.light && !shown
    if (bare) this.bar.remove()
    else if (this.bar.parentElement !== this.element) this.element.insertBefore(this.bar, this.line)
    this.offer.hidden = !offers
    this.element.classList.toggle('bare', bare)
    if (this.edit) {
      this.paintHead(shut ? VISION_STATE.open : VISION_STATE.editing, shut)
      this.body.hidden = shut
      this.paintLine(vision?.phrase ?? '', shut)
      this.edit.sync(this.now(doc))
      return true
    }
    if (!vision) {
      this.clear()
      if (closed && !shown) return false
      // With no head there is nothing to open it by.
      this.body.hidden = shut && !bare
      this.body.classList.add('solo')
      this.paintHead(this.change.on ? VISION_STATE.gone : VISION_STATE.none, shut)
      if (offers) this.paintOffer(doc)
      this.paintMarks()
      return true
    }
    this.paintWho(doc)
    const d = this.stale ? undefined : this.drawn
    this.stale = false
    if (d && d.description === doc.description && d.deliverables === doc.deliverables && d.walk === walk && d.shut === shut && d.mark === this.change.key) {
      this.paintHead(d.summary, shut)
      return true
    }
    this.drawn = { description: doc.description, deliverables: doc.deliverables, walk, shut, mark: this.change.key, summary: '' }
    for (const id of [...this.opened]) if (!vision.topics.some((t) => t.id === id)) this.opened.delete(id)
    const view = visionView(vision, doc.deliverables, this.opened, (x) => deliverableState(x, walk))
    this.drawn.summary = view.summary
    this.paintHead(view.summary, shut)
    this.body.hidden = shut
    this.paintLine(view.phrase, shut)
    if (shut) return true
    // One column when there is nothing to put beside: no topics, or only topics.
    this.body.classList.toggle('solo', view.topics.length === 0 || (view.phrase === '' && view.rest === ''))
    if (this.shown.phrase !== view.phrase) { this.shown.phrase = view.phrase; this.phrase.replaceChildren(this.p.linkify(view.phrase)) }
    this.paintTopics(view.topics)
    this.paintRest(view.rest)
    this.paintMarks()
    return true
  }

  /** A press that is this section's: what was pressed and the drawing it asks for, which the list makes with the page held by it. */
  press(target: HTMLElement): { el: HTMLElement; draw(): void } | undefined {
    const written = this.edit?.press(target)
    if (written) return { el: this.element, draw: written }
    const changed = this.change.press(target)
    if (changed) return { el: changed.el ?? this.element, draw: () => { changed.draw(); this.paintMarks() } }
    const ask = target.closest('[data-vision]') as HTMLElement | null
    // The conversation may take the place of this view, so it opens before anything is measured.
    if (ask?.dataset.vision === 'ask') { this.p.askDraft(ask); return { el: ask, draw: () => {} } }
    const topic = target.closest('[data-topic]') as HTMLElement | null
    if (topic) return { el: topic, draw: () => { this.toggle(topic.dataset.topic!) } }
    const more = target.closest('[data-more]') as HTMLElement | null
    return more?.dataset.more === REST ? { el: more, draw: () => { this.long.toggle(REST) } } : undefined
  }

  /** A press that opens the writing: the list opens the section and draws it (`Sections.editVision`). */
  opens(target: HTMLElement): boolean { return (target.closest('[data-vision]') as HTMLElement | null)?.dataset.vision === 'edit' }

  /** A key in the writing: the drawing it asks for. */
  key(e: KeyboardEvent): (() => void) | undefined { return this.edit?.element.contains(e.target as Node) ? this.edit.key(e) : undefined }

  input(e: Event): void { if (this.edit?.element.contains(e.target as Node)) this.edit.input() }

  /** Puts the writing in the place of the reading (the one already there stays as it is); false: this issue is not written. The list draws next. */
  write(doc: IssueDocument): boolean {
    if (this.edit) return true
    if (doc.summary.closedAt !== undefined) return false
    const { to, toName } = doc.summary
    const name = nameOf(to, toName)
    this.edit = new VisionEdit({
      save: (text) => this.p.save(text), changedBy: () => this.p.changedBy(), focus: (el) => { this.next = el },
      steady: (draw) => { this.p.redraw(draw) }, end: () => { this.end() }, want: wantLine(to, name), hint: topicHint(to, name),
    }, this.now(doc))
    this.body.append(this.edit.element)
    return true
  }

  /** The keyboard goes to the writing: to a topic, or to the phrase. False: nothing is being written. */
  focusEdit(topic?: string): boolean {
    if (!this.edit) return false
    this.next = this.edit.fieldOf(topic)
    this.arrive()
    return true
  }

  /** The drawing is done and the page is held: the keyboard goes where it was asked to, which moves the page only when that is out of sight. */
  arrive(): void {
    // The small issue with no vision has no title: its line that offers takes the keyboard.
    const el = (this.next === this.head && !this.element.contains(this.head) ? this.offer.querySelector('[data-vision]') : this.next) as HTMLTextAreaElement | null | undefined
    this.next = undefined
    if (!el || !this.p.visible()) return
    el.focus({ preventScroll: true })
    if (el.value) el.setSelectionRange?.(el.value.length, el.value.length)
    el.scrollIntoView({ block: 'nearest' })
  }

  /** The writing ended: the reading is back, and the keyboard on what opens it, unless she took it somewhere else meanwhile. */
  private end(): void {
    const at = document.activeElement
    const mine = !at || at === document.body || !at.isConnected || this.element.contains(at)
    this.p.redraw(() => { this.leave() })
    const offer = this.offer.hidden ? null : this.offer.querySelector('[data-vision]') as HTMLElement | null
    this.next = mine ? (this.pencil.hidden ? offer ?? this.head : this.pencil) : undefined
  }

  private leave(): void {
    this.edit?.element.remove()
    this.edit = undefined
    this.stale = true
  }

  private now(doc: IssueDocument): VisionNow {
    const { owner, ownerName, closedAt } = doc.summary
    return { vision: visionOf(doc.description).vision, deliverables: doc.deliverables, closed: closedAt !== undefined, ...(owner ? { owner: nameOf(owner, ownerName) } : {}) }
  }

  dispose(): void {
    this.leave()
    this.clear()
    this.long.dispose()
  }

  private clear(): void {
    if (this.drawn === undefined) return
    this.drawn = undefined
    this.long.release(REST)
    this.topics.clear()
    this.order = []
    this.shown = {}
    this.phrase.replaceChildren()
    this.list.replaceChildren()
    this.rest.replaceChildren()
    this.line.hidden = this.phrase.hidden = this.list.hidden = this.rest.hidden = true
  }

  private toggle(id: string): void {
    const d = this.drawn
    const t = this.topics.get(id)
    const vision = d && visionOf(d.description).vision
    if (!d || !t || !vision) return
    if (!this.opened.delete(id)) this.opened.add(id)
    const view = visionView(vision, d.deliverables, this.opened, (x) => deliverableState(x, d.walk)).topics.find((x) => x.id === id)
    if (view) this.fill(t, view)
  }

  // ---- drawing -----------------------------------------------------------------------------

  /** The line that offers to write it, with the owner to ask only while that agent runs. */
  private paintOffer(doc: IssueDocument): void {
    const { to, toName, owner, ownerName } = doc.summary
    const asks = owner !== undefined && ownerHere(doc.summary) !== undefined && this.p.alive(owner) ? nameOf(owner, ownerName) : undefined
    const want = wantLine(to, nameOf(to, toName))
    const sig = JSON.stringify([want, asks])
    if (sig === this.offerSig) return
    this.offerSig = sig
    const write = button('is-ac', icon('pencil-simple'), VISION_ACT.write)
    write.dataset.vision = 'edit'
    const ask = asks === undefined ? [] : [button('is-ac quiet', `Pedir um rascunho a ${asks}`)]
    for (const b of ask) b.dataset.vision = 'ask'
    this.offer.replaceChildren(make('p', 'is-v0-t', want), make('div', 'is-fb', write, ...ask))
  }

  /** Folded, the phrase in one line. */
  private paintLine(phrase: string, shut: boolean): void {
    this.line.hidden = !shut || phrase === ''
    if (!shut || this.shown.line === phrase) return
    this.shown.line = phrase
    this.line.textContent = this.line.title = phrase
  }

  private paintWho(doc: IssueDocument): void {
    const { to, toName } = doc.summary
    const who = this.p.who(to, nameOf(to, toName))
    const sig = `${to}|${who.key}`
    if (sig === this.whoSig) return
    this.whoSig = sig
    this.who.replaceChildren('de ', who.build())
  }

  /** The before in the phrase and in the topics, while she has it open; what is hidden for being empty shows when there is something of before in it. */
  private paintMarks(): void {
    const has = this.change.mark({ phrase: this.phrase, list: this.list, topics: this.order })
    this.phrase.hidden = (this.shown.phrase ?? '') === '' && !has.phrase
    this.list.hidden = this.order.length === 0 && !has.list
    if (this.drawn) this.drawn.mark = this.change.key
  }

  /** Folded, the head says that somebody changed it: the name is heard, and is in the tip. */
  private paintHead(summary: string, shut: boolean): void {
    const { who, did } = this.change
    const sign = shut && !this.edit && this.change.on
    const sig = JSON.stringify([shut, summary, sign ? [who, did] : 0])
    if (sig === this.headSig) return
    this.headSig = sig
    this.head.setAttribute('aria-expanded', String(!shut))
    const news = sign ? [make('span', 'is-vnw', make('span', 'is-vh', `${who} `), VISION_CHANGE.sign)] : []
    for (const n of news) n.title = `${who} ${did}`
    this.head.replaceChildren(
      icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-sh-t', SECTION_TITLE.vision), ...news,
      ...(summary ? [make('span', 'is-sum', make('span', 'is-sum-t', summary))] : []),
    )
  }

  private paintRest(rest: string): void {
    this.rest.hidden = rest === ''
    if ((this.shown.rest ?? '') === rest) return
    this.shown.rest = rest
    if (rest === '') { this.long.release(REST); this.rest.replaceChildren() } else this.rest.replaceChildren(...this.long.make(REST, rest, 'is-vrt', 0))
  }

  private paintTopics(views: readonly TopicView[]): void {
    const order = views.map((v) => {
      const t = this.topics.get(v.id) ?? this.makeTopic(v)
      this.fill(t, v)
      return t
    })
    for (const t of [...this.topics.values()]) if (!order.includes(t)) { t.li.remove(); this.topics.delete(t.id) }
    order.forEach((t, i) => { const at = this.list.children[i]; if (at !== t.li) this.list.insertBefore(t.li, at ?? null) })
    this.order = order
  }

  private makeTopic(v: TopicView): Topic {
    const strip = this.p.strips.make(v.id)
    const num = make('span', 'is-vn', v.n)
    const text = make('span', 'is-vx')
    const toggle = button('is-vs')
    toggle.dataset.topic = v.id
    toggle.tabIndex = -1
    const el = make('div', 'is-it', num, text, toggle, strip)
    el.dataset.id = v.id
    el.dataset.k = 'topic'
    el.tabIndex = -1
    const t: Topic = { id: v.id, li: make('li', 'is-vli', el), el, strip, num, text, toggle, sig: '' }
    this.topics.set(v.id, t)
    return t
  }

  private fill(t: Topic, v: TopicView): void {
    const sig = JSON.stringify(v)
    if (sig === t.sig) return
    t.sig = sig
    this.p.strips.update(t.strip, v.id)
    t.num.classList.toggle('no', !v.served)
    if (t.textShown !== v.text) { t.textShown = v.text; t.text.replaceChildren(this.p.linkify(v.text)) }
    const open = v.open !== undefined
    t.toggle.replaceChildren(v.count, icon(open ? 'caret-down' : 'caret-right'))
    t.toggle.setAttribute('aria-expanded', String(open))
    t.toggle.title = open ? 'Recolher' : v.served ? 'Ver as entregas deste tópico' : 'Ver o que falta neste tópico'
    t.list?.remove()
    t.list = undefined
    if (!v.open) return
    const list = make('div', 'is-vd', ...(v.open.length > 0 ? v.open.map(delivery) : [make('p', 'is-vd-0', EMPTY_TOPIC)]))
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', 'Entregas do tópico')
    t.list = list
    t.li.append(list)
  }
}
