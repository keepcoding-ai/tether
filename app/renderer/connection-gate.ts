// When the "Sem conexão" card may show. Pure and unit-tested: the clock is injected.
// Boot (never connected yet): the daemon may still be coming up, so the card waits BOOT_GRACE_MS of
// uninterrupted disconnection. After a connection was made and lost: RECONNECT_GRACE_MS. One timer for the
// whole window (not per pane), cancelled as soon as the connection is up.

export const BOOT_GRACE_MS = 4000
export const RECONNECT_GRACE_MS = 2000

export interface GateClock {
  /** Runs `fn` after `ms`; returns the canceller. */
  after(ms: number, fn: () => void): () => void
}

export const realClock: GateClock = {
  after(ms, fn) {
    const t = setTimeout(fn, ms)
    return () => clearTimeout(t)
  },
}

export interface ConnectionGate {
  /** Feed every connection state: connected or not. */
  update(connected: boolean): void
}

/** `show(true)` when the card should appear, `show(false)` when it should go away. */
export function createConnectionGate(show: (visible: boolean) => void, clock: GateClock = realClock): ConnectionGate {
  let everConnected = false
  let cancel: (() => void) | undefined
  return {
    update(connected) {
      if (connected) {
        everConnected = true
        cancel?.()
        cancel = undefined
        show(false)
        return
      }
      if (cancel) return // already counting: the failure must be uninterrupted, a repeat does not restart the clock
      cancel = clock.after(everConnected ? RECONNECT_GRACE_MS : BOOT_GRACE_MS, () => {
        cancel = undefined
        show(true)
      })
    },
  }
}
