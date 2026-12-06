// The actions in view on a row of the pad "Processos": the core's action bar (app/renderer/action-bar.ts) on the surface
// "Processos: linha", shared by every row (a pin moved on one row moves on all): "Ver saída", "Reiniciar", "Parar",
// "Iniciar" pinned as texts (what the process' state offers, proc-rules.ts rowActions), and "⋯" with the rest (copy the
// command, the history, the output as a tab, hold or let go, forget), any of which the person may pin too. While the person
// confirms a forget, the row's question and "Esquecer" / "Cancelar" take the bar's place.
// The bar lives with the row element of the virtual list: created with it (rows in view and the mold's pool, never the
// list), handed the next process when the row is reused, refreshed only when what it shows changed (the process, its
// actions, the person's act in flight), and disposed when the mold lets the row go (pad-row.ts dispose).
import { createActionBar, type ActionBar } from '../../app/renderer/action-bar.ts'
import type { ContextMenuEntry, ContextMenuRow } from '../../app/renderer/ext-api.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import type { RowState } from './pad-records.ts'
import { FORGET_CONFIRM, MENU_LABELS, menuActions, rowActions } from './proc-rules.ts'

export type PadRowAction = 'forget-yes' | 'forget-no'

/** The surface every row's bar shares (its pins are the person's, on the quick-actions screen as "Processos: linha"). */
export const ROW_SURFACE = { id: 'ext:processes:row', label: 'Processos: linha' } as const

/** What a row's bar asks the extension: the rows of `name` (its pins and its menu), and a menu opened under a button. */
export interface RowBarHost {
  entries(name: string): ContextMenuEntry[]
  openMenu(x: number, y: number, opener: HTMLElement, rows: ContextMenuRow[] | undefined, name: string): void
}

/** The confirmation's button a click landed on, if any (the bar's buttons handle their own clicks). */
export function padRowAction(target: EventTarget | null): { action: PadRowAction; el: HTMLElement } | undefined {
  const b = (target as Element | null)?.closest?.<HTMLElement>('.pr-confirm-box button[data-action]')
  return b ? { action: b.dataset.action as PadRowAction, el: b } : undefined
}

interface RowBar { bar: ActionBar; name: string; sig: string }
const bars = new WeakMap<HTMLElement, RowBar>()
/** Bars alive now (the bench counts them against the rows the list holds). */
export const rowBarStats = { live: 0 }

function confirmButton(action: PadRowAction, text: string, extra = ''): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = `rpad-btn pr-act${extra}`
  b.dataset.action = action
  b.textContent = text
  return b
}

/** The actions' line of a row: the bar, then the confirmation (hidden unless asked). */
export function createRowActions(host: RowBarHost): HTMLElement {
  const box = document.createElement('span')
  box.className = 'pr-acts'
  const state: RowBar = { bar: undefined as unknown as ActionBar, name: '', sig: '' }
  state.bar = createActionBar({
    entries: () => (state.name ? host.entries(state.name) : []),
    label: 'Ações do processo',
    surface: ROW_SURFACE,
    moreLabel: 'Mais ações do processo',
    actions: { 'processes.output': 'output', 'processes.restart': 'restart', 'processes.stop': 'stop', 'processes.start': 'start' },
    openMenu: (x, y, opener, rows) => { if (state.name) host.openMenu(x, y, opener, rows, state.name) },
  })
  const more = state.bar.element.querySelector<HTMLElement>('.ab-more')
  if (more) more.dataset.action = 'more'
  bars.set(box, state)
  rowBarStats.live++
  const confirm = document.createElement('span')
  confirm.className = 'pr-confirm-box'
  confirm.dataset.role = 'confirm'
  confirm.hidden = true
  const q = document.createElement('span')
  q.className = 'pr-confirm'
  q.textContent = FORGET_CONFIRM
  confirm.append(q, confirmButton('forget-yes', MENU_LABELS.forget, ' pr-danger'), confirmButton('forget-no', 'Cancelar'))
  box.append(state.bar.element, confirm)
  return box
}

/** The process the row shows now: the bar is refreshed only when what it shows changed; the confirmation in its place. */
export function bindRowActions(box: HTMLElement, p: ProcState, row: RowState | undefined, name: string): void {
  const state = bars.get(box)
  if (!state) return
  const confirming = !!row?.confirmForget
  const bar = state.bar.element
  const confirm = box.lastElementChild as HTMLElement
  if (bar.hidden !== confirming) bar.hidden = confirming
  if (confirm.hidden !== !confirming) confirm.hidden = !confirming
  const sig = `${name}\u0001${rowActions(p).join(',')}\u0001${menuActions(p).join(',')}\u0001${row?.busy ? 'b' : ''}`
  if (sig === state.sig && state.name === name) return
  state.name = name
  state.sig = sig
  const label = `Ações de ${name}`, moreLabel = `Mais ações de ${name}`
  if (bar.getAttribute('aria-label') !== label) bar.setAttribute('aria-label', label)
  const more = bar.querySelector<HTMLElement>('.ab-more')
  if (more && more.title !== moreLabel) { more.title = moreLabel; more.setAttribute('aria-label', moreLabel) }
  state.bar.refresh()
}

/** The row let go of: its bar's observers and its menu-state subscription go. */
export function disposeRowActions(box: HTMLElement): void {
  const state = bars.get(box)
  if (!state) return
  bars.delete(box)
  state.bar.dispose()
  rowBarStats.live--
}
