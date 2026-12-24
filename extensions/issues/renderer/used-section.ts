// The section "Recursos" of the issue's tab: what the issue uses on the machine, after "Anexos". What each row says and the order are
// used-view-rules.ts's; here is the DOM. A name opens and shuts "Como se desfaz"; a folder's or a file's place opens the folder in the
// system's file manager; what ended well stays in one line that opens. Which names and whether that line are open live as long as the
// tab does. One click listener on the section, no request, no timer; the pane feeds it only in sight and only when something it reads
// changed. No news marks and no markdown blocks here.
import { icon } from '../../../app/renderer/icons.ts'
import type { LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import { SECTION_TITLE, USED_VIEW } from '../words.ts'
import { attachGesture, attachTip } from './block-rules.ts'
import type { ItemStrips } from './item-strip.ts'
import { USED_ICON, usedView, type CleanRow, type UsedInput, type UsedRow, type UsedView } from './used-view-rules.ts'

export interface UsedPorts {
  /** Opens a folder in the system's file manager; absent, a place is plain text. */
  openFolder?(path: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Opens an attachment as its row in "Anexos" does; absent, its name is plain text. */
  openFile?(name: string, how: LinkHow): void
  /** Cmd is the link key on macOS. */
  mac: boolean
  /** Right click on a row, at page coordinates: the item's menu. */
  onMenu(item: string, at: { x: number; y: number }): void
  strips: ItemStrips
  /** The line under the header for what was refused. */
  say(text: string | undefined): void
  now(): number
  /** Open by default; the pane keeps what the person chose. */
  folded(): boolean
  toggle(): void
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** A button of this section: `does` is what the one listener reads. */
const press = (className: string, does: string, text?: string): HTMLButtonElement => {
  const b = make('button', className, text)
  b.type = 'button'
  b.dataset.used = does
  return b
}

const caretOf = (open: boolean): SVGSVGElement => icon(open ? 'caret-down' : 'caret-right', 'is-car')

export class UsedSection {
  readonly element = make('section', 'is-fs used')
  private readonly p: UsedPorts
  private readonly head = press('is-fh', 'head')
  private readonly body = make('div', 'is-fbd')
  private readonly more = press('is-rs-more', 'clean')
  private readonly rows = new Map<string, { el: HTMLElement; sig: string }>()
  private input: Omit<UsedInput, 'now'> | undefined
  private view: UsedView | undefined
  /** The names open ("Como se desfaz") and the line of what ended well. Not kept: a new tab starts shut. */
  private readonly open = new Set<string>()
  private cleanOpen = false
  private drawn: string | undefined
  private disposed = false
  private readonly click = (e: Event): void => { this.onClick(e as MouseEvent) }
  private readonly aux = (e: Event): void => { const m = e as MouseEvent; if (m.button === 1) this.file(m) }
  private readonly down = (e: Event): void => { const m = e as MouseEvent; if (m.button === 1 && doesOf(m.target) === 'file') m.preventDefault() }
  private readonly context = (e: Event): void => {
    const m = e as MouseEvent
    const id = rowOf(m.target)
    if (id === undefined) return
    m.preventDefault()
    this.p.onMenu(id, { x: m.clientX, y: m.clientY })
  }

  constructor(p: UsedPorts) {
    this.p = p
    this.element.dataset.sec = 'used'
    this.element.hidden = true
    const bar = make('div', 'is-fhd')
    bar.append(this.head)
    this.element.append(bar, this.body)
    this.element.addEventListener('click', this.click)
    this.element.addEventListener('auxclick', this.aux)
    this.element.addEventListener('mousedown', this.down)
    this.element.addEventListener('contextmenu', this.context)
  }

  /** What the issue uses, as the last reading has it. Drawn only when what it says differs from what is on show. */
  update(input: Omit<UsedInput, 'now'>): void {
    if (this.disposed) return
    this.input = input
    const view = this.view = usedView({ ...input, now: this.p.now() })
    const shut = this.p.folded()
    const sig = JSON.stringify([shut, this.cleanOpen, [...this.open], view])
    if (sig === this.drawn) return
    this.drawn = sig
    this.element.hidden = view === undefined
    if (!view) { this.rows.clear(); this.body.replaceChildren(); return }
    this.drawHead(view, shut)
    this.body.hidden = shut
    this.place(shut ? [] : this.nodes(view))
  }

  /** Something the section itself keeps, or its fold, changed. */
  refold(): void { this.drawn = undefined; if (this.input) this.update(this.input) }

  /** A link named this entry: the section opens (and the line of what ended well, when it is in it), its row comes into view and is flashed. False when it is not here. */
  reveal(id: string): boolean {
    if (!this.view) return false
    const clean = this.view.clean?.rows.some((r) => r.id === id) === true
    if (!clean && !this.view.rows.some((r) => r.id === id)) return false
    if (this.p.folded()) this.p.toggle()
    if (clean && !this.cleanOpen) { this.cleanOpen = true; this.refold() }
    const el = this.rows.get(id)?.el
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.classList.remove('hit')
    el.classList.add('hit')
    el.addEventListener('animationend', () => { el.classList.remove('hit') }, { once: true })
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.element.removeEventListener('click', this.click)
    this.element.removeEventListener('auxclick', this.aux)
    this.element.removeEventListener('mousedown', this.down)
    this.element.removeEventListener('contextmenu', this.context)
    this.element.remove()
    this.rows.clear()
  }

  // ---- drawing -----------------------------------------------------------------------------

  private drawHead(view: UsedView, shut: boolean): void {
    const sum = make('span', 'is-fh-n')
    const { inUse, leftBehind } = view
    if (inUse === undefined && leftBehind === undefined) sum.append(USED_VIEW.allClean)
    if (inUse !== undefined) sum.append(leftBehind === undefined ? inUse : `${inUse}, `)
    if (leftBehind !== undefined) sum.append(make('span', 'w', leftBehind))
    this.head.setAttribute('aria-expanded', String(!shut))
    this.head.replaceChildren(caretOf(!shut), make('h3', 'is-fh-t', SECTION_TITLE.used), sum)
  }

  private nodes(view: UsedView): HTMLElement[] {
    const nodes = view.rows.map((r) => this.kept(r.id, JSON.stringify([r, this.open.has(r.id)]), () => this.row(r)))
    if (!view.clean) return nodes
    const { clean } = view
    this.more.setAttribute('aria-expanded', String(this.cleanOpen))
    this.more.replaceChildren(caretOf(this.cleanOpen), make('span', 'is-rs-e', this.cleanOpen ? clean.open : clean.shut))
    nodes.push(this.more)
    if (!this.cleanOpen) return nodes
    if (clean.older > 0) nodes.push(make('p', 'is-rs-old', USED_VIEW.older(clean.older)))
    return [...nodes, ...clean.rows.map((r) => this.kept(r.id, JSON.stringify(r), () => this.cleanRow(r)))]
  }

  /** The row of an entry, built again only when what it says changed. */
  private kept(id: string, sig: string, build: () => HTMLElement): HTMLElement {
    const was = this.rows.get(id)
    if (was?.sig === sig) return was.el
    const el = build()
    this.rows.set(id, { el, sig })
    return el
  }

  /** The body holds exactly `nodes`; the button that had the focus has it again, also in a row built anew. */
  private place(nodes: readonly HTMLElement[]): void {
    const at = document.activeElement as HTMLElement | null
    const held = at && this.body.contains(at) ? { at, id: rowOf(at), does: doesOf(at) } : undefined
    this.body.replaceChildren(...nodes)
    const there = new Set(nodes)
    for (const [id, r] of [...this.rows]) if (!there.has(r.el)) this.rows.delete(id)
    if (!held) return
    if (this.body.contains(held.at)) { held.at.focus({ preventScroll: true }); return }
    const row = held.id === undefined ? undefined : this.rows.get(held.id)?.el
    const again = [...row?.querySelectorAll<HTMLElement>('[data-used]') ?? []].find((b) => b.dataset.used === held.does)
    again?.focus({ preventScroll: true })
  }

  private frame(r: UsedRow | CleanRow, className: string, text: HTMLElement): HTMLElement {
    const el = make('div', className)
    el.dataset.res = r.id
    const ico = make('span', 'is-rs-i')
    ico.title = r.label
    ico.setAttribute('role', 'img')
    ico.setAttribute('aria-label', r.label)
    ico.append(icon(USED_ICON[r.look]))
    const strip = this.p.strips.make(r.id)
    this.p.strips.tab(strip, 0)
    el.append(ico, text, strip)
    return el
  }

  /** What is in use or was left: its name, its place and until when, what is to be known of it, and how it is undone. */
  private row(r: UsedRow): HTMLElement {
    const text = make('div', 'is-rs-b')
    const open = this.open.has(r.id)
    const name = press('is-rs-n', 'how', r.text)
    name.setAttribute('aria-expanded', String(open))
    name.append(caretOf(open))
    const line = make('p', 'is-rs-s')
    if (r.open !== undefined && this.p.openFolder) {
      const place = press('is-rs-k', 'place', r.where)
      place.title = USED_VIEW.openFolder
      line.append(place)
    } else line.append(r.where)
    if (r.until !== undefined) line.append(` · ${r.until}`)
    text.append(name, line)
    if (r.ended) {
      const note = make('p', 'is-rs-o')
      note.append(make('b', '', r.ended.how), ...(r.ended.told === undefined ? [] : [` ${r.ended.told}`]))
      text.append(note)
    }
    if (r.left !== undefined) text.append(make('p', 'is-rs-o w', r.left))
    if (open) {
      const how = make('p', 'is-rs-h')
      how.append(make('span', '', USED_VIEW.how), ` ${r.undo}`)
      text.append(how)
    }
    return this.frame(r, r.left === undefined ? 'is-rs' : 'is-rs left', text)
  }

  /** What ended well: what it was, and how and when it ended, or the attachment it became. */
  private cleanRow(r: CleanRow): HTMLElement {
    const text = make('div', 'is-rs-b')
    const line = make('p', 'is-rs-s', r.done)
    if (r.file) {
      line.append(' ')
      if (r.file.there && this.p.openFile) {
        const file = press('is-rs-k', 'file', r.file.name)
        file.title = attachTip(r.file.name, '', this.p.mac)
        line.append(file)
      } else line.append(r.file.name)
    }
    text.append(make('p', 'is-rs-c', r.text), line)
    return this.frame(r, 'is-rs clean', text)
  }

  // ---- gestures ----------------------------------------------------------------------------

  private onClick(e: MouseEvent): void {
    const does = doesOf(e.target)
    if (does === 'head') { this.p.toggle(); return }
    if (does === 'clean') { this.cleanOpen = !this.cleanOpen; this.refold(); return }
    if (this.p.strips.click(e.target as HTMLElement)) return
    if (does === 'file') { this.file(e); return }
    const id = rowOf(e.target)
    if (id === undefined) return
    if (does === 'how') { if (!this.open.delete(id)) this.open.add(id); this.refold() }
    else if (does === 'place') void this.folder(id)
  }

  /** An attachment's name takes the gestures of its row in "Anexos". */
  private file(e: MouseEvent): void {
    if (doesOf(e.target) !== 'file') return
    const id = rowOf(e.target)
    const file = this.view?.clean?.rows.find((r) => r.id === id)?.file
    const how = attachGesture(e, this.p.mac)
    if (!file || how === undefined) return
    e.preventDefault()
    this.p.openFile?.(file.name, how)
  }

  private async folder(id: string): Promise<void> {
    const path = this.view?.rows.find((r) => r.id === id)?.open
    if (path === undefined || !this.p.openFolder) return
    try {
      const r = await this.p.openFolder(path)
      if (!r.ok && !this.disposed) this.p.say(USED_VIEW.notOpened(r.message))
    } catch (e) { if (!this.disposed) this.p.say(USED_VIEW.notOpened(e instanceof Error ? e.message : String(e))) }
  }
}

const doesOf = (target: EventTarget | null): string | undefined => (target as HTMLElement | null)?.closest<HTMLElement>('[data-used]')?.dataset.used
const rowOf = (target: EventTarget | null): string | undefined => (target as HTMLElement | null)?.closest<HTMLElement>('[data-res]')?.dataset.res
