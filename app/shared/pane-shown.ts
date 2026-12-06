// The mark the main process puts in a pane's output stream when the pane is shown, right after the output the pane missed
// while hidden: for a paused hosted pane once the link's resume delivered that output, for any other pane at once. Out of
// view a pane keeps its grid, and back in view it fits only when its xterm parses this mark: the output it missed was made
// by the pty at the old size, with absolute cursor positions (ConPTY), and a reflow before it is written puts it over a
// screen already reflowed (lines of the history are lost). A private OSC: the pane's parser handler consumes it, and an
// xterm without the handler drops it.
export const PANE_SHOWN_OSC = 7717
export const PANE_SHOWN_MARK = `\x1b]${PANE_SHOWN_OSC};\x07`
