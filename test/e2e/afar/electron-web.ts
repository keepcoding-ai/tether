// What app/preload/preload.ts takes from 'electron', over one WebSocket to host.ts. The bench's build points 'electron' here,
// so the app's own preload, unchanged, makes `window.tether` in a plain browser. The afar page also gets `window.tether.afar`:
// the device keeps its arrangement in its own browser storage, never in the house.
type Fn = (e: unknown, ...a: unknown[]) => void
const boot = (window as any).__afarBoot as { afar: boolean; sync: Record<string, unknown> }
const heard = new Map<string, Set<Fn>>()
const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>()
const early: string[] = []
let seq = 0
const ws = new WebSocket(`ws://${location.host}/afar`)
ws.binaryType = 'arraybuffer'
const enc = new TextEncoder(), dec = new TextDecoder()
const put = (m: unknown): void => { const t = JSON.stringify(m); if (ws.readyState === 1) ws.send(enc.encode(t)); else early.push(t) }
const tell = (c: string, ...a: unknown[]): number => { const all = [...(heard.get(c) ?? [])]; for (const l of all) l({}, ...a); return all.length }
ws.onopen = () => { for (const t of early.splice(0)) ws.send(enc.encode(t)) }
ws.onmessage = ev => {
  const m = JSON.parse(dec.decode(ev.data as ArrayBuffer)) as { r?: number; v?: unknown; e?: string; c?: string; a?: unknown[] }
  if (m.r !== undefined) { const w = waiting.get(m.r); waiting.delete(m.r); if (m.e !== undefined) w?.no(new Error(m.e)); else w?.ok(m.v) }
  else if (m.c) tell(m.c, ...(m.a ?? []))
}
ws.onclose = () => tell('tether:connection', { connected: false, pipe: location.host, error: 'the bench is gone' })

export const ipcRenderer = {
  invoke: (c: string, ...a: unknown[]) => new Promise((ok, no) => { const i = ++seq; waiting.set(i, { ok, no }); put({ i, c, a }) }),
  send: (c: string, ...a: unknown[]) => put({ c, a }),
  sendSync: (c: string) => boot.sync[c],
  on(c: string, l: Fn) { let s = heard.get(c); if (!s) heard.set(c, s = new Set()); s.add(l) },
  removeListener(c: string, l: Fn) { heard.get(c)?.delete(l) },
}

const KEY = 'tether.afar.arrangement'
const afar = {
  loadArrangement: async (): Promise<unknown> => JSON.parse(localStorage.getItem(KEY) ?? 'null'),
  saveArrangement: async (a: unknown): Promise<void> => { localStorage.setItem(KEY, JSON.stringify(a)) },
}
export const contextBridge = { exposeInMainWorld: (k: string, v: object) => { (window as any)[k] = boot.afar ? { ...v, afar } : v } }
export const webUtils = { getPathForFile: () => '' }
/** What the app's main would send to the window (a `tether://` link, for one); how many listeners heard it. */
;(window as any).__afarPush = tell
