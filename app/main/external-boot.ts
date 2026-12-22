// Electron main's care of the extensions from outside: an extension that is wrong never keeps the app from opening. Main is the
// one writer of settings.json, so every fault ends here, whichever process it happened in: the extension is turned off by the
// same rule as its switch and the cause is kept in faults.json (app/shared/external-faults.ts) for the "Extensões" screen.
//   main's own start    a mark on disk around the code it runs (src/core/ext-boot-mark.ts); one left by a start that never
//                       ended names what this start leaves out
//   the window's start  counted from the moment it asks for the extensions (windowAsked) until it says they are active: past
//                       WINDOW_START_MS, or with its process gone, the one it named last goes off and the page loads again
//   later on            the loose errors of their code in main (guardProcess), and what tetherd tells
// Its channels, used by the window only when one of them is on:
//   extensions:external-step   (invoke) the window is about to run the code of these ids; answered once the mark is on disk
//   extensions:external-ready  (send) they are active; carries the ones that failed there
//   extensions:external-error  (send) a loose error of one, for the log
// No Electron import: main.ts passes ipcMain, the settings and the reload in.
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { EXTENSIONS_DIR, isPlainObject } from '../shared/installed-extensions.ts'
import { ownFaults, stuckReason, type LoadPhase } from '../shared/external-ext.ts'
import { captureThrown } from '../shared/fault-sink.ts'
import { createExternalErrors } from '../shared/external-errors.ts'
import { FAULTS_FILE, faultsText, NO_FAULTS, parseFaults, withFault, withoutFaults, type ExternalReport, type Faults, type FaultProcess, type ReportedFailure } from '../shared/external-faults.ts'
import { BootMarkFile, type BootProcess } from '../../src/core/ext-boot-mark.ts'
import type { InstalledExtension, InstalledExtensions } from '../../src/core/installed-extensions.ts'
import type { Executor } from '../../src/exec/executor.ts'

/** How long the window has, from asking for the extensions, to say they are active. */
export const WINDOW_START_MS = 20_000
/** How long main's loop must have turned after the activation for it to count as alive. */
export const ALIVE_MS = 1_000

export interface ExternalBootDeps {
  home: string
  exec: Pick<Executor, 'run'>
  ipc: {
    handle(channel: string, fn: (event: unknown, ...args: never[]) => unknown): void
    on(channel: string, fn: (event: never, ...args: never[]) => void): void
  }
  log(msg: string): void
  /** Whether it is on for the next one to ask: the choices in settings.json now. */
  isOn(id: string): boolean
  /** Turns it off as its switch does (MainExtensionHost.setEnabled). */
  turnOff(id: string): void
  /** Takes back what it registered in main (MainExtensionHost.discard). */
  discard(id: string, error: string): void
  /** Resolves once settings.json is written. */
  settled(): Promise<void>
  /** Loads the window's page again; `stuck`: its process answers nobody and has to go first. */
  reloadWindow(stuck: boolean): void
  now?(): number
  windowMs?: number
  aliveMs?: number
}

/** The part of `process` that tells the uncaught errors. */
export interface ErrorSource { emit(event: string | symbol, ...args: unknown[]): boolean }

export class ExternalBoot {
  private readonly deps: ExternalBootDeps
  private readonly now: () => number
  private readonly marks: Readonly<Record<Exclude<BootProcess, 'daemon'>, BootMarkFile>>
  private installed: InstalledExtensions = { extensions: [], failed: [] }
  private faults: Faults = NO_FAULTS
  /** The build the next start has of the ones that changed since this one; undefined: none. */
  private readonly next = new Map<string, string | undefined>()
  /** The window's start under way: what it said last that it was about to run. */
  private window: { timer: NodeJS.Timeout; phase?: LoadPhase; ids: readonly string[] } | undefined

  constructor(deps: ExternalBootDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.marks = { main: new BootMarkFile(deps.exec, deps.home, 'main', this.now), window: new BootMarkFile(deps.exec, deps.home, 'window', this.now) }
    deps.ipc.handle('extensions:external-step', (_e, phase: unknown, ids: unknown) => this.windowStep(phase, ids))
    deps.ipc.on('extensions:external-ready', (_e, failed: unknown) => { this.windowReady(failed) })
    deps.ipc.on('extensions:external-error', (_e, text: unknown) => { if (typeof text === 'string') deps.log(`janela: ${text.slice(0, 4_000)}`) })
  }

  /** Before any of their code runs, with them already in the catalog: the causes on disk, and the ones a start that never ended leaves out of this one. */
  async begin(installed: InstalledExtensions): Promise<void> {
    this.installed = installed
    const { exec, home, isOn, settled, log } = this.deps
    if (!installed.extensions.length) return
    this.faults = parseFaults(await exec.run('readText', [join(home, EXTENSIONS_DIR, FAULTS_FILE)]).catch(() => ''))
    this.turnedOn(Object.keys(this.faults.faults).filter(isOn)) // on by an edit of settings.json
    if (!installed.extensions.some(x => x.blocked === undefined)) return
    for (const process of ['main', 'window'] as const) {
      const mark = await this.marks[process].read()
      if (!mark) continue
      const stuck = mark.ids.filter(id => this.runnable(id) && isOn(id))
      log(`extensões de fora: o último início (pid ${mark.pid}) não terminou em ${process}/${mark.phase}; ficam de fora: ${stuck.join(', ') || '—'}`)
      const saved = stuck.map(id => this.fault(process, id, stuckReason(stuck.length)))
      // Both files are written before the mark goes and before any other code runs: it may be the last thing this process does.
      await Promise.all(saved)
      await settled()
      await this.marks[process].remove()
    }
  }

  /** LoadSteps.step of main's own files. */
  readonly step = (phase: LoadPhase, ids: readonly string[]): Promise<void> => this.mark('main', phase, ids)

  /** Main activated its side: their own failures turn them off, and the mark goes once the loop has turned for a while. */
  activated(failed: readonly { id: string; error: string }[]): void {
    for (const f of ownFaults(this.installed.extensions, this.deps.isOn, failed)) void this.fault('main', f.id, f.error)
    setTimeout(() => { void this.marks.main.clear() }, this.deps.aliveMs ?? ALIVE_MS).unref()
  }

  /**
   * From here on a loose error of their code in main is handled here. Everything else reaches `source`'s own listeners as if
   * this were not in the way: a listener of ours would silence Electron's error dialog and Node's treatment of rejections.
   */
  guardProcess(source: ErrorSource): void {
    const places = this.installed.extensions.filter(x => x.manifest.hosts.includes('main') && this.runnable(x.manifest.id) && this.deps.isOn(x.manifest.id))
      .map(x => ({ id: x.manifest.id, at: `${pathToFileURL(x.dir).href}/` }))
    if (!places.length) return
    const errors = createExternalErrors({
      places, log: this.deps.log, now: this.now,
      onError: (id, error, what) => captureThrown(what === 'unhandled rejection' ? 'rejection' : 'uncaught', `ext:${id}`, error),
      onFault: (id, error) => { this.deps.discard(id, error); void this.fault('main', id, error) },
    })
    const emit = source.emit.bind(source)
    source.emit = (event, ...args) => {
      if (event === 'uncaughtException' && errors.take(args[0], 'uncaught exception')) return true
      if (event === 'unhandledRejection' && errors.take(args[0], 'unhandled rejection')) return true
      return emit(event, ...args)
    }
  }

  // ---------- the window ----------

  /** The window asked for the extensions: its start counts from now, when any of their code is to run there. */
  windowAsked(): void {
    this.endWindowStart()
    if (!this.installed.extensions.some(x => x.manifest.hosts.includes('renderer') && this.runnable(x.manifest.id) && this.deps.isOn(x.manifest.id))) return
    const ms = this.deps.windowMs ?? WINDOW_START_MS
    this.window = { ids: [], timer: setTimeout(() => this.windowFailed(`a janela não respondeu em ${ms / 1000} s`, true), ms) }
  }

  private async windowStep(phase: unknown, ids: unknown): Promise<void> {
    if (!this.window || (phase !== 'import' && phase !== 'activate') || !Array.isArray(ids)) return
    this.window.phase = phase
    this.window.ids = ids.filter(id => this.runnable(id))
    await this.mark('window', phase, this.window.ids)
  }

  private windowReady(failed: unknown): void {
    if (!this.window) return
    this.endWindowStart()
    for (const f of Array.isArray(failed) ? failed as unknown[] : []) {
      if (isPlainObject(f) && typeof f.id === 'string' && typeof f.error === 'string') void this.fault('window', f.id, f.error)
    }
  }

  /** The window's process is gone (a crash): during its start, the extension it named last answers for it. */
  windowGone(reason: string): void { this.windowFailed(`a janela caiu (${reason})`, false) }

  /** The window closed in order: its start is nobody's fault. */
  windowClosed(): void { this.endWindowStart() }

  private windowFailed(what: string, stuck: boolean): void {
    const at = this.window
    if (!at) return
    this.endWindowStart()
    const blamed = at.ids.filter(id => this.deps.isOn(id))
    this.deps.log(`extensões de fora: ${what} em ${at.phase ?? 'nenhuma etapa'}; ficam de fora: ${blamed.join(', ') || '—'}`)
    // With nobody to turn off, the page would only do the same again. Each one is blamed once: off, it is not on to be blamed.
    if (!blamed.length) return
    for (const id of blamed) void this.fault('window', id, `${what} ao carregar esta extensão${blamed.length > 1 ? ' junto com outras; ligue uma por vez para achar a culpada' : ''}`)
    this.deps.reloadWindow(stuck)
  }

  private endWindowStart(): void {
    if (!this.window) return
    clearTimeout(this.window.timer)
    this.window = undefined
    void this.marks.window.clear()
  }

  // ---------- tetherd ----------

  /** What tetherd tells of its failures, in its hello or later: only the ones it calls a fault (with the build and the time) count. */
  daemonTold(failed: unknown): void {
    for (const f of Array.isArray(failed) ? failed as Partial<ReportedFailure>[] : []) {
      if (typeof f?.id === 'string' && typeof f.error === 'string' && typeof f.digest === 'string' && typeof f.at === 'string') void this.fault('daemon', f.id, f.error, f.at, f.digest)
    }
  }

  // ---------- the causes ----------

  /** The person turned extensions on (with what they require): the causes of these go. */
  turnedOn(ids: readonly string[]): void {
    const next = withoutFaults(this.faults, ids, new Date(this.now()).toISOString())
    if (next !== this.faults) { this.faults = next; void this.save() }
  }

  /**
   * The next start runs the build `digest` of `id`, or none: its cause goes, and what the build that still runs here does from
   * now on is not the other one's fault. Answers whether the tether had turned it off.
   */
  replaced(id: string, digest: string | undefined): boolean {
    this.next.set(id, digest)
    const wasOff = Object.hasOwn(this.faults.faults, id)
    this.turnedOn([id])
    return wasOff
  }

  /** For the "Extensões" screen; undefined with nothing installed. */
  report(): ExternalReport | undefined {
    const { extensions, failed } = this.installed
    if (!extensions.length && !failed.length) return undefined
    return {
      ids: extensions.map(x => x.manifest.id),
      blocked: extensions.flatMap(x => (x.blocked === undefined ? [] : [{ id: x.manifest.id, error: x.blocked }])),
      faults: extensions.flatMap(x => { const f = this.faults.faults[x.manifest.id]; return f?.digest === x.digest ? [{ id: x.manifest.id, error: f.error }] : [] }),
      apart: failed.map(({ id, error, displayName }) => ({ id, error, ...(displayName !== undefined ? { displayName } : {}) })),
    }
  }

  /** This process is leaving in order: its marks go with the disk work main waits for. */
  stop(): void {
    this.endWindowStart()
    void this.marks.main.clear()
  }

  private runnable(id: unknown): id is string { const x = this.find(id); return x !== undefined && x.blocked === undefined }
  private find(id: unknown): InstalledExtension | undefined { return this.installed.extensions.find(x => x.manifest.id === id) }

  /** Records a fault and turns the extension off; nothing when it is not news. Resolves once the cause is on disk. */
  private async fault(process: FaultProcess, id: string, error: string, at = new Date(this.now()).toISOString(), digest?: string): Promise<void> {
    const x = this.find(id)
    if (!x || (digest !== undefined && digest !== x.digest)) return
    // A page that loads again still runs the old build: there it goes off whatever comes next, or it would hang each time.
    if (process !== 'window' && this.next.has(id) && this.next.get(id) !== x.digest) {
      this.deps.log(`extensão ${id}: a versão que saiu falhou (${process}): ${error}`)
      return
    }
    const next = withFault(this.faults, id, { digest: x.digest, process, error, at })
    if (next === this.faults) return
    this.faults = next
    this.deps.log(`extensão ${id}: desligada por falha (${process}): ${error}`)
    this.deps.turnOff(id)
    await this.save()
  }

  private save(): Promise<void> {
    return this.deps.exec.run('writeTextAtomicDir', [join(this.deps.home, EXTENSIONS_DIR, FAULTS_FILE), faultsText(this.faults)])
      .then(() => {}, (e: unknown) => { this.deps.log(`extensões de fora: a causa da falha não foi gravada: ${(e as Error).message}`) })
  }

  private async mark(process: 'main' | 'window', phase: LoadPhase, ids: readonly string[]): Promise<void> {
    try { await this.marks[process].write(phase, ids) } catch (e) { this.deps.log(`extensões de fora: sem marca deste início (${process}): ${(e as Error).message}`) }
  }
}
