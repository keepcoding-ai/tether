// What an MCP host of the daemon (mcp-http.ts) keeps on disk so the panes a next tetherd ADOPTS get their tools back: the
// port, and per slot the sha256 digest of its bearer plus the little its owner needs to make the slot's server again. Never
// the key, and nothing secret in `data` (the owner's rule: names, paths and flags only). An agent's CLI reconnects by itself
// when the same port takes the same key again.
//
// `<home>/mcp-hosts/<server>.json`, in a folder that is the owner's alone (ensurePrivateDirAsync before the first write, and
// before a read that is to be trusted). Asynchronous only, temp + rename, one write at a time; each write takes the state as
// it is when it starts, so a late one never brings back a digest revoked meanwhile. A host with no slot has no file.
import { dirname, join } from 'node:path'
import { ensurePrivateDirAsync } from '../core/private-dir-core.ts'
import { SLOT_ID_RE } from '../core/store-model.ts'
import { fsIo } from './ext-io.ts'

export interface SavedSlot {
  /** sha256 of the slot's bearer, hex. */
  sha256: string
  /** A client initialized under this grant: only then the slot has something to lose. */
  seen?: true
  /** What the owner needs to make the slot's server again. Not secret. */
  data?: Record<string, unknown>
}
export interface SavedHost { v: 1; port: number; slots: Record<string, SavedSlot> }

export const mcpStateFileOf = (home: string, server: string): string => join(home, 'mcp-hosts', `${server}.json`)

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The file's content, all of it valid; anything else throws. */
export function parseSavedHost(text: string): { port: number; slots: Map<string, SavedSlot> } {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw new Error('não é JSON') }
  if (!isObject(raw) || raw.v !== 1) throw new Error('versão desconhecida')
  const port = raw.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('porta inválida')
  if (!isObject(raw.slots)) throw new Error('slots inválidos')
  const slots = new Map<string, SavedSlot>()
  for (const [id, s] of Object.entries(raw.slots)) {
    if (!SLOT_ID_RE.test(id) || !isObject(s) || typeof s.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(s.sha256)
      || (s.seen !== undefined && s.seen !== true) || (s.data !== undefined && !isObject(s.data))) throw new Error('slot inválido')
    slots.set(id, { sha256: s.sha256, ...(s.seen ? { seen: true } : {}), ...(s.data ? { data: s.data } : {}) })
  }
  return { port, slots }
}

/** Of `source` (a launch env, or what was saved of one), only the variables named, and only the text ones. */
export function pickEnv(source: unknown, names: readonly string[]): Record<string, string> {
  const from = isObject(source) ? source : {}
  return Object.fromEntries(names.flatMap((n) => (typeof from[n] === 'string' ? [[n, from[n]]] : [])))
}

const writing = new Set<Promise<void>>()
/** The writes under way in this process are on disk (tetherd closing: the revokes of the agents it stopped). */
export async function settleMcpState(): Promise<void> { await Promise.all([...writing]) }

export class McpStateFile {
  private readonly home: () => string | undefined
  private readonly server: string
  private readonly snapshot: () => SavedHost | undefined
  private readonly log: (msg: string) => void
  private dirty = false
  private running: Promise<void> | undefined

  /** `home`: undefined while it is not known (nothing is read or written). `snapshot`: the state to keep, asked at each write; undefined = nothing to keep (the file goes). */
  constructor(home: () => string | undefined, server: string, snapshot: () => SavedHost | undefined, log: (msg: string) => void) {
    this.home = home
    this.server = server
    this.snapshot = snapshot
    this.log = log
  }

  /** What the last tetherd left; undefined when there is none, or none to trust (logged). */
  async read(): Promise<ReturnType<typeof parseSavedHost> | undefined> {
    const home = this.home()
    if (home === undefined) return undefined
    const file = mcpStateFileOf(home, this.server)
    try {
      if (!await fsIo.exists(file)) return undefined
      await ensurePrivateDirAsync(dirname(file))
      return parseSavedHost(await fsIo.readText(file))
    } catch (e) {
      this.log(`estado do servidor MCP ignorado (${e instanceof Error ? e.message : String(e)})`)
      return undefined
    }
  }

  /** The state changed: written soon, the last state winning. */
  save(): void {
    this.dirty = true
    if (this.running) return
    const run = (async () => {
      while (this.dirty) { this.dirty = false; await this.write() }
      this.running = undefined
    })()
    this.running = run
    writing.add(run)
    void run.then(() => writing.delete(run))
  }

  async flush(): Promise<void> { await this.running }

  private async write(): Promise<void> {
    const home = this.home()
    if (home === undefined) return
    const file = mcpStateFileOf(home, this.server)
    try {
      if (this.snapshot()) await ensurePrivateDirAsync(dirname(file))
      const state = this.snapshot()
      if (state) await fsIo.writeTextAtomic(file, JSON.stringify(state) + '\n')
      else await fsIo.rm(file)
    } catch (e) {
      this.log(`estado do servidor MCP não gravado (${e instanceof Error ? e.message : String(e)}); os agentes perdem as ferramentas se o tetherd for trocado`)
      // An older state must not outlive a failed write: it may hold a digest revoked since.
      await fsIo.rm(file).catch(() => undefined)
    }
  }
}
