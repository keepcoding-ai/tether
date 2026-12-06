// The system toast of an extension (a chat speech for her) and where its click leads. The extension decides WHETHER to notify
// (levels, coalescing, focus: its own rules); the main shows the toast, so every toast of the app carries the same identity
// (icon, name) and a click always brings the window back before anything else. Pure: Electron stays in app/main/main.ts.

/** Where a click goes: the renderer's handler of that kind opens it (ui.osToast.onOpen). */
export type ToastTarget = { kind: 'channel'; id: string; seq: number }

export interface ToastRequest { title: string; body: string; target: ToastTarget }

const TITLE_MAX = 120
const BODY_MAX = 400
const ID_MAX = 200

/** A request as it came over IPC, or undefined when it is not one (the renderer is not trusted to send well-formed data). */
export function normalizeToastRequest(v: unknown): ToastRequest | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const { title, body, target } = v as Record<string, unknown>
  if (typeof title !== 'string' || typeof body !== 'string' || typeof target !== 'object' || target === null) return undefined
  const t = target as Record<string, unknown>
  if (t.kind !== 'channel' || typeof t.id !== 'string' || t.id === '' || t.id.length > ID_MAX || typeof t.seq !== 'number' || !Number.isSafeInteger(t.seq)) return undefined
  return { title: title.slice(0, TITLE_MAX), body: body.slice(0, BODY_MAX), target: { kind: 'channel', id: t.id, seq: t.seq } }
}

/**
 * The target of a click waits here until the renderer can act on it. A window coming back from the tray (or reloading) has a
 * renderer that is not listening yet: the target is kept (the newest only: she clicked the last one) and delivered when the
 * renderer says it is ready. `reset` runs whenever the page starts loading, so a ready flag never outlives its page.
 */
export class TargetMailbox {
  private isReady = false
  private pending: ToastTarget | undefined
  private readonly deliver: (target: ToastTarget) => void
  private readonly log: (msg: string) => void
  constructor(deliver: (target: ToastTarget) => void, log: (msg: string) => void = () => {}) { this.deliver = deliver; this.log = log }

  post(target: ToastTarget): void {
    if (this.isReady) { this.log(`mailbox: ${describeTarget(target)} delivered to the renderer`); this.deliver(target) }
    else { this.log(`mailbox: ${describeTarget(target)} waits (renderer not ready)`); this.pending = target }
  }

  /** The renderer listens now: what waited goes out. */
  ready(): void {
    this.isReady = true
    const t = this.pending
    this.pending = undefined
    this.log(`mailbox: renderer ready${t ? `, delivering ${describeTarget(t)}` : ''}`)
    if (t) this.deliver(t)
  }

  /** The page is going away or loading again: nothing is listening. A waiting target stays for the next page. */
  reset(reason = 'page loading'): void {
    if (this.isReady) this.log(`mailbox: reset (${reason})`)
    this.isReady = false
  }

  /** For tests and the E2E hook. */
  get waiting(): ToastTarget | undefined { return this.pending }
}

/** One line for a log: where a toast leads. */
export function describeTarget(t: ToastTarget): string {
  return `${t.kind} ${t.id} #${t.seq}`
}

/** The slice of a navigation start the main looks at (Electron's `did-start-navigation` details). */
export interface NavigationStart { isMainFrame: boolean; isSameDocument: boolean }

/**
 * Whether a navigation starting makes the page load again, so that what its script announced (the renderer is ready, a
 * tether:// link is listened for) is gone. Only a new document of the main frame does: `did-start-loading` also fires when
 * an iframe loads (a preview), and resetting then left the renderer deaf for good, since it announces itself once per page.
 */
export function restartsPage(d: NavigationStart): boolean {
  return d.isMainFrame && !d.isSameDocument
}
