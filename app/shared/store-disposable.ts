// Registration of a disposable in a DisposableStore that leaves the store when it is disposed first. Kept apart from
// vscode-lifecycle.ts, which is a port of VS Code's file. Pure, no DOM.

import type { DisposableStore, IDisposable } from './vscode-lifecycle.ts'

/** The `dispose` property `d` has, own or inherited. */
function disposeDescriptor(d: object): { desc: PropertyDescriptor; own: boolean } | undefined {
  for (let p: object | null = d; p; p = Object.getPrototypeOf(p) as object | null) {
    const desc = Object.getOwnPropertyDescriptor(p, 'dispose')
    if (desc) return { desc, own: p === d }
  }
  return undefined
}

/**
 * Adds `d` to `store` and returns `d` itself. `d.dispose` is replaced in place: the first call, by whoever holds `d` or
 * by the store, takes `d` out of the store and runs the original `dispose` once; later calls do nothing. So the store
 * holds only what is still live, and disposing the store disposes every remaining one exactly once.
 * A `d` whose `dispose` cannot be replaced (an accessor, non-writable, or inherited by a non-extensible object) is
 * added as is and stays in the store until the store is disposed.
 */
export function addSelfRemoving<T extends IDisposable>(store: DisposableStore, d: T): T {
  if (!d) return store.add(d)
  const found = disposeDescriptor(d)
  if (!found || !('value' in found.desc) || found.desc.writable !== true || typeof found.desc.value !== 'function' || (!found.own && !Object.isExtensible(d))) return store.add(d)
  const original = found.desc.value as (this: T) => void
  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    // `delete` removes `d` from the store and calls `d.dispose` again, which returns here at once (`disposed`).
    store.delete(d)
    original.call(d)
  }
  if (found.own) (d as { dispose: () => void }).dispose = dispose
  else Object.defineProperty(d, 'dispose', { value: dispose, writable: true, configurable: true, enumerable: false })
  return store.add(d)
}
