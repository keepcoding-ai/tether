// The computer use extension's channels between its renderer and main sides (the bus `ext:computer:<channel>`). Main has no
// line to tetherd of its own: the renderer, which hears the daemon (`ui.daemon`), hands main every snapshot of the control,
// and main hands back what the person did on the frame or with the global shortcut, which the renderer asks the daemon.
import type { ComputerState } from './control.ts'

export interface ComputerChannels {
  invoke: {
    /** The global shortcut main registered (Electron accelerator), or null when the system refused every candidate. */
    shortcut: () => string | null
  }
  send: {
    /** A snapshot of the control (event `state` or request `status`); null when the renderer lost the daemon. */
    state: (state: ComputerState | null) => void
  }
  events: {
    /** The frame's "Parar" or the global shortcut: the renderer asks the daemon `pause`. */
    pause: () => void
    /** A batch holds the turn for long: the renderer asks the daemon `status` again and sends it. */
    refresh: () => void
  }
}
