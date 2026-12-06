// The actions in view on a row of the pad "Processos": "Ver saída", "Reiniciar", "Parar", "Iniciar" (what the process' state
// offers, proc-rules.ts rowActions) and "⋯" (its menu: copy the command, the history, the output as a tab, hold or let go,
// forget); while the person confirms a forget, the row's question and "Esquecer" / "Cancelar" in their place. Plain buttons
// with no listener of their own: the mold's one click listener per list hands the clicked button to the pad (onActivate),
// which reads its `data-action`. An action bar per row would put a ResizeObserver on each row of a virtual list.
import type { ProcState } from '../../src/daemon/procs.ts'
import type { RowState } from './pad-records.ts'
import { ACTION_LABELS, FORGET_CONFIRM, MENU_LABELS, rowActions, type RowAction } from './proc-rules.ts'

export type PadRowAction = RowAction | 'more' | 'forget-yes' | 'forget-no'

const ACTS: readonly RowAction[] = ['output', 'restart', 'stop', 'start']

/** The row button a click landed on, if any. */
export function padRowAction(target: EventTarget | null): { action: PadRowAction; el: HTMLElement } | undefined {
  const b = (target as Element | null)?.closest?.<HTMLElement>('button[data-action]')
  return b ? { action: b.dataset.action as PadRowAction, el: b } : undefined
}

function rowButton(action: PadRowAction, text: string, extra = ''): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = `rpad-btn pr-act${extra}`
  b.dataset.action = action
  b.textContent = text
  return b
}

/** The actions' line of a row: the buttons, then the confirmation (hidden unless asked). */
export function createRowActions(): HTMLElement {
  const box = document.createElement('span')
  box.className = 'pr-acts'
  for (const a of ACTS) box.append(rowButton(a, ACTION_LABELS[a], a === 'stop' ? ' pr-danger' : ''))
  const more = rowButton('more', '⋯', ' pr-more')
  more.setAttribute('aria-haspopup', 'menu')
  box.append(more)
  const confirm = document.createElement('span')
  confirm.className = 'pr-confirm-box'
  confirm.dataset.role = 'confirm'
  const q = document.createElement('span')
  q.className = 'pr-confirm'
  q.textContent = FORGET_CONFIRM
  confirm.append(q, rowButton('forget-yes', MENU_LABELS.forget, ' pr-danger'), rowButton('forget-no', 'Cancelar'))
  box.append(confirm)
  return box
}

/** Which buttons a process offers now, the row's own state (busy: not pressable) and the confirmation. */
export function bindRowActions(box: HTMLElement, p: ProcState, row: RowState | undefined, name: string): void {
  const offered = new Set(rowActions(p))
  const confirming = !!row?.confirmForget
  const buttons = box.children as unknown as HTMLElement[]
  for (let i = 0; i < ACTS.length; i++) {
    const b = buttons[i]!
    const hide = confirming || !offered.has(ACTS[i]!)
    if (b.hidden !== hide) b.hidden = hide
    // aria-disabled, not disabled: a disabled button that holds the focus drops it to the body.
    const busy = String(!!row?.busy)
    if (b.getAttribute('aria-disabled') !== busy) b.setAttribute('aria-disabled', busy)
  }
  const more = buttons[ACTS.length]!
  if (more.hidden !== confirming) more.hidden = confirming
  const label = `Mais ações de ${name}`
  if (more.title !== label) { more.title = label; more.setAttribute('aria-label', label) }
  const confirm = buttons[ACTS.length + 1]!
  if (confirm.hidden !== !confirming) confirm.hidden = !confirming
}
