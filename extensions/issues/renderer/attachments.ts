// The issue's attachments ("Anexos"): the files of its folder, one row each (name, size, who, when). A press on the name opens the
// file the way the app opens a file link; the ⋯ takes it out of the issue (the daemon moves it to the hidden folder, nothing is
// deleted) or opens the folder. Files come in by the `+` (the system's picker), by dropping them on the tab, and by an image pasted
// into an open block. The list is the daemon's `read`; nothing here asks for it, no timer, and a tab out of sight does not draw it.
import { icon } from '../../../app/renderer/icons.ts'
import { attachmentItem } from '../../../app/shared/tether-url.ts'
import { ATTACH_MAX_BYTES } from '../../efforts/paste-rules.ts'
import { sizeLabel } from '../../channels/attachments.ts'
import type { IssueAttachment } from '../schema.ts'
import type { ActMenuRow } from './acts.ts'
import { attachHead, attachLine, attachSummary, contentName, splitFiles, type PastedFile } from './block-rules.ts'
import type { IssuesClient } from './client.ts'
import type { ItemStrips } from './item-strip.ts'
import { SECTION_TITLE } from '../words.ts'

export interface AttachPorts {
  issue: string
  client: Pick<IssuesClient, 'attach' | 'detach' | 'pathOf'>
  /** The system's file picker; null when the person cancelled. */
  pickFile(): Promise<string | null>
  /** The path of a dropped or pasted File (empty when it has none on this machine). */
  pathOf(file: File): string
  /** Opens a file of this machine the way the app opens a file link. */
  open(path: string): void
  /** Opens the folder in the system's file manager. */
  openFolder(path: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Right click on a row, at page coordinates: the item's menu (`rowsOf` gives what is the file's own in it). */
  onMenu(item: string, at: { x: number; y: number }): void
  /** The signs at the end of every row: discuss it, copy its link, and what the person pinned. */
  strips: ItemStrips
  /** The line under the header for what was refused. */
  say(text: string | undefined): void
  now(): number
  /** Folded by default; the pane keeps what the person chose. */
  folded(): boolean
  toggle(): void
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

export class AttachSection {
  readonly element = make('section', 'is-fs files')
  private readonly p: AttachPorts
  private readonly head = make('button', 'is-fh')
  private readonly plus = make('button', 'is-pl')
  private readonly body = make('div', 'is-fbd')
  private readonly rows = new Map<string, { el: HTMLElement; sig: string }>()
  private list: readonly IssueAttachment[] = []
  private drawn: string | undefined
  private disposed = false
  private readonly click = (e: Event): void => { this.onClick(e) }
  private readonly context = (e: Event): void => { this.onContext(e as MouseEvent) }

  constructor(p: AttachPorts) {
    this.p = p
    this.element.dataset.sec = 'files'
    this.element.hidden = true
    this.head.type = 'button'
    this.head.dataset.files = 'head'
    this.plus.type = 'button'
    this.plus.title = 'Anexar um arquivo'
    this.plus.setAttribute('aria-label', 'Anexar um arquivo')
    this.plus.dataset.files = 'add'
    this.plus.append(icon('plus'))
    const bar = make('div', 'is-fhd')
    bar.append(this.head, this.plus)
    this.element.append(bar, this.body)
    this.element.addEventListener('click', this.click)
    this.element.addEventListener('contextmenu', this.context)
  }

  get names(): string[] { return this.list.map((a) => a.name) }

  /** The list as the last reading has it. Drawn only when it differs from what is on show (and the caller calls this only while the tab is in sight). */
  update(list: readonly IssueAttachment[] | undefined): void {
    if (this.disposed) return
    this.list = list ?? []
    const shut = this.p.folded()
    const lines = this.list.map((a) => attachLine(a, this.p.now()))
    const sig = `${shut}|${lines.map((l) => l.sig).join('\n')}`
    if (sig === this.drawn) return
    this.drawn = sig
    this.element.hidden = this.list.length === 0
    this.head.setAttribute('aria-expanded', String(!shut))
    this.head.replaceChildren(icon(shut ? 'caret-right' : 'caret-down', 'is-car'), make('h3', 'is-fh-t', SECTION_TITLE.attachments), make('span', 'is-fh-n', attachHead(this.list.length)))
    this.body.hidden = shut
    if (shut) { this.rows.clear(); this.body.replaceChildren(); return }
    const keep = new Set<string>()
    const nodes: HTMLElement[] = []
    for (const l of lines) {
      keep.add(l.name)
      let r = this.rows.get(l.name)
      if (!r || r.sig !== l.sig) {
        const el = make('div', 'is-at')
        el.dataset.name = l.name
        const name = make('button', 'is-at-n', l.name)
        name.type = 'button'
        name.title = `Abrir ${l.name}`
        name.dataset.files = 'open'
        const meta = make('span', 'is-at-m', [l.size, l.who, l.when].filter(Boolean).join(' · '))
        const item = attachmentItem(l.name)
        const strip = this.p.strips.make(item)
        this.p.strips.tab(strip, 0)
        el.append(name, meta, strip)
        r = { el, sig: l.sig }
        this.rows.set(l.name, r)
      }
      nodes.push(r.el)
    }
    for (const k of [...this.rows.keys()]) if (!keep.has(k)) this.rows.delete(k)
    this.body.replaceChildren(...nodes)
  }

  /** The folded state changed (the pane keeps it): drawn again. */
  refold(): void { this.drawn = undefined; this.update(this.list) }

  // ---- gestures ----------------------------------------------------------------------------

  private nameOf(target: EventTarget | null): string | undefined {
    return (target as HTMLElement | null)?.closest<HTMLElement>('.is-at')?.dataset.name
  }

  private onClick(e: Event): void {
    const t = e.target as HTMLElement
    const kind = t.closest<HTMLElement>('[data-files]')?.dataset.files
    if (kind === 'head') { this.p.toggle(); return }
    if (kind === 'add') { void this.pick(); return }
    if (this.p.strips.click(t)) return
    const name = this.nameOf(t)
    if (name === undefined) return
    if (kind === 'open') void this.open(name)
  }

  private onContext(e: MouseEvent): void {
    const name = this.nameOf(e.target)
    if (name === undefined) return
    e.preventDefault()
    this.p.onMenu(attachmentItem(name), { x: e.clientX, y: e.clientY })
  }

  /** The file's own rows in its menu. */
  rowsOf(name: string): ActMenuRow[] {
    return [
      { id: 'issues.attach-open', icon: 'file', label: 'Abrir', run: () => { void this.open(name) } },
      { id: 'issues.attach-folder', icon: 'folder-open', label: 'Abrir a pasta', run: () => { void this.folder() } },
      { id: 'issues.attach-out', icon: 'trash', label: 'Tirar da issue', run: () => { void this.out(name) }, danger: true },
    ]
  }

  /** A link named this file: the section opens, its row comes into view and is flashed. False when the issue has no such file. */
  reveal(name: string): boolean {
    if (!this.list.some((a) => a.name === name)) return false
    if (this.p.folded()) this.p.toggle()
    const el = this.rows.get(name)?.el
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    el.classList.remove('hit')
    el.classList.add('hit')
    el.addEventListener('animationend', () => { el.classList.remove('hit') }, { once: true })
    return true
  }

  async open(name: string): Promise<void> {
    try { this.p.open(await this.p.client.pathOf(this.p.issue, name)) } catch (e) { this.p.say(e instanceof Error ? e.message : String(e)) }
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

  /** Files of this machine by path. A refusal shows the daemon's own sentence. */
  async attachPaths(paths: readonly string[]): Promise<void> {
    const refused: string[] = []
    let done = 0
    for (const path of paths) {
      try { await this.p.client.attach(this.p.issue, { path }); done++ } catch (e) { refused.push(`${baseName(path)}: ${e instanceof Error ? e.message : String(e)}`) }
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
    this.element.remove()
    this.rows.clear()
  }
}
