// The actions in view on a row of the pad "Processos", on the model of the management pads (app/renderer/resource-pad.ts
// `manage.actions`): each declares its slot and the mold orders them red, state, own and draws at most three icons before the
// "⋯". A running process: the red ⏹ "Parar" (the mold's close: it asks when another agent uses it, Desfazer starts it again)
// and ▤ "Ver saída". One that ended or was closed: the red ✕ "Fechar" (it goes to the reserve), ↻ "Religar" and ▤ "Ver saída".
// What does not fit (Reiniciar, copy the command, the history, the output as a tab, hold or let go) is the "⋯" (renderer.ts).
import { CLOSE_ACTION, type RowAction as BarAction } from '../../app/renderer/resource-pad-rules.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import { isLive } from './proc-rules.ts'

/** The ids of the pad's own icons (the mold's close is CLOSE_ACTION's). */
export type BarId = 'output' | 'start'

const OUTPUT: BarAction = { id: 'output', slot: 'own', icon: 'terminal-window', tip: 'Ver saída' }
const STOP: BarAction = { ...CLOSE_ACTION, icon: 'stop-circle', tip: 'Parar' }
const START: BarAction = { id: 'start', slot: 'state', icon: 'arrow-clockwise', tip: 'Religar' }

const LIVE: readonly BarAction[] = [STOP, OUTPUT]
const GOING: readonly BarAction[] = [OUTPUT]
const ENDED: readonly BarAction[] = [CLOSE_ACTION, START, OUTPUT]

/** Every icon the bar may show, for the quick-actions screen. */
export const ALL_BAR_ACTIONS: readonly BarAction[] = [...new Set([...LIVE, ...ENDED])]

/** The row's icons in its state (shared arrays: the mold only reads them). */
export function barActions(p: Pick<ProcState, 'status'>): readonly BarAction[] {
  if (p.status === 'stopping') return GOING
  return isLive(p) ? LIVE : ENDED
}
