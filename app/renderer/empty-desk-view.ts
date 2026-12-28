// What a desk with no pane shows (the dock's watermark): its icon (the drawer's bolt, the system desk's own, the work desk's
// cards), "Nenhum painel aberto", the key that opens a new pane (read from the keymap, never typed here) and a quiet "Nova guia"
// that runs the same command as the tab strip's "+". The view is data (unit-tested); `renderEmptyDeskView` only paints it.
import { icon, type IconName } from './icons.ts'
import { offers } from './afar-offer.ts'

export const EMPTY_DESK_TITLE = 'Nenhum painel aberto'
export const EMPTY_DESK_ACTION = 'Nova guia'
/** The command the "+" runs (app-commands.ts); the button runs it too. */
export const EMPTY_DESK_COMMAND = 'pane.new-tab'

export interface EmptyDeskView { icon: IconName; title: string; hint: string; action: string; command: string }

export function emptyDeskView(desk: { isDrawer: boolean; systemIcon?: IconName }, hint: string): EmptyDeskView {
  const icon: IconName = desk.isDrawer ? 'lightning' : desk.systemIcon ?? 'cards'
  return { icon, title: EMPTY_DESK_TITLE, hint, action: EMPTY_DESK_ACTION, command: EMPTY_DESK_COMMAND }
}

/**
 * Keeps a desk's own empty state (an extension's) in `own`, by desk id. A desk already on screen drew its empty frames when it
 * was born, maybe before the extension set its own, and the dock keeps that drawing: `repaint` draws them again, on set and on
 * dispose. Returns the disposer.
 */
export function setOwnEmptyState(own: Map<string, () => HTMLElement>, deskId: string, draw: () => HTMLElement, repaint: (deskId: string) => void): () => void {
  own.set(deskId, draw)
  repaint(deskId)
  return () => { if (own.get(deskId) === draw) { own.delete(deskId); repaint(deskId) } }
}

/** Paints the view; `run` is the command runner (the same the "+" goes through). */
export function renderEmptyDeskView(view: EmptyDeskView, run: (command: string) => void): HTMLElement {
  const el = document.createElement('div')
  el.className = 'watermark empty-desk'
  const glyph = document.createElement('span')
  glyph.className = 'empty-desk-icon'
  glyph.append(icon(view.icon))
  const title = document.createElement('p')
  title.className = 'empty-desk-title'
  title.textContent = view.title
  const hint = document.createElement('p')
  hint.className = 'empty-desk-hint'
  const kbd = document.createElement('kbd')
  kbd.textContent = view.hint
  hint.append(kbd)
  el.append(glyph, title)
  if (!offers(view.command)) return el
  const action = document.createElement('button')
  action.type = 'button'
  action.className = 'empty-desk-action'
  action.textContent = view.action
  action.addEventListener('click', () => run(view.command))
  el.append(hint, action)
  return el
}
