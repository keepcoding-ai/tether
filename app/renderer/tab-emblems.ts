// Tab emblems on screen (docs/tab-emblems-preview.html): the chip in every tab, the "Emblema…" and "Cor…" popovers, the
// "Emblemas" editor and its icon picker. The rules live in emblem-rules.ts; main.ts owns the panels, the slots and
// layout.json (EmblemHost). An agent's emblem and hue live in its slot (slot-identity-rules.ts), so they outlive its tab.
//
// Performance: the tab chip is static DOM written only when its value changes (no observers, timers or animation, so the
// tab strip's measurement never loops on it). Icons are <symbol>s in one hidden sprite, injected the first time
// something shows them; the editor injects all of them once. The editor and its grid are built once, on first open, and
// reused; every list uses event delegation; the category highlight comes from an IntersectionObserver; the search is
// coalesced to one pass per frame over a prebuilt index.
import { HUE_NAMES } from '../shared/palette.ts'
import { AGENT_HUE_CHOICES } from '../shared/agent-hue-choices.ts'
import { agentHue } from '../shared/agent-color.ts'
import { EMBLEM_CATEGORIES, EMBLEM_ICONS } from './emblem-icons.ts'
import { BUILTIN_EMBLEMS, buildIconIndex, displayName, type Emblem, HUE_LABELS, isModified, MAX_NAME, newEmblemId, readEmblems, searchIcons, shownEmblem, type IconIndexEntry } from './emblem-rules.ts'
import { icon, type IconName } from './icons.ts'
import type { PaneEmblem } from './ext-api.ts'

/** A row of the emblem menu, as the app's common context menu draws it (`lead`: the emblem's chip; `checked`: the tab wears it). */
export interface EmblemMenuRow { id: string; dynamic?: boolean; icon?: IconName; label: string; lead?: HTMLElement; checked?: boolean; run(): void }

/** What the emblems need from the app: who wears what (to count and clear wearers), writing an emblem or a hue, saving the library. */
export interface EmblemHost {
  /** Every agent (slot) and every pane with no slot, with the emblem id it wears. */
  wearers(): readonly { id: string; emblem: string | undefined }[]
  /** The emblem id a pane or an agent wears (slot-identity-rules.ts emblemIdOf). */
  emblemIdOf(id: string): string | undefined
  /** Writes the emblem (undefined removes it): an agent's in its slot, a pane's with no slot in its `emblem` param. */
  setEmblem(id: string, emblemId: string | undefined): void
  /** Whether `id` is an agent (a slot): only an agent has a hue to choose. */
  isAgent(id: string): boolean
  /** The hue the person chose for the agent (undefined: the automatic one). */
  chosenHue(slotId: string): number | undefined
  /** Writes the agent's chosen hue into its slot (undefined: back to the automatic one). */
  setHue(slotId: string, hue: number | undefined): void
  /** The library changed: keep it in layout.json. */
  saveLibrary(lib: Emblem[]): void
  /** The emblem a tab wears changed (undefined: the library did, any tab may look different): readers of `personEmblem` redraw. */
  changed(panelId: string | undefined): void
  /** Shows a choice menu at (x, y) through the app's context menu (surface `surface`: "emblem", or "agent-hue" for "Cor…"); `onClose` runs when it closes, picked or not. */
  menu(x: number, y: number, rows: readonly (EmblemMenuRow | 'sep' | { heading: string })[], onClose: () => void, surface: 'emblem' | 'agent-hue'): void
}

let host: EmblemHost | undefined
let lib: Emblem[] = BUILTIN_EMBLEMS.map(e => ({ ...e }))
const iconData = new Map(EMBLEM_ICONS.map(i => [i.n, i]))

/** The library from layout.json's `emblems` (read with tolerance); call once the layout is loaded. */
export function initEmblems(raw: unknown, h: EmblemHost): void {
  host = h
  lib = readEmblems(raw, n => iconData.has(n))
  repaintAll()
}

const wornBy = (id: string): string | undefined => host?.emblemIdOf(id)
const usesOf = (id: string): number => host?.wearers().filter(p => p.emblem === id).length ?? 0
const guias = (n: number): string => `${n} guia${n === 1 ? '' : 's'}`
const esc = (s: string): string => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

// ---------- sprite ----------

let sprite: SVGSVGElement | undefined
const injected = new Set<string>()

export function addSymbols(names: readonly string[]): void {
  const todo = names.filter(n => !injected.has(n) && iconData.has(n))
  if (!todo.length) return
  if (!sprite) {
    sprite = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    sprite.setAttribute('aria-hidden', 'true')
    sprite.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden'
    document.body.append(sprite)
  }
  const tpl = document.createElement('template')
  tpl.innerHTML = `<svg>${todo.map(n => `<symbol id="emb-${n}" viewBox="0 0 256 256">${iconData.get(n)!.d}</symbol>`).join('')}</svg>`
  sprite.append(...tpl.content.firstElementChild!.children)
  for (const n of todo) injected.add(n)
}

/** Chip markup for the editor and the picker (the sprite has every symbol by then). */
const chipHtml = (e: Emblem, cls = ''): string =>
  `<span class="emb-chip ${cls}" style="background:var(--x-${e.color});color:var(--x-${e.color}-foreground)"><svg><use href="#emb-${e.icon}"/></svg></span>`

// ---------- the chip in a tab ----------

type Chip = HTMLSpanElement & { embKey?: string }
const chips = new Map<string, Set<Chip>>()

function newChip(): Chip {
  const el = document.createElement('span') as Chip
  el.className = 'emb-chip'
  el.hidden = true
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'use'))
  const l = document.createElement('span')
  l.className = 'emb-l'
  el.append(svg, l)
  return el
}

/** The agent's letter a tab shows when it wears no emblem (agent-identity.ts): set by the panel on each render. */
export interface TabLetter { letter: string; hue: number }
const letters = new Map<string, TabLetter>()

/** Writes the chip only when what it shows differs: the emblem, else the letter, else nothing. */
function paint(el: Chip, e: Emblem | undefined, letter?: TabLetter): void {
  const key = e ? `${e.color}|${e.icon}|${displayName(e)}` : letter ? `L|${letter.letter}|${letter.hue}` : ''
  if (el.embKey === key) return
  el.embKey = key
  if (!e && letter) {
    el.classList.add('is-letter')
    el.style.background = ''
    el.style.color = ''
    el.style.setProperty('--aid-hue', String(letter.hue))
    el.lastElementChild!.textContent = letter.letter
    el.title = ''
    nameChip(el, undefined)
    el.hidden = false
    return
  }
  el.classList.remove('is-letter')
  if (!e) { el.title = ''; nameChip(el, undefined); el.hidden = true; return }
  addSymbols([e.icon])
  el.style.background = `var(--x-${e.color})`
  el.style.color = `var(--x-${e.color}-foreground)`
  el.firstElementChild!.firstElementChild!.setAttribute('href', `#emb-${e.icon}`)
  el.title = displayName(e)
  nameChip(el, displayName(e))
  el.hidden = false
}

/** An emblem is an image with a name; the letter repeats the title and a hidden chip says nothing, so they get neither. */
function nameChip(el: Chip, name: string | undefined): void {
  if (name === undefined) { el.removeAttribute('role'); el.removeAttribute('aria-label'); return }
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', name)
}

/** A detached chip with the emblem a tab wears (a menu row's right end), or undefined when it wears none. */
export function emblemChip(panelId: string): HTMLElement | undefined {
  const e = shownEmblem(lib, wornBy(panelId))
  if (!e) return undefined
  const el = newChip()
  paint(el, e)
  el.classList.add('menu-emblem')
  return el
}

/** A detached chip of an emblem (a picker row's right end): the tab's chip, named in its title and aria-label. */
export function emblemBadge(e: PaneEmblem): HTMLElement {
  const el = newChip()
  paint(el, { id: '', name: e.name, color: e.color, icon: e.icon })
  el.classList.add('pk-emblem')
  return el
}

function repaintPanel(panelId: string): void {
  const set = chips.get(panelId)
  if (!set) return
  const e = shownEmblem(lib, wornBy(panelId))
  const letter = letters.get(panelId)
  for (const c of set) paint(c, e, letter)
}

/** The tab shows this letter while it wears no emblem (undefined: none, as for a pane that is no agent). Repaints at once. */
export function setTabLetter(panelId: string, letter: TabLetter | undefined): void {
  const was = letters.get(panelId)
  if (was?.letter === letter?.letter && was?.hue === letter?.hue) return
  if (letter) letters.set(panelId, letter); else letters.delete(panelId)
  repaintPanel(panelId)
}

/**
 * The emblem a pane or an agent wears now (library edits and hiding applied), as the identity piece and the extensions read
 * it (agent-identity.ts, `panes.personEmblem`); an agent wears its slot's with or without a tab. Undefined when none.
 */
export function emblemOfPanel(panelId: string): PaneEmblem | undefined {
  const e = shownEmblem(lib, wornBy(panelId))
  return e ? { name: displayName(e), color: e.color, icon: e.icon } : undefined
}

function repaintAll(): void { for (const id of chips.keys()) repaintPanel(id) }

/**
 * The agent's emblem or hue changed in its slot (a pick here, another client, the migration): its tabs repaint and the
 * readers of `personEmblem` hear of that one agent only.
 */
export function slotIdentityChanged(slotId: string): void {
  repaintPanel(slotId)
  host?.changed(slotId)
}

/** Puts the emblem chip right after the tab's `.kind` icon; the returned function unmounts it (the tab's dispose). */
export function mountTabEmblem(kind: HTMLElement, api: { id: string }): () => void {
  const el = newChip()
  // Beside the avatar's wrapper (`.lead`, which also holds the state seal), not inside it: there it would sit against the icon and stretch it off centre.
  ;(kind.closest('.lead') ?? kind).after(el)
  const id = api.id
  let set = chips.get(id)
  if (!set) chips.set(id, set = new Set())
  set.add(el)
  paint(el, shownEmblem(lib, wornBy(id)), letters.get(id))
  return () => {
    el.remove()
    const s = chips.get(id)
    if (!s) return
    s.delete(el)
    if (!s.size) { chips.delete(id); letters.delete(id) }
  }
}

function setTabEmblem(panelId: string, emblemId: string | undefined): void {
  host?.setEmblem(panelId, emblemId)
  repaintPanel(panelId)
  host?.changed(panelId)
}

function libraryChanged(): void {
  host?.saveLibrary(lib.map(e => ({ ...e })))
  repaintAll()
  host?.changed(undefined)
}

// ---------- "Emblema…" popover ----------

/**
 * The emblem popover of a tab at (x, y): the visible emblems, "Nenhum", "Gerenciar emblemas…". It is drawn by the app's
 * common context menu (EmblemHost.menu: keyboard, closing, focus). `back` (a surface that opened it, like the peek card)
 * says where the keyboard goes after a pick or Esc.
 */
export function openEmblemMenu(panelId: string, x: number, y: number, back?: () => void): void {
  const current = shownEmblem(lib, wornBy(panelId))?.id
  const shown = lib.filter(e => !e.hidden)
  addSymbols(shown.map(e => e.icon))
  let picked = false
  const row = (r: EmblemMenuRow): EmblemMenuRow => ({ ...r, run: () => { picked = true; r.run(); back?.() } })
  const chipOf = (e: Emblem): HTMLElement => {
    const tpl = document.createElement('template')
    tpl.innerHTML = chipHtml(e)
    return tpl.content.firstElementChild as HTMLElement
  }
  const none = document.createElement('span'); none.className = 'emb-chip emb-none'
  const rows: (EmblemMenuRow | 'sep' | { heading: string })[] = [
    { heading: 'Emblema' },
    ...shown.map(e => row({ id: `emblem.set:${e.id}`, dynamic: true, label: displayName(e), lead: chipOf(e), checked: current === e.id, run: () => setTabEmblem(panelId, e.id) })),
    row({ id: 'emblem.none', label: 'Nenhum', lead: none, checked: current === undefined, run: () => setTabEmblem(panelId, undefined) }),
    'sep',
    row({ id: 'emblem.manage', icon: 'tag', label: 'Gerenciar emblemas…', run: () => openEmblemEditor(current, back) }),
  ]
  // Esc, Tab or a click away close it with no pick: the keyboard goes back to whoever opened it (a pick runs right after the close).
  host?.menu(x, y, rows, () => queueMicrotask(() => { if (!picked) back?.() }), 'emblem')
}

// ---------- "Cor…" popover ----------

/** A swatch of a hue for a menu row: the agent's letter square, as its tab would show it. */
function hueSwatch(hue: number, letter: string): HTMLElement {
  const el = newChip()
  paint(el, undefined, { letter, hue })
  return el
}

/**
 * The hue popover of an agent at (x, y): "Automática" (the hue derived from its slot id), then the palette's hues without
 * the colours of state (agent-hue-choices.ts). Drawn like the emblem's (EmblemHost.menu); `back` as in openEmblemMenu.
 */
export function openHueMenu(slotId: string, x: number, y: number, back?: () => void): void {
  if (!host?.isAgent(slotId)) return
  const chosen = host.chosenHue(slotId)
  const letter = letters.get(slotId)?.letter ?? ''
  let picked = false
  const row = (r: EmblemMenuRow): EmblemMenuRow => ({ ...r, run: () => { picked = true; r.run(); back?.() } })
  const rows: (EmblemMenuRow | 'sep' | { heading: string })[] = [
    { heading: 'Cor' },
    row({ id: 'hue.auto', label: 'Automática', lead: hueSwatch(agentHue(slotId), letter), checked: chosen === undefined, run: () => host?.setHue(slotId, undefined) }),
    ...AGENT_HUE_CHOICES.map(c => row({ id: `hue.set:${c.name}`, dynamic: true, label: c.label, lead: hueSwatch(c.hue, letter), checked: chosen === c.hue, run: () => host?.setHue(slotId, c.hue) })),
  ]
  host.menu(x, y, rows, () => queueMicrotask(() => { if (!picked) back?.() }), 'agent-hue')
}

// ---------- the editor ----------

interface Editor {
  dlg: HTMLDialogElement
  list: HTMLElement; name: HTMLInputElement; preview: HTMLElement; swatches: HTMLElement
  q: HTMLInputElement; rail: HTMLElement; grid: HTMLElement; res: HTMLElement; recent: HTMLElement; hover: HTMLElement; foot: HTMLElement
}
let ed: Editor | undefined
let sel = ''
let askingDelete = false
/** Where the keyboard goes when the editor closes (the surface that opened it, e.g. the peek card); one use. */
let editorBack: (() => void) | undefined
let index: IconIndexEntry[] | undefined
const LABEL = new Map(EMBLEM_ICONS.map(i => [i.n, i.pt.split(' ').slice(0, 3).join(', ')]))
const cur = (): Emblem => lib.find(e => e.id === sel) ?? lib[0]!
const cell = (n: string): string => `<button type="button" class="emb-c" role="option" data-i="${n}" title="${n}"><svg><use href="#emb-${n}"/></svg></button>`

/** Opens the "Emblemas" editor on `id` (or the first emblem). Built on first open, reused after. */
export function openEmblemEditor(id?: string, back?: () => void): void {
  const e = build()
  editorBack = back
  sel = id && lib.some(x => x.id === id) ? id : lib[0]?.id ?? ''
  askingDelete = false
  renderList(); renderForm()
  if (!e.dlg.open) e.dlg.showModal()
}

function build(): Editor {
  if (ed) return ed
  addSymbols(EMBLEM_ICONS.map(i => i.n))
  const dlg = document.createElement('dialog')
  dlg.className = 'ask emb-dlg'
  dlg.setAttribute('aria-label', 'Emblemas')
  dlg.innerHTML = `<div class="emb-ed">
  <div class="emb-h"><span data-ic="tag"></span><span>Emblemas</span><span class="emb-sp"></span><button type="button" class="emb-ib" data-x title="Fechar (Esc)" aria-label="Fechar"><span data-ic="x"></span></button></div>
  <div class="emb-lst"></div>
  <div class="emb-fm">
   <div class="emb-row"><span class="emb-lbl">Nome</span><input class="emb-inp" maxlength="${MAX_NAME}" autocomplete="off" spellcheck="false" placeholder="ex.: Cliente, Urgente, Leitura"><div class="emb-pv"></div></div>
   <div class="emb-row"><span class="emb-lbl">Cor</span><div class="emb-sw" role="radiogroup" aria-label="Cor">${HUE_NAMES.map(c => `<button type="button" class="emb-s" role="radio" aria-checked="false" title="${HUE_LABELS[c]}" aria-label="${HUE_LABELS[c]}" style="background:var(--x-${c})" data-c="${c}"></button>`).join('')}</div></div>
   <div class="emb-pk">
    <label class="emb-pk-s"><span data-ic="magnifying-glass"></span><input placeholder="buscar ícone em português ou inglês…" autocomplete="off" spellcheck="false"></label>
    <nav class="emb-rail" aria-label="Categorias"><button type="button" data-cat="recent" title="Em uso"><span data-ic="clock-counter-clockwise"></span></button>${EMBLEM_CATEGORIES.map(c => `<button type="button" data-cat="${c.id}" title="${esc(c.label)}"><svg><use href="#emb-${c.icon}"/></svg></button>`).join('')}</nav>
    <div class="emb-grid" role="listbox" aria-label="Ícones"><section class="emb-sec" data-sec="recent"><h4>Em uso</h4><div class="emb-cells" data-recent></div></section>${EMBLEM_CATEGORIES.map(c => `<section class="emb-sec" data-sec="${c.id}"><h4>${esc(c.label)}</h4><div class="emb-cells">${EMBLEM_ICONS.filter(i => i.c === c.id).map(i => cell(i.n)).join('')}</div></section>`).join('')}</div>
    <div class="emb-grid" role="listbox" aria-label="Resultados" hidden></div>
    <div class="emb-pk-f">&nbsp;</div>
   </div>
   <div class="emb-ft"></div>
  </div>
 </div>`
  for (const s of dlg.querySelectorAll<HTMLElement>('[data-ic]')) s.replaceWith(icon(s.dataset.ic as IconName))
  document.body.append(dlg)
  const [grid, res] = [...dlg.querySelectorAll<HTMLElement>('.emb-grid')] as [HTMLElement, HTMLElement]
  const e: Editor = {
    dlg, list: dlg.querySelector('.emb-lst')!, name: dlg.querySelector('.emb-inp')!, preview: dlg.querySelector('.emb-pv')!,
    swatches: dlg.querySelector('.emb-sw')!, q: dlg.querySelector('.emb-pk-s input')!, rail: dlg.querySelector('.emb-rail')!,
    grid, res, recent: dlg.querySelector('[data-recent]')!, hover: dlg.querySelector('.emb-pk-f')!, foot: dlg.querySelector('.emb-ft')!,
  }
  ed = e
  wire(e)
  return e
}

function wire(e: Editor): void {
  e.dlg.querySelector('[data-x]')!.addEventListener('click', () => e.dlg.close())
  e.dlg.addEventListener('close', () => {
    askingDelete = false
    const back = editorBack; editorBack = undefined
    back?.()
  })
  e.list.addEventListener('click', ev => {
    const b = (ev.target as Element).closest<HTMLElement>('.emb-li')
    if (!b) return
    askingDelete = false
    if (b.hasAttribute('data-new')) {
      const n: Emblem = { id: newEmblemId(lib), name: '', color: 'blue', icon: 'tag' }
      lib.push(n); sel = n.id
      libraryChanged(); renderList(); renderForm(); e.name.focus()
      return
    }
    sel = b.dataset.sel!; renderList(); renderForm()
  })
  e.name.addEventListener('input', () => { cur().name = e.name.value.slice(0, MAX_NAME); renderPreview(); renderFooter(); libraryChanged() })
  e.swatches.addEventListener('click', ev => {
    const b = (ev.target as Element).closest<HTMLElement>('.emb-s')
    if (!b) return
    cur().color = b.dataset.c as Emblem['color']
    markSwatch(); renderPreview(); renderFooter(); libraryChanged()
  })
  e.swatches.addEventListener('keydown', ev => {
    const d = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[ev.key]
    if (d === undefined) return
    ev.preventDefault()
    const all = [...e.swatches.children] as HTMLElement[]
    const i = all.findIndex(s => s.getAttribute('aria-checked') === 'true')
    const next = all[(i + d + all.length) % all.length]!
    next.click(); next.focus()
  })
  e.foot.addEventListener('click', ev => {
    const a = (ev.target as Element).closest<HTMLElement>('[data-a]')?.dataset.a
    const em = cur()
    if (!a) return
    if (a === 'del') { askingDelete = true; renderFooter() }
    else if (a === 'cancel') { askingDelete = false; renderFooter() }
    else if (a === 'confirm') {
      askingDelete = false
      for (const p of host?.wearers() ?? []) if (p.emblem === em.id) setTabEmblem(p.id, undefined)
      if (em.builtin) em.hidden = true
      else { lib = lib.filter(x => x !== em); sel = lib[0]?.id ?? '' }
      libraryChanged(); renderList(); renderForm()
    } else if (a === 'show') { em.hidden = false; libraryChanged(); renderList(); renderFooter() }
    else if (a === 'reset') {
      const b = BUILTIN_EMBLEMS.find(x => x.id === em.id)
      if (b) { em.name = b.name; em.color = b.color; em.icon = b.icon }
      libraryChanged(); renderList(); renderForm()
    } else if (a === 'done') e.dlg.close()
  })

  // Picker. The category highlight: whichever section crosses the grid's top band.
  const spy = new IntersectionObserver(entries => {
    for (const en of entries) if (en.isIntersecting) {
      const id = (en.target as HTMLElement).dataset.sec
      for (const b of e.rail.children as HTMLCollectionOf<HTMLElement>) b.classList.toggle('on', b.dataset.cat === id)
    }
  }, { root: e.grid, rootMargin: '0px 0px -85% 0px' })
  for (const s of e.grid.children) spy.observe(s)
  e.rail.addEventListener('click', ev => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-cat]')
    if (!b) return
    if (e.q.value) { e.q.value = ''; runSearch() }
    const s = e.grid.querySelector<HTMLElement>(`[data-sec="${b.dataset.cat}"]`)
    if (s) e.grid.scrollTo({ top: s.offsetTop - e.grid.offsetTop })
  })
  const pick = (ev: Event): void => {
    const b = (ev.target as Element).closest<HTMLElement>('.emb-c')
    if (!b) return
    cur().icon = b.dataset.i!
    markIcon(); renderPreview(); renderFooter(); libraryChanged()
  }
  let lastHover = ''
  const hover = (ev: Event): void => {
    const n = (ev.target as Element).closest<HTMLElement>('.emb-c')?.dataset.i ?? ''
    if (n === lastHover) return
    lastHover = n
    e.hover.innerHTML = n ? `<b>${n}</b> · ${esc(LABEL.get(n) ?? '')}` : '&nbsp;'
  }
  for (const g of [e.grid, e.res]) {
    g.addEventListener('click', pick)
    g.addEventListener('pointerover', hover)
    g.addEventListener('focusin', hover)
    g.addEventListener('keydown', ev => {
      const b = (ev.target as Element).closest<HTMLElement>('.emb-c')
      if (!b) return
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); b.click(); return }
      const all = [...g.querySelectorAll<HTMLElement>('.emb-c')]
      const i = all.indexOf(b)
      const cols = Math.max(1, Math.floor(b.parentElement!.clientWidth / 36))
      const d = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols } as Record<string, number>)[ev.key]
      if (d === undefined) return
      ev.preventDefault()
      ;(all[i + d] ?? b).focus()
    })
  }
  e.q.addEventListener('input', runSearch)
  e.q.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); if (!e.res.hidden) e.res.querySelector<HTMLElement>('.emb-c')?.click() }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); (e.res.hidden ? e.grid : e.res).querySelector<HTMLElement>('.emb-c')?.focus() }
  })
}

let raf = 0
function runSearch(): void {
  cancelAnimationFrame(raf)
  raf = requestAnimationFrame(() => {
    const e = ed!
    index ??= buildIconIndex(EMBLEM_ICONS)
    const q = e.q.value
    const r = searchIcons(index, q)
    if (!r) { e.res.hidden = true; e.grid.hidden = false; e.rail.classList.remove('dim'); return }
    e.grid.hidden = true; e.res.hidden = false; e.rail.classList.add('dim')
    e.res.innerHTML = r.length
      ? `<section class="emb-sec"><h4>${r.length} resultado${r.length > 1 ? 's' : ''}</h4><div class="emb-cells">${r.map(cell).join('')}</div></section>`
      : `<div class="emb-empty">Nenhum ícone para “${esc(q)}”.</div>`
    markIcon()
  })
}

function renderList(): void {
  const e = ed!
  e.list.innerHTML = lib.map(x => `<button type="button" class="emb-li${x.id === sel ? ' sel' : ''}${x.hidden ? ' hid' : ''}" data-sel="${x.id}">${chipHtml(x, 'lg')}<span class="emb-nm">${esc(displayName(x))}</span><span class="emb-meta">${x.hidden ? 'oculto' : x.builtin ? 'padrão' : ''}</span></button>`).join('')
    + `<button type="button" class="emb-li new" data-new><span class="emb-chip lg emb-new"></span><span class="emb-nm">Novo emblema</span></button>`
  e.list.querySelector('.emb-new')!.append(icon('plus'))
}

function renderForm(): void {
  const e = ed!
  const em = cur()
  e.name.value = em.name
  markSwatch(); renderPreview(); markIcon(); renderFooter()
}

function markSwatch(): void {
  const c = cur().color
  for (const s of ed!.swatches.children as HTMLCollectionOf<HTMLElement>) {
    const on = s.dataset.c === c
    s.setAttribute('aria-checked', String(on)); s.tabIndex = on ? 0 : -1
  }
}

/** The preview chips and the selected row of the list, updated in place. */
function renderPreview(): void {
  const e = ed!
  const em = cur()
  e.preview.innerHTML = `<span class="emb-pvt d">${chipHtml(em)}<span>atrium</span></span><span class="emb-pvt l">${chipHtml(em)}<span>atrium</span></span>`
  const li = e.list.querySelector<HTMLElement>(`[data-sel="${em.id}"]`)
  if (li) { li.querySelector('.emb-chip')!.outerHTML = chipHtml(em, 'lg'); li.querySelector('.emb-nm')!.textContent = displayName(em) }
}

function markIcon(): void {
  const e = ed!
  e.recent.innerHTML = [...new Set(lib.map(x => x.icon))].map(cell).join('')
  const n = cur().icon
  for (const b of e.dlg.querySelectorAll('.emb-c[aria-selected="true"]')) b.removeAttribute('aria-selected')
  for (const b of e.dlg.querySelectorAll(`.emb-c[data-i="${n}"]`)) b.setAttribute('aria-selected', 'true')
}

function renderFooter(): void {
  const e = ed!
  const em = cur()
  const n = usesOf(em.id)
  const verb = em.builtin ? 'Ocultar' : 'Excluir'
  if (askingDelete) {
    e.foot.innerHTML = `<span class="emb-msg">${verb} “${esc(displayName(em))}”?${n ? ` Está em ${guias(n)}, que ficam sem emblema.` : ''}</span><span class="emb-sp"></span><button type="button" class="emb-bt" data-a="cancel">Cancelar</button><button type="button" class="emb-bt dng solid" data-a="confirm">${verb}</button>`
    e.foot.querySelector<HTMLElement>('[data-a="confirm"]')?.focus()
    return
  }
  e.foot.innerHTML = (em.builtin && em.hidden ? '<button type="button" class="emb-bt" data-a="show">Mostrar de novo</button>' : `<button type="button" class="emb-bt dng" data-a="del"><span data-ic="trash"></span>${verb}</button>`)
    + (isModified(em) ? '<button type="button" class="emb-bt" data-a="reset"><span data-ic="arrow-counter-clockwise"></span>Restaurar padrão</button>' : '')
    + `<span class="emb-sp"></span><span class="emb-msg dim">${n ? `Em ${guias(n)}` : 'Em nenhuma guia'}</span><button type="button" class="emb-bt pri" data-a="done">Pronto</button>`
  for (const s of e.foot.querySelectorAll<HTMLElement>('[data-ic]')) s.replaceWith(icon(s.dataset.ic as IconName))
}
