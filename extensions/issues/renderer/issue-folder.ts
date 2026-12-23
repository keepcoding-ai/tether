// The window "Pasta da issue": `issue.md` and then the attachments, as the tab's "Anexos" section lists them (same order, same icon, same
// who-and-when), over the same modal base as "Nova issue" (`is-nw`: veil, role=dialog, surfaces frozen, theme). It is born when asked and
// leaves nothing after closing: no timer, and the listeners are on the dialog that is removed. One at a time.
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import { fileIcon } from '../../../app/shared/quick-open.ts'
import type { IssueAttachment } from '../schema.ts'
import { attachLine, attachOrder } from './block-rules.ts'

export interface IssueFolderHost {
  /** Holds the shown web surfaces still under the window, until disposed. */
  freeze(): { dispose(): void }
  /** The mark of who put a file (the tab's own). */
  mark(by: string, name: string): HTMLElement
  now(): number
  mac: boolean
  /** `issue.md` was chosen: the person goes back to the issue. */
  backToIssue(): void
  /** A file was chosen: what a click on its name does (peek, or open outside when it has no preview). */
  openFile(name: string): void
  /** Opens the attachments folder in the system's file manager. */
  openFolder(): void
}

export interface IssueFolder {
  /** The tab's list or title changed: the open window follows. */
  update(title: string, list: readonly IssueAttachment[] | undefined): void
  close(): void
  readonly isOpen: boolean
}

/** The folder's name as the design has it: the title in lower case, no accents, words joined by hyphens. */
export function folderName(title: string): string {
  const s = title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return s === '' ? 'issue' : s
}

export const FOLDER_TEXT = { name: 'Pasta da issue', issue: 'issue.md', isIssue: 'a issue', none: 'Nenhum anexo ainda.', close: 'Fechar' } as const
export const explorerLabel = (mac: boolean): string => (mac ? 'Abrir no Finder' : 'Abrir no Explorador')

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (act: string, className: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.fo = act
  return b
}

const ISSUE = '#issue'

class Window implements IssueFolder {
  private readonly h: IssueFolderHost
  private readonly el = make('dialog', 'is-nw is-fo')
  private readonly heading = make('h2', 'is-nw-h is-fo-h')
  private readonly list = make('ul', 'is-fo-l')
  private readonly bd = make('div', 'is-fo-b')
  private readonly opener: HTMLElement | undefined
  private readonly frozen: { dispose(): void }
  private readonly end: () => void
  private done = false

  constructor(h: IssueFolderHost, title: string, list: readonly IssueAttachment[] | undefined, end: () => void) {
    this.h = h
    this.end = end
    const at = document.activeElement as HTMLElement | null
    this.opener = at && at !== document.body ? at : undefined
    const d = this.el
    d.setAttribute('aria-modal', 'true')
    d.setAttribute('aria-label', FOLDER_TEXT.name)
    d.tabIndex = -1
    const close = button('close', 'is-ac pri', FOLDER_TEXT.close)
    const os = button('explorer', 'is-ac quiet', explorerLabel(h.mac))
    this.bd.append(this.list)
    d.append(this.heading, this.bd, make('div', 'is-nw-g', os, close))
    d.addEventListener('keydown', (e) => { this.key(e) })
    d.addEventListener('click', (e) => { this.press(e.target as HTMLElement) })
    // Esc is answered by `key`: the dialog never closes by itself.
    d.addEventListener('cancel', (e) => { e.preventDefault() })
    this.paint(title, list)
    document.body.append(d)
    this.frozen = h.freeze()
    d.showModal()
    this.items()[0]?.focus()
  }

  get isOpen(): boolean { return !this.done }

  private items(): HTMLButtonElement[] { return [...this.list.querySelectorAll<HTMLButtonElement>('button')] }
  private all(): HTMLButtonElement[] { return [...this.el.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.disabled) }

  private paint(title: string, list: readonly IssueAttachment[] | undefined): void {
    this.heading.replaceChildren(icon('folder-open'), make('span', '', folderName(title)))
    const row = (key: string, ic: IconName, text: string, right: Node): HTMLElement => {
      const b = button('item', 'is-fo-n', icon(ic, 'is-fo-i'), make('span', 'is-fo-e', text))
      b.dataset.name = key
      return make('li', 'is-fo-r', b, right)
    }
    const at = this.h.now()
    const rows: HTMLElement[] = [row(ISSUE, 'flag', FOLDER_TEXT.issue, make('span', 'is-fo-d', FOLDER_TEXT.isIssue))]
    for (const a of attachOrder(list ?? [])) {
      const l = attachLine(a, at)
      const right = make('span', 'is-fo-d')
      if (a.by && a.byName !== undefined) right.append(this.h.mark(a.by, a.byName))
      const when = make('time', 'is-fo-t', l.whenShort)
      when.title = l.when
      right.append(when)
      rows.push(row(l.name, fileIcon(l.name) as IconName, l.name, right))
    }
    this.list.replaceChildren(...rows)
    const none = this.bd.querySelector<HTMLElement>('.is-fo-none')
    if (rows.length === 1 && !none) this.bd.append(make('p', 'is-fo-none', FOLDER_TEXT.none))
    else if (rows.length > 1 && none) none.remove()
  }

  update(title: string, list: readonly IssueAttachment[] | undefined): void {
    if (this.done) return
    const at = document.activeElement as HTMLElement | null
    const kept = at && this.list.contains(at) ? at.dataset.name : undefined
    this.paint(title, list)
    if (kept === undefined) return
    const items = this.items()
    ;(items.find((b) => b.dataset.name === kept) ?? items[0])?.focus()
  }

  private key(e: KeyboardEvent): void {
    if (e.isComposing) return
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); return }
    const down = e.key === 'ArrowDown'
    if (down || e.key === 'ArrowUp') {
      const items = this.items()
      const at = items.indexOf(document.activeElement as HTMLButtonElement)
      if (at < 0) return
      e.preventDefault()
      items[Math.max(0, Math.min(items.length - 1, at + (down ? 1 : -1)))]?.focus()
      return
    }
    if (e.key !== 'Tab') return
    // The keyboard stays in the window: past the last goes to the first, before the first to the last.
    const all = this.all()
    const at = document.activeElement
    const edge = e.shiftKey ? all[0] : all[all.length - 1]
    if (at !== edge && at !== this.el && this.el.contains(at as Node)) return
    e.preventDefault()
    ;(e.shiftKey ? all[all.length - 1] : all[0])?.focus()
  }

  private press(target: HTMLElement): void {
    const b = target.closest<HTMLElement>('[data-fo]')
    switch (b?.dataset.fo) {
      case 'close': this.close(); return
      case 'explorer': this.h.openFolder(); return
      case 'item': {
        const name = b.dataset.name
        if (name === undefined) return
        this.close()
        if (name === ISSUE) this.h.backToIssue()
        else this.h.openFile(name)
      }
    }
  }

  /** Closes the window and gives the keyboard back. */
  close(): void {
    if (this.done) return
    this.done = true
    if (this.el.open) this.el.close()
    this.el.remove()
    this.frozen.dispose()
    this.end()
    if (this.opener?.isConnected) this.opener.focus({ preventScroll: true })
  }
}

/** Opens the window; the handle to follow and close it. */
export function openIssueFolder(h: IssueFolderHost, title: string, list: readonly IssueAttachment[] | undefined, end: () => void = () => {}): IssueFolder {
  return new Window(h, title, list, end)
}
