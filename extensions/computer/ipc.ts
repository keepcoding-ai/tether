// The computer use extension's channels between its renderer and main sides (the bus `ext:computer:<channel>`). The control
// does not cross here: main hears and asks tetherd on its own connection (main-link.ts), so the frame and the shortcut work
// with the window closed. The renderer only learns which shortcut main registered, for the pad.

export interface ComputerChannels {
  invoke: {
    /** The global shortcut main registered (Electron accelerator), or null when the system refused every candidate. */
    shortcut: () => string | null
  }
}
