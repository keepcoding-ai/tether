// An issue's desk may be a queue desk or a drawer (a desk of its own). Every place that names or offers desks asks here.

export interface DeskName { id: string; name: string }

/** Where the desks come from: the queue's, and the four drawers with the name in force (`ui.desks`). */
export interface DeskSource {
  list(): readonly DeskName[]
  drawers(): readonly DeskName[]
}

export interface DeskChoice extends DeskName { drawer: boolean }

/** Every desk an issue can be in: the queue's, in the order of the app's desk bar, then the drawers. */
export const everyDesk = (desks: DeskSource): DeskChoice[] => [
  ...desks.list().map((d) => ({ id: d.id, name: d.name, drawer: false })),
  ...desks.drawers().map((d) => ({ id: d.id, name: d.name, drawer: true })),
]
