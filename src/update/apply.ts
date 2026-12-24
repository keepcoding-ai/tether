// Applies the update the checker found, only when the person asks: stage the version (stage.ts), wait for the agents to stop
// ("quando pararem"), take the baton from tetherd (handoff.ts), switch current.json and start the launcher again, which opens
// the new version and watches its health (launcher.ts). Each step goes to state.json, so the next start resumes it. No
// Electron: what stops, hands over and relaunches comes from outside.
import type { SlotState } from '../daemon/protocol.ts'
import { pickAsset, pickLayer } from './asset.ts'
import { clearHandoff } from './handoff.ts'
import { isDir, readCurrent, switchCurrent, versionDir, writeCurrent, type Current } from './layout.ts'
import { acquireUpdateLock, stageUpdate, type StageOptions } from './stage.ts'
import { readUpdateState, updateStatePath, updateUpdateState, type ApplyMode, type UpdateApply } from './state.ts'

export const IDLE_POLL_MS = 5_000

export type ApplyErrorCode = 'not-asked' | 'nothing' | 'stale' | 'bad' | 'no-asset' | 'no-previous' | 'busy'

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
  return slots.some(holds)
}

function holds(s: Pick<SlotState, 'kind' | 'turn' | 'status' | 'ptyHost'>): boolean {
  return (s.kind !== 'shell' && (s.turn === 'busy' || s.status === 'starting' || s.status === 'queued'))
    || ((s.status === 'running' || s.status === 'starting') && !s.ptyHost)
}

/** The names of who mustWait waits for. */
export function holders(slots: readonly SlotState[]): string[] {
  return slots.filter(holds).map(s => s.name || s.title || (s.kind === 'shell' ? 'um terminal' : s.slotId.slice(0, 8)))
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
  /** Whether the apply must wait, or who it waits for (holders over tetherd's list). A rejection counts as busy. */
  busy(): boolean | string[] | Promise<boolean | string[]>
  /** The apply record was written. */
  onChange?: (record: UpdateApply) => void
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
  /** The launcher could not write in the install: an interrupted apply is not gone on with. */
  unwritable?: boolean
}

const OVER = new Set<UpdateApply['step']>(['done', 'failed', 'cancelled'])

export class Updater {
  private readonly deps: UpdaterDeps
  private readonly path: string
  private running: Promise<UpdateApply> | undefined
  private kind: UpdateApply['kind']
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
    if (this.running) return this.join(undefined, mode)
    return this.begin(undefined, mode, async () => this.run(await this.plan(mode)))
  }

  /** The person asked to go back to the previous version: apply's road, with nothing to download and nothing marked bad. */
  rollback(request: { by: 'person'; mode?: ApplyMode }): Promise<UpdateApply> {
    if (request?.by !== 'person') return Promise.reject(new ApplyError('not-asked', 'só a pessoa pede a volta'))
    const mode = request.mode ?? 'when-idle'
    if (this.running) return this.join('rollback', mode)
    return this.begin('rollback', mode, async () => this.run(await this.planBack(mode)))
  }

  /** The one in course, when it is of the kind asked. */
  private join(kind: UpdateApply['kind'], mode: ApplyMode): Promise<UpdateApply> {
    if (this.kind !== kind) return Promise.reject(new ApplyError('busy', 'outra troca de versão está em andamento; cancele-a primeiro'))
    if (mode === 'now') { this.mode = 'now'; this.wake?.() }
    return this.running!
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
    if (!record || record.root !== this.deps.root) return record
    const state = await readCurrent(this.deps.root)
    // `done` is written before the health proof: a launcher that went back afterwards left the version in `bad`.
    const reverted = record.step === 'done' && this.deps.current !== record.version && state?.bad.includes(record.version)
    if (OVER.has(record.step) && !reverted) return record
    if (this.deps.current === record.version) return this.write(record, 'done')
    if (state?.bad.includes(record.version)) {
      return this.write(record, 'failed', { code: 'reverted', message: `a ${record.version} não confirmou que subiu; voltei para a ${this.deps.current}` })
    }
    if (this.deps.current !== record.from) return this.write(record, 'failed', { code: 'stale', message: `a atualização era da ${record.from}, e roda a ${this.deps.current}` })
    // Going on would relaunch into a launcher that cannot write, which opens this version again.
    if (this.deps.unwritable) return this.write(record, 'failed', { code: 'unwritable', message: 'não consegui gravar na pasta de instalação' })
    return this.begin(record.kind, record.mode, async () => {
      // Nothing was switched, so a baton note on disk is of an apply that died: under it this version's tetherd refuses to
      // start, and the wait below would ask a tetherd that never comes.
      await clearHandoff(this.deps.home)
      await this.deps.holdDaemon(false)
      return this.run(record)
    })
  }

  private begin(kind: UpdateApply['kind'], mode: ApplyMode, run: () => Promise<UpdateApply>): Promise<UpdateApply> {
    this.kind = kind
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
    const layer = pickLayer(result.layers?.app ?? [], { node: nodeAsset })
    return { root, from: current, version, asset, ...(layer ? { layer } : {}), mode, step: 'staging', at: this.stamp() }
  }

  private async planBack(mode: ApplyMode): Promise<UpdateApply> {
    const { root, current } = this.deps
    const installed = await readCurrent(root)
    if (installed?.current !== current) throw new ApplyError('stale', `a instalação já está na ${installed?.current}: feche o Tether e abra de novo`)
    const version = installed.previous
    if (!version || version === current || !(await isDir(versionDir(root, version)))) throw new ApplyError('no-previous', 'não há versão anterior nesta máquina para voltar')
    if (installed.bad.includes(version)) throw new ApplyError('bad', `a versão ${version} já falhou nesta máquina`)
    return { root, from: current, version, kind: 'rollback', mode, step: 'waiting', at: this.stamp() }
  }

  private async write(record: UpdateApply, step: UpdateApply['step'], error?: UpdateApply['error']): Promise<UpdateApply> {
    const next: UpdateApply = { ...record, mode: this.running ? this.mode : record.mode, step, at: this.stamp() }
    delete next.error
    if (step !== 'waiting') delete next.waiting
    if (error) next.error = error
    await updateUpdateState(this.path, before => before && { ...before, apply: next })
    this.deps.onChange?.(next)
    return next
  }

  private stamp(): string {
    return (this.deps.now?.() ?? new Date()).toISOString()
  }

  private async run(record: UpdateApply): Promise<UpdateApply> {
    const { root, fetch, log, stage = stageUpdate } = this.deps
    const { version, asset, layer, from } = record
    let at = record
    try {
      if (asset) {
        at = await this.write(at, 'staging')
        const over = layer ? { layer: { asset: layer, base: versionDir(root, from) } } : {}
        await stage({ root, version, asset, ...over, statePath: this.path, ...(fetch ? { fetch } : {}), ...(log ? { log } : {}) })
      }
      for (;;) {
        // Downloading disturbs no one; the wait comes right before the baton, when the agents' state matters.
        if (this.mode === 'when-idle' && !this.cancelled) at = await this.write(at, 'waiting')
        await this.idle(async waiting => { at = await this.write({ ...at, waiting }, 'waiting') })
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

  /** Returns once nothing is to be waited for, the mode became `now`, or the apply was cancelled. `held` says who holds it, each time that changes. */
  private async idle(held: (names: string[]) => Promise<void>): Promise<void> {
    let said = ''
    while (this.mode === 'when-idle' && !this.cancelled) {
      let busy: boolean | string[] = true
      try { busy = await this.deps.busy() } catch (e) { this.deps.log?.(`atualizações: não sei se há agente ocupado: ${(e as Error).message}`) }
      if (!(Array.isArray(busy) ? busy.length : busy) || this.cancelled || (this.mode as ApplyMode) === 'now') return
      const names = Array.isArray(busy) ? busy : []
      if (names.join('\n') !== said) { said = names.join('\n'); await held(names) }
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
