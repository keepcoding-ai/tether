// While a drag of an issue's row is on, the pad holds its drawing: the list is virtual, and a redraw reuses the row the drag started
// on (it leaves the page, and `dragend` never reaches the document). The core clears the drag of an existing tab only on `dragend`.
// The end is `dragend`, or, when it does not come, a mouse move with no button pressed (none fires during an HTML5 drag, as
// app/renderer/unborn-drag.ts has it). Never `drop`: the browser sends `drop` first and `dragend` after it, on its own turn; a frame
// drawn in between could take the row out and lose `dragend`. While the hold is on the row stays in the page, so `dragend` arrives.
// At rest nothing listens: no listener, no timer.

/** The part of the document the hold listens to, injected so a unit test drives it. */
export interface DragEvents {
  addEventListener(type: string, listener: (ev: Event) => void, capture: boolean): void
  removeEventListener(type: string, listener: (ev: Event) => void, capture: boolean): void
}

export interface DragHold {
  readonly active: boolean
  /** A drag of ours started (one already on ends first, without drawing twice). */
  begin(): void
  /** Lets go and tells `onRelease` once; no-op at rest. */
  end(): void
  /** Lets go without telling anyone (the pad is gone). */
  dispose(): void
}

export function dragHold(doc: DragEvents, onRelease: () => void): DragHold {
  let on = false
  const onEnd = (): void => { end() }
  const onMove = (ev: Event): void => { if ((ev as { buttons?: number }).buttons === 0) end() }
  const unlisten = (): void => {
    doc.removeEventListener('dragend', onEnd, true)
    doc.removeEventListener('mousemove', onMove, true)
  }
  const end = (): void => {
    if (!on) return
    on = false
    unlisten()
    onRelease()
  }
  return {
    get active() { return on },
    begin() {
      if (on) unlisten()
      on = true
      doc.addEventListener('dragend', onEnd, true)
      doc.addEventListener('mousemove', onMove, true)
    },
    end,
    dispose() { if (on) { on = false; unlisten() } },
  }
}

/** What a `dragstart` found: the row's issue id, and what the target is. */
export interface DragStart {
  /** The target is an element (a dragged text selection has a text node). */
  element: boolean
  /** Inside a text field or the answer box. */
  field: boolean
  /** A link being dragged. */
  link: boolean
  /** The id of the issue row the target is in. */
  id: string | undefined
}

/** The issue the drag carries, or undefined when the drag is not ours (it is left alone). */
export function dragIssue(s: DragStart): string | undefined {
  if (!s.element || s.field || s.link) return undefined
  return s.id || undefined
}
