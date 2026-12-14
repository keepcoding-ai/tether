// The issue's vision on its tab, the first section: the phrase, the topics with the deliverables that serve each one, and whatever else
// its text says. Reading only. The list (sections.ts) holds it: it draws it inside its own steady(), counts its topics among the rows
// (focus, links, the signs of an item) and hands it the presses. This file makes the elements and touches only what changed: a topic
// keeps its element while its id is there, and opening one redoes that topic alone.
import { icon } from '../../../app/renderer/icons.ts'
import type { PlanView } from '../plan-walk.ts'
import type { Deliverable, IssueDocument } from '../schema.ts'
import { SECTION_TITLE } from '../words.ts'
import type { ItemStrips } from './item-strip.ts'
import { LongAnswers } from './long-answer.ts'
import { packageMark, STATE_ICON } from './marks.ts'
import { deliverableState, nameOf } from './view-rules.ts'
import { visionOf, visionView, type ShownState, type TopicDelivery, type TopicView } from './vision-view-rules.ts'

export interface VisionPorts {
  linkify(text: string): Node
  /** The signs at the end of every topic, as in any item. */
  strips: ItemStrips
  /** Whose vision it is: the badge the tab draws for a person or an agent. `key` changes when the badge does. */
  who(id: string, name: string): { key: string; build(): HTMLElement }
}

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
  private readonly topics = new Map<string, Topic>()
  private readonly opened = new Set<string>()
  /** What the section was drawn with. */
  private drawn: { description: string; deliverables: readonly Deliverable[]; walk: PlanView; shut: boolean } | undefined
  private headSig = ''
  private whoSig = ''
  private shown: { phrase?: string; line?: string; rest?: string } = {}
  private order: Topic[] = []

  constructor(p: VisionPorts) {
    this.p = p
    this.long = new LongAnswers((t) => p.linkify(t), { more: 'mais', less: 'menos' })
    this.element.dataset.sec = 'vision'
    this.head.dataset.sec = 'vision'
    this.line.dataset.fold = 's:vision'
    this.line.tabIndex = -1
    // Without its marks a list is no list for some screen readers: the role says it again.
    this.list.setAttribute('role', 'list')
    this.list.setAttribute('aria-label', 'Tópicos da visão')
    this.body.append(this.phrase, this.list, this.rest)
    this.element.append(make('div', 'is-shd', this.head, this.who), this.line, this.body)
  }

  /** The topics in the page, in order; none while the section is folded. */
  get rows(): readonly VisionRow[] { return this.drawn === undefined || this.drawn.shut ? [] : this.order }

  /** What may be in sight, from the top, for the list to hold the page by. */
  anchors(): readonly HTMLElement[] {
    if (this.drawn === undefined || this.drawn.shut) return []
    return [...(this.phrase.hidden ? [] : [this.phrase]), ...this.order.map((t) => t.li)]
  }

  /** The document as it is now; false: there is no vision to show. Only what changed is written. */
  update(doc: IssueDocument, walk: PlanView, shut: boolean): boolean {
    const { vision } = visionOf(doc.description)
    if (!vision) { this.clear(); return false }
    this.paintWho(doc)
    const d = this.drawn
    if (d && d.description === doc.description && d.deliverables === doc.deliverables && d.walk === walk && d.shut === shut) return true
    this.drawn = { description: doc.description, deliverables: doc.deliverables, walk, shut }
    for (const id of [...this.opened]) if (!vision.topics.some((t) => t.id === id)) this.opened.delete(id)
    const view = visionView(vision, doc.deliverables, this.opened, (x) => deliverableState(x, walk))
    this.paintHead(view.summary, shut)
    this.body.hidden = shut
    this.line.hidden = !shut || view.phrase === ''
    if (shut) {
      if (this.shown.line !== view.phrase) { this.shown.line = view.phrase; this.line.textContent = view.phrase; this.line.title = view.phrase }
      return true
    }
    // One column when there is nothing to put beside: no topics, or only topics.
    this.body.classList.toggle('solo', view.topics.length === 0 || (view.phrase === '' && view.rest === ''))
    this.phrase.hidden = view.phrase === ''
    if (this.shown.phrase !== view.phrase) { this.shown.phrase = view.phrase; this.phrase.replaceChildren(this.p.linkify(view.phrase)) }
    this.paintTopics(view.topics)
    this.paintRest(view.rest)
    return true
  }

  /** A press that is this section's: what was pressed and the drawing it asks for, which the list makes with the page held by it. */
  press(target: HTMLElement): { el: HTMLElement; draw(): void } | undefined {
    const topic = target.closest('[data-topic]') as HTMLElement | null
    if (topic) return { el: topic, draw: () => { this.toggle(topic.dataset.topic!) } }
    const more = target.closest('[data-more]') as HTMLElement | null
    return more?.dataset.more === REST ? { el: more, draw: () => { this.long.toggle(REST) } } : undefined
  }

  dispose(): void {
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
    this.list.replaceChildren()
    this.rest.replaceChildren()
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

  private paintWho(doc: IssueDocument): void {
    const { to, toName } = doc.summary
    const who = this.p.who(to, nameOf(to, toName))
    const sig = `${to}|${who.key}`
    if (sig === this.whoSig) return
    this.whoSig = sig
    this.who.replaceChildren('de ', who.build())
  }

  private paintHead(summary: string, shut: boolean): void {
    const sig = `${shut}|${summary}`
    if (sig === this.headSig) return
    this.headSig = sig
    this.head.setAttribute('aria-expanded', String(!shut))
    this.head.replaceChildren(
      icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-sh-t', SECTION_TITLE.vision),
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
    this.list.hidden = views.length === 0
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
