// The control as Electron main follows it, straight from tetherd (TetherMain.daemon), with or without the window: the frame
// keeps showing and the global shortcut keeps pausing while the app sits in the tray. Every snapshot (event `state`, request
// `status`, the answer of `pause`) goes to one sink (the FrameDriver); a snapshot older than the last one applied is dropped, so
// a late `status` answer never undoes a newer event. No timer and nothing per agent: one link for the whole app.
// Pure: main.ts gives it the daemon, the sink, whether the window is open and the system notification.
import type { ComputerState } from './control.ts'
import { REQUEST_PAUSE, REQUEST_STATUS, REQUEST_STOP_TURN } from './wire.ts'

/** What the person reads when she paused with the window closed (system notification). */
export const PAUSED_TOAST = {
  title: 'Uso do computador pausado',
  body: 'Os agentes não usam mais o mouse e o teclado. Retome no painel Computador do tether.',
}
/** What she reads when the pause did not reach tetherd and the window is closed. */
export const PAUSE_FAILED_TOAST = {
  title: 'Não consegui pausar os agentes',
  body: 'O tether não falou com o serviço. Abra o tether e use Pausar no painel Computador.',
}

/** What she reads when she stopped one agent with the window closed. */
export const STOPPED_TOAST = {
  title: 'Agente parado',
  body: 'Esse agente não usa mais o mouse e o teclado até você liberar. Os outros seguem.',
}
/** What she reads when stopping the agent did not reach tetherd and the window is closed. */
export const STOP_FAILED_TOAST = {
  title: 'Não consegui parar o agente',
  body: 'O tether não falou com o serviço. Abra o tether e use o painel Computador.',
}

/** Whether a value is a ComputerState as the frame needs it (the daemon's snapshot, never trusted blindly). */
export function isComputerState(v: unknown): v is ComputerState {
  if (typeof v !== 'object' || v === null) return false
  const s = v as Record<string, unknown>
  if ((s.control !== 'agent' && s.control !== 'paused') || typeof s.now !== 'number') return false
  if (s.turn === null) return true
  const t = s.turn as Record<string, unknown> | undefined
  return !!t && typeof t.slotId === 'string' && typeof t.name === 'string' && (t.until === null || typeof t.until === 'number')
}

export interface ComputerLinkDeps {
  /** The extension's daemon half (TetherMain.daemon.request). */
  request(name: string, args?: unknown): Promise<unknown>
  /** Every snapshot applied, null when there is none (no daemon, or a bad answer): the FrameDriver's `update`. */
  apply(state: ComputerState | null): void
  /** Whether the app window is open now (closed: the app sits in the tray). */
  windowOpen(): boolean
  toast(title: string, body: string): void
  log(msg: string): void
}

export class ComputerLink {
  private readonly d: ComputerLinkDeps
  /** The daemon clock of the last snapshot applied; -Infinity after a loss. */
  private lastNow = -Infinity

  constructor(deps: ComputerLinkDeps) { this.d = deps }

  /** A new connection to tetherd: the control is asked at once. */
  connected(): void { void this.status() }

  /** The connection went: nothing to show until the next one. */
  lost(): void {
    this.lastNow = -Infinity
    this.d.apply(null)
  }

  /** The daemon's `state` event. */
  event(payload: unknown): void { this.take(payload) }

  /** Asks the control again (a batch holds the turn for long, or a new connection). */
  async status(): Promise<void> {
    try {
      this.take(await this.d.request(REQUEST_STATUS))
    } catch (e) {
      this.d.log(`status do controle falhou: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /**
   * The global shortcut (or the pad): every agent stops using the mouse and the keyboard (the daemon's switch is one for all);
   * `via` tells the daemon's log where it came from. With the window closed the person is told by a system notification,
   * whether it worked or not.
   */
  async pause(via: 'pad' | 'shortcut' = 'shortcut'): Promise<void> {
    try {
      const s = await this.d.request(REQUEST_PAUSE, { via })
      this.take(s)
      if (!this.d.windowOpen()) this.d.toast(PAUSED_TOAST.title, PAUSED_TOAST.body)
    } catch (e) {
      this.d.log(`pausa falhou: ${e instanceof Error ? e.message : String(e)}`)
      if (!this.d.windowOpen()) this.d.toast(PAUSE_FAILED_TOAST.title, PAUSE_FAILED_TOAST.body)
      void this.status()
    }
  }

  /**
   * The frame's "Parar": only the agent that holds the turn stops (its session ends, the turn goes back); the control is not
   * paused, so the others keep working. Same notification rule as `pause`.
   */
  async stopTurn(slotId?: string): Promise<void> {
    try {
      this.take(await (slotId === undefined ? this.d.request(REQUEST_STOP_TURN) : this.d.request(REQUEST_STOP_TURN, { slotId })))
      if (!this.d.windowOpen()) this.d.toast(STOPPED_TOAST.title, STOPPED_TOAST.body)
    } catch (e) {
      this.d.log(`parar o agente falhou: ${e instanceof Error ? e.message : String(e)}`)
      if (!this.d.windowOpen()) this.d.toast(STOP_FAILED_TOAST.title, STOP_FAILED_TOAST.body)
      void this.status()
    }
  }

  private take(v: unknown): void {
    if (!isComputerState(v)) { this.d.log('o serviço mandou um estado do controle que não reconheço'); return }
    if (v.now < this.lastNow) return
    this.lastNow = v.now
    // `status` carries every slot's last action too: the frame keeps only the control.
    this.d.apply({ control: v.control, pausedAt: v.pausedAt, person: v.person, turn: v.turn, now: v.now })
  }
}
