// One process seen up close: its card, its output live and read only (an xterm with stdin off: no key reaches the process),
// cleared and attached again on each new run, and its timeline. The same view is the detail of the pad "Processos" (inside
// the pad, with "← voltar") and the `process` pane (a tab: "Abrir em guia"). The card's content is the extension's
// (renderer.ts paints it: the row's facts and the actions); this file owns the terminal, the attachment and the timeline.
import { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import type { Disposable, ProcAttachment, TetherUi } from '../../app/renderer/ext-api.ts'
import { createTerminal } from '../../app/renderer/panel.ts'
import { terminalLinkProvider } from '../../app/renderer/terminal-links.ts'
import { applyAppearance, TerminalAddons } from '../../app/renderer/terminal-theme.ts'
import { openLink } from '../../app/renderer/link-open.ts'
import type { ProcEvent, ProcState } from '../../src/daemon/procs.ts'
import { el } from './card-parts.ts'
import { NO_OUTPUT, runSeparator, timelineItem } from './proc-rules.ts'

export interface ProcessViewHost {
  ui: TetherUi
  /** Paints the card of `name` (`p` absent: forgotten); what it returns is disposed at the next paint and with the view. */
  paintCard(card: HTMLElement, name: string, p: ProcState | undefined, view: ProcessView): Disposable[]
  /** The timeline opened or folded (the pane keeps it in its parameters). */
  onTimeline?(open: boolean): void
}

export interface ProcessSnapshot { text: string; run: string; card: string; timeline: string[]; forgotten: boolean; stdinDisabled: boolean }

export class ProcessView {
  readonly element = el('div', 'pr-out')
  readonly name: string
  private readonly host: ProcessViewHost
  private readonly ui: TetherUi
  private readonly card = el('div', 'pr-card')
  private readonly termHost = el('div', 'pr-term')
  /** "── execução 3 ──" above the screen: a process' output starts by clearing its screen (ConPTY), so it lives outside it. */
  private readonly runLine = el('div', 'pr-run')
  private readonly timeline = el('aside', 'pr-timeline')
  private readonly fit = new FitAddon()
  private readonly term: Terminal
  /** WebGL and ligatures, the same as the slot panes (follow the appearance live). */
  private readonly addons: TerminalAddons
  private run: number | undefined
  private gen = 0
  private attachment: ProcAttachment | undefined
  private events: ProcEvent[] = []
  private timelineOpen: boolean
  private forgotten = false
  private disposed = false
  private readonly subs: Disposable[] = []
  private readonly ro: ResizeObserver
  private fitTimer: ReturnType<typeof setTimeout> | undefined
  private painted: Disposable[] = []

  /** `parent`: where the view goes (the terminal opens inside the document). */
  constructor(host: ProcessViewHost, name: string, opts: { timeline: boolean; parent: HTMLElement }) {
    this.host = host
    this.ui = host.ui
    this.name = name
    this.timelineOpen = opts.timeline
    this.element.dataset.proc = name
    const body = el('div', 'pr-out-body')
    const screen = el('div', 'pr-screen')
    screen.append(this.runLine, this.termHost)
    body.append(screen, this.timeline)
    this.element.append(this.card, body)
    opts.parent.append(this.element)
    const ui = this.ui
    const term = createTerminal(ui.theme.appearance(), ui.theme.scheme(), { cursorBlink: false, disableStdin: true })
    this.term = term
    term.loadAddon(this.fit)
    term.registerLinkProvider(terminalLinkProvider(term, {
      openingCwd: () => ui.procs.get(this.name)?.card.cwd,
      open: target => openLink(target, { baseDir: ui.procs.get(this.name)?.card.cwd }),
    }))
    term.open(this.termHost)
    this.addons = new TerminalAddons(term)
    this.addons.start(ui.theme.appearance())
    this.ro = new ResizeObserver(() => this.scheduleFit())
    this.ro.observe(this.termHost)
    this.subs.push(
      ui.theme.onChange(scheme => this.repaintTerm(scheme)),
      ui.theme.onAppearance(() => this.repaintTerm(ui.theme.scheme())),
      ui.procs.onDidChange(e => this.onChange(e.names, !!e.reconnected)),
    )
    this.paint()
    void this.attach()
    void this.loadTimeline()
  }

  get timelineShown(): boolean { return this.timelineOpen }

  private repaintTerm(scheme: ReturnType<TetherUi['theme']['scheme']>): void {
    applyAppearance(this.term, this.ui.theme.appearance(), scheme)
    this.addons.update(this.ui.theme.appearance())
    this.term.refresh(0, this.term.rows - 1)
    this.scheduleFit()
  }

  private scheduleFit(): void {
    clearTimeout(this.fitTimer)
    this.fitTimer = setTimeout(() => { if (this.termHost.isConnected && this.termHost.clientHeight > 0) this.fit.fit() }, 40)
  }

  private onChange(names: string[] | undefined, reconnected: boolean): void {
    if (names && !names.includes(this.name) && !reconnected) return
    const p = this.ui.procs.get(this.name)
    if (!p) { if (names?.includes(this.name) || !names) this.setForgotten(); return }
    this.forgotten = false
    if (reconnected || p.run !== this.run) void this.attach()
    this.paint()
    if (this.timelineOpen) void this.loadTimeline()
  }

  private setForgotten(): void {
    if (this.forgotten) return
    this.forgotten = true
    this.attachment?.dispose()
    this.attachment = undefined
    this.paint()
  }

  /** Attaches to the current run: the screen is cleared and gets the scrollback, then the live output. */
  private async attach(): Promise<void> {
    const term = this.term
    const gen = ++this.gen
    const p = this.ui.procs.get(this.name)
    this.run = p?.run
    const old = this.attachment
    const a = await this.ui.procs.attach(this.name, data => { if (gen === this.gen) term.write(data) })
    old?.dispose()
    if (gen !== this.gen || this.disposed) { a.dispose(); return }
    this.attachment = a
    term.reset()
    this.runLine.textContent = p?.run ? runSeparator(p.run) : ''
    this.runLine.hidden = !p?.run
    if (a.error) term.writeln(`\x1b[31m${a.error}\x1b[0m`)
    else if (a.scrollback === undefined) term.writeln(`\x1b[2m${NO_OUTPUT(this.name)}\x1b[0m`)
    else term.write(a.scrollback)
  }

  private async loadTimeline(): Promise<void> {
    if (!this.timelineOpen) { this.drawTimeline(); return }
    const r = await this.ui.procs.info(this.name)
    if (this.disposed) return
    if (r.t === 'ok') this.events = r.events ?? []
    this.drawTimeline()
  }

  setTimeline(open: boolean): void {
    this.timelineOpen = open
    this.host.onTimeline?.(open)
    this.paint()
    void this.loadTimeline()
    this.scheduleFit()
  }

  private drawTimeline(): void {
    this.timeline.hidden = !this.timelineOpen
    if (!this.timelineOpen) return
    const head = el('div', 'pr-tl-head', 'Linha do tempo')
    const list = el('ol', 'pr-tl')
    for (const e of this.events.map(timelineItem)) {
      const li = el('li', 'pr-tl-item')
      li.append(el('span', 'pr-tl-time', e.time), el('span', 'pr-tl-who', e.who), el('span', 'pr-tl-what', e.what))
      if (e.reason) li.append(el('span', 'pr-tl-why', `motivo: ${e.reason}`))
      list.append(li)
    }
    this.timeline.replaceChildren(head, list)
    list.scrollTop = list.scrollHeight
  }

  /** The card again (the process changed, the person acted on it). */
  paint(): void {
    for (const d of this.painted) d.dispose()
    const p = this.forgotten ? undefined : this.ui.procs.get(this.name)
    this.element.dataset.forgotten = String(!p)
    this.painted = this.host.paintCard(this.card, this.name, p, this)
  }

  /** What the e2e reads: the screen's text, the card, the timeline. */
  snapshot(): ProcessSnapshot {
    const buf = this.term.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '')
    return {
      text: lines.join('\n').replace(/\n+$/, ''),
      run: this.runLine.hidden ? '' : this.runLine.textContent ?? '',
      card: this.card.textContent ?? '',
      timeline: [...this.timeline.querySelectorAll('.pr-tl-item')].map(li => li.textContent ?? ''),
      forgotten: this.element.dataset.forgotten === 'true',
      stdinDisabled: this.term.options.disableStdin === true,
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.gen++
    for (const d of this.painted) d.dispose()
    this.painted = []
    this.attachment?.dispose()
    this.ro.disconnect()
    clearTimeout(this.fitTimer)
    for (const s of this.subs) s.dispose()
    this.term.dispose()
    this.element.remove()
  }
}
