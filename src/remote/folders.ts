// The folders tetherd offers a device for "+ Novo" and `procs.new` (RR5 B-6): the list, the id of each folder and its label.
// Kept apart from create.ts because the id is a hash (SHA-256, written out here: no node:crypto, so the app's renderer can
// compute it too); the web bundle never imports this module (the device only gives back the id it received).
import { sanitizeDeclaredName } from './content.ts'

/** Ceiling of the list (the rest is dropped: a phone never draws an endless list). */
export const KNOWN_FOLDERS_MAX = 64
const LABEL_MAX = 64

/** The comparison key of a folder: one kind of separator, no trailing one, case folded where the file system ignores it. */
export function folderKey(path: string, caseInsensitive: boolean): string {
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return caseInsensitive ? p.toLowerCase() : p
}

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
  0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
  0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
  0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
  0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

/** SHA-256 of a string (UTF-8), as 64 hex digits. */
export function sha256Hex(text: string): string {
  const data = new TextEncoder().encode(text)
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6)
  padded.set(data)
  padded[data.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor((data.length * 8) / 0x100000000))
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0)
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number]
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) >>> 0
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    const next = [a, b, c, d, e, f, g, hh]
    for (let i = 0; i < 8; i++) h[i] = (h[i]! + next[i]!) >>> 0
  }
  return h.map((x) => x.toString(16).padStart(8, '0')).join('')
}

/**
 * The opaque id of a folder: the first 16 bytes (32 hex digits) of the SHA-256 of its key. The same on tetherd and in the
 * app, never a path on the wire. Not a secret: what makes it safe is that tetherd resolves only an id of its own list, and
 * that no one can make two folders share it.
 */
export function folderId(path: string, caseInsensitive: boolean): string {
  return sha256Hex(folderKey(path, caseInsensitive)).slice(0, 32)
}

/** Where a folder of the list came from: the app's projects, its recent folders, or the folder an agent works in. */
export type FolderOrigin = 'project' | 'recent' | 'agent'

/** A folder of the list: its origin, the agent's name for an agent's folder, its label, its path. */
export interface KnownFolder { id: string; label: string; kind: FolderOrigin; agent?: string; path: string }

/** The folders of the list by what the person kept, then by agent (an agent's entry never hides one of the person's). */
export interface FolderSources {
  pinned: readonly string[]
  recent: readonly string[]
  agents: readonly { path: string; agent: string }[]
}

const clean = (v: unknown): string => (typeof v === 'string' ? sanitizeDeclaredName(v).slice(0, LABEL_MAX) : '')

/**
 * The folders tetherd knows: the person's projects, her recent folders, then the agents' (a repeated id keeps the first, so
 * the person's entry comes before any agent's), once each, at most KNOWN_FOLDERS_MAX. A label is the folder's name; where two
 * folders have the same name, each shows as many segments of its path as tell them apart (the whole path in the last case).
 */
export function knownFolders(src: FolderSources, caseInsensitive: boolean): KnownFolder[] {
  const found: { id: string; kind: FolderOrigin; agent?: string; path: string; segs: string[] }[] = []
  const seen = new Set<string>()
  const add = (path: unknown, kind: FolderOrigin, agent?: string): void => {
    if (typeof path !== 'string' || path === '' || found.length >= KNOWN_FOLDERS_MAX) return
    const id = folderId(path, caseInsensitive)
    if (seen.has(id)) return
    seen.add(id)
    found.push({ id, kind, ...(agent !== undefined ? { agent } : {}), path, segs: folderKey(path, false).split('/').filter(Boolean) })
  }
  for (const p of src.pinned) add(p, 'project')
  for (const p of src.recent) add(p, 'recent')
  for (const a of src.agents) add(a.path, 'agent', clean(a.agent) || 'agente')
  // Segments of each entry's label: grow those that still look the same as another's, until they differ or are whole.
  const depth = found.map(() => 1)
  const text = (i: number): string => {
    const f = found[i]!
    return f.segs.length === 0 ? f.path : f.segs.slice(-depth[i]!).join('/')
  }
  for (;;) {
    const by = new Map<string, number[]>()
    found.forEach((_, i) => { const k = text(i).toLowerCase(); by.set(k, [...(by.get(k) ?? []), i]) })
    let grew = false
    for (const idx of by.values()) {
      if (idx.length < 2) continue
      for (const i of idx) if (depth[i]! < found[i]!.segs.length) { depth[i]!++; grew = true }
    }
    if (!grew) break
  }
  return found.map((f, i) => ({
    id: f.id, kind: f.kind, ...(f.agent !== undefined ? { agent: f.agent } : {}), path: f.path,
    // The tail is what tells entries apart, and the name is always in it: a long label loses its head, not its name.
    label: clean(text(i).slice(-LABEL_MAX)) || '/',
  }))
}
