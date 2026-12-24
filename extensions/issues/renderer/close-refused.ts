// The window that answers when the person closes an issue with something still in use on the machine: what is in use, a request to the
// owner to clean it, and the way to talk about it. Over the same modal base as "Nova issue" (`is-nw`: veil, role=dialog, surfaces
// frozen, theme), so it shows over whatever asked to close: the tab, the pad's row or a card. It follows the entries it is given while
// open; with none left, its button closes the issue. No request, no timer: what the buttons do is the host's (acts.ts).
import { icon } from '../../../app/renderer/icons.ts'
import { USED_CLOSE } from '../words.ts'
import { USED_ICON, type UsedRow } from './used-view-rules.ts'

/** What holds the closing now. `owner`: its name, as the person reads it. */
export interface Holding { owner: string; rows: readonly UsedRow[] }

export interface CloseRefusedHost {
  /** Holds the shown web surfaces still under the window, until disposed. */
  freeze(): { dispose(): void }
  /** Asks the owner to clean: the words of what became of the request. A failure throws, its cause in the message. */
  ask(): Promise<string>
  /** The window closed for the conversation about the issue. */
  talk(): void
  /** Closes the issue, now that nothing is in use: true when it closed, false when something came into use. A failure throws. */
  close(): Promise<boolean>
}

export interface CloseRefused {
  update(now: Holding): void
  close(): void
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  e.append(...children)
  return e
}
const button = (act: string, className: string, ...children: (Node | string)[]): HTMLButtonElement => {
  const b = make('button', className, ...children)
  b.type = 'button'
  b.dataset.ur = act
  return b
}

class Window implements CloseRefused {
  private readonly h: CloseRefusedHost
  private readonly end: () => void
  private readonly el = make('dialog', 'is-nw is-ur')
  private readonly heading = make('h2', '')
  private readonly lead = make('p', 'is-ur-p')
  private readonly list = make('ul', 'is-ur-l')
  private readonly stays = make('p', 'is-ur-p is-ur-s', USED_CLOSE.stays)
  /** What became of the request, or why it failed: in the place of the blue button, or above it when it is back. */
  private readonly note = make('p', 'is-ur-n')
  private readonly talk = button('talk', 'is-ac quiet', icon('chat-circle-dots'), USED_CLOSE.talk)
  private readonly go = button('go', 'is-ac pri')
  private readonly opener: HTMLElement | undefined
  private readonly frozen: { dispose(): void }
  private now: Holding
  private drawn = ''
  private busy = false
  private sent: string | undefined
  private failed: string | undefined
  private done = false

  constructor(h: CloseRefusedHost, now: Holding, end: () => void) {
    this.h = h
    this.now = now
    this.end = end
    const at = document.activeElement as HTMLElement | null
    this.opener = at && at !== document.body ? at : undefined
    const d = this.el
    d.setAttribute('aria-modal', 'true')
    d.tabIndex = -1
    const x = button('back', 'is-ur-x', icon('x'))
    x.title = USED_CLOSE.back
    x.setAttribute('aria-label', USED_CLOSE.back)
    this.note.setAttribute('role', 'status')
    d.append(make('div', 'is-ur-h', this.heading, x), this.lead, this.list, this.stays, make('div', 'is-nw-g', this.note, this.talk, this.go))
    d.addEventListener('keydown', (e) => { this.key(e) })
    d.addEventListener('click', (e) => { this.press(e.target as HTMLElement) })
    // Esc is answered by `key`; one that reaches the dialog another way closes it the same.
    d.addEventListener('cancel', (e) => { e.preventDefault(); this.close() })
    this.paint()
    document.body.append(d)
    this.frozen = h.freeze()
    d.showModal()
    this.go.focus()
  }

  update(now: Holding): void {
    if (this.done) return
    this.now = now
    this.paint()
  }

  private paint(): void {
    const { owner, rows } = this.now
    const clean = rows.length === 0
    const title = clean ? USED_CLOSE.clean : USED_CLOSE.title(rows.length)
    this.heading.textContent = title
    this.el.setAttribute('aria-label', title)
    this.lead.textContent = USED_CLOSE.open(owner)
    this.lead.hidden = this.list.hidden = this.stays.hidden = clean
    // The list is built again only when what it says changed: its scroll stays.
    const sig = JSON.stringify(rows.map((r) => [r.look, r.label, r.text, r.where, r.until]))
    if (sig !== this.drawn) {
      this.drawn = sig
      const top = this.list.scrollTop
      this.list.replaceChildren(...rows.map(rowOf))
      this.list.scrollTop = top
    }
    const said = this.failed ?? (clean ? undefined : this.sent)
    this.note.textContent = said ?? ''
    this.note.hidden = said === undefined
    this.note.classList.toggle('err', this.failed !== undefined)
    // The button leaves (or locks) with the keyboard on it: the window keeps it, so Esc and Tab still answer.
    const gone = !clean && this.sent !== undefined
    if ((gone || this.busy) && document.activeElement === this.go) (gone ? this.talk : this.el).focus()
    this.go.textContent = clean ? USED_CLOSE.close : USED_CLOSE.ask(owner)
    this.go.disabled = this.busy
    this.go.hidden = gone
  }

  private async run(): Promise<void> {
    if (this.busy || this.done) return
    const clean = this.now.rows.length === 0
    this.busy = true
    this.failed = undefined
    this.paint()
    let closed = false
    try {
      if (clean) closed = await this.h.close()
      else this.sent = await this.h.ask()
    } catch (e) { this.failed = e instanceof Error ? e.message : String(e) }
    this.busy = false
    if (this.done) return
    if (closed) { this.close(); return }
    this.paint()
    // The keyboard waited on the window itself: it goes to what can be pressed now.
    if (document.activeElement === this.el) (this.go.hidden ? this.talk : this.go).focus()
  }

  private key(e: KeyboardEvent): void {
    if (e.isComposing) return
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); return }
    if (e.key !== 'Tab') return
    // The keyboard stays in the window: past the last goes to the first, before the first to the last.
    const all = [...this.el.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.disabled && !b.hidden)
    const at = document.activeElement
    const edge = e.shiftKey ? all[0] : all[all.length - 1]
    if (at !== edge && at !== this.el && this.el.contains(at)) return
    e.preventDefault()
    ;(e.shiftKey ? all[all.length - 1] : all[0])?.focus()
  }

  private press(target: HTMLElement): void {
    switch (target.closest<HTMLElement>('[data-ur]')?.dataset.ur) {
      case 'back': this.close(); return
      case 'talk': this.close(); this.h.talk(); return
      case 'go': void this.run()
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

function rowOf(r: UsedRow): HTMLElement {
  const ico = make('span', 'is-rs-i', icon(USED_ICON[r.look]))
  ico.title = r.label
  ico.setAttribute('role', 'img')
  ico.setAttribute('aria-label', r.label)
  return make('li', 'is-ur-r', ico, make('div', 'is-rs-b', make('p', '', r.text), make('p', 'is-rs-s', `${r.where} · ${r.until ?? ''}`)))
}

/** Opens the window; the handle to follow and close it. `end`: it closed, by whatever way. */
export function openCloseRefused(h: CloseRefusedHost, now: Holding, end: () => void): CloseRefused {
  return new Window(h, now, end)
}
