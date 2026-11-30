// The person's hand on computer use of one agent pane: the tab menu's item "Uso do computador" (checked when on) and the
// palette's pair "Ligar" / "Desligar o uso do computador" (one of the pair per pane, none for a shell). It writes the slot's own
// `ext.computer.serve` (the daemon request `setServe`, daemon.ts), which the launch middleware reads at every start: it holds
// from the pane's next start and nothing restarts (no notice: the menu item has no field for a description). Pure rules here; renderer.ts wires them.
import type { DialogSpec } from '../../app/shared/dialog.ts'
import { computerOn } from './rules.ts'

export const SERVE_MENU_LABEL = 'Uso do computador'
export const SERVE_ON_TITLE = 'Ligar o uso do computador'
export const SERVE_OFF_TITLE = 'Desligar o uso do computador'
export const SERVE_COMMAND_ON = 'computer.serve.on'
export const SERVE_COMMAND_OFF = 'computer.serve.off'

/** The pane as the rules see it: an agent pane (never a shell), its own `ext` and its profile's extensions. */
export interface ServePane {
  ext?: Record<string, unknown>
  profileExtensions?: Record<string, unknown>
}

/** Whether computer use is on for the pane: the same rule as the daemon's launch and the tab emblem. */
export const serveOn = (p: ServePane): boolean => computerOn(p.ext, p.profileExtensions)

/** The tab menu's item for the pane: the checked state and what a click asks for (the opposite). */
export function serveMenuItem(p: ServePane): { label: string; checked: boolean; set: boolean } {
  const on = serveOn(p)
  return { label: SERVE_MENU_LABEL, checked: on, set: !on }
}

/** Which command of the pair the palette shows for the pane: "Ligar" while it is off, "Desligar" while it is on. */
export const serveCommandShown = (p: ServePane, id: string): boolean => (serveOn(p) ? id === SERVE_COMMAND_OFF : id === SERVE_COMMAND_ON)

/** The notice when the request fails (an older tetherd has no `setServe`): shown once per failure; success says nothing. */
export const SERVE_FAILED_LINE = 'Não deu para mudar o uso do computador desta guia. Reinicie o tether para usar isto.'
export function serveFailedNotice(): DialogSpec {
  return {
    situation: 'computer-serve-failed',
    tone: 'info',
    icon: 'monitor',
    title: 'Uso do computador',
    message: SERVE_FAILED_LINE,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Fecha este aviso.', tone: 'neutral' }],
  }
}

/** The `setServe` request's arguments, or the reason they are refused. */
export function parseSetServe(args: unknown): { slotId: string; on: boolean } {
  const a = typeof args === 'object' && args !== null && !Array.isArray(args) ? args as Record<string, unknown> : {}
  if (typeof a.slotId !== 'string' || !a.slotId) throw new Error('slotId é obrigatório')
  if (typeof a.on !== 'boolean') throw new Error('on: esperava verdadeiro ou falso')
  return { slotId: a.slotId, on: a.on }
}
