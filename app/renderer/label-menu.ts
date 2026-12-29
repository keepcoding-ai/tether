// Pane labels on the desktop: the "Etiquetas" row of the tab menu (a submenu that stays open while several are checked)
// and the popover that creates, edits and deletes them. The rules are in app/shared/label-rules.ts and
// label-menu-rules.ts; main.ts owns the panes, the slots and layout.json (LabelHost). The icon picker reuses the emblem
// editor's parts (its sprite, search index and styles).
import { addPaneLabel, editLabel, deleteLabel, LABEL_NAME_MAX, PANE_LABELS_MAX, readLabels, removePaneLabel, shownLabels, type Label, type LabelDraft } from '../shared/label-rules.ts'
import { HUE_NAMES, type HueName } from '../shared/palette.ts'
import { createOrReuse, deleteQuestion, iconChoices, nameTaken, wearerCount } from './label-menu-rules.ts'
import { EMBLEM_ICONS } from './emblem-icons.ts'
import { buildIconIndex, HUE_LABELS, searchIcons, type IconIndexEntry } from './emblem-rules.ts'
import { icon, type IconName } from './icons.ts'
import { hostPopup, type HostedPopup } from './phone-popup.ts'
import { addSymbols } from './tab-emblems.ts'

export interface LabelHost {
  /** layout.json's `labels`, as read. */
  catalog(): unknown
  saveCatalog(catalog: Label[]): void
  /** Every pane that can wear a label: the slots and the panes with no slot. */
  paneIds(): readonly string[]
  /** The label ids a pane wears. */
  idsOf(paneId: string): string[]
  setIds(paneId: string, ids: string[]): void
}

/** A menu row as main.ts draws it. `checkable`: a checkbox row that flips in place and leaves the menu open. */
export interface LabelMenuRow { id: string; dynamic?: boolean; icon: IconName; label: string; lead?: HTMLElement; trail?: HTMLElement; checkable?: { on(): boolean; flip(): void }; children?: (LabelMenuRow | 'sep')[]; run(): void }

type Point = { x: number; y: number }

let host: LabelHost | undefined
export function bindLabels(h: LabelHost): void { host = h }

const iconNames = new Set(EMBLEM_ICONS.map(i => i.n))
const catalog = (): Label[] => readLabels(host?.catalog(), n => iconNames.has(n))
const wornOn = (paneId: string): Label[] => shownLabels(catalog(), host?.idsOf(paneId) ?? [])

function glyph(name: string): SVGSVGElement {
  addSymbols([name])
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#emb-${name}`)
  svg.append(use)
  return svg
}

const hueVars = (el: HTMLElement, hue: HueName): void => {
  el.style.setProperty('--f', `var(--x-${hue})`)
  el.style.setProperty('--t', `var(--x-${hue}-text)`)
}

/** A label as a chip: its icon and name in its colour. */
export function labelChip(label: LabelDraft): HTMLElement {
  const el = document.createElement('span')
  el.className = 'lbl-chip'
  hueVars(el, label.color)
  const name = document.createElement('span')
  name.textContent = label.name
  el.append(glyph(label.icon), name)
  return el
}

/** Every label of the catalog. */
export function allLabels(): Label[] {
  return catalog()
}

/** The labels a pane wears. `savedIds`: those of a pane that is not live, read from the saved layout. */
export function wornLabels(paneId: string, savedIds: readonly string[] = []): Label[] {
  const ids = host?.idsOf(paneId) ?? []
  return shownLabels(catalog(), ids.length ? ids : savedIds)
}

/** A pane's chips as one wrapping line; undefined when it wears none. */
export function labelChips(paneId: string): HTMLElement | undefined {
  const worn = wornOn(paneId)
  if (!worn.length) return undefined
  const line = document.createElement('span')
  line.className = 'lbl-chips'
  line.append(...worn.map(labelChip))
  return line
}

/** Puts the label on the pane or takes it off; nothing past the limit of labels a pane wears. */
function togglePaneLabel(paneId: string, labelId: string): void {
  const ids = host?.idsOf(paneId) ?? []
  // Ids of deleted labels are dropped here, so they never count against the limit.
  const kept = shownLabels(catalog(), ids).map(x => x.id)
  const next = ids.includes(labelId) ? removePaneLabel(kept, labelId) : addPaneLabel(kept, labelId)
  if (next.length <= PANE_LABELS_MAX) host?.setIds(paneId, next)
}

function checkBox(label: Label): HTMLElement {
  const lead = document.createElement('span')
  lead.className = 'lbl-check'
  const box = document.createElement('span')
  box.className = 'lbl-box'
  box.append(icon('check'))
  lead.append(box, labelChip(label))
  return lead
}

/** The checklist of a pane's labels for a place with no menu (a modal dialog), ending in "Nova etiqueta…". */
export function labelPicker(paneId: string, changed: () => void): HTMLElement {
  const list = document.createElement('div')
  list.className = 'lbl-picker'
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', 'Marcar etiquetas')
  const option = (key: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'lbl-opt'; b.dataset.k = key
    list.append(b)
    return b
  }
  for (const l of catalog()) {
    const b = option(l.id)
    b.setAttribute('role', 'checkbox')
    b.setAttribute('aria-label', l.name)
    b.setAttribute('aria-checked', String(!!host?.idsOf(paneId).includes(l.id)))
    b.append(checkBox(l))
    b.addEventListener('click', () => { togglePaneLabel(paneId, l.id); changed() })
  }
  const fresh = option('new')
  fresh.append(icon('plus'), 'Nova etiqueta…')
  fresh.addEventListener('click', () => { const r = fresh.getBoundingClientRect(); openLabelEditor(paneId, 'new', { x: r.left, y: r.bottom + 4 }) })
  return list
}

// ---------- the tab menu's row ----------

function paintDots(box: HTMLElement, paneId: string): void {
  box.replaceChildren(...wornOn(paneId).map(l => {
    const dot = document.createElement('i')
    dot.className = 'lbl-dot'
    dot.title = l.name
    hueVars(dot, l.color)
    return dot
  }))
}

/** "Etiquetas ›" of a pane's menu: dots of the colours it wears, one checkbox per label, then create and manage. The popover opens at `at()`. */
export function labelsMenuRow(paneId: string, base: { id: string; icon: IconName; label: string }, at: () => Point): LabelMenuRow {
  const dots = document.createElement('span')
  dots.className = 'lbl-dots'
  paintDots(dots, paneId)
  const rows = catalog().map((l): LabelMenuRow => {
    const lead = checkBox(l)
    const on = (): boolean => !!host?.idsOf(paneId).includes(l.id)
    const flip = (): void => { togglePaneLabel(paneId, l.id); paintDots(dots, paneId) }
    return { id: `labels.set:${l.id}`, dynamic: true, icon: '' as IconName, label: l.name, lead, checkable: { on, flip }, run: flip }
  })
  return {
    ...base,
    trail: dots,
    run: () => {},
    children: [
      ...rows,
      ...(rows.length ? ['sep' as const] : []),
      { id: 'labels.new', icon: 'plus', label: 'Nova etiqueta…', run: () => openLabelEditor(paneId, 'new', at()) },
      { id: 'labels.manage', icon: 'sliders-horizontal', label: 'Gerenciar etiquetas…', run: () => openLabelEditor(paneId, 'manage', at()) },
    ],
  }
}

// ---------- the popover ----------

interface Editor {
  dlg: HTMLDialogElement
  title: HTMLElement; preview: HTMLElement; picker: HTMLElement; name: HTMLInputElement; swatches: HTMLElement
  q: HTMLInputElement; grid: HTMLElement; msg: HTMLElement; foot: HTMLElement
}
let ed: Editor | undefined
/** The editor is in the phone's drawer. */
let hosted: HostedPopup | undefined
let mode: 'new' | 'manage' = 'new'
let pane = ''
let selected = ''
let draft: LabelDraft = { name: '', color: 'blue', icon: 'tag' }
let askingDelete = false
let index: IconIndexEntry[] | undefined

/** Opens the popover at `at`: a new label (applied to the pane), or the existing ones to edit or delete. */
export function openLabelEditor(paneId: string, wanted: 'new' | 'manage', at: Point): void {
  const e = build()
  pane = paneId
  const list = catalog()
  mode = wanted === 'manage' && list.length ? 'manage' : 'new'
  askingDelete = false
  if (mode === 'manage') load(wornOn(paneId)[0] ?? list[0]!)
  else {
    selected = ''
    draft = { name: '', color: HUE_NAMES[list.length % HUE_NAMES.length]!, icon: iconChoices('eye')[0]! }
  }
  e.q.value = ''
  render()
  if (!e.dlg.open) {
    hosted = hostPopup(e.dlg, { title: e.title.textContent ?? '', key: 'labels', closed: () => { hosted = undefined; e.dlg.removeAttribute('open') } })
    if (hosted) e.dlg.setAttribute('open', '')
    else e.dlg.showModal()
  }
  if (hosted) return // the drawer has the place, and the keyboard waits for a touch
  const r = e.dlg.getBoundingClientRect()
  e.dlg.style.left = `${Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8))}px`
  e.dlg.style.top = `${Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8))}px`
  e.name.focus()
}

function closeEditor(): void {
  if (hosted) hosted.close()
  else ed!.dlg.close()
}

function load(l: Label): void {
  selected = l.id
  draft = { name: l.name, color: l.color, icon: l.icon }
}

function build(): Editor {
  if (ed) return ed
  const dlg = document.createElement('dialog')
  dlg.className = 'lbl-pop'
  dlg.innerHTML = `<form class="lbl-form" novalidate>
  <div class="lbl-h"><h3></h3><span class="emb-sp"></span><span class="lbl-pv"></span></div>
  <div class="lbl-list" role="group" aria-label="Etiquetas"></div>
  <input class="emb-inp lbl-name" maxlength="${LABEL_NAME_MAX}" autocomplete="off" spellcheck="false" placeholder="ex.: urgente, revisão, cliente" aria-label="Nome">
  <div class="emb-sw" role="radiogroup" aria-label="Cor">${HUE_NAMES.map(c => `<button type="button" class="emb-s" role="radio" aria-checked="false" title="${HUE_LABELS[c]}" aria-label="${HUE_LABELS[c]}" style="background:var(--x-${c})" data-c="${c}"></button>`).join('')}</div>
  <input class="emb-inp lbl-q" autocomplete="off" spellcheck="false" placeholder="buscar ícone em português ou inglês…" aria-label="Buscar ícone">
  <div class="lbl-icons" role="listbox" aria-label="Ícone"></div>
  <div class="emb-msg lbl-msg" role="status"></div>
  <div class="emb-ft lbl-ft"></div>
 </form>`
  document.body.append(dlg)
  const q = <T extends HTMLElement>(s: string): T => dlg.querySelector<T>(s)!
  const e: Editor = {
    dlg, title: q('h3'), preview: q('.lbl-pv'), picker: q('.lbl-list'), name: q<HTMLInputElement>('.lbl-name'), swatches: q('.emb-sw'),
    q: q<HTMLInputElement>('.lbl-q'), grid: q('.lbl-icons'), msg: q('.lbl-msg'), foot: q('.lbl-ft'),
  }
  ed = e
  wire(e)
  return e
}

function wire(e: Editor): void {
  // The dialog has no padding: a click that lands on it, not on its content, is on the backdrop.
  e.dlg.addEventListener('mousedown', ev => { if (ev.target === e.dlg && !hosted) e.dlg.close() })
  e.dlg.querySelector('form')!.addEventListener('submit', ev => { ev.preventDefault(); save() })
  e.name.addEventListener('input', () => { draft.name = e.name.value; renderState() })
  e.q.addEventListener('input', renderIcons)
  e.q.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); e.grid.querySelector<HTMLElement>('.emb-c')?.click() }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); e.grid.querySelector<HTMLElement>('.emb-c')?.focus() }
  })
  e.picker.addEventListener('click', ev => {
    const id = (ev.target as Element).closest<HTMLElement>('[data-label]')?.dataset.label
    const l = catalog().find(x => x.id === id)
    if (!l) return
    load(l); askingDelete = false; render()
  })
  e.swatches.addEventListener('click', ev => {
    const b = (ev.target as Element).closest<HTMLElement>('.emb-s')
    if (!b) return
    draft.color = b.dataset.c as HueName
    renderState()
  })
  e.swatches.addEventListener('keydown', ev => {
    const d = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[ev.key]
    if (d === undefined) return
    ev.preventDefault()
    const all = [...e.swatches.children] as HTMLElement[]
    const next = all[(all.findIndex(s => s.getAttribute('aria-checked') === 'true') + d + all.length) % all.length]!
    next.click(); next.focus()
  })
  e.grid.addEventListener('click', ev => {
    const b = (ev.target as Element).closest<HTMLElement>('.emb-c')
    if (!b) return
    draft.icon = b.dataset.i!
    renderState()
  })
  e.grid.addEventListener('keydown', ev => {
    const d = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 } as Record<string, number>)[ev.key]
    if (d === undefined) return
    ev.preventDefault()
    const all = [...e.grid.querySelectorAll<HTMLElement>('.emb-c')]
    all[all.indexOf(document.activeElement as HTMLElement) + d]?.focus()
  })
  e.foot.addEventListener('click', ev => {
    const a = (ev.target as Element).closest<HTMLElement>('[data-a]')?.dataset.a
    if (a === 'close') closeEditor()
    else if (a === 'del') { askingDelete = true; renderState() }
    else if (a === 'keep') { askingDelete = false; renderState() }
    else if (a === 'confirm') remove()
  })
}

function save(): void {
  const list = catalog()
  if (mode === 'new') {
    const made = createOrReuse(list, draft)
    if (!made) return
    if (made.catalog.length !== list.length) host?.saveCatalog(made.catalog)
    const next = addPaneLabel(wornOn(pane).map(l => l.id), made.label.id)
    if (next.length <= PANE_LABELS_MAX) host?.setIds(pane, next)
  } else {
    if (!draft.name.trim() || nameTaken(list, draft.name, selected)) return
    host?.saveCatalog(editLabel(list, selected, draft))
  }
  closeEditor()
}

/** Only the catalog changes: a pane's id of a label that is gone is ignored wherever labels are read. */
function remove(): void {
  host?.saveCatalog(deleteLabel(catalog(), selected))
  askingDelete = false
  const next = catalog()[0]
  if (!next) { closeEditor(); return }
  load(next); render()
}

function render(): void {
  const e = ed!
  e.title.textContent = mode === 'new' ? 'Nova etiqueta' : 'Editar etiquetas'
  e.dlg.setAttribute('aria-label', e.title.textContent)
  e.name.value = draft.name
  e.picker.hidden = mode === 'new'
  e.picker.replaceChildren(...(mode === 'new' ? [] : catalog().map(l => {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'lbl-pick'; b.dataset.label = l.id
    b.setAttribute('aria-pressed', String(l.id === selected))
    b.append(labelChip(l))
    return b
  })))
  renderIcons()
  renderState()
}

function renderIcons(): void {
  const e = ed!
  index ??= buildIconIndex(EMBLEM_ICONS)
  const found = searchIcons(index, e.q.value)
  const names = found ?? iconChoices(draft.icon)
  addSymbols(names)
  e.grid.replaceChildren(...names.map(n => {
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'emb-c'; b.setAttribute('role', 'option'); b.dataset.i = n; b.title = n
    b.setAttribute('aria-label', n)
    b.setAttribute('aria-selected', String(n === draft.icon))
    b.append(glyph(n))
    return b
  }))
  if (!names.length) e.grid.textContent = 'Nenhum ícone.'
}

const button = (label: string, cls: string, action?: string): HTMLButtonElement => {
  const b = document.createElement('button')
  b.type = action ? 'button' : 'submit'
  b.className = `emb-bt ${cls}`
  if (action) b.dataset.a = action
  b.textContent = label
  return b
}
const spacer = (): HTMLElement => Object.assign(document.createElement('span'), { className: 'emb-sp' })

/** The preview, the marked swatch and icon, the message and the footer. */
function renderState(): void {
  const e = ed!
  e.preview.replaceChildren(labelChip({ ...draft, name: draft.name.trim() || 'sem nome' }))
  for (const s of e.swatches.children as HTMLCollectionOf<HTMLElement>) {
    const on = s.dataset.c === draft.color
    s.setAttribute('aria-checked', String(on)); s.tabIndex = on ? 0 : -1
  }
  for (const b of e.grid.querySelectorAll<HTMLElement>('.emb-c')) b.setAttribute('aria-selected', String(b.dataset.i === draft.icon))
  const taken = mode === 'manage' && nameTaken(catalog(), draft.name, selected)
  if (askingDelete) {
    const l = catalog().find(x => x.id === selected)
    e.msg.textContent = deleteQuestion(l?.name ?? draft.name, wearerCount((host?.paneIds() ?? []).map(id => host!.idsOf(id)), selected))
    e.foot.replaceChildren(spacer(), button('Cancelar', '', 'keep'), button('Excluir', 'dng solid', 'confirm'))
    e.foot.querySelector<HTMLElement>('[data-a="confirm"]')!.focus()
    return
  }
  e.msg.textContent = taken ? 'Já existe uma etiqueta com esse nome.' : ''
  const ok = button(mode === 'new' ? 'Criar e marcar' : 'Salvar', 'pri')
  ok.disabled = !draft.name.trim() || taken
  e.foot.replaceChildren(...(mode === 'manage' ? [button('Excluir', 'dng', 'del')] : []), spacer(), button('Cancelar', '', 'close'), ok)
}
