// The drag of a pane that may not exist yet (TetherUi `panes.beginDragOf`), pure: which pane the drag is of, and what a drop
// on a desk's name does with it. Asked when the drag starts and again when the pane is about to be born, so a pane that
// appeared meanwhile is the one that goes and an id never has two panes.

/**
 * `live`: the pane is in a frame (a desk, a drawer, a pad) and is dragged as its own tab would be. `unborn`: no pane has the
 * id; one is born where the drag is dropped. `refused`: no drag, and nothing is born.
 */
export type DraggedPane = 'live' | 'unborn' | 'refused'

/** What the window knows about the id. Each is asked only when the one before it did not settle the answer. */
export interface PaneLookup {
  /** The pane is in a live frame. */
  live(): boolean
  /** The pane is kept in a closed pad whose frame was never mounted. */
  saved(): boolean
  /** Mounts that frame, hidden: its panes become live, and nothing comes to the front. */
  mount(): void
  /** The type that would build the pane is registered. */
  known(): boolean
}

/** Which pane a drag of `id` is of. A saved pane whose frame does not mount is refused: a second one is never born for it. */
export function draggedPane(id: string | undefined, look: PaneLookup): DraggedPane {
  if (!id) return 'refused'
  if (look.live()) return 'live'
  if (look.saved()) {
    look.mount()
    return look.live() ? 'live' : 'refused'
  }
  return look.known() ? 'unborn' : 'refused'
}

/** A drop on a desk's name: the pane that exists asks where in that desk ("Mover…"); the one that does not is born there. */
export function dropOnDeskName(pane: DraggedPane): 'ask' | 'birth' | 'nothing' {
  return pane === 'live' ? 'ask' : pane === 'unborn' ? 'birth' : 'nothing'
}
