// The tab's own preferences box, "Nesta guia" (app/renderer/note-panel.ts): opened by the strip's preferences button or by the
// command `note.prefs`, under the strip, in the note's box (note-box.ts). It lists the preferences of app/shared/note-prefs.ts
// that this file takes, in their groups (a code or text file: only "Geral"; a markdown note: all four), each with the value in
// force: a switch for an on/off one, buttons side by side for a choice. Moving a control writes the tab's own value, never the
// general setting; a preference that differs from the general one has a "↺" that gives it back, and the foot gives back all.
// A preference that does nothing in the mode the tab is in stays editable but dim, with a hint of where it acts.
//
// The mode and the language are not preferences (they have no general value to differ from): the strip has them.
//
// The box draws and reports: the panel (the host) holds the values. It is a form, not a list: Tab walks the controls (and wraps
// inside the box), Enter and Space are the focused button's own, Esc leaves. The controls are built once per opening and then
// only updated, so the focus stays where the person put it while a value changes.
import { setIcon } from './icons.ts'
import { NoteBox, el } from './note-box.ts'
import {
  differingPrefs, NOTE_PREF_GROUP_TITLES, notePrefActs, notePrefsFor, notePrefWhere,
  type NotePrefDef, type NotePrefGroup, type NotePrefId, type NotePrefOverrides, type NotePrefs,
} from '../shared/note-prefs.ts'
import type { NoteMode } from '../shared/notes.ts'

/** What the box shows: the values in force, the tab's own ones, the general ones, and the file the tab holds. */
export interface NotePrefsState {
  effective: NotePrefs
  overrides: NotePrefOverrides
  general: NotePrefs
  file: { markdown: boolean; mode: NoteMode }
}

export interface NotePrefsHost {
  state(): NotePrefsState
  /** A control moved: this tab's own value of `id`. */
  set(id: NotePrefId, value: boolean | string): void
  /** The "↺" of one preference: it follows the general setting again. */
  reset(id: NotePrefId): void
  /** "Voltar tudo ao padrão geral". */
  resetAll(): void
  /** The box closed (Esc, a click outside, the button again): the keyboard goes back to the editor. */
  closed(): void
}

const GROUP_ORDER: readonly NotePrefGroup[] = ['general', 'markdown', 'formatted', 'rich']

/** What a test reads of the box. */
export interface NotePrefsSnapshot {
  open: boolean
  hint: string
  groups: Array<{
    title: string
    rows: Array<{ id: NotePrefId; label: string; kind: 'switch' | 'choice'; value: string; differs: boolean; dim: boolean; why: string; options: string[] }>
  }>
  resetAll: { disabled: boolean }
}

/** One preference's controls. */
interface PrefRow {
  def: NotePrefDef
  root: HTMLElement
  why: HTMLElement
  /** The switch (one) or the options of the choice, with the value each one sets. */
  controls: Array<{ value: boolean | string; button: HTMLButtonElement }>
  reset: HTMLButtonElement
}

export class NotePrefsBox {
  readonly root: HTMLElement
  private readonly host: NotePrefsHost
  private readonly box: NoteBox
  private readonly resetAllButton: HTMLButtonElement
  private rows: PrefRow[] = []
  /** The file kind the controls were built for: another kind needs another list. */
  private builtFor: boolean | undefined
  private readonly groupLists: Array<{ title: string; rows: PrefRow[] }> = []

  constructor(host: NotePrefsHost) {
    this.host = host
    this.box = new NoteBox({
      className: 'np-box', title: 'Nesta guia', placeholder: '', filterLabel: '', opener: 'prefs', form: true,
      onFilter: () => {}, onLeave: () => this.host.closed(),
    })
    this.root = this.box.root
    const icon = el('span', 'nb-icon')
    setIcon(icon, 'sliders-horizontal')
    this.box.head.insertBefore(icon, this.box.title)
    this.box.list.setAttribute('role', 'group')
    this.box.list.setAttribute('aria-label', 'Preferências desta guia')
    const foot = el('div', 'nb-foot')
    this.resetAllButton = el('button', 'nb-act a', 'Voltar tudo ao padrão geral')
    this.resetAllButton.type = 'button'
    this.resetAllButton.dataset.action = 'prefs-reset-all'
    this.resetAllButton.addEventListener('click', () => { this.host.resetAll(); this.sync(); this.focusFirst() })
    foot.append(this.resetAllButton)
    this.root.append(foot)
    this.root.addEventListener('keydown', ev => this.onTab(ev as KeyboardEvent))
  }

  get isOpen(): boolean { return this.box.isOpen }

  dispose(): void { this.box.dispose() }

  /** Shows the box with the controls of the file the tab holds, and gives the first one the keys. */
  open(): void {
    this.build()
    this.box.show()
    this.sync()
    this.focusFirst()
  }

  /** The box is already open (a command asked again): the keys come back to it. */
  focus(): void { this.focusFirst() }

  /** Closes the box and gives the keyboard back. */
  close(): void { this.box.close() }

  /** Hides the box without a word (another box opens in its place). */
  hide(): void { this.box.hide() }

  /** The values changed from elsewhere (a command, the menu, a general setting) or the mode did: the controls follow. */
  sync(): void {
    if (!this.box.isOpen) return
    const s = this.host.state()
    // A file that changed kind (its language was changed) needs another list: the box closes rather than redraw under the person.
    if (s.file.markdown !== this.builtFor) { this.box.close(); return }
    const differing = new Set(differingPrefs(s.overrides, s.general))
    for (const r of this.rows) {
      const id = r.def.id
      const value = s.effective[id]
      const differs = differing.has(id)
      const acts = notePrefActs(id, s.file)
      r.root.dataset.value = String(value)
      r.root.classList.toggle('differs', differs)
      r.root.classList.toggle('na', !acts)
      r.why.hidden = acts
      r.root.title = acts ? '' : notePrefWhere(id)
      r.reset.disabled = !differs
      for (const c of r.controls) {
        const on = r.def.kind === 'switch' ? value === true : c.value === value
        c.button.setAttribute(r.def.kind === 'switch' ? 'aria-checked' : 'aria-pressed', String(on))
        c.button.dataset.on = String(on)
      }
    }
    const n = differing.size
    this.box.hint.textContent = n === 0 ? 'segue o geral' : n === 1 ? '1 diferente do geral' : `${n} diferentes do geral`
    this.resetAllButton.disabled = n === 0
  }

  private build(): void {
    const { file } = this.host.state()
    this.builtFor = file.markdown
    this.rows = []
    this.groupLists.length = 0
    const defs = notePrefsFor(file)
    const nodes: HTMLElement[] = []
    for (const group of GROUP_ORDER) {
      const inGroup = defs.filter(d => d.group === group)
      if (!inGroup.length) continue
      const label = el('div', 'nb-label', NOTE_PREF_GROUP_TITLES[group])
      const rows = inGroup.map(d => this.buildRow(d))
      this.groupLists.push({ title: NOTE_PREF_GROUP_TITLES[group], rows })
      nodes.push(label, ...rows.map(r => r.root))
      this.rows.push(...rows)
    }
    this.box.list.replaceChildren(...nodes)
  }

  private buildRow(def: NotePrefDef): PrefRow {
    const root = el('div', 'np-row')
    root.dataset.pref = def.id
    const name = el('span', 'np-name')
    name.append(el('span', 'np-text', def.label))
    const why = el('small', 'np-why', notePrefWhere(def.id))
    name.append(why)
    const control = el('span', 'np-ctl')
    const controls: PrefRow['controls'] = []
    if (def.kind === 'switch') {
      const b = el('button', 'np-switch')
      b.type = 'button'
      b.setAttribute('role', 'switch')
      b.setAttribute('aria-label', def.label)
      b.dataset.pref = def.id
      b.addEventListener('click', () => this.move(def.id, !this.host.state().effective[def.id]))
      controls.push({ value: true, button: b })
      control.append(b)
    } else {
      const seg = el('span', 'np-seg')
      seg.setAttribute('role', 'group')
      seg.setAttribute('aria-label', def.label)
      for (const o of def.options) {
        const b = el('button', 'np-opt', o.label)
        b.type = 'button'
        b.dataset.pref = def.id
        b.dataset.value = o.value
        b.addEventListener('click', () => this.move(def.id, o.value))
        controls.push({ value: o.value, button: b })
        seg.append(b)
      }
      control.append(seg)
    }
    const reset = el('button', 'np-reset')
    reset.type = 'button'
    reset.dataset.action = 'prefs-reset'
    reset.dataset.pref = def.id
    reset.title = 'Voltar ao padrão geral'
    reset.setAttribute('aria-label', `Voltar ao padrão geral: ${def.label}`)
    setIcon(reset, 'arrow-counter-clockwise')
    const row: PrefRow = { def, root, why, controls, reset }
    reset.addEventListener('click', () => {
      this.host.reset(def.id)
      this.sync()
      // The "↺" goes away once it acts: the keys stay on the same preference.
      this.focusRow(row)
    })
    control.append(reset)
    root.append(name, control)
    return row
  }

  private move(id: NotePrefId, value: boolean | string): void {
    this.host.set(id, value)
    this.sync()
  }

  private focusRow(row: PrefRow): void {
    const current = row.controls.find(c => c.button.dataset.on === 'true') ?? row.controls[0]
    current?.button.focus()
  }

  private focusFirst(): void {
    const first = this.rows[0]
    if (first) this.focusRow(first)
  }

  /** Every button the keys can reach, in order (a disabled one is skipped, as the browser does). */
  private focusables(): HTMLButtonElement[] {
    return [...this.rows.flatMap(r => [...r.controls.map(c => c.button), r.reset]), this.resetAllButton].filter(b => !b.disabled)
  }

  /** Tab and Shift+Tab walk the controls and wrap at the ends: the box is a dialog, the keys do not leave it by accident. */
  private onTab(ev: KeyboardEvent): void {
    if (ev.key !== 'Tab' || ev.isComposing) return
    const list = this.focusables()
    if (!list.length) return
    const target = ev.target
    if (!ev.shiftKey && target === list[list.length - 1]) { ev.preventDefault(); list[0]!.focus() }
    else if (ev.shiftKey && target === list[0]) { ev.preventDefault(); list[list.length - 1]!.focus() }
  }

  snapshot(): NotePrefsSnapshot {
    return {
      open: this.box.isOpen,
      hint: this.box.hint.textContent ?? '',
      groups: this.groupLists.map(g => ({
        title: g.title,
        rows: g.rows.map(r => ({
          id: r.def.id,
          label: r.def.label,
          kind: r.def.kind,
          value: r.root.dataset.value ?? '',
          differs: r.root.classList.contains('differs'),
          dim: r.root.classList.contains('na'),
          why: r.root.title,
          options: r.def.kind === 'choice' ? r.def.options.map(o => o.value) : [],
        })),
      })),
      resetAll: { disabled: this.resetAllButton.disabled },
    }
  }
}
