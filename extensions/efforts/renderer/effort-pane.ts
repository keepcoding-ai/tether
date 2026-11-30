// The effort's pane: a document (the top, the open decisions, the properties, the body, the attachments and the Activity) with the
// effort's channel beside it. The three last sections are the places `ef-place-body`, `ef-place-attachments` and `ef-place-activity`.
// The pane reads the effort once and again on every `effort` event of its id (coalesced in a frame); the sections never repaint
// what the person is typing in.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { sumWork, type PaneWork, type Pending } from '../../../app/renderer/pane-work.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { EffortsIpc } from '../ipc.ts'
import { createActivity, type ActivitySnapshot } from './effort-activity.ts'
import { createAttachments, type AttachmentsSnapshot, type AttachSystem } from './effort-attachments.ts'
import { concludeReminder } from './code-rules.ts'
import { createBody, type BodySnapshot } from './effort-body.ts'
import { createChecklist } from './effort-checklist.ts'
import { createCode, type CodeSnapshot } from './effort-code.ts'
import { createDecisions } from './effort-decisions.ts'
import { createHeader } from './effort-header.ts'
import { createProps } from './effort-props.ts'
import { effortIdOf, paneTitle, type EffortActs, type EffortRead } from './effort-rules.ts'
import { ChannelSeat, EffortWork } from './effort-work.ts'
import { el } from './dom.ts'
import { glyph } from './glyphs.ts'
import type { EffortHost, MountedChannel } from './host.ts'

/** What the test reads of a pane. */
export interface EffortSnapshot {
  effortId: string
  title: string
  tabTitle: string
  status: string
  owner: string
  decisions: string[]
  review: boolean
  labels: string[]
  channel: { mounted: boolean; text: string }
  participants: string[]
  places: string[]
  body: BodySnapshot
  attachments: AttachmentsSnapshot
  code: CodeSnapshot
  /** The line beside "Concluir" ('' when hidden). */
  reminder: string
  activity: ActivitySnapshot
  loaded: boolean
  error: string | undefined
}

/** The system side of the attachments, over the preload (`window.tether`) and the extension's main half. */
function windowSystem(): AttachSystem {
  const call = <K extends keyof EffortsIpc['invoke']>(channel: K, ...args: Parameters<EffortsIpc['invoke'][K]>): Promise<Awaited<ReturnType<EffortsIpc['invoke'][K]>>> =>
    window.tether.ext.invoke('efforts', channel, ...args) as Promise<Awaited<ReturnType<EffortsIpc['invoke'][K]>>>
  return {
    pick: () => call('pick'),
    inspect: paths => call('inspect', paths),
    look: paths => call('look', paths),
    pathOf: file => window.tether.pathForFile(file),
  }
}

/** All that one pane gives to the one that takes its place: the sum's draft, and the channels it has drafts of. */
class PaneDraft {
  readonly effortId: string
  readonly channels: readonly string[]
  readonly sum: unknown

  constructor(effortId: string, channels: readonly string[], sum: unknown) {
    this.effortId = effortId
    this.channels = channels
    this.sum = sum
  }
}

export class EffortPane implements IContentRenderer, PaneWork {
  readonly element = el('div', 'ef-wb ef-ep')
  readonly effortId: string
  private readonly host: EffortHost
  private api: GroupPanelPartInitParameters['api'] | undefined
  private readonly subs: IDisposable[] = []
  private read: EffortRead | undefined
  private error: string | undefined
  private loading = false
  private again = false
  /** How many reads have started (the checklist tells by it which read came after its own gesture). */
  private reads = 0
  private frame = 0
  private disposed = false
  private mounted: { channelId: string; view: MountedChannel } | undefined
  /** The first read has ended, well or not. */
  private answered = false
  private readonly work = new EffortWork(() => { this.paintLeft() })
  /** The channel beside the document, and any other a draft still waits for. */
  private readonly seats: ChannelSeat[] = []
  private readonly sum = sumWork(() => [{ key: 'effort', work: this.work }, ...this.seats.map(s => ({ key: `channel:${s.channelId}`, work: s }))])
  private leftDrawn = ''
  private toastTimer: ReturnType<typeof setTimeout> | undefined

  private readonly main = el('div', 'ef-ep-main')
  private readonly side = el('aside', 'ef-ep-side')
  private readonly sideHead = el('div', 'ef-ep-side-h')
  private readonly sideBody = el('div', 'ef-ep-side-b')
  private readonly membersHost = el('div', 'ef-ep-members')
  private readonly fold = el('button', 'ef-ep-fold')
  private readonly notice = el('div', 'ef-notice')
  /** What could not go back to its place. */
  private readonly left = el('section', 'ef-ep-sec ef-ep-left')
  private readonly toast = el('div', 'ef-ep-toast')
  private readonly sections: HTMLElement
  private readonly acts: EffortActs
  private readonly header: ReturnType<typeof createHeader>
  private readonly decisions: ReturnType<typeof createDecisions>
  private readonly props: ReturnType<typeof createProps>
  private readonly checklist: ReturnType<typeof createChecklist>
  private readonly body: ReturnType<typeof createBody>
  private readonly attachments: ReturnType<typeof createAttachments>
  private readonly code: ReturnType<typeof createCode>
  private readonly activity: ReturnType<typeof createActivity>

  constructor(host: EffortHost, effortId: string) {
    this.host = host
    this.effortId = effortId
    this.acts = {
      root: this.element,
      work: this.work,
      request: (name, args) => host.client.request(name, args),
      act: async (name, args) => {
        try { await host.client.request(name, args); return true } catch (e) { this.say((e as Error).message || 'Não foi possível fazer isso.'); return false }
      },
    }
    this.header = createHeader({ acts: this.acts, agents: () => host.agents(), agentState: id => host.agentState(id) })
    this.decisions = createDecisions(this.acts)
    this.props = createProps({ acts: this.acts, desks: () => host.desks(), ...(host.createDesk ? { createDesk: (name: string) => host.createDesk!(name) } : {}), labels: () => host.client.labels(), openAsFile: () => { void this.openEffortFile() } })
    this.checklist = createChecklist({ acts: this.acts, keep: params => { this.api?.updateParameters(params) }, reads: () => this.reads, reread: () => { this.schedule() } })
    this.body = createBody({ acts: this.acts })
    this.attachments = createAttachments({ acts: this.acts, system: windowSystem(), open: path => { void this.openPath(path) } })
    this.code = createCode({
      acts: this.acts,
      read: (id, fresh) => host.client.readCode(id, fresh),
      ...(host.openTerminal ? { openTerminal: cwd => host.openTerminal!(cwd) } : {}),
      copy: text => { if (host.copy) host.copy(text); else void navigator.clipboard?.writeText(text) },
      ...(host.openExternal ? { openExternal: url => { host.openExternal!(url) } } : {}),
      pickFolder: () => (host.pickFolder ? host.pickFolder() : window.tether.pickFolder()),
      onStates: states => { this.header.setReminder(concludeReminder(states)) },
    })
    this.activity = createActivity({ acts: this.acts, labelName: id => host.client.label(id)?.text })
    this.sections = el('div', 'ef-ep-places')
    this.sections.append(this.checklist.section.element, this.body.section.element, this.attachments.section.element, this.code.section.element, this.activity.section.element)
  }

  /** A file of this machine: in a tab of the tether when the host can, else the system's program. */
  private async openPath(path: string): Promise<void> {
    try {
      if (this.host.openFile) { await this.host.openFile(path); return }
      const r = await window.tether.openFileExternal(path)
      if (!r.ok) this.say(r.message)
    } catch (e) { this.say((e as Error).message || 'Não foi possível abrir o arquivo.') }
  }

  private async openEffortFile(): Promise<void> {
    try {
      const r = await this.host.client.request<{ path: string }>('path', { effort: this.effortId })
      await this.openPath(r.path)
    } catch (e) { this.say((e as Error).message || 'Não foi possível achar o arquivo.') }
  }

  init(p: GroupPanelPartInitParameters): void {
    this.api = p.api
    this.checklist.restore(p.params)
    this.notice.hidden = true
    this.toast.hidden = true
    this.toast.setAttribute('role', 'alert')
    this.left.hidden = true
    this.main.append(this.notice, this.left, this.header.element, this.decisions.element, this.props.element, this.sections)
    this.fold.type = 'button'
    this.fold.title = 'Recolher o canal'
    this.fold.setAttribute('aria-label', 'Recolher o canal')
    this.fold.append(glyph('sidebar-simple'))
    this.fold.addEventListener('click', () => {
      const off = this.side.classList.toggle('folded')
      this.element.classList.toggle('side-off', off)
      this.fold.setAttribute('aria-pressed', String(off))
    })
    this.sideHead.append(this.fold)
    this.side.append(this.sideHead, this.sideBody, this.membersHost)
    this.element.append(this.main, this.side, this.toast)
    this.api.setTitle?.(paneTitle(this.host.client.get(this.effortId)?.title))
    this.subs.push(
      this.host.client.onDidChange(c => {
        if (c.kind === 'effort' && c.id !== this.effortId) return
        // What git said is the Código section's own (it asked, it repaints); the effort itself did not change.
        if (c.kind === 'code') return
        this.schedule()
      }),
      this.host.onDidChangeWorld(() => { this.schedule() }),
    )
    void this.load()
  }

  // ---- what would be lost with this pane (pane-work.ts) ------------------------------------------

  pending(): Pending { return this.sum.pending() }

  settle(): Promise<boolean> { return this.sum.settle!() }

  capture(): PaneDraft | undefined {
    const sum = this.sum.capture!()
    return sum === undefined ? undefined : new PaneDraft(this.effortId, this.seats.map(s => s.channelId), sum)
  }

  /**
   * Before the effort loads too. Each part is all or nothing, and one that this pane does not take now (it has something of
   * its own) stays in the draft, for another try. A channel's part has its seat made here, so it never waits outside for a
   * view that may not come.
   */
  restore(draft: unknown): boolean {
    if (!(draft instanceof PaneDraft) || this.disposed || draft.effortId !== this.effortId) return false
    for (const id of draft.channels) this.seat(id)
    return this.sum.restore!(draft.sum)
  }

  leaving(): () => void { return this.sum.leaving!() }

  private seat(channelId: string): ChannelSeat {
    let seat = this.seats.find(s => s.channelId === channelId)
    if (!seat) this.seats.push(seat = new ChannelSeat(channelId, () => { this.paintLeft() }))
    return seat
  }

  /** The box of what could not go back to its place, shown once the effort was read (or could not be). */
  private paintLeft(): void {
    if (this.disposed || !this.answered) return
    const rows = [...this.work.rows(), ...this.seats.flatMap(s => s.rows())]
    const drawn = rows.map(r => r.id).join('\n')
    if (drawn === this.leftDrawn) return
    this.leftDrawn = drawn
    this.left.hidden = rows.length === 0
    this.left.replaceChildren(
      el('div', 'ef-ep-dec-k', 'Não voltou para o lugar'),
      el('p', 'ef-mut', 'Isto foi escrito aqui e não foi salvo. O lugar mudou, ou já tem outro texto.'),
      ...rows.map(r => {
        const back = el('button', 'ef-btn', 'Pôr de volta')
        back.type = 'button'
        back.addEventListener('click', () => { if (!r.putBack()) this.say('Ainda não dá para pôr de volta.') })
        const discard = el('button', 'ef-btn', 'Descartar')
        discard.type = 'button'
        discard.addEventListener('click', () => { r.discard() })
        const actions = el('div', 'ef-actions')
        actions.append(back, discard)
        const row = el('div', 'ef-field')
        row.append(el('span', 'ef-field-k', r.label))
        if (r.text) {
          const text = el('textarea', 'ef-input ef-ep-area ef-ep-tall')
          text.rows = 3
          text.readOnly = true
          text.value = r.text
          text.setAttribute('aria-label', r.label)
          row.append(text)
        }
        row.append(actions)
        return row
      }),
    )
  }

  dispose(): void {
    this.disposed = true
    this.work.end() // first: taking the fields out may tell them they lost the focus
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.toastTimer) clearTimeout(this.toastTimer)
    for (const s of this.subs) s.dispose()
    this.checklist.dispose()
    this.body.dispose()
    this.attachments.dispose()
    this.code.dispose()
    this.activity.dispose()
    this.unmount()
    this.element.remove()
  }

  snapshot(): EffortSnapshot {
    const e = this.read?.effort
    return {
      effortId: this.effortId,
      title: this.element.querySelector<HTMLInputElement>('.ef-ep-title')?.value ?? '',
      tabTitle: this.api?.title ?? '',
      status: e?.status ?? '',
      owner: this.element.querySelector('.ef-ep-owner .ef-who-nm')?.textContent ?? '',
      decisions: Array.from(this.element.querySelectorAll('.ef-ep-dec .ef-ep-dec-q')).map(x => x.textContent ?? ''),
      review: !this.element.querySelector<HTMLElement>('.ef-ep-review')?.hidden,
      labels: Array.from(this.element.querySelectorAll('.ef-pr-chip .ef-lb-t')).map(x => x.textContent ?? ''),
      channel: { mounted: this.mounted !== undefined, text: this.sideBody.querySelector('.ef-ep-nochan')?.textContent ?? '' },
      participants: Array.from(this.element.querySelectorAll('.ef-pr-member .ef-who-nm')).map(x => x.textContent ?? ''),
      places: Array.from(this.sections.children).filter(c => !(c as HTMLElement).hidden).map(c => (c as HTMLElement).dataset.place ?? ''),
      body: this.body.snapshot(),
      attachments: this.attachments.snapshot(),
      code: this.code.snapshot(),
      reminder: this.element.querySelector<HTMLElement>('.ef-ep-sobrou')?.hidden === false ? this.element.querySelector('.ef-ep-sobrou')!.textContent ?? '' : '',
      activity: this.activity.snapshot(),
      loaded: this.read !== undefined,
      error: this.error,
    }
  }

  // ---- reading -----------------------------------------------------------------------------------

  private schedule(): void {
    if (this.frame || this.disposed) return
    this.frame = requestAnimationFrame(() => { this.frame = 0; void this.load() })
  }

  private async load(): Promise<void> {
    if (this.loading) { this.again = true; return }
    this.loading = true
    this.reads++
    try {
      this.read = await this.host.client.request<EffortRead>('read', { effort: this.effortId })
      this.error = undefined
    } catch (e) {
      const code = (e as { code?: string }).code
      this.error = code === 'no-effort' ? 'Esta frente não existe mais.' : ((e as Error).message || 'Não foi possível ler a frente.')
      if (code === 'no-effort') this.read = undefined
    } finally {
      this.loading = false
    }
    if (this.disposed) return
    this.answered = true
    this.paint()
    this.work.painted(this.read !== undefined)
    this.paintLeft()
    if (this.again) { this.again = false; void this.load() }
  }

  private paint(): void {
    const r = this.read
    const failed = this.error !== undefined && r === undefined
    this.notice.hidden = !failed
    if (failed) {
      const retry = el('button', 'ef-btn', 'Tentar de novo')
      retry.type = 'button'
      retry.addEventListener('click', () => { void this.load() })
      this.notice.replaceChildren(el('p', '', this.error!), retry)
    }
    for (const c of [this.header.element, this.decisions.element, this.props.element, this.sections]) c.hidden = r === undefined
    if (!r) return
    this.api?.setTitle?.(paneTitle(r.effort.title))
    this.header.update(r)
    this.decisions.update(r)
    this.props.update(r)
    if (this.error === undefined) this.checklist.update(r, this.reads)
    this.body.update(r)
    this.attachments.update(r)
    this.code.update(r)
    this.activity.update(r)
    this.paintSide(r)
  }

  // ---- the channel beside the document ------------------------------------------------------------

  private paintSide(r: EffortRead): void {
    const channelId = r.effort.channel
    if (this.mounted && this.mounted.channelId !== channelId) this.unmount()
    if (this.mounted) return
    this.sideBody.replaceChildren()
    const none = (): void => { this.sideBody.replaceChildren(el('p', 'ef-ep-nochan', 'Esta frente não tem canal')); this.props.setParticipants([]) }
    if (!channelId) { none(); return }
    const host = el('div', 'ef-ep-chan')
    this.sideBody.append(host)
    const view = this.host.mountChannel(host, channelId, { membersHost: this.membersHost })
    if (!view) { none(); return }
    this.mounted = { channelId, view }
    this.seat(channelId).attach(view.work)
    this.props.setParticipants(view.members())
    this.subs.push(view.onDidChangeMembers(() => { this.props.setParticipants(view.members()) }))
  }

  private unmount(): void {
    if (this.mounted && !this.disposed) this.seat(this.mounted.channelId).detach()
    this.mounted?.view.dispose()
    this.mounted = undefined
    this.membersHost.replaceChildren()
  }

  private say(words: string): void {
    if (this.disposed) return
    this.toast.textContent = words
    this.toast.hidden = false
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => { this.toast.hidden = true }, 6000)
  }
}

/**
 * The content the core creates before it knows the pane (a tab's `PaneShell.content`, the copy in the card, the screen with
 * no tab): it builds the effort's pane once `init` names the effort, and that one stays until `dispose`. It is this object
 * that the core asks what would be lost. With no pane (before `init`, with no effort named, after `dispose`) there is
 * nothing to lose and nothing takes a draft.
 */
export class EffortPaneShell implements IContentRenderer, PaneWork {
  readonly element = el('div', 'ef-shell')
  private pane: EffortPane | undefined
  private readonly host: EffortHost
  private readonly live: Set<EffortPane>

  constructor(host: EffortHost, live: Set<EffortPane>) { this.host = host; this.live = live }

  init(p: GroupPanelPartInitParameters): void {
    const id = effortIdOf(p.params, p.api.id)
    if (!id) return
    this.pane = new EffortPane(this.host, id)
    this.live.add(this.pane)
    this.element.append(this.pane.element)
    this.pane.init(p)
  }

  pending(): Pending { return this.pane?.pending() ?? [] }
  async settle(): Promise<boolean> { return this.pane?.settle() ?? true }
  capture(): unknown { return this.pane?.capture() }
  restore(draft: unknown): boolean { return this.pane?.restore(draft) ?? false }
  leaving(): () => void { return this.pane?.leaving() ?? (() => {}) }

  dispose(): void {
    if (this.pane) { this.live.delete(this.pane); this.pane.dispose() }
    this.pane = undefined
    this.element.remove()
  }
}

/** The effort id of a pane from its saved params. */
export const effortOf = (params: unknown, paneId: string): string | undefined => effortIdOf(params, paneId)
