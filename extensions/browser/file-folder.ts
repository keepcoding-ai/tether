// The folder question on the main side (design "tether-browser-file", M2b step 2a), modelled on the local-network one
// (local-network.ts): an agent's tab of a folder of this computer waits for the person's answer, unless "Sempre para este perfil"
// was chosen before for that real folder. A question waits as long as the person takes; it is cancelled (refused) when the
// connection that asked goes, or the extension does. The same key asking twice for the same folder while a question is open
// shares it. "Sempre" is kept in <TETHER_HOME>/browser/file-folders.json (file-folder-grants.ts), read once and rewritten whole
// (temp file + rename) on each new grant, off the event loop (no synchronous fs: arch.sync-ratchet).
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { profileKeyOf } from './local-network-rules.ts'
import { choiceOf, type FileFolderAsk } from './file-folder-rules.ts'
import { FILE_FOLDERS_FILE, type FileFolderGrants, folderGrantsOf, hasFolderGrant, withFolderGrant } from './file-folder-grants.ts'

export interface FileFolderRequest {
  /** What the question is filed under (the asking connection's key, or the tab's id): `cancel(key)` withdraws it. */
  key: string
  /** The real folder (local-page files.ts `openLocalRoot`). */
  folder: string
  agent: { name: string; profile?: { id: string; name: string } }
}

export interface FileFolderGateOptions {
  /** `<TETHER_HOME>/browser`. */
  dir: string
  /** A new question for the renderer. */
  ask(ask: FileFolderAsk): void
  /** A question that no longer needs an answer. */
  cancelled(id: string): void
  log(msg: string): void
}

interface Pending { ask: FileFolderAsk; key: string; profileKey: string; resolve(ok: boolean): void; promise: Promise<boolean> }

export class FileFolderGate {
  private readonly opts: FileFolderGateOptions
  private readonly file: string
  private grants: Promise<FileFolderGrants> | undefined
  private saving: Promise<void> = Promise.resolve()
  private readonly pending = new Map<string, Pending>()
  private disposed = false

  constructor(opts: FileFolderGateOptions) {
    this.opts = opts
    this.file = join(opts.dir, FILE_FOLDERS_FILE)
  }

  /** Resolves true when the agent may open a page of the folder (once, or because of an earlier "always"), false when refused. */
  async request(req: FileFolderRequest): Promise<boolean> {
    if (this.disposed) return false
    const profileKey = profileKeyOf(req.agent.profile?.id)
    const grants = await this.load()
    if (this.disposed) return false
    if (hasFolderGrant(grants, profileKey, req.folder)) {
      this.opts.log('pasta: permitida sem perguntar (sempre para o perfil)')
      return true
    }
    for (const p of this.pending.values()) if (p.key === req.key && p.ask.folder === req.folder) return p.promise
    const ask: FileFolderAsk = { id: randomUUID(), agent: req.agent.name, folder: req.folder, ...(req.agent.profile ? { profile: req.agent.profile.name } : {}) }
    let resolve!: (ok: boolean) => void
    const promise = new Promise<boolean>(r => { resolve = r })
    this.pending.set(ask.id, { ask, key: req.key, profileKey, resolve, promise })
    this.opts.log('pasta: perguntando à pessoa')
    this.opts.ask(ask)
    return promise
  }

  /** The person's answer; an unknown or already settled id is ignored. */
  answer(id: string, raw: unknown): void {
    const p = this.pending.get(id)
    if (!p) return
    this.pending.delete(id)
    const choice = choiceOf(raw)
    if (choice === 'always') this.save(p.profileKey, p.ask.folder)
    this.opts.log(`pasta: a pessoa ${choice === 'deny' ? 'recusou' : choice === 'once' ? 'permitiu uma vez' : 'permitiu sempre para o perfil'}`)
    p.resolve(choice !== 'deny')
  }

  /** The open questions (the renderer asks for them when it starts). */
  open(): FileFolderAsk[] { return [...this.pending.values()].map(p => p.ask) }

  /** The questions filed under `key` are refused and withdrawn. */
  cancel(key: string): void {
    for (const [id, p] of [...this.pending]) {
      if (p.key !== key) continue
      this.pending.delete(id)
      p.resolve(false)
      this.opts.cancelled(id)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const p of this.pending.values()) p.resolve(false)
    this.pending.clear()
  }

  /** Every grant given so far is on disk (tests). */
  saved(): Promise<void> { return this.saving }

  private load(): Promise<FileFolderGrants> {
    this.grants ??= readFile(this.file, 'utf8').then(text => folderGrantsOf(JSON.parse(text))).catch((): FileFolderGrants => ({ profiles: {} }))
    return this.grants
  }

  /** The grant holds at once for this run; the file follows, one write after the other. */
  private save(profileKey: string, folder: string): void {
    const next = this.load().then(g => withFolderGrant(g, profileKey, folder))
    this.grants = next
    this.saving = this.saving.then(async () => {
      const grants = await next
      try {
        await mkdir(dirname(this.file), { recursive: true })
        const tmp = `${this.file}.${process.pid}.tmp`
        await writeFile(tmp, `${JSON.stringify(grants, null, 2)}\n`)
        await rename(tmp, this.file)
      } catch (e) {
        // The answer still holds for this run; only its memory across restarts is lost.
        this.opts.log(`pasta: não consegui gravar ${FILE_FOLDERS_FILE} (${(e as Error).message})`)
      }
    })
  }
}
