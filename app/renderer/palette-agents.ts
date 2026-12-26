// The palette's `@`, pure (main.ts feeds it the agent panes and opens the pick): the running agents first, then the stopped
// ones, each with the place its pane is in.
import type { PaletteRow } from './palette-rules.ts'

export interface PaletteAgent {
  /** The slot, which is also the pane. */
  id: string
  name: string
  icon: string
  alive: boolean
  /** The desk's name, "Gaveta" or the pad's title. */
  place: string
}

export function agentRows(agents: readonly PaletteAgent[]): PaletteRow[] {
  const row = (a: PaletteAgent): PaletteRow => ({ id: a.id, title: a.name, icon: a.icon, detail: a.place, section: a.alive ? 'rodando' : 'parados', paneId: a.id })
  return [...agents.filter(a => a.alive), ...agents.filter(a => !a.alive)].map(row)
}
