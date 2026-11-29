// The quick sessions menu (DOM), opened by the Sessões button. It READS THE DAEMON'S SUMMARY (fixed size, whatever the number
// of sessions) and never holds the list of sessions: it asks the summary when it opens, draws the last known one at once,
// and while open re-asks it only when the daemon says it changed (`sessions-changed`, at most once a second). Closed, an event
// costs nothing. Typing searches ALL sessions through the daemon's query (8 results, ended ones included).
//
// Invariant: opening and looking never have an effect; every effect is born from a button inside the menu.
import type { Reply } from '../../src/daemon/protocol.ts'
import type { SessionsSummary } from '../../src/daemon/sessions-index.ts'
import type { SessionRow, ViewId } from '../../src/daemon/sessions-query.ts'
import type { RequestBody } from '../shared/api.ts'
import { PROBE_TIMEOUT_MS, QUICK_SEARCH_LIMIT, menuFor, searchModel, type ProbeOutcome, standingModel, type QuickLine, type QuickModel } from './quick-menu-rules.ts'

export interface QuickMenuHost {
  request(body: RequestBody): Promise<Reply>
  /** Brings the user to the session's tab (a stopped one or one with no tab is reopened by the same action the old menu uses). */
  openSlot(slotId: string): void
  /** The peek card on a live session; the menu closes first. */
  peekSlot(slotId: string): void
  /** The sessions box ("Acompanhar…"), on a view when the line names one ("e mais N": Chamam você; the loose line: Sem mesa). */
  openFollow(view?: ViewId): void
  /** The polite pause (its own preview of who receives the request, and its confirmation). */
  openPause(): void
}

export interface QuickMenu {
  isOpen(): boolean
  setOpen(open: boolean): void
  contains(node: Node): boolean
  /** The daemon connection came up (again): the next click probes afresh, so a newer daemon brings the quick menu back. */
  onReconnect(): void
  /** The daemon said the summary changed: re-asked only while open. */
  onSessionsChanged(): void
}

const SEARCH_DEBOUNCE_MS = 120

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

export function createQuickMenu(host: QuickMenuHost): QuickMenu {
  const btn = document.getElementById('btn-sessions') as HTMLButtonElement
  const panel = el('div')
  panel.id = 'quick-menu'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', 'Ir para uma sessão')
  panel.hidden = true
  const search = el('input')
  search.type = 'text'
  search.className = 'qm-q'
  search.placeholder = 'Ir para uma sessão…'
  search.setAttribute('aria-label', 'Ir para uma sessão')
  search.autocomplete = 'off'
  search.spellcheck = false
  const searchBox = el('div', 'qm-search')
  searchBox.append(search)
  const sum = el('button', 'qm-sum')
  sum.type = 'button'
  const listEl = el('div', 'qm-list')
  const empty = el('div', 'qm-empty')
  const footer = el('div', 'qm-ft')
  panel.append(searchBox, sum, listEl, empty, footer)
  btn.parentElement!.append(panel)

  let summary: SessionsSummary | undefined
  let rendered = -1
  let results: SessionRow[] = []
  let text = ''
  let seq = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Keyboard position: the index among the lines that can be activated. */
  let kbd = 0

  const isOpen = (): boolean => !panel.hidden

  const model = (): QuickModel => (text.trim() ? searchModel(results, summary, Date.now()) : standingModel(summary, Date.now()))

  function lineEl(l: QuickLine): HTMLElement {
    const row = el('div', `qm-row ${l.kind}${l.state ? ` st-${l.state}` : ''}`)
    const go = el('button', 'qm-go')
    go.type = 'button'
    if (l.kind === 'more' || l.kind === 'loose') {
      go.classList.add('qm-note')
      go.append(el('span', undefined, l.text))
      go.dataset.act = 'follow'
      go.dataset.view = l.kind === 'more' ? 'calling' : 'loose'
      row.append(go)
      return row
    }
    go.dataset.slot = l.slotId
    go.dataset.act = 'go'
    go.append(el('span', 'dot'))
    const tx = el('span', 'tx')
    const l1 = el('span', 'l1')
    const tt = el('span', `tt${l.anonymous ? ' anon' : ''}`, l.title)
    l1.append(tt)
    if (l.kind !== 'calling') l1.append(el('span', 'w', l.stateLabel))
    l1.append(el('span', 'cw', `${l.desk} · ${l.when}`))
    tx.append(l1)
    if (l.kind === 'calling') {
      const ask = el('span', 'ask')
      ask.append(el('span', 'why', l.reason))
      if (l.ask) ask.append(el('span', 'pd', l.ask))
      tx.append(ask)
    }
    go.append(tx)
    row.append(go)
    const act = el('button', 'qm-act', l.button)
    act.type = 'button'
    act.dataset.slot = l.slotId
    act.dataset.act = l.kind === 'calling' ? 'peek' : 'go'
    row.append(act)
    return row
  }

  /** The things the arrow keys visit: the lines' main buttons. */
  const stops = (): HTMLElement[] => [...listEl.querySelectorAll<HTMLElement>('.qm-go')]

  function paintKbd(): void {
    const s = stops()
    if (kbd >= s.length) kbd = Math.max(0, s.length - 1)
    s.forEach((b, i) => b.parentElement!.classList.toggle('kbd', i === kbd))
  }

  function render(): void {
    const m = model()
    rendered = summary?.v ?? -1
    sum.hidden = !m.summary
    sum.textContent = m.summary
    sum.title = 'Abrir o acompanhamento'
    listEl.replaceChildren(...m.lines.map(lineEl))
    empty.hidden = !m.empty
    empty.textContent = m.empty ?? ''
    footer.replaceChildren(...m.footer.map(f => {
      const b = el('button', 'qm-fb', f.label)
      b.type = 'button'
      b.dataset.act = f.action
      b.disabled = !f.enabled
      if (f.title) b.title = f.title
      return b
    }))
    paintKbd()
  }

  /** Decided once per connection: undefined until the first answer (or 2 s without one). 'old' = the daemon lacks the summary. */
  let kind: 'quick' | 'old' | undefined

  async function askSummary(): Promise<void> {
    let outcome: ProbeOutcome = 'rejected'
    try {
      const r = await Promise.race([
        host.request({ t: 'sessions-summary' }),
        new Promise<'timeout'>(res => setTimeout(() => res('timeout'), PROBE_TIMEOUT_MS)),
      ])
      if (r === 'timeout') outcome = 'timeout'
      else if (r.t === 'error' || !r.summary) outcome = 'error'
      else {
        outcome = 'ok'
        const changed = r.summary.v !== rendered
        summary = r.summary
        if (isOpen() && changed && !text.trim()) render()
      }
    } catch { /* rejected: the connection went away */ }
    if (kind !== undefined) return // decided for this connection; a later hiccup is not a verdict
    kind = menuFor(outcome)
    if (kind === 'old') { setOpen(false); btn.click() } // the click goes on to the old menu
  }

  async function askSearch(): Promise<void> {
    const mine = ++seq
    const q = text.trim()
    if (!q) { results = []; render(); return }
    try {
      const r = await host.request({ t: 'sessions-query', query: { text: q, limit: QUICK_SEARCH_LIMIT } })
      if (mine !== seq) return
      results = r.t === 'error' || !r.sessions ? [] : r.sessions.rows
    } catch { if (mine !== seq) return; results = [] }
    kbd = 0
    render()
  }

  function setOpen(open: boolean): void {
    if (open === isOpen()) return
    panel.hidden = !open
    btn.setAttribute('aria-expanded', String(open))
    btn.classList.toggle('active', open)
    if (!open) {
      clearTimeout(timer)
      seq++
      return
    }
    text = ''
    results = []
    search.value = ''
    kbd = 0
    render() // instant: the last known summary, if there is one
    search.focus({ preventScroll: true })
    void askSummary()
  }

  function close(): void { setOpen(false) }

  function activate(target: HTMLElement): void {
    const act = target.dataset.act
    const slotId = target.dataset.slot
    if (act === 'follow' || act === 'pause') {
      close()
      if (act === 'pause') host.openPause(); else host.openFollow(target.dataset.view as ViewId | undefined)
      return
    }
    if (!slotId) return
    close()
    if (act === 'peek') host.peekSlot(slotId); else host.openSlot(slotId)
  }

  // The button opens THIS menu: the capture phase on the button itself runs before the old menu's own handler.
  // On a daemon without the summary (kind 'old') the click goes on to the old menu's own handler.
  btn.addEventListener('click', ev => { if (kind === 'old') return; ev.stopImmediatePropagation(); setOpen(!isOpen()) }, true)

  panel.addEventListener('click', ev => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]')
    if (t && !(t as HTMLButtonElement).disabled) activate(t)
    else if ((ev.target as HTMLElement).closest('.qm-sum')) { close(); host.openFollow('now') }
  })
  search.addEventListener('input', () => {
    text = search.value
    clearTimeout(timer)
    if (!text.trim()) { seq++; results = []; kbd = 0; render(); return }
    timer = setTimeout(() => { void askSearch() }, SEARCH_DEBOUNCE_MS)
  })
  panel.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); btn.focus({ preventScroll: true }); return }
    const s = stops()
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (s.length === 0) return
      ev.preventDefault()
      kbd = (kbd + (ev.key === 'ArrowDown' ? 1 : -1) + s.length) % s.length
      paintKbd()
      return
    }
    if (ev.key === 'Enter' && ev.target === search) {
      ev.preventDefault()
      const cur = s[kbd]
      if (cur) activate(cur)
      return
    }
    // Typing from anywhere in the menu goes to the search box.
    if (ev.target !== search && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) search.focus({ preventScroll: true })
  })
  document.addEventListener('mousedown', ev => {
    if (isOpen() && !panel.contains(ev.target as Node) && !btn.contains(ev.target as Node)) close()
  })

  return {
    isOpen,
    setOpen,
    contains: node => panel.contains(node) || btn.contains(node),
    onReconnect: () => { kind = undefined },
    onSessionsChanged: () => { if (isOpen()) void askSummary() },
  }
}
