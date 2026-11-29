// The effort's pane, three regions: the effort (a document: the top, the open decisions, the properties, the body, the
// attachments and the Activity) | the effort's channel, primary, in the centre | the management ("Neste canal" and the effort's
// desk as the Regency draws it). The layout is planned by the pane's own width in four tiers (frente-layout-rules.ts); the
// effort's and the management's widths live in the pane's params. The pane reads the effort once and again on every `effort`
// event of its id (coalesced in a frame); the sections never repaint what the person is typing in.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { identityMark, identityOf } from '../../../app/renderer/agent-identity.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { paintTree } from '../../regency/renderer/columns.ts'
import { regencyDesks } from '../../regency/renderer/desk-embed.ts'
import type { EffortsIpc } from '../ipc.ts'
import { STATUS_LABEL } from '../rules.ts'
import {
  dragFront, dragGest, foldFront, frenteParams, openFront, planOf, readFrente, setFront, setGest, toggleGest,
  type FrenteLayout, type FrentePlan,
} from './frente-layout-rules.ts'
import { createActivity, type ActivitySnapshot } from './effort-activity.ts'
import { createAttachments, type AttachmentsSnapshot, type AttachSystem } from './effort-attachments.ts'
import { concludeReminder } from './code-rules.ts'
import { createBody, type BodySnapshot } from './effort-body.ts'
import { createCode, type CodeSnapshot } from './effort-code.ts'
import { createDecisions } from './effort-decisions.ts'
import { createHeader } from './effort-header.ts'
import { createProps } from './effort-props.ts'
import { effortIdOf, paneTitle, type EffortActs, type EffortRead } from './effort-rules.ts'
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
  layout: LayoutSnapshot
}

/** The three regions as the screen draws them now (widths measured, px). */
export interface LayoutSnapshot {
  tier: FrentePlan['tier']
  front: FrentePlan['front']
  gest: FrentePlan['gest']
  /** The region open over the channel (mobile and tablet), '' when none. */
  over: '' | 'front' | 'gest'
  pane: number
  frontWidth: number
  channelWidth: number
  gestWidth: number
  /** The widths kept in the params. */
  saved: FrenteLayout
  /** "Mesa da frente": the desk drawn, '' when the effort has none. */
  desk: string
  deskRows: number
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

  // The regions: the strip (mobile), the effort | divider | the channel | divider | the management, and the veil under what
  // opens over the channel.
  private readonly strip = el('div', 'ef-ep-strip')
  private readonly stripTitle = el('button', 'ef-ep-strip-t')
  private readonly stripState = el('span', 'ef-ep-strip-st')
  private readonly stripOwner = el('span', 'ef-ep-strip-ow')
  private readonly stripFaces = el('button', 'ef-ep-strip-faces')
  private readonly row = el('div', 'ef-ep-row')
  private readonly front = el('aside', 'ef-ep-front')
  private readonly frontHead = el('div', 'ef-ep-region-h ef-ep-front-h')
  private readonly frontFold = el('button', 'ef-ep-rbtn ef-ep-front-fold')
  private readonly frontClose = el('button', 'ef-ep-rbtn ef-ep-front-close')
  private readonly frontRail = el('button', 'ef-ep-front-rail')
  private readonly frontRailTitle = el('span', 'ef-ep-rail-t')
  private readonly frontRailDot = el('i', 'ef-ep-dot')
  private readonly main = el('div', 'ef-ep-main')
  private readonly divFront = el('div', 'ef-ep-div ef-ep-div-front')
  private readonly center = el('section', 'ef-ep-center')
  private readonly divGest = el('div', 'ef-ep-div ef-ep-div-gest')
  private readonly gest = el('aside', 'ef-ep-gest')
  private readonly gestHead = el('div', 'ef-ep-region-h ef-ep-gest-h')
  private readonly gestFold = el('button', 'ef-ep-rbtn ef-ep-gest-fold')
  private readonly gestClose = el('button', 'ef-ep-rbtn ef-ep-gest-close')
  private readonly gestRail = el('button', 'ef-ep-gest-rail')
  private readonly gestBody = el('div', 'ef-ep-gest-b')
  private readonly membersHost = el('div', 'ef-ep-members')
  private readonly deskHost = el('div', 'ef-ep-desk rg-tree')
  private readonly deskEmpty = el('p', 'ef-ep-desk-empty')
  private readonly deskCount = el('span', 'ef-ep-gest-n')
  private readonly veil = el('div', 'ef-ep-veil')
  private frente: FrenteLayout = readFrente(undefined)
  private plan: FrentePlan = planOf(0, this.frente)
  private over: '' | 'front' | 'gest' = ''
  private width = 0
  private ro: ResizeObserver | undefined
  private deskSig = ''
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
    this.frente = readFrente(p.params)
    this.notice.hidden = true
    this.toast.hidden = true
    this.toast.setAttribute('role', 'alert')
    this.main.append(this.notice, this.header.element, this.decisions.element, this.props.element, this.sections)
    this.build()
    this.element.append(this.strip, this.row, this.veil, this.toast)
    this.api.setTitle?.(paneTitle(this.host.client.get(this.effortId)?.title))
    this.subs.push(
      this.host.client.onDidChange(c => {
        if (c.kind === 'effort' && c.id !== this.effortId) return
        // What git said is the Código section's own (it asked, it repaints); the effort itself did not change.
        if (c.kind === 'code') return
        this.schedule()
      }),
      this.host.onDidChangeWorld(() => { this.schedule() }),
      regencyDesks.onDidChange(() => { this.deskSig = ''; this.schedule() }),
    )
    // The tiers are the pane's own width, never the window's: the person splits the desk in halves and thirds.
    this.ro = new ResizeObserver(entries => {
      const w = Math.round(entries[entries.length - 1]?.contentRect.width ?? 0)
      if (w > 0 && w !== this.width) { this.width = w; this.applyPlan() }
    })
    this.ro.observe(this.element)
    this.applyPlan()
    void this.load()
  }

  // ---- the regions --------------------------------------------------------------------------------

  private button(b: HTMLButtonElement, tip: string, icon: Parameters<typeof glyph>[0], run: () => void): void {
    b.type = 'button'
    b.title = tip
    b.setAttribute('aria-label', tip)
    b.append(glyph(icon))
    b.addEventListener('click', ev => { ev.stopPropagation(); run() })
  }

  private build(): void {
    // The strip (mobile only): the title opens the effort over the channel, the faces open the management.
    this.stripTitle.type = 'button'
    this.stripTitle.title = 'Abrir a frente'
    this.stripTitle.addEventListener('click', () => { this.openOver('front') })
    this.stripFaces.type = 'button'
    this.stripFaces.title = 'Abrir a gestão: neste canal e a mesa da frente'
    this.stripFaces.setAttribute('aria-label', 'Abrir a gestão')
    this.stripFaces.addEventListener('click', () => { this.openOver('gest') })
    const stripFront = el('button', 'ef-ep-rbtn ef-ep-strip-front')
    this.button(stripFront, 'Abrir a frente', 'flag', () => { this.openOver('front') })
    this.strip.append(stripFront, this.stripTitle, this.stripState, this.stripOwner, el('span', 'ef-sp'), this.stripFaces)

    // The effort: its head (fold to the rail, or close when it is over the channel), its rail, its document.
    this.button(this.frontFold, 'Recolher a frente', 'sidebar-simple', () => { this.commit(foldFront(this.frente)) })
    this.button(this.frontClose, 'Fechar a frente', 'x', () => { this.closeOver() })
    this.frontHead.append(glyph('flag'), el('span', 'ef-ep-region-t', 'Frente'), el('span', 'ef-sp'), this.frontFold, this.frontClose)
    this.frontRail.type = 'button'
    this.frontRail.title = 'Abrir a frente'
    this.frontRail.setAttribute('aria-label', 'Abrir a frente')
    this.frontRail.append(this.frontRailDot, this.frontRailTitle)
    this.frontRail.addEventListener('click', () => { this.commit(openFront(this.frente)) })
    this.front.append(this.frontHead, this.frontRail, this.main)

    // The channel: the embedded view, whole, with no header of the pane over it.
    // The management: "Neste canal" (the channel view's members column) and "Mesa da frente" (the Regency's rows of the desk).
    this.button(this.gestFold, 'Recolher a gestão', 'sidebar-simple', () => { this.commit(toggleGest(this.frente)) })
    this.button(this.gestClose, 'Fechar a gestão', 'x', () => { this.closeOver() })
    this.gestHead.append(el('span', 'ef-ep-region-t', 'Gestão'), el('span', 'ef-ep-region-sub', 'canal e mesa'), el('span', 'ef-sp'), this.gestFold, this.gestClose)
    this.gestRail.type = 'button'
    this.gestRail.title = 'Abrir a gestão: neste canal e a mesa da frente'
    this.gestRail.setAttribute('aria-label', 'Abrir a gestão')
    this.gestRail.addEventListener('click', () => {
      if (this.plan.tier === 'tablet') this.openOver('gest')
      else this.commit(toggleGest(this.frente))
    })
    const members = el('section', 'ef-ep-gsec ef-ep-gsec-members')
    members.append(el('h3', 'ef-ep-gsec-t', 'Neste canal'), this.membersHost)
    const desk = el('section', 'ef-ep-gsec ef-ep-gsec-desk')
    const deskHead = el('h3', 'ef-ep-gsec-t', 'Mesa da frente')
    deskHead.append(this.deskCount)
    desk.append(deskHead, this.deskHost, this.deskEmpty)
    this.deskHost.setAttribute('role', 'tree')
    this.deskHost.setAttribute('aria-label', 'Mesa da frente')
    this.deskHost.addEventListener('click', ev => { this.onDeskClick(ev) })
    this.gestBody.append(members, desk)
    this.gest.append(this.gestHead, this.gestRail, this.gestBody)

    for (const [d, which] of [[this.divFront, 'front'], [this.divGest, 'gest']] as const) {
      d.setAttribute('role', 'separator')
      d.setAttribute('aria-orientation', 'vertical')
      d.title = which === 'front' ? 'Arraste para mudar a largura da frente' : 'Arraste para mudar a largura da gestão'
      d.addEventListener('pointerdown', ev => { this.drag(ev, which) })
    }
    this.row.append(this.front, this.divFront, this.center, this.divGest, this.gest)
    this.veil.addEventListener('click', () => { this.closeOver() })
    this.element.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && this.over !== '') { ev.stopPropagation(); ev.preventDefault(); this.closeOver() }
    })
  }

  /** Lays the regions out for the pane's width and the kept layout. */
  private applyPlan(): void {
    const plan = planOf(this.width, this.frente)
    this.plan = plan
    // A region over the channel only exists where the tier puts it over.
    if (this.over === 'front' && plan.front !== 'over') this.over = ''
    if (this.over === 'gest' && plan.gest !== 'over' && !(plan.tier === 'tablet')) this.over = ''
    const d = this.element.dataset
    d.tier = plan.tier
    d.front = plan.front
    d.gest = plan.tier === 'tablet' && this.over === 'gest' ? 'over' : plan.gest
    d.over = this.over
    this.strip.hidden = plan.tier !== 'mobile'
    this.veil.hidden = this.over === ''
    const frontShown = plan.front !== 'over' || this.over === 'front'
    const gestOver = plan.gest === 'over' || (plan.tier === 'tablet' && this.over === 'gest')
    this.front.style.width = plan.front === 'over' ? '' : `${plan.frontWidth}px`
    this.front.classList.toggle('open', this.over === 'front')
    this.front.setAttribute('aria-hidden', String(!frontShown))
    this.gest.style.width = gestOver ? '' : `${plan.gestWidth}px`
    this.gest.classList.toggle('open', this.over === 'gest')
    this.gest.setAttribute('aria-hidden', String(gestOver && this.over !== 'gest'))
    this.frontFold.hidden = plan.front !== 'region'
    this.frontClose.hidden = plan.front !== 'over'
    this.gestFold.hidden = gestOver || plan.gest !== 'region'
    this.gestClose.hidden = !gestOver
    this.divFront.hidden = plan.front === 'over'
    this.divGest.hidden = plan.gest !== 'region'
    this.paintFaces()
  }

  private openOver(which: 'front' | 'gest'): void {
    this.over = which
    this.applyPlan()
    const target = which === 'front' ? this.front : this.gest
    // The keyboard goes into what opened, so Esc closes it from there.
    requestAnimationFrame(() => { (target.querySelector<HTMLElement>('.ef-ep-region-h button:not([hidden])') ?? target).focus({ preventScroll: true }) })
  }

  private closeOver(): void {
    if (this.over === '') return
    const was = this.over
    this.over = ''
    this.applyPlan()
    ;(was === 'front' ? this.stripTitle : this.plan.tier === 'mobile' ? this.stripFaces : this.gestRail).focus({ preventScroll: true })
  }

  /** A new layout: drawn now and kept in the pane's params. */
  private commit(next: FrenteLayout): void {
    this.frente = next
    this.applyPlan()
    this.api?.updateParameters(frenteParams(this.effortId, next))
  }

  private drag(ev: PointerEvent, which: 'front' | 'gest'): void {
    if (ev.button !== 0) return
    ev.preventDefault()
    const grip = ev.currentTarget as HTMLElement
    grip.setPointerCapture(ev.pointerId)
    this.element.classList.add('dragging')
    const box = this.element.getBoundingClientRect()
    // From the layout at the start: a drag that ends on the rail remembers the width the effort had before it.
    const start = this.frente
    const move = (e: PointerEvent): void => {
      if (which === 'front') {
        const w = dragFront(e.clientX - box.left, box.width, this.plan.gestWidth)
        this.frente = setFront(start, w)
      } else {
        this.frente = setGest(this.frente, dragGest(box.right - e.clientX, box.width, this.plan.frontWidth))
      }
      this.applyPlan()
    }
    const end = (): void => {
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', end)
      grip.removeEventListener('pointercancel', end)
      this.element.classList.remove('dragging')
      this.commit(this.frente)
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', end)
    grip.addEventListener('pointercancel', end)
  }

  /** The faces of the channel's members: the management's rail and the mobile strip. */
  private paintFaces(): void {
    const list = this.mounted?.view.members() ?? []
    const ctx = regencyDesks.context()
    const faces = (): HTMLElement[] => list.slice(0, 8).map(m => {
      const who = ctx.identity(m.id) ?? { kind: '', name: m.name, seed: m.id }
      const face = el('span', 'ef-ep-face')
      face.dataset.member = m.id
      face.dataset.tone = m.tone
      face.title = m.name
      face.append(identityMark(identityOf(who), { compact: true }))
      return face
    })
    const n = el('span', 'ef-ep-faces-n', String(list.length))
    this.gestRail.replaceChildren(glyph('sidebar-simple'), ...faces(), ...(list.length > 0 ? [n] : []))
    this.stripFaces.replaceChildren(...faces(), ...(list.length > 0 ? [n.cloneNode(true)] : [document.createTextNode('Gestão')]))
  }

  // ---- "Mesa da frente" ---------------------------------------------------------------------------

  private paintDesk(r: EffortRead): void {
    const deskId = r.effort.desk ?? ''
    const model = deskId && regencyDesks.active ? regencyDesks.desk(deskId) : undefined
    const sig = model ? JSON.stringify(model.tree) : `none:${deskId}:${regencyDesks.active}`
    if (sig === this.deskSig) return
    this.deskSig = sig
    if (!model) {
      this.deskHost.replaceChildren()
      this.deskHost.hidden = true
      this.deskEmpty.hidden = false
      this.deskCount.textContent = ''
      this.deskEmpty.textContent = deskId
        ? 'A mesa desta frente não está aberta agora.'
        : 'Esta frente não tem mesa. Ligue uma mesa em “Mesa”, nas propriedades da frente.'
      return
    }
    const ctx = regencyDesks.context()
    paintTree(this.deskHost, model, { ...ctx, closedOpen: false, loading: false, view: 'desk', narrowed: true })
    const panes = model.tree[0]?.paneCount ?? 0
    this.deskCount.textContent = `${panes} guia${panes === 1 ? '' : 's'}`
    this.deskHost.hidden = false
    this.deskEmpty.hidden = true
  }

  /** A row of the desk: a pane or an agent goes to its tab; the desk's own row and its buttons stay with the Regency. */
  private onDeskClick(ev: MouseEvent): void {
    const t = ev.target instanceof Element ? ev.target : null
    if (!t || t.closest('.rg-acts')) return
    const key = t.closest<HTMLElement>('[data-target]')?.dataset.target ?? ''
    const at = key.indexOf(':')
    const kind = key.slice(0, at)
    if (at > 0 && (kind === 'pane' || kind === 'agent')) regencyDesks.go({ kind, id: key.slice(at + 1) })
  }

  dispose(): void {
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    if (this.toastTimer) clearTimeout(this.toastTimer)
    for (const s of this.subs) s.dispose()
    this.body.dispose()
    this.attachments.dispose()
    this.code.dispose()
    this.activity.dispose()
    this.ro?.disconnect()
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
      channel: { mounted: this.mounted !== undefined, text: this.center.querySelector('.ef-ep-nochan')?.textContent ?? '' },
      participants: Array.from(this.element.querySelectorAll('.ef-pr-member .ef-who-nm')).map(x => x.textContent ?? ''),
      places: Array.from(this.sections.children).map(c => (c as HTMLElement).dataset.place ?? ''),
      body: this.body.snapshot(),
      attachments: this.attachments.snapshot(),
      code: this.code.snapshot(),
      reminder: this.element.querySelector<HTMLElement>('.ef-ep-sobrou')?.hidden === false ? this.element.querySelector('.ef-ep-sobrou')!.textContent ?? '' : '',
      activity: this.activity.snapshot(),
      loaded: this.read !== undefined,
      error: this.error,
      layout: this.layoutSnapshot(),
    }
  }

  private layoutSnapshot(): LayoutSnapshot {
    const w = (e: HTMLElement): number => (e.hidden || e.getAttribute('aria-hidden') === 'true' ? 0 : Math.round(e.getBoundingClientRect().width))
    const gestOver = this.element.dataset.gest === 'over'
    return {
      tier: this.plan.tier, front: this.plan.front, gest: this.plan.gest, over: this.over,
      pane: Math.round(this.element.getBoundingClientRect().width),
      frontWidth: this.plan.front === 'over' && this.over !== 'front' ? 0 : w(this.front),
      channelWidth: w(this.center),
      gestWidth: gestOver && this.over !== 'gest' ? 0 : w(this.gest),
      saved: { ...this.frente },
      desk: this.read?.effort.desk ?? '',
      deskRows: this.deskHost.hidden ? 0 : this.deskHost.querySelectorAll('[data-target]').length,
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
    for (const c of [this.header.element, this.decisions.element, this.props.element, this.sections]) c.hidden = r === undefined
    if (!r) return
    this.api?.setTitle?.(paneTitle(r.effort.title))
    this.header.update(r)
    this.decisions.update(r)
    this.props.update(r)
    this.body.update(r)
    this.attachments.update(r)
    this.code.update(r)
    this.activity.update(r)
    this.paintStrip(r)
    this.paintSide(r)
    this.paintDesk(r)
  }

  /** The mobile strip and the effort's rail: the title, the status, the owner. */
  private paintStrip(r: EffortRead): void {
    const e = r.effort
    const status = STATUS_LABEL[e.status] ?? e.status
    this.stripTitle.textContent = e.title || 'Frente sem título'
    this.stripState.replaceChildren(el('i', 'ef-ep-dot'), document.createTextNode(status))
    this.stripState.dataset.status = e.status
    this.stripOwner.textContent = e.ownerName ? `dono: ${e.ownerName}` : 'sem dono'
    this.frontRailTitle.textContent = e.title || 'Frente'
    this.frontRail.dataset.status = e.status
    this.frontRail.title = `Abrir a frente: ${e.title} (${status})`
  }

  // ---- the channel in the centre ------------------------------------------------------------

  private paintSide(r: EffortRead): void {
    const channelId = r.effort.channel
    if (this.mounted && this.mounted.channelId !== channelId) this.unmount()
    if (this.mounted) return
    this.center.replaceChildren()
    const none = (): void => { this.center.replaceChildren(el('p', 'ef-ep-nochan', 'Esta frente não tem canal')); this.props.setParticipants([]) }
    if (!channelId) { none(); return }
    const host = el('div', 'ef-ep-chan')
    this.center.append(host)
    const view = this.host.mountChannel(host, channelId, { membersHost: this.membersHost })
    if (!view) { none(); return }
    this.mounted = { channelId, view }
    this.props.setParticipants(view.members())
    this.paintFaces()
    this.subs.push(view.onDidChangeMembers(() => { this.props.setParticipants(view.members()); this.paintFaces() }))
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
