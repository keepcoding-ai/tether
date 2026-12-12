// One writer at a time per key: tasks on the same key run in order, tasks on different keys do not wait for each other.

/** Runs `fn` after the earlier tasks of `key`; a failure rejects its own task and does not stop the chain. */
export type KeyedQueue = <T>(key: string, fn: () => Promise<T>) => Promise<T>

/** A queue per key; a key leaves the map when its chain drains. */
export function createKeyedQueue(): KeyedQueue {
  const chains = new Map<string, Promise<unknown>>()
  return function queue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => undefined)
    chains.set(key, tail)
    void tail.then(() => { if (chains.get(key) === tail) chains.delete(key) })
    return run
  }
}
