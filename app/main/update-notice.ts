// Main's side of the update notice: hands the window the view of the checker's state, puts what stays into the bell, shows the
// Windows notification when the window is not in front, and remembers what was already announced
// (<TETHER_HOME>/update/announced.json), so a version is announced once. Electron comes from outside.
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeAtomic } from '../../src/exec/atomic-write-async.ts'
import { readUpdateState, updateStatePath, type UpdateState } from '../../src/update/state.ts'
import { updateNotices, updateView, type UpdateNotice, type UpdateView } from '../shared/update-notice.ts'

const KEPT = 50

export interface UpdateNotifierDeps {
  home: string
  current: string
  send(view: UpdateView): void
  addToBell(id: string, label: string): void
  windowInFront(): boolean
  /** The bell's mute, or system notifications turned off. */
  quiet(): boolean
  osNotify(title: string, body: string): void
  log?: (message: string) => void
}

export class UpdateNotifier {
  private readonly deps: UpdateNotifierDeps
  private readonly path: string
  private announced: Promise<string[]> | undefined
  private writing: Promise<void> = Promise.resolve()
  /** The cards already announced in this run: they are due again at the next start. */
  private readonly belled = new Set<string>()
  private readonly notified = new Set<string>()

  constructor(deps: UpdateNotifierDeps) {
    this.deps = deps
    this.path = join(deps.home, 'update', 'announced.json')
  }

  async view(state?: UpdateState): Promise<UpdateView> {
    let found = state
    try { found ??= await readUpdateState(updateStatePath(this.deps.home)) } catch (e) {
      this.deps.log?.(`atualizações: o estado não foi lido: ${(e as Error).message}`)
    }
    return updateView(found, this.deps.current)
  }

  /** A check ended. */
  async publish(state: UpdateState): Promise<void> {
    const view = await this.view(state)
    this.deps.send(view)
    for (const n of updateNotices(view)) {
      if (n.type === 'card' && !this.belled.has(n.key)) {
        this.belled.add(n.key)
        this.deps.addToBell(`update:${n.key}`, n.title)
      }
      await this.notify(n)
    }
  }

  private async notify(n: UpdateNotice): Promise<void> {
    if (this.notified.has(n.key) || this.deps.windowInFront() || this.deps.quiet()) return
    this.notified.add(n.key)
    if (n.type === 'toast' && !await this.claim(`os:${n.key}`)) return
    this.deps.osNotify(n.title, n.body)
  }

  /** True the first time a key is asked for, across restarts. */
  async claim(key: string): Promise<boolean> {
    this.announced ??= readFile(this.path, 'utf8')
      .then(t => { const v: unknown = JSON.parse(t); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] })
      .catch(() => [])
    const list = await this.announced
    if (list.includes(key)) return false
    list.push(key)
    list.splice(0, list.length - KEPT)
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.path), { recursive: true })
      await writeAtomic(`${this.path}.${process.pid}.tmp`, this.path, JSON.stringify(list) + '\n')
    }).catch(e => { this.deps.log?.(`atualizações: o aviso dado não foi gravado: ${(e as Error).message}`) })
    await this.writing
    return true
  }
}
