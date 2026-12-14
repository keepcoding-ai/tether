// The issue's properties, under its title: ONE bar that folds, the notes' "Propriedades" (app/renderer/md-editor/widgets.ts,
// FrontmatterWidget) in look and behaviour, with one difference the drawing settles: these are fields, not YAML, so the folded bar
// shows the main VALUES (state, owner → to, channel) and not the key names. Open, the bar says "▾ Propriedades N" and the table
// under it lists every property with its live value (identity badges, the channel with its menu, the tags, the dates).
//
// Cost follows what is seen: folded (the default), the table does not exist; it is built when the person opens it and dropped when
// she folds it. What does not fit on the folded bar leaves from the last to the first, whole, and is counted ("+N"): the widths are
// read only inside the ResizeObserver's callback (after layout, before any write of ours), then written; one observer per bar, and
// it observes only while the bar is folded. No timers, no document listeners: the two listeners live on the bar's own elements.
import { icon } from '../../../app/renderer/icons.ts'
import { FRONTMATTER_LABEL } from '../../../app/renderer/md-editor/frontmatter-label.ts'
import { USER } from '../rules.ts'
import { valuesThatFit, whenText, type PauseView, type PropView } from './view-rules.ts'

export interface PropBarHost {
  /** The identity badge of an agent and its name (the app's emblem or letter, the engine's mark). */
  chip(id: string, name: string): HTMLElement
  /** The press on the channel's name: the issue's channel comes into view. */
  goChannel(): void
  /** The channel's own menu (tie, swap, untie, create), at the pointer. */
  channelMenu(x: number, y: number): void
  /** The person opened or folded the bar. */
  toggled(open: boolean): void
  now(): number
}

/** The gap between the folded bar's values (CSS `.is-pv-all { gap }`) and the room the "+N" takes. */
const VALUES_GAP = 13
const MORE_ROOM = 26

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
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
  private painted = false
  /** The folded values' widths, read once per paint in the observer's callback (undefined: not read yet). */
  private widths: number[] | undefined
  private fitted = -1
  private observer: ResizeObserver | undefined
  /** What the tests read: how many times the table was built, and how many fits wrote. */
  tableBuilds = 0

  constructor(host: PropBarHost, open: boolean) {
    this.host = host
    this.opened = open
    this.bar.setAttribute('role', 'group')
    this.bar.setAttribute('aria-label', FRONTMATTER_LABEL)
    this.chevron.type = 'button'
    this.chevron.setAttribute('aria-label', FRONTMATTER_LABEL)
    this.more.hidden = true
    this.table.hidden = true
    this.bar.addEventListener('click', (e) => { this.onClick(e, true) })
    this.table.addEventListener('click', (e) => { this.onClick(e, false) })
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
    const menu = t.closest('[data-pv-menu]')
    if (menu) { const r = (menu as HTMLElement).getBoundingClientRect(); this.host.channelMenu(r.left, r.bottom); return }
    if (t.closest('[data-pv-chan]')) { this.host.goChannel(); return }
    // A press on a value is the value's (its own buttons above); the rest of the bar folds and unfolds it, as the notes' bar.
    if (!onBar || (t.closest('.is-pv') && !t.closest('.is-pb-x'))) return
    this.opened = !this.opened
    this.paint()
    this.host.toggled(this.opened)
  }

  private paint(): void {
    const open = this.opened
    this.chevron.textContent = open ? '▾' : '▸'
    this.chevron.title = open ? 'Recolher propriedades' : 'Expandir propriedades'
    this.chevron.setAttribute('aria-expanded', String(open))
    this.bar.classList.toggle('open', open)
    if (open) {
      this.stopFitting()
      this.count.textContent = String(this.props.length)
      this.bar.replaceChildren(this.chevron, this.label, this.count)
      this.paintTable()
      this.table.hidden = false
    } else {
      this.table.hidden = true
      this.table.replaceChildren()
      this.paintValues()
      this.bar.replaceChildren(this.chevron, this.values, this.more)
    }
    this.painted = true
  }

  /** The folded bar's main values; the fit is asked again (an observe always delivers one callback after the next layout). */
  private paintValues(): void {
    const out: HTMLElement[] = []
    for (const p of this.props) {
      if (!p.main) continue
      const cell = make('span', 'is-pv')
      cell.dataset.pr = p.key
      cell.title = p.tip ? `${p.label}, ${p.tip}` : p.label
      if (p.key === 'to') { const arrow = icon('arrow-right'); arrow.classList.add('is-pv-arrow'); cell.append(arrow) }
      cell.append(...this.valueOf(p, false))
      out.push(cell)
    }
    this.values.replaceChildren(...out)
    this.more.hidden = true
    this.widths = undefined
    this.fitted = -1
    this.fit()
  }

  private paintTable(): void {
    this.tableBuilds++
    const dl = make('dl', 'is-prt-dl')
    for (const p of this.props) {
      const row = make('div', 'is-prr')
      row.dataset.pr = p.key
      const dt = make('dt', '', p.label)
      if (p.tip) dt.title = p.tip
      const dd = make('dd', '')
      dd.append(...this.valueOf(p, true))
      row.append(dt, dd)
      dl.append(row)
    }
    this.table.replaceChildren(dl)
  }

  /** One way to draw each kind of value; `full` is the table's (the channel's ▾ menu is there). */
  private valueOf(p: PropView, full: boolean): HTMLElement[] {
    const v = p.value
    switch (v.kind) {
      case 'state': {
        const e = make('span', 'is-pr is-state', v.word)
        e.dataset.stage = v.stage
        e.title = v.tip
        const out = [e]
        const paused = this.pause
        if (paused) {
          const s = make('span', 'is-pr is-pause', paused.text)
          s.dataset.pause = paused.kind
          s.title = paused.tip
          out.push(s)
          if (paused.canReturn) { const b = make('span', 'is-pr is-back', 'pode voltar'); b.title = 'o que a pausa esperava já aconteceu: retome quando quiser'; out.push(b) }
        }
        return out
      }
      case 'agent': return [this.agent(v.id, v.name)]
      case 'channel': {
        if (v.id === undefined) {
          const b = make('button', 'is-pr is-chan-none')
          b.type = 'button'
          b.dataset.pvMenu = '1'
          b.title = 'Ligar a issue a um canal, ou criar um'
          b.setAttribute('aria-haspopup', 'menu')
          b.append(icon('link'), v.word)
          return [b]
        }
        const b = make('button', 'is-pr is-chan')
        b.type = 'button'
        b.dataset.pvChan = '1'
        b.title = p.tip ?? ''
        b.append(icon('chats-circle'), v.word)
        if (!full) return [b]
        const m = make('button', 'is-pv-menu')
        m.type = 'button'
        m.dataset.pvMenu = '1'
        m.title = 'O que fazer com o canal'
        m.setAttribute('aria-label', 'O que fazer com o canal')
        m.setAttribute('aria-haspopup', 'menu')
        m.append(icon('caret-down'))
        return [b, m]
      }
      case 'tags': return v.tags.map((t) => make('span', 'is-pr is-tag', t))
      case 'date': { const e = make('time', 'is-pr is-when', whenText(v.iso, this.host.now())); e.dateTime = v.iso; return [e] }
      case 'desk': { const e = make('span', 'is-pr is-desk', v.word); e.title = p.tip ?? ''; return [e] }
      case 'text': return [make('span', `is-pr is-${p.key === 'workflow' ? 'wfp' : 'txt'}`, v.text)]
    }
  }

  /** The person is "você" with her own mark; an agent is its identity badge. */
  private agent(id: string, name: string): HTMLElement {
    if (id !== USER) return this.host.chip(id, name)
    const e = make('span', 'aid-view is-you')
    e.title = 'você'
    e.append(icon('user'), make('span', 'aid-name', name))
    return e
  }

  // ---- the fit of the folded bar ------------------------------------------------------------------

  private fit(): void {
    if (typeof ResizeObserver === 'undefined') return
    this.observer ??= new ResizeObserver((entries) => { this.onResize(entries[entries.length - 1]!) })
    this.observer.unobserve(this.values)
    this.observer.observe(this.values)
  }

  private stopFitting(): void {
    this.observer?.unobserve(this.values)
  }

  private onResize(entry: ResizeObserverEntry): void {
    if (this.opened || !this.painted) return
    const room = entry.contentRect.width
    if (room <= 0) return
    const cells = [...this.values.children] as HTMLElement[]
    // Read: the widths of the values as painted, all of them shown (each paint shows all and asks again).
    if (this.widths === undefined) {
      const w = cells.map((c) => c.offsetWidth)
      if (w.some((x) => x === 0)) return
      this.widths = w
    }
    const n = valuesThatFit(this.widths, room, VALUES_GAP, MORE_ROOM)
    if (n === this.fitted) return
    // Write.
    this.fitted = n
    cells.forEach((c, i) => { c.hidden = i >= n })
    const left = cells.length - n
    this.more.hidden = left === 0
    if (left > 0) {
      this.more.textContent = `+${left}`
      this.more.title = `Mais ${left}: ${cells.slice(n).map((c) => c.dataset.pr).join(', ')}`
    }
  }
}
