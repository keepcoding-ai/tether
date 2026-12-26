// The app's side of `tether sync` (src/cli/sync.ts): main never runs the engine (test/unit/arch.sync-ratchet.test.ts keeps
// synchronous fs out of its graph, and nothing here imports src/core/sync or src/cli/sync.ts); it starts the CLI as a child,
// `tether sync now --from-app --json`, and keeps the renderer from overwriting the arrangement while the child runs.
// One cycle at a time (a request during a cycle schedules ONE more after it):
//   a. the renderer writes its arrangement now (`tether:flush-layout`, bounded: the cycle goes on without an answer);
//   b. the renderer's `layout:save` calls are HELD while the child runs (only the last one is kept);
//   c. the child runs (bounded by its silence, and by a ceiling; its process tree is killed by pid when it overruns). A long push
//      stops after a while and says there is more: another cycle follows at once, and the held save is written between the two;
//   d. released: the child applied the arrangement -> the held save is dropped and the window reloads; else the held save is written,
//      and the window reloads only when a slot whose pane was waiting for it was born (its terminal attaches on the reload);
//   e. the result stays in memory (getSyncState) and one line goes to the app log (never a URL).
// When: at open (the window waits at most OPEN_WAIT_MS), CHANGE_DEBOUNCE_MS after the last change, every PERIODIC_MS, on
// `tether://sync/now`, and at exit (a detached child, only when something changed since the last good cycle). Nothing runs without
// <home>/sync.json: with sync off the cost is one asynchronous existence check per trigger.
// What an extension writes in its synced folder (api.synced) is a change too: tetherd says so (its `synced-written` event).
// What the child itself writes (settings through the watcher, keybindings through theirs, the reload) is an echo, never a change.
// The runner is pure of Electron: every effect is injected (unit-tested in test/unit/app.sync-runner.test.ts); wireSyncRunner at the
// end binds it to the app's process (node binary, CLI script, executor, window).
import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { withoutAsker } from '../../src/daemon/asker.ts'
import type { Executor } from '../../src/exec/executor.ts'
import { withoutSyncSigns } from '../shared/sync-sign.ts'
import { saveLayoutFile } from './layout-file.ts'

/** The machine-local settings the engine never sends (DEFAULT_LOCAL_SETTINGS of src/core/sync/codecs/settings.ts, copied: main must not import the engine). */
const LOCAL_SETTING_ROOTS = new Set(['window', 'trayNoticeShown', 'extensionState'])

export const OPEN_WAIT_MS = 8_000
export const CHANGE_DEBOUNCE_MS = 30_000
export const PERIODIC_MS = 15 * 60_000
export const FLUSH_WAIT_MS = 3_000
/** A child that says nothing for this long is killed (it signs on its stderr while git works: app/shared/sync-sign.ts). */
export const CHILD_TIMEOUT_MS = 120_000
/** The longest a child may run, whatever it says. */
export const CHILD_CEILING_MS = 10 * 60_000
/** After a cycle that applied something, what its own writes stir up (watchers, the reloaded page) still arrives: ignored this long. */
export const ECHO_MS = 5_000

export const SYNC_ARGS: readonly string[] = ['sync', 'now', '--from-app', '--json']
export const SYNC_EXIT_ARGS: readonly string[] = ['sync', 'now', '--from-app']
/** `tether sync connect <url>` from the app: the same guarded cycle as `now` (flush, hold, reload), started without sync.json. */
export const connectArgs = (url: string): readonly string[] => ['sync', 'connect', url, '--from-app', '--json']
/** `tether sync folder <slot> <dir>` from the app: gives a waiting pane its folder of this machine, in the guarded cycle, with no network. */
export const folderArgs = (slotId: string, folder: string): readonly string[] => ['sync', 'folder', slotId, folder, '--from-app', '--json']
export const DISCONNECT_ARGS: readonly string[] = ['sync', 'disconnect']
/** The sync passphrase's operations (src/cli/sync.ts PASSPHRASE_OPS, copied: main must not import the CLI). */
export const PASSPHRASE_OPS = ['set', 'unlock', 'change', 'forgot'] as const
export type PassphraseOp = typeof PASSPHRASE_OPS[number]
/** `tether sync passphrase <op>`: the secrets go on stdin as JSON, never in the arguments. */
export const passphraseArgs = (op: PassphraseOp): readonly string[] => ['sync', 'passphrase', op, '--stdin', '--json', '--from-app']

/** What a passphrase operation answered: its code and message (the CLI's, never a secret). */
export interface PassphraseOutcome { ok: boolean; code?: string; message: string }

/** `local`: not a sync (nothing pushed or pulled): the last cycle's result and the changes yet to send stay as they are. */
interface Job { args: readonly string[]; requireConfig: boolean; local?: true }
const SYNC_JOB: Job = { args: SYNC_ARGS, requireConfig: true }

export type ChangeKind = 'layout' | 'settings' | 'profiles' | 'keybindings' | 'extensions'

export interface SyncResult {
  at: string
  ok: boolean
  error?: { code: string; message: string }
  /** The engine's report as the CLI printed it (src/core/sync/engine.ts SyncReport); null when there is none. */
  report: { applied?: Partial<Record<string, boolean>>; born?: string[]; more?: boolean } & Record<string, unknown> | null
  /** What started the cycle (abertura, mudança, periódico, link). */
  reason: string
  ms: number
}

export interface SyncState {
  /** <home>/sync.json existed at the last check. */
  connected: boolean
  running: boolean
  last: SyncResult | null
}

/** What the runner needs of a child process (node's ChildProcess fits). */
export interface ChildLike {
  pid?: number | undefined
  /** Present when the child was started with an input (passphrase operations). */
  stdin?: { end(data: string): unknown; on(ev: 'error', fn: (err: Error) => void): unknown } | null
  stdout?: { on(ev: 'data', fn: (chunk: Buffer | string) => void): unknown } | null
  stderr?: { on(ev: 'data', fn: (chunk: Buffer | string) => void): unknown } | null
  once(ev: 'close', fn: (code: number | null) => void): unknown
  once(ev: 'error', fn: (err: Error) => void): unknown
  unref(): void
}

export interface Clock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface SyncRunnerDeps {
  /** Does <home>/sync.json exist? Asynchronous; a rejection counts as no. */
  configExists(): Promise<boolean>
  /**
   * Starts `node <cli> ...args` with the app's home env. detached: stdio ignored, outside the app's tree. `input`: stdin is a
   * pipe the runner writes once and closes (a secret goes there, never in args or env). May throw (no node).
   */
  spawnChild(args: readonly string[], detached: boolean, input?: boolean): ChildLike
  /** Kills a process tree by pid. Never rejects. */
  kill(pid: number): Promise<unknown>
  /** Asks the renderer to write its arrangement now; resolves when it did (or at once without a window). Bounded by the runner. */
  flushLayout(): Promise<unknown>
  /** Writes an arrangement the renderer sent (layout-file.ts saveLayoutFile). */
  writeLayout(layout: unknown): Promise<void>
  /** Reloads the window, if there is one. */
  reload(): void
  /** Leaves a failure the child could not record in <home>/sync-last.json (a terminal waiting on `tether://sync/now` reads it). */
  writeLast?(last: { at: string; ok: false; error: { code: string; message: string }; report: null }): Promise<void>
  log(line: string): void
  clock?: Clock
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>),
}

/** Anything that looks like a URL is cut from what goes to the log. */
export const withoutUrls = (text: string): string => text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').replace(/\b[\w.-]+@[\w.-]+:\S+/g, '<url>')

const lastLine = (text: string): string => text.trim().split(/\r?\n/).filter(Boolean).pop() ?? ''

type Phase = 'idle' | 'flush' | 'hold'

interface ChildOutcome { code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: string }

export class SyncRunner {
  private readonly clock: Clock
  private connected = false
  private running = false
  private last: SyncResult | null = null
  private phase: Phase = 'idle'
  private held: { layout: unknown } | undefined
  private current: Promise<SyncResult | undefined> | undefined
  private next: { reason: string; promise: Promise<SyncResult | undefined>; resolve: (r: SyncResult | undefined) => void } | undefined
  private debounce: unknown
  private periodic: unknown
  private readonly listeners = new Set<(state: SyncState) => void>()
  private stopped = false
  private exited = false
  /** Real changes so far; the cycle that started at seq N covers every change up to N. */
  private changeSeq = 0
  private startSeq = 0
  private syncedSeq = 0
  /** The last good cycle left a part to send. */
  private partial = false
  private duringRun = new Set<ChangeKind>()
  private echo: { kinds: Set<string>; until: number } | undefined
  /** The child printed its own JSON (and so wrote sync-last.json itself). */
  private childWroteLast = false

  private readonly deps: SyncRunnerDeps

  constructor(deps: SyncRunnerDeps) {
    this.deps = deps
    this.clock = deps.clock ?? realClock
  }

  state(): SyncState {
    return { connected: this.connected, running: this.running, last: this.last }
  }

  /** One cycle; a request during a cycle gets the ONE cycle that follows it (requests merge). undefined: sync is off or the runner stopped. */
  run(reason: string): Promise<SyncResult | undefined> {
    if (!this.current) return this.start(reason)
    if (!this.next) {
      let resolve!: (r: SyncResult | undefined) => void
      const promise = new Promise<SyncResult | undefined>(r => { resolve = r })
      this.next = { reason, promise, resolve }
    }
    return this.next.promise
  }

  /** The state changed (connected, running, last); the listener is removed by the function returned. */
  onDidChange(listener: (state: SyncState) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(): void {
    const s = this.state()
    for (const l of [...this.listeners]) { try { l(s) } catch { /* a listener never breaks the cycle */ } }
  }

  /** `tether sync connect <url>` in the guarded cycle, after the cycle in progress (if any). */
  async connect(url: string): Promise<SyncResult | undefined> {
    while (this.current) await this.current
    return this.start('conexão', { args: connectArgs(url), requireConfig: false })
  }

  /**
   * The folder of this machine a waiting pane lives in (`tether sync folder`), under the same guard as a cycle: its slot is
   * created and the window reloads with it. A cycle follows a success. A refusal's message is the person's to read.
   */
  async giveFolder(slotId: string, folder: string): Promise<{ ok: boolean; message?: string }> {
    while (this.current) await this.current
    const r = await this.start('pasta', { args: folderArgs(slotId, folder), requireConfig: true, local: true })
    if (!r) return { ok: false, message: 'a sincronização não está configurada' }
    if (!r.ok) return { ok: false, message: r.error?.message ?? 'não deu para usar a pasta' }
    void this.run('pasta')
    return { ok: true }
  }

  /** `tether sync disconnect` (the files stay); no cycle runs meanwhile. The message is the CLI's one line. */
  async disconnect(): Promise<{ ok: boolean; message: string }> {
    while (this.current) await this.current
    const p = this.runChild(DISCONNECT_ARGS).then(async out => {
      const ok = out.spawnError === undefined && !out.timedOut && out.code === 0
      const message = out.spawnError ?? (out.timedOut ? 'o tether sync disconnect não terminou a tempo' : ok ? lastLine(out.stdout) : (lastLine(out.stderr) || `o tether sync saiu com o código ${String(out.code)}`).replace(/^tether:\s*/, ''))
      this.connected = await this.deps.configExists().catch(() => false)
      if (!this.connected) { this.last = null; this.clearDebounce() }
      this.deps.log(`sync: desconectar: ${ok ? 'ok' : `falhou: ${withoutUrls(message)}`}`)
      return { ok, message }
    })
    this.current = p.then(() => undefined, () => undefined)
    try { return await p } finally { this.settle(); this.emit() }
  }

  /**
   * `tether sync passphrase <op>` with the secrets on the child's stdin; no cycle runs meanwhile, the last cycle's result is
   * left as it was (a wrong passphrase is not a failed sync). The caller runs a cycle after a success.
   */
  async passphrase(op: PassphraseOp, input: string): Promise<PassphraseOutcome> {
    while (this.current) await this.current
    const p = this.runChild(passphraseArgs(op), input).then(out => {
      let doc: unknown
      try { doc = JSON.parse(out.stdout.trim()) } catch { doc = undefined }
      const d = doc && typeof doc === 'object' ? doc as { ok?: unknown; message?: unknown; error?: { code?: unknown; message?: unknown } } : undefined
      let r: PassphraseOutcome
      if (out.spawnError !== undefined) r = { ok: false, code: 'spawn', message: out.spawnError }
      else if (out.timedOut) r = { ok: false, code: 'timeout', message: 'a operação da senha da sincronização não terminou a tempo; nada foi enviado' }
      else if (d && d.ok === true && out.code === 0) r = { ok: true, message: typeof d.message === 'string' ? d.message : '' }
      else if (d && d.error) r = { ok: false, code: String(d.error.code ?? 'error'), message: String(d.error.message ?? '') }
      else r = { ok: false, code: 'child', message: (lastLine(out.stderr) || `o tether sync saiu com o código ${String(out.code)}`).replace(/^tether:\s*/, '') }
      this.deps.log(`sync: senha (${op}): ${r.ok ? 'ok' : `falhou: ${r.code ?? 'error'}`}`)
      return r
    })
    this.current = p.then(() => undefined, () => undefined)
    try { return await p } finally { this.settle(); this.emit() }
  }

  private start(reason: string, job: Job = SYNC_JOB): Promise<SyncResult | undefined> {
    const p = this.cycle(reason, job).catch((err: unknown) => {
      this.deps.log(`sync: ${reason}: erro interno: ${withoutUrls(err instanceof Error ? err.message : String(err))}`)
      this.emit()
      return undefined
    }).finally(() => this.settle())
    this.current = p
    return p
  }

  /** The exclusive slot is free: the merged request (if any) starts. */
  private settle(): void {
    this.current = undefined
    const n = this.next
    this.next = undefined
    if (n) void this.start(n.reason).then(n.resolve)
  }

  private async cycle(reason: string, job: Job): Promise<SyncResult | undefined> {
    if (this.stopped) return undefined
    const was = this.connected
    this.connected = await this.deps.configExists().catch(() => false)
    if (was !== this.connected) this.emit()
    if ((job.requireConfig && !this.connected) || this.stopped) return undefined
    const started = this.clock.now()
    this.running = true
    this.emit()
    this.startSeq = this.changeSeq
    if (!job.local) this.clearDebounce() // the changes so far ride on this cycle
    this.duringRun.clear()
    let result: SyncResult | undefined
    try {
      this.phase = 'flush'
      await this.bounded(this.deps.flushLayout().catch(() => undefined), FLUSH_WAIT_MS)
      this.phase = 'hold'
      const out = await this.runChild(job.args)
      result = this.resultOf(out, reason, started)
    } finally {
      // d. release: always, even when something above threw.
      const applied = result?.report?.applied ?? {}
      const born = !applied.layout && (result?.report?.born?.length ?? 0) > 0
      // Still holding: what the renderer has not saved yet joins the held save, so the reload below loses nothing.
      if (born && !this.stopped) await this.bounded(this.deps.flushLayout().catch(() => undefined), FLUSH_WAIT_MS)
      const held = this.held
      this.held = undefined
      this.phase = 'idle'
      if (applied.layout) {
        if (held) this.deps.log('sync: o arranjo veio de outra máquina; a gravação feita durante a sincronização foi descartada')
        this.deps.reload()
      } else {
        let kept = true
        if (held) try { await this.deps.writeLayout(held.layout) } catch (err) { kept = false; this.deps.log(`sync: gravar o arranjo segurado falhou: ${err instanceof Error ? err.message : String(err)}`) }
        if (born && kept) this.deps.reload()
      }
      this.running = false
      const appliedKinds = new Set(Object.entries(applied).filter(([, v]) => v).map(([k]) => k))
      if (appliedKinds.size) this.echo = { kinds: appliedKinds, until: this.clock.now() + ECHO_MS }
      for (const kind of this.duringRun) if (!appliedKinds.has(kind)) this.registerChange()
      // A held save that reached the disk is the person's own change: it goes in the next cycle.
      if (held && !applied.layout) this.registerChange()
      this.duringRun.clear()
    }
    if (job.local) {
      this.deps.log(this.logLine(result))
      this.emit()
      return result
    }
    this.last = result
    if (result.ok) {
      this.syncedSeq = this.startSeq
      this.partial = result.report?.more === true
      if (this.partial && !this.stopped) void this.run('continuação')
    }
    // connect writes sync.json itself: the link exists from now on (or still does not).
    if (!job.requireConfig) this.connected = await this.deps.configExists().catch(() => false)
    this.deps.log(this.logLine(result))
    if (!result.ok && result.report === null && result.error && this.deps.writeLast && !this.childWroteLast) {
      await this.deps.writeLast({ at: result.at, ok: false, error: result.error, report: null }).catch(() => undefined)
    }
    this.emit()
    return result
  }

  private resultOf(out: ChildOutcome, reason: string, started: number): SyncResult {
    const at = new Date(this.clock.now()).toISOString()
    const ms = this.clock.now() - started
    this.childWroteLast = false
    if (out.spawnError !== undefined) return { at, ok: false, error: { code: 'spawn', message: out.spawnError }, report: null, reason, ms }
    if (out.timedOut) return { at, ok: false, error: { code: 'timeout', message: 'a sincronização parou de responder e foi interrompida; a próxima continua de onde esta parou' }, report: null, reason, ms }
    let doc: unknown
    try { doc = JSON.parse(out.stdout.trim()) } catch { doc = undefined }
    if (doc && typeof doc === 'object' && typeof (doc as { ok?: unknown }).ok === 'boolean') {
      const d = doc as { at?: unknown; ok: boolean; error?: { code?: unknown; message?: unknown }; report?: unknown }
      this.childWroteLast = true
      const error = d.error ? { code: String(d.error.code ?? 'error'), message: String(d.error.message ?? '') } : undefined
      const report = d.report && typeof d.report === 'object' ? d.report as SyncResult['report'] : null
      return { at: typeof d.at === 'string' ? d.at : at, ok: d.ok && out.code === 0, ...(error ? { error } : {}), report, reason, ms }
    }
    const message = lastLine(out.stderr) || `o tether sync saiu com o código ${String(out.code)} sem relatório`
    return { at, ok: false, error: { code: 'child', message: message.replace(/^tether:\s*/, '') }, report: null, reason, ms }
  }

  private logLine(r: SyncResult): string {
    const secs = `${(r.ms / 1000).toFixed(1)} s`
    if (r.ok) {
      const applied = Object.entries(r.report?.applied ?? {}).filter(([, v]) => v).map(([k]) => k)
      return `sync: ${r.reason}: ok em ${secs}${applied.length ? ` (aplicado: ${applied.join(', ')})` : ''}`
    }
    return `sync: ${r.reason}: falhou em ${secs}: ${r.error?.code ?? 'error'}: ${withoutUrls(r.error?.message ?? '')}`
  }

  private runChild(args: readonly string[], input?: string): Promise<ChildOutcome> {
    return new Promise(resolve => {
      let stdout = ''
      let stderr = ''
      let done = false
      let timer: unknown
      let ceiling: unknown
      const finish = (o: Omit<ChildOutcome, 'stdout' | 'stderr'>): void => {
        if (done) return
        done = true
        this.clock.clearTimeout(timer)
        this.clock.clearTimeout(ceiling)
        resolve({ ...o, stdout, stderr: withoutSyncSigns(stderr) })
      }
      let child: ChildLike
      try { child = this.deps.spawnChild(args, false, input !== undefined) } catch (err) {
        finish({ code: null, timedOut: false, spawnError: err instanceof Error ? err.message : String(err) })
        return
      }
      if (input !== undefined) {
        child.stdin?.on('error', () => { /* the child went away early; its exit says so */ })
        child.stdin?.end(input)
      }
      const overrun = (): void => {
        if (done) return
        if (child.pid !== undefined) void this.deps.kill(child.pid)
        finish({ code: null, timedOut: true })
      }
      const heard = (): void => {
        if (done) return
        this.clock.clearTimeout(timer)
        timer = this.clock.setTimeout(overrun, CHILD_TIMEOUT_MS)
      }
      heard()
      ceiling = this.clock.setTimeout(overrun, CHILD_CEILING_MS)
      child.stdout?.on('data', c => { stdout += String(c); heard() })
      child.stderr?.on('data', c => { stderr += String(c); heard() })
      child.once('error', err => finish({ code: null, timedOut: false, spawnError: err.message }))
      child.once('close', code => finish({ code, timedOut: false }))
    })
  }

  private bounded(p: Promise<unknown>, ms: number): Promise<unknown> {
    let timer: unknown
    return Promise.race([p, new Promise(r => { timer = this.clock.setTimeout(() => r(undefined), ms) })]).finally(() => this.clock.clearTimeout(timer))
  }

  // ---- the renderer's saves ----

  /** The `layout:save` handler: written now, or held while the child runs (only the last is kept). */
  saveLayout(layout: unknown): Promise<void> {
    // The app is leaving: nobody would write a save held now.
    if (this.phase === 'hold' && !this.stopped) {
      this.held = { layout }
      return Promise.resolve()
    }
    // The flush's own save is what this cycle sends: not a change.
    if (this.phase === 'idle') this.changed('layout')
    return this.deps.writeLayout(layout)
  }

  // ---- changes ----

  /**
   * Something the person changed: a cycle CHANGE_DEBOUNCE_MS after the last one. Echoes of the sync's own writes are ignored;
   * `extensions` has none (the child writes those files without tetherd), so each one counts, for the push at exit too.
   */
  changed(kind: ChangeKind): void {
    if (this.stopped) { if (kind === 'extensions') this.changeSeq++; return }
    if (this.running) { this.duringRun.add(kind); return }
    if (this.echo && this.clock.now() < this.echo.until && this.echo.kinds.has(kind)) return
    this.registerChange()
  }

  /** settingsStore.onChange: only keys that travel count. */
  settingsChanged(keys: readonly string[]): void {
    if (keys.some(k => !LOCAL_SETTING_ROOTS.has(k.split('.')[0] ?? ''))) this.changed('settings')
  }

  private registerChange(): void {
    this.changeSeq++
    this.clearDebounce()
    if (this.stopped) return
    this.debounce = this.clock.setTimeout(() => { this.debounce = undefined; void this.run('mudança') }, CHANGE_DEBOUNCE_MS)
  }

  private clearDebounce(): void {
    if (this.debounce !== undefined) { this.clock.clearTimeout(this.debounce); this.debounce = undefined }
  }

  // ---- lifecycle ----

  /** At open, before the window: waits for the cycle at most `maxMs` (it goes on afterwards, reloading if it applied the arrangement); starts the periodic cycle. */
  async atOpen(maxMs = OPEN_WAIT_MS): Promise<'done' | 'timeout'> {
    this.schedulePeriodic()
    let timer: unknown
    const outcome = await Promise.race([
      this.run('abertura').then(() => 'done' as const),
      new Promise<'timeout'>(r => { timer = this.clock.setTimeout(() => r('timeout'), maxMs) }),
    ])
    this.clock.clearTimeout(timer)
    if (outcome === 'timeout') this.deps.log(`sync: abertura passou de ${maxMs / 1000} s; a janela abre e a sincronização segue`)
    return outcome
  }

  private schedulePeriodic(): void {
    if (this.stopped) return
    if (this.periodic !== undefined) this.clock.clearTimeout(this.periodic)
    this.periodic = this.clock.setTimeout(() => { this.periodic = undefined; void this.run('periódico'); this.schedulePeriodic() }, PERIODIC_MS)
  }

  /** The app is leaving (before its disk is drained): no more cycles; a save held by a cycle still running is written now. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.clearDebounce()
    if (this.periodic !== undefined) { this.clock.clearTimeout(this.periodic); this.periodic = undefined }
    if (this.held) {
      const { layout } = this.held
      this.held = undefined
      void this.deps.writeLayout(layout).catch(() => undefined)
    }
  }

  /** After the disk was drained: something changed since the last good cycle -> a detached child sends it; never waited for. */
  pushOnExit(): boolean {
    this.stop()
    if (this.exited) return false
    this.exited = true
    const covered = this.running ? this.startSeq : this.syncedSeq
    if (!this.connected || (!this.partial && this.changeSeq <= covered && !this.duringRun.has('extensions'))) return false
    try {
      const child = this.deps.spawnChild(SYNC_EXIT_ARGS, true)
      child.once('error', () => undefined)
      child.unref()
      this.deps.log(`sync: saída: mudanças pendentes, enviadas por um processo destacado${child.pid !== undefined ? ` (pid ${child.pid})` : ''}`)
      return true
    } catch (err) {
      this.deps.log(`sync: saída: não consegui iniciar o envio: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }
}

let registered: SyncRunner | undefined

export function createSyncRunner(deps: SyncRunnerDeps): SyncRunner {
  registered = new SyncRunner(deps)
  return registered
}

/** The app's runner, for the sync extension's main side (extensions/sync/main.ts); undefined before main created it. */
export function getSyncRunner(): SyncRunner | undefined {
  return registered
}

/** For the sync screen (another step): what the app's runner knows now. */
export function getSyncState(): SyncState {
  return registered?.state() ?? { connected: false, running: false, last: null }
}

// ---- the renderer's flush (main side) ----

export const FLUSH_CHANNEL = 'tether:flush-layout'
export const FLUSHED_CHANNEL = 'tether:layout-flushed'

/** One sequence for every flusher: they share the reply channel. */
let flushSeq = 0

/**
 * `tether:flush-layout` to the window, answered by `tether:layout-flushed` with the same id once the renderer saved
 * (app/preload/preload.ts onFlushLayout). Resolves at once without a window, and after `ms` without an answer.
 */
export function rendererLayoutFlusher(
  ipc: { on(channel: string, fn: (e: unknown, id: unknown) => void): unknown },
  target: () => { send(channel: string, id: number): void } | undefined,
  ms = FLUSH_WAIT_MS,
): () => Promise<boolean> {
  const waiting = new Map<number, (ok: boolean) => void>()
  ipc.on(FLUSHED_CHANNEL, (_e, id) => { if (typeof id === 'number') { waiting.get(id)?.(true); waiting.delete(id) } })
  return () => {
    const t = target()
    if (!t) return Promise.resolve(false)
    const id = ++flushSeq
    return new Promise<boolean>(resolve => {
      const timer = setTimeout(() => { waiting.delete(id); resolve(false) }, ms)
      timer.unref?.()
      waiting.set(id, ok => { clearTimeout(timer); resolve(ok) })
      try { t.send(FLUSH_CHANNEL, id) } catch { waiting.delete(id); clearTimeout(timer); resolve(false) }
    })
  }
}

// ---- the app's process ----

/**
 * `node <bin/tether.mjs> ...args`, as tetherd is started (main.ts daemonSpawnOptions): the system Node ≥ 24 (Electron's cannot
 * load the .ts sources), the app's env without ELECTRON_* (TETHER_HOME / TETHER_USER_DIR go through as they are) and without the
 * pane or process it may have been opened from: the app is the person, and an agent's CLI is refused the sync. The node is
 * looked up once (the lookup stats PATH entries synchronously).
 */
export function cliSpawner(o: { node: () => string | undefined; cli: string; cwd: string; env: NodeJS.ProcessEnv }): SyncRunnerDeps['spawnChild'] {
  let node: string | undefined
  return (args, detached, input) => {
    node ??= o.node()
    if (!node) throw new Error('não encontrei o node (≥ 24) para rodar o tether sync: ele precisa estar no PATH, ou em TETHER_NODE')
    const env: NodeJS.ProcessEnv = {}
    for (const [k, v] of Object.entries(withoutAsker(o.env))) if (v !== undefined && !k.startsWith('ELECTRON_')) env[k] = v
    return spawn(node, [o.cli, ...args], {
      cwd: o.cwd, env, windowsHide: true,
      ...(detached ? { detached: true, stdio: 'ignore' as const } : { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] as ['ignore' | 'pipe', 'pipe', 'pipe'] }),
    })
  }
}

/** The runner bound to the app: <home>/sync.json, the CLI of this checkout, the executor for the disk, the window for flush and reload. */
export function wireSyncRunner(o: {
  home: string
  /** bin/tether.mjs of this checkout. */
  cli: string
  node: () => string | undefined
  exec: Executor
  layoutPath: string
  ipc: { on(channel: string, fn: (e: unknown, id: unknown) => void): unknown }
  window: () => { webContents: { send(channel: string, ...args: unknown[]): void; reloadIgnoringCache(): void } } | undefined
  log: (line: string) => void
}): SyncRunner {
  return createSyncRunner({
    configExists: () => access(join(o.home, 'sync.json')).then(() => true, () => false),
    spawnChild: cliSpawner({ node: o.node, cli: o.cli, cwd: o.home, env: process.env }),
    kill: pid => o.exec.run('killTree', [pid]),
    flushLayout: rendererLayoutFlusher(o.ipc, () => o.window()?.webContents),
    writeLayout: layout => saveLayoutFile(o.exec, o.layoutPath, layout),
    reload: () => o.window()?.webContents.reloadIgnoringCache(),
    writeLast: async last => { await o.exec.run('mkdirp', [o.home]); await o.exec.run('writeTextAtomic', [join(o.home, 'sync-last.json'), JSON.stringify(last, null, 2)]) },
    log: o.log,
  })
}
