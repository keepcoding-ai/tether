// The chooser ("o que abrir aqui?"), one component for every place it shows: inside an empty pane (the main flow:
// the pane IS the place), as the focus-mode popup opened from a pane's ⤢ (same state, a context chip instead of
// "Onde"), and as the contextless popup (≡ "Novo painel…", the toolbar "+", the palette), which alone carries the
// "Onde" row. Three fixed bands: the search on top (palette style), the list in the middle (the only part that
// scrolls), the folder + actions at the bottom, so "Abrir" never leaves the screen. Rules in chooser-rules.ts.
// Two steps, always (Guga, 09/11): an item has parameters to check (the folder, a note's destination), so a click or
// a digit only selects it; the footer button (or Enter) opens it, and a double click on an item opens it too.
// Keys: type to filter; ↑/↓ wrap; 1–9 select the item with that number as shown; Enter opens the highlighted item;
// a click on an item selects it, a double click opens it; Esc clears the text, then closes the folder list, then cancels (the host
// decides what cancelling means from the pane's origin). Nothing here talks to tetherd: the host resolves the pick.
import { mergeFolders, mergeProfiles, suggestFolder, suggestProfile, type HabitSet } from '../../src/core/desk-habits.ts'
import type { Profile } from '../../src/daemon/protocol.ts'
import type { EmptyOrigin } from '../shared/empty.ts'
import { SOURCE_PREFIX, type Choice, type ChooserItem, type ChooserRow, choiceOf, chooserItems, chooserHints, chooserRows, typeRows, effectiveFolder, escLayer, filterFolders, itemForDigit, openLabel, rowItems, withDetectedRow, withoutDigits } from './chooser-rules.ts'
import { SourceFeed, type FeedEntry } from './chooser-feed.ts'
import { detectPaste, type Detected } from './chooser-detect.ts'
import { adjustedLaunch, adjustedName, adjustedProfileInput, commandLineOf, isAdjustable } from './chooser-adjust.ts'
import type { AdjustedChoice } from './chooser-rules.ts'
import { LEVEL_HINT, LEVEL_LABEL, PLACEMENT_LABEL, TARGETS, targetKey, type Placement, type Target } from './create.ts'
import { highlightRuns } from './fuzzy.ts'
import { iconByName, type IconName } from './icons.ts'
import { defaultOf } from './profiles.ts'
import { LEVELS } from './shortcuts.ts'
import { UNSAFE_LABEL, UNSAFE_TOOLTIP } from './panel.ts'
import { ACCOUNT_KIND, accountChoice, accountPick, inWay, searchedItems, wayOf, withAccount, type AccountPick } from './your-agents-rules.ts'
import type { YourAgents } from './your-agents.ts'
import { SignInPanel } from './sign-in-panel.ts'
import { WorkPanel } from './work-panel.ts'
import type { ChooserDestination, ChooserDestinationOption, ChooserDestinations } from './ext-api.ts'
import { folderSuffix } from '../shared/tether-folder.ts'
import { ALL_TYPE, CHOOSER_TYPES, SOON_TEXT,  chipOf, detectedChip, detectedItem, digitsAreText, isSoon, labelOf, scopeItems, scopeOfDetected, setType, teachText, typeKey, typeOf, typed, type ChooserScope, type ChooserType, type TypeState } from './chooser-types.ts'

const iconEl = (name: string): SVGSVGElement => iconByName(name)
const PAGE = 8
const PLACEHOLDER = 'O que abrir aqui?  ou  > ~ @ / # :  (? ajuda)'

export const PLACEMENT_ICON: Record<Placement, IconName> = {
  within: 'tabs', left: 'arrow-line-left', right: 'arrow-line-right', above: 'arrow-line-up', below: 'arrow-line-down',
}

export interface ChooserHost {
  profiles(): Profile[]
  /** The last profiles opened through any chooser, most recent first (ids). */
  recentProfiles(): string[]
  /** The habits of the desk where the pane will be born (`deskId` absent: only the overall ones), as tetherd keeps them. */
  habits(deskId?: string): Promise<HabitSet>
  pickFolder(initial?: string): Promise<string | null>
  /** "Gerenciar perfis…" / "Criar perfil…". */
  openProfiles(id?: string): void
  /** The destination choices of an item kind (the note's "Nova nota"); none for the other items. */
  destinations?(kind: string): ChooserDestinations | undefined
  /** The types of the rail now (the fixed ones, plus Issues while a source for it is registered), read when the chooser opens. Absent: the fixed ones. */
  types?(): readonly ChooserType[]
  /** The sources of the rail's types (the browser's tabs, the channels, the files, the screens, the issues), asked at each draw with the typed text. */
  sources?(): readonly FeedEntry[]
  /** The person's agents ("Seus agentes", in Tudo and Perfis). Absent: no such group. */
  account?: YourAgents
}

/** What travels between a pane's chooser and its focus-mode popup (and what a test reads). */
export interface ChooserState {
  query: string
  /** The highlighted item's id. */
  highlight: string | undefined
  /** The way chosen on the highlighted row (ItemWay.id), when it is not the row's own; gone when the highlight leaves the row. */
  way?: string | undefined
  folder: string
  /** The person edited the folder: a profile's own folder no longer replaces it. */
  touched: boolean
  where: Target
  /** The type chosen on the rail ("Tudo" when absent). */
  scope?: ChooserScope
  /** What the person typed in the folder field (the only proof the folder is theirs); it travels with the state to the popup and back. */
  folderEdit?: FolderEdit | undefined
}

export interface ChooserOptions {
  mode: 'pane' | 'popup'
  /** A pane's origin decides the Cancelar button (a "+" pane has one; a laid-out pane has none) and what Esc means. */
  origin: EmptyOrigin
  /** The folder pointed at (the folder of the tab it came from, the asked one): it comes before every habit. */
  folder?: string
  /** The desk the new pane will be born in, whose habits suggest the folder and the profile (absent: a drawer or pad, only the overall habits). A pane asks when it is already placed. */
  deskId?: string | (() => string | undefined)
  /** The "Onde" row (the contextless popup): the reference as its tab reads and the starting target. Absent = no row. */
  where?: { refName: string; initial: Target }
  /** The empty pane is offered as an item (the contextless popup). */
  offerEmpty?: boolean
  state?: Partial<ChooserState>
  /** The pick: resolves with an error message to show (the chooser stays), or nothing (the host replaced / added the pane). */
  onOpen(choice: Choice, cwd: string, where: Target | undefined, destination?: ChooserDestination): Promise<string | undefined>
  onCancel(): void
  /** "Deixar vazia" (Ctrl+Enter): close only the chooser and keep the place as a truly empty tab (the blank view). Absent = no button. */
  onKeepEmpty?(cwd: string, where: Target | undefined): void
  /** The ⤢: open the same chooser in focus mode with this state (pane mode only). */
  onExpand?(state: ChooserState): void
}

export interface ChooserSnapshot extends ChooserState {
  busy: boolean
  error: string | undefined
  recentsOpen: boolean
  /** The ids on screen, in order, and the digit each one answers to. */
  shown: { id: string; n: number | undefined }[]
  /** The folder that applies to the highlighted item and whether it is the profile's own. */
  effectiveFolder: string
  fromProfile: boolean
  focused: boolean
  /** The live hint's line, when it shows. */
  teach: string | undefined
  cheatOpen: boolean
  /** "Abrir com ajuste" in course: the edited line and the "Salvar como perfil novo" choice. */
  adjust: { itemId: string; text: string; save: boolean; name: string } | undefined
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className) e.className = className
  e.append(...children)
  return e
}
const kbd = (text: string): HTMLElement => el('kbd', undefined, text)
const button = (className: string, title?: string): HTMLButtonElement => { const b = el('button', className); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title) } return b }

/**
 * What the person typed in the folder field, and what the field showed before the first edit (`base`). `rev` goes up on every
 * edit. Only typing makes one: a suggested, remembered or fixed folder, and one picked from the list or "Procurar…", never do.
 */
export interface FolderEdit { readonly text: string; readonly base: string; readonly rev: number }

/** One counter for every chooser (a pane's and its popup): a revision is never given twice, so an old answer never fits new text. */
let editRevs = 0

export class Chooser {
  readonly element: HTMLElement
  private readonly host: ChooserHost
  private readonly opts: ChooserOptions
  private readonly query: HTMLInputElement
  private readonly list: HTMLElement
  private readonly folderInput: HTMLInputElement
  private readonly folderTag: HTMLElement
  private readonly recentsBtn: HTMLButtonElement
  private readonly recentsList: HTMLUListElement
  private readonly error: HTMLElement
  private readonly go: HTMLButtonElement
  private readonly goIcon: HTMLElement
  private readonly goVerb: HTMLElement
  private readonly goName: HTMLElement
  private readonly goKbd: HTMLElement
  private readonly whereSum: HTMLButtonElement | undefined
  private readonly placements: HTMLElement | undefined
  private readonly state: ChooserState
  private rows: ChooserRow[] = []
  private items: ChooserItem[] = []
  private recentFolders: string[] = []
  /** The habits once answered: the recent profiles of the "Recentes" group come from them. */
  private habits: HabitSet | undefined
  /** The profile the chooser highlighted on its own (until the person picks another one, the habits may still change it). */
  private autoPick: string | undefined
  private busy = false
  private errorText: string | undefined
  private recentsOpen = false
  private whereOpen = false
  private disposed = false
  /** The sources' answers to the typed text: a late one draws again, an old query's is dropped (chooser-feed.ts). */
  private readonly feed = new SourceFeed({ settle: () => { if (!this.disposed) this.render() } })
  /** Keeps the folder field's tail in view as its width changes; disconnected on dispose. */
  private readonly folderResize: ResizeObserver
  /** The item a single click on its row just selected: the row a double click opens (cleared by the next first press). */
  private pressedRow: string | undefined
  private readonly dest: HTMLElement
  private readonly destChips: HTMLElement
  private readonly destNote: HTMLElement
  private readonly folderSfx: HTMLElement
  private readonly browseBtn: HTMLButtonElement
  /** The destination picked per item kind (loaded from the item's last one the first time it is highlighted). */
  private readonly destByKind = new Map<string, { id: ChooserDestination; warning?: string }>()
  private readonly destLoading = new Set<string>()
  /** A `fixed` option's folder, once asked. */
  private readonly fixedFolders = new Map<string, string>()
  /** "1–9 seleciona" in the hint line: out of sight where a digit is text. */
  private digitsHint: HTMLElement | undefined
  /** The type on the rail and its live hint: one state, changed only through applyType (chooser-types.ts setType). */
  private type: TypeState
  /** The types on this chooser's rail, fixed when it opens: a source registered or withdrawn later shows from the next opening. */
  private readonly types: readonly ChooserType[]
  /** The cheat sheet ("?") takes the list's place while open. */
  private cheatOpen = false
  private readonly chip: HTMLElement
  private readonly rail: HTMLElement
  private readonly teach: HTMLElement
  /** "Abrir com ajuste": the profile row whose line the field holds, the text, and "Salvar como perfil novo". */
  private adjust: { itemId: string; text: string; save: boolean; name: string } | undefined
  /** The card's "$ …" line, rewritten as the person types. */
  private adjustRun: HTMLElement | undefined
  private readonly main: HTMLElement
  /** The sign-in, in the list's place while open (sign-in-panel.ts). */
  private signIn: SignInPanel | undefined
  /** What working with Claude Code asks first, in the list's place while open (work-panel.ts). */
  private work: WorkPanel | undefined
  private readonly stopAccount: (() => void) | undefined
  /** The account just came in: its first agent is highlighted once listed, if the person moved nothing meanwhile (the highlight then). */
  private cameIn: { highlight: string | undefined } | undefined

  constructor(host: ChooserHost, opts: ChooserOptions) {
    this.host = host
    this.opts = opts
    const { scope, ...given } = opts.state ?? {}
    this.state = { query: '', highlight: undefined, folder: opts.folder ?? '', touched: false, where: opts.where?.initial ?? { level: 'pane', placement: 'within' }, ...given }
    this.types = host.types?.() ?? CHOOSER_TYPES
    // A type no longer present (its source was withdrawn while the state travelled between pane and popup) falls back to Tudo.
    this.type = setType(scope && this.types.some(t => t.scope === scope) ? scope : 'all', 'key')
    const root = el('div', 'ch')
    root.tabIndex = -1
    root.dataset.mode = opts.mode
    root.dataset.origin = opts.origin
    this.element = root

    // ---- top: the type's chip, the search, the cheat sheet, the profiles ----
    this.query = el('input', 'ch-q')
    this.query.type = 'text'; this.query.placeholder = PLACEHOLDER; this.query.autocomplete = 'off'; this.query.spellcheck = false
    this.query.setAttribute('aria-label', 'O que abrir'); this.query.setAttribute('role', 'combobox'); this.query.setAttribute('aria-expanded', 'true')
    this.chip = el('span', 'ch-chip'); this.chip.hidden = true
    this.chip.addEventListener('mousedown', ev => ev.preventDefault())
    this.chip.addEventListener('click', ev => {
      if (!(ev.target as HTMLElement).closest('button')) return
      if (this.adjust) this.closeAdjust(); else this.applyType('all', 'key')
      this.query.focus()
    })
    const cheat = button('ib ch-cheat-btn', 'Atalhos (?)'); cheat.append(iconEl('question'))
    cheat.addEventListener('mousedown', ev => ev.preventDefault())
    cheat.addEventListener('click', () => this.toggleCheat())
    // "Gerenciar perfis…" in every size (the in-tab chooser too).
    const manage = button('ib ch-manage-btn', 'Gerenciar perfis…'); manage.append(iconEl('sliders-horizontal'))
    manage.addEventListener('click', () => this.host.openProfiles())
    const top = el('div', 'ch-top', iconEl('magnifying-glass'), this.chip, this.query, cheat, manage)
    if (opts.mode === 'pane' && opts.onExpand) {
      const expand = button('ib ch-expand', 'Modo foco: o mesmo seletor numa janela maior')
      expand.append(iconEl('arrows-out-simple'))
      expand.addEventListener('click', () => opts.onExpand?.(this.snapshotState()))
      top.append(expand)
    }

    // ---- middle: the list ----
    this.list = el('div', 'ch-list')
    this.list.setAttribute('role', 'listbox'); this.list.setAttribute('aria-label', 'O que abrir')
    // The keyboard stays in the search; a folder list left open (the person was typing a folder) closes, it would cover the items.
    this.list.addEventListener('mousedown', ev => {
      if (!(ev.target as HTMLElement).closest('button, input, label')) ev.preventDefault()
      if (this.recentsOpen || document.activeElement === this.folderInput) { this.closeRecents(); this.query.focus(); this.paintFolder() }
    })
    this.list.addEventListener('click', ev => {
      const t = ev.target as HTMLElement
      if (t.closest('.ch-manage')) { this.host.openProfiles(this.host.profiles().length ? undefined : 'new'); return }
      const ruler = t.closest<HTMLElement>('.ch-adj-btn')
      if (ruler) { const row = ruler.closest<HTMLElement>('.ch-item'); if (row) { this.state.highlight = row.dataset.id; this.openAdjust() } return }
      const pick = t.closest<HTMLElement>('.ch-cheat-type')
      if (pick) { this.applyType(pick.dataset.scope as ChooserScope, 'click'); this.query.focus(); return }
      const row = t.closest<HTMLElement>('.ch-item')
      if (!row) return
      this.state.highlight = row.dataset.id
      this.state.way = t.closest<HTMLElement>('.ch-way')?.dataset.way
      this.paintHighlight()
      if (t.closest('.ch-act')) { void this.open(this.highlighted()); return }
      if (ev.detail === 1) this.pressedRow = row.dataset.id
    })
    // A double click opens the item, same as select + Enter (the destination and folder as they stand); never on the manage links.
    // It belongs to the row its FIRST press selected, wherever the second press lands: selecting a row can move it from
    // under the pointer (the bottom band changes height with "Salvar em", the list scrolls the row back into view), so the
    // second press may hit another row, a destination chip or the folder field. That press is therefore swallowed in the
    // capture phase (it selects nothing, clicks nothing, takes no focus) and the double click opens the row pressed first.
    const secondPress = (ev: MouseEvent): boolean => ev.detail >= 2 && this.pressedRow !== undefined
    root.addEventListener('mousedown', ev => {
      if (ev.detail < 2) this.pressedRow = undefined
      else if (secondPress(ev)) { ev.preventDefault(); ev.stopPropagation() }
    }, true)
    root.addEventListener('click', ev => { if (secondPress(ev)) ev.stopPropagation() }, true)
    root.addEventListener('dblclick', ev => {
      const id = this.pressedRow
      if (id === undefined) return
      this.pressedRow = undefined
      ev.stopPropagation()
      if (this.busy || !this.items.some(i => i.id === id)) return
      this.state.highlight = id
      this.state.way = undefined
      this.paintHighlight()
      void this.open(this.highlighted())
    }, true)
    // The selection moves only by a click, the arrows, a digit or the search; the mouse over a row is only a hover (CSS).

    // The type rail: Tudo, then each type with its prefix beside it (wide) or stacked under its icon (narrow, CSS).
    // Built once; a type change only moves aria-selected. The keyboard stays in the search.
    this.rail = el('nav', 'ch-rail')
    this.rail.setAttribute('role', 'tablist'); this.rail.setAttribute('aria-orientation', 'vertical'); this.rail.setAttribute('aria-label', 'Tipos de guia')
    const railButton = (scope: ChooserScope, label: string, iconName: string, prefix: string): HTMLButtonElement => {
      const tip = prefix ? `${label} · digite ${prefix}` : `${label} · Backspace tira o tipo`
      const b = button('ch-rt', tip); b.dataset.scope = scope; b.setAttribute('role', 'tab'); b.tabIndex = -1
      b.append(iconEl(iconName), el('span', 'lb', label))
      if (prefix) { const px = el('span', 'px', prefix); px.setAttribute('aria-hidden', 'true'); b.append(px) }
      return b
    }
    this.rail.append(railButton('all', ALL_TYPE.label, ALL_TYPE.icon, ''), el('div', 'ch-rsep'))
    for (const t of this.types) this.rail.append(railButton(t.scope, t.label, t.icon, t.prefix))
    this.rail.addEventListener('mousedown', ev => ev.preventDefault())
    this.rail.addEventListener('click', ev => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('.ch-rt')
      if (!b) return
      this.applyType(b.dataset.scope as ChooserScope, 'click')
      this.query.focus()
    })
    const main = this.main = el('div', 'ch-main', this.rail, this.list)

    // ---- bottom: folder, where, actions ----
    this.error = el('div', 'ch-err'); this.error.hidden = true; this.error.setAttribute('role', 'alert')
    this.folderInput = el('input', 'ch-path-input')
    this.folderInput.type = 'text'; this.folderInput.spellcheck = false; this.folderInput.autocomplete = 'off'; this.folderInput.placeholder = 'D:\\projetos\\meu-app'
    this.folderInput.setAttribute('aria-label', 'Pasta')
    this.folderTag = el('span', 'tag', 'do perfil'); this.folderTag.title = 'A pasta própria deste perfil; edite para usar outra'
    // The grey suffix after the typed text (a destination's `.tether\\notes`): beside the text, never below it (nothing moves).
    this.folderSfx = el('span', 'ch-sfx'); this.folderSfx.hidden = true
    const path = el('div', 'ch-path', this.folderInput, this.folderSfx, this.folderTag)
    path.addEventListener('mousedown', ev => { if (ev.target === path || ev.target === this.folderSfx) { ev.preventDefault(); this.folderInput.focus() } })
    this.recentsBtn = button('ib ch-rec', 'Pastas recentes'); this.recentsBtn.setAttribute('aria-expanded', 'false'); this.recentsBtn.setAttribute('aria-haspopup', 'listbox')
    this.recentsBtn.append(iconEl('caret-down'))
    const browse = button('ib ch-browse', 'Procurar…'); browse.append(iconEl('folder-open'))
    this.browseBtn = browse
    this.recentsList = el('ul', 'ch-recents'); this.recentsList.hidden = true; this.recentsList.setAttribute('role', 'listbox'); this.recentsList.setAttribute('aria-label', 'Pastas recentes')
    const folder = el('div', 'ch-folder', iconEl('folder'), path, this.recentsBtn, browse, this.recentsList)
    folder.querySelector('svg')!.classList.add('fo')

    // The destination of a new file (only items with destinations: "Nova nota"); hidden for every other item.
    this.destChips = el('div', 'ch-dest-chips'); this.destChips.setAttribute('role', 'radiogroup'); this.destChips.setAttribute('aria-label', 'Salvar em')
    this.destNote = el('span', 'ch-dest-note'); this.destNote.hidden = true
    this.dest = el('div', 'ch-dest', el('span', 'lbl', 'Salvar em'), this.destChips, this.destNote); this.dest.hidden = true
    this.destChips.addEventListener('click', ev => {
      const chip = (ev.target as HTMLElement).closest<HTMLElement>('.ch-dest-chip')
      if (chip) this.setDest(chip.dataset.dest!)
    })

    const row = el('div', 'ch-row', this.dest, folder)
    if (opts.where) {
      this.whereSum = button('where-sum'); this.whereSum.setAttribute('aria-expanded', 'false')
      this.placements = el('div', 'placements'); this.placements.hidden = true
      row.append(el('div', 'where', el('div', 'where-line', el('span', 'lbl', 'Onde'), this.whereSum), this.placements))
      this.whereSum.addEventListener('click', () => { this.whereOpen = !this.whereOpen; this.paintWhere() })
      this.placements.addEventListener('click', ev => {
        const chip = (ev.target as HTMLElement).closest<HTMLElement>('.placement')
        if (!chip) return
        this.state.where = { level: chip.dataset.level as Target['level'], placement: chip.dataset.placement as Placement }
        this.paintWhere()
      })
    }
    const hintLine = chooserHints({ prefixes: this.types.map(t => t.prefix), cancel: !(opts.mode === 'pane' && opts.origin === 'layout'), keepEmpty: !!opts.onKeepEmpty })
    // Actions first, then the infos; the classes only tell the CSS (mirroring visibleHints) what to drop as the pane narrows.
    const hints = el('div', 'ch-hints', ...hintLine.map(h => {
      const keys: (Node | string)[] = h.id === 'digits' ? [kbd('1'), '–', kbd('9')] : h.lead ? [h.lead] : h.keys.map(k => kbd(k))
      const cls = `${h.kind === 'action' ? 'act' : 'info'}${h.shortOnly ? ' sm' : h.wideOnly ? ' lg' : ' norm'}`
      const hint = el('span', cls, ...keys, ...(h.text ? [h.shortOnly ? h.text : el('span', 'lt', h.text)] : []))
      if (h.id === 'digits') this.digitsHint = hint
      return hint
    }), el('span', 'adj', kbd('↵'), el('span', 'lt', ' abre com ajuste')), el('span', 'adj', kbd('Esc'), el('span', 'lt', ' volta')))
    const actions = el('div', 'ch-actions')
    const hasCancel = !(opts.mode === 'pane' && opts.origin === 'layout')
    if (hasCancel) {
      const cancel = button('btn cancel', 'Cancelar: fecha sem abrir nada (Esc)'); cancel.append(iconEl('x'), el('span', 'lbl', 'Cancelar'), kbd('Esc'))
      cancel.addEventListener('click', () => this.cancel(true))
      actions.append(cancel)
    }
    if (opts.onKeepEmpty) {
      const keep = button('btn keep', 'Deixar vazia: fecha só o seletor e mantém a guia vazia, para escolher depois (Ctrl+Enter)'); keep.append(iconEl('selection'), el('span', 'lbl', 'Deixar vazia'), kbd('Ctrl+↵'))
      keep.addEventListener('click', () => this.keepEmpty())
      actions.append(keep)
    }
    actions.append(el('span', 'sp'))
    this.goIcon = el('span', 'go-i'); this.goVerb = el('span', 'go-l', 'Abrir'); this.goName = el('span', 'nm'); this.goKbd = kbd('Enter')
    this.go = button('btn primary go'); this.go.append(this.goIcon, this.goVerb, ' ', this.goName, this.goKbd)
    this.go.addEventListener('click', () => { void this.open(this.highlighted()) })
    actions.append(this.go)
    row.append(actions, hints)
    // The live hint: one line, only after a type was chosen by a click; typing takes it away.
    this.teach = el('div', 'ch-teach'); this.teach.hidden = true; this.teach.setAttribute('role', 'status')
    const bottom = el('div', 'ch-bottom', this.teach, this.error, row)
    root.append(top, main, bottom)

    // ---- wiring ----
    this.query.addEventListener('input', () => {
      // Adjusting: the field is the command line, not a search.
      this.closeSignIn()
      if (this.adjust) { this.adjust.text = this.query.value; if (this.adjustRun) this.adjustRun.textContent = `$ ${this.adjust.text}`; return }
      this.state.query = this.query.value; this.state.highlight = undefined
      const before = this.type
      this.type = typed(this.type); this.cheatOpen = false
      if (this.type !== before) this.paintType()
      this.render()
    })
    this.folderResize = new ResizeObserver(() => this.showTail())
    this.folderResize.observe(this.folderInput)
    this.folderInput.addEventListener('input', () => {
      if (this.disposed) return
      // What the field showed before this edit is read first: the first edit's is the folder the person started from.
      this.state.folderEdit = { text: this.folderInput.value, base: this.state.folderEdit?.base ?? this.effective().folder, rev: ++editRevs }
      this.state.folder = this.folderInput.value; this.state.touched = true; this.openRecents(this.folderInput.value); this.paintFolderTag(); this.paintSuffix()
    })
    this.folderInput.addEventListener('focus', () => { if (!this.fixedOption()) { this.folderInput.value = this.effective().folder; this.paintSuffix() } })
    this.folderInput.addEventListener('blur', () => { setTimeout(() => { if (this.disposed) return; if (!this.recentsList.contains(document.activeElement)) { this.closeRecents(); this.paintFolder() } }, 120) })
    this.folderInput.addEventListener('keydown', ev => this.onFolderKey(ev))
    this.recentsBtn.addEventListener('mousedown', ev => { ev.preventDefault(); if (this.fixedOption()) return; if (this.recentsOpen) this.closeRecents(); else { this.folderInput.focus(); this.openRecents('') } })
    this.recentsList.addEventListener('mousedown', ev => { const li = (ev.target as HTMLElement).closest<HTMLElement>('li[data-folder]'); if (!li) return; ev.preventDefault(); this.pickFolder(li.dataset.folder!) })
    browse.addEventListener('click', () => {
      const fixed = this.fixedOption()
      if (!fixed) { void this.browse(); return }
      // The settings page opens as a tab: the popup steps aside so it is not hidden behind it.
      this.destProvider()?.provider.configure(fixed.id)
      if (this.opts.mode === 'popup') this.opts.onCancel()
    })
    root.addEventListener('keydown', ev => this.onKey(ev))

    this.query.value = this.state.query
    this.paintType()
    this.render()
    this.stopAccount = host.account?.onDidChange(() => this.accountChanged())
    if (host.account) {
      void host.account.opened()
      // A sign-in going on is shown again where it was: closing the chooser does not end it.
      if (host.account.state?.state === 'entering') this.openSignIn()
    }
    // The pane is placed (its desk is known) a moment after it is made: the habits are asked then.
    setTimeout(() => {
      if (this.disposed) return
      const deskId = typeof this.opts.deskId === 'function' ? this.opts.deskId() : this.opts.deskId
      void this.host.habits(deskId).then(h => {
        if (this.disposed) return
        this.habits = h
        this.recentFolders = mergeFolders(h)
        // Nothing pointed at: the desk's habit, then the overall one (the profile's own folder comes before them: effectiveFolder).
        if (!this.state.folder.trim()) { const f = suggestFolder({ habits: h }); if (f) { this.state.folder = f; this.state.folderEdit = undefined; this.paintFolder() } }
        // The profile highlighted on its own follows the habits; one the person picked stays.
        if (this.autoPick !== undefined && this.state.highlight === this.autoPick) this.state.highlight = undefined
        this.render()
        this.paintFolder()
      }, () => undefined)
    }, 0)
  }

  // ---------- state ----------

  private effective(): { folder: string; fromProfile: boolean } {
    return effectiveFolder(this.highlighted(), this.state.folder, this.state.touched)
  }

  /** The highlighted item: the saved highlight when it is on screen, else the first shown (the last used / the Claude default). */
  private highlighted(): ChooserItem | undefined {
    const byId = this.state.highlight ? this.items.find(i => i.id === this.state.highlight) : undefined
    return byId ?? this.items[0]
  }

  private snapshotState(): ChooserState {
    return { ...this.state, highlight: this.highlighted()?.id, scope: this.type.scope }
  }

  /** Puts a state (from the popup) back: text, highlight, folder, where, type. */
  setState(state: Partial<ChooserState>): void {
    const { scope, ...rest } = state
    // A field that is absent keeps what is here; one that is present (even `undefined`) replaces it.
    Object.assign(this.state, rest)
    // The typed text and the folder are one thing: the text the person typed wins when both come, and a folder that comes alone ends it.
    const edit = this.state.folderEdit
    if (edit && edit.text !== this.state.folder) {
      if ('folderEdit' in state) this.state.folder = edit.text
      else this.state.folderEdit = undefined
    }
    if (this.state.folderEdit) this.state.touched = true
    if (scope !== undefined) this.type = setType(scope === 'all' || this.types.some(t => t.scope === scope) ? scope : 'all', 'key')
    this.query.value = this.state.query
    this.paintType()
    this.render()
  }

  // ---------- the type ----------

  /** The only door to the type: the rail, a prefix, Ctrl+↑/↓, Backspace, the chip's ×, the cheat sheet all come here. */
  private applyType(scope: ChooserScope, how: 'click' | 'key'): void {
    this.closeSignIn()
    this.leaveAdjust()
    this.type = setType(scope, how)
    this.cheatOpen = false
    this.state.query = ''
    this.query.value = ''
    this.state.highlight = undefined
    this.paintType()
    this.render()
  }

  /** The rail's selection, the chip in the field and the live hint. */
  private paintType(): void {
    const scope = this.type.scope
    if (this.digitsHint) this.digitsHint.hidden = digitsAreText(scope)
    for (const b of this.rail.querySelectorAll<HTMLElement>('.ch-rt')) b.setAttribute('aria-selected', String(b.dataset.scope === scope))
    if (this.adjust) {
      const name = this.host.profiles().find(p => p.id === this.adjust!.itemId)?.name ?? ''
      const x = button('ch-chip-x', 'Voltar sem ajustar (Esc)'); x.tabIndex = -1; x.append(iconEl('x'))
      this.chip.hidden = false
      this.chip.classList.remove('auto'); this.chip.classList.add('cmd')
      this.chip.replaceChildren(iconEl('sliders-horizontal'), el('span', 'lb', `${name} · só desta vez`), x)
      this.chip.title = 'A linha de comando no campo vale só para esta abertura; o perfil continua como está'
      this.teach.hidden = true
      return
    }
    this.chip.classList.remove('cmd')
    const chip = chipOf(scope)
    this.chip.hidden = !chip
    this.chip.classList.remove('auto')
    this.element.classList.toggle('typed', !!chip)
    if (chip) {
      const x = button('ch-chip-x', 'Tirar o tipo (Backspace)'); x.tabIndex = -1; x.append(iconEl('x'))
      this.chip.replaceChildren(el('span', 'gl', chip.prefix), el('span', 'lb', chip.label), x)
      this.chip.title = `${chip.label} · prefixo ${chip.prefix}`
    }
    const text = teachText(this.type)
    this.teach.hidden = !text
    if (text) {
      const t = this.type.teach ? this.types.find(c => c.scope === this.type.teach) : undefined
      this.teach.replaceChildren(iconEl('info'), el('span', undefined, 'Sem o mouse: digite ', kbd(t?.prefix ?? ''), ' no campo vazio e chega em ', el('b', undefined, labelOf(this.type.teach!)), '.'))
      this.teach.title = text
    } else this.teach.replaceChildren()
  }

  /** A recognized text: a dashed chip in the field (only with no type chosen) and its type dashed on the rail. */
  private paintDetected(d: Detected | undefined): void {
    const scope = this.type.scope
    const target = d ? scopeOfDetected(d) : undefined
    for (const b of this.rail.querySelectorAll<HTMLElement>('.ch-rt')) b.classList.toggle('det', target !== undefined && b.dataset.scope === target && scope !== target)
    if (chipOf(scope) || this.adjust) return
    const text = detectedChip(d, scope)
    this.chip.hidden = !text
    this.chip.classList.toggle('auto', !!text)
    if (text) { this.chip.replaceChildren(el('span', 'lb', text)); this.chip.title = 'Reconhecido no campo: o tipo foi entendido sozinho' }
  }

  private toggleCheat(): void {
    this.closeSignIn()
    this.cheatOpen = !this.cheatOpen
    this.render()
    this.query.focus()
  }

  // ---------- "Abrir com ajuste" (chooser-adjust.ts) ----------

  /** The highlighted row is a profile whose line can be edited. */
  private canAdjust(): boolean {
    const cur = this.highlighted()
    const p = cur?.kind === 'profile' ? this.host.profiles().find(x => x.id === cur.id) : undefined
    return !!p && isAdjustable(p) && !this.busy
  }

  /** The highlighted profile's line goes into the field as an editable chip "só desta vez"; the card shows below. */
  private openAdjust(): void {
    const cur = this.highlighted()
    const p = cur?.kind === 'profile' ? this.host.profiles().find(x => x.id === cur.id) : undefined
    const line = p ? commandLineOf(p) : undefined
    if (!cur || !p || line === undefined || this.busy) return
    this.cheatOpen = false
    this.closeRecents()
    this.adjust = { itemId: cur.id, text: line, save: false, name: adjustedName(p) }
    this.state.highlight = cur.id
    this.query.value = line
    this.query.placeholder = 'a linha de comando desta abertura'
    this.query.setAttribute('aria-label', 'Linha de comando, só desta vez')
    this.element.classList.add('adjusting')
    this.paintType()
    this.render()
    this.query.focus()
    this.query.setSelectionRange(line.length, line.length)
  }

  /** Back from the edit: the search as it was; the profile untouched (nothing was saved). */
  private closeAdjust(): void {
    if (!this.adjust) return
    this.leaveAdjust()
    this.setError(undefined)
    this.paintType()
    this.render()
    this.query.focus()
  }

  /** The edit's state off (no paint): the field back to the search. */
  private leaveAdjust(): void {
    if (!this.adjust) return
    this.adjust = undefined
    this.adjustRun = undefined
    this.query.value = this.state.query
    this.query.placeholder = PLACEHOLDER
    this.query.setAttribute('aria-label', 'O que abrir')
    this.element.classList.remove('adjusting')
  }

  /** What Enter opens while adjusting: the edited args for this tab only, or the new profile to save first. */
  private adjustedChoice(p: Profile): AdjustedChoice | { error: string } {
    const a = this.adjust!
    const launch = adjustedLaunch(p, a.text)
    if ('error' in launch) return launch
    if (!a.save) return { args: launch.args }
    const input = adjustedProfileInput(p, a.text, a.name)
    return 'error' in input ? input : { args: launch.args, save: input }
  }

  /** The card under the field: the line as it will run, the folder, and "Salvar como perfil novo". */
  private adjustCard(p: Profile): HTMLElement {
    const a = this.adjust!
    this.adjustRun = el('div', 'ch-adj-run', `$ ${a.text}`)
    const folder = el('div', 'ch-adj-folder', iconEl('folder'), el('span', undefined, 'Pasta: ', el('b', undefined, this.effective().folder || '(escolha no campo Pasta)')))
    const save = el('input'); save.type = 'checkbox'; save.checked = a.save
    const name = el('input', 'ch-adj-name'); name.type = 'text'; name.value = a.name; name.spellcheck = false; name.setAttribute('aria-label', 'Nome do perfil novo')
    const nameRow = el('label', 'ch-adj-namerow', el('span', undefined, 'Nome'), name); nameRow.hidden = !a.save
    save.addEventListener('change', () => { a.save = save.checked; nameRow.hidden = !a.save; this.paintGo(); if (a.save) { name.focus(); name.select() } })
    name.addEventListener('input', () => { a.name = name.value })
    const card = el('div', 'ch-adj-card',
      el('h5', undefined, iconEl('sliders-horizontal'), 'Esta abertura, com outra linha de comando'),
      this.adjustRun,
      el('p', undefined, `só desta vez · o perfil “${p.name}” continua como está`),
      folder,
      el('label', 'ch-adj-save', save, el('span', undefined, 'Salvar como perfil novo e abrir por ele')),
      nameRow)
    return card
  }

  // ---------- the person's agents (your-agents.ts) ----------

  private openSignIn(): void {
    const account = this.host.account
    if (!account || this.signIn || this.disposed) return
    this.closeSignIn()
    this.cheatOpen = false
    this.closeRecents()
    // What was typed to find the row did its job: left there, it would hide the agents that come.
    this.state.query = ''
    this.query.value = ''
    this.signIn = new SignInPanel(account, {
      close: signedIn => {
        // Confirmed in the browser while the person is in another pane: the keyboard stays there.
        const held = this.main.contains(document.activeElement)
        this.closeSignIn(signedIn)
        if (held) this.query.focus()
      },
    })
    this.showInPlace(this.signIn)
  }

  /** A panel in the list's place; the bottom band has nothing to open meanwhile. */
  private showInPlace(panel: SignInPanel | WorkPanel): void {
    this.list.hidden = true
    this.main.append(panel.element)
    this.element.classList.add('signing')
  }

  /** Back to the list from the panel in its place; a sign-in itself goes on, the question about Claude Code is dropped. */
  private closeSignIn(signedIn = false): void {
    const panel = this.signIn ?? this.work
    if (!panel) return
    panel.element.remove()
    this.signIn = undefined
    this.work = undefined
    this.list.hidden = false
    this.element.classList.remove('signing')
    if (signedIn) this.cameIn = { highlight: this.state.highlight }
    this.render()
  }

  private accountChanged(): void {
    if (this.disposed) return
    this.signIn?.update()
    if (this.busy) return // drawn when it ends (setBusy)
    // A button of the group that goes away with the old rows gives the keyboard back to the search.
    const held = this.list.contains(document.activeElement)
    this.render()
    if (held) this.query.focus()
  }

  private async accountAct(what: 'sign-in' | 'retry'): Promise<void> {
    const account = this.host.account
    if (!account) return
    if (what === 'retry') { await account.retry(); return }
    this.setError(undefined)
    this.setBusy(true)
    const ready = await account.ready()
    if (this.disposed) return
    this.setBusy(false)
    if (!ready) { this.render(); return }
    this.openSignIn()
    this.signIn?.focus()
  }

  /** Working with Claude Code: the person's yes for this session, or what is missing on this machine. Only the yes opens. */
  private async askToWork(item: ChooserItem, choice: Choice, cwd: string): Promise<void> {
    const account = this.host.account
    if (!account) return
    this.setError(undefined)
    this.setBusy(true)
    const here = await account.claudeHere()
    if (this.disposed) return
    this.setBusy(false)
    this.cheatOpen = false
    this.closeRecents()
    const back = (): void => { this.closeSignIn(); this.query.focus() }
    this.work = new WorkPanel(item.name, here, {
      close: back,
      install: () => account.openClaudeInstall(),
      allow: () => { back(); void this.openChoice({ ...choice, allowed: true } as Choice, cwd) },
    })
    this.showInPlace(this.work)
    this.work.focus()
  }

  /** The foot of the group: the organization, and the ways out of it. */
  private accountFoot(host: string): HTMLElement {
    const account = this.host.account!
    const act = (text: string, run: () => void): HTMLElement => { const b = button('lnk'); b.append(text); b.addEventListener('click', run); return b }
    const org = el('span', 'org', host); org.title = host
    return el('div', 'ch-acct-foot', org,
      act('Trocar de conta', () => { void account.signOut().then(out => { if (out && !this.disposed) void this.accountAct('sign-in') }) }),
      act('Sair', () => { void account.signOut() }))
  }

  /** "Deixar vazia": the host keeps the place as an empty tab; nothing is opened. */
  private keepEmpty(): void {
    if (!this.opts.onKeepEmpty || this.busy || this.disposed) return
    this.opts.onKeepEmpty(effectiveFolder(undefined, this.state.folder, this.state.touched).folder.trim(),this.opts.where ? this.state.where : undefined)
  }

  focus(): void {
    if (this.disposed) return
    const panel = this.signIn ?? this.work
    if (panel) { panel.focus(); return }
    this.query.focus()
    this.query.select()
  }

  /** What the person typed in the folder field; undefined once a folder is picked from a list, or before any typing. */
  folderEdit(): FolderEdit | undefined { return this.state.folderEdit }

  /** The folder field is a fixed one (read only): what was typed is not what would open. */
  folderLocked(): boolean { return !!this.fixedOption() }

  /**
   * Puts a typed folder in the field (a draft given back, a text typed in the popup), or forgets that one was typed (undefined,
   * the folder itself stays). It shows the text, keeps it as the person's (`touched`) and moves nothing else: no focus, no
   * search, no item, no destination.
   */
  setFolderEdit(edit: { text: string; base: string } | undefined): void {
    if (this.disposed) return
    if (!edit) { this.state.folderEdit = undefined; return }
    this.state.folderEdit = { ...edit, rev: ++editRevs }
    this.state.folder = edit.text
    this.state.touched = true
    if (!this.fixedOption()) this.folderInput.value = edit.text
    this.paintFolder()
  }

  setBusy(busy: boolean): void {
    this.busy = busy
    this.element.classList.toggle('busy', busy)
    this.list.toggleAttribute('inert', busy)
    this.paintGo()
  }

  setError(message: string | undefined): void {
    this.errorText = message
    this.error.replaceChildren()
    if (message) this.error.append(iconEl('warning'), el('span', undefined, message))
    this.error.hidden = !message
    if (message && /pasta/i.test(message)) this.folderInput.focus()
  }

  // ---------- rendering ----------

  /** The whole list (the query or the profiles changed). */
  render(): void {
    const profiles = this.host.profiles()
    const scope = this.type.scope
    const soon = isSoon(scope)
    // A type nothing opens yet lists no items ("em breve"); the next steps give it its own items through the same scope.
    const query = this.state.query
    const account = scope === 'all' || scope === 'profile' ? this.host.account?.view() : undefined
    // Searched, the person's agents rank with the rest; else they are a group of their own (withAccount).
    const found = query.trim() ? searchedItems(account?.items ?? [], query) : []
    const offered = [...chooserItems(profiles, { empty: !!this.opts.offerEmpty }), ...found, ...this.feed.read(this.host.sources?.() ?? [], query)]
    const all = soon ? [] : scopeItems(offered, scope, query)
    const recentIds = this.habits ? mergeProfiles(this.habits) : this.host.recentProfiles()
    // A path or an address in the field (pasted or typed) is offered first; in Navegador any single word is an address to try.
    const word = query.trim()
    const detected: Detected | undefined = detectPaste(query) ?? (scope === 'web' && word && !/\s/.test(word) ? { type: 'web', url: word } : undefined)
    this.paintDetected(detected)
    // A type with things that already exist puts creating first and them last; "Tudo" and Perfis keep their own groups.
    const type = typeOf(scope)
    const plain = type?.existing ? typeRows(all, query, { label: type.existing, icon: type.icon }, type.prefix) : chooserRows(all, query, recentIds)
    const listed = account && !query.trim() ? withAccount(plain, account) : plain
    const rows = withDetectedRow(listed, soon ? undefined : detectedItem(detected, scope))
    this.rows = digitsAreText(scope) ? withoutDigits(rows) : rows
    this.items = rowItems(this.rows)
    this.list.dataset.scope = scope
    if (!this.state.highlight && !this.state.query) {
      // The initial highlight: the last used (first row) when there is history, else the Claude default.
      const recent = this.habits ? suggestProfile({ habits: this.habits, profiles }) : this.host.recentProfiles()[0]
      this.state.highlight = (recent && this.items.some(i => i.id === recent) ? recent : undefined) ?? defaultOf(profiles, 'claude')?.id
      this.autoPick = this.state.highlight
    }
    const first = this.cameIn && this.items.find(i => i.kind === ACCOUNT_KIND)
    if (first) {
      if (this.state.highlight === this.cameIn!.highlight) this.state.highlight = first.id
      this.cameIn = undefined
    }
    this.list.replaceChildren()
    if (this.cheatOpen) { this.list.append(this.cheatSheet()); this.paintHighlight(); return }
    const adjusted = this.adjust ? profiles.find(p => p.id === this.adjust!.itemId) : undefined
    if (this.adjust && !adjusted) this.leaveAdjust()
    if (adjusted) { this.list.append(this.adjustCard(adjusted)); this.paintHighlight(); return }
    if (soon) {
      this.list.append(el('div', 'ch-empty ch-soon', el('b', undefined, labelOf(scope)), ': ', SOON_TEXT, '.'))
    } else if (this.items.length === 0 && scope !== 'all' && scope !== 'profile' && !query) {
      this.list.append(el('div', 'ch-empty', 'Nada em ', el('b', undefined, labelOf(scope)), ' agora.'))
    } else if (this.items.length === 0) {
      const empty = el('div', 'ch-empty')
      if (profiles.length) empty.append('Nada com “', el('b', undefined, this.state.query), '”. Tente ', el('i', undefined, 'claude'), ', ', el('i', undefined, 'soul'), ', ', el('i', undefined, 'bash'), ', ', el('i', undefined, 'nota'), '…', el('br'))
      else empty.append('Nenhum perfil cadastrado: só as notas por enquanto.', el('br'))
      const manage = button('lnk ch-manage'); manage.append(iconEl('sliders-horizontal'), profiles.length ? 'Gerenciar perfis…' : 'Criar perfil…')
      empty.append(manage)
      this.list.append(empty)
    }
    const byId = new Map(profiles.map(p => [p.id, p]))
    const accountEnd = this.rows.findLastIndex(r => (r.kind === 'sep' ? r.id : r.item.kind) === ACCOUNT_KIND)
    this.rows.forEach((r, i) => {
      if (r.kind === 'sep') this.list.append(el('div', `ch-sep${r.recent ? ' rec' : ''}`, iconEl(r.icon), r.label))
      else {
        const p = r.item.kind === 'profile' ? byId.get(r.item.id) : undefined
        this.list.append(this.renderItem(r, !!p && isAdjustable(p)))
      }
      if (i !== accountEnd || !account) return
      for (const text of account.notes) { const n = el('div', 'ch-acct-note', text); n.setAttribute('role', 'status'); this.list.append(n) }
      if (account.foot && !query.trim()) this.list.append(this.accountFoot(account.foot.host))
    })
    this.paintHighlight()
  }

  private renderItem(r: Extract<ChooserRow, { kind: 'item' }>, adjustable = false): HTMLElement {
    const it = r.item
    const row = el('div', `ch-item${it.unsafe ? ' unsafe' : ''}`)
    row.setAttribute('role', 'option'); row.dataset.id = it.id; row.dataset.group = it.group; row.dataset.kind = it.kind
    const name = el('span', 'ch-name')
    const label = el('span')
    for (const run of highlightRuns(it.name, r.positions)) label.append(run.hit ? el('b', undefined, run.text) : run.text)
    name.append(label)
    if (it.default) { const d = el('span', 'selo', 'padrão'); d.title = `Pré-selecionado para ${it.group === 'claude' ? 'Claude' : it.group}`; name.append(d) }
    if (r.recent && this.state.query) name.append(el('span', 'selo rec', 'recente'))
    const hint = el('span', `ch-hint${it.hintNone ? ' none' : ''}`, it.hint); hint.title = it.hint
    const icon = it.initial ? el('span', 'ch-i ch-av', it.initial) : el('span', 'ch-i', iconEl(it.icon))
    if (it.initial) icon.setAttribute('aria-hidden', 'true')
    row.append(icon, el('span', 'ch-t', name, hint))
    if (it.act?.button) { const b = button('btn ch-act'); b.tabIndex = -1; b.append(it.act.verb); row.append(b) }
    if (it.unsafe) { const u = el('span', 'ch-unsafe', iconEl('shield-warning'), UNSAFE_LABEL); u.title = UNSAFE_TOOLTIP; row.append(u) }
    if (it.detected) row.classList.add('det')
    if (it.seal) name.append(el('span', 'selo', it.seal))
    if (it.badge) { const b = el('span', 'selo badge', it.badge); b.title = it.badge; name.append(b) }
    if (it.tag) { const t = el('span', 'ch-vtag', it.tag); t.title = `Abre em: ${it.tag}`; row.append(t) }
    if (adjustable) { const b = button('ib ch-adj-btn', 'Abrir com ajuste: a linha de comando no campo, só desta vez (Tab)'); b.tabIndex = -1; b.append(iconEl('sliders-horizontal')); row.append(b) }
    if (r.n !== undefined) { const k = kbd(String(r.n)); k.classList.add('num'); row.append(k) }
    return row
  }

  /** The cheat sheet ("?"): the types with their prefixes (a click picks one) and the keys. Only keys that work today. */
  private cheatSheet(): HTMLElement {
    const line = (keys: (Node | string)[], text: string): HTMLElement => el('div', 'ch-cheat-k', el('span', 'kk', ...keys), el('span', undefined, text))
    const types = el('div', 'ch-cheat-g')
    for (const t of this.types) {
      const b = button('ch-cheat-type'); b.dataset.scope = t.scope
      b.append(kbd(t.prefix), iconEl(t.icon), el('span', undefined, t.label))
      types.append(b)
    }
    const keys = el('div', 'ch-cheat-l',
      line([kbd('Enter')], 'abre'),
      line([kbd('Tab'), ' ou ', kbd('⇧'), kbd('↵')], 'abre com ajuste: a linha de comando fica no campo, só desta vez'),
      ...(this.opts.onKeepEmpty ? [line([kbd('Ctrl'), kbd('↵')], 'deixa a guia vazia')] : []),
      line([kbd('Esc')], 'volta um passo (cola, busca, tipo) e, no fim, cancela'),
      line([kbd('1'), '–', kbd('9')], 'marca a linha'),
      ...(this.host.account ? [line([kbd('←'), kbd('→')], 'num dos seus agentes: conversar ou trabalhar com o Claude Code')] : []),
      line([kbd('Ctrl'), kbd('↑'), kbd('↓')], 'troca o tipo'),
      line([kbd('⌫')], 'no campo vazio, tira o tipo'),
      line(['colar'], 'caminho ou endereço: o tipo é entendido sozinho'),
    )
    return el('div', 'ch-cheat',
      el('div', 'ch-cheat-h', el('b', undefined, 'A cola'), el('span', undefined, '? ou Esc fecha')),
      el('p', 'ch-cheat-t', 'Tipo: digite o prefixo no campo vazio, ou clique na barra. É a mesma escolha, dos dois lados.'),
      types, keys)
  }

  /** The highlight moved: classes, the folder, the button; the list is not rebuilt. */
  private paintHighlight(): void {
    const cur = this.highlighted()
    if (!cur?.ways?.some(w => w.id === this.state.way)) this.state.way = undefined
    for (const row of this.list.querySelectorAll<HTMLElement>('.ch-item')) {
      const on = row.dataset.id === cur?.id
      row.classList.toggle('hl', on)
      row.setAttribute('aria-selected', String(on))
      const way = this.paintWays(row, on ? cur : undefined)
      if (on) { row.scrollIntoView({ block: 'nearest' }); row.id ||= `ch-opt-${cur!.id.replace(/[^\w-]/g, '_')}`; this.query.setAttribute('aria-activedescendant', (way ?? row).id) }
    }
    if (!cur) this.query.removeAttribute('aria-activedescendant')
    this.paintFolder()
    this.paintGo()
    this.paintWhere()
    this.keepSelectedInView()
  }

  /**
   * The ways of the highlighted row (`item`), as buttons under its name, and none on the others. For a screen reader the row
   * is then the group of its ways, and the one in use, given back, is the active option.
   */
  private paintWays(row: HTMLElement, item: ChooserItem | undefined): HTMLElement | undefined {
    let box = row.querySelector<HTMLElement>('.ch-ways')
    if (!item?.ways) {
      if (box) { box.remove(); row.setAttribute('role', 'option'); row.removeAttribute('aria-label') }
      return undefined
    }
    if (!box) {
      box = el('span', 'ch-ways')
      for (const w of item.ways) {
        const b = button('btn ch-act ch-way'); b.tabIndex = -1; b.append(w.label)
        b.dataset.way = w.id; b.id = `ch-way-${w.id.replace(/[^\w-]/g, '_')}`
        b.setAttribute('role', 'option'); b.setAttribute('aria-label', w.full)
        box.append(b)
      }
      row.append(box)
    }
    row.setAttribute('role', 'group'); row.setAttribute('aria-label', item.name); row.removeAttribute('aria-selected')
    const now = wayOf(item, this.state.way)
    const at = item.ways.findIndex(w => w === now)
    let used: HTMLElement | undefined
    box.querySelectorAll<HTMLElement>('.ch-way').forEach((b, i) => {
      const on = i === at
      b.classList.toggle('on', on)
      b.setAttribute('aria-selected', String(on))
      b.querySelector('kbd')?.remove()
      // The key that reaches the neighbour of the way in use.
      if (Math.abs(i - at) === 1) { const k = kbd(i > at ? '→' : '←'); k.setAttribute('aria-hidden', 'true'); b.append(k) }
      if (on) used = b
    })
    return used
  }

  /** ←/→ on a row with ways: the neighbour is the one in use; false when there is none that way. */
  private moveWay(step: number): boolean {
    const cur = this.highlighted()
    const now = wayOf(cur, this.state.way)
    const next = now && cur!.ways![cur!.ways!.indexOf(now) + step]
    if (!next) return false
    this.state.way = next.id
    this.paintHighlight()
    return true
  }

  /** The bottom band can change height ("Salvar em", a warning): once laid out, the selected row is scrolled back into view. */
  private keepSelectedInView(): void {
    requestAnimationFrame(() => { if (!this.disposed) this.list.querySelector<HTMLElement>('.ch-item.hl')?.scrollIntoView({ block: 'nearest' }) })
  }

  private paintFolder(): void {
    if (!this.fixedOption()) {
      if (document.activeElement !== this.folderInput) this.folderInput.value = this.effective().folder
      this.folderInput.title = this.effective().folder
    }
    this.paintFolderTag()
    this.paintDest()
    this.showTail()
  }

  /** A folder longer than the field shows its end (the folder's own name), not its start; while the field is being edited the caret decides. */
  private showTail(): void {
    if (document.activeElement === this.folderInput) return
    this.folderInput.scrollLeft = this.folderInput.scrollWidth
  }

  private paintFolderTag(): void {
    this.folderTag.hidden = !this.effective().fromProfile || !!this.fixedOption()
  }

  // ---------- the destination (items with destinations only) ----------

  private destProvider(): { kind: string; provider: ChooserDestinations } | undefined {
    const cur = this.highlighted()
    const provider = cur && cur.kind !== 'profile' ? this.host.destinations?.(cur.kind) : undefined
    return cur && provider ? { kind: cur.kind, provider } : undefined
  }

  /** The option in use for the highlighted item; undefined for an item without destinations. */
  private currentOption(): ChooserDestinationOption | undefined {
    const p = this.destProvider()
    if (!p) return undefined
    const id = this.destByKind.get(p.kind)?.id
    return p.provider.options.find(o => o.id === id) ?? p.provider.options[0]
  }

  private currentDest(): ChooserDestination | undefined { return this.currentOption()?.id }

  /** The option in use when it is `fixed` (the field read only, the folder button configures). */
  private fixedOption(): ChooserDestinationOption | undefined {
    const o = this.currentOption()
    return o?.folder === 'fixed' ? o : undefined
  }

  private paintDest(): void {
    const p = this.destProvider()
    this.dest.hidden = !p
    if (p && !this.destByKind.has(p.kind) && !this.destLoading.has(p.kind)) {
      this.destLoading.add(p.kind)
      const deskId = typeof this.opts.deskId === 'function' ? this.opts.deskId() : this.opts.deskId
      void p.provider.initial(deskId !== undefined ? { deskId } : undefined).then(r => {
        this.destLoading.delete(p.kind)
        if (this.disposed || this.destByKind.has(p.kind)) return
        this.destByKind.set(p.kind, { id: r.id, ...(r.warning ? { warning: r.warning } : {}) })
        // A remembered folder (the last "Outro") is a folder the person chose: kept as is.
        if (r.folder && !this.state.touched) { this.state.folder = r.folder; this.state.touched = true }
        this.paintFolder()
      }, () => { this.destLoading.delete(p.kind) })
    }
    const opt = this.currentOption()
    const fixed = opt?.folder === 'fixed' ? opt : undefined
    // The folder field: read only with the fixed folder, or the person's field as always.
    this.folderInput.readOnly = !!fixed
    this.folderInput.closest('.ch-folder')?.classList.toggle('ro', !!fixed)
    this.recentsBtn.hidden = !!fixed
    this.browseBtn.replaceChildren(iconEl(fixed ? 'gear-six' : 'folder-open'))
    const browseTitle = fixed ? fixed.configureTitle ?? 'Configurar' : 'Procurar…'
    this.browseBtn.title = browseTitle; this.browseBtn.setAttribute('aria-label', browseTitle)
    if (fixed && p) {
      const known = this.fixedFolders.get(fixed.id)
      this.folderInput.value = known ?? ''
      this.folderInput.title = known ?? ''
      if (known === undefined) void p.provider.fixedFolder(fixed.id).then(f => { if (this.disposed) return; this.fixedFolders.set(fixed.id, f); if (this.fixedOption()?.id === fixed.id) { this.folderInput.value = f; this.folderInput.title = f } })
    } else if (this.folderInput.readOnly === false && document.activeElement !== this.folderInput) {
      this.folderInput.value = this.effective().folder
    }
    this.paintSuffix()
    if (!p || !opt) return
    const active = document.activeElement as HTMLElement | null
    const focused = active?.classList.contains('ch-dest-chip') ? active.dataset.dest : undefined
    this.destChips.replaceChildren()
    for (const o of p.provider.options) {
      const on = o.id === opt.id
      const b = button('ch-dest-chip'); b.dataset.dest = o.id; b.textContent = o.label
      b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on)); b.classList.toggle('on', on); b.tabIndex = on ? 0 : -1
      if (o.title) b.title = o.title
      this.destChips.append(b)
    }
    if (focused) this.destChips.querySelector<HTMLElement>(`[data-dest="${CSS.escape(focused)}"]`)?.focus()
    const warning = this.destByKind.get(p.kind)?.warning
    this.destNote.hidden = !warning
    this.destNote.replaceChildren(...(warning ? [iconEl('warning'), el('span', undefined, warning)] : []))
    this.destNote.title = warning ?? ''
    this.keepSelectedInView()
  }

  /** The grey folders after the typed text (an `edit` option's suffix), in the separator the person types. */
  private paintSuffix(): void {
    const opt = this.currentOption()
    const text = opt?.folder === 'edit' && opt.suffix ? folderSuffix(this.folderInput.value, opt.suffix) : ''
    this.folderSfx.textContent = text
    this.folderSfx.hidden = !text
    this.folderInput.closest('.ch-path')?.classList.toggle('has-sfx', !!text)
  }

  private setDest(id: ChooserDestination): void {
    const p = this.destProvider()
    if (!p) return
    this.destByKind.set(p.kind, { id })
    this.closeRecents()
    this.paintFolder()
  }

  /** Left/right on a destination chip: the neighbour becomes the destination (a radio group). */
  private moveDest(step: number): void {
    const chips = [...this.destChips.querySelectorAll<HTMLElement>('.ch-dest-chip')]
    const i = chips.findIndex(c => c === document.activeElement)
    const next = chips[(i + step + chips.length) % chips.length]
    if (!next) return
    this.setDest(next.dataset.dest!)
    this.destChips.querySelector<HTMLElement>(`[data-dest="${CSS.escape(next.dataset.dest!)}"]`)?.focus()
  }

  private paintGo(): void {
    const row = this.highlighted()
    const cur = row && inWay(row, this.state.way)
    const label = openLabel(cur, this.busy)
    this.go.classList.toggle('warnb', !!cur?.unsafe)
    this.go.disabled = this.busy || !cur
    this.goIcon.replaceChildren()
    if (this.busy) this.goIcon.append(el('span', 'spin'))
    else if (cur?.unsafe) this.goIcon.append(iconEl('shield-warning'))
    const adjusting = !!this.adjust && cur?.id === this.adjust.itemId
    this.goVerb.textContent = adjusting ? (this.busy ? 'Abrindo…' : this.adjust!.save ? 'Salvar e abrir' : 'Abrir com ajuste') : label.verb
    this.goName.textContent = adjusting ? '' : label.name
    this.goKbd.hidden = this.busy
    this.go.title = cur ? `${label.verb} ${label.name}` : ''
  }

  private paintWhere(): void {
    if (!this.whereSum || !this.placements || !this.opts.where) return
    const w = this.state.where
    const ref = this.opts.where.refName
    const text = w.placement === 'within' ? `como aba, ao lado de ${ref}`
      : w.level === 'pane' ? `${PLACEMENT_LABEL[w.placement]} de ${ref}`
      : w.level === 'frame' ? `na borda do quadro, ${PLACEMENT_LABEL[w.placement]}`
      : `num quadro novo, ${PLACEMENT_LABEL[w.placement]} da mesa`
    const caret = iconEl('caret-down'); caret.classList.add('car')
    this.whereSum.replaceChildren(iconEl(PLACEMENT_ICON[w.placement]), el('span', 'w', text), caret)
    this.whereSum.setAttribute('aria-expanded', String(this.whereOpen))
    this.whereSum.title = this.whereOpen ? 'Recolher as posições' : 'Escolher outra posição'
    this.placements.hidden = !this.whereOpen
    if (!this.whereOpen) return
    this.placements.replaceChildren()
    for (const level of LEVELS) {
      const group = el('div', 'placement-group'); group.dataset.level = level
      const head = el('span', 'placement-level', LEVEL_LABEL[level]); head.title = LEVEL_HINT[level]
      group.append(head)
      for (const t of TARGETS.filter(t => t.level === level)) {
        const chip = button('placement'); chip.dataset.level = level; chip.dataset.placement = t.placement
        chip.classList.toggle('on', targetKey(t) === targetKey(w)); chip.setAttribute('aria-pressed', String(targetKey(t) === targetKey(w)))
        chip.append(iconEl(PLACEMENT_ICON[t.placement]), PLACEMENT_LABEL[t.placement])
        group.append(chip)
      }
      group.append(el('span', 'placement-hint', LEVEL_HINT[level]))
      this.placements.append(group)
    }
  }

  // ---------- the folder list ----------

  private openRecents(filter: string): void {
    const folders = filterFolders(this.recentFolders, filter)
    // Typing a folder nothing recent resembles: no list in the way (the ▾ still opens the full list, or says there is none).
    if (folders.length === 0 && filter) { this.closeRecents(); return }
    this.recentsList.replaceChildren(el('li', 'hd', 'Pastas recentes'))
    if (folders.length === 0) this.recentsList.append(el('li', 'hd none', 'nenhuma pasta recente'))
    folders.forEach((f, i) => {
      const li = el('li', i === 0 ? 'hl' : '', iconEl('clock-counter-clockwise'), el('span', undefined, f)); li.dataset.folder = f; li.setAttribute('role', 'option'); li.title = f
      if (i === 0) li.append(el('span', 'pick', 'Enter'))
      this.recentsList.append(li)
    })
    this.recentsList.hidden = false
    this.recentsOpen = true
    this.recentsBtn.setAttribute('aria-expanded', 'true')
  }

  private closeRecents(): void {
    this.recentsList.hidden = true
    this.recentsOpen = false
    this.recentsBtn.setAttribute('aria-expanded', 'false')
  }

  private moveRecents(step: number): void {
    const lis = [...this.recentsList.querySelectorAll<HTMLElement>('li[data-folder]')]
    if (lis.length === 0) return
    let i = lis.findIndex(l => l.classList.contains('hl'))
    i = (i + step + lis.length) % lis.length
    lis.forEach((l, j) => l.classList.toggle('hl', j === i))
    lis[i]!.scrollIntoView({ block: 'nearest' })
  }

  private pickFolder(folder: string): void {
    this.state.folder = folder
    this.state.touched = true
    this.state.folderEdit = undefined // a folder chosen from a list is not typed text
    this.closeRecents()
    this.folderInput.value = folder
    this.paintFolder()
    this.query.focus()
  }

  private async browse(): Promise<void> {
    const picked = await this.host.pickFolder(this.effective().folder || undefined)
    if (picked && !this.disposed) this.pickFolder(picked)
  }

  private onFolderKey(ev: KeyboardEvent): void {
    switch (ev.key) {
      case 'Enter': {
        ev.preventDefault(); ev.stopPropagation()
        const hl = this.recentsList.querySelector<HTMLElement>('li.hl[data-folder]')
        if (this.recentsOpen && hl) { this.pickFolder(hl.dataset.folder!); return }
        this.closeRecents()
        void this.open(this.highlighted())
        return
      }
      case 'Escape':
        ev.preventDefault(); ev.stopPropagation()
        if (this.recentsOpen) { this.closeRecents(); return }
        this.query.focus()
        return
      case 'ArrowDown':
        ev.preventDefault(); ev.stopPropagation()
        if (this.fixedOption()) return
        if (this.recentsOpen) this.moveRecents(1); else this.openRecents(this.folderInput.value)
        return
      case 'ArrowUp':
        if (!this.recentsOpen) return
        ev.preventDefault(); ev.stopPropagation()
        this.moveRecents(-1)
        return
      case 'Tab':
        this.closeRecents()
        return
      default:
    }
  }

  // ---------- keys of the whole chooser ----------

  private move(step: number): void {
    const n = this.items.length
    if (n === 0) return
    const cur = this.highlighted()
    const i = cur ? this.items.indexOf(cur) : -1
    const next = Math.abs(step) === 1 ? (i + step + n) % n : Math.min(n - 1, Math.max(0, i + step))
    this.state.highlight = this.items[next]!.id
    this.paintHighlight()
  }

  private onKey(ev: KeyboardEvent): void {
    // "Deixar vazia" answers anywhere in the chooser, the folder field included.
    if (ev.key === 'Enter' && ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && this.opts.onKeepEmpty) { ev.preventDefault(); ev.stopPropagation(); this.keepEmpty(); return }
    if (ev.target === this.folderInput) return // its own keys (onFolderKey)
    const target = ev.target as HTMLElement
    // The sign-in, and the question about Claude Code, have their own field and buttons: here only Esc, which goes back to the list.
    if (this.signIn || this.work) {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.cancel(false) }
      return
    }
    // Adjusting: Enter (or Shift+Enter) opens with the edited line, Esc steps back; every other key is typing.
    if (this.adjust) {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.cancel(false); return }
      if (ev.key === 'Enter' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        if (target.closest('button') && !target.closest('.go')) return
        ev.preventDefault(); ev.stopPropagation()
        void this.open(this.highlighted())
      }
      return
    }
    // Tab or Shift+Enter on a profile row: its command line in the field, for this opening only.
    if (target === this.query && !ev.ctrlKey && !ev.altKey && !ev.metaKey && ((ev.key === 'Tab' && !ev.shiftKey) || (ev.key === 'Enter' && ev.shiftKey))) {
      if (this.canAdjust()) { ev.preventDefault(); ev.stopPropagation(); this.openAdjust(); return }
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); void this.open(this.highlighted()); return }
    }
    const inSearch = target === this.query || target === this.element || target === this.list
    // The type's keyboard doors: a prefix or "?" in the empty field, Backspace there, Ctrl+↑/↓.
    if (inSearch) {
      const t = typeKey(this.type, ev, this.query.value === '', this.types)
      if (t) {
        ev.preventDefault(); ev.stopPropagation()
        if ('cheat' in t) this.toggleCheat(); else this.applyType(t.set, 'key')
        return
      }
    }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return // the app's chords
    if (target.closest('.ch-dest-chips') && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { ev.preventDefault(); ev.stopPropagation(); this.moveDest(ev.key === 'ArrowLeft' ? -1 : 1); return }
    // On one of the person's agents, ←/→ choose how to open it; inside the typed text they are still the caret's.
    if (inSearch && !ev.shiftKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      const end = this.query.value.length
      if (this.query.selectionStart === end && this.query.selectionEnd === end && this.moveWay(ev.key === 'ArrowLeft' ? -1 : 1)) { ev.preventDefault(); ev.stopPropagation() }
      return
    }
    switch (ev.key) {
      case 'ArrowDown': ev.preventDefault(); ev.stopPropagation(); this.move(1); return
      case 'ArrowUp': ev.preventDefault(); ev.stopPropagation(); this.move(-1); return
      case 'PageDown': ev.preventDefault(); ev.stopPropagation(); this.move(PAGE); return
      case 'PageUp': ev.preventDefault(); ev.stopPropagation(); this.move(-PAGE); return
      case 'Enter':
        // The focused button takes it; a destination chip is already applied, so Enter there creates.
        if (target.closest('button') && !target.closest('.go') && !target.classList.contains('ch-dest-chip')) return
        ev.preventDefault(); ev.stopPropagation()
        void this.open(this.highlighted())
        return
      case 'Escape':
        ev.preventDefault(); ev.stopPropagation()
        this.cancel(false)
        return
      default:
    }
    if (inSearch && !digitsAreText(this.type.scope) && /^[1-9]$/.test(ev.key)) {
      const item = itemForDigit(this.rows, ev.key)
      if (item) { ev.preventDefault(); ev.stopPropagation(); this.state.highlight = item.id; this.state.way = undefined; this.paintHighlight() }
      return
    }
    // A letter typed anywhere in the chooser goes to the search.
    if (ev.key.length === 1 && target !== this.query && !target.closest('input')) this.query.focus()
  }

  /** The Esc ladder (or the Cancelar button, which skips it). */
  private cancel(direct: boolean): void {
    const layer = direct ? 'cancel' : escLayer({ query: this.state.query, recentsOpen: this.recentsOpen, cheat: this.cheatOpen, typed: this.type.scope !== 'all', adjust: !!this.adjust, signIn: !!(this.signIn ?? this.work) })
    if (layer === 'close-sign-in') { this.closeSignIn(); this.query.focus(); return }
    if (layer === 'close-adjust') { this.closeAdjust(); return }
    if (layer === 'close-cheat') { this.cheatOpen = false; this.render(); return }
    if (layer === 'clear') { this.state.query = ''; this.query.value = ''; this.state.highlight = undefined; this.render(); return }
    if (layer === 'close-recents') { this.closeRecents(); return }
    if (layer === 'clear-type') { this.applyType('all', 'key'); return }
    this.opts.onCancel()
  }

  // ---------- opening ----------

  private async open(item: ChooserItem | undefined): Promise<void> {
    if (this.busy || this.disposed) return
    // Enter right after typing: a source asked on a pause still has the rows of an older text. In a type, unless the
    // person picked a row that does not create, what opens is decided once the answers for this text are in.
    const scope = this.type.scope
    const picked = this.items.some(i => i.id === this.state.highlight) && item?.button?.verb !== 'create'
    const waiting = !picked && typeOf(scope)?.existing ? this.feed.flush((this.host.sources?.() ?? []).filter(e => e.scope === scope)) : undefined
    if (waiting) {
      this.setBusy(true)
      await waiting
      if (this.disposed) return
      this.setBusy(false)
      this.render()
      return this.open(this.highlighted())
    }
    if (!item) return
    item = inWay(item, this.state.way)
    const pick: AccountPick | undefined = accountPick(item.id)
    if (pick && !('agent' in pick)) { await this.accountAct(pick.do); return }
    let choice = accountChoice(item.id) ?? choiceOf(item.id, this.host.profiles())
    if (!choice) { this.setError('Escolha um perfil.'); return }
    if (this.adjust && choice.profile && item.id === this.adjust.itemId) {
      const adjusted = this.adjustedChoice(choice.profile)
      if ('error' in adjusted) { this.setError(adjusted.error); return }
      choice = { ...choice, adjusted }
    }
    const cwd = effectiveFolder(item, this.state.folder, this.state.touched).folder.trim()
    if ((choice.kind === 'profile' || choice.kind === ACCOUNT_KIND) && !cwd) { this.setError('Informe a pasta.'); return }
    // A source's row is found again with the text that produced it.
    if (!choice.profile && choice.kind.startsWith(SOURCE_PREFIX)) choice = { ...choice, query: this.state.query }
    if (pick?.do === 'code') { await this.askToWork(item, choice, cwd); return }
    await this.openChoice(choice, cwd)
  }

  private async openChoice(choice: Choice, cwd: string): Promise<void> {
    this.setError(undefined)
    this.setBusy(true)
    try {
      const error = await this.opts.onOpen(choice, cwd, this.opts.where ? this.state.where : undefined, this.currentDest())
      if (!this.disposed && error) this.setError(error)
    } finally {
      if (!this.disposed) this.setBusy(false)
    }
  }

  // ---------- tests ----------

  snapshot(): ChooserSnapshot {
    const eff = this.effective()
    return { ...this.snapshotState(), busy: this.busy, error: this.errorText, recentsOpen: this.recentsOpen, shown: this.rows.flatMap(r => (r.kind === 'item' ? [{ id: r.item.id, n: r.n }] : [])), effectiveFolder: eff.folder, fromProfile: eff.fromProfile, focused: this.element.contains(document.activeElement), teach: teachText(this.type), cheatOpen: this.cheatOpen, adjust: this.adjust ? { ...this.adjust } : undefined }
  }

  dispose(): void {
    this.disposed = true
    this.feed.dispose()
    this.stopAccount?.()
    this.folderResize.disconnect()
    this.element.remove()
  }
}
