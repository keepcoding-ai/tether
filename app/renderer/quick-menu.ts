// The quick sessions menu (DOM), opened by the Sessões button. It READS THE DAEMON'S SUMMARY (fixed size, whatever the number
// of sessions) and never holds the list of sessions: it asks the summary when it opens, draws the last known one at once,
// and while open re-asks it only when the daemon says it changed (`sessions-changed`, at most once a second). Closed, an event
// costs nothing. Typing searches ALL sessions through the daemon's query (8 results, ended ones included).
//
// Invariant: opening and looking never have an effect; every effect is born from a button inside the menu.
import type { Reply, SlotState } from '../../src/daemon/protocol.ts'
import type { SessionsSummary } from '../../src/daemon/sessions-index.ts'
import type { SessionRow } from '../../src/daemon/sessions-query.ts'
import type { RequestBody } from '../shared/api.ts'
import { agentRowOf, identityMark, identityOf, rowSeals, slotRowInput, type ProfileExtensionsOf } from './agent-identity.ts'
import { emblemOfPanel } from './tab-emblems.ts'
import { PROBE_TIMEOUT_MS, QUICK_SEARCH_LIMIT, menuFor, pauseState, searchModel, type ProbeOutcome, standingModel, type QuickLine, type QuickModel, type QuickPauseRow, type QuickPauseState } from './quick-menu-rules.ts'
import type { PauseBatch } from '../../src/daemon/pause.ts'

export interface QuickMenuHost {
  request(body: RequestBody): Promise<Reply>
  /** Brings the user to the session's tab (a stopped one or one with no tab is reopened by the same action the old menu uses). */
  openSlot(slotId: string): void
  /** The peek card on a live session; the menu closes first. */
  peekSlot(slotId: string): void
  /** The full sessions screen ("Acompanhar…"). */
  openFollow(): void
  /** The polite pause (its own preview of who receives the request, and its confirmation). */
  openPause(): void
  /** The slot the app holds for a session (its identity and state seals); absent or undefined: the line draws what it knows. */
  slotOf?(slotId: string): SlotState | undefined
  /** A profile's extensions (computer use reads them). */
  profileExtensions?: ProfileExtensionsOf
  /** The tetherd's pause (the block on top of the menu reads it; null: the tether runs). */
  pause?(): PauseBatch | null
  /** A session's name and where it sits, for the pause's groups. */
  titleOf?(slotId: string): string | undefined
  placeOf?(slotId: string): string | undefined
}

export interface QuickMenu {
  isOpen(): boolean
  setOpen(open: boolean): void
  contains(node: Node): boolean
  /** The daemon connection came up (again): the next click probes afresh, so a newer daemon brings the quick menu back. */
  onReconnect(): void
  /** The daemon said the summary changed: re-asked only while open. */
  onSessionsChanged(): void
  /** The tetherd's pause changed: the block on top is drawn again (only while open). */
  onPauseChanged(): void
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
  /** The tether's state, on top and apart from the sessions (#46). */
  const stateEl = el('div', 'qm-state')
  panel.append(stateEl, searchBox, sum, listEl, empty, footer)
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

  /** The agent's identity (left of the name) and state seals (end of the line), read from its slot; the dot keeps the state. */
  function agentParts(l: QuickLine, slotId: string, now: number): { mark?: HTMLElement; seals?: HTMLElement } {
    const slot = host.slotOf?.(slotId)
    if (slot) {
      const row = agentRowOf(slotRowInput(slot, host.profileExtensions, { ...(l.anonymous ? {} : { name: l.title }), state: false }), now)
      return { mark: identityMark(row.identity), seals: rowSeals(row.seals) }
    }
    if (!l.engine) return {}
    return { mark: identityMark(identityOf({ kind: l.engine, name: l.anonymous ? '?' : l.title, seed: slotId, emblem: emblemOfPanel(slotId) })) }
  }

  function lineEl(l: QuickLine, now: number): HTMLElement {
    const row = el('div', `qm-row ${l.kind}${l.state ? ` st-${l.state}` : ''}`)
    const go = el('button', 'qm-go')
    go.type = 'button'
    if (l.kind === 'more' || l.kind === 'loose') {
      go.classList.add('qm-note')
      go.append(el('span', undefined, l.text))
      go.dataset.act = 'follow'
      row.append(go)
      return row
    }
    go.dataset.slot = l.slotId
    go.dataset.act = 'go'
    go.append(el('span', 'dot'))
    const tx = el('span', 'tx')
    const l1 = el('span', 'l1')
    const tt = el('span', `tt${l.anonymous ? ' anon' : ''}`, l.title)
    const agent = l.slotId ? agentParts(l, l.slotId, now) : {}
    if (agent.mark) l1.append(agent.mark)
    l1.append(tt)
    if (l.kind !== 'calling') l1.append(el('span', 'w', l.stateLabel))
    l1.append(el('span', 'cw', `${l.desk} · ${l.when}`))
    if (agent.seals) l1.append(agent.seals)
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

  let pauseNow: QuickPauseState = { kind: 'running', canPause: false, pauseTitle: '' }

  function paintState(ps: QuickPauseState): void {
    stateEl.className = `qm-state ${ps.kind}`
    if (ps.kind === 'running') {
      const go = el('button', 'qm-sb', 'Pausar…')
      go.type = 'button'
      go.dataset.act = 'pause'
      go.disabled = !ps.canPause
      go.title = ps.pauseTitle
      stateEl.replaceChildren(el('span', 'qm-dot'), el('strong', 'qm-st', 'Tether rodando'), go)
      return
    }
    const top = el('div', 'qm-st-top')
    top.append(el('strong', 'qm-st', ps.title), el('small', 'qm-ago', ps.ago))
    const resume = el('button', 'qm-sb primary', 'Retomar todos')
    resume.type = 'button'
    resume.dataset.act = 'resume-all'
    resume.disabled = ps.busy
    const cancel = el('button', 'qm-sb', 'Cancelar pausa')
    cancel.type = 'button'
    cancel.dataset.act = 'cancel-pause'
    cancel.disabled = ps.busy
    cancel.title = 'Desfazer o pedido: as sessões seguem como estavam'
    const acts = el('div', 'qm-st-acts')
    acts.append(resume, cancel)
    stateEl.replaceChildren(top, el('span', 'qm-st-text', ps.text), acts)
  }

  /** The two groups of a pause in place of the standing lists: who stopped (with its note) and who the pause holds. */
  function pauseGroups(ps: Extract<QuickPauseState, { kind: 'paused' }>): HTMLElement[] {
    const out: HTMLElement[] = []
    const group = (label: string, rows: readonly QuickPauseRow[], stopped: boolean): void => {
      if (rows.length === 0) return
      out.push(el('div', 'qm-plabel', `${label} · ${rows.length}`))
      for (const r of rows) {
        const line = el('div', `qm-prow${stopped ? ' stopped' : ''}`)
        const go = el('button', 'qm-go')
        go.type = 'button'
        go.dataset.slot = r.slotId
        const head = el('span', 'qm-prow-h')
        if (stopped) head.append(el('span', 'qm-dot'))
        head.append(el('b', 'qm-prow-n', host.titleOf?.(r.slotId) ?? r.slotId), el('small', 'qm-prow-p', host.placeOf?.(r.slotId) ?? ''))
        go.append(head)
        if (r.note) go.append(el('span', 'qm-prow-note', `Nota: ${r.note}`))
        line.append(go)
        out.push(line)
      }
    }
    group('PAROU NA PAUSA', ps.stopped, true)
    group('SEGURADAS PELA PAUSA', ps.held, false)
    return out
  }

  function render(): void {
    const m = model()
    pauseNow = pauseState(host.pause?.() ?? null, summary?.byState.working ?? 0, Date.now())
    paintState(pauseNow)
    rendered = summary?.v ?? -1
    sum.hidden = !m.summary
    sum.textContent = m.summary
    sum.title = 'Abrir o acompanhamento'
    const now = Date.now()
    const paused = pauseNow.kind === 'paused' && !text.trim() ? pauseNow : undefined
    listEl.replaceChildren(...(paused ? pauseGroups(paused) : m.lines.map(l => lineEl(l, now))))
    empty.hidden = paused !== undefined || !m.empty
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
    if (act === 'resume-all' || act === 'cancel-pause') {
      // The menu stays open: the tetherd's `pause` event draws the new state in it.
      const t = act === 'cancel-pause' || (pauseNow.kind === 'paused' && pauseNow.act === 'cancel') ? 'pause-cancel' : 'pause-resume'
      for (const b of stateEl.querySelectorAll('button')) b.disabled = true
      void host.request({ t }).then(r => { if (r.t === 'error') { console.warn(`tether: ${r.message}`); render() } })
      return
    }
    if (act === 'follow' || act === 'pause') {
      close()
      if (act === 'pause') host.openPause(); else host.openFollow()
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
    else if ((ev.target as HTMLElement).closest('.qm-sum')) { close(); host.openFollow() }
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
    onPauseChanged: () => { if (isOpen()) render() },
  }
}
