// The "Extensões" screen (F9 decision 13): a tab listing the extensions (name, id, version, where they run), with
// a switch per extension that takes a choice and, when it differs from the switch, how it runs now. A change is written at once and takes effect at "Reiniciar o app" (decision 3):
// the row says so and the screen offers the restart. Registered through the pane registry like the shortcuts screen;
// one screen at a time. One from outside the product also says so, where it came from, and has a bar with what can be done with
// it; "Instalar de uma pasta…" is in the header. Those acts, turning it on, and turning on one of the product
// that makes one from outside run again (main says so), are steps of extension-install-flow.ts, and only a person starts them.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import { createActionBar, type ActionBar } from './action-bar.ts'
import type { ContextMenuItem } from './ext-api.ts'
import { InstallFlow, type FlowEnd, type InstallFlowHost } from './extension-install-flow.ts'
import { showElsewhere } from './extensions-elsewhere.ts'
import { ONLY_COPY, ONLY_HERE, stateText, type ExtensionRow, type MissingList } from './extensions-list.ts'
import { icon } from './icons.ts'
import type { PaneTabSpec } from './pane-tab-rules.ts'
import { plainText, REASON_MAX } from '../shared/extension-install.ts'
import { EXTENSIONS_TITLE } from '../shared/extensions-screen.ts'

export interface ExtensionsHost {
  /** The rows, gathered from every host (main answers over IPC), and what she has only on another machine. */
  rows(): Promise<{ rows: ExtensionRow[]; missing?: MissingList }>
  /** The switch: on or off at the next start. One from outside is only turned off by it. `asks`: nothing changed, it goes on by the question. */
  setEnabled(id: string, on: boolean): Promise<{ asks?: true }>
  /** Opens a folder in the system's file manager; answers why not. */
  openFolder(path: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** "Reiniciar o app" (the agents keep running). */
  relaunch(): void
  /** What the acts on the ones from outside need; the panel says itself that a folder is being checked. */
  install: Omit<InstallFlowHost, 'checking'>
  /** The menu of a row from outside, on the surface OUTSIDE_SURFACE; `strip`: with the strip of pins (the bar is the strip). */
  menu(x: number, y: number, rows: ContextMenuItem[], opener: HTMLElement | undefined, strip: boolean): void
}

/** The marks of the rows from outside: one surface for all of them. */
export const OUTSIDE_SURFACE = { id: 'extensions-outside', label: 'Extensões: de fora' }

const HOST_LABEL: Record<string, string> = { renderer: 'janela', main: 'app', daemon: 'tetherd' }
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export class ExtensionsPanel implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly host: ExtensionsHost
  private readonly list: HTMLElement
  private readonly restart: HTMLElement
  private readonly there: HTMLElement
  private readonly said: HTMLElement
  private readonly flow: InstallFlow
  private readonly bars = new Map<string, ActionBar>()
  private last: ExtensionRow[] = []
  private asked = 0
  private disposed = false

  constructor(host: ExtensionsHost) {
    this.host = host
    this.flow = new InstallFlow({ ...host.install, checking: on => this.say(on ? { tone: 'info', text: 'Copiando e conferindo a pasta…' } : undefined) })
    this.element = document.createElement('div')
    this.element.className = 'ext-pane'
    this.element.dataset.extensions = 'pane'
    this.element.innerHTML = `<header><div class="ext-title"><h2>${EXTENSIONS_TITLE}</h2><button type="button" class="ext-install">Instalar de uma pasta…</button></div><p class="dim">O que o Tether carrega além do núcleo. Ligar ou desligar uma extensão vale depois de "Reiniciar o app"; os agentes continuam rodando.</p></header><div class="ext-said" role="status" hidden></div><div class="ext-restart" role="status" hidden><span>Há mudanças que valem depois de reiniciar o app.</span><button type="button" class="ext-relaunch">Reiniciar o app</button></div><section class="ext-elsewhere" hidden></section><div class="ext-list" tabindex="0" role="list" aria-label="${EXTENSIONS_TITLE}"></div>`
    this.list = this.element.querySelector<HTMLElement>('.ext-list')!
    this.restart = this.element.querySelector<HTMLElement>('.ext-restart')!
    this.restart.querySelector('button')!.addEventListener('click', () => host.relaunch())
    this.there = this.element.querySelector<HTMLElement>('.ext-elsewhere')!
    this.said = this.element.querySelector<HTMLElement>('.ext-said')!
    const install = this.element.querySelector<HTMLButtonElement>('.ext-install')!
    install.prepend(icon('folder-open'))
    install.addEventListener('click', () => { void this.install() })
    this.list.addEventListener('contextmenu', ev => {
      const target = ev.target as HTMLElement
      const row = this.last.find(r => r.key === target.closest<HTMLElement>('.ext-row')?.dataset.ext)
      if (!row?.outside || target.closest('.action-bar')) return
      ev.preventDefault()
      const opener = target.closest('button') ?? undefined
      // From the keyboard there is no pointer to open it at.
      const at = ev.button === 2 || !opener ? { x: ev.clientX, y: ev.clientY } : { x: opener.getBoundingClientRect().left, y: opener.getBoundingClientRect().bottom + 4 }
      host.menu(at.x, at.y, this.acts(row), opener, true)
    })
    this.list.addEventListener('click', ev => {
      const copy = (ev.target as HTMLElement).closest('.ext-copy')
      if (copy) {
        const path = this.last.find(r => r.key === copy.closest<HTMLElement>('.ext-row')?.dataset.ext)?.outside?.onlyCopy
        if (path !== undefined) void host.openFolder(path).then(r => { this.say(r.ok ? undefined : { tone: 'error', text: `A pasta não abriu: ${r.message}` }) })
        return
      }
      const sw = (ev.target as HTMLElement).closest<HTMLButtonElement>('button.ext-toggle')
      if (!sw?.dataset.ext) return
      const ext = sw.dataset.ext
      const on = sw.getAttribute('aria-checked') !== 'true'
      const row = this.last.find(r => r.key === ext)
      const ask = (r: ExtensionRow): Promise<void> => this.end(this.flow.ask('turn-on', r.id, r.displayName), r.key, '.ext-toggle')
      if (on && row?.outside) void ask(row)
      else void host.setEnabled(ext, on).then(({ asks }) => (asks && row ? ask(row) : this.refresh(ext)))
    })
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    this.element.dataset.extensionsId = this.id
    void this.refresh()
  }

  /**
   * The way to the card of an extension from outside: with `folder`, straight to the card of that folder. It only shows; the
   * answer is the person's.
   */
  async install(folder?: string): Promise<void> { await this.end(this.flow.install(folder)) }

  /** What can be done with a row from outside: the rows of its bar, of the bar's "⋯" and of the right button. */
  private acts(r: ExtensionRow): ContextMenuItem[] {
    const { update, previous, remove } = r.outside!
    const end = (run: Promise<FlowEnd | undefined>): void => { void this.end(run, r.key) }
    return [
      ...(update
        ? [
            { id: 'extensions.update', icon: 'arrow-clockwise', label: 'Atualizar…', pin: 'primary' as const, run: () => end(this.flow.update(r.id)) },
            {
              id: 'extensions.revert', icon: 'arrow-u-up-left', label: 'Voltar à versão anterior…', ...(previous === undefined ? { disabled: true } : { tip: `Voltar à versão ${previous}…` }),
              run: () => end(this.flow.ask('revert', r.id, r.displayName)),
            },
          ]
        : []),
      ...(remove ? [{ id: 'extensions.remove', icon: 'trash', label: 'Tirar…', danger: true, run: () => end(this.flow.ask('remove', r.id, r.displayName)) }] : []),
    ]
  }

  /** Says how an act ended and shows the rows as they are now, with the keyboard back in the row it left, on `back`. */
  private async end(run: Promise<FlowEnd | undefined>, key?: string, back = '.ab-more'): Promise<void> {
    this.say(undefined)
    const said = await run
    await this.refresh()
    this.say(said)
    const active = document.activeElement
    if (key === undefined || (active && active !== document.body && !this.element.contains(active))) return
    const row = this.list.querySelector<HTMLElement>(`.ext-row[data-ext="${CSS.escape(key)}"]`)
    // Still only on the other machine: back to its button.
    const there = row ? null : this.there.querySelector<HTMLElement>(`[data-there="${CSS.escape(key)}"] button`)
    if (there) there.focus()
    else (row?.querySelector<HTMLElement>(back) ?? this.list).focus()
  }

  private say(what: FlowEnd | undefined): void {
    this.said.hidden = what === undefined
    this.said.dataset.tone = what?.tone ?? 'info'
    this.said.setAttribute('role', what?.tone === 'error' ? 'alert' : 'status')
    this.said.textContent = plainText(what?.text ?? '', REASON_MAX) // it may quote an author's text or a path
  }

  /** `switched`: the extension whose switch was used; the new one takes the keyboard when the old one had it. */
  async refresh(switched?: string): Promise<void> {
    const asked = ++this.asked
    const { rows, missing } = await this.host.rows()
    if (this.disposed || asked !== this.asked) return // a later one shows what is newer
    this.last = rows
    const focused = document.activeElement
    const refocus = switched !== undefined && focused instanceof HTMLElement && this.list.contains(focused) && focused.dataset.ext === switched
    const picking = focused instanceof HTMLElement && this.there.contains(focused) ? focused.closest<HTMLElement>('[data-there]')?.dataset.there : undefined
    showElsewhere(this.there, missing, row => { void this.end(this.flow.install(undefined, row), row.id, '.ext-toggle') })
    if (picking !== undefined) (this.there.querySelector<HTMLElement>(`[data-there="${CSS.escape(picking)}"] button`) ?? this.list).focus()
    this.dropBars()
    this.list.innerHTML = this.last.length === 0
      ? '<p class="ext-empty dim">Nenhuma extensão instalada ainda. Os recursos que virarem extensão aparecem aqui.</p>'
      : this.last.map(r => {
        const state = stateText(r)
        const describedBy = [state && this.textId(r, 'state'), r.reason && this.textId(r, 'reason'), r.pending && this.textId(r, 'pending')].filter(Boolean).join(' ')
        return `<div class="ext-row" role="listitem" data-ext="${esc(r.key)}" data-state="${r.state}">
  <div class="ext-main"><span class="ext-name">${esc(r.displayName)}</span> <code class="ext-id">${esc(r.id)}</code>${r.outside ? ' <span class="ext-outside">De fora</span>' : ''}${r.version ? ` <span class="ext-version dim">v${esc(r.version)}</span>` : ''}</div>
  ${r.description ? `<div class="ext-desc dim">${esc(r.description)}</div>` : ''}
  ${r.hosts.length ? `<div class="ext-meta dim">Roda em: ${r.hosts.map(h => HOST_LABEL[h] ?? h).join(', ')}</div>` : ''}
  ${r.outside?.source ? `<div class="ext-source dim">Pasta de origem: ${esc(r.outside.source)}</div>` : ''}
  ${r.outside?.onlyHere ? `<div class="ext-only-here">${ONLY_HERE}</div>` : ''}
  ${r.outside?.onlyCopy !== undefined ? `<div class="ext-only-here">${ONLY_COPY}</div><button type="button" class="ext-pick ext-copy" aria-label="Mostrar a pasta da cópia de ${esc(r.displayName)}">Mostrar a pasta da cópia</button>` : ''}
  ${state ? `<span class="ext-state" id="${esc(this.textId(r, 'state'))}">${esc(state)}</span>` : ''}
  ${r.choosable ? `<button type="button" class="ext-toggle" role="switch" data-ext="${esc(r.id)}" aria-checked="${r.wanted}" aria-label="${esc(r.displayName)}"${describedBy ? ` aria-describedby="${esc(describedBy)}"` : ''}>${r.wanted ? 'Ligada' : 'Desligada'}</button>` : ''}
  ${r.reason ? `<div class="ext-reason" id="${esc(this.textId(r, 'reason'))}">${esc(r.reason)}</div>` : ''}
  ${r.pending ? `<div class="ext-pending" id="${esc(this.textId(r, 'pending'))}">${esc(r.pending)}</div>` : ''}
</div>`
      }).join('')
    for (const r of this.last) if (r.outside) this.addBar(r)
    for (const b of this.list.querySelectorAll('.ext-copy')) b.prepend(icon('folder-open'))
    if (refocus) this.list.querySelector<HTMLElement>(`.ext-toggle[data-ext="${CSS.escape(switched)}"]`)?.focus()
    this.restart.hidden = !this.last.some(r => r.pending)
  }

  private addBar(r: ExtensionRow): void {
    const bar = createActionBar({
      entries: () => this.acts(r),
      label: `Ações de ${r.displayName}`,
      surface: OUTSIDE_SURFACE,
      moreLabel: `Mais ações de ${r.displayName}`,
      openMenu: (x, y, opener, rows) => this.host.menu(x, y, (rows as ContextMenuItem[] | undefined) ?? this.acts(r), opener, false),
    })
    this.bars.set(r.key, bar)
    const box = document.createElement('div')
    box.className = 'ext-acts'
    box.append(bar.element)
    this.list.querySelector(`.ext-row[data-ext="${CSS.escape(r.key)}"]`)?.append(box)
  }

  private dropBars(): void {
    for (const bar of this.bars.values()) bar.dispose()
    this.bars.clear()
  }

  /** The id of one of the texts that describe the row's switch. */
  private textId(r: ExtensionRow, text: 'state' | 'reason' | 'pending'): string { return `ext-${text}-${this.id}-${r.key}` }

  /** What the e2e reads. */
  snapshot(): { id: string; rows: ExtensionRow[] } { return { id: this.id, rows: this.last } }

  focus(): void { this.list.focus() }

  dispose(): void { this.disposed = true; this.dropBars() }
}

/** The screen's tab: its title and icon are the defaults; `close` is its ×. */
export function extensionsTab(close: (id: string) => void): PaneTabSpec {
  return { close: { label: 'Fechar', aria: 'Fechar extensões', run: close } }
}
