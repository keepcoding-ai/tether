// The effort's pane: a document (the top, the open decisions, the properties, the body, the attachments and the Activity) with the
// effort's channel beside it. The three last sections are the places `ef-place-body`, `ef-place-attachments` and `ef-place-activity`.
// The pane reads the effort once and again on every `effort` event of its id (coalesced in a frame); the sections never repaint
// what the person is typing in.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { STATUS_LABEL } from '../rules.ts'
import type { EffortsIpc } from '../ipc.ts'
import { createActivity, type ActivitySnapshot } from './effort-activity.ts'
import { createAttachments, type AttachmentsSnapshot, type AttachSystem } from './effort-attachments.ts'
import { concludeReminder } from './code-rules.ts'
import { createBody, type BodySnapshot } from './effort-body.ts'
import { createCode, type CodeSnapshot } from './effort-code.ts'
import { createDecisions } from './effort-decisions.ts'
import { createHeader } from './effort-header.ts'
import { createProps } from './effort-props.ts'
import { NARROW_TABS, effortIdOf, isNarrow, narrowTabOf, narrowTabParams, paneTitle, type EffortActs, type EffortRead, type NarrowTab } from './effort-rules.ts'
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

export class EffortPane implements IContentRenderer {
  readonly element = el('div', 'ef-wb ef-ep')
  readonly effortId: string
  private readonly host: EffortHost
  private api: GroupPanelPartInitParameters['api'] | undefined
  private readonly subs: IDisposable[] = []
  private read: EffortRead | undefined
  private error: string | undefined
  private loading = false
  private again = false
  private frame = 0
  private disposed = false
  private mounted: { channelId: string; view: MountedChannel } | undefined
  private toastTimer: ReturnType<typeof setTimeout> | undefined

  private readonly main = el('div', 'ef-ep-main')
  // The top (title, status, owner, open decision) stays above the narrow switch; the details are the properties and the places.
  private readonly top = el('div', 'ef-ep-top')
  private readonly details = el('div', 'ef-ep-details')
  private readonly switchEl = el('div', 'ef-ep-switch')
  private readonly tabButtons = new Map<NarrowTab, HTMLButtonElement>()
  private tab: NarrowTab = 'channel'
  private resizer: ResizeObserver | undefined
  private readonly side = el('aside', 'ef-ep-side')
  private readonly sideHead = el('div', 'ef-ep-side-h')
  private readonly sideName = el('span', 'ef-ep-side-n')
  private readonly sideStatus = el('span', 'ef-ep-side-st')
  private readonly sideBody = el('div', 'ef-ep-side-b')
  private readonly membersHost = el('div', 'ef-ep-members')
  private readonly fold = el('button', 'ef-ep-fold')
  private readonly notice = el('div', 'ef-notice')
  private readonly toast = el('div', 'ef-ep-toast')
  private readonly sections: HTMLElement
  private readonly acts: EffortActs
  private readonly header: ReturnType<typeof createHeader>
  private readonly decisions: ReturnType<typeof createDecisions>
  private readonly props: ReturnType<typeof createProps>
  private readonly body: ReturnType<typeof createBody>
  private readonly attachments: ReturnType<typeof createAttachments>
  private readonly code: ReturnType<typeof createCode>
  private readonly activity: ReturnType<typeof createActivity>

  constructor(host: EffortHost, effortId: string) {
    this.host = host
    this.effortId = effortId
    this.acts = {
      root: this.element,
      request: (name, args) => host.client.request(name, args),
      act: async (name, args) => {
        try { await host.client.request(name, args); return true } catch (e) { this.say((e as Error).message || 'Não foi possível fazer isso.'); return false }
      },
    }
    this.header = createHeader({ acts: this.acts, agents: () => host.agents(), agentState: id => host.agentState(id) })
    this.decisions = createDecisions(this.acts)
    this.props = createProps({ acts: this.acts, desks: () => host.desks(), ...(host.createDesk ? { createDesk: (name: string) => host.createDesk!(name) } : {}), labels: () => host.client.labels(), openAsFile: () => { void this.openEffortFile() } })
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
    this.sections.append(this.body.section.element, this.attachments.section.element, this.code.section.element, this.activity.section.element)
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
    this.notice.hidden = true
    this.toast.hidden = true
    this.toast.setAttribute('role', 'alert')
    this.tab = narrowTabOf(p.params)
    this.top.append(this.notice, this.header.element, this.decisions.element)
    this.details.append(this.props.element, this.sections)
    this.switchEl.setAttribute('role', 'tablist')
    for (const { key, label } of NARROW_TABS) {
      const b = el('button', 'ef-ep-tab', label)
      b.type = 'button'
      b.setAttribute('role', 'tab')
      b.addEventListener('click', () => { this.setTab(key) })
      this.tabButtons.set(key, b)
      this.switchEl.append(b)
    }
    this.main.append(this.top, this.switchEl, this.details)
    this.paintTab()
    this.fold.type = 'button'
    this.fold.title = 'Recolher o canal'
    this.fold.setAttribute('aria-label', 'Recolher o canal')
    this.fold.append(glyph('sidebar-simple'))
    this.fold.addEventListener('click', () => {
      const off = this.side.classList.toggle('folded')
      this.element.classList.toggle('side-off', off)
      this.fold.setAttribute('aria-pressed', String(off))
    })
    this.sideHead.append(this.sideName, this.sideStatus, this.fold)
    this.side.append(this.sideHead, this.sideBody, this.membersHost)
    this.element.append(this.main, this.side, this.toast)
    this.api.setTitle?.(paneTitle(this.host.client.get(this.effortId)?.title))
    // The width that counts is the pane's own, not the window's.
    if (typeof ResizeObserver !== 'undefined') {
      this.resizer = new ResizeObserver(entries => {
        const w = entries[entries.length - 1]?.contentRect.width ?? 0
        this.element.classList.toggle('narrow', isNarrow(w))
      })
      this.resizer.observe(this.element)
    }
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

  dispose(): void {
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.resizer?.disconnect()
    for (const s of this.subs) s.dispose()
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
      places: Array.from(this.sections.children).map(c => (c as HTMLElement).dataset.place ?? ''),
      body: this.body.snapshot(),
      attachments: this.attachments.snapshot(),
      code: this.code.snapshot(),
      reminder: this.element.querySelector<HTMLElement>('.ef-ep-sobrou')?.hidden === false ? this.element.querySelector('.ef-ep-sobrou')!.textContent ?? '' : '',
      activity: this.activity.snapshot(),
      loaded: this.read !== undefined,
      error: this.error,
    }
  }

  private setTab(tab: NarrowTab): void {
    if (tab === this.tab) return
    this.tab = tab
    this.paintTab()
    this.api?.updateParameters(narrowTabParams(tab))
  }

  private paintTab(): void {
    this.element.dataset.tab = this.tab
    for (const [key, b] of this.tabButtons) b.setAttribute('aria-selected', String(key === this.tab))
  }

  // ---- reading -----------------------------------------------------------------------------------

  private schedule(): void {
    if (this.frame || this.disposed) return
    this.frame = requestAnimationFrame(() => { this.frame = 0; void this.load() })
  }

  private async load(): Promise<void> {
    if (this.loading) { this.again = true; return }
    this.loading = true
    try {
      this.read = await this.host.client.request<EffortRead>('read', { effort: this.effortId })
      this.error = undefined
    } catch (e) {
      const code = (e as { code?: string }).code
      this.error = code === 'no-effort' ? 'Este effort não existe mais.' : ((e as Error).message || 'Não foi possível ler o effort.')
      if (code === 'no-effort') this.read = undefined
    } finally {
      this.loading = false
    }
    if (this.disposed) return
    this.paint()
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
    for (const c of [this.header.element, this.decisions.element, this.props.element, this.sections, this.switchEl]) c.hidden = r === undefined
    if (!r) return
    this.api?.setTitle?.(paneTitle(r.effort.title))
    this.header.update(r)
    this.decisions.update(r)
    this.props.update(r)
    this.body.update(r)
    this.attachments.update(r)
    this.code.update(r)
    this.activity.update(r)
    this.paintSide(r)
  }

  // ---- the channel beside the document ------------------------------------------------------------

  private paintSide(r: EffortRead): void {
    const channelId = r.effort.channel
    this.sideName.textContent = r.room ? `#${r.room}` : ''
    this.sideStatus.textContent = STATUS_LABEL[r.effort.status]
    this.sideStatus.dataset.status = r.effort.status
    if (this.mounted && this.mounted.channelId !== channelId) this.unmount()
    if (this.mounted) return
    this.sideBody.replaceChildren()
    const none = (): void => { this.sideBody.replaceChildren(el('p', 'ef-ep-nochan', 'Este effort não tem canal')); this.props.setParticipants([]) }
    if (!channelId) { none(); return }
    const host = el('div', 'ef-ep-chan')
    this.sideBody.append(host)
    const view = this.host.mountChannel(host, channelId, { membersHost: this.membersHost })
    if (!view) { none(); return }
    this.mounted = { channelId, view }
    this.props.setParticipants(view.members())
    this.subs.push(view.onDidChangeMembers(() => { this.props.setParticipants(view.members()) }))
  }

  private unmount(): void {
    this.mounted?.view.dispose()
    this.mounted = undefined
    this.membersHost.replaceChildren()
  }

  private say(words: string): void {
    this.toast.textContent = words
    this.toast.hidden = false
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => { this.toast.hidden = true }, 6000)
  }
}

/** The effort id of a pane from its saved params. */
export const effortOf = (params: unknown, paneId: string): string | undefined => effortIdOf(params, paneId)
