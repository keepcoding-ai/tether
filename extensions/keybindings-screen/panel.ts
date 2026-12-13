// The "Atalhos de teclado" screen (docs/keybindings-preview.html, section B): a TAB of the active group, like VS
// Code's, so it stays open while the keys are tried in another pane. Every command of the registry, bound or not;
// search by name, id or key; "Gravar teclas" searches by the key pressed; double-click (Enter, Ctrl+K Ctrl+K)
// records a new key, chord of two allowed, with the conflict shown and RESOLVED on the act (the other command loses
// the key; ↺ gives it back) and the terminal's use of the key told; the chips Janela · Terminal · Nota are where the
// binding is the app's (Terminal off = the key passes to the program); ↺ per row and "Restaurar todos os padrões…".
// Fixed rows are shown, not edited: the editor's (Monaco), the native menu's, the pane's own clipboard keys.
// Everything the person changes becomes the smallest keybindings.json (keybindings-rules.ts) through the host.
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { PaneTabSpec } from '../../app/renderer/ext-api.ts'
import { chordHtml, escapeHtml } from '../../app/renderer/chord-pill.ts'
import { followActive } from '../../app/renderer/focus-follow.ts'
import { prefixIssue, type FixedBinding, type KbCommandInfo, type KeybindingsFileInfo } from '../../app/renderer/keybindings-rules.ts'
import { icon } from '../../app/renderer/icons.ts'
import type { PaneWork, PendingItem } from '../../app/renderer/pane-work.ts'
import { createSelect } from '../../app/renderer/select-button.ts'
import { bareKeyIssue, chordLabel, chordOfEvent, defaultWhere, isModifierOnly, keysLabel, PREFIX_COMMAND, resolvedDefaults, sameKeys, WHERE_ALL, WHERE_LABEL, type Chord, type Keybinding, type KeyTable, type Where } from '../../app/renderer/shortcuts.ts'
import { KEYBINDINGS_TITLE } from '../../app/shared/keybindings.ts'


export interface KeybindingsHost {
  commands(): KbCommandInfo[]
  table(): KeyTable
  /** The screen changed the table: the host writes the file and applies it (the screen re-renders on `refresh`). */
  apply(bindings: Keybinding[]): void
  resetAll(): void
  /** The file as main last read it: where it is, whether it failed to parse, the entries skipped. */
  fileState(): KeybindingsFileInfo
  /** "Abrir keybindings.json": in a note tab beside this one. */
  openFile(): void
  fixedBindings(): FixedBinding[]
  onTabMenu(id: string, ev: MouseEvent): void
}

type Filter = 'all' | 'bound' | 'unbound' | 'user' | 'conflict' | 'pass'

interface Row { c: KbCommandInfo; b: Keybinding | null; fixed?: FixedBinding; index: number }

const GROUP_ORDER = ['Painel', 'Quadro', 'Mesa', 'Gaveta', 'Nota', 'Editor', 'Aparência', 'App', 'Terminal']

/** What the terminal does with a key (bash / PSReadLine / Claude Code): told when the Terminal chip is on. */
const TERMINAL_USE: Record<string, string> = {
  'ctrl+a': 'início da linha (bash, Claude Code)', 'ctrl+b': 'volta um caractere (bash); tarefa de fundo (Claude Code)', 'ctrl+c': 'interrompe (^C)',
  'ctrl+d': 'fim de entrada / sai do shell', 'ctrl+e': 'fim da linha', 'ctrl+f': 'avança um caractere', 'ctrl+g': 'abre o prompt no editor externo (Claude Code)',
  'ctrl+h': 'apaga um caractere', 'ctrl+i': 'Tab', 'ctrl+j': 'nova linha (Claude Code) / Enter', 'ctrl+k': 'apaga até o fim da linha (bash, Claude Code)',
  'ctrl+l': 'limpa a tela', 'ctrl+m': 'Enter', 'ctrl+n': 'próximo comando do histórico (bash; a seta ↓ faz o mesmo)', 'ctrl+o': 'modo detalhado do Claude Code',
  'ctrl+p': 'comando anterior do histórico (bash; a seta ↑ faz o mesmo)', 'ctrl+q': 'retoma a saída (XON)', 'ctrl+r': 'busca no histórico (bash, PowerShell, Claude Code)',
  'ctrl+s': 'congela a saída (XOFF)', 'ctrl+t': 'lista de tarefas (Claude Code); troca caracteres (bash)', 'ctrl+u': 'apaga até o início da linha',
  'ctrl+v': 'colar / imagem da área de transferência (Claude Code)', 'ctrl+w': 'apaga a palavra anterior (bash, PowerShell, Claude Code)', 'ctrl+x': 'prefixo do bash',
  'ctrl+y': 'cola o último trecho apagado', 'ctrl+z': 'suspende o processo', 'ctrl+-': 'desfazer (bash)', 'ctrl+\\': 'SIGQUIT: mata o programa em primeiro plano (capturar protege)',
  'f2': 'alterna a visão de previsão do PSReadLine', 'f1': 'ajuda do comando no PSReadLine', 'ctrl+shift+←': 'seleciona a palavra anterior (PSReadLine)', 'ctrl+shift+→': 'seleciona a palavra seguinte (PSReadLine)',
  'alt+←': 'palavra anterior (bash)', 'alt+→': 'palavra seguinte (bash)',
}
function terminalUse(first: Chord): string | undefined {
  return TERMINAL_USE[chordLabel(first, false).toLowerCase()]
}

const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const sameWhere = (a: readonly Where[], b: readonly Where[]): boolean => a.length === b.length && a.every(w => b.includes(w))

/** The message of a dialog whose shortcut is not there any more (or is in doubt): nothing is written. */
const CHANGED = 'Este atalho mudou. Cancele e abra de novo.'
/** The message of a dialog the table did not take: the keys are still there. */
const FAILED = 'Não foi possível atribuir. Tente de novo.'

/** One shortcut as it is told apart in the table: by its keys and places, never by its position. */
interface Identity { keys: Chord[]; where: Where[] }

/**
 * The record dialog, as data: what the dialog draws and what a move carries. In memory only. The keys and places are never
 * put in an id, a label, a log or a message.
 */
interface Recording {
  command: string
  title: string
  mode: 'edit' | 'add'
  /** The shortcut an `edit` replaces; null for one that adds. */
  original: Identity | null
  chord: Chord[]
  where: Where[]
  /** The places she changed herself (not the ones filled in from the key). */
  whereTouched: boolean
  /** The places the dialog opened with. */
  initialWhere: Where[]
  /** Another number for every change: it is what the pending item's id carries. */
  rev: number
  /** What the dialog said it would take the key from, when it was drawn (told apart by command, keys and places). */
  shown: string
  /** The table did not take it: the dialog stays, with a notice, until she changes something. */
  failed?: boolean
}

/** What `capture` hands over (a draft leaves the memory only once it is given back: it is never given back twice). */
class KeybindingsDraft {
  used = false
  readonly state: Omit<Recording, 'rev' | 'shown'>
  constructor(state: Omit<Recording, 'rev' | 'shown'>) { this.state = state }
}

const copyChords = (keys: readonly Chord[]): Chord[] => keys.map(k => ({ ...k }))

/** What a test reads of the screen. */
export interface KeybindingsSnapshot {
  id: string
  query: string
  recordSearch: boolean
  filter: Filter
  banner: string | undefined
  rows: { command: string; keys: string | null; where: Where[]; user: boolean; conflict: boolean; fixed?: string }[]
  selected: string | undefined
  dialog: { command: string; keys: string; where: Where[]; conflict: string; terminal: string; note: string } | undefined
  overrides: number
}

export class KeybindingsPanel implements IContentRenderer, PaneWork {
  readonly element: HTMLElement
  id = ''
  private api: DockviewPanelApi | undefined
  private readonly host: KeybindingsHost
  private readonly disposers: Array<{ dispose(): void }> = []
  private disposed = false
  // state
  private query = ''
  private filter: Filter = 'all'
  private readonly filterSel = createSelect({
    label: 'Filtro', className: 'kb-filter', value: 'all',
    rows: [
      { value: 'all', label: 'Todos' }, { value: 'bound', label: 'Com atalho' }, { value: 'unbound', label: 'Sem atalho' },
      { value: 'user', label: 'Alterados por você' }, { value: 'conflict', label: 'Em conflito' }, { value: 'pass', label: 'Que passam ao terminal' },
    ],
  })
  private recordSearch = false
  private recordKeys: Chord[] = []
  private recordAt = 0
  private selected = 0
  private visible: Row[] = []
  private defaults = resolvedDefaults()
  private veil: HTMLElement
  private list: HTMLElement
  private input: HTMLInputElement
  private live: HTMLElement
  private banner: HTMLElement
  private count: HTMLElement
  private foot: HTMLElement
  private toastEl: HTMLElement
  private toastTimer: ReturnType<typeof setTimeout> | undefined
  private dialogState: KeybindingsSnapshot['dialog']
  /** The record dialog, when it is the one open. */
  private rec: Recording | undefined
  /** The "Restaurar todos os padrões" question is the one open. */
  private confirming = false
  /** Numbers every change of a recording, across dialogs: an id is never used twice. */
  private revision = 0

  constructor(host: KeybindingsHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'kb-pane'
    this.element.dataset.keybindings = 'pane'
    this.element.innerHTML = `
      <div class="kb" tabindex="-1">
        <div class="kb-head">
          <div class="kb-row">
            <div class="kb-search">
              <span class="mag"></span>
              <input class="kb-q" placeholder="Buscar por nome, id ou tecla (ex.: mesa, ctrl+k, fechar)" autocomplete="off" spellcheck="false" aria-label="Buscar atalho">
              <div class="kb-live" tabindex="0" hidden></div>
              <button type="button" class="ib kb-clear" title="Limpar (Esc)" hidden></button>
              <button type="button" class="ib kb-rec" aria-pressed="false" title="Gravar teclas: tecle o atalho para buscar por ele (Alt+K)"></button>
            </div>
          </div>
          <div class="kb-banner err" hidden></div>
          <div class="kb-links"><span class="kb-count"></span><span class="sp"></span>
            <button type="button" class="lnk" data-act="open-json"></button>
            <button type="button" class="lnk" data-act="reset-all"></button>
          </div>
        </div>
        <div class="kb-list" tabindex="0" role="grid" aria-label="Atalhos"></div>
        <div class="kb-foot"><span><kbd>↑</kbd><kbd>↓</kbd> navega</span><span><kbd>Enter</kbd> grava</span><span class="hide-n"><kbd>Delete</kbd> tira o atalho</span><span class="hide-n"><kbd>Ctrl+K</kbd><kbd>Ctrl+K</kbd> grava</span><span class="sp"></span><span class="kb-foot-src"></span></div>
        <div class="kb-veil" hidden></div>
        <div class="kb-toast" hidden></div>
      </div>`
    const q = <T extends Element>(sel: string): T => this.element.querySelector<T>(sel)!
    q('.mag').replaceWith(icon('magnifying-glass', 'mag'))
    q('.kb-clear').append(icon('x'))
    q('.kb-rec').append(icon('keyboard'))
    q('[data-act="open-json"]').append(icon('note-pencil'), document.createTextNode('Abrir keybindings.json'))
    q('[data-act="reset-all"]').append(icon('arrow-counter-clockwise'), document.createTextNode('Restaurar todos os padrões…'))
    this.veil = q('.kb-veil'); this.list = q('.kb-list'); this.input = q('.kb-q'); this.live = q('.kb-live')
    this.banner = q('.kb-banner'); this.count = q('.kb-count'); this.foot = q('.kb-foot-src'); this.toastEl = q('.kb-toast')
    this.wire()
  }

  init(params: GroupPanelPartInitParameters): void {
    this.api = params.api
    this.id = params.api.id
    this.element.dataset.keybindingsId = this.id
    this.render()
    this.disposers.push(followActive(params.api, () => this.focus()))
  }

  focus(): void {
    if (this.disposed) return
    if (this.dialogOpen()) { this.focusDialog(); return }
    this.list.focus()
  }

  private dialogOpen(): boolean { return !this.veil.hidden }

  /** The open dialog gets the keyboard: the field of the keys, or the button of the question. */
  private focusDialog(): void {
    this.veil.querySelector<HTMLElement>('.cap, [data-x="ok"]')?.focus()
  }

  /** The table changed (the file, another screen, a reset): redraw, the open dialog too (its keys stay). */
  refresh(): void {
    if (this.disposed) return
    this.defaults = resolvedDefaults()
    this.render()
    this.paintRecord()
  }

  // ---------- data ----------

  private get table(): KeyTable { return this.host.table() }

  private isUser(id: string): boolean {
    const def = this.defaults.filter(b => b.command === id)
    const now = this.table.bindingsOf(id)
    return def.length !== now.length || !def.every(d => now.some(n => sameKeys(n.keys, d.keys) && sameWhere(n.where, d.where)))
  }

  private overridesCount(): number {
    const ids = new Set([...this.defaults.map(b => b.command), ...this.table.bindings.map(b => b.command), ...this.host.commands().map(c => c.id)])
    let n = 0
    for (const id of ids) if (this.isUser(id)) n++
    return n
  }

  private conflictOf(b: Keybinding | null, command: string): Keybinding[] {
    return b ? this.table.usersOf(b.keys, b.where, command) : []
  }

  private rows(): Row[] {
    const out: Row[] = []
    const commands = this.host.commands()
    const prefixInfo: KbCommandInfo = { id: PREFIX_COMMAND, title: 'Ctrl+K (prefixo dos atalhos de duas teclas)', group: 'App' }
    for (const c of [...commands, prefixInfo]) {
      const bs = this.table.bindingsOf(c.id)
      if (!bs.length) out.push({ c, b: null, index: -1 })
      bs.forEach((b, i) => out.push({ c, b, index: i }))
    }
    for (const f of this.host.fixedBindings()) {
      out.push({ c: { id: f.command, title: f.title, group: f.group }, b: f.keys ? { keys: f.keys, command: f.command, where: f.where, source: 'default' } : null, fixed: f, index: -1 })
    }
    const order = (g?: string): number => { const i = GROUP_ORDER.indexOf(g ?? ''); return i === -1 ? GROUP_ORDER.length : i }
    return out.map((r, i) => ({ r, i })).sort((a, b) => order(a.r.c.group) - order(b.r.c.group) || a.i - b.i).map(x => x.r)
  }

  private matches(r: Row): boolean {
    const conf = this.conflictOf(r.b, r.c.id)
    if (this.filter === 'bound' && !r.b) return false
    if (this.filter === 'unbound' && r.b) return false
    if (this.filter === 'user' && (r.fixed || !this.isUser(r.c.id))) return false
    if (this.filter === 'conflict' && !conf.length) return false
    if (this.filter === 'pass' && !(r.b && !r.b.where.includes('terminal') && !r.fixed)) return false
    if (this.recordSearch) {
      if (!this.recordKeys.length) return true
      if (!r.b) return false
      return this.recordKeys.length === 1 ? sameKeys([r.b.keys[0]!], this.recordKeys) : sameKeys(r.b.keys, this.recordKeys)
    }
    const nq = norm(this.query).trim()
    if (!nq) return true
    const hay = norm(`${r.c.title} ${r.c.id} ${r.b ? keysLabel(r.b.keys, false) : ''} ${r.fixed?.label ?? ''}`)
    return nq.split(/\s+/).every(w => hay.includes(w))
  }

  // ---------- rendering ----------

  private render(): void {
    if (this.disposed) return
    const all = this.rows()
    this.visible = all.filter(r => this.matches(r))
    const overrides = this.overridesCount()
    const file = this.host.fileState()
    this.count.innerHTML = `<b>${this.visible.length}</b> de ${all.length} atalhos · <b>${overrides}</b> alterado${overrides === 1 ? '' : 's'}`
    this.foot.textContent = overrides ? `keybindings.json · ${overrides}` : 'padrões'
    this.foot.title = file.path
    const problems = file.error ? [`<b>keybindings.json</b> tem um erro${file.error.line ? ` na linha ${file.error.line}` : ''}: ${escapeHtml(file.error.message)}. Os padrões valem até você corrigir.`] : file.warnings.map(w => `<b>keybindings.json</b>: ${escapeHtml(w)}`)
    this.banner.hidden = !problems.length
    this.banner.className = `kb-banner ${file.error ? 'err' : 'warn'}`
    if (problems.length) {
      this.banner.replaceChildren(icon('warning'))
      const s = document.createElement('span'); s.innerHTML = problems.join('<br>')
      const sp = document.createElement('span'); sp.className = 'sp'
      const b = document.createElement('button'); b.type = 'button'; b.className = 'lnk'; b.dataset.act = 'open-json'; b.textContent = 'Abrir o arquivo'
      b.addEventListener('click', () => this.host.openFile())
      this.banner.append(s, sp, b)
    }
    const words = this.recordSearch ? [] : norm(this.query).trim().split(/\s+/).filter(Boolean)
    if (!this.visible.length) {
      const what = this.recordSearch ? keysLabel(this.recordKeys) : this.query || 'esse filtro'
      this.list.innerHTML = `<div class="kb-empty">Nenhum atalho com <b>${escapeHtml(what)}</b>.<br>${this.recordSearch ? 'Tecle outra combinação ou desligue "Gravar teclas".' : 'Para achar pela tecla, ligue <b>Gravar teclas</b> e tecle o atalho.'}</div>`
      return
    }
    this.selected = Math.min(this.selected, this.visible.length - 1)
    let html = '<table class="kbt"><thead><tr><th>Comando</th><th>Atalho</th><th class="c-where">Onde vale</th><th class="c-src">Origem</th><th class="c-grp">Grupo</th><th></th></tr></thead><tbody>'
    let lastG: string | undefined
    this.visible.forEach((r, i) => {
      const g = r.c.group ?? 'Outros'
      if (g !== lastG && !this.query && !this.recordSearch) { html += `<tr class="sec"><td colspan="6">${escapeHtml(g)}</td></tr>`; lastG = g }
      const conf = this.conflictOf(r.b, r.c.id)
      const pre = r.b && !r.fixed ? prefixIssue(this.table.bindings, r.b.keys, r.b.where, r.c.id) : undefined
      const user = !r.fixed && this.isUser(r.c.id)
      const selos = (r.fixed ? ` <span class="selo editor">${r.fixed.source}</span>` : '') + (user ? ' <span class="selo user">você</span>' : '')
      const keyCell = r.b
        ? chordHtml(r.b.keys)
          + (conf.length ? `<span class="warn" title="Também em: ${escapeHtml(conf.map(x => this.titleOf(x.command)).join(', '))}">${icon('warning').outerHTML}</span>` : '')
          + (pre ? `<span class="warn" title="${pre.kind === 'is-prefix' ? 'É prefixo de atalhos de duas teclas: um atalho simples aqui fica à sombra deles' : 'A primeira tecla já é um atalho simples: ele passa a ficar à sombra deste chord'}">${icon('warning').outerHTML}</span>` : '')
        : r.fixed?.label ? `<span class="fixed-label">${escapeHtml(r.fixed.label)}</span>` : '<span class="none">sem atalho</span>'
      const where = r.b
        ? `<span class="sc">${WHERE_ALL.map(w => `<button type="button" data-w="${w}" aria-pressed="${r.b!.where.includes(w)}" class="${w === 'terminal' ? 'pass' : ''}" ${r.fixed ? 'disabled' : ''} title="${w === 'terminal' && !r.b!.where.includes(w) ? 'Desligado: a tecla passa ao programa do terminal' : WHERE_LABEL[w]}">${WHERE_LABEL[w]}</button>`).join('')}</span>`
        : '<span class="dim">—</span>'
      const src = r.fixed ? (r.fixed.source === 'editor' ? 'Monaco' : r.fixed.source === 'nativo' ? 'Menu nativo' : 'Painel') : user ? 'Você' : 'Padrão'
      const acts = r.fixed
        ? `<button type="button" class="ib" disabled title="Tecla fixa por ora (${escapeHtml(src)})">${icon('pencil-simple').outerHTML}</button>`
        : `<button type="button" class="ib" data-a="edit" title="Gravar atalho (Enter)">${icon('pencil-simple').outerHTML}</button><button type="button" class="ib" data-a="add" title="Adicionar outro atalho">${icon('plus').outerHTML}</button>${r.b ? `<button type="button" class="ib" data-a="remove" title="Tirar este atalho (Delete)">${icon('minus-circle').outerHTML}</button>` : ''}${user ? `<button type="button" class="ib always" data-a="reset" title="Voltar ao padrão">${icon('arrow-counter-clockwise').outerHTML}</button>` : ''}`
      html += `<tr class="r${i === this.selected ? ' sel' : ''}${conf.length ? ' conflict' : ''}" data-i="${i}" data-command="${escapeHtml(r.c.id)}" role="row"><td class="cmd"><div class="t"><span class="nm${r.c.danger ? ' danger' : ''}">${hl(r.c.title, words)}</span>${selos}</div><span class="id">${hl(r.c.id, words)}</span></td><td class="key">${keyCell}</td><td class="where">${where}</td><td class="src">${src}</td><td class="grp dim">${escapeHtml(g)}</td><td class="act">${acts}</td></tr>`
    })
    html += '</tbody></table>'
    this.list.innerHTML = html
    const selRow = this.list.querySelector('tr.sel')
    if (selRow && document.activeElement === this.list) selRow.scrollIntoView({ block: 'nearest' })
  }

  private titleOf(id: string): string {
    return this.host.commands().find(c => c.id === id)?.title ?? (id === PREFIX_COMMAND ? 'Ctrl+K (prefixo)' : id)
  }

  private select(i: number): void {
    this.selected = i
    this.list.querySelectorAll<HTMLElement>('tr.r').forEach(tr => tr.classList.toggle('sel', Number(tr.dataset.i) === i))
    this.list.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' })
  }

  private toast(html: string): void {
    this.toastEl.innerHTML = html
    this.toastEl.hidden = false
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => { this.toastEl.hidden = true }, 3400)
  }

  // ---------- wiring ----------

  private wire(): void {
    const el = this.element
    this.input.addEventListener('input', () => { this.query = this.input.value; this.selected = 0; el.querySelector<HTMLElement>('.kb-clear')!.hidden = !this.query; this.render() })
    this.input.addEventListener('keydown', ev => {
      if (this.dialogOpen()) return // the keys are the dialog's
      if (ev.key === 'Escape' && this.query) { ev.stopPropagation(); this.clearSearch() }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); this.list.focus() }
      else if (ev.altKey && ev.code === 'KeyK') { ev.preventDefault(); ev.stopPropagation(); this.setRecordSearch(true) }
    })
    el.querySelector('.kb-clear')!.addEventListener('click', () => { this.clearSearch(); this.input.focus() })
    el.querySelector('.kb-row')!.append(this.filterSel.element)
    this.filterSel.onChange = v => { this.filter = v as Filter; this.selected = 0; this.render() }
    el.querySelector('.kb-rec')!.addEventListener('click', () => this.setRecordSearch(!this.recordSearch))
    this.live.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { ev.stopPropagation(); this.setRecordSearch(false); return }
      if (isModifierOnly(ev.code)) return
      ev.preventDefault(); ev.stopPropagation()
      const now = Date.now()
      const k = chordOfEvent(ev)
      // A second key within 1.5 s after a first one extends the search to the chord.
      this.recordKeys = this.recordKeys.length === 1 && now - this.recordAt < 1500 ? [this.recordKeys[0]!, k] : [k]
      this.recordAt = now
      this.live.innerHTML = `${chordHtml(this.recordKeys)} <span class="ph">Esc desliga</span>`
      this.selected = 0
      this.render()
    })
    el.querySelector('.kb-links [data-act="open-json"]')!.addEventListener('click', () => this.host.openFile())
    el.querySelector('.kb-links [data-act="reset-all"]')!.addEventListener('click', () => { if (!this.overridesCount()) { this.toast('Nada alterado: tudo já está no padrão'); return } this.openConfirmReset() })
    this.list.addEventListener('click', ev => {
      const tr = (ev.target as HTMLElement).closest<HTMLElement>('tr.r')
      if (!tr) return
      this.selected = Number(tr.dataset.i)
      const r = this.visible[this.selected]
      if (!r) return
      const w = (ev.target as HTMLElement).closest<HTMLElement>('button[data-w]')
      if (w) { this.toggleWhere(r, w.dataset.w as Where); return }
      const a = (ev.target as HTMLElement).closest<HTMLElement>('button[data-a]')
      if (a) { this.act(a.dataset.a!, r); return }
      this.select(this.selected)
    })
    this.list.addEventListener('dblclick', ev => {
      const tr = (ev.target as HTMLElement).closest<HTMLElement>('tr.r')
      if (!tr || (ev.target as HTMLElement).closest('button')) return
      const r = this.visible[Number(tr.dataset.i)]
      if (r && !r.fixed) this.openRecord(r, 'edit')
    })
    this.veil.addEventListener('click', ev => this.onVeilClick(ev))
    this.veil.addEventListener('keydown', ev => this.onVeilKey(ev))
    this.list.addEventListener('keydown', ev => {
      const n = this.visible.length
      if (!n || this.dialogOpen()) return // under a dialog the keys are not the list's
      if (ev.key === 'ArrowDown') { ev.preventDefault(); this.select(Math.min(n - 1, this.selected + 1)) }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); this.select(Math.max(0, this.selected - 1)) }
      else if (ev.key === 'Home') { ev.preventDefault(); this.select(0) }
      else if (ev.key === 'End') { ev.preventDefault(); this.select(n - 1) }
      else if (ev.key === 'Enter') { ev.preventDefault(); this.recordSelected() }
      else if (ev.key === 'Delete') { ev.preventDefault(); const r = this.visible[this.selected]; if (r?.b && !r.fixed) this.act('remove', r) }
    })
    this.element.addEventListener('contextmenu', ev => { if ((ev.target as HTMLElement).closest('.kb-head, .kb-foot')) { ev.preventDefault(); this.host.onTabMenu(this.id, ev) } })
  }

  private clearSearch(): void {
    this.query = ''; this.input.value = ''
    this.element.querySelector<HTMLElement>('.kb-clear')!.hidden = true
    this.render()
  }

  private setRecordSearch(on: boolean): void {
    this.recordSearch = on
    this.recordKeys = []
    const search = this.element.querySelector<HTMLElement>('.kb-search')!
    this.element.querySelector<HTMLElement>('.kb-rec')!.setAttribute('aria-pressed', String(on))
    search.classList.toggle('rec', on)
    this.input.hidden = on
    this.live.hidden = !on
    this.query = ''; this.input.value = ''
    this.element.querySelector<HTMLElement>('.kb-clear')!.hidden = true
    if (on) { this.live.innerHTML = '<span class="ph">tecle o atalho…</span>'; this.live.focus() } else { this.live.innerHTML = ''; this.input.focus() }
    this.render()
  }

  /** Enter / Ctrl+K Ctrl+K: record the selected row. */
  recordSelected(): void {
    const r = this.visible[this.selected]
    if (r && !r.fixed) this.openRecord(r, 'edit')
  }

  // ---------- PaneWork: what closing or moving this screen would lose (app/renderer/pane-work.ts) ----------
  // Only the record dialog with something in it. Nothing here saves by itself or on blur (a shortcut is written only by
  // Atribuir, by a chip or by ↺, each an act of hers, at once), so there is no `settle` and no `leaving`. "Salvar e fechar"
  // is her Atribuir, offered only when it takes the shortcut from nobody (that one she confirms in the dialog itself). The write itself
  // belongs to the extension (renderer.ts `change`), not to this tab: it goes on whatever happens to the tab, and the table is
  // in force before it starts.

  /** The dialog has something of hers: keys typed, or "Onde vale" changed by her. What it opened with, or was filled in, is nothing. */
  private isDraft(rec: Recording): boolean {
    if (rec.chord.length > 0 && !(rec.original && sameKeys(rec.chord, rec.original.keys) && sameWhere(rec.where, rec.original.where))) return true
    return rec.whereTouched && !sameWhere(rec.where, rec.initialWhere)
  }

  pending(): PendingItem[] {
    const rec = this.rec
    if (this.disposed || !rec || !this.isDraft(rec)) return []
    return [{ id: `record:${rec.rev}`, label: `atalho não atribuído: ${rec.title}`, movable: this.carries(rec.command, rec.original), ...(this.assignable(rec) ? { saves: true as const } : {}) }]
  }

  /** Atribuir would write the shortcut as the dialog shows it, taking it from no other command. */
  private assignable(rec: Recording): boolean {
    return rec.chord.length > 0 && !this.changed(rec) && this.usersSignature(rec) === rec.shown && this.table.usersOf(rec.chord, rec.where, rec.command).length === 0
  }

  /** Her Atribuir, from the question about closing or moving: true once the dialog closed with the shortcut in the table. */
  savePending(): Promise<boolean> {
    const rec = this.rec
    if (this.disposed || !rec || !this.assignable(rec)) return Promise.resolve(false)
    this.commit()
    return Promise.resolve(this.rec === undefined)
  }

  /**
   * Whether a dialog for this command and shortcut could be opened again now: the command is listed and the shortcut it
   * replaces is found exactly once. The one check of `restore` and of `pending` (a move asks first when it is false). Cost:
   * one scan of the command list and one of the table, a few hundred entries.
   */
  private carries(command: string, original: Identity | null): boolean {
    return this.commandInfo(command) !== undefined && (original === null || this.identified(command, original).length === 1)
  }

  capture(): unknown {
    const rec = this.rec
    if (this.disposed || !rec || !this.isDraft(rec)) return undefined
    return new KeybindingsDraft({
      command: rec.command, title: rec.title, mode: rec.mode,
      original: rec.original && { keys: copyChords(rec.original.keys), where: [...rec.original.where] },
      chord: copyChords(rec.chord), where: [...rec.where], whereTouched: rec.whereTouched, initialWhere: [...rec.initialWhere],
    })
  }

  /**
   * Opens the same dialog again, with the conflicts and notices of the table of now. It writes nothing and takes no focus
   * (`focus` does, when the screen is activated). False, with nothing changed: another dialog is open, the command is gone,
   * the shortcut it replaces is not found without doubt, or it is a draft that was already given back.
   */
  restore(draft: unknown): boolean {
    if (this.disposed || !(draft instanceof KeybindingsDraft) || draft.used) return false
    if (this.rec || this.confirming || this.dialogOpen()) return false
    const { state } = draft
    if (!this.carries(state.command, state.original)) return false
    const info = this.commandInfo(state.command)!
    const found = state.original ? this.identified(state.command, state.original)[0]! : undefined
    const original: Identity | null = found ? { keys: copyChords(found.keys), where: [...found.where] } : null
    const rec: Recording = {
      ...state, title: info.title, original, chord: copyChords(state.chord), where: [...state.where], initialWhere: [...state.initialWhere],
      rev: ++this.revision, shown: '',
    }
    if (!this.isDraft(rec)) return false
    draft.used = true
    this.showRecord(rec, false)
    return true
  }

  /** A command of the screen, by id (the prefix row included). */
  private commandInfo(id: string): KbCommandInfo | undefined {
    return this.host.commands().find(c => c.id === id) ?? (id === PREFIX_COMMAND ? { id, title: 'Ctrl+K (prefixo dos atalhos de duas teclas)', group: 'App' } : undefined)
  }

  /** The bindings of a command that are this shortcut: what it is, never where it is in the list. */
  private identified(command: string, what: Identity): Keybinding[] {
    return this.table.bindingsOf(command).filter(b => sameKeys(b.keys, what.keys) && sameWhere(b.where, what.where))
  }

  private setBindings(command: string, list: Keybinding[], others?: Map<string, Keybinding[]>): void {
    const keep = this.table.bindings.filter(b => b.command !== command && !others?.has(b.command))
    const next = [...keep, ...list.map(b => ({ ...b, command }))]
    if (others) for (const [id, bs] of others) next.push(...bs.map(b => ({ ...b, command: id })))
    // Order: the defaults' order for what matches a default, then the rest (the user's), so hints keep the usual key first.
    const rank = (b: Keybinding): number => { const i = this.defaults.findIndex(d => d.command === b.command && sameKeys(d.keys, b.keys)); return i === -1 ? this.defaults.length : i }
    next.sort((a, b) => rank(a) - rank(b))
    this.host.apply(next)
    this.render()
  }

  private toggleWhere(r: Row, w: Where): void {
    if (!r.b || r.fixed) return
    const list = this.table.bindingsOf(r.c.id).map(b => ({ ...b, where: [...b.where] }))
    const b = list[r.index]!
    if (b.where.includes(w)) {
      if (b.where.length === 1) { this.toast('Um atalho vale em pelo menos um lugar: tire o atalho em vez disso'); return }
      b.where = b.where.filter(x => x !== w)
    } else b.where.push(w)
    this.setBindings(r.c.id, list)
    if (w === 'terminal') {
      const use = terminalUse(b.keys[0]!)
      this.toast(b.where.includes('terminal') ? `<b>${escapeHtml(chordLabel(b.keys[0]!))}</b> agora é do app também no terminal` : `<b>${escapeHtml(chordLabel(b.keys[0]!))}</b> passa ao programa do terminal${use ? ` (${escapeHtml(use)})` : ''}`)
    }
  }

  private act(a: string, r: Row): void {
    if (a === 'edit') this.openRecord(r, 'edit')
    else if (a === 'add') this.openRecord(r, 'add')
    else if (a === 'remove') { const list = this.table.bindingsOf(r.c.id).filter((_, i) => i !== r.index); this.setBindings(r.c.id, list); this.toast(`<b>${escapeHtml(r.c.title)}</b> ficou sem esse atalho (↺ volta ao padrão)`) }
    else if (a === 'reset') { this.setBindings(r.c.id, this.defaults.filter(b => b.command === r.c.id).map(b => ({ ...b, where: [...b.where] }))); this.toast(`<b>${escapeHtml(r.c.title)}</b> voltou ao padrão`) }
  }

  // ---------- dialogs ----------

  /**
   * Another dialog is asked for while the open one has something of hers: it stays, and gets the keyboard (she asked for the
   * other one, not to lose this one). With nothing in it, the new one takes its place, as before.
   */
  private keepsDraft(): boolean {
    if (!this.rec || !this.isDraft(this.rec)) return false
    this.focusDialog()
    return true
  }

  private closeDialog(): void {
    this.rec = undefined
    this.confirming = false
    this.dialogState = undefined
    this.veil.hidden = true
    this.veil.innerHTML = ''
    if (!this.disposed) this.list.focus()
  }

  private openConfirmReset(): void {
    if (this.disposed || this.keepsDraft()) return
    const v = this.veil
    this.rec = undefined
    this.dialogState = undefined
    this.confirming = true
    v.hidden = false
    const n = this.overridesCount()
    v.innerHTML = `<div class="rec" role="dialog" aria-modal="true"><h3><span class="i"></span><span class="nm">Restaurar todos os padrões?</span></h3><p class="sub">${n} comando(s) voltam ao atalho padrão e <code>keybindings.json</code> fica vazio (<code>[]</code>). Não dá para desfazer pela tela.</p><div class="acts"><span class="sp"></span><button type="button" class="btn cancel" data-x="c">Cancelar <kbd>Esc</kbd></button><button type="button" class="btn primary warnb" data-x="ok">Restaurar <kbd>Enter</kbd></button></div></div>`
    v.querySelector('h3 .i')!.replaceWith(icon('arrow-counter-clockwise'))
    this.focusDialog()
  }

  private resetAll(): void {
    this.closeDialog()
    this.host.resetAll()
    this.render()
    this.toast('Todos os atalhos voltaram ao padrão')
  }

  /** Buttons of the dialog on the veil (one listener: the dialog is drawn again each time). */
  private onVeilClick(ev: MouseEvent): void {
    if (this.disposed) return
    const target = ev.target as HTMLElement
    const w = target.closest<HTMLElement>('.where button[data-w]')
    if (w && this.rec) { this.toggleDialogWhere(this.rec, w.dataset.w as Where); return }
    const x = target.closest<HTMLElement>('[data-x]')?.dataset.x
    if (x === 'c') this.closeDialog()
    else if (x === 'ok') { if (this.rec) this.commit(); else if (this.confirming) this.resetAll() }
  }

  /**
   * Keys on the veil: nothing goes on to the screen. Enter confirms only when it is a new press (`repeat`: a key held, for
   * instance the Enter that answered a question about moving, never confirms), in the field and on "Atribuir".
   */
  private onVeilKey(ev: KeyboardEvent): void {
    if (this.disposed) return
    ev.stopPropagation()
    const target = ev.target as HTMLElement
    const plainKey = !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey
    if (this.rec) {
      if (target.closest('.cap')) {
        ev.preventDefault()
        if (ev.key === 'Escape') this.closeDialog()
        else if (ev.key === 'Enter' && plainKey) { if (!ev.repeat) this.commit() }
        else if (ev.key === 'Backspace' && plainKey) this.edit(this.rec, rec => { rec.chord.pop() })
        else if (!isModifierOnly(ev.code)) this.press(this.rec, chordOfEvent(ev))
      } else if (ev.key === 'Escape') this.closeDialog()
      else if (ev.key === 'Enter' && target.closest('[data-x="ok"]')) { ev.preventDefault(); if (!ev.repeat) this.commit() }
    } else if (this.confirming) {
      if (ev.key === 'Escape') this.closeDialog()
      else if (ev.key === 'Enter') { ev.preventDefault(); if (!ev.repeat) { if (target.closest('[data-x="c"]')) this.closeDialog(); else this.resetAll() } }
    }
  }

  /** The record dialog: a veil over the list, the keys typed into it, the conflict and the terminal's use shown, Enter assigns. */
  private openRecord(r: Row, mode: 'edit' | 'add'): void {
    if (this.disposed || this.keepsDraft()) return
    const cur = mode === 'edit' ? r.b : null
    const where = cur ? [...cur.where] : [...WHERE_ALL]
    this.showRecord({
      command: r.c.id, title: r.c.title, mode, original: cur && { keys: copyChords(cur.keys), where: [...cur.where] },
      chord: [], where, whereTouched: false, initialWhere: [...where], rev: ++this.revision, shown: '',
    }, true)
  }

  /** Draws the dialog for `rec` and makes it the open one. `focus`: only when she asked for it (a draft given back asks for nothing). */
  private showRecord(rec: Recording, focus: boolean): void {
    const v = this.veil
    this.rec = rec
    this.confirming = false
    v.hidden = false
    const cur = rec.original
    v.innerHTML = `<div class="rec" role="dialog" aria-modal="true" aria-label="Gravar atalho">
      <h3><span class="i"></span><span class="nm">${rec.mode === 'add' ? 'Outro atalho para' : 'Atalho para'} «${escapeHtml(rec.title)}»</span></h3>
      <p class="sub">${cur ? `Hoje: ${chordHtml(cur.keys)} · a nova combinação substitui esta.` : 'Este comando não tem atalho; tecle a combinação desejada.'}</p>
      <div class="cap" tabindex="0"><span class="ph">Pressione a combinação desejada…</span></div>
      <div class="msg warn conf" hidden></div>
      <div class="msg info term" hidden></div>
      <div class="msg warn note" hidden></div>
      <div class="where"><span>Onde vale:</span><span class="sc">${WHERE_ALL.map(w => `<button type="button" data-w="${w}" aria-pressed="${rec.where.includes(w)}" class="${w === 'terminal' ? 'pass' : ''}">${WHERE_LABEL[w]}</button>`).join('')}</span><span class="where-note"></span></div>
      <div class="acts"><span class="hint"><span><kbd>Enter</kbd> confirma</span><span><kbd>Esc</kbd> cancela (Esc puro nunca vira atalho: é do agente)</span><span><kbd>Backspace</kbd> apaga</span></span><span class="sp"></span><button type="button" class="btn cancel" data-x="c">Cancelar</button><button type="button" class="btn primary" data-x="ok" disabled>Atribuir</button></div>
    </div>`
    v.querySelector('h3 .i')!.replaceWith(icon('keyboard'))
    this.paintRecord()
    if (focus) this.focusDialog()
  }

  /** She changed the keys or the places: another number, and the dialog is drawn again. */
  private edit(rec: Recording, change: (rec: Recording) => void): void {
    const was = `${keysLabel(rec.chord, false)}|${rec.where.join()}`
    change(rec)
    rec.failed = false
    if (`${keysLabel(rec.chord, false)}|${rec.where.join()}` !== was) rec.rev = ++this.revision
    this.paintRecord()
  }

  private toggleDialogWhere(rec: Recording, w: Where): void {
    if (rec.where.includes(w) && rec.where.length === 1) return
    this.edit(rec, r => { r.where = r.where.includes(w) ? r.where.filter(x => x !== w) : [...r.where, w]; r.whereTouched = true })
    this.focusDialog()
  }

  /** A key pressed in the capture. The same rule as the drawers' menu: the first key needs Ctrl/Alt (F1-F24 excepted); the second of a chord is free. */
  private press(rec: Recording, next: Chord): void {
    const bare = rec.chord.length === 0 || rec.chord.length >= 2 ? bareKeyIssue(next) : undefined
    if (!bare) { this.edit(rec, r => { if (r.chord.length >= 2) r.chord = []; r.chord.push(next) }); return }
    this.edit(rec, r => { r.chord = [] })
    const conf = this.veil.querySelector<HTMLElement>('.conf')!
    conf.hidden = false; conf.replaceChildren(icon('warning')); const s = document.createElement('span'); s.textContent = bare; conf.append(s)
    if (this.dialogState) this.dialogState = { ...this.dialogState, conflict: bare }
  }

  /** The shortcut the dialog replaces is gone from the table, or is there more than once: nothing can be written for it. */
  private changed(rec: Recording): boolean {
    return rec.original !== null && this.identified(rec.command, rec.original).length !== 1
  }

  private usersSignature(rec: Recording): string {
    return JSON.stringify(this.table.usersOf(rec.chord, rec.where, rec.command).map(u => [u.command, keysLabel(u.keys, false), u.where]))
  }

  /** Draws what the open dialog says, from the table of now: the conflicts, the notices and the button say what Atribuir will do. */
  private paintRecord(): void {
    const rec = this.rec
    if (this.disposed || !rec) return
    const v = this.veil
    const chord = rec.chord
    const cap = v.querySelector<HTMLElement>('.cap')!, conf = v.querySelector<HTMLElement>('.conf')!, term = v.querySelector<HTMLElement>('.term')!
    const note = v.querySelector<HTMLElement>('.note')!
    const ok = v.querySelector<HTMLButtonElement>('[data-x="ok"]')!, wn = v.querySelector<HTMLElement>('.where-note')!
    const stale = this.changed(rec)
    const noteText = stale ? CHANGED : rec.failed ? FAILED : ''
    note.hidden = !noteText
    note.replaceChildren(...(noteText ? [icon('warning'), document.createTextNode(noteText)] : []))
    if (!chord.length) {
      cap.className = 'cap'; cap.innerHTML = '<span class="ph">Pressione a combinação desejada…</span>'
      conf.hidden = true; term.hidden = true; ok.disabled = true; ok.textContent = 'Atribuir'; wn.textContent = ''
      v.querySelectorAll<HTMLElement>('.where button').forEach(b => b.setAttribute('aria-pressed', String(rec.where.includes(b.dataset.w as Where))))
      rec.shown = this.usersSignature(rec)
      this.dialogState = { command: rec.command, keys: '', where: [...rec.where], conflict: '', terminal: '', note: noteText }
      return
    }
    cap.className = 'cap live'
    cap.innerHTML = chordHtml(chord) + (chord.length === 1 ? '<span class="wait">aguardando a 2ª tecla (opcional)… <kbd>Enter</kbd> confirma só esta</span>' : '')
    if (!rec.whereTouched && !rec.original) rec.where = defaultWhere(chord[0]!)
    v.querySelectorAll<HTMLElement>('.where button').forEach(b => b.setAttribute('aria-pressed', String(rec.where.includes(b.dataset.w as Where))))
    wn.textContent = defaultWhere(chord[0]!).length < 3 && !rec.where.includes('terminal') ? 'Ctrl+letra pura: por padrão passa ao terminal' : ''
    const users = this.table.usersOf(chord, rec.where, rec.command)
    const pre = prefixIssue(this.table.bindings, chord, rec.where, rec.command)
    const parts: string[] = []
    if (users.length) parts.push(`<b>Já usado por «${escapeHtml(this.titleOf(users[0]!.command))}»</b> (${users[0]!.where.map(w => WHERE_LABEL[w]).join(', ')})${users.length > 1 ? ` e mais ${users.length - 1}` : ''}. Ao atribuir, ${users.length > 1 ? 'eles ficam' : 'ele fica'} sem esse atalho (↺ devolve).`)
    if (pre?.kind === 'is-prefix') parts.push(`<b>${escapeHtml(keysLabel(chord))} é prefixo</b> de ${pre.commands.length} atalho(s) de duas teclas (${escapeHtml(pre.commands.slice(0, 2).map(id => this.titleOf(id)).join(', '))}${pre.commands.length > 2 ? '…' : ''}). Um atalho simples aqui fica à sombra deles.`)
    if (pre?.kind === 'first-is-single') parts.push(`<b>${escapeHtml(chordLabel(chord[0]!))} já é um atalho simples</b> («${escapeHtml(this.titleOf(pre.commands[0]!))}»): ele deixa de disparar sozinho para virar prefixo.`)
    conf.hidden = !parts.length
    conf.replaceChildren(icon('warning'))
    const span = document.createElement('span'); span.innerHTML = parts.join('<span class="pre"></span>'); conf.append(span)
    const use = terminalUse(chord[0]!)
    term.hidden = !(use && rec.where.includes('terminal'))
    if (use) { term.replaceChildren(icon('info')); const s = document.createElement('span'); s.innerHTML = `No terminal, <b>${escapeHtml(chordLabel(chord[0]!))}</b> é: ${escapeHtml(use)}. Com "Terminal" ligado, o programa deixa de receber essa tecla.<span class="pre">Desligue o chip Terminal para deixá-la passar.</span>`; term.append(s) }
    ok.disabled = stale
    const first = users[0] ? this.titleOf(users[0].command) : ''
    ok.innerHTML = users.length ? `Atribuir e tirar de «${escapeHtml(first.length > 22 ? `${first.slice(0, 22)}…` : first)}» <kbd>Enter</kbd>` : 'Atribuir <kbd>Enter</kbd>'
    ok.className = `btn primary${users.length ? ' warnb' : ''}`
    rec.shown = this.usersSignature(rec)
    this.dialogState = { command: rec.command, keys: keysLabel(chord, false), where: [...rec.where], conflict: conf.hidden ? '' : conf.textContent ?? '', terminal: term.hidden ? '' : term.textContent ?? '', note: noteText }
  }

  /**
   * Assigns. It replaces the shortcut it was opened on by what that shortcut is (keys and places), never by its position:
   * the table may have changed since, and a shortcut that is not found without doubt writes nothing. It writes only what
   * the dialog shows: if the conflicts of now are not the ones on the screen, it draws them and waits for her to confirm.
   * Whatever does not write leaves the dialog open with the keys in it.
   */
  private commit(): void {
    const rec = this.rec
    if (this.disposed || !rec || !rec.chord.length) return
    if (this.changed(rec)) { this.paintRecord(); return }
    if (this.usersSignature(rec) !== rec.shown) { this.paintRecord(); return }
    const keys = rec.chord
    const where = rec.where
    const others = new Map<string, Keybinding[]>()
    for (const u of this.table.usersOf(keys, where, rec.command)) {
      if (!others.has(u.command)) others.set(u.command, this.table.bindingsOf(u.command).filter(b => !(sameKeys(b.keys, keys) && b.where.some(w => where.includes(w)))))
    }
    const current = this.table.bindingsOf(rec.command)
    const list = current.map(b => ({ ...b, where: [...b.where] }))
    const binding: Keybinding = { keys: copyChords(keys), command: rec.command, where: [...where], source: 'user' }
    const at = rec.original ? current.findIndex(b => sameKeys(b.keys, rec.original!.keys) && sameWhere(b.where, rec.original!.where)) : -1
    if (at !== -1) list[at] = binding
    else list.push(binding)
    // The dialog closes only once the table took it: if that fails, the keys are still here.
    this.filter = 'all'; this.filterSel.value = 'all'
    try { this.setBindings(rec.command, list, others) } catch { rec.failed = true; this.paintRecord(); return }
    this.closeDialog()
    this.toast(`<b>${escapeHtml(rec.title)}</b> agora é ${chordHtml(binding.keys)}`)
  }

  // ---------- tests ----------

  snapshot(): KeybindingsSnapshot {
    const file = this.host.fileState()
    return {
      id: this.id, query: this.query, recordSearch: this.recordSearch, filter: this.filter,
      banner: this.banner.hidden ? undefined : this.banner.textContent ?? '',
      rows: this.visible.map(r => ({ command: r.c.id, keys: r.b ? keysLabel(r.b.keys, false) : null, where: r.b ? [...r.b.where] : [], user: !r.fixed && this.isUser(r.c.id), conflict: this.conflictOf(r.b, r.c.id).length > 0, ...(r.fixed ? { fixed: r.fixed.source } : {}) })),
      selected: this.visible[this.selected]?.c.id,
      dialog: this.veil.hidden ? undefined : this.dialogState,
      overrides: this.overridesCount(),
      ...(file.error ? {} : {}),
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.rec = undefined
    this.confirming = false
    if (this.toastTimer) clearTimeout(this.toastTimer)
    for (const d of this.disposers.splice(0)) d.dispose()
  }
}

function hl(text: string, words: string[]): string {
  let out = escapeHtml(text)
  for (const w of words) {
    if (!w) continue
    const re = new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig')
    out = out.replace(re, '<mark>$1</mark>')
  }
  return out
}

/** The screen's tab (data only, the core draws it): a keyboard, the title, the ×. */
export function keybindingsTab(close: (id: string) => void): PaneTabSpec {
  return {
    describe: () => ({ icon: 'keyboard', title: KEYBINDINGS_TITLE, tooltip: `${KEYBINDINGS_TITLE}\nTodos os comandos e as teclas deles; duplo clique numa linha grava outra tecla` }),
    close: { label: 'Fechar', aria: 'Fechar atalhos de teclado', run: close },
  }
}
