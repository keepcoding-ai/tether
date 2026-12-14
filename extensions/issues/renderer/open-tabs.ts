// Which issues have their tab open, for a discreet mark on the row of the issues pad. The truth is the caller's `hasTab` (the quick view
// builds the same view with no tab, so counting views would light the mark wrongly). No DOM, no clock, no timer: it reads again only
// when told a view of an issue was built or let go of.

export interface OpenTabsDeps {
  /** Whether the issue has a tab now, in any desk, drawer or pad (the caller asks ui.panes.find(issuePaneId(id))). */
  hasTab(issue: string): boolean
  /** Runs `fn` after the current work is over (the caller gives queueMicrotask). */
  later(fn: () => void): void
}

export class OpenTabs {
  // Only the open ones: a closed issue leaves the memory.
  private readonly open = new Set<string>()
  private readonly pending = new Set<string>()
  private readonly listeners = new Set<(issues: readonly string[]) => void>()
  private scheduled = false
  private disposed = false

  private readonly deps: OpenTabsDeps

  constructor(deps: OpenTabsDeps) {
    this.deps = deps
  }

  /** From what was read last; asks nothing, since it is called for each row drawn. */
  isOpen(issue: string): boolean {
    return this.open.has(issue)
  }

  /** A view of the issue was built or let go of (a tab, the quick view, a move): its state is read again, once, after the current work. */
  touched(issue: string): void {
    if (this.disposed) return
    this.pending.add(issue)
    if (this.scheduled) return
    this.scheduled = true
    this.deps.later(() => this.pass())
  }

  /** Told the issues whose state changed, never an empty list; returns the function that stops it. */
  onDidChange(listener: (issues: readonly string[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    this.disposed = true
    this.pending.clear()
    this.listeners.clear()
    this.open.clear()
  }

  private pass(): void {
    // Cleared before telling anyone: a `touched` from a listener starts a new pass instead of looping in this one.
    this.scheduled = false
    if (this.disposed) return
    const asked = [...this.pending]
    this.pending.clear()
    const changed: string[] = []
    for (const issue of asked) {
      const now = this.deps.hasTab(issue)
      if (now === this.open.has(issue)) continue
      if (now) this.open.add(issue)
      else this.open.delete(issue)
      changed.push(issue)
    }
    if (changed.length === 0) return
    for (const listener of [...this.listeners]) {
      if (this.disposed) return
      if (!this.listeners.has(listener)) continue
      try {
        listener(changed)
      } catch (err) {
        console.error('issues/open-tabs.ts: a listener of onDidChange failed', err)
      }
    }
  }
}
