// The filter bar, the same over the Kanban and the List: Owner, Status, Label (several at once: an effort with ANY of them
// passes), the pinned labels as chips (click adds or removes; Alt+click or the middle button leaves only that one, and again
// brings all back), "Limpar", and "filtrados de total". The controls are built once; `update` only sets what changed.
import { offers } from '../../../app/renderer/afar-offer.ts'
import { hostPopup, type HostedPopup } from '../../../app/renderer/phone-popup.ts'
import { createSelect } from '../../../app/renderer/select-button.ts'
import type { Label } from '../rules.ts'
import { STATUS_ROWS } from './effort-rules.ts'
import { labelChip } from './card.ts'
import { el } from './dom.ts'
import { glyph } from './glyphs.ts'
import type { AgentRef } from './host.ts'
import { activeFilters, pinsFit } from './filter-rules.ts'
import { effortsCount, matchLabels, SEARCH_FROM } from './label-rules.ts'
import { anyFilter, soloLabel, toggleLabel, type Filter } from './workbench-rules.ts'

export interface FilterBar {
  element: HTMLElement
  update(filter: Filter, owners: readonly AgentRef[], labels: readonly Label[], shown: number, base: number, uses?: ReadonlyMap<string, number>): void
  closePopover(): void
  /** The pane's tier or width changed: the chips are re-fitted and the mobile sheet closes when it is not mobile. */
  refit(): void
  /** Releases the resize observer and the document listener; the bar is not used again after it. */
  dispose(): void
}

/** What the popover's pin, pencil and "Nova label" ask of the pane (the editor and the daemon are the pane's). */
export interface LabelActions {
  create(opener: HTMLElement): void
  edit(id: string, opener: HTMLElement): void
  pin(id: string, pinned: boolean): void
}

export function createFilterBar(change: (next: Filter) => void, given?: LabelActions): FilterBar {
  const actions = offers('efforts.label') ? given : undefined
  const element = el('div', 'ef-fbar')
  element.setAttribute('role', 'toolbar')
  element.setAttribute('aria-label', 'Filtro')
  let filter: Filter = { owner: '', status: '', labels: [], decisions: false }

  const owner = createSelect({ label: 'Dono', className: 'ef-sel', rows: [{ value: '', label: 'Dono: todos' }], value: '', onChange: v => { change({ ...filter, owner: v }) } })
  const status = createSelect({
    label: 'Estado', className: 'ef-sel', value: '',
    rows: [{ value: '', label: 'Estado: todos' }, ...STATUS_ROWS],
    onChange: v => { change({ ...filter, status: v as Filter['status'] }) },
  })

  const wrap = el('div', 'ef-lbwrap')
  const lbBtn = el('button', 'ef-fbtn')
  lbBtn.type = 'button'
  lbBtn.setAttribute('aria-haspopup', 'dialog')
  lbBtn.setAttribute('aria-expanded', 'false')
  const lbText = el('span', '', 'Etiqueta')
  const lbCount = el('span', 'ef-fbtn-k')
  lbCount.hidden = true
  lbBtn.append(lbText, lbCount, glyph('caret-down'))
  const pop = el('div', 'ef-pop')
  pop.setAttribute('role', 'dialog')
  pop.setAttribute('aria-label', 'Filtrar por etiqueta')
  pop.hidden = true
  wrap.append(lbBtn, pop)

  const pins = el('div', 'ef-fpins')
  pins.setAttribute('aria-label', 'Etiquetas fixadas')
  const clear = el('button', 'ef-clear', 'Limpar')
  clear.type = 'button'
  const count = el('span', 'ef-fcount')
  count.setAttribute('aria-live', 'polite')
  // Mobile: one "Filtros" button opens the controls as a sheet from the bottom. Elsewhere the controls group is `display: contents`.
  const mob = el('button', 'ef-fmob')
  mob.type = 'button'
  mob.setAttribute('aria-haspopup', 'dialog')
  mob.setAttribute('aria-expanded', 'false')
  const mobK = el('span', 'ef-fbtn-k')
  mobK.hidden = true
  mob.append(glyph('funnel'), el('span', '', 'Filtros'), mobK)
  const scrim = el('div', 'ef-fscrim')
  const ctl = el('div', 'ef-fctl')
  ctl.setAttribute('role', 'group')
  ctl.setAttribute('aria-label', 'Filtros')
  const sheetHead = el('div', 'ef-fsheet-h')
  const sheetDone = el('button', 'ef-btn pri ef-fsheet-x', 'Pronto')
  sheetDone.type = 'button'
  sheetHead.append(el('b', '', 'Filtros'), sheetDone)
  ctl.append(sheetHead, owner.element, status.element, wrap, clear)
  const more = el('button', 'ef-fmore')
  more.type = 'button'
  more.hidden = true
  more.title = 'Mais etiquetas fixadas'
  element.append(mob, ctl, pins, count, scrim)
  const tierNow = (): string => element.closest<HTMLElement>('[data-tier]')?.dataset.tier ?? 'desktop'

  let labelList: readonly Label[] = []
  let usesMap: ReadonlyMap<string, number> = new Map()
  let query = ''
  /** The labels and the sheet of the filters, while the phone's drawer has them. */
  let popHosted: HostedPopup | undefined
  let sheetHosted: HostedPopup | undefined
  const closePopover = (): void => { if (popHosted) { popHosted.close(); return } pop.hidden = true; lbBtn.setAttribute('aria-expanded', 'false'); query = '' }
  const setSheet = (open: boolean): void => {
    if (!open && sheetHosted) { sheetHosted.close(); return }
    if (open) sheetHosted ??= hostPopup(ctl, { title: 'Filtros', key: 'effort-filters', opener: mob, closed: () => { sheetHosted = undefined; setSheet(false) } })
    element.classList.toggle('open', open && !sheetHosted)
    mob.setAttribute('aria-expanded', String(open))
    if (!open) closePopover()
  }
  mob.addEventListener('click', () => { setSheet(mob.getAttribute('aria-expanded') !== 'true') })
  sheetDone.addEventListener('click', () => { setSheet(false); mob.focus() })
  scrim.addEventListener('click', () => { setSheet(false) })
  // The popover is as wide as the pane allows (never past its edge) and slides inside it; on mobile it opens inline in the sheet.
  const placePop = (): void => {
    if (tierNow() === 'mobile') { pop.style.width = ''; pop.style.left = ''; return }
    const box = (element.closest('.ef-wb') ?? element).getBoundingClientRect()
    const w = Math.max(160, Math.min(290, box.width - 16))
    pop.style.width = `${w}px`
    const at = wrap.getBoundingClientRect().left
    const left = Math.max(box.left + 8 - at, Math.min(0, box.right - 8 - w - at))
    pop.style.left = `${left}px`
  }
  // The chips that do not fit give way to "+N" (tablet and desktop); mobile scrolls them and wide shows them all.
  const fitPins = (): void => {
    const kids = Array.from(pins.querySelectorAll<HTMLElement>('.ef-fpin'))
    for (const k of kids) k.hidden = false
    more.hidden = true
    const tier = tierNow()
    if (tier === 'mobile' || tier === 'wide' || kids.length === 0 || pins.hidden) return
    const cs = getComputedStyle(pins)
    const gap = parseFloat(cs.columnGap) || 0
    const room = pins.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0)
    if (pins.scrollWidth <= pins.clientWidth) return
    more.hidden = false
    more.textContent = `+${kids.length}`
    const n = pinsFit(kids.map(k => k.offsetWidth), room, gap, more.offsetWidth)
    kids.forEach((k, i) => { k.hidden = i >= n })
    more.hidden = n >= kids.length
    more.textContent = `+${kids.length - n}`
  }
  const resize = new ResizeObserver(() => { fitPins() })
  resize.observe(element)
  more.addEventListener('click', () => { if (pop.hidden) lbBtn.click() })

  // The popover keeps its search box and its list as two parts, so typing redraws the list only (the box keeps the focus).
  const search = el('input', 'ef-input ef-pop-q')
  search.type = 'search'
  search.placeholder = 'Buscar etiqueta'
  search.setAttribute('aria-label', 'Buscar etiqueta')
  const list = el('div', 'ef-pop-list')
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', 'Etiquetas')
  const newBtn = el('button', 'ef-pop-new')
  newBtn.type = 'button'
  newBtn.append(glyph('plus'), document.createTextNode('Nova etiqueta'))
  pop.append(search, list, newBtn)
  const iconBtn = (cls: string, icon: 'push-pin' | 'push-pin-fill' | 'pencil-simple', title: string): HTMLButtonElement => {
    const b = el('button', `ef-pop-ib ${cls}`)
    b.type = 'button'
    b.title = title
    b.setAttribute('aria-label', title)
    b.append(glyph(icon))
    return b
  }
  const drawList = (): void => {
    list.replaceChildren()
    search.hidden = labelList.length <= SEARCH_FROM
    if (labelList.length === 0) { list.append(el('p', 'ef-pop-none', 'Ainda não há etiquetas.')); return }
    const shown = matchLabels(labelList, query)
    if (shown.length === 0) { list.append(el('p', 'ef-pop-none', `Nenhuma etiqueta com “${query}”.`)); return }
    for (const l of shown) {
      const row = el('div', 'ef-pop-row')
      row.dataset.label = l.id
      const pick = el('label', 'ef-pop-pick')
      const box = el('input')
      box.type = 'checkbox'
      box.checked = filter.labels.includes(l.id)
      box.setAttribute('aria-label', l.text)
      box.addEventListener('change', () => { change({ ...filter, labels: toggleLabel(filter.labels, l.id) }) })
      pick.append(box, labelChip(l))
      const n = usesMap.get(l.id) ?? 0
      const k = el('span', 'ef-pop-n', String(n))
      k.title = `${effortsCount(n)} com esta etiqueta`
      row.append(pick, k)
      if (actions) {
        const pinned = l.pinned === true
        const pin = iconBtn(`pin${pinned ? ' on' : ''}`, pinned ? 'push-pin-fill' : 'push-pin', pinned ? 'Desafixar da barra' : 'Fixar na barra')
        pin.setAttribute('aria-pressed', String(pinned))
        pin.addEventListener('click', () => { actions.pin(l.id, !pinned) })
        const edit = iconBtn('edit', 'pencil-simple', `Editar ${l.text}`)
        edit.addEventListener('click', () => { closePopover(); actions.edit(l.id, lbBtn) })
        row.append(pin, edit)
      }
      list.append(row)
    }
  }
  const drawPop = (): void => { newBtn.hidden = !actions; drawList() }
  search.addEventListener('input', () => { query = search.value; drawList() })
  newBtn.addEventListener('click', () => { closePopover(); actions?.create(lbBtn) })
  lbBtn.addEventListener('click', () => {
    if (!pop.hidden) { closePopover(); return }
    search.value = ''
    drawPop()
    pop.hidden = false
    popHosted = hostPopup(pop, { title: 'Filtrar por etiqueta', key: 'effort-labels', opener: lbBtn, closed: () => { popHosted = undefined; closePopover() } })
    if (!popHosted) placePop()
    lbBtn.setAttribute('aria-expanded', 'true')
  })
  // On mobile the popover is part of the sheet: a tap elsewhere in the sheet must not collapse it under the finger.
  const outside = (ev: PointerEvent): void => {
    const t = ev.target as Node
    if (!pop.hidden && !popHosted && !wrap.contains(t) && !(tierNow() === 'mobile' && ctl.contains(t))) closePopover()
  }
  document.addEventListener('pointerdown', outside)
  element.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape') return
    if (!pop.hidden) { ev.stopPropagation(); closePopover(); lbBtn.focus() }
    else if (element.classList.contains('open')) { ev.stopPropagation(); setSheet(false); mob.focus() }
  })

  clear.addEventListener('click', () => { if (anyFilter(filter)) change({ owner: '', status: '', labels: [], decisions: false }) })
  const solo = (id: string): void => { change({ ...filter, labels: soloLabel(filter.labels, id) }) }
  pins.addEventListener('click', ev => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>('.ef-fpin')?.dataset.label
    if (!id) return
    if (ev.altKey) solo(id)
    else change({ ...filter, labels: toggleLabel(filter.labels, id) })
  })
  // The middle button does what Alt+click does (the mousedown is stopped so the page does not start an autoscroll).
  pins.addEventListener('mousedown', ev => { if (ev.button === 1) ev.preventDefault() })
  pins.addEventListener('auxclick', ev => {
    if (ev.button !== 1) return
    const id = (ev.target as HTMLElement).closest<HTMLElement>('.ef-fpin')?.dataset.label
    if (id) { ev.preventDefault(); solo(id) }
  })

  let ownersSig = ''
  let labelsSig = ''
  return {
    element,
    closePopover,
    dispose() {
      popHosted?.close()
      sheetHosted?.close()
      resize.disconnect()
      document.removeEventListener('pointerdown', outside)
    },
    refit() {
      if (tierNow() !== 'mobile') setSheet(false)
      if (!pop.hidden && !popHosted) placePop()
      fitPins()
    },
    update(next, owners, labels, shown, base, uses = usesMap) {
      filter = next
      labelList = labels
      usesMap = uses
      const osig = owners.map(o => `${o.id}\u0001${o.name}`).join('\u0002')
      if (osig !== ownersSig) {
        ownersSig = osig
        owner.setOptions([{ value: '', label: 'Dono: todos' }, ...owners.map(o => ({ value: o.id, label: o.name }))])
      }
      owner.value = next.owner
      status.value = next.status
      owner.element.classList.toggle('on', next.owner !== '')
      status.element.classList.toggle('on', next.status !== '')
      const k = next.labels.length
      lbBtn.classList.toggle('on', k > 0)
      lbCount.hidden = k === 0
      lbCount.textContent = String(k)
      lbBtn.title = k > 0 ? next.labels.map(id => labels.find(l => l.id === id)?.text ?? id).join(', ') : 'Filtrar por etiqueta'
      const lsig = labels.map(l => `${l.id}|${l.text}|${l.icon ?? ''}|${l.fg}|${l.bg}|${l.pinned ? 1 : 0}|${uses.get(l.id) ?? 0}`).join(',')
      if (lsig !== labelsSig) {
        labelsSig = lsig
        pins.replaceChildren()
        for (const l of labels.filter(x => x.pinned === true)) {
          const b = el('button', 'ef-fpin')
          b.type = 'button'
          b.dataset.label = l.id
          b.title = 'clique: liga ou desliga · Alt+clique ou botão do meio: só esta'
          b.append(labelChip(l), el('span', 'ef-fpin-n', String(uses.get(l.id) ?? 0)))
          pins.append(b)
        }
        pins.hidden = pins.childElementCount === 0
        pins.append(more)
        fitPins()
      }
      for (const b of Array.from(pins.querySelectorAll<HTMLElement>('.ef-fpin'))) b.setAttribute('aria-pressed', String(next.labels.includes(b.dataset.label ?? '')))
      if (!pop.hidden) drawPop()
      clear.setAttribute('aria-disabled', String(!anyFilter(next)))
      const active = activeFilters(next)
      mobK.hidden = active === 0
      mobK.textContent = String(active)
      mob.classList.toggle('on', active > 0)
      mob.title = active > 0 ? `${active} filtro${active === 1 ? '' : 's'} ligado${active === 1 ? '' : 's'}` : 'Filtros'
      count.replaceChildren(el('b', '', String(shown)), document.createTextNode(` de ${base}`))
    },
  }
}
