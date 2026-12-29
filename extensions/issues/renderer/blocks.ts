// The markdown block under an item (and the description's editor): a sign on the row that has one, the text shown right under the
// row with the reader the description uses, and the one live editor of the whole window.
//
// What it costs: nothing for a closed block (no node, no frame, no request). An open one is a frame (reading) or an editor (writing),
// made when opened and given back when closed. The rows are the sections' and the plan's, which call `decorate` when they make or
// repaint one; the blocks never walk the rows, they find the one they need by its id.
//
// ONE editor in the window: `EditorSlot`. Asking for it saves and closes the one that had it (it is asked first, then the new one is
// made), so a person never has two half-written texts. Saving happens on blur, on close and, only while the person types, a moment
// after the last key (the timer is born with the key and dies with the save: none at rest).
//
// Somebody else changes the text being written (an agent, or the person in another tab): the editor stops saving by itself and a line
// under it says who, shows the new text when asked, and lets her choose: her text saved now, or the new one in the editor (`arrived`).
// Her own save coming back is not somebody else's: the owner of the editor leaves it out (the item's `updated`, the description's stamp).
//
// What is being written outlives its row. A row that leaves the page with its item still in the issue (a fold, the plan's window) takes
// the block with it and the next row of the item gets it back (`decorate`). An item or attachment taken out of the issue leaves the text
// behind, tied to nothing (`orphan`): an attachment's where it was, every item's in one box on top of the issue's body.
import type { IssueDocument } from '../schema.ts'
import type { ActResult } from './client.ts'
import type { ActMenuRow } from './acts.ts'
import { attachLink, bornBlocks, carriesBlock, DESCRIPTION_KEY, editorKey, handover, insertionOf, isItemGone, isOtherFile, itemName, offsetOf, orphanText, otherFile, signTitle, splitFiles, TAKEN_KEEP, TAKEN_TAKE, takenSeeText, textTaken, textTakenLine, TYPING_MS, type PastedFile, type TextTaker, type Written } from './block-rules.ts'
import type { MarkdownReader } from './issue-pane.ts'
import type { ItemFolds } from './fold-memory.ts'
import { itemKey } from './fold-rules.ts'
import type { PlanRowHook } from './plan-view.ts'
import { isTopicId } from '../rules.ts'
import { icon } from '../../../app/renderer/icons.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { attachmentName } from '../../../app/shared/tether-url.ts'

/** The editor of the app's markdown (app/renderer/md-editor), as the blocks need it. */
export interface LiveEditor {
  text(): string
  /** The cursor as an offset in the text. */
  cursor(): number
  /** Puts text in at an offset, as an edit that did not come from typing. */
  insert(at: number, text: string): void
  /** Puts the whole text in place of what is there, as an edit that did not come from typing: undoable, and the cursor kept as far as it can. */
  replace(text: string): void
  focus(): void
  dispose(): void
}
export interface EditorOptions { text: string; host: HTMLElement; onChange(): void; onBlur(): void }
/** Made by the app's piece, which loads the editor's code when it is first asked for. */
export type EditorFactory = (parent: HTMLElement, options: EditorOptions) => Promise<LiveEditor>

/** Who has the one editor of the window. */
export class EditorSlot {
  private current: { key: string; finish(): Promise<void> } | undefined

  /** How many editors this slot lets live (0 or 1). */
  get live(): number { return this.current === undefined ? 0 : 1 }
  get holder(): string | undefined { return this.current?.key }

  /** Takes the editor for `key`: the one that held it is saved and closed first. */
  async take(key: string, finish: () => Promise<void>): Promise<void> {
    const previous = this.current
    this.current = { key, finish }
    if (previous && handover(previous.key, key) !== undefined) await previous.finish()
  }

  release(key: string): void {
    if (this.current?.key === key) this.current = undefined
  }
}

export interface EditPorts {
  key: string
  slot: EditorSlot
  factory: EditorFactory
  /** Where the editor goes. */
  container: HTMLElement
  /** The element the app's links read the pane from. */
  host: HTMLElement
  text: string
  /** Writes the text; rejects with the cause in words. */
  save(text: string): Promise<void>
  /** The editor ended (saved and closed). */
  onEnd(): void
  say(text: string): void
  /** Files pasted into the editor; the owner attaches them and answers the link to put in. */
  paste?(files: File[]): Promise<{ name: string; path: string }[]>
  /** What is written, for the words of the line when somebody else changes it meanwhile. */
  what: Written
  /** Who changed the text last (the activity); absent or failed, the line says it without a name. */
  changedBy?(): Promise<TextTaker | undefined>
  /** She chose the text somebody else wrote: it is the issue's and the editor's now. */
  adopted?(text: string): void
}

/** Somebody else's text, come while she wrote: what it says, who wrote it (not known yet: undefined), and whether she asked to see it. */
interface Taken { now: string; who: TextTaker | 'nobody' | undefined; seen: boolean }

/** One session of writing: starts when it gets the slot, ends saved. */
export class Edit {
  private readonly p: EditPorts
  private ed: LiveEditor | undefined
  private base: string
  private timer: ReturnType<typeof setTimeout> | undefined
  private ended = false
  private cut = false
  private saving: Promise<void> = Promise.resolve()
  /** How many of her saves are on their way. */
  private flying = 0
  /** Somebody else changed the text: no saving by itself until she chooses. */
  private taken: Taken | undefined
  /** The issue's text that came while a save of hers was on its way: looked at when it lands. */
  private waiting: string | undefined
  /** The line under the editor while the text is taken; its buttons are made once, so the one she is on keeps the keyboard. */
  private line: { box: HTMLElement; words: HTMLElement; see: HTMLButtonElement; text: HTMLElement } | undefined
  readonly started: Promise<void>
  private readonly onPaste = (ev: Event): void => { void this.pasted(ev as ClipboardEvent) }
  private readonly onLine = (ev: Event): void => { this.pressed(ev.target as HTMLElement) }

  constructor(p: EditPorts) {
    this.p = p
    this.base = p.text
    this.started = this.begin()
  }

  get live(): boolean { return this.ed !== undefined }
  /** Gives the keyboard back to the editor, at the cursor it had. */
  focus(): void { this.ed?.focus() }
  get done(): boolean { return this.ended }
  /** Somebody else changed the text and she has not chosen yet: nothing is saved by itself. */
  get paused(): boolean { return this.taken !== undefined && !this.ended }
  /** A save of hers is on its way. */
  get busy(): boolean { return this.flying > 0 }
  /** Settles once no save of hers is on its way. */
  idle(): Promise<void> { return this.saving }

  /** What was being written about is gone: nothing is saved from here on, and the editor stays with its text until `end`. Another editor may open meanwhile. */
  sever(): void {
    if (this.ended || this.cut) return
    this.cut = true
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    this.taken = this.waiting = undefined
    this.paintTaken()
    this.p.slot.release(this.p.key)
  }

  private async begin(): Promise<void> {
    const { p } = this
    await p.slot.take(p.key, () => this.finish())
    if (this.ended) return
    const ed = await p.factory(p.container, this.options(p.text))
    if (this.ended) { ed.dispose(); return }
    this.ed = ed
    if (p.paste) p.container.addEventListener('paste', this.onPaste, true)
    ed.focus()
  }

  private options(text: string): EditorOptions {
    return { text, host: this.p.host, onChange: () => { this.typed() }, onBlur: () => { void this.flush() } }
  }

  private typed(): void {
    if (this.cut || this.taken) return
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush() }, TYPING_MS)
  }

  /** Saves what differs from what was last saved; nothing while somebody else's text waits for her choice. */
  flush(): Promise<void> {
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    const ed = this.ed
    if (!ed || this.cut || this.taken) return this.saving
    const text = ed.text()
    if (text === this.base) return this.saving
    return this.write(text)
  }

  private write(text: string): Promise<void> {
    this.flying++
    this.saving = this.saving.then(async () => {
      try {
        if (this.cut) return
        try { await this.p.save(text); this.base = text } catch (e) { if (!this.cut) this.p.say(e instanceof Error ? e.message : String(e)) }
      } finally {
        if (--this.flying === 0 && this.waiting !== undefined) { const now = this.waiting; this.waiting = undefined; this.arrived(now) }
      }
    })
    return this.saving
  }

  /** Saves and ends. The text that could not be saved keeps the editor open (the notice says why): nothing the person wrote is lost. */
  async finish(): Promise<void> {
    if (this.ended) return
    await this.started.catch(() => undefined)
    if (this.ended) return
    await this.flush()
    // Somebody else's text waits for her choice: the editor stays, and nothing was saved over it.
    if (this.ended || this.cut || this.taken) return
    if (this.ed && this.ed.text() !== this.base) return
    this.end()
  }

  /** Ends at once, with no save (the pane is going away: `finish` was asked first). */
  end(): void {
    if (this.ended) return
    this.ended = true
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    this.p.container.removeEventListener('paste', this.onPaste, true)
    this.ed?.dispose()
    this.ed = undefined
    this.p.container.replaceChildren()
    this.taken = this.waiting = undefined
    this.paintTaken()
    // Severed, it gave the slot back already: the key may be another editor's now.
    if (!this.cut) this.p.slot.release(this.p.key)
    this.p.onEnd()
  }

  // ---- somebody else's text ------------------------------------------------------------------

  /**
   * The text the issue has now, when it may be somebody else's (the owner left out its own saves). One that says her base or her text
   * tells nothing; another stops the saving by itself and shows the line. Her save on its way is waited for: it moves the base.
   */
  arrived(now: string): void {
    if (this.ended || this.cut) return
    if (this.flying > 0) { this.waiting = now; return }
    const draft = this.ed?.text() ?? this.base
    if (!textTaken(this.base, draft, now)) {
      // What she has is what the issue says now: there is nothing to save.
      if (now === draft) this.base = now
      if (this.taken) { this.taken = undefined; this.paintTaken() }
      return
    }
    if (this.taken?.now === now) return
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    const t: Taken = this.taken = { now, who: undefined, seen: this.taken?.seen ?? false }
    void (this.p.changedBy?.() ?? Promise.resolve(undefined)).catch(() => undefined).then((who) => {
      if (this.taken !== t) return
      t.who = who ?? 'nobody'
      this.paintTaken()
    })
    this.paintTaken()
  }

  /** The line under the editor: made with the first change, its words and the new text painted again, gone when she chose. */
  private paintTaken(): void {
    const t = this.taken
    if (!t) { this.line?.box.remove(); this.line = undefined; return }
    const l = this.line ?? (this.line = this.makeLine())
    l.words.replaceChildren(icon('pencil-simple'), textTakenLine(this.p.what, this.base, t.now, t.who))
    const shows = t.now.trim() !== ''
    l.see.hidden = !shows
    l.see.textContent = takenSeeText(t.seen)
    l.see.setAttribute('aria-expanded', String(t.seen))
    l.text.hidden = !(t.seen && shows)
    l.text.textContent = t.seen && shows ? t.now : ''
  }

  private makeLine(): NonNullable<Edit['line']> {
    const box = make('div', 'is-taken')
    const words = make('span', 'is-tl')
    words.setAttribute('role', 'status')
    const press = (kind: string, className: string, text: string): HTMLButtonElement => {
      const b = make('button', className, text)
      b.type = 'button'
      b.dataset.tk = kind
      return b
    }
    const see = press('see', 'is-ac quiet', takenSeeText(false))
    const buttons = make('div', 'is-fb')
    buttons.append(press('keep', 'is-ac pri', TAKEN_KEEP), press('take', 'is-ac', TAKEN_TAKE), see)
    const text = make('div', 'is-taken-new')
    text.hidden = true
    box.append(words, buttons, text)
    box.addEventListener('click', this.onLine)
    this.p.container.after(box)
    return { box, words, see, text }
  }

  private pressed(target: HTMLElement): void {
    const t = this.taken
    const kind = (target.closest('[data-tk]') as HTMLElement | null)?.dataset.tk
    if (!t || kind === undefined) return
    if (kind === 'see') { t.seen = !t.seen; this.paintTaken() }
    else if (kind === 'keep') void this.keepMine()
    else if (kind === 'take') this.takeNew(t.now)
  }

  /** "Salvar a minha": her text goes now, over the other's, and the saving by itself comes back from it. */
  private keepMine(): Promise<void> {
    this.taken = undefined
    this.paintTaken()
    const ed = this.ed
    if (!ed) return this.saving
    ed.focus()
    return this.write(ed.text())
  }

  /** "Ficar com a nova": the new text goes in place in the same editor (undoable), nothing is sent, and the saving by itself goes on from it. */
  private takeNew(now: string): void {
    this.taken = undefined
    this.paintTaken()
    this.base = now
    this.p.adopted?.(now)
    const ed = this.ed
    if (!ed) return
    ed.replace(now)
    ed.focus()
  }

  private async pasted(ev: ClipboardEvent): Promise<void> {
    const files = Array.from(ev.clipboardData?.files ?? [])
    const { p } = this
    if (files.length === 0 || !p.paste || this.cut) return
    const split = splitFiles<File & PastedFile>(files, () => '')
    if (split.images.length === 0) return
    ev.preventDefault()
    ev.stopPropagation()
    const ed = this.ed
    if (!ed) return
    const placed = await p.paste(split.images)
    if (this.ended || placed.length === 0) return
    let text = ed.text()
    let at = ed.cursor()
    for (const f of placed) {
      const put = insertionOf(text, at, attachLink(f.name, f.path))
      ed.insert(put.at, put.insert)
      text = ed.text()
      at = put.at + put.insert.length
    }
    void this.flush()
  }
}

// ---- the blocks under the rows ---------------------------------------------------------------

export interface BlocksPorts {
  issue: string
  /** The pane's element: the rows are found in it. */
  root: HTMLElement
  doc(): IssueDocument | undefined
  client: {
    block(issue: string, item: string): Promise<string>
    setBlock(issue: string, item: string, text: string, fileId?: string): Promise<ActResult>
  }
  /** The reading piece; `onPress` is told when the person presses the text (to edit it). */
  reader(onPress: () => void): Promise<MarkdownReader>
  slot: EditorSlot
  editor: EditorFactory
  say(text: string): void
  visible(): boolean
  /** The page's box of the texts whose item is gone, shared with the fields of the issue (the pane keeps it). Absent, the blocks make their own on top of `root`. */
  boxOfGone?(): HTMLElement
  /** A block's writing ended (saved or closed): the pane may settle the form it held meanwhile. */
  ended?(): void
  /** An image pasted into an editor, put onto the issue: its name and where it is. */
  attachImages(files: File[]): Promise<{ name: string; path: string }[]>
  /** Who wrote the block of `id` last (the activity), for the line when somebody else changes what is being written. */
  changedBy?(id: string): Promise<TextTaker | undefined>
  /** Whether a block new to its item opens by itself now (`opensBorn`); absent, it never does. */
  opensBorn?(): boolean
}

interface Entry {
  id: string
  el: HTMLElement
  body: HTMLElement
  note: HTMLElement
  text: string | undefined
  reader: MarkdownReader | undefined
  edit: Edit | undefined
  editBox: HTMLElement | undefined
  loading: Promise<void>
  /** Moves on with every reading, so an answer that came late is dropped. */
  run: number
  /** The item changed while the tab was out of sight: read again on show. */
  stale: boolean
  /** The `updated` of the item as our own save left it: the event of it is ours and changes nothing. */
  mine: string | undefined
  /** The id of the attachment it was opened on (see `otherFile`). */
  fileId: string | undefined
  /** The item's text as last seen: what the line says when it is gone. */
  words: string
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * The node a row's open block goes before (`null`: the end); undefined for a row with no fixed place, where it goes under the line.
 * A question or a delivery that waits: after the texts, before what acts.ts puts there. A returned delivery: right after its head.
 */
function slotOf(row: HTMLElement, block: HTMLElement): ChildNode | null | undefined {
  const { k, st } = row.dataset
  const kids = ([...row.childNodes] as HTMLElement[]).filter((c) => c !== block)
  if (k === 'deliverable' && st === 'returned') return kids[kids.findIndex((c) => c.classList?.contains('is-ih')) + 1] ?? null
  if ((k === 'question' && (st === 'open' || st === 'taken')) || (k === 'deliverable' && st === 'delivered')) return kids.find((c) => c.dataset?.own !== undefined && c.dataset.own !== 'box') ?? null
  return undefined
}

/** Puts a row's block in its place (`slotOf`); one already there is not touched, so it keeps the focus. */
export function placeBlock(row: HTMLElement, block: HTMLElement): void {
  const slot = slotOf(row, block)
  if (block.parentElement === row && (slot === undefined || block.nextSibling === slot)) return
  row.insertBefore(block, slot ?? null)
}

export class Blocks {
  private readonly p: BlocksPorts
  private readonly entries = new Map<string, Entry>()
  /** Texts being written whose item or attachment is gone (or is another file now): out of `entries`, so the name is free for the new one; on the page until the person closes them. */
  private readonly lost = new Set<Entry>()
  /** Where the texts whose item is gone are, when the pane keeps no box; only while there is one. */
  private goneBox: HTMLElement | undefined
  private disposed = false
  private readonly foldListeners = new Set<(id: string, open: boolean) => void>()
  /** The attachments as the last change had them: every reading of the issue brings a new list (see `changed`). */
  private files: IssueDocument['attachments']
  /** The document of the last change: what a block new to its item is told apart by (`bornBlocks`). */
  private seen: IssueDocument | undefined

  constructor(p: BlocksPorts) { this.p = p }

  /** The ids with a block open (reading or writing), for the tests. */
  get open(): string[] { return [...this.entries.keys()] }
  get editing(): string | undefined { return this.writer?.id }
  /** The ids of the items and attachments in the issue whose block is being written. */
  get written(): string[] { return [...this.entries.values()].filter(writing).map((e) => e.id) }
  /** A block being written waits for the person's choice between her text and somebody else's: it is a draft of the tab. */
  get paused(): boolean { for (const e of this.entries.values()) if (writing(e) && e.edit!.paused) return true; return false }
  /** The element being written in (an item's or attachment's own first, then one left behind). */
  get writingElement(): HTMLElement | undefined { return this.writer?.el }
  private get writer(): Entry | undefined { for (const e of [...this.entries.values(), ...this.lost]) if (writing(e)) return e; return undefined }
  /** The texts whose attachment is gone, the oldest first. */
  get orphans(): { name: string; element: HTMLElement }[] {
    return [...this.lost].flatMap((e) => { const name = attachmentName(e.id); return name === undefined ? [] : [{ name, element: e.el }] })
  }
  /** The element of an open block: the attachments' list keeps it in place while it redraws the rows around it. */
  elementOf(id: string): HTMLElement | undefined { return this.entries.get(id)?.el }
  get frames(): number { let n = 0; for (const e of this.entries.values()) if (e.reader) n++; return n }

  /** A block opened or closed, whoever asked (the sign, the menu, the row's chevron, an item that is gone): the fold of its row follows. Told after the page has it. */
  onDidFold(listener: (id: string, open: boolean) => void): IDisposable {
    this.foldListeners.add(listener)
    return { dispose: () => { this.foldListeners.delete(listener) } }
  }

  private told(id: string, open: boolean): void { for (const l of [...this.foldListeners]) l(id, open) }

  // ---- the rows ----------------------------------------------------------------------------

  /** A row was made or repainted: its sign is there exactly when the item has a block, and an open block goes back to its place in it. */
  decorate(h: PlanRowHook): void {
    const sign = h.actions.querySelector<HTMLButtonElement>(':scope > .is-bs')
    if (!h.block) {
      sign?.remove()
      h.element.classList.remove('has-blk')
    } else {
      const s = sign ?? this.makeSign(h.actions)
      this.paintSign(s, this.entries.has(h.id))
      h.element.classList.add('has-blk')
    }
    const entry = this.entries.get(h.id)
    // Out of the page alone or inside a row that left it: this row is the item's now.
    if (entry && !this.p.root.contains(entry.el)) h.mount(entry.el)
    // The row changed its form around the block (a delivery that now waits): it goes to the place of the new one.
    else if (entry && entry.el.parentElement === h.element) this.hold(() => { placeBlock(h.element, entry.el) })
  }

  private makeSign(into: HTMLElement): HTMLButtonElement {
    const b = make('button', 'is-bs')
    b.type = 'button'
    b.dataset.own = 'bs'
    b.append(icon('text-align-left'))
    into.prepend(b)
    return b
  }

  private paintSign(b: HTMLElement, open: boolean): void {
    const title = signTitle(open)
    if (b.title !== title) { b.title = title; b.setAttribute('aria-label', title) }
    b.setAttribute('aria-expanded', String(open))
  }

  private rowOf(id: string): HTMLElement | undefined {
    // A file's name comes from outside (quotes, brackets, backslashes): it is compared, never put in a selector.
    const file = attachmentName(id)
    if (file !== undefined) return [...this.p.root.querySelectorAll<HTMLElement>('.is-at')].find((r) => r.dataset.name === file)
    return this.p.root.querySelector<HTMLElement>(`[data-id="${id}"], [data-key="${id}"]`) ?? undefined
  }

  /** Puts the block with its row: after a milestone's card row and after an attachment's row, inside any other (`placeBlock`). */
  private mount(id: string, el: HTMLElement): boolean {
    const row = this.rowOf(id)
    if (!row) return false
    if (attachmentName(id) !== undefined || row.parentElement?.classList.contains('pa-m')) row.after(el)
    else placeBlock(row, el)
    return true
  }

  private repaintSign(id: string): void {
    const s = this.rowOf(id)?.querySelector<HTMLElement>('.is-bs')
    if (s) this.paintSign(s, this.entries.has(id))
  }

  // ---- gestures ----------------------------------------------------------------------------

  /** The sign's press: open the reading, or close whatever is open. */
  toggle(id: string): void {
    if (this.entries.has(id)) void this.close(id)
    else this.show(id)
  }

  /** The block open, in reading. An item with no block is opened only to be written (see `write`). */
  show(id: string): Entry | undefined {
    const had = this.entries.get(id)
    if (had) return had
    const doc = this.p.doc()
    const withBlock = doc !== undefined && carriesBlock(doc, id)
    const e = this.make(id, withBlock)
    if (!this.mount(id, e.el)) return undefined
    this.entries.set(id, e)
    this.repaintSign(id)
    this.told(id, true)
    return e
  }

  /** Opens the editor on the item's block (a new one when it has none). */
  write(id: string): void {
    const e = this.show(id)
    if (e) void this.edit(e)
  }

  /** What the row's ⋯ offers for its block. */
  menuRows(id: string): ActMenuRow[] {
    const doc = this.p.doc()
    // A topic is a line of the description: it has no block of its own.
    if (!doc || isTopicId(id)) return []
    if (!carriesBlock(doc, id)) return [{ id: 'issues.block-write', icon: 'text-align-left', label: 'Escrever um trecho', run: () => { this.write(id) } }]
    const open = this.entries.has(id)
    return [
      { id: 'issues.block-toggle', icon: 'text-align-left', label: signTitle(open), run: () => { this.toggle(id) } },
      { id: 'issues.block-edit', icon: 'pencil-simple', label: 'Editar o trecho', run: () => { this.write(id) } },
    ]
  }

  async close(id: string): Promise<void> {
    const e = this.entries.get(id)
    if (!e) return
    if (writing(e)) {
      await e.edit!.finish()
      // Not saved: it stays open with the text. Ended empty: its own end has closed it already.
      if (writing(e) || this.entries.get(id) !== e) return
    }
    this.entries.delete(id)
    e.run++
    e.reader?.dispose()
    e.el.remove()
    this.repaintSign(id)
    this.told(id, false)
  }

  /** What an open block was about is gone: the reading closes, and so does an editor still on its way (nothing was written); a text stays. */
  private left(e: Entry): void {
    if (!writing(e)) { void this.close(e.id); return }
    if (attachmentName(e.id) !== undefined || e.edit!.live) { this.orphan(e); return }
    this.entries.delete(e.id)
    e.run++
    this.drop(e)
    this.told(e.id, false)
  }

  /**
   * The item or attachment of what is being written is gone, or is another file: the text stays on the page, tied to nothing. An
   * attachment's is not touched (its list keeps it in place); an item's leaves the row, which is about to go, for the box.
   */
  private orphan(e: Entry): void {
    if (this.entries.get(e.id) !== e) return
    this.entries.delete(e.id)
    this.lost.add(e)
    e.run++
    e.edit?.sever()
    this.say(e, undefined)
    const note = make('div', 'is-blk-gone')
    note.setAttribute('role', 'status')
    const shut = make('button', 'is-blk-shut', 'Fechar')
    shut.type = 'button'
    shut.dataset.files = 'orphan-close'
    const file = attachmentName(e.id)
    note.append(make('span', 'is-blk-gone-t', orphanText(file ?? itemName(e.words))), shut)
    this.repaintSign(e.id)
    if (file !== undefined) e.el.insertBefore(note, e.body)
    else this.hold(() => { e.el.insertBefore(note, e.body); this.boxOfGone().append(e.el) })
    this.told(e.id, false)
  }

  private boxOfGone(): HTMLElement {
    if (this.p.boxOfGone) return this.p.boxOfGone()
    if (!this.goneBox) {
      this.goneBox = make('div', 'is-left')
      this.p.root.prepend(this.goneBox)
    }
    return this.goneBox
  }

  /**
   * Draws without taking the editor from under the person's hands: a moved element loses the focus, so the editor that had it gets it
   * back, with its cursor, and the page scrolls by what it moved, so it stays where she was looking. An editor that was not moved costs a reading.
   */
  hold(draw: () => void): void {
    const e = [...this.entries.values(), ...this.lost].find((x) => writing(x) && x.el.contains(document.activeElement))
    if (!e) { draw(); return }
    const { root } = this.p
    const from = e.el.parentElement
    const at = e.editBox ?? e.el
    const { top } = at.getBoundingClientRect()
    draw()
    const kept = e.el.contains(document.activeElement)
    if ((kept && e.el.parentElement === from) || !writing(e) || !root.contains(e.el)) return
    const moved = at.getBoundingClientRect().top - top
    if (Math.abs(moved) >= 0.5) root.scrollTop += moved
    if (!kept) e.edit!.focus()
  }

  /** "Fechar" on a text left behind: off the page, nothing sent. A box the pane keeps is the pane's to take away. */
  dismiss(element: HTMLElement): void {
    for (const e of this.lost) if (e.el.contains(element)) { this.lost.delete(e); this.drop(e) }
    if (this.goneBox && this.goneBox.firstElementChild === null) { this.goneBox.remove(); this.goneBox = undefined }
  }

  private drop(e: Entry): void {
    e.edit?.end()
    e.reader?.dispose()
    e.el.remove()
  }

  private make(id: string, withBlock: boolean): Entry {
    const el = make('div', 'is-blk')
    // `data-block` is also what keeps it in the row while the row is repainted (sections.ts, workflow-section.ts).
    el.dataset.block = id
    const body = make('div', 'is-blk-body')
    const note = make('p', 'is-blk-note')
    note.hidden = true
    note.setAttribute('role', 'status')
    el.append(body, note)
    // The row is not touched by what happens inside the block: its keys, typing and menu are the block's.
    for (const type of ['keydown', 'input', 'contextmenu']) el.addEventListener(type, (ev) => { ev.stopPropagation() })
    const doc = this.p.doc()
    const e: Entry = { id, el, body, note, text: withBlock ? undefined : '', reader: undefined, edit: undefined, editBox: undefined, loading: Promise.resolve(), run: 0, stale: false, mine: undefined, fileId: doc?.attachments?.find((a) => a.name === attachmentName(id))?.id, words: (doc && itemOf(doc, id)?.text) ?? id }
    e.loading = withBlock ? this.load(e) : Promise.resolve()
    return e
  }

  // ---- reading -----------------------------------------------------------------------------

  private say(e: Entry, text: string | undefined): void {
    e.note.hidden = text === undefined
    e.note.textContent = text ?? ''
  }

  /** Reads the text and gives it to the reader. Only for a block that is open. An attachment's already on show is read in silence: it may well be the same (see `changed`). */
  private async load(e: Entry): Promise<void> {
    const run = ++e.run
    const again = attachmentName(e.id) !== undefined && e.reader !== undefined
    if (!again) this.say(e, 'Lendo o trecho…')
    let text: string
    try {
      text = await this.p.client.block(this.p.issue, e.id)
    } catch (err) {
      if (this.gone(e, run)) return
      this.say(e, err instanceof Error ? err.message : String(err))
      return
    }
    if (this.gone(e, run)) return
    const same = again && text === e.text
    e.text = text
    this.say(e, undefined)
    if (same) return
    await this.paint(e, run)
  }

  private gone(e: Entry, run: number): boolean { return this.disposed || e.run !== run || this.entries.get(e.id) !== e }

  private async paint(e: Entry, run: number): Promise<void> {
    if (e.edit && !e.edit.done) return
    if (!e.reader) {
      try {
        const r = await this.p.reader(() => { void this.edit(e) })
        if (this.gone(e, run)) { r.dispose(); return }
        e.reader = r
        e.body.prepend(r.element)
      } catch (err) {
        if (!this.gone(e, run)) this.say(e, `Não consegui abrir o leitor de markdown do trecho: ${err instanceof Error ? err.message : String(err)}`)
        return
      }
    }
    e.reader.element.hidden = false
    e.reader.set(e.text ?? '')
  }

  // ---- writing -----------------------------------------------------------------------------

  private async edit(e: Entry): Promise<void> {
    if (e.edit && !e.edit.done) return
    await e.loading
    if (this.disposed || this.entries.get(e.id) !== e || e.text === undefined) return
    const box = make('div', 'is-blk-ed')
    e.editBox = box
    e.body.append(box)
    if (e.reader) e.reader.element.hidden = true
    const id = e.id
    e.edit = new Edit({
      key: editorKey(this.p.issue, id), slot: this.p.slot, factory: this.p.editor, container: box, host: e.el, text: e.text,
      save: async (text) => {
        let r: ActResult
        try { r = await this.p.client.setBlock(this.p.issue, id, text, e.fileId) } catch (err) {
          if (attachmentName(id) !== undefined ? isOtherFile(err) : isItemGone(err)) this.orphan(e)
          throw err
        }
        e.mine = r.items.find((i) => i.id === id)?.updated
        e.text = text
      },
      say: (text) => { this.say(e, text) },
      paste: (files) => this.p.attachImages(files),
      what: 'block',
      changedBy: () => this.p.changedBy?.(id) ?? Promise.resolve(undefined),
      adopted: (text) => { e.text = text },
      onEnd: () => {
        e.edit = undefined
        box.remove()
        e.editBox = undefined
        if (this.entries.get(id) === e) {
          if ((e.text ?? '') === '') void this.close(id)
          else void this.paint(e, ++e.run)
        }
        this.p.ended?.()
      },
    })
    await e.edit.started
  }

  // ---- what happens to the tab -------------------------------------------------------------

  /**
   * The items an event changed: an open block whose item has no block anymore (or is gone) closes; one the agent wrote is read again.
   * What is being written on an item that is gone stays, tied to nothing (`orphan`): an id is never used again.
   * An attachment has no `updated` and no event names it: what says it may have changed is a new `attachments` list (one per reading of
   * the issue), and then the open ones are read again, in silence, and painted only when the text differs. One that is gone, or is
   * another file under the same name, closes the reading; what is being written stays, tied to nothing (`orphan`).
   * What is being written is read again, whether the tab is in sight or not, and its editor decides whether somebody else changed it.
   * A block new to its item opens by itself when `opensBorn` says so; the ids opened so are answered, for the pane to bring into view.
   */
  changed(ids: readonly string[], doc: IssueDocument): string[] {
    const listed = doc.attachments !== this.files
    this.files = doc.attachments
    const before = this.seen
    this.seen = doc
    // A block new to its item, asked for in the channel the person is in, opens by itself; one that already was and changed goes on below.
    const born = this.p.opensBorn?.() === true ? bornBlocks(before, ids, doc).filter((id) => !this.entries.has(id) && this.show(id) !== undefined) : []
    if (this.entries.size === 0) return born
    const files = listed ? this.open.filter((id) => attachmentName(id) !== undefined) : []
    for (const id of [...ids, ...files]) {
      const e = this.entries.get(id)
      if (!e || born.includes(id)) continue
      const item = itemOf(doc, id)
      if (attachmentName(id) === undefined ? item === undefined : otherFile(doc, id, e.fileId)) { this.left(e); continue }
      if (item) e.words = item.text
      if (!carriesBlock(doc, id) && e.text !== '' && !(e.edit && !e.edit.done)) { void this.close(id); continue }
      if (item !== undefined && item.updated === e.mine) continue
      if (writing(e)) { void this.reread(e); continue }
      if (!carriesBlock(doc, id)) continue
      if (this.p.visible()) e.loading = this.load(e)
      else e.stale = true
    }
    return born
  }

  /** The text of a block being written, read now for its editor (`Edit.arrived`); a late answer, or one for an editor that ended, is dropped. */
  private async reread(e: Entry): Promise<void> {
    const run = ++e.run
    let text: string
    try { text = await this.p.client.block(this.p.issue, e.id) } catch { return }
    if (this.gone(e, run) || !writing(e)) return
    e.edit!.arrived(text)
  }

  setVisible(visible: boolean): void {
    if (!visible) return
    for (const e of this.entries.values()) if (e.stale) { e.stale = false; e.loading = this.load(e) }
  }

  /** Saves and closes whatever is being written; the pane is going away or the person left the tab. */
  async settle(): Promise<void> {
    for (const e of [...this.entries.values()]) if (e.edit && !e.edit.done) await e.edit.finish()
  }

  dispose(): void {
    if (this.disposed) return
    void this.settle().finally(() => {
      for (const e of this.entries.values()) { e.edit?.end(); e.reader?.dispose() }
      for (const e of this.lost) this.drop(e)
      this.entries.clear()
      this.lost.clear()
    })
    this.disposed = true
  }

  snapshot(): { open: string[]; editing: string | undefined; frames: number; editors: number } {
    return { open: this.open, editing: this.editing, frames: this.frames, editors: this.p.root.querySelectorAll('.is-blk .md-editor').length }
  }
}

/**
 * The blocks of the rows left open: each is shown when its row comes into sight, so opening everything at once makes the frames of what
 * is on the screen and not of the whole issue. No observer while no row waits.
 */
export class BlocksInSight {
  private readonly show: (id: string) => void
  private readonly rows = new Map<string, Element>()
  private eye: IntersectionObserver | undefined

  constructor(show: (id: string) => void) { this.show = show }

  want(id: string, row: Element): void {
    if (this.rows.get(id) === row) return
    this.drop(id)
    this.rows.set(id, row)
    this.eye ??= new IntersectionObserver((seen) => {
      const now = new Set(seen.filter((s) => s.isIntersecting).map((s) => s.target))
      for (const [key, el] of [...this.rows]) if (now.has(el)) { this.drop(key); this.show(key) }
    })
    this.eye.observe(row)
  }

  drop(id: string): void {
    const row = this.rows.get(id)
    if (!row) return
    this.rows.delete(id)
    this.eye?.unobserve(row)
    if (this.rows.size === 0) { this.eye?.disconnect(); this.eye = undefined }
  }

  dispose(): void { this.eye?.disconnect(); this.eye = undefined; this.rows.clear() }
}

export interface BlockFoldPorts {
  blocks: Pick<Blocks, 'show' | 'close' | 'elementOf' | 'onDidFold'>
  folds: ItemFolds
  /** The rows of this list: the blocks of the others are not looked at. */
  mine(id: string): boolean
  /** A row opened or closed: its chevron is painted again. */
  painted(id: string): void
}

/**
 * The rows whose only content is their block (an attachment, a rule of the workflow): the fold and the block are one thing, and the row
 * follows the block whoever moved it. Closed until she opens it. Closing saves what is being written; what could not be saved stays open.
 */
export class BlockFolds {
  private readonly p: BlockFoldPorts
  private readonly sight: BlocksInSight
  private readonly sub: IDisposable

  constructor(p: BlockFoldPorts) {
    this.p = p
    this.sight = new BlocksInSight((id) => { p.blocks.show(id) })
    this.sub = p.blocks.onDidFold((id, open) => {
      if (!p.mine(id)) return
      this.sight.drop(id)
      this.keep([id], open)
      p.painted(id)
    })
  }

  isOpen(id: string): boolean { return this.p.blocks.elementOf(id) !== undefined || this.p.folds.of(itemKey(id)) === false }

  toggle(id: string): void {
    const open = !this.isOpen(id)
    this.keep([id], open)
    if (open) this.p.blocks.show(id)
    else this.close(id)
    this.p.painted(id)
  }

  /** Every one at once: the open ones wait to be seen (`row`), the closed ones close now. The caller draws its rows again. */
  setAll(ids: readonly string[], open: boolean): void {
    this.keep(ids, open)
    if (!open) for (const id of ids) this.close(id)
  }

  /** A row is on the page: left open and with no block yet, it gets it when it is seen. */
  row(id: string, element: HTMLElement, hasBlock: boolean): void {
    if (hasBlock && this.isOpen(id) && !this.p.blocks.elementOf(id)) this.sight.want(id, element)
    else this.sight.drop(id)
  }
  gone(id: string): void { this.sight.drop(id) }

  private keep(ids: readonly string[], open: boolean): void {
    const moved = ids.filter((id) => (this.p.folds.of(itemKey(id)) === false) !== open)
    if (moved.length > 0) this.p.folds.set(Object.fromEntries(moved.map((id) => [itemKey(id), !open])))
  }

  private close(id: string): void {
    this.sight.drop(id)
    if (!this.p.blocks.elementOf(id)) return
    void this.p.blocks.close(id).then(() => { if (this.p.blocks.elementOf(id)) { this.keep([id], true); this.p.painted(id) } })
  }

  dispose(): void { this.sub.dispose(); this.sight.dispose() }
}

/** Something is being written in the block. (The end of the writing takes `edit` away.) */
const writing = (e: Entry): boolean => e.edit !== undefined && !e.edit.done

/** The item as the document has it; undefined for an attachment and for one that is gone. */
function itemOf(doc: IssueDocument, id: string): { text: string; updated: string } | undefined {
  if (attachmentName(id) !== undefined) return undefined
  const list = (id.startsWith('dev') ? doc.dev ?? [] : id[0] === 'r' ? doc.workflow ?? [] : id[0] === 'q' ? doc.questions : id[0] === 'p' ? doc.plan : id[0] === 'y' ? doc.yours : doc.deliverables) as { id: string; text: string; updated: string }[]
  return list.find((x) => x.id === id)
}

export { DESCRIPTION_KEY, offsetOf }
