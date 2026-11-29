// The filter bar, the same over the Kanban and the List: Owner, Status, Label (several at once: an effort with ANY of them
// passes), the pinned labels as chips (click adds or removes; Alt+click or the middle button leaves only that one, and again
// brings all back), "Limpar", and "filtrados de total". The controls are built once; `update` only sets what changed.
import { STATUS_LABEL, STATUSES, type Label } from '../rules.ts'
import { labelChip } from './card.ts'
import { el } from './dom.ts'
import { glyph } from './glyphs.ts'
import { resolveGesture } from './gestures.ts'
import { GESTURE } from '../manifest.ts'
import type { AgentRef } from './host.ts'
import { effortsCount, matchLabels, SEARCH_FROM } from './label-rules.ts'
import { anyFilter, soloLabel, toggleLabel, type Filter } from './workbench-rules.ts'

export interface FilterBar {
  element: HTMLElement
  update(filter: Filter, owners: readonly AgentRef[], labels: readonly Label[], shown: number, base: number, uses?: ReadonlyMap<string, number>): void
  closePopover(): void
}

/** What the popover's pin, pencil and "Nova label" ask of the pane (the editor and the daemon are the pane's). */
export interface LabelActions {
  create(opener: HTMLElement): void
  edit(id: string, opener: HTMLElement): void
  pin(id: string, pinned: boolean): void
}

export function createFilterBar(change: (next: Filter) => void, actions?: LabelActions): FilterBar {
  const element = el('div', 'ef-fbar')
  element.setAttribute('role', 'toolbar')
  element.setAttribute('aria-label', 'Filtro')
  let filter: Filter = { owner: '', status: '', labels: [], decisions: false }

  const owner = el('select', 'ef-sel')
  owner.setAttribute('aria-label', 'Dono')
  const status = el('select', 'ef-sel')
  status.setAttribute('aria-label', 'Status')
  status.append(new Option('Status: todos', ''), ...STATUSES.map(s => new Option(STATUS_LABEL[s], s)))
  owner.addEventListener('change', () => { change({ ...filter, owner: owner.value }) })
  status.addEventListener('change', () => { change({ ...filter, status: status.value as Filter['status'] }) })

  const wrap = el('div', 'ef-lbwrap')
  const lbBtn = el('button', 'ef-fbtn')
  lbBtn.type = 'button'
  lbBtn.setAttribute('aria-haspopup', 'dialog')
  lbBtn.setAttribute('aria-expanded', 'false')
  const lbText = el('span', '', 'Label')
  const lbCount = el('span', 'ef-fbtn-k')
  lbCount.hidden = true
  lbBtn.append(lbText, lbCount, glyph('caret-down'))
  const pop = el('div', 'ef-pop')
  pop.setAttribute('role', 'dialog')
  pop.setAttribute('aria-label', 'Filtrar por label')
  pop.hidden = true
  wrap.append(lbBtn, pop)

  const pins = el('div', 'ef-fpins')
  pins.setAttribute('aria-label', 'Labels fixadas')
  const clear = el('button', 'ef-clear', 'Limpar')
  clear.type = 'button'
  const count = el('span', 'ef-fcount')
  count.setAttribute('aria-live', 'polite')
  element.append(owner, status, wrap, pins, clear, count)

  let labelList: readonly Label[] = []
  let usesMap: ReadonlyMap<string, number> = new Map()
  let query = ''
  const closePopover = (): void => { pop.hidden = true; lbBtn.setAttribute('aria-expanded', 'false'); query = '' }

  // The popover keeps its search box and its list as two parts, so typing redraws the list only (the box keeps the focus).
  const search = el('input', 'ef-input ef-pop-q')
  search.type = 'search'
  search.placeholder = 'Buscar label'
  search.setAttribute('aria-label', 'Buscar label')
  const list = el('div', 'ef-pop-list')
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', 'Labels')
  const newBtn = el('button', 'ef-pop-new')
  newBtn.type = 'button'
  newBtn.append(glyph('plus'), document.createTextNode('Nova label'))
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
    if (labelList.length === 0) { list.append(el('p', 'ef-pop-none', 'Ainda não há labels.')); return }
    const shown = matchLabels(labelList, query)
    if (shown.length === 0) { list.append(el('p', 'ef-pop-none', `Nenhuma label com “${query}”.`)); return }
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
      k.title = `${effortsCount(n)} com esta label`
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
    lbBtn.setAttribute('aria-expanded', 'true')
  })
  document.addEventListener('pointerdown', ev => { if (!pop.hidden && !wrap.contains(ev.target as Node)) closePopover() })
  element.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !pop.hidden) { ev.stopPropagation(); closePopover(); lbBtn.focus() } })

  clear.addEventListener('click', () => { if (anyFilter(filter)) change({ owner: '', status: '', labels: [], decisions: false }) })
  const solo = (id: string): void => { change({ ...filter, labels: soloLabel(filter.labels, id) }) }
  pins.addEventListener('click', ev => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>('.ef-fpin')?.dataset.label
    if (id) chipAct(resolveGesture(GESTURE.chipSurface, ev), id)
  })
  // The gesture table decides what a click on a chip does (by default: click adds or removes, Alt+click or the middle button
  // leaves only that one). The middle button's mousedown is stopped so the page does not start an autoscroll.
  const chipAct = (command: string | undefined, id: string): void => {
    if (command === GESTURE.chipToggle) change({ ...filter, labels: toggleLabel(filter.labels, id) })
    else if (command === GESTURE.chipSolo || command === GESTURE.chipSoloMiddle) solo(id)
  }
  pins.addEventListener('mousedown', ev => { if (ev.button === 1) ev.preventDefault() })
  pins.addEventListener('auxclick', ev => {
    if (ev.button !== 1) return
    const id = (ev.target as HTMLElement).closest<HTMLElement>('.ef-fpin')?.dataset.label
    if (id) { ev.preventDefault(); chipAct(resolveGesture(GESTURE.chipSurface, ev), id) }
  })

  let ownersSig = ''
  let labelsSig = ''
  return {
    element,
    closePopover,
    update(next, owners, labels, shown, base, uses = usesMap) {
      filter = next
      labelList = labels
      usesMap = uses
      const osig = owners.map(o => `${o.id}\u0001${o.name}`).join('\u0002')
      if (osig !== ownersSig) {
        ownersSig = osig
        owner.replaceChildren(new Option('Dono: todos', ''), ...owners.map(o => new Option(o.name, o.id)))
      }
      owner.value = next.owner
      status.value = next.status
      owner.classList.toggle('on', next.owner !== '')
      status.classList.toggle('on', next.status !== '')
      const k = next.labels.length
      lbBtn.classList.toggle('on', k > 0)
      lbCount.hidden = k === 0
      lbCount.textContent = String(k)
      lbBtn.title = k > 0 ? next.labels.map(id => labels.find(l => l.id === id)?.text ?? id).join(', ') : 'Filtrar por label'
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
      }
      for (const b of Array.from(pins.children) as HTMLElement[]) b.setAttribute('aria-pressed', String(next.labels.includes(b.dataset.label ?? '')))
      if (!pop.hidden) drawPop()
      clear.setAttribute('aria-disabled', String(!anyFilter(next)))
      count.replaceChildren(el('b', '', String(shown)), document.createTextNode(` de ${base}`))
    },
  }
}
