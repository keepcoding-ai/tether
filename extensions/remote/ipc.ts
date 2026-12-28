// The channels between the app half's renderer and Electron main (the bus `ext:remote:<channel>`).
export interface RemoteChannels {
  invoke: {
    /** While the QR of the code's key is on screen, the window is out of every screen capture and share. */
    shield: (on: boolean) => void
  }
}
