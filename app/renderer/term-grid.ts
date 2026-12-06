// The terminal's grid (cols × rows) for the box it sits in, measured with the cell of the renderer that draws it IN VIEW.
// Out of view the WebGL renderer is released and xterm falls back to its DOM renderer, whose cell is wider (it does not
// floor the device pixel width the way WebGL does): a grid measured with it has fewer columns than the same box shows in
// view (127 against 137 at 125 %), and the pty would be resized to a size nobody sees. So the cell measured in view is kept
// and a pane out of view measures with it; with none kept yet, a pane out of view does not measure at all.
// Same arithmetic as @xterm/addon-fit 0.11 (FitAddon.proposeDimensions).

/** xterm's default scrollbar width (ViewportConstants.DEFAULT_SCROLL_BAR_WIDTH in xterm 6). */
export const DEFAULT_SCROLL_BAR_WIDTH = 14
const MINIMUM_COLS = 2
const MINIMUM_ROWS = 1

/** The xterm's box: its parent's content size, the xterm element's padding and the scrollbar's width. */
export interface TermBox { width: number; height: number; padLeft: number; padRight: number; padTop: number; padBottom: number; scrollbar: number }
export interface Cell { width: number; height: number }
export interface Grid { cols: number; rows: number }

/** The grid that fits `box` with `cell`; undefined when the box or the cell has no size (not laid out, font not measured). */
export function gridFor(box: TermBox, cell: Cell): Grid | undefined {
  if (!(cell.width > 0) || !(cell.height > 0) || !(box.height > 0) || Number.isNaN(box.width)) return undefined
  const width = Math.max(0, box.width) - box.padLeft - box.padRight - box.scrollbar
  const height = box.height - box.padTop - box.padBottom
  return {
    cols: Math.max(MINIMUM_COLS, Math.floor(width / cell.width)),
    rows: Math.max(MINIMUM_ROWS, Math.floor(height / cell.height)),
  }
}

/**
 * Which cell measures now: in view, the renderer's own (and it is the one to keep); out of view, the one kept from the
 * last measure in view, or none (do not measure).
 */
export function measuringCell(inView: boolean, current: Cell | undefined, kept: Cell | undefined): { cell: Cell | undefined; keep: Cell | undefined } {
  if (inView) {
    const ok = current && current.width > 0 && current.height > 0 ? { width: current.width, height: current.height } : undefined
    return { cell: ok, keep: ok ?? kept }
  }
  return { cell: kept, keep: kept }
}
