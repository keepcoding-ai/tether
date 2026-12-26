// The going of the issues to the folder that travels, on the pad: the band over the list, and the view it opens (the texts that wait for
// an answer, how far it is, the summary of the end). What it says is travel-rules.ts; what it knows, travel-watch.ts. Nothing here
// holds the text of a finding, and none comes from the daemon.
// The view may have hundreds of findings: a card per issue keeps its element and is drawn again only when it says something else, a long
// list opens folded, and what is past the first ones is made when she asks. The title of an issue is asked only for a card on the page.
import { icon } from '../../../app/renderer/icons.ts'
import type { FindingView, MigrationState } from '../daemon/travel.ts'
import {
  countRows, emptyOf, bandOf, farOf, groupCount, groupName, groupsOf, hasAnswers, lateWords, leftGroups, leftToAnswer, linkItem, placeWords, takenWords, TRAVEL, unreadWords,
  type Band, type Far, type FindingGroup,
} from './travel-rules.ts'
import type { TravelWatch } from './travel-watch.ts'
import { plural } from './view-rules.ts'

/** Cards made at once, rows of a card at once, and from how many texts on the cards open folded (but the first). */
const CARDS = 20
const ROWS = 10
const FOLD_FROM = 24
/** Names shown of what stayed for one reason. */
const NAMES = 12

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (className: string, act: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.t = act
  return b
}
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** How far a step is: a bar when there is a total, and its words. */
export function farEl(far: Far): HTMLElement {
  const box = make('div', 'ip-tp')
  if (far.part !== undefined) {
    const bar = make('div', 'ip-tp-b')
    const fill = make('i', '')
    fill.style.width = `${Math.round(far.part * 100)}%`
    bar.append(fill)
    bar.setAttribute('role', 'progressbar')
    bar.setAttribute('aria-label', far.text)
    bar.setAttribute('aria-valuemin', '0')
    bar.setAttribute('aria-valuemax', '100')
    bar.setAttribute('aria-valuenow', String(Math.round(far.part * 100)))
    box.append(bar)
  }
  box.append(make('span', 'ip-tp-t', far.text))
  return box
}

/** The band's element for what it says now; the pad's own click listener hears its two buttons (`data-a`). */
export function bandEl(b: Band): HTMLElement {
  const e = make('div', 'ip-tb')
  e.dataset.kind = b.kind
  e.setAttribute('role', 'group')
  e.setAttribute('aria-label', b.title)
  const main = make('div', 'ip-tb-m', make('p', 'ip-tb-t', b.title), ...b.lines.map((l) => make('p', 'ip-tb-l', l)), ...(b.far ? [farEl(b.far)] : []))
  e.append(icon(b.kind === 'findings' ? 'shield-warning' : b.kind === 'over' ? 'check' : b.kind === 'stopped' ? 'pause-circle' : 'arrows-left-right'), main)
  const act = (name: string, className: string, ...kids: (Node | string)[]): HTMLButtonElement => { const x = make('button', className, ...kids); x.type = 'button'; x.dataset.a = name; return x }
  if (b.go) e.append(act('travel', b.kind === 'findings' ? 'ip-btn pri' : 'ip-btn', b.go))
  if (b.dismiss) { const x = act('travel-x', 'ip-ic', icon('x')); x.title = TRAVEL.dismiss; x.setAttribute('aria-label', TRAVEL.dismiss); e.append(x) }
  return e
}

export interface TravelPorts {
  watch: Pick<TravelWatch, 'brief' | 'state' | 'need' | 'answer' | 'onDidChange'>
  now(): number
  /** The title of an issue or the name of a workflow, read now; undefined when it cannot be. */
  title(kind: FindingGroup['kind'], id: string): Promise<string | undefined>
  /** Opens the issue (at `item`) or the workflow. */
  open(kind: FindingGroup['kind'], id: string, item: string | undefined): void
}

class Card {
  readonly el = make('section', 'ip-tg')
  g: FindingGroup
  open: boolean
  rows = ROWS
  title: string | undefined
  error = ''
  private sig = ''

  constructor(g: FindingGroup, open: boolean) {
    this.g = g
    this.open = open
    this.el.dataset.g = g.id
  }

  paint(busy: boolean): void {
    const { g } = this
    const sig = JSON.stringify([g, this.open, this.rows, this.title, this.error])
    if (sig !== this.sig) {
      this.sig = sig
      const at = document.activeElement as HTMLElement | null
      const held = at && this.el.contains(at) ? `${at.dataset.t}|${at.dataset.f ?? ''}` : undefined
      this.draw()
      if (held !== undefined) (this.buttons().find((b) => `${b.dataset.t}|${b.dataset.f ?? ''}` === held) ?? this.buttons()[0])?.focus({ preventScroll: true })
    }
    for (const b of this.buttons()) if (b.dataset.t === 'hide' || b.dataset.t === 'allow') b.disabled = busy
  }

  private buttons(): HTMLButtonElement[] { return [...this.el.querySelectorAll<HTMLButtonElement>('[data-t]')] }

  private draw(): void {
    const { g } = this
    const name = groupName(g, this.title)
    const spoken = `${name.no}${name.title ? ` ${name.title}` : ''}`
    this.el.setAttribute('aria-label', spoken)
    const caret = make('span', 'ip-gc', icon('caret-right'))
    const head = button(`ip-g${this.open ? ' open' : ''}`, 'fold', caret, make('span', 'ip-no', name.no), make('span', 'ip-gt', name.title), make('span', 'ip-gn', groupCount(g)))
    head.setAttribute('aria-expanded', String(this.open))
    const out: HTMLElement[] = [head]
    // One answer for all of the issue, there with the card folded too.
    if (g.items.length > 1) {
      const all = (act: 'hide' | 'allow', text: string): HTMLButtonElement => {
        const b = button('ip-btn', act, text)
        b.setAttribute('aria-label', `${text}: ${spoken}`)
        return b
      }
      out.push(make('div', 'ip-ta', all('hide', g.kind === 'issue' ? TRAVEL.hideAll : TRAVEL.hideAllFlow), all('allow', TRAVEL.allowAll)))
    }
    if (this.error) { const p = make('p', 'ip-te', this.error); p.setAttribute('role', 'alert'); out.push(p) }
    if (this.open) {
      const list = make('ul', 'ip-tl', ...g.items.slice(0, this.rows).map((f) => this.row(f)))
      out.push(list)
      const more = g.items.length - this.rows
      if (more > 0) out.push(button('ip-lnk', 'rows', `Mostrar mais ${Math.min(more, ROWS)} de ${g.items.length}`))
    }
    this.el.replaceChildren(...out)
  }

  private row(f: FindingView): HTMLElement {
    const place = placeWords(f)
    const link = button('ip-lnk', 'open', TRAVEL.open)
    link.dataset.f = f.id
    link.setAttribute('aria-label', `${TRAVEL.open}: ${place}`)
    const choice = (act: 'hide' | 'allow', text: string): HTMLButtonElement => {
      const on = f.answer === act
      const b = button(`ip-btn${on ? ' on' : ''}`, act, ...(on ? [icon('check')] : []), text)
      b.dataset.f = f.id
      b.setAttribute('aria-pressed', String(on))
      b.setAttribute('aria-label', `${text}: ${place}`)
      return b
    }
    const said = f.answer === undefined ? [] : [make('span', 'ip-ts', f.answer === 'hide' ? TRAVEL.hidden : TRAVEL.allowed)]
    const row = make('li', `ip-tf${f.answer ? ' said' : ''}`,
      make('div', 'ip-tw', make('b', '', place), make('span', 'ip-tk', f.words), link), make('div', 'ip-ta', choice('hide', TRAVEL.hide), choice('allow', TRAVEL.allow), ...said))
    return row
  }
}

export class TravelView {
  readonly element = make('div', 'ip-tv')
  private readonly p: TravelPorts
  private readonly head = make('div', 'ip-tv-h')
  private readonly list = make('div', 'ip-tv-l')
  /** "Levar agora", once each text has its answer: it stays in sight at the foot of the list. */
  private readonly foot = make('div', 'ip-tv-g')
  private readonly end = make('div', 'ip-tv-e')
  private goError = ''
  private readonly cards = new Map<string, Card>()
  private readonly more = button('ip-cmore', 'cards')
  /** The last whole answer: it stays on the page while the next one is read. */
  private shown: MigrationState | undefined
  private cardsMade = CARDS
  private busy = false
  private visible = false
  private disposed = false
  private readonly sigs = new Map<HTMLElement, string>()
  private readonly sub: { dispose(): void }

  constructor(p: TravelPorts) {
    this.p = p
    this.element.tabIndex = -1
    this.element.setAttribute('role', 'region')
    this.element.setAttribute('aria-label', 'Como as issues viajam')
    this.element.append(this.head, this.list, this.more, this.foot, this.end)
    this.element.addEventListener('click', this.onClick)
    this.sub = p.watch.onDidChange(() => { this.refresh() })
    this.paint()
  }

  setVisible(v: boolean): void { if (this.visible === v) return; this.visible = v; if (v) this.refresh() }
  focus(): void { this.element.focus({ preventScroll: true }) }

  /** The lists are asked for only while she looks. */
  private refresh(): void {
    if (this.disposed || !this.visible) return
    if (!this.p.watch.state()) void this.p.watch.need()
    this.paint()
  }

  private paint(): void {
    const s = this.shown = this.p.watch.state() ?? this.shown
    const e = this.p.watch.brief() ?? s
    const list = s && e && !e.moving && hasAnswers(e) ? s.findings : []
    this.paintHead(e, s, list)
    this.paintCards(list)
    this.paintFoot(list.length > 0 && e?.ready === true, e?.record === 'new')
    this.paintEnd(e, s)
  }

  /** Redone only when what it says changed. */
  private put(at: HTMLElement, sig: unknown, draw: () => Node[]): void {
    const text = JSON.stringify(sig)
    if (this.sigs.get(at) === text) return
    this.sigs.set(at, text)
    at.replaceChildren(...draw())
  }

  private paintHead(e: ReturnType<TravelPorts['watch']['brief']>, s: MigrationState | undefined, list: readonly FindingView[]): void {
    if (list.length > 0) {
      const unread = s!.unread
      const left = leftToAnswer(list)
      const travelled = e?.record === 'new'
      const ready = e?.ready === true
      this.put(this.head, ['findings', unread, left, travelled, ready], () => [
        make('h3', '', 'Textos que parecem segredos'), make('p', '', TRAVEL.looked), make('p', '', TRAVEL.mayMiss), make('p', '', TRAVEL.hideMeans),
        ...(unread > 0 ? [make('p', '', unreadWords(unread))] : []), ...(ready ? [] : [make('p', 'ip-tv-w', travelled ? TRAVEL.rest : TRAVEL.oneWay)]), this.status(left),
      ])
      return
    }
    // What the band says is said here too: the view has no band over it.
    const now = this.p.now()
    const box = e && (emptyOf(e, now) ?? (e.record === 'new' ? undefined : bandOf(e, { now, seen: true })))
    this.put(this.head, ['state', box, e === undefined], () => (box
      ? [make('h3', '', box.title), ...box.lines.map((l) => make('p', '', l)), ...(box.far ? [farEl(box.far)] : [])]
      : e?.record === 'new' ? [] : [make('p', '', e ? TRAVEL.today : 'Lendo…')]))
  }
  private status(text: string): HTMLElement { const p = make('p', 'ip-tv-s', text); p.setAttribute('role', 'status'); return p }

  private paintFoot(ready: boolean, travelled: boolean): void {
    if (!ready) this.goError = ''
    this.foot.hidden = !ready
    this.put(this.foot, ready && [travelled, this.goError], () => {
      if (!ready) return []
      const error = make('p', 'ip-te', this.goError)
      error.setAttribute('role', 'alert')
      return [make('p', '', travelled ? TRAVEL.restGo : TRAVEL.oneWay), button('ip-btn pri', 'go', TRAVEL.go), ...(this.goError ? [error] : [])]
    })
    const go = this.foot.querySelector<HTMLButtonElement>('[data-t]')
    if (go) go.disabled = this.busy
  }

  private paintCards(list: readonly FindingView[]): void {
    const groups = groupsOf(list)
    const ids = new Set(groups.map((g) => g.id))
    for (const [id, c] of this.cards) if (!ids.has(id)) { c.el.remove(); this.cards.delete(id) }
    groups.slice(0, this.cardsMade).forEach((g, i) => {
      let c = this.cards.get(g.id)
      if (c) c.g = g
      else {
        this.cards.set(g.id, c = new Card(g, i === 0 || list.length < FOLD_FROM))
        if (!g.secretTitle) this.askTitle(c)
      }
      if (this.list.children[i] !== c.el) this.list.insertBefore(c.el, this.list.children[i] ?? null)
      c.paint(this.busy)
    })
    const rest = groups.length - this.cardsMade
    this.more.hidden = rest <= 0
    if (rest > 0) this.more.textContent = `Mostrar mais ${Math.min(rest, CARDS)} de ${groups.length}`
  }

  private askTitle(c: Card): void {
    this.p.title(c.g.kind, c.g.id).then((t) => { if (this.disposed || t === undefined) return; c.title = t; c.paint(this.busy) }, () => { /* the number names it */ })
  }

  private paintEnd(e: ReturnType<TravelPorts['watch']['brief']>, s: MigrationState | undefined): void {
    const over = s && e?.record === 'new' && !e.moving ? s : undefined
    this.put(this.end, over && [over.on, over.counts, over.left, over.unread, over.taken, over.late], () => {
      if (!over) return []
      const out: Node[] = [make('h3', '', TRAVEL.over), make('p', '', TRAVEL.overNow)]
      if (!over.on) out.push(make('p', '', TRAVEL.off))
      if (over.counts) {
        const cell = (tag: 'td' | 'th', text: string, scope?: string): HTMLElement => { const c = make(tag, '', text); if (scope) c.setAttribute('scope', scope); return c }
        const table = make('table', 'ip-tt', make('thead', '', make('tr', '', cell('td', ''), cell('th', 'No original', 'col'), cell('th', 'Na pasta que viaja', 'col'))),
          make('tbody', '', ...countRows(over.counts).map((r) => make('tr', '', cell('th', r.label, 'row'), cell('td', String(r.old)), cell('td', r.new === undefined ? 'sem conta' : String(r.new))))))
        out.push(table)
      }
      const late = lateWords(over.late)
      if (late) out.push(make('h4', '', 'Feito por um tether mais antigo'), make('p', '', `Ele ainda escreve no original. ${late}`))
      if (over.left.length > 0) {
        out.push(make('h4', '', 'O que ficou só nesta máquina'))
        for (const g of leftGroups(over.left)) out.push(this.leftEl(g.words, g.names))
      }
      if (over.unread > 0) out.push(make('h4', '', 'Anexos que ninguém olhou por dentro'), make('p', '', unreadWords(over.unread).replace('viaja como está', 'viajou como estava').replace('viajam como estão', 'viajaram como estavam')))
      if (over.taken.length > 0) {
        out.push(make('h4', '', 'Números que podem se repetir'), make('p', '', `Outra máquina já usava números nesta faixa: ${takenWords(over.taken)}. Duas issues podem ter o mesmo número; ao abrir pelo número, o tether pergunta qual delas.`))
      }
      return out
    })
  }

  private leftEl(why: string, names: readonly string[]): HTMLElement {
    const box = make('details', 'ip-tr', make('summary', '', make('span', 'ip-gc', icon('caret-right')), make('span', '', `${plural(names.length, 'coisa', 'coisas')}: ${why}`)))
    const list = make('ul', '', ...names.slice(0, NAMES).map((n) => make('li', '', n)))
    if (names.length > NAMES) {
      const all = button('ip-lnk', 'names', `Mostrar as outras ${names.length - NAMES}`)
      all.addEventListener('click', () => { all.remove(); list.append(...names.slice(NAMES).map((n) => make('li', '', n))) })
      box.append(list, all)
    } else box.append(list)
    return box
  }

  private readonly onClick = (ev: MouseEvent): void => {
    const b = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-t]')
    if (!b) return
    const act = b.dataset.t
    if (act === 'cards') { this.cardsMade += CARDS; this.paint(); return }
    if (act === 'go') { void this.go(); return }
    const card = this.cards.get(b.closest<HTMLElement>('[data-g]')?.dataset.g ?? '')
    if (!card) return
    if (act === 'fold') { card.open = !card.open; card.paint(this.busy) }
    else if (act === 'rows') { card.rows += ROWS; card.paint(this.busy) }
    else if (act === 'open') { const f = card.g.items.find((x) => x.id === b.dataset.f); if (f) this.p.open(card.g.kind, card.g.id, linkItem(f)) }
    else if (act === 'hide' || act === 'allow') void this.answer(card, act, b.dataset.f === undefined ? card.g.items.map((f) => f.id) : [b.dataset.f])
  }

  private async answer(card: Card, how: 'hide' | 'allow', ids: string[]): Promise<void> {
    if (this.busy) return
    // The same answer again would write nothing.
    const fresh = ids.filter((id) => card.g.items.some((f) => f.id === id && f.answer !== how))
    if (fresh.length === 0) return
    card.error = ''
    this.goError = ''
    await this.send({ [how]: fresh }, (why) => { card.error = `Não consegui gravar a resposta: ${why}` })
  }

  private async go(): Promise<void> {
    if (this.busy) return
    this.goError = ''
    await this.send({ go: true }, (why) => { this.goError = `Não consegui levar agora: ${why}` })
  }

  private async send(what: Parameters<TravelWatch['answer']>[0], failed: (why: string) => void): Promise<void> {
    this.busy = true
    this.paint()
    try { await this.p.watch.answer(what) } catch (e) {
      failed(words(e))
      void this.p.watch.need()
    }
    this.busy = false
    if (this.disposed) return
    this.paint()
    // The cards may all be gone, with the keyboard: the issues are on their way.
    const at = document.activeElement as HTMLElement | null
    if (this.visible && this.cards.size === 0 && (!at || at === document.body || !at.isConnected)) this.focus()
  }

  dispose(): void {
    this.disposed = true
    this.sub.dispose()
    this.element.removeEventListener('click', this.onClick)
    this.cards.clear()
    this.element.remove()
  }
}
