// The checker of the signed update channel: downloads <url> and <url>.sig, verifies them (manifest.ts) and records what they
// mean for the running version (state.ts). It only tells: applying an update is still the install line. Lives in the Electron
// main (the only bundle with the public key); fetch, clock, timers, randomness and the state's place come from outside.
import { assess, ManifestError, verifyChannel, type Assessment, type Manifest } from './manifest.ts'
import { inRollout } from './rollout.ts'
import { readUpdateState, updateStatePath, updateUpdateState, type UpdateDisabled, type UpdateErrorCode, type UpdateResult, type UpdateState } from './state.ts'

export const FETCH_TIMEOUT_MS = 15_000
export const FIRST_CHECK_MIN_MS = 10_000
export const FIRST_CHECK_MAX_MS = 60_000
export const CHECK_EVERY_MS = 4 * 3_600_000
export const CHECK_JITTER_MS = 15 * 60_000
/** Wait after the first failure to reach the channel; it doubles up to CHECK_EVERY_MS. */
export const RETRY_FIRST_MS = 30 * 60_000
/** A cache in front of the channel may serve a new manifest beside the old signature: both are fetched again, once, after this (just past the 300 s the cache keeps a file). */
export const SIGNATURE_RETRY_MS = 310_000

export type UpdateFetch = (url: string, init: { signal: AbortSignal; cache: 'no-store' }) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>

export interface UpdateTimers {
  set(run: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface UpdateCheckerDeps {
  /** TETHER_HOME: the state goes to <home>/update/state.json. */
  home: string
  /** The running version. */
  current: string
  /** Read at each check, so a change of the settings holds from the next one. */
  channel: () => string
  url: () => string
  /** The versions that failed on this machine (layout.ts `bad`): never offered. */
  bad?: () => Promise<readonly string[]>
  publicKeys: string[]
  /** The app runs from a clone of the source (app/shared/unpacked-path.ts runsFromSource). */
  fromSource: boolean
  fetch: UpdateFetch
  now?: () => Date
  random?: () => number
  timers?: UpdateTimers
  log?: (message: string) => void
}

const realTimers: UpdateTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

class Unreachable extends Error {
  readonly code: UpdateErrorCode
  constructor(code: UpdateErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export class UpdateChecker {
  private readonly deps: UpdateCheckerDeps
  private readonly path: string
  private readonly timers: UpdateTimers
  private readonly listeners = new Set<(state: UpdateState) => void>()
  private readonly aborts = new Set<AbortController>()
  private timer: unknown
  private running: Promise<UpdateState | undefined> | undefined
  private started = false
  private stopped = false
  /** Failures in a row to reach the channel. */
  private failures = 0

  constructor(deps: UpdateCheckerDeps) {
    this.deps = deps
    this.path = updateStatePath(deps.home)
    this.timers = deps.timers ?? realTimers
  }

  /** Why no check is ever made; undefined when checks are on. */
  get disabled(): UpdateDisabled | undefined {
    if (this.deps.publicKeys.length === 0) return 'sem chave'
    return this.deps.fromSource ? 'roda do fonte' : undefined
  }

  /** Schedules the first check, shortly after the app opened. Disabled: only records why. */
  start(): void {
    if (this.started || this.stopped) return
    this.started = true
    if (this.disabled) { void this.checkNow(); return }
    const random = this.deps.random ?? Math.random
    this.schedule(FIRST_CHECK_MIN_MS + random() * (FIRST_CHECK_MAX_MS - FIRST_CHECK_MIN_MS))
  }

  stop(): void {
    this.stopped = true
    this.unschedule()
    for (const a of this.aborts) a.abort()
  }

  /** Called after each check with the state it recorded. Returns the way to stop listening. */
  onResult(listener: (state: UpdateState) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Checks now (one at a time: a check in flight is shared). Never rejects; undefined when nothing could be recorded. */
  checkNow(): Promise<UpdateState | undefined> {
    this.running ??= this.cycle().finally(() => { this.running = undefined })
    return this.running
  }

  private async cycle(): Promise<UpdateState | undefined> {
    this.unschedule()
    let state: UpdateState | undefined
    try { state = await this.check() } catch (e) {
      this.deps.log?.(`atualizações: a checagem falhou: ${(e as Error).message}`)
    }
    if (this.stopped) return state
    if (state) for (const listener of [...this.listeners]) {
      try { listener(state) } catch (e) { this.deps.log?.(`atualizações: um ouvinte falhou: ${(e as Error).message}`) }
    }
    if (this.started && !this.disabled) this.schedule(this.nextDelay())
    return state
  }

  private nextDelay(): number {
    if (this.failures > 0) return Math.min(RETRY_FIRST_MS * 2 ** (this.failures - 1), CHECK_EVERY_MS)
    const random = this.deps.random ?? Math.random
    return CHECK_EVERY_MS + (random() * 2 - 1) * CHECK_JITTER_MS
  }

  private schedule(ms: number): void {
    this.unschedule()
    this.timer = this.timers.set(() => { this.timer = undefined; void this.checkNow() }, Math.round(ms))
  }

  private unschedule(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer)
    this.timer = undefined
  }

  private async check(): Promise<UpdateState | undefined> {
    const { current } = this.deps
    const channel = this.deps.channel()
    const url = this.deps.url()
    const before = await readUpdateState(this.path)
    // The sequence belongs to the address it came from; the result, also to the version it was judged against.
    const sameUrl = before?.url === url
    const state: UpdateState = {
      v: 1, channel, url, current,
      ...(sameUrl && before.lastCheck !== undefined ? { lastCheck: before.lastCheck } : {}),
      ...(sameUrl && before.lastSequence !== undefined ? { lastSequence: before.lastSequence } : {}),
      result: sameUrl && before.current === current ? before.result : { kind: 'unknown' },
    }
    const disabled = this.disabled
    if (disabled) return this.record({ ...state, disabled })

    let manifest: Manifest
    try {
      manifest = await this.fetchManifest(url)
    } catch (e) {
      if (this.stopped) return undefined
      const at = this.stamp()
      state.lastCheck = at
      if (e instanceof ManifestError) return this.refuse(state, e.code, e.message, at)
      this.failures++
      const code = e instanceof Unreachable ? e.code : 'network'
      return this.record({ ...state, lastError: { code, message: (e as Error).message, at } })
    }
    if (this.stopped) return undefined
    const at = this.stamp()
    state.lastCheck = at
    const assessment = assess(manifest, { current, lastSequence: state.lastSequence })
    if (assessment.kind === 'rollback-refused') {
      return this.refuse(state, 'rollback-refused', `o canal entregou um manifesto antigo (sequência ${assessment.sequence}, já vista a ${assessment.lastSequence}); ele foi ignorado`, at)
    }
    this.failures = 0
    if (await this.withheld(manifest, assessment)) return this.record({ ...state, lastSequence: assessment.sequence, result: { kind: 'none' } })
    const result: UpdateResult = { kind: assessment.kind, version: assessment.version }
    if (assessment.notes) result.notes = assessment.notes
    if (manifest.minVersion !== undefined) result.minVersion = manifest.minVersion
    if (manifest.assets) result.assets = manifest.assets
    if (manifest.layers) result.layers = manifest.layers
    return this.record({ ...state, lastSequence: assessment.sequence, result })
  }

  /**
   * Whether the newer version is not for this machine: it failed here before, or the rollout has not reached it. The rollout
   * holds back only an optional update: a blocked or too old running version is offered the way out at once.
   */
  private async withheld(manifest: Manifest, { kind, version }: Extract<Assessment, { version: string }>): Promise<boolean> {
    if (kind === 'none') return false
    try {
      if ((await this.deps.bad?.())?.includes(version)) return true
      return kind === 'available' && !await inRollout(this.deps.home, manifest.rollout)
    } catch (e) {
      this.deps.log?.(`atualizações: a ${version} não foi oferecida: ${(e as Error).message}`)
      return true
    }
  }

  /** A bad signature is only reported when a second fetch of both files, a little later, fails too. */
  private async fetchManifest(url: string): Promise<Manifest> {
    try { return await this.fetchOnce(url) } catch (e) {
      if (this.stopped || !(e instanceof ManifestError) || e.code !== 'signature') throw e
      this.deps.log?.(`atualizações: ${e.message}; nova tentativa em ${SIGNATURE_RETRY_MS / 1000} s`)
      await this.wait(SIGNATURE_RETRY_MS)
      if (this.stopped) throw e
      return this.fetchOnce(url)
    }
  }

  private async fetchOnce(url: string): Promise<Manifest> {
    const bytes = await this.download(url)
    const signature = await this.download(`${url}.sig`)
    return verifyChannel(bytes, signature.toString('utf8'), this.deps.publicKeys)
  }

  /** Waits on the injected timers; stop() ends the wait at once. */
  private wait(ms: number): Promise<void> {
    return new Promise(resolve => {
      const abort = new AbortController()
      const timer = this.timers.set(() => abort.abort(), ms)
      this.aborts.add(abort)
      abort.signal.addEventListener('abort', () => {
        this.timers.clear(timer)
        this.aborts.delete(abort)
        resolve()
      })
    })
  }

  /** The manifest was reached and refused: the previous result stays. */
  private refuse(state: UpdateState, code: UpdateErrorCode, message: string, at: string): Promise<UpdateState> {
    this.failures = 0
    this.deps.log?.(`atualizações: ${message}`)
    return this.record({ ...state, lastError: { code, message, at, security: true } })
  }

  private async record(state: UpdateState): Promise<UpdateState> {
    try {
      // `staging` belongs to stage.ts and `apply` to apply.ts: what is on disk at the time of writing stays.
      return await updateUpdateState(this.path, before => ({
        ...state,
        ...(before?.staging ? { staging: before.staging } : {}),
        ...(before?.apply ? { apply: before.apply } : {}),
      }))
    } catch (e) {
      this.deps.log?.(`atualizações: o estado não foi gravado: ${(e as Error).message}`)
      return state
    }
  }

  private stamp(): string {
    return (this.deps.now?.() ?? new Date()).toISOString()
  }

  private async download(url: string): Promise<Buffer> {
    const abort = new AbortController()
    let timedOut = false
    const timeout = this.timers.set(() => { timedOut = true; abort.abort() }, FETCH_TIMEOUT_MS)
    this.aborts.add(abort)
    try {
      const response = await this.deps.fetch(url, { signal: abort.signal, cache: 'no-store' })
      if (!response.ok) throw new Unreachable('http', `o canal respondeu HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (e) {
      if (timedOut) throw new Unreachable('timeout', `o canal não respondeu em ${FETCH_TIMEOUT_MS / 1000} s`)
      if (e instanceof Unreachable) throw e
      throw new Unreachable('network', `não foi possível alcançar o canal: ${(e as Error).message}`)
    } finally {
      this.timers.clear(timeout)
      this.aborts.delete(abort)
    }
  }
}
