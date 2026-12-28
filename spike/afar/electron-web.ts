// Spike: the four things app/preload/preload.ts takes from 'electron', over one WebSocket. The build points 'electron' here,
// so the app's OWN preload, unchanged, makes window.tether in the browser.
type Fn = (e: unknown, ...a: unknown[]) => void
const boot = (window as any).__afarBoot as { sync: Record<string, unknown> }
const heard = new Map<string, Set<Fn>>()
const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>()
const early: string[] = []
let seq = 0
const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/afar`)
ws.binaryType = 'arraybuffer'
const enc = new TextEncoder(), dec = new TextDecoder()
const put = (m: unknown): void => { const t = JSON.stringify(m); if (ws.readyState === 1) ws.send(enc.encode(t)); else early.push(t) }
ws.onopen = () => { for (const t of early.splice(0)) ws.send(enc.encode(t)) }
ws.onmessage = ev => {
  const m = JSON.parse(dec.decode(ev.data as ArrayBuffer)) as { r?: number; v?: unknown; e?: string; c?: string; a?: unknown[] }
  if (m.r !== undefined) { const w = waiting.get(m.r); waiting.delete(m.r); if (m.e !== undefined) w?.no(new Error(m.e)); else w?.ok(m.v) }
  else if (m.c) for (const l of [...(heard.get(m.c) ?? [])]) l({}, ...(m.a ?? []))
}
ws.onclose = () => { for (const l of heard.get('tether:connection') ?? []) l({}, { connected: false, pipe: location.host, error: 'sem conexão com a bancada' }) }
export const ipcRenderer = {
  invoke: (c: string, ...a: unknown[]) => new Promise((ok, no) => { const i = ++seq; waiting.set(i, { ok, no }); put({ i, c, a }) }),
  send: (c: string, ...a: unknown[]) => put({ c, a }),
  sendSync: (c: string) => boot.sync[c],
  on(c: string, l: Fn) { let s = heard.get(c); if (!s) heard.set(c, s = new Set()); s.add(l) },
  removeListener(c: string, l: Fn) { heard.get(c)?.delete(l) },
}
export const contextBridge = { exposeInMainWorld: (k: string, v: unknown) => { (window as any)[k] = v } }
export const webUtils = { getPathForFile: () => '' }
;(window as any).__afarPush = (c: string, ...a: unknown[]) => { for (const l of heard.get(c) ?? []) l({}, ...a) } // bench: what main would send
