// The "Ações rápidas" screen: the editor of one surface's marks (a menu or an action bar), a tab like the settings page.
// On top, which surface is edited (the ones seen in this session, surface-catalog.ts) and the search by label. Below, every
// action and group of the surface with its three marks (hide, star, pin) as the base lets them (rules.ts screenRows), and two
// columns: the strip, each pin drawn by pin-button.ts with its real look, its own menu on the right button (pin-menu.ts) and
// dragged to another place or side (pin-drag.ts); the quick rows, dragged to reorder. Every write goes through
// menu-state.ts; the screen draws again on its echo (onMenuStateChange) and when a surface shows something new.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneTabSpec } from '../../app/renderer/ext-api.ts'
import { followActive } from '../../app/renderer/focus-follow.ts'
import { icon, ICON_NAMES, type IconName } from '../../app/renderer/icons.ts'
import { applyMark, applyMovePin, applyMoveStar, getMenuState, onMenuStateChange } from '../../app/renderer/menu-state.ts'
import { pinButton } from '../../app/renderer/pin-button.ts'
import { attachPinDrag } from '../../app/renderer/pin-drag.ts'
import { openPinMenu } from '../../app/renderer/pin-menu.ts'
import { createSelect } from '../../app/renderer/select-button.ts'
import { onSurfaceNoted, registeredSurfaces, seenSurfaces, surfaceCatalog, UNNAMED_SURFACE, type SurfaceCatalog } from '../../app/renderer/surface-catalog.ts'
import type { Mark } from '../../app/shared/actions/index.ts'
import { QUICK_ACTIONS_TITLE } from '../../app/shared/quick-actions.ts'
import { filterRows, listedSurfaces, screenColumns, screenRows, type ColumnPin, type ScreenRow } from './rules.ts'

/** How a mark looks on a row (the menu's own icons, main.ts MARK_LOOK). */
const MARK_LOOK: Record<Mark, { off: IconName; on: IconName; set: string; unset: string }> = {
  hide: { off: 'eye-slash', on: 'eye-slash-fill', set: 'Ocultar do menu', unset: 'Mostrar no menu' },
  star: { off: 'star', on: 'star-fill', set: 'Pôr nas linhas do topo', unset: 'Tirar das linhas do topo' },
  pin: { off: 'push-pin', on: 'push-pin-fill', set: 'Pôr na faixa de ícones', unset: 'Tirar da faixa de ícones' },
}
const MARKS: readonly Mark[] = ['hide', 'star', 'pin']

export const UNSEEN = 'Este menu ainda não apareceu nesta sessão: abra-o uma vez para ver as ações dele aqui.'
export const NONE_SEEN = 'Nenhum menu apareceu ainda nesta sessão: abra um menu ou uma barra de ações e volte aqui.'

const iconOf = (name: string | undefined): SVGSVGElement[] => (name && (ICON_NAMES as readonly string[]).includes(name) ? [icon(name as IconName)] : [])

/** What a test reads of the screen. */
export interface QuickActionsSnapshot {
  id: string
  surface: string | undefined
  surfaces: string[]
  query: string
  empty: string | undefined
  rows: { id: string; label: string; kind: 'group' | 'action'; marks: Record<Mark, { on: boolean; allowed: boolean }> }[]
  strip: { id: string; mode: string; side: string; text: boolean }[]
  starred: string[]
}

export class QuickActionsPanel implements IContentRenderer {
  readonly element: HTMLElement
  id = ''
  private readonly disposers: Array<{ dispose(): void }> = []
  private disposed = false
  private surface: string | undefined
  private query = ''
  private catalog: SurfaceCatalog | undefined
  private rows: ScreenRow[] = []
  private pins: ColumnPin[] = []
  private stars: string[] = []
  private emptyText: string | undefined
  private readonly select = createSelect({ label: 'Menu', className: 'qa-surface', value: '', rows: [], placeholder: 'Nenhum menu' })
  private readonly input: HTMLInputElement
  private readonly list: HTMLElement
  private readonly empty: HTMLElement
  private readonly stripEl: HTMLElement
  private readonly gap: HTMLElement
  private readonly starsEl: HTMLElement

  constructor(surface?: string) {
    this.surface = surface
    this.element = document.createElement('div')
    this.element.className = 'qa-pane'
    this.element.dataset.quickActions = 'pane'
    this.element.innerHTML = `
      <div class="qa-head">
        <div class="qa-search">
          <span class="mag"></span>
          <input class="qa-q" placeholder="Buscar ações" autocomplete="off" spellcheck="false" aria-label="Buscar ações">
        </div>
      </div>
      <div class="qa-empty" role="status" hidden></div>
      <div class="qa-body">
        <ul class="qa-list" aria-label="Ações do menu"></ul>
        <aside class="qa-cols">
          <section class="qa-col"><h3>Faixa</h3><div class="qa-strip" role="group" aria-label="Ações fixadas"></div></section>
          <section class="qa-col"><h3>Rápidas</h3><ol class="qa-stars" aria-label="Linhas do topo"></ol></section>
        </aside>
      </div>`
    const q = <T extends Element>(sel: string): T => this.element.querySelector<T>(sel)!
    q('.qa-head').prepend(this.select.element)
    q('.mag').replaceWith(icon('magnifying-glass', 'mag'))
    this.input = q('.qa-q'); this.list = q('.qa-list'); this.empty = q('.qa-empty'); this.stripEl = q('.qa-strip'); this.starsEl = q('.qa-stars')
    this.gap = document.createElement('span'); this.gap.className = 'qa-gap'
    this.select.onChange = v => this.setSurface(v)
    this.input.addEventListener('input', () => { this.query = this.input.value; this.drawList() })
    this.input.addEventListener('keydown', ev => { if (ev.key === 'Escape' && this.input.value) { ev.preventDefault(); ev.stopPropagation(); this.input.value = ''; this.query = ''; this.drawList() } })
    this.wireStars()
    const undrag = attachPinDrag({
      container: this.stripEl,
      enabled: () => this.catalog?.customization.reorder === true,
      gap: () => this.gap,
      drop: (id, beforeId, side) => { const c = this.catalog; if (c) void applyMovePin(c.id, id, beforeId, side, c.preset) },
    })
    this.disposers.push({ dispose: undrag }, { dispose: onMenuStateChange(() => this.refresh()) }, { dispose: onSurfaceNoted(() => this.refresh()) })
    this.refresh()
  }

  init(params: GroupPanelPartInitParameters): void {
    this.id = params.api.id
    this.element.dataset.quickActionsId = this.id
    this.disposers.push(followActive(params.api, () => this.focus()))
  }

  focus(): void {
    if (!this.disposed && !this.element.contains(document.activeElement)) this.input.focus()
  }

  /** Edits another surface (the door that opened the screen names it). */
  setSurface(id: string): void {
    if (id === this.surface) return
    this.surface = id
    this.refresh()
  }

  /** Reads the catalog and the marks again and draws everything. */
  refresh(): void {
    if (this.disposed) return
    const doc = getMenuState()
    const listed = listedSurfaces(registeredSurfaces(), surfaceCatalog, doc)
    // The default (and a surface that holds nothing to configure) is the one seen last of those listed.
    const lastListed = [...seenSurfaces()].reverse().find(id => listed.some(l => l.id === id))
    if (this.surface === undefined || (surfaceCatalog(this.surface) !== undefined && !listed.some(l => l.id === this.surface))) this.surface = lastListed
    // A surface named by a door and never seen has no catalog: it stays, under the generic name, to say so.
    const options = this.surface !== undefined && !listed.some(l => l.id === this.surface) ? [...listed, { id: this.surface, label: UNNAMED_SURFACE }] : listed
    this.select.setOptions(options.map(o => ({ value: o.id, label: o.label })))
    this.select.value = this.surface ?? ''
    this.catalog = this.surface !== undefined ? surfaceCatalog(this.surface) : undefined
    this.emptyText = this.surface === undefined ? NONE_SEEN : this.catalog ? undefined : UNSEEN
    this.empty.textContent = this.emptyText ?? ''
    this.empty.hidden = this.emptyText === undefined
    this.element.querySelector<HTMLElement>('.qa-body')!.hidden = this.emptyText !== undefined
    this.rows = this.catalog ? screenRows(this.catalog, doc) : []
    const cols = this.catalog ? screenColumns(this.catalog, doc) : { strip: [], starred: [] }
    this.pins = cols.strip
    this.stars = cols.starred.map(s => s.id)
    this.drawList()
    this.drawStrip()
    this.starsEl.replaceChildren(...cols.starred.map(s => {
      const li = document.createElement('li'); li.className = 'qa-star'; li.draggable = true; li.dataset.id = s.id
      li.append(...iconOf(s.icon), document.createTextNode(s.label))
      return li
    }))
    if (cols.starred.length === 0) this.starsEl.append(this.hint('Marque ações com', 'star'))
  }

  private hint(text: string, name: IconName): HTMLElement {
    const h = document.createElement('li'); h.className = 'qa-hint'; h.append(text, icon(name)); return h
  }

  private drawList(): void {
    const c = this.catalog
    const shown = filterRows(this.rows, this.query)
    this.list.replaceChildren(...shown.map(r => {
      const li = document.createElement('li')
      li.className = `qa-row${r.kind === 'group' ? ' qa-group' : ''}${r.inGroup ? ' qa-member' : ''}`
      li.dataset.id = r.id
      const name = document.createElement('span'); name.className = 'qa-name'
      name.append(...iconOf(r.icon), document.createTextNode(r.label))
      const marks = document.createElement('span'); marks.className = 'qa-marks'
      for (const m of MARKS) {
        const cell = r.marks[m]
        const b = document.createElement('button'); b.type = 'button'; b.className = 'qa-mark'; b.dataset.mark = m
        b.setAttribute('aria-pressed', String(cell.on))
        b.disabled = !cell.allowed
        b.title = cell.on ? MARK_LOOK[m].unset : MARK_LOOK[m].set
        b.setAttribute('aria-label', `${b.title}: ${r.label}`)
        b.append(icon(cell.on ? MARK_LOOK[m].on : MARK_LOOK[m].off))
        if (c) b.addEventListener('click', () => { void applyMark(c.id, r.id, m, c.preset) })
        marks.append(b)
      }
      li.append(name, marks)
      return li
    }))
    if (shown.length === 0 && this.rows.length > 0) { const li = document.createElement('li'); li.className = 'qa-none'; li.textContent = 'Nenhuma ação com esse nome.'; this.list.append(li) }
  }

  private drawStrip(): void {
    const c = this.catalog
    const button = (p: ColumnPin): HTMLButtonElement => {
      const b = pinButton({ label: p.label, ...(p.icon !== undefined ? { icon: p.icon } : {}), mode: p.mode, text: p.text, isGroup: p.isGroup }, () => {}, 'qa-pin', (btn, x, y) => {
        if (c) openPinMenu(x, y, btn, { surface: c.id, id: p.id, pin: p, ...(p.icon !== undefined ? { icon: p.icon } : {}), customization: c.customization, ...(c.preset ? { preset: c.preset } : {}) })
      })
      b.dataset.id = p.id
      b.dataset.side = p.side
      return b
    }
    const left = this.pins.filter(p => p.side === 'left').map(button)
    const right = this.pins.filter(p => p.side === 'right').map(button)
    this.stripEl.replaceChildren(...left, this.gap, ...right)
    if (this.pins.length === 0) this.stripEl.append(this.hint('Fixe ações com', 'push-pin'))
  }

  /** The quick rows drag to another place; where they land is written by menu-state.ts applyMoveStar. */
  private wireStars(): void {
    let dragged: string | undefined
    const clear = (): void => { for (const el of this.starsEl.querySelectorAll<HTMLElement>('[data-drop]')) delete el.dataset.drop }
    /** The row the drop goes before (null: the end), from the pointer's height over the row under it. */
    const before = (ev: DragEvent): { el?: HTMLElement; id: string | null } => {
      const li = (ev.target as Element | null)?.closest<HTMLElement>('li.qa-star')
      if (!li) return { id: null }
      const r = li.getBoundingClientRect()
      if (ev.clientY < r.top + r.height / 2) return { el: li, id: li.dataset.id! }
      const next = li.nextElementSibling as HTMLElement | null
      return { el: li, id: next?.dataset.id ?? null }
    }
    this.starsEl.addEventListener('dragstart', ev => {
      const li = (ev.target as Element | null)?.closest<HTMLElement>('li.qa-star')
      if (!li) return
      dragged = li.dataset.id
      ev.dataTransfer?.setData('text/plain', dragged!)
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move'
    })
    this.starsEl.addEventListener('dragover', ev => {
      if (dragged === undefined) return
      ev.preventDefault()
      clear()
      const b = before(ev)
      if (b.el) b.el.dataset.drop = b.id === b.el.dataset.id ? 'before' : 'after'
    })
    this.starsEl.addEventListener('drop', ev => {
      ev.preventDefault()
      clear()
      const c = this.catalog
      const id = dragged
      dragged = undefined
      if (!c || id === undefined) return
      const b = before(ev)
      if (b.id !== id) void applyMoveStar(c.id, id, b.id)
    })
    this.starsEl.addEventListener('dragend', () => { dragged = undefined; clear() })
  }

  snapshot(): QuickActionsSnapshot {
    return {
      id: this.id,
      surface: this.surface,
      surfaces: this.select.options.map(o => o.value),
      query: this.query,
      empty: this.emptyText,
      rows: filterRows(this.rows, this.query).map(r => ({ id: r.id, label: r.label, kind: r.kind, marks: r.marks })),
      strip: this.pins.map(p => ({ id: p.id, mode: p.mode, side: p.side, text: p.text })),
      starred: [...this.stars],
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const d of this.disposers.splice(0)) d.dispose()
  }
}

export function quickActionsTab(close: (id: string) => void): PaneTabSpec {
  return {
    describe: () => ({ icon: 'sliders-horizontal', title: QUICK_ACTIONS_TITLE, tooltip: `${QUICK_ACTIONS_TITLE}\nAs marcas de um menu: ocultar, estrela e fixar` }),
    close: { label: 'Fechar', aria: 'Fechar ações rápidas', run: close },
  }
}
