// The Soul chat tab: the channel's view over a conversation of two (chat-source.ts), with what is only this tab's around it: the
// folder in the header, the list of stored conversations, the hands (hands-panel.ts), the empty, opening and failed states, the agent's tasks over the box and
// what is left of the context under it. The view, the box, the cards and the tool blocks are the channels'.
//
// Opening the chat starts processes in tetherd, and every tab of every desk is built when the app starts: so a tab out of view
// opens it only when it is first shown, unless tetherd still has it (the window reloaded), when it joins to go on hearing it.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { isAfar } from '../../../app/renderer/afar.ts'
import { followActive } from '../../../app/renderer/focus-follow.ts'
import { icon } from '../../../app/renderer/icons.ts'
import type { Pending, PaneWork } from '../../../app/renderer/pane-work.ts'
import { whenSeen } from '../../../app/renderer/when-seen.ts'
import type { MountedPair } from '../../channels/renderer/pair-mount.ts'
import type { PairPlaces, PairSource } from '../../channels/renderer/pair.ts'
import { CHAT_REQUEST, type Conversation, type SoulChatView } from '../chat-protocol.ts'
import { chatParamsOf, folderName, soulChatSource, type ChatParams, type SoulChatSource } from './chat-source.ts'
import { button, el } from './dom.ts'
import { createHandsPanel, handsWords } from './hands-panel.ts'
import { CHAT_TEXT as T } from './texts.ts'

export interface ChatPaneHost {
  request<R>(name: string, args: Record<string, unknown>): Promise<R>
  /** The channel's view over the source (channels/renderer/pair-mount.ts). */
  mount(where: HTMLElement, source: PairSource): MountedPair
  /** The pane went: the chat is closed if no tab with its id is born again. */
  left(pane: ChatPane): void
  /** What waits for the person may be another thing. */
  changed(pane: ChatPane): void
}

/** A conversation's day as the list says it: today, yesterday, or the date (with the year when it is another). */
export function dayText(at: string | undefined, now = new Date()): string {
  const d = at === undefined ? undefined : new Date(at)
  if (!d || Number.isNaN(d.getTime())) return ''
  const day = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const ago = Math.round((day(now) - day(d)) / 86_400_000)
  if (ago <= 0) return T.today
  if (ago === 1) return T.yesterday
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}) })
}

const TASK_ICON = { completed: 'check-circle', in_progress: 'circle-half', pending: 'circle' } as const
const TASK_CLASS = { completed: 'done', in_progress: 'now', pending: '' } as const

export class ChatPane implements IContentRenderer, PaneWork {
  readonly element = el('div', 'sc-pane')
  id = ''
  source: SoulChatSource | undefined
  private readonly host: ChatPaneHost
  private api: GroupPanelPartInitParameters['api'] | undefined
  private first: ChatParams | undefined
  private saved = ''
  private view: MountedPair | undefined
  private readonly subs: Array<{ dispose(): void }> = []
  private disposed = false

  // The places of the view that are this tab's.
  private readonly placeListeners = new Set<() => void>()
  private readonly actions = el('span', 'ch-pair-actions')
  private readonly above = el('div', 'sc-above')
  private readonly notice = el('div', 'sc-notice')
  private readonly tasks = el('details', 'ch-tool sc-tasks')
  private readonly facts = el('span', 'ch-pair-facts')
  private readonly free = el('span', 'sc-free')
  private readonly resumeBtn = button('ch-act', () => { this.toggleResume() }, 'clock-counter-clockwise')
  private readonly handsBtn = button('ch-act sc-hands-btn', () => { this.toggleHands() }, 'hand')
  private readonly handsCount = el('span', '')
  private readonly hands = createHandsPanel({ close: () => { this.toggleHands(false) }, again: () => { this.run(this.source!.resume()) } })
  /** The card that waited when it was last looked at. */
  private waited: string | undefined
  private blankEl: HTMLElement | undefined
  private blankKey = ''
  private toldKey = ''
  private tasksKey = ''
  private list: { element: HTMLElement; close(back: boolean): void } | undefined

  constructor(host: ChatPaneHost) {
    this.host = host
    this.resumeBtn.title = T.resume
    this.resumeBtn.setAttribute('aria-label', T.resume)
    this.resumeBtn.setAttribute('aria-haspopup', 'dialog')
    this.resumeBtn.setAttribute('aria-expanded', 'false')
    this.handsBtn.setAttribute('aria-pressed', 'false')
    this.handsBtn.append(this.handsCount)
    // The stored conversations are opened on the PC.
    this.actions.append(...(isAfar() ? [] : [this.resumeBtn]), this.handsBtn)
    this.element.addEventListener('keydown', ev => {
      if (ev.defaultPrevented || !ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.key.toLowerCase() !== 'h') return
      ev.preventDefault()
      ev.stopPropagation()
      this.toggleHands()
    })
    this.paintHands()
    this.notice.setAttribute('role', 'status')
    this.notice.hidden = true
    this.tasks.hidden = true
    this.above.append(this.notice, this.tasks)
    this.free.title = T.freeTip
    this.free.hidden = true
    this.facts.append(this.free)
  }

  init(p: GroupPanelPartInitParameters): void {
    this.api = p.api
    this.id = p.api.id
    // Afar the map says no folder: the tab's title is its name, and the conversation is the one the PC has open.
    this.first = chatParamsOf(p.params) ?? (isAfar() ? { folder: p.api.title || 'soul em chat' } : undefined)
    if (!this.first) return
    this.saved = JSON.stringify(this.first)
    const title = folderName(this.first.folder)
    if (p.api.title !== title) p.api.setTitle(title)
    this.subs.push(followActive(p.api, () => { this.focusBox() }))
    if (isAfar()) { this.subs.push(whenSeen(this.element, () => { this.start() })); return }
    if (p.api.isVisible) { this.start(); return }
    this.subs.push(p.api.onDidVisibilityChange(e => { if (e.isVisible) this.start() }))
    // Reading does not open anything: it only tells whether tetherd still has the chat.
    this.host.request(CHAT_REQUEST.read, { chat: this.id, limit: 1 }).then(() => { this.start() }, () => { /* it waits to be shown */ })
  }

  /** The conversation opens (its first read asks tetherd for the chat). */
  private start(): void {
    if (this.view || this.disposed || !this.first) return
    const places: PairPlaces = {
      sub: () => this.first!.folder,
      actions: this.actions,
      blank: () => this.blank(),
      above: this.above,
      side: this.hands.element,
      facts: this.facts,
      onDidChange: l => { this.placeListeners.add(l); return { dispose: () => { this.placeListeners.delete(l) } } },
    }
    this.source = soulChatSource(this.id, this.first, { request: (name, args) => this.host.request(name, args), onView: () => { this.onView() }, places })
    this.view = this.host.mount(this.element, this.source)
    this.subs.push(this.source.onLines(() => { this.paintHands() }))
    if (this.api?.isActive) this.focusBox()
  }

  private onView(): void {
    if (this.disposed || !this.source) return
    const params = this.source.params()
    const json = JSON.stringify(params)
    if (json !== this.saved) {
      this.saved = json
      // A key left out would keep its old value in the panel: what went is said to be gone.
      this.api?.updateParameters({ profileId: undefined, sessionId: undefined, model: undefined, effort: undefined, mode: undefined, ...params })
    }
    const v = this.source.view()
    this.paintNotice(v)
    this.paintTasks(v)
    this.paintHands()
    // The hands may cover the conversation, and what now waits for the person is there.
    const waits = this.waits()?.id
    if (waits !== undefined && waits !== this.waited && this.covered()) this.toggleHands(false)
    this.waited = waits
    const left = v?.context?.percentLeft
    this.free.hidden = left === undefined
    if (left !== undefined) this.free.textContent = T.free(Math.round(left))
    const key = JSON.stringify([v?.state, v?.reason, v?.commands])
    if (key !== this.toldKey) { this.toldKey = key; for (const l of [...this.placeListeners]) l() }
    this.host.changed(this)
  }

  /** What waits for the person, undefined when nothing does. */
  waits(): { id: string; title: string } | undefined {
    const c = this.source?.card?.now()
    return c && { id: c.id, title: c.title }
  }

  // ---------- the conversation with no line, and what went wrong ----------

  private failureButtons(v: SoulChatView): HTMLElement[] {
    if (isAfar()) return []
    const out: HTMLElement[] = [button('ch-btn primary', () => { this.run(this.source!.resume()) }, undefined, T.again)]
    // The conversation that does not open may never open (it was erased, it is open elsewhere): the tab can start another.
    if (this.source!.params().sessionId !== undefined || v.sessionId !== undefined) out.push(button('ch-btn', () => { this.run(this.source!.fresh()) }, undefined, T.fresh))
    return out
  }

  private blank(): HTMLElement | undefined {
    const v = this.source?.view()
    const state = v?.state ?? 'starting'
    const key = JSON.stringify([state === 'recovering' ? 'ready' : state, v?.reason])
    if (key === this.blankKey) return this.blankEl
    this.blankKey = key
    const box = el('div', 'sc-blank')
    if (state === 'starting') box.append(el('p', 't', T.opening), el('p', '', T.openingHint))
    else if (state === 'failed') {
      const row = el('div', 'sc-row')
      row.append(...this.failureButtons(v!))
      box.append(el('p', 't', T.downTitle), el('p', '', sentence(v!.reason ?? T.downReason)), row)
    } else {
      const p = el('p', '')
      p.append(T.lent[0], el('b', '', this.first!.folder), T.lent[1])
      box.append(el('p', 't', T.empty), p, ...(isAfar() ? [] : [button('ch-btn', () => { this.toggleResume() }, 'clock-counter-clockwise', T.resume)]))
    }
    this.blankEl = box
    return box
  }

  /** Over the box while there is a conversation to see; with none, `blank` says it in its place. */
  private paintNotice(v: SoulChatView | undefined): void {
    const show = v !== undefined && (v.state === 'recovering' || (this.source!.hasLines() && v.state !== 'ready'))
    const key = show ? JSON.stringify([v.state, v.reason]) : ''
    if (this.notice.dataset.key === key) return
    this.notice.dataset.key = key
    this.notice.hidden = !show
    this.notice.classList.toggle('failed', v?.state === 'failed')
    if (!show) { this.notice.replaceChildren(); return }
    if (v.state === 'failed') this.notice.replaceChildren(icon('warning'), el('span', 't', sentence(v.reason ?? T.downReason)), ...this.failureButtons(v))
    else this.notice.replaceChildren(icon('clock-counter-clockwise'), el('span', 't', v.state === 'starting' ? T.opening : T.recovering))
  }

  /** An act on the chat whose failure is said over the box. */
  private run(act: Promise<void>): void {
    act.catch((e: unknown) => {
      if (this.disposed) return
      this.notice.hidden = false
      this.notice.dataset.key = 'act'
      this.notice.classList.add('failed')
      this.notice.replaceChildren(icon('warning'), el('span', 't', T.failed((e as Error).message)))
    })
  }

  private paintTasks(v: SoulChatView | undefined): void {
    const list = v?.tasks ?? []
    const done = list.filter(t => t.state === 'completed').length
    // A list all done says nothing more once the turn is over.
    const show = list.length > 0 && (done < list.length || v?.turn !== undefined)
    this.tasks.hidden = !show
    const key = show ? JSON.stringify(list) : ''
    if (key === this.tasksKey) return
    this.tasksKey = key
    const now = list.find(t => t.state === 'in_progress') ?? list.find(t => t.state === 'pending')
    const head = el('summary', '')
    head.append(icon('list-checks'), el('span', 't', now?.text ?? T.tasks), el('span', 'r', T.tasksCount(done, list.length)), icon('caret-down'))
    const ul = el('ul', '')
    for (const t of list) { const li = el('li', TASK_CLASS[t.state]); li.append(icon(TASK_ICON[t.state]), el('span', '', t.text)); ul.append(li) }
    const had = this.tasks.contains(document.activeElement)
    this.tasks.replaceChildren(head, ul)
    if (had) head.focus()
  }

  // ---------- the hands ----------

  private paintHands(): void {
    const v = this.source?.view()
    const { count, warn } = handsWords(v)
    this.handsCount.textContent = count > 0 ? String(count) : ''
    this.handsBtn.classList.toggle('warn', warn)
    const name = T.hands.button(warn)
    if (this.handsBtn.title !== name) { this.handsBtn.title = name; this.handsBtn.setAttribute('aria-label', name) }
    if (!this.hands.element.hidden) this.hands.paint(v, this.source?.acts() ?? [])
  }

  /** The hands take the place of the conversation: in a narrow pane there is no room beside it (soul-chat.css). */
  private covered(): boolean { return !this.hands.element.hidden && this.view?.element.classList.contains('narrow') === true }

  private toggleHands(open = this.hands.element.hidden): void {
    if (open !== this.hands.element.hidden || !this.view) return
    const inside = this.hands.element.contains(document.activeElement)
    this.hands.element.hidden = !open
    this.element.classList.toggle('sc-hands-on', open)
    this.handsBtn.setAttribute('aria-pressed', String(open))
    this.paintHands()
    if (open) this.hands.focus()
    else if (inside) this.handsBtn.focus()
  }

  // ---------- the stored conversations ----------

  private toggleResume(): void {
    if (this.list) { this.list.close(true); return }
    if (!this.source) return
    const source = this.source
    const card = el('div', 'ch-ctl-card sc-resume')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-label', T.resume)
    card.tabIndex = -1
    const rows = el('div', 'sc-resume-rows')
    const say = (text: string): void => { rows.append(el('p', 'sc-resume-note', text)) }
    card.append(el('div', 'sc-resume-h', T.resumeHere), rows)
    const outside = (ev: Event): void => { if (ev.target instanceof Node && !card.contains(ev.target) && !this.resumeBtn.contains(ev.target)) close(false) }
    const close = (back: boolean): void => {
      if (this.list?.element !== card) return
      this.list = undefined
      document.removeEventListener('pointerdown', outside, true)
      card.remove()
      this.resumeBtn.setAttribute('aria-expanded', 'false')
      if (back) this.resumeBtn.focus()
    }
    const row = (c: Conversation): HTMLButtonElement => {
      const current = source.view()?.sessionId === c.id
      const b = button('ch-ctl-row', () => {
        close(false)
        if (!current) this.run(source.resume(c))
        this.focusBox()
      })
      const title = el('span', 'ch-ctl-lab', c.title)
      title.title = c.title
      b.append(title, el('span', 'sc-day', current ? T.resumeCurrent : c.running ? T.resumeRunning : dayText(c.at)))
      return b
    }
    const load = async (cursor?: string): Promise<void> => {
      const wait = el('p', 'sc-resume-note', T.resumeLoading)
      rows.append(wait)
      let page
      try { page = await source.conversations(cursor) } catch { page = undefined }
      if (this.list?.element !== card) return
      wait.remove()
      if (!page || page.reason) { say(page?.reason ? sentence(page.reason) : T.resumeFailed); return }
      const made = page.items.map(row)
      rows.append(...made)
      if (made.length === 0 && cursor === undefined) say(T.resumeNone)
      const next = page.cursor
      if (next !== null) rows.append(button('ch-btn sc-more', function (this: void) { rows.lastElementChild?.remove(); void load(next) }, undefined, T.resumeMore))
      if (made[0] && (card.contains(document.activeElement))) made[0].focus()
    }
    card.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(true); return }
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return
      const all = [...rows.querySelectorAll<HTMLElement>('button')]
      const at = all.indexOf(document.activeElement as HTMLElement)
      ev.preventDefault()
      all[(at + (ev.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
    })
    this.list = { element: card, close }
    this.resumeBtn.setAttribute('aria-expanded', 'true')
    this.element.append(card)
    document.addEventListener('pointerdown', outside, true)
    card.focus()
    void load()
  }

  // ---------- the pane ----------

  focusBox(): void { if (this.covered()) this.hands.focus(); else this.view?.focus() }

  pending(): Pending { return this.view?.work.pending() ?? [] }
  capture(): unknown { return this.view?.work.capture?.() }
  restore(draft: unknown): boolean { this.start(); return this.view?.work.restore?.(draft) ?? false }

  /** What the tests read. */
  snapshot(): { state: string | undefined; view: ReturnType<MountedPair['snapshot']> } { return { state: this.source?.view()?.state, view: this.view?.snapshot() } }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.list?.close(false)
    for (const s of this.subs) s.dispose()
    this.view?.dispose()
    this.element.remove()
    this.host.left(this)
  }
}

/** The service's words begin in lower case (they follow others in a log): here they are a sentence. */
function sentence(s: string): string {
  const t = s.trim()
  return t === '' ? t : `${t[0]!.toUpperCase()}${t.slice(1)}${/[.!?…]$/.test(t) ? '' : '.'}`
}
