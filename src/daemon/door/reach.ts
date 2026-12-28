// What a being (an agent living outside the tether, beings/) reaches: the one place that answers it. A kind of thing is taught
// by a resolver: the core teaches the ones of `teachCore`; an extension teaches its own (`channel`, `issue`, and `user`, who a being knows). An unknown kind, an unknown id and a resolver that throws are not reached,
// and what is not reached answers exactly as what does not exist.
//
// How far a being goes is what its record says (beings/registry.ts), read at each question: a change holds from the next one on.
// The record is changed by whoever has the person's power (the kind `person`); an isolated being never changes one.
// The id asked about is the one whose key was proven at the door; nothing of a request says how far it reaches.
//
// A being's call runs in an ambient scope (`run`), which the door services read, so an extension's verb needs no check of its
// own: another's panes and desks are simply not there. What the call merely sets off (a listener, a delivery, a process) runs
// `outside` it: that code works for everybody and must see everything.
import { AsyncLocalStorage } from 'node:async_hooks'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { BeingReach } from '../beings/registry.ts'
import type { DoorReach, ReachResolver, ReachTarget } from './types.ts'

/** What the core's kinds are answered from. Each is one lookup: they are asked once per desk and per pane listed. */
export interface CoreFacts {
  /** The being's record; the isolated one for a being that is not registered. */
  recordOf(beingId: string): Readonly<BeingReach>
  deskExists(deskId: string): boolean
  /** The desk's live owner; with no extension that gives desks, none. */
  ownerOf(deskId: string): string | undefined
  paneExists(paneId: string): boolean
  /** The live owner of the pane itself, whatever desk it sits in. */
  paneOwnerOf(paneId: string): string | undefined
  /** The desk the pane sits in, by id. */
  deskOf(paneId: string): string | undefined
  /** The being the pane comes from, whatever the panes in between (beings/origin.ts). */
  openerOf(paneId: string): string | undefined
  /** The isolated being whose sight is all the pane has, by its origin or its owners (host.ts). Absent: none. */
  limitOf?(paneId: string): string | undefined
}

/**
 * The core's kinds. `desk`: the being owns it; `pane`: its desk is the being's, or it was given to the being (the desk around it stays out), or it comes from the being, or its owners lead up to the being (a pane is always in the sight it runs in); with `desks: 'all'`,
 * every one that exists. `desks` (one id, `all`): whether it is that, which is what commanding what another owns asks.
 * `house` (one id, `house`): the tether itself. `person` (one id, `person`): total reach, both of the above, which is all the
 * power the person has in the tether.
 */
export function teachCore(reach: Reach, facts: CoreFacts): void {
  const all = (beingId: string): boolean => facts.recordOf(beingId).desks === 'all'
  reach.teach('desk', (beingId, deskId) => all(beingId) ? facts.deskExists(deskId) : facts.ownerOf(deskId) === beingId)
  reach.teach('pane', (beingId, paneId) => {
    if (all(beingId)) return facts.paneExists(paneId)
    const desk = facts.deskOf(paneId)
    return (desk !== undefined && facts.ownerOf(desk) === beingId) || facts.paneOwnerOf(paneId) === beingId || facts.openerOf(paneId) === beingId || facts.limitOf?.(paneId) === beingId
  })
  reach.teach('desks', (beingId, id) => id === 'all' && all(beingId))
  reach.teach('house', (beingId, id) => id === 'house' && facts.recordOf(beingId).house === 'yes')
  reach.teach('person', (beingId, id) => {
    const { desks, house } = facts.recordOf(beingId)
    return id === 'person' && desks === 'all' && house === 'yes'
  })
}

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

  /** Runs `fn` with the sight of the being, for a pane that comes from it: the pane is the one that acts (`acting` names nobody). */
  within<T>(beingId: string, fn: () => T): T { return this.scope.run({ call: { being: beingId, live: false }, on: true }, fn) }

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
