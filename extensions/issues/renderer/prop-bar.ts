// The issue's properties, under its title: ONE bar that folds, the notes' "Propriedades" (app/renderer/md-editor/widgets.ts,
// FrontmatterWidget) in look and behaviour, with one difference the drawing settles: these are fields, not YAML, so the folded bar
// shows the main VALUES (state, owner → to, channel) and not the key names. Open, the bar says "▾ Propriedades N" and the table
// under it lists every property with its live value and what a press on it does.
//
// Cost follows what is seen: folded (the default), the table does not exist; it is built when the person opens it and dropped when
// she folds it. A value is drawn again only when what it says changed (the others keep their element, and the focus in them). What
// does not fit on the folded bar leaves from the last to the first, whole, and is counted ("+N"): the widths are read only inside the
// ResizeObserver's callback (after layout, before any write of ours), then written; one observer per bar, watching only while folded.
// No timers, no document listeners: the listeners live on the bar's own elements.
import { icon } from '../../../app/renderer/icons.ts'
import { markOf } from '../../../app/renderer/agent-identity.ts'
import { identityOf } from '../../../app/renderer/agent-identity-rules.ts'
import { FRONTMATTER_LABEL } from '../../../app/renderer/md-editor/frontmatter-label.ts'
import { beingIdentity } from '../../for-agents/renderer/owner-name.ts'
import { USER } from '../rules.ts'
import { PAUSE_WORD, valuesThatFit, whenText, type PauseView, type PropView } from './view-rules.ts'

export interface PropBarHost {
  /** The identity badge of an agent and its name (the app's emblem or letter, the engine's mark). */
  chip(id: string, name: string): HTMLElement
  /** What the badge shows now: it is drawn again only when this changes. */
  chipKey(id: string, name: string): string
  /** The press on the channel's name: the issue's channel comes into view; the place is where a menu goes when it cannot. */
  goChannel(x: number, y: number): void
  /** The channel's own menu (tie, swap, untie, create), at the pointer. */
  channelMenu(x: number, y: number): void
  /** The press on the state or on the workflow: the section comes into view. */
  goSection(section: 'plan' | 'workflow'): void
  /** The press on a tag: the issues with it. */
  goTag(tag: string): void
  /** The person opened or folded the bar. */
  toggled(open: boolean): void
  now(): number
}

/** The gap between the folded bar's values (CSS `.is-pv-all { gap }`), the bar's own gap after the chevron, the chevron's width (wider for a finger: measured, this one where there is no layout) and the room the "+N" takes. */
const VALUES_GAP = 13
const BAR_GAP = 8
const CHEVRON = 12
const MORE_ROOM = 20

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}
const button = (className: string, title: string, text?: string): HTMLButtonElement => {
  const b = make('button', className, text)
  b.type = 'button'
  b.title = title
  return b
}

interface Cell { sig: string; el: HTMLElement }

/** Makes the children of `parent` exactly `els`, touching only what is out of place (an element that stays keeps the focus in it). */
function place(parent: HTMLElement, els: readonly HTMLElement[]): boolean {
  const wanted = new Set<Element>(els)
  let moved = false
  for (const c of [...parent.children]) if (!wanted.has(c)) { c.remove(); moved = true }
  els.forEach((e, i) => { const at = parent.children[i]; if (at !== e) { parent.insertBefore(e, at ?? null); moved = true } })
  return moved
}

/** The person herself: "você" with the person's circle. */
export function personMark(name: string): HTMLElement {
  const e = make('span', 'aid-view is-you')
  e.title = 'você'
  e.append(markOf(identityOf({ kind: '', name, seed: USER })), make('span', 'aid-name', name))
  return e
}

/** A being, or an agent with no pane to read (asleep, gone, never opened here): its initial in its own hue, then its name, as the app draws one that is live. */
export function agentMark(id: string, name: string): HTMLElement {
  const e = make('span', 'aid-view')
  e.title = name
  const mark = markOf(identityOf({ kind: '', name, seed: id, type: beingIdentity(id)?.type }))
  // The letter is drawn by CSS from data-letter, so it is not in the line's text: a person hears only the name.
  const letter = mark.querySelector<HTMLElement>('.aid-letter')
  if (letter && letter.textContent) {
    letter.dataset.letter = letter.textContent
    letter.textContent = ''
    letter.setAttribute('aria-hidden', 'true')
  }
  e.append(mark, make('span', 'aid-name', name))
  return e
}

export class PropBar {
  /** The bar: ▸ and the main values, or ▾ "Propriedades" and the count. */
  readonly bar = make('div', 'is-pb')
  /** The table under the open bar; empty and hidden while folded. */
  readonly table = make('div', 'is-prt')
  private readonly host: PropBarHost
  private readonly chevron = make('button', 'is-pb-x')
  private readonly values = make('span', 'is-pv-all')
  private readonly more = make('span', 'is-pb-more')
  private readonly label = make('span', 'is-pb-l', FRONTMATTER_LABEL)
  private readonly count = make('span', 'is-pb-n')
  private props: PropView[] = []
  private pause: PauseView | undefined
  private opened = false
  /** The cells in sight, by property: the folded bar's, or the open table's rows. Never both. */
  private cells = new Map<string, Cell>()
  private list: HTMLElement | undefined
  /** The folded values' widths, read once per change in the observer's callback (undefined: not read yet). */
  private widths: number[] | undefined
  private fitted = -1
  private observer: ResizeObserver | undefined
  private watching = false
  /** What the tests read: how many rows of the table and how many values of the folded bar were drawn. */
  readonly drawn = { rows: 0, values: 0 }

  constructor(host: PropBarHost, open: boolean) {
    this.host = host
    this.opened = open
    this.bar.setAttribute('role', 'group')
    this.bar.setAttribute('aria-label', FRONTMATTER_LABEL)
    this.chevron.type = 'button'
    this.chevron.setAttribute('aria-label', FRONTMATTER_LABEL)
    this.more.hidden = true
    this.table.hidden = true
    this.bar.append(this.chevron, this.label, this.count, this.values, this.more)
    this.bar.addEventListener('click', (e) => { this.onClick(e, true) })
    this.table.addEventListener('click', (e) => { this.onClick(e, false) })
    const context = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('[data-pv-chan]')) return
      e.preventDefault()
      e.stopPropagation()
      this.host.channelMenu(e.clientX, e.clientY)
    }
    this.bar.addEventListener('contextmenu', context)
    this.table.addEventListener('contextmenu', context)
  }

  get open(): boolean { return this.opened }

  /** The properties and the pause in force; paints the bar (and the table, when open). Called when the summary changed. */
  set(props: PropView[], pause: PauseView | undefined): void {
    this.props = props
    this.pause = pause
    this.paint()
  }

  setOpen(open: boolean): void {
    if (open === this.opened) return
    this.opened = open
    this.paint()
  }

  dispose(): void {
    this.observer?.disconnect()
    this.observer = undefined
  }

  private onClick(e: MouseEvent, onBar: boolean): void {
    const t = e.target as HTMLElement
    const on = (selector: string): HTMLElement | null => t.closest(selector)
    const below = (b: HTMLElement): [number, number] => { const r = b.getBoundingClientRect(); return [r.left, r.bottom + 4] }
    const menu = on('[data-pv-menu]')
    if (menu) { this.host.channelMenu(...below(menu)); return }
    const channel = on('[data-pv-chan]')
    if (channel) { this.host.goChannel(...below(channel)); return }
    const section = on('[data-pv-sec]')
    if (section) { this.host.goSection(section.dataset.pvSec === 'workflow' ? 'workflow' : 'plan'); return }
    const tag = on('[data-pv-tag]')
    if (tag) { this.host.goTag(tag.dataset.pvTag!); return }
    // A press on a value is the value's; the rest of the bar folds and unfolds it, as the notes' bar.
    if (!onBar || on('.is-pv')) return
    this.setOpen(!this.opened)
    this.host.toggled(this.opened)
  }

  private paint(): void {
    const open = this.opened
    if (this.bar.classList.contains('open') !== open) this.cells.clear()
    this.chevron.textContent = open ? '▾' : '▸'
    this.chevron.title = open ? 'Recolher propriedades' : 'Expandir propriedades'
    this.chevron.setAttribute('aria-expanded', String(open))
    this.bar.classList.toggle('open', open)
    this.label.hidden = this.count.hidden = !open
    this.values.hidden = open
    this.table.hidden = !open
    if (open) {
      this.unwatch()
      this.more.hidden = true
      this.values.replaceChildren()
      this.count.textContent = String(this.props.length)
      if (!this.list) { this.list = make('dl', 'is-prt-dl'); this.table.append(this.list) }
      place(this.list, this.props.map((p) => this.cell(p, () => this.row(p))))
    } else {
      this.list?.remove()
      this.list = undefined
      const moved = place(this.values, this.props.filter((p) => p.main).map((p) => this.cell(p, () => this.value(p))))
      if (moved) {
        // All shown and whole until the next measure (which comes after the layout and before the frame is drawn).
        for (const c of [...this.values.children]) (c as HTMLElement).hidden = false
        this.values.classList.remove('solo', 'keeps')
        this.more.hidden = true
        this.widths = undefined
        this.fitted = -1
        this.unwatch()
      }
      this.watch()
    }
    for (const key of [...this.cells.keys()]) if (!this.props.some((p) => p.key === key)) this.cells.delete(key)
  }

  /** The element of a property: the one it has while what it says is the same, else a new one. */
  private cell(p: PropView, draw: () => HTMLElement): HTMLElement {
    const sig = JSON.stringify([p.label, p.tip, p.value, p.value.kind === 'date' ? whenText(p.value.iso, this.host.now()) : '', p.value.kind === 'agent' ? this.host.chipKey(p.value.id, p.value.name) : '', p.key === 'state' ? this.pause : undefined])
    const had = this.cells.get(p.key)
    if (had?.sig === sig) return had.el
    const el = draw()
    this.cells.set(p.key, { sig, el })
    return el
  }

  /** One of the folded bar's main values. */
  private value(p: PropView): HTMLElement {
    this.drawn.values++
    const cell = make('span', 'is-pv')
    cell.dataset.pr = p.key
    cell.title = p.tip ? `${p.label}, ${p.tip}` : p.label
    if (p.key === 'to') cell.append(icon('arrow-right', 'is-pv-arrow'))
    cell.append(...this.valueOf(p, false))
    return cell
  }

  /** One row of the open table. */
  private row(p: PropView): HTMLElement {
    this.drawn.rows++
    const row = make('div', 'is-prr')
    row.dataset.pr = p.key
    const dt = make('dt', '', p.label)
    if (p.tip) dt.title = p.tip
    const dd = make('dd', '')
    dd.append(...this.valueOf(p, true))
    row.append(dt, dd)
    return row
  }

  /** One way to draw each kind of value; `full` is the table's (the channel's ▾ menu is there). */
  private valueOf(p: PropView, full: boolean): HTMLElement[] {
    const v = p.value
    switch (v.kind) {
      case 'state': {
        const b = button('is-pv-b', `${v.tip}\nClique: ir para o plano`)
        b.dataset.pvSec = 'plan'
        const e = make('span', 'is-pr is-state', v.word)
        e.dataset.stage = v.stage
        b.append(e)
        const paused = this.pause
        if (!paused) return [b]
        const s = make('span', 'is-pr is-state is-pause')
        s.dataset.pause = paused.kind
        s.title = paused.tip
        s.append(icon(paused.kind === 'suspended' ? 'pause' : 'moon'), PAUSE_WORD[paused.kind])
        // Impeded, the line under the title has the state and its turn: the folded bar says only the pause.
        const state = v.stage === 'impeded' && !full ? [] : [b]
        if (!paused.canReturn) return [...state, s]
        const back = make('span', 'is-pr is-back', 'pode voltar')
        back.title = 'o que a pausa esperava já aconteceu: retome quando quiser'
        return [...state, s, back]
      }
      case 'agent': return [this.agent(v.id, v.name)]
      case 'channel': {
        if (v.id === undefined) {
          const b = button('is-pr is-lnk is-chan-none', 'Ligar a issue a um canal, ou criar um')
          b.dataset.pvMenu = '1'
          b.setAttribute('aria-haspopup', 'menu')
          b.append(icon('link'), v.word)
          return [b]
        }
        const b = button('is-pr is-lnk is-chan', `Ir para ${v.word}. Botão direito: trocar de canal ou desligar dele`)
        b.dataset.pvChan = '1'
        b.append(icon('chats-circle'), v.word)
        if (!full) return [b]
        const m = button('is-pv-menu', 'O que fazer com o canal')
        m.dataset.pvMenu = '1'
        m.setAttribute('aria-label', 'O que fazer com o canal')
        m.setAttribute('aria-haspopup', 'menu')
        m.append(icon('caret-down'))
        return [b, m]
      }
      case 'tags': return v.tags.map((t) => { const b = button('is-pr is-tag', 'Ver as issues com esta tag', t); b.dataset.pvTag = t; return b })
      case 'date': { const e = make('time', 'is-pr is-when', whenText(v.iso, this.host.now())); e.dateTime = v.iso; return [e] }
      case 'desk': return [make('span', 'is-pr is-desk', v.word)]
      case 'workflow': { const b = button('is-pr is-lnk is-wfp', 'Ir para workflow', v.text); b.dataset.pvSec = 'workflow'; return [b] }
    }
  }

  /** The person is "você" with her own mark; an agent is its identity badge. */
  private agent(id: string, name: string): HTMLElement {
    return id === USER ? personMark(name) : this.host.chip(id, name)
  }

  // ---- the fit of the folded bar ------------------------------------------------------------------

  /** The bar is what is watched: its width does not follow what the fit hides. An observe always delivers one callback after the next layout. */
  private watch(): void {
    if (this.watching || typeof ResizeObserver === 'undefined') return
    this.watching = true
    this.observer ??= new ResizeObserver((entries) => { this.onResize(entries[entries.length - 1]!.contentRect.width) })
    this.observer.observe(this.bar)
  }

  private unwatch(): void {
    if (!this.watching) return
    this.watching = false
    this.observer?.unobserve(this.bar)
  }

  private onResize(width: number): void {
    if (this.opened || width <= 0) return
    const cells = [...this.values.children] as HTMLElement[]
    // Read: the widths of the values, all of them shown and whole (a value drawn anew asks again).
    if (this.widths === undefined) {
      const w = cells.map((c) => c.offsetWidth)
      if (w.some((x) => x === 0)) return
      this.widths = w
    }
    const rest = (this.chevron.offsetWidth || CHEVRON) + BAR_GAP
    // The owner is never dropped: with it second, two values stay and its name gives way.
    const keep = cells[1]?.dataset.pr === 'owner' ? 2 : 1
    const n = valuesThatFit(this.widths, width - rest, VALUES_GAP, MORE_ROOM, keep)
    if (n === this.fitted) return
    // Write.
    this.fitted = n
    cells.forEach((c, i) => { c.hidden = i >= n })
    this.values.classList.toggle('solo', n === 1)
    this.values.classList.toggle('keeps', keep === 2 && n === 2)
    const left = cells.length - n
    this.more.hidden = left === 0
    if (left > 0) {
      this.more.textContent = `+${left}`
      this.more.title = `Mais ${left}: ${this.props.filter((p) => p.main).slice(n).map((p) => p.label).join(', ')}`
    }
  }
}
