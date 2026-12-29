// The issue's attachments ("Anexos"): the files of its folder, the newest first, one row each (icon by kind, the name, its short mark,
// who put it and when; the size is in the name's tip). The name opens the file; of an attachment with a markdown block, the chevron before
// it opens the block under the row (blocks.ts), as the items' sign and menu do; a row with its block open never leaves the list while the file is there: behind "mais N" it stays, and a shut section hides it whole. What is being written about a file that was taken out stays where it was, with
// its own "Fechar", and keeps the section on show. The name takes the app's link gestures (link-gesture-rules.ts): a click peeks, Ctrl+click opens
// in a tab, Ctrl+Shift+click views, the middle button opens outside the tether; a file with no preview opens outside at a click. Past
// six files five show and a "mais N" line holds the rest. The ⋯ takes it out of the issue (the daemon moves it to the hidden folder,
// nothing is deleted) or opens the folder. Files come in by the `+` (the system's picker), by dropping them on the tab, and by an image pasted
// into an open block. The list is the daemon's `read`; nothing here asks for it, no timer, and a tab out of sight does not draw it.
import { offers } from '../../../app/renderer/afar-offer.ts'
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import { EXTERNAL_HINT, openHint, viewHint, type LinkHow } from '../../../app/renderer/link-gesture-rules.ts'
import { fileIcon } from '../../../app/shared/quick-open.ts'
import { attachmentItem } from '../../../app/shared/tether-url.ts'
import { ATTACH_MAX_BYTES } from '../../efforts/paste-rules.ts'
import { sizeLabel } from '../../channels/attachments.ts'
import type { IssueAttachment } from '../schema.ts'
import type { ActMenuRow } from './acts.ts'
import { newsBadge, newsRing } from './marks.ts'
import { countNews, flashArrivals, newsWord, sameNews } from './news-rules.ts'
import { attachGesture, attachHead, attachLine, attachMoreText, attachOrder, attachSplit, attachSummary, attachTip, contentName, hasPreview, openAttachment, splitFiles, type PastedFile } from './block-rules.ts'
import { BlockFolds, type Blocks } from './blocks.ts'
import type { IssuesClient } from './client.ts'
import { localFolds, type ItemFolds } from './fold-memory.ts'
import { allButton, paintAll, type Foldable } from './fold-parts.ts'
import { itemKey } from './fold-rules.ts'
import type { ItemStrips } from './item-strip.ts'
import { lineNodes } from './line-head.ts'
import { inBlocks } from './menu-groups.ts'
import { SECTION_TITLE } from '../words.ts'

export interface AttachPorts {
  issue: string
  client: Pick<IssuesClient, 'attach' | 'detach' | 'pathOf'>
  /** The system's file picker; null when the person cancelled. */
  pickFile(): Promise<string | null>
  /** The path of a dropped or pasted File (empty when it has none on this machine). */
  pathOf(file: File): string
  /** Opens a file of this machine the way the app opens a file link, in the way the gesture asked (`ui.links.follow`'s `how`). */
  open(path: string, how: LinkHow): void
  /** Cmd is the link key on macOS (the tooltips and the menu say it). */
  mac: boolean
  /** Who put the file: the mark the view uses for a person or an agent, and what it shows now (the row is drawn again only when it changes). */
  mark(by: string, name: string): HTMLElement
  markKey(by: string, name: string): string
  /** Opens the folder in the system's file manager. */
  openFolder(path: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Right click on a row, at page coordinates: the item's menu (`rowsOf` gives what is the file's own in it). */
  onMenu(item: string, at: { x: number; y: number }): void
  /** The signs at the end of every row: discuss it, copy its link, and what the person pinned. */
  strips: ItemStrips
  /** The markdown blocks of the tab, the items' own; absent when the app gave no editor. */
  blocks?: Pick<Blocks, 'decorate' | 'toggle' | 'menuRows' | 'elementOf' | 'writingElement' | 'orphans' | 'dismiss' | 'show' | 'close' | 'onDidFold'>
  /** The line under the header for what was refused. */
  say(text: string | undefined): void
  now(): number
  /** Open by default; the pane keeps what the person chose. */
  folded(): boolean
  toggle(): void
  /** What she opened of the rows (`i:file:<name>`), kept by the pane; absent, it lasts as long as the section. */
  folds?: ItemFolds
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** The bytes of a File as base64 (through a data: URL, so a big picture does not blow the call stack). */
function base64Of(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => { reject(r.error ?? new Error('read failed')) }
    r.onload = () => { const s = String(r.result); resolve(s.slice(s.indexOf(',') + 1)) }
    r.readAsDataURL(f)
  })
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

export class AttachSection implements Foldable {
  readonly element = make('section', 'is-fs files')
  private readonly p: AttachPorts
  private readonly head = make('button', 'is-fh')
  private readonly plus = make('button', 'is-pl')
  private readonly body = make('div', 'is-fbd')
  private readonly rows = new Map<string, { el: HTMLElement; strip: HTMLElement; fold: HTMLElement; icon: Element; sig: string }>()
  private readonly allBtn = allButton('files')
  /** The names, while the section is folded. */
  private readonly line = make('button', 'is-sl')
  private readonly folds: BlockFolds | undefined
  private list: readonly IssueAttachment[] = []
  /** Of each text whose file is gone: the files that were over and under it, the nearest first. It goes under the first one over it on show, else over the first one under it. */
  private readonly beside = new WeakMap<HTMLElement, { over: string[]; under: string[] }>()
  /** "mais N" opened: every row shows. Not kept: a new tab starts short. */
  private all = false
  /** Names just attached: the first draw that has them brings the row into view. */
  private fresh = new Set<string>()
  private drawn: string | undefined
  /** The news of the issue (`file:<name>` ids) and the rows that just gained it: they flash once, by the plan's rule. */
  private news: ReadonlySet<string> = new Set()
  private readonly flash = new Set<string>()
  private newsKnown = false
  private disposed = false
  private readonly click = (e: Event): void => { this.onClick(e) }
  private readonly context = (e: Event): void => { this.onContext(e as MouseEvent) }
  private readonly aux = (e: Event): void => { this.onAux(e as MouseEvent) }
  private readonly down = (e: Event): void => { const m = e as MouseEvent; if (m.button === 1 && this.nameBtn(m.target)) m.preventDefault() }

  constructor(p: AttachPorts) {
    this.p = p
    this.element.dataset.sec = 'files'
    this.element.hidden = true
    this.head.type = 'button'
    this.head.dataset.files = 'head'
    this.head.dataset.line = ''
    this.line.type = 'button'
    this.line.tabIndex = -1
    this.line.dataset.files = 'head'
    if (p.blocks) this.folds = new BlockFolds({ blocks: p.blocks, folds: p.folds ?? localFolds(), mine: (id) => id.startsWith(attachmentItem('')), painted: (id) => { this.painted(id) } })
    this.plus.type = 'button'
    this.plus.title = 'Anexar um arquivo'
    this.plus.setAttribute('aria-label', 'Anexar um arquivo')
    this.plus.dataset.files = 'add'
    this.plus.append(icon('plus'))
    const bar = make('div', 'is-fhd')
    bar.append(this.head)
    if (offers('file.pick')) bar.append(this.plus)
    bar.append(this.allBtn)
    this.element.append(bar, this.line, this.body)
    this.element.addEventListener('click', this.click)
    this.element.addEventListener('contextmenu', this.context)
    this.element.addEventListener('auxclick', this.aux)
    this.element.addEventListener('mousedown', this.down)
    this.element.addEventListener('animationend', (e) => { const t = e.target as HTMLElement; if (t.classList.contains('flash')) t.classList.remove('flash') })
  }

  get names(): string[] { return this.list.map((a) => a.name) }

  // ---- folds -------------------------------------------------------------------------------

  /** The files with something to open. */
  private foldable(): string[] { return this.folds ? this.list.filter((a) => a.block).map((a) => attachmentItem(a.name)) : [] }
  hasFolds(): boolean { return this.foldable().length > 0 }
  anyOpen(): boolean { return this.foldable().some((id) => this.folds!.isOpen(id)) }
  foldAll(open: boolean): void {
    const ids = this.foldable()
    if (ids.length === 0) return
    this.folds!.setAll(ids, open)
    this.refold()
  }

  private painted(id: string): void {
    const a = this.list.find((x) => attachmentItem(x.name) === id)
    const r = a && this.rows.get(a.name)
    if (r) this.paintFold(r, a)
    this.paintAll()
  }

  private paintAll(): void {
    const has = !this.p.folded() && this.hasFolds()
    // Its room stays, so the count beside it does not move.
    this.allBtn.classList.toggle('off', !has)
    this.allBtn.disabled = !has
    if (has) paintAll(this.allBtn, this.anyOpen(), SECTION_TITLE.attachments)
  }

  /** The row's first cell: a chevron for a file with a block, the same columns for one without. */
  private paintFold(r: { el: HTMLElement; fold: HTMLElement; icon: Element }, a: IssueAttachment): void {
    const id = attachmentItem(a.name)
    const can = this.folds !== undefined && a.block === true
    if (r.fold.dataset.foldItem !== undefined !== can) {
      const was = r.fold
      const held = was.contains(document.activeElement)
      r.fold = this.foldCell(id, a.name, r.icon, can)
      r.el.insertBefore(r.fold, was)
      was.remove()
      if (held) r.fold.focus({ preventScroll: true })
    }
    if (!can) return
    const open = this.folds!.isOpen(id)
    if (r.fold.getAttribute('aria-expanded') === String(open)) return
    r.fold.setAttribute('aria-expanded', String(open))
    r.fold.children[0]!.replaceChildren(icon(open ? 'caret-down' : 'caret-right', 'is-car'))
  }

  private foldCell(id: string, name: string, kind: Element, can: boolean): HTMLElement {
    const e = make(can ? 'button' : 'span', 'is-atc')
    e.dataset.line = ''
    if (can) {
      ;(e as HTMLButtonElement).type = 'button'
      e.dataset.foldItem = itemKey(id)
      e.dataset.files = 'fold'
      e.setAttribute('aria-label', `Trecho de ${name}`)
    } else e.tabIndex = -1
    const mark = make('span', 'is-im')
    mark.append(kind)
    e.append(make('span', 'is-ic'), mark)
    return e
  }

  /** The ids (`file:<name>`) of the rows on show, unfolded: what is seen when the person looks. */
  shown(): string[] {
    if (this.p.folded()) return []
    const { shown } = attachSplit(this.list.length, this.all)
    return this.list.slice(0, shown).map((a) => attachmentItem(a.name))
  }

  /** The news of the issue as it is now. True when what this section says changed (the caller draws again with `refold`). The first one only sets the baseline: nothing flashes. */
  setNews(news: ReadonlySet<string>, again?: ReadonlySet<string>): boolean {
    const mine = (id: string): boolean => id.startsWith(attachmentItem(''))
    const changed = [...again ?? []].some(mine)
    if (!changed && sameNews(news, this.news)) { this.newsKnown = true; return false }
    if (this.newsKnown) flashArrivals(this.flash, this.news, news, mine, again)
    // A change that leaves the line as it was still has to be drawn, for its flash.
    if (changed) this.drawn = undefined
    this.news = news
    this.newsKnown = true
    return true
  }

  /** The list as the last reading has it. Drawn only when it differs from what is on show (and the caller calls this only while the tab is in sight). */
  update(list: readonly IssueAttachment[] | undefined): void {
    if (this.disposed) return
    const orphans = this.p.blocks?.orphans ?? []
    for (const o of orphans) {
      if (this.beside.has(o.element)) continue
      const at = this.names.indexOf(o.name)
      this.beside.set(o.element, { over: this.names.slice(0, Math.max(0, at)).reverse(), under: this.names.slice(at + 1) })
    }
    this.list = attachOrder(list ?? [])
    // The news can come before the list that has the file (the tab was behind): the flash waits for its row, and goes if the file is not there.
    for (const id of [...this.flash]) if (!this.list.some((a) => attachmentItem(a.name) === id)) this.flash.delete(id)
    const shut = this.p.folded()
    const { shown } = attachSplit(this.list.length, this.all)
    const lines = this.list.map((a) => attachLine(a, this.p.now()))
    const marks = this.list.map((a) => (a.byName !== undefined && a.by ? this.p.markKey(a.by, a.byName) : ''))
    const open = this.list.map((a) => this.p.blocks?.elementOf(attachmentItem(a.name)))
    const ids = this.list.map((a) => attachmentItem(a.name))
    const nw = ids.map((id) => this.news.has(id))
    const sig = `${shut}|${this.all}|${shown}|${lines.map((l, i) => `${l.sig}|${marks[i]}|${this.list[i]!.block === true}|${open[i] !== undefined}|${this.folds?.isOpen(ids[i]!) === true}|${nw[i]}`).join('\n')}|${orphans.map((o) => o.name).join('\n')}`
    if (sig === this.drawn) return
    this.drawn = sig
    this.element.hidden = this.list.length === 0 && orphans.length === 0
    this.head.setAttribute('aria-expanded', String(!shut))
    this.head.replaceChildren(icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-fh-t', SECTION_TITLE.attachments), ...(shut && countNews(ids, this.news) > 0 ? [newsBadge(newsWord(countNews(ids, this.news)))] : []), make('span', 'is-fh-n', attachHead(this.list.length)))
    this.line.hidden = !shut || this.list.length === 0
    if (shut) this.line.replaceChildren(...lineNodes([{ kind: 'text', text: this.names.join(', ') }]))
    this.body.hidden = shut
    this.paintAll()
    const keep = new Set<string>()
    const nodes: HTMLElement[] = []
    for (const [i, l] of lines.entries()) {
      // A row with its block open stays, whatever is folded: what is being written in it keeps its editor.
      if (open[i] === undefined && (shut || i >= shown)) continue
      keep.add(l.name)
      let r = this.rows.get(l.name)
      const rsig = `${l.sig}|${marks[i]}`
      if (!r || r.sig !== rsig) { r = { ...this.row(l, this.list[i]!), sig: rsig }; this.rows.set(l.name, r) }
      this.paintFold(r, this.list[i]!)
      r.el.classList.toggle('news', nw[i]!)
      const ring = r.el.querySelector('.is-ring')
      if (nw[i] && !ring) r.el.insertBefore(newsRing(), r.el.querySelector('.is-at-n'))
      else if (!nw[i]) ring?.remove()
      if (this.flash.has(attachmentItem(l.name))) r.el.classList.add('flash')
      nodes.push(r.el)
      if (open[i]) nodes.push(open[i])
    }
    for (const o of [...orphans].reverse()) {
      const { over, under } = this.beside.get(o.element)!
      const above = over.find((n) => keep.has(n))
      const below = under.find((n) => keep.has(n))
      let at = 0
      if (above !== undefined) at = nodes.indexOf(this.p.blocks?.elementOf(attachmentItem(above)) ?? this.rows.get(above)!.el) + 1
      else if (below !== undefined) at = nodes.indexOf(this.rows.get(below)!.el)
      nodes.splice(at, 0, o.element)
    }
    for (const k of [...this.rows.keys()]) if (!keep.has(k)) { this.rows.delete(k); this.folds?.gone(attachmentItem(k)) }
    const hidden = this.list.length - keep.size
    if (!shut && (hidden > 0 || this.all)) {
      const more = make('button', 'is-at-more')
      more.type = 'button'
      more.dataset.files = 'more'
      more.setAttribute('aria-expanded', String(this.all))
      more.append(icon(this.all ? 'caret-down' : 'caret-right', 'is-car'), make('span', 'is-at-more-t', attachMoreText(hidden, this.all)))
      nodes.push(more)
    }
    this.place(nodes)
    for (const a of this.list) {
      const r = this.rows.get(a.name)
      if (r) this.p.blocks?.decorate({ id: attachmentItem(a.name), element: r.el, actions: r.strip, block: a.block === true, mount: (node) => { r.el.after(node) } })
      if (r) this.folds?.row(attachmentItem(a.name), r.el, a.block === true)
    }
    this.flash.clear()
    if (shut) return
    for (const n of [...this.fresh]) {
      const el = this.rows.get(n)?.el
      if (el) { el.scrollIntoView({ block: 'nearest' }); this.fresh.delete(n) }
    }
  }

  /**
   * The body holds exactly `nodes`, in order. The block with the focus (else the one being written, else the first open) is never moved: a moved editor loses
   * the focus and the cursor, and a moved reading frame loads again. The rest is put around it, and only what is out of place moves.
   */
  private place(nodes: readonly HTMLElement[]): void {
    const { body } = this
    const want = new Set<Node>(nodes)
    for (const n of [...body.childNodes]) if (!want.has(n)) n.remove()
    if (nodes.length === 0) return
    const writing = this.p.blocks?.writingElement
    const there = (n: HTMLElement): boolean => body.contains(n)
    let pin = nodes.findIndex((n) => n.dataset.block !== undefined && there(n) && n.contains(document.activeElement))
    if (pin < 0) pin = nodes.findIndex((n) => n === writing && there(n))
    if (pin < 0) pin = nodes.findIndex((n) => n.dataset.block !== undefined && there(n))
    if (pin < 0) { pin = 0; if (body.childNodes[0] !== nodes[0]) body.insertBefore(nodes[0]!, body.childNodes[0] ?? null) }
    for (let i = pin - 1; i >= 0; i--) if (nodes[i]!.nextSibling !== nodes[i + 1]) body.insertBefore(nodes[i]!, nodes[i + 1]!)
    for (let i = pin + 1; i < nodes.length; i++) if (nodes[i - 1]!.nextSibling !== nodes[i]) body.insertBefore(nodes[i]!, nodes[i - 1]!.nextSibling)
  }

  /** One row: its chevron with the icon of its kind, the name (the button of the gestures), its short mark, who put it and when, and the strip. */
  private row(l: ReturnType<typeof attachLine>, a: IssueAttachment): { el: HTMLElement; strip: HTMLElement; fold: HTMLElement; icon: Element } {
    const el = make('div', l.mark ? 'is-at has-m' : 'is-at')
    el.dataset.name = l.name
    const ico = icon(fileIcon(l.name) as IconName, 'is-at-i')
    const name = make('button', 'is-at-n', l.name)
    name.type = 'button'
    name.title = attachTip(l.name, l.size, this.p.mac)
    name.dataset.files = 'open'
    const by = make('span', 'is-at-by')
    if (a.by && a.byName !== undefined) by.append(this.p.mark(a.by, a.byName))
    const when = make('time', 'is-at-t', l.whenShort)
    when.title = l.when
    by.append(when)
    const strip = this.p.strips.make(attachmentItem(l.name))
    this.p.strips.tab(strip, 0)
    const fold = this.foldCell(attachmentItem(l.name), l.name, ico, false)
    el.append(fold, name, ...(l.mark ? [make('span', 'is-at-m', l.mark)] : []), by, strip)
    return { el, strip, fold, icon: ico }
  }

  /** The folded state changed (the pane keeps it): drawn again. */
  refold(): void { this.drawn = undefined; this.update(this.list) }

  // ---- gestures ----------------------------------------------------------------------------

  private nameOf(target: EventTarget | null): string | undefined {
    return (target as HTMLElement | null)?.closest<HTMLElement>('.is-at')?.dataset.name
  }

  private nameBtn(target: EventTarget | null): HTMLElement | null {
    const b = (target as HTMLElement | null)?.closest<HTMLElement>('[data-files]')
    return b?.dataset.files === 'open' ? b : null
  }

  private onClick(e: Event): void {
    const t = e.target as HTMLElement
    const kind = t.closest<HTMLElement>('[data-files]')?.dataset.files
    if (kind === 'head') { this.p.toggle(); if (t.closest('.is-sl')) this.head.focus({ preventScroll: true }); return }
    if (t.closest('.is-all')) { this.foldAll(!this.anyOpen()); return }
    if (kind === 'add') { void this.pick(); return }
    if (kind === 'orphan-close') { this.p.blocks?.dismiss(t); this.refold(); return }
    if (kind === 'more') { this.all = !this.all; this.refold(); return }
    if (this.p.strips.click(t)) return
    const name = this.nameOf(t)
    if (name === undefined) return
    if (kind === 'fold') { this.folds?.toggle(attachmentItem(name)); return }
    if (t.closest('.is-bs')) { this.p.blocks?.toggle(attachmentItem(name)); return }
    if (kind === 'open') this.gesture(e as MouseEvent, name)
  }

  /** The middle button (a click event never comes of it). */
  private onAux(e: MouseEvent): void {
    if (e.button !== 1 || !this.nameBtn(e.target)) return
    const name = this.nameOf(e.target)
    if (name !== undefined) this.gesture(e, name)
  }

  private gesture(e: MouseEvent, name: string): void {
    const how = attachGesture(e, this.p.mac)
    if (how === undefined) return
    e.preventDefault()
    void this.open(name, how)
  }

  private onContext(e: MouseEvent): void {
    const name = this.nameOf(e.target)
    if (name === undefined) return
    e.preventDefault()
    this.p.onMenu(attachmentItem(name), { x: e.clientX, y: e.clientY })
  }

  /** The file's own rows in its menu, and those of its block (the items' own). */
  rowsOf(name: string): ActMenuRow[] {
    const mac = this.p.mac
    const way = (id: string, ic: string, label: string, how: LinkHow, hint: string): ActMenuRow => ({ id, icon: ic, label, hint, run: () => { void this.open(name, how) } })
    // A file with no preview has one way out of the tether (as the app's own link menu has no "Espiar" for it).
    const ways = hasPreview(name)
      ? [
          way('issues.attach-open', 'file', 'Abrir em guia', 'open', openHint(mac)),
          way('issues.attach-peek', 'eye', 'Espiar', 'peek', 'Clique'),
          way('issues.attach-view', 'arrows-out', 'Visualizar', 'view', viewHint(mac)),
          way('issues.attach-external', 'arrow-square-out', 'Abrir fora do tether', 'external', EXTERNAL_HINT),
        ]
      : [way('issues.attach-external', 'arrow-square-out', 'Abrir fora do tether', 'external', 'Clique')]
    return inBlocks<ActMenuRow>([
      ...ways,
      { id: 'issues.attach-folder', icon: 'folder-open', label: 'Mostrar na pasta do sistema', run: () => { void this.folder() } },
      { id: 'issues.attach-out', icon: 'trash', label: 'Tirar da issue', run: () => { void this.out(name) }, danger: true },
      ...(this.p.blocks?.menuRows(attachmentItem(name)) ?? []),
    ])
  }

  /** A link named this file: the section opens, its row comes into view and is flashed. False when the issue has no such file. */
  reveal(name: string): boolean {
    const at = this.list.findIndex((a) => a.name === name)
    if (at < 0) return false
    if (this.p.folded()) this.p.toggle()
    // A file behind "mais N": the whole list opens before the row is looked for.
    if (at >= attachSplit(this.list.length, this.all).shown) { this.all = true; this.refold() }
    const el = this.rows.get(name)?.el
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.classList.remove('hit')
    el.classList.add('hit')
    el.addEventListener('animationend', () => { el.classList.remove('hit') }, { once: true })
    return true
  }

  /** Opens the file the way the gesture asked, through the app's one door (a file with no preview goes out of the tether, and the app refuses what would run). */
  async open(name: string, how: LinkHow = 'peek'): Promise<void> {
    const p = this.p
    await openAttachment({ pathOf: (issue, file) => p.client.pathOf(issue, file), open: (path, way) => { p.open(path, way) }, say: (text) => { p.say(text) } }, p.issue, name, how)
  }

  async folder(): Promise<void> {
    try {
      const r = await this.p.openFolder(await this.p.client.pathOf(this.p.issue))
      if (!r.ok) this.p.say(`Não consegui abrir a pasta dos anexos: ${r.message}`)
    } catch (e) { this.p.say(e instanceof Error ? e.message : String(e)) }
  }

  async out(name: string): Promise<void> {
    try { await this.p.client.detach(this.p.issue, name) } catch (e) { this.p.say(e instanceof Error ? e.message : String(e)) }
  }

  // ---- what comes in -----------------------------------------------------------------------

  /** The `+`: the system's picker, then the same road as a dropped file. */
  async pick(): Promise<void> {
    let path: string | null
    try { path = await this.p.pickFile() } catch { this.p.say('Não foi possível abrir o seletor de arquivos.'); return }
    if (path) await this.attachPaths([path])
  }

  /** A file just came in: the section opens (if it was shut) and its row is brought into view when it shows up in the list. */
  private show(name: string): void {
    this.fresh.add(name)
    if (this.p.folded()) this.p.toggle()
  }

  /** Files of this machine by path. A refusal shows the daemon's own sentence. */
  async attachPaths(paths: readonly string[]): Promise<void> {
    const refused: string[] = []
    let done = 0
    for (const path of paths) {
      try { const r = await this.p.client.attach(this.p.issue, { path }); done++; this.show(r.name) } catch (e) { refused.push(`${baseName(path)}: ${e instanceof Error ? e.message : String(e)}`) }
    }
    this.p.say(attachSummary(done, refused))
  }

  /** Images with no file behind them (a print pasted): their bytes go as content. Answers the name each got and where it is. */
  async attachImages(files: readonly File[]): Promise<{ name: string; path: string }[]> {
    const out: { name: string; path: string }[] = []
    const refused: string[] = []
    for (const f of files) {
      const name = contentName(f, new Date())
      if (f.size > ATTACH_MAX_BYTES) { refused.push(`${name}: passa do limite de ${sizeLabel(ATTACH_MAX_BYTES)} por arquivo.`); continue }
      try {
        const r = await this.p.client.attach(this.p.issue, { name, content: await base64Of(f) })
        out.push({ name: r.name, path: await this.p.client.pathOf(this.p.issue, r.name) })
        this.show(r.name)
      } catch (e) { refused.push(`${name}: ${e instanceof Error ? e.message : String(e)}`) }
    }
    this.p.say(attachSummary(out.length, refused))
    return out
  }

  /** Files dropped on the tab: by path when they have one, an image by content, the rest cannot go. True when there was something to take. */
  async take(files: readonly File[]): Promise<boolean> {
    const split = splitFiles<File & PastedFile>(files, (f) => this.p.pathOf(f))
    if (split.withPath.length > 0) await this.attachPaths(split.withPath.map((f) => this.p.pathOf(f)))
    if (split.images.length > 0) await this.attachImages(split.images)
    if (split.lost.length > 0 && split.withPath.length === 0 && split.images.length === 0) {
      this.p.say('Esse arquivo não tem lugar no disco: salve-o e anexe o arquivo. (Só imagens coladas ou arrastadas entram sem arquivo.)')
    }
    return files.length > 0
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.element.removeEventListener('click', this.click)
    this.element.removeEventListener('contextmenu', this.context)
    this.element.removeEventListener('auxclick', this.aux)
    this.element.removeEventListener('mousedown', this.down)
    this.element.remove()
    this.folds?.dispose()
    this.rows.clear()
  }
}

/** Whether a drag carries files from the system (not text, not a tab). */
export const dragHasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')

/**
 * The "Solte para anexar à issue" veil over a tab: `cls` is on the element while files are dragged over it. Every child sends its own
 * dragenter/dragleave, so the veil counts the enters and leaves and goes away only when they balance (leaving the tab, dropping, or
 * giving the drag up); a drag that carries no file changes nothing. `onDrop` gets the dropped files.
 */
export function trackFileDrag(el: HTMLElement, cls: string, onDrop: (files: File[]) => void): () => void {
  let depth = 0
  const on = (): void => {
    // The veil is absolute inside a scrolling pane: it is put where the person is looking.
    el.style.setProperty('--is-drop-y', `${el.scrollTop ?? 0}px`)
    el.style.setProperty('--is-drop-h', `${el.clientHeight ?? 0}px`)
    el.classList.add(cls)
  }
  const off = (): void => { depth = 0; el.classList.remove(cls) }
  const enter = (e: Event): void => { if (!dragHasFiles(e as DragEvent)) return; e.preventDefault(); depth++; if (depth === 1) on() }
  const over = (e: Event): void => { if (dragHasFiles(e as DragEvent)) e.preventDefault() }
  const leave = (e: Event): void => { if (!dragHasFiles(e as DragEvent) || depth === 0) return; depth--; if (depth === 0) off() }
  const drop = (e: Event): void => {
    const ev = e as DragEvent
    if (!dragHasFiles(ev)) return
    ev.preventDefault()
    ev.stopPropagation()
    off()
    onDrop(Array.from(ev.dataTransfer?.files ?? []))
  }
  const pairs: [string, (e: Event) => void][] = [['dragenter', enter], ['dragover', over], ['dragleave', leave], ['drop', drop]]
  for (const [t, fn] of pairs) el.addEventListener(t, fn)
  return () => { for (const [t, fn] of pairs) el.removeEventListener(t, fn); off() }
}
