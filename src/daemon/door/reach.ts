// What a being (an agent living outside the tether, beings/) reaches: the one place that answers it. A kind of thing is taught
// by a resolver: the core teaches `desk` (the being owns it) and `pane` (its desk is the being's, or the being opened it); an
// extension teaches its own (`channel`, `issue`). An unknown kind, an unknown id and a resolver that throws are not reached,
// and what is not reached answers exactly as what does not exist.
//
// A being's call runs in an ambient scope (`run`), which the door services read, so an extension's verb needs no check of its
// own: another's panes and desks are simply not there. What the call merely sets off (a listener, a delivery, a process) runs
// `outside` it: that code works for everybody and must see everything.
import { AsyncLocalStorage } from 'node:async_hooks'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DoorReach, ReachResolver, ReachTarget } from './types.ts'

interface Scope {
  call: { being: string; live: boolean }
  /** False in the part of the call that runs `outside`. */
  on: boolean
}

export class Reach implements DoorReach {
  private readonly scope = new AsyncLocalStorage<Scope>()
  private readonly resolvers = new Map<string, ReachResolver>()

  /** Teaches a kind; one resolver per kind. It always runs outside any scope. */
  teach(kind: string, resolver: ReachResolver): IDisposable {
    if (this.resolvers.has(kind)) throw new Error(`o alcance de ${kind} já tem quem responda`)
    this.resolvers.set(kind, resolver)
    return toDisposable(() => { if (this.resolvers.get(kind) === resolver) this.resolvers.delete(kind) })
  }

  sees(beingId: string, target: ReachTarget): boolean {
    const resolver = this.resolvers.get(target.kind)
    if (!resolver) return false
    try { return this.outside(() => resolver(beingId, target.id)) } catch { return false }
  }

  /** Runs `fn`, and whatever it awaits, in the being's scope. */
  run<T>(beingId: string, fn: () => T): T {
    const call = { being: beingId, live: true }
    const over = (): void => { call.live = false }
    let out: T
    try { out = this.scope.run({ call, on: true }, fn) } catch (e) { over(); throw e }
    if (out instanceof Promise) return out.finally(over) as T
    over()
    return out
  }

  /** The being whose scope this code runs in. */
  current(): string | undefined {
    const s = this.scope.getStore()
    return s?.on ? s.call.being : undefined
  }

  /** The being whose call, not finished yet, led to this code, also when it runs `outside`. */
  acting(): string | undefined {
    const s = this.scope.getStore()
    return s?.call.live ? s.call.being : undefined
  }

  /** Runs `fn` with no scope: the tether's own work, not the being's sight. */
  outside<T>(fn: () => T): T {
    const s = this.scope.getStore()
    return s?.on ? this.scope.run({ call: s.call, on: false }, fn) : fn()
  }

  /** In a being's scope, and out of its reach. Always false outside one. */
  hides(kind: string, id: string): boolean {
    const being = this.current()
    return being !== undefined && !this.sees(being, { kind, id })
  }
}
