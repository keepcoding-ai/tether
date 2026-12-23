// Applies the update the checker found, only when the person asks: stage the version (stage.ts), wait for the agents to stop
// ("quando pararem"), take the baton from tetherd (handoff.ts), switch current.json and start the launcher again, which opens
// the new version and watches its health (launcher.ts). Each step goes to state.json, so the next start resumes it. No
// Electron: what stops, hands over and relaunches comes from outside.
import type { SlotState } from '../daemon/protocol.ts'
import { pickAsset } from './asset.ts'
import { clearHandoff } from './handoff.ts'
import { readCurrent, switchCurrent, writeCurrent, type Current } from './layout.ts'
import { acquireUpdateLock, stageUpdate, type StageOptions } from './stage.ts'
import { readUpdateState, updateStatePath, updateUpdateState, type ApplyMode, type UpdateApply } from './state.ts'

export const IDLE_POLL_MS = 5_000

export type ApplyErrorCode = 'not-asked' | 'nothing' | 'stale' | 'bad' | 'no-asset'

export class ApplyError extends Error {
  readonly code: ApplyErrorCode
  constructor(code: ApplyErrorCode, message: string) {
    super(message)
    this.name = 'ApplyError'
    this.code = code
  }
}

/**
 * What "quando pararem" waits for: an agent with work in course (a turn, its background subagents included, or a launch), or
 * any live pane inside tetherd, which would die in the handoff. An idle shell in tether-ptyd does not count.
 */
export function mustWait(slots: readonly Pick<SlotState, 'kind' | 'turn' | 'status' | 'ptyHost'>[]): boolean {
  return slots.some(s => (s.kind !== 'shell' && (s.turn === 'busy' || s.status === 'starting' || s.status === 'queued'))
    || ((s.status === 'running' || s.status === 'starting') && !s.ptyHost))
}

export interface UpdaterDeps {
  /** The versioned install (layout.ts). */
  root: string
  /** TETHER_HOME. */
  home: string
  /** The running version. */
  current: string
  /** The install carries resources/node. */
  nodeAsset: boolean
  /** Whether the apply must wait (mustWait over tetherd's list). A rejection counts as busy. */
  busy(): boolean | Promise<boolean>
  /** True: this process starts and reconnects to no tetherd until false. */
  holdDaemon(held: boolean): void | Promise<void>
  /** The running tetherd leaves for version `to` (handoff.ts requestHandoff). */
  handoff(to: string): Promise<unknown>
  /** Starts the launcher and lets this process leave; rejects when the launcher did not start. */
  relaunch(): Promise<void>
  stage?: (options: StageOptions) => Promise<unknown>
  fetch?: typeof globalThis.fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
  log?: (message: string) => void
}

const OVER = new Set<UpdateApply['step']>(['done', 'failed', 'cancelled'])

export class Updater {
  private readonly deps: UpdaterDeps
  private readonly path: string
  private running: Promise<UpdateApply> | undefined
  private mode: ApplyMode = 'when-idle'
  private cancelled = false
  /** Past this, cancel is too late: the baton is being passed. */
  private committed = false
  private wake: (() => void) | undefined

  constructor(deps: UpdaterDeps) {
    this.deps = deps
    this.path = updateStatePath(deps.home)
  }

  /**
   * The person asked (the UI's or the CLI's call; an agent never applies). Resolves when the launcher was started, or with
   * the record of the failure or the cancel; rejects with ApplyError when there is nothing to apply. While one is in course
   * the same one is returned, and `now` ends its wait.
   */
  apply(request: { by: 'person'; mode?: ApplyMode }): Promise<UpdateApply> {
    if (request?.by !== 'person') return Promise.reject(new ApplyError('not-asked', 'só a pessoa pede a atualização'))
    const mode = request.mode ?? 'when-idle'
    if (this.running) {
      if (mode === 'now') { this.mode = 'now'; this.wake?.() }
      return this.running
    }
    return this.begin(mode, async () => this.run(await this.plan(mode)))
  }

  /** Gives up the apply in course; false when there is none or it already passed the baton. */
  cancel(): boolean {
    if (!this.running || this.committed) return false
    this.cancelled = true
    this.wake?.()
    return true
  }

  /** At start: closes the record of an apply that ended in a relaunch, or goes on with one that was interrupted. */
  async resume(): Promise<UpdateApply | undefined> {
    if (this.running) return this.running
    const record = (await readUpdateState(this.path))?.apply
    if (!record || record.root !== this.deps.root || OVER.has(record.step)) return record
    if (this.deps.current === record.version) return this.write(record, 'done')
    const state = await readCurrent(this.deps.root)
    if (state?.bad.includes(record.version)) {
      return this.write(record, 'failed', { code: 'reverted', message: `a ${record.version} não confirmou que subiu; voltei para a ${this.deps.current}` })
    }
    if (this.deps.current !== record.from) return this.write(record, 'failed', { code: 'stale', message: `a atualização era da ${record.from}, e roda a ${this.deps.current}` })
    return this.begin(record.mode, () => this.run(record))
  }

  private begin(mode: ApplyMode, run: () => Promise<UpdateApply>): Promise<UpdateApply> {
    this.mode = mode
    this.cancelled = false
    this.committed = false
    this.running = run().finally(() => { this.running = undefined })
    return this.running
  }

  private async plan(mode: ApplyMode): Promise<UpdateApply> {
    const { root, current, nodeAsset } = this.deps
    const found = await readUpdateState(this.path)
    const result = found?.current === current ? found.result : undefined
    if (!result?.version || result.kind === 'none' || result.kind === 'unknown') throw new ApplyError('nothing', 'não há versão nova para aplicar')
    const version = result.version
    const installed = await readCurrent(root)
    if (installed?.current !== current && installed?.current !== version) {
      throw new ApplyError('stale', `a instalação já está na ${installed?.current}: feche o Tether e abra de novo`)
    }
    if (installed.bad.includes(version)) throw new ApplyError('bad', `a versão ${version} já falhou nesta máquina`)
    const asset = pickAsset(result.assets ?? [], { node: nodeAsset })
    if (!asset) throw new ApplyError('no-asset', `o canal não traz o pacote da ${version} para esta instalação`)
    return { root, from: current, version, asset, mode, step: 'staging', at: this.stamp() }
  }

  private async write(record: UpdateApply, step: UpdateApply['step'], error?: UpdateApply['error']): Promise<UpdateApply> {
    const next: UpdateApply = { ...record, mode: this.running ? this.mode : record.mode, step, at: this.stamp() }
    delete next.error
    if (error) next.error = error
    await updateUpdateState(this.path, before => before && { ...before, apply: next })
    return next
  }

  private stamp(): string {
    return (this.deps.now?.() ?? new Date()).toISOString()
  }

  private async run(record: UpdateApply): Promise<UpdateApply> {
    const { root, fetch, log, stage = stageUpdate } = this.deps
    const { version, asset } = record
    let at = record
    try {
      at = await this.write(at, 'staging')
      await stage({ root, version, asset, statePath: this.path, ...(fetch ? { fetch } : {}), ...(log ? { log } : {}) })
      for (;;) {
        // Downloading disturbs no one; the wait comes right before the baton, when the agents' state matters.
        if (this.mode === 'when-idle' && !this.cancelled) at = await this.write(at, 'waiting')
        await this.idle()
        if (this.cancelled) return await this.write(at, 'cancelled')
        this.committed = true
        try {
          return await this.switchOver(at, step => { at = step })
        } catch (e) {
          // A pane appeared inside tetherd after the wait: "quando pararem" waits again, "agora" says why.
          if ((e as { code?: unknown }).code !== 'handoff-refused' || (this.mode as ApplyMode) !== 'when-idle') throw e
          this.committed = false
          log?.(`atualizações: ${(e as Error).message}; esperando`)
          await this.pause()
        }
      }
    } catch (e) {
      const code = (e as { code?: unknown }).code
      log?.(`atualizações: a ${version} não foi aplicada: ${(e as Error).message}`)
      return await this.write(at, 'failed', { code: typeof code === 'string' ? code : 'unknown', message: (e as Error).message })
    }
  }

  /** The baton, the switch of current.json and the launcher. A failure puts all three back before it is thrown. */
  private async switchOver(record: UpdateApply, reached: (record: UpdateApply) => void): Promise<UpdateApply> {
    const { root, home } = this.deps
    const { version } = record
    let at = await this.write(record, 'handoff')
    reached(at)
    const unlock = await acquireUpdateLock(root)
    let before: Current | undefined
    try {
      before = await readCurrent(root)
      await this.deps.holdDaemon(true)
      await this.deps.handoff(version)
      reached(at = await this.write(at, 'switching'))
      if (before && before.current !== version) await writeCurrent(root, { ...before, pending: version })
      await switchCurrent(root, version)
      await unlock() // the launcher judges nothing without the lock
      reached(at = await this.write(at, 'relaunching'))
      await this.deps.relaunch()
      return at
    } catch (e) {
      // Back to where it was: current.json, the note and this process' tetherd.
      if (before) await writeCurrent(root, before)
      await clearHandoff(home)
      await this.deps.holdDaemon(false)
      throw e
    } finally {
      await unlock()
    }
  }

  /** Returns once nothing is to be waited for, the mode became `now`, or the apply was cancelled. */
  private async idle(): Promise<void> {
    while (this.mode === 'when-idle' && !this.cancelled) {
      let busy = true
      try { busy = await this.deps.busy() } catch (e) { this.deps.log?.(`atualizações: não sei se há agente ocupado: ${(e as Error).message}`) }
      if (!busy || this.cancelled || (this.mode as ApplyMode) === 'now') return
      await this.pause()
    }
  }

  /** One poll interval, ended early by `now` or a cancel. */
  private pause(): Promise<void> {
    const { sleep } = this.deps
    return new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = (): void => { clearTimeout(timer); this.wake = undefined; resolve() }
      this.wake = done
      if (sleep) void sleep(IDLE_POLL_MS).then(done)
      else timer = setTimeout(done, IDLE_POLL_MS)
    })
  }
}
