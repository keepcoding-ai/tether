// What this device keeps for the screen afar, per house: its theme, its settings, what was confirmed, how it arranged the
// desks. A database of its own beside the keys' (../store.ts), so an older page still open never blocks it. It holds nothing
// of the house but what the person chose here, and goes with the house when the device is unpaired (../store.ts deleteHouse).
const DB = 'tether-afar'
const STORE = 'kept'

export interface Kept {
  /** This screen's settings, in the shape of the app's settings.json. */
  settings?: Record<string, unknown>
  /** app/renderer/afar.ts AfarArrangement, read by it with tolerance. */
  arrangement?: unknown
  /** The shortcuts, in the text of the app's keybindings.json. */
  keybindings?: string
  /** The bell is quiet until then (epoch ms). */
  mutedUntil?: number
}

function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(DB, 1)
    opening.onupgradeneeded = () => { opening.result.createObjectStore(STORE) }
    opening.onerror = () => reject(opening.error ?? new Error('indexedDB.open failed'))
    opening.onsuccess = () => {
      const db = opening.result
      const tx = db.transaction(STORE, mode)
      const req = f(tx.objectStore(STORE))
      tx.oncomplete = () => { db.close(); resolve(req.result) }
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error ?? new Error('indexedDB transaction failed')) }
    }
  })
}

export async function loadKept(house: string): Promise<Kept> {
  try { return (await run('readonly', (s) => s.get(house) as IDBRequest<Kept | undefined>)) ?? {} } catch { return {} }
}
export async function saveKept(house: string, kept: Kept): Promise<void> { await run('readwrite', (s) => s.put(kept, house)) }
/** Unpaired: nothing of that house stays. */
export async function dropKept(house: string): Promise<void> { await run('readwrite', (s) => s.delete(house)) }
