// tetherd entry point: `node src/daemon/main.ts`. One instance per pipe: the pipe itself is the lock (the
// first listener owns it; a second one gets EADDRINUSE and leaves). Writes <home>/tetherd.pid, logs to
// <home>/tetherd.log. Keeps serving through uncaught errors while the server is up; goes down cleanly
// (PTY trees killed, pid file removed) on SIGINT/SIGTERM/SIGHUP(console closed)/SIGBREAK and on `shutdown`.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { setExeLogSink } from '../core/exe.ts'
import { perf } from '../core/perf.ts'
import { pidExists } from '../core/liveness.ts'
import { AppendBatch } from '../exec/append-batch.ts'
import { createExecutor } from '../exec/executor.ts'
import { ContextService } from './context-service.ts'
import { loadOpTable } from '../exec/inline.ts'
import { PerfLog } from '../exec/perf-log.ts'
import { tetherHome } from '../core/paths.ts'
import { ENV_AGENT_PROCESS } from './asker.ts'
import { pingDaemon } from './client.ts'
import { choicesIn } from '../agents/load.ts'
import { agentsReloader } from './reload-agents.ts'
import { agentRegistry } from '../agents/registry.ts'
import { extensionCatalog } from '../../app/shared/ext-catalog.ts'
import { EXT_FAULT_EVENT } from '../../app/shared/external-faults.ts'
import { extensions as daemonExtensions } from '../../extensions/index.daemon.ts'
import { DaemonExtensionHost } from './ext-host.ts'
import { startExternals, type TetherdExternals } from './external-boot.ts'
import { runsFromSource } from '../../app/shared/unpacked-path.ts'
import { DoorHost } from './door/host.ts'
import { beingFunctions } from './functions/beings.ts'
import { ProfileStore } from '../core/profile.ts'
import { DerivedAgentStore } from '../agents/derived-store.ts'
import { UserSettings } from '../core/user-settings.ts'
import { createGuard } from './guard.ts'
import { captureThrown } from '../../app/shared/fault-sink.ts'
import { faultsDir, installFaultCapture, profileSecrets, type FaultCapture } from '../core/faults-capture.ts'
import { pipePath } from './protocol.ts'
import { startDaemon, type Daemon } from './server.ts'
import { refusedByHandoff } from '../update/handoff.ts'

export function pidFilePath(home: string): string {
  return join(home, 'tetherd.pid')
}

export function daemonLogPath(home: string): string {
  return join(home, 'tetherd.log')
}

function readPidFile(home: string): number | undefined {
  try {
    const n = Number.parseInt(readFileSync(pidFilePath(home), 'utf8').trim(), 10)
    return Number.isNaN(n) ? undefined : n
  } catch {
    return undefined
  }
}

/** Set as soon as main() knows its home; a failed start waits for it before exiting. */
let faults: FaultCapture | undefined

async function main(): Promise<void> {
  delete process.env[ENV_AGENT_PROCESS] // started from an agent's process: nothing this tetherd launches inherits that
  const home = tetherHome()
  let profileValues = (): string[] => []
  let pipeKey: string | undefined
  faults = installFaultCapture({ dir: faultsDir(home), secrets: () => [...profileValues(), ...(pipeKey ? [pipeKey] : [])] })
  const pipe = pipePath(home, userInfo().username)
  mkdirSync(home, { recursive: true })
  // The one executor of this process: the log (and the persisted ruler) are its first clients. Lines are batched in memory and
  // appended by the io worker; the loop never touches the disk for them.
  const executor = createExecutor()
  const emergency = (await loadOpTable()).appendText // sync writer for the fatal path only (see AppendBatch.emergencySync)
  const logBatch = new AppendBatch(executor, daemonLogPath(home), { emergency })
  const log = (msg: string): void => logBatch.write(`${new Date().toISOString()} [${process.pid}] ${msg}\n`)
  setExeLogSink((line) => logBatch.write(line))
  let daemonRef: Daemon | undefined // set once the server is up; the ruler's slot counts come from it
  const perfLog = new PerfLog(executor, perf, home, {
    everyMs: Number(process.env.TETHER_PERF_PERSIST_MS) || 60_000,
    emergency,
    sample: () => (daemonRef ? { slots: daemonRef.slotCounts(), slotMem: daemonRef.slotMemory() } : {}),
  })
  let external: TetherdExternals | undefined
  // Flushes both batches and stops the workers, never waiting more than 2 s (a stuck disk must not hold the exit).
  const finish = async (code: number): Promise<never> => {
    await Promise.race([
      Promise.all([faults?.settle(), (external?.clear() ?? Promise.resolve()).then(() => perfLog.stop()).then(() => logBatch.close()).then(() => executor.close())]),
      new Promise((r) => setTimeout(r, 2000)),
    ]).catch(() => {})
    return process.exit(code)
  }

  const running = await pingDaemon(pipe, home)
  if (running) {
    log(`another tetherd (pid ${running.pid}) is already running on ${pipe}; exiting`)
    process.stdout.write(`tetherd já está em execução (pid ${running.pid}) em ${pipe}\n`)
    return void await finish(0)
  }
  const awaited = await refusedByHandoff(home, import.meta.dirname)
  if (awaited !== undefined) {
    log(`the panes are being handed to the tetherd of version ${awaited}; this one is of another version and leaves`)
    process.stderr.write(`tetherd: o tether está trocando para a versão ${awaited}; tente de novo em instantes\n`)
    return void await finish(0)
  }
  const stale = readPidFile(home)
  if (stale !== undefined && stale !== process.pid) {
    log(`stale pid file: pid ${stale} ${pidExists(stale) ? 'exists but is not a tetherd (pid reused by another program)' : 'is gone'}; `
      + `nothing answers on ${pipe}; taking over`)
  }

  let exiting = false
  const exit = (reason: string, code = 0): void => {
    if (exiting) return
    exiting = true
    log(`exiting: ${reason}`)
    if (readPidFile(home) === process.pid) rmSync(pidFilePath(home), { force: true }) // never a successor's file
    void finish(code)
  }

  // Extensions activate before the slots load: an agent they register must be known when slot metas are read. One
  // that is off (app/shared/ext-state.ts, with the choices in settings.json) stays off until the next tetherd start: its
  // slots are kept, listed as agent-unavailable.
  // The snapshots the extensions read (settings, profiles) are loaded by the executor (the daemon's start loads the profiles); the daemon shares them.
  const profileStore = new ProfileStore(home, executor, log)
  profileValues = () => profileSecrets(profileStore.profiles())
  const userSettings = new UserSettings(home, executor, process.env, log)
  await userSettings.fresh() // the profiles load after the activation: reading them consults the agent registry the extensions fill
  // The derived agents (src/agents/derived.ts) are read now and registered right after the extensions' agents, before the slots load.
  const derivedAgents = new DerivedAgentStore(home, executor, agentRegistry, log)
  await derivedAgents.fresh()
  // One agent door, shared: the extensions get its services, the daemon attaches its slot port to it (only the pipe's owner gets this far).
  const door = new DoorHost({ log, ask: true, beings: true })
  door.functions.declare(beingFunctions({ registry: () => door.beings?.registry, home, total: (id) => !door.isolated(id), log }))
  // The context service: its reads run on the executor's own `context` lane; the extensions and the daemon share it.
  const context = new ContextService({ exec: executor, home, log, compose: (...a) => executor.run('contextComposition', a) })
  const choices = choicesIn(userSettings.get())
  const fromSource = runsFromSource(import.meta.dirname)
  // The installed extensions join the catalog and the list together; the code of one that is off is not imported.
  external = await startExternals({ home, exec: executor, log, choices, fromSource, env: process.env, answered: async () => (await pingDaemon(pipe, home)) !== undefined })
  if (!external) {
    log(`another tetherd took ${pipe} while this one was starting; exiting`)
    process.stdout.write(`tetherd já está em execução em ${pipe}\n`)
    return void await finish(0)
  }
  agentRegistry.markLoaded() // this host fills the process registry: the lazy loader of the other processes (src/agents/load.ts) stays off
  const extHost = new DaemonExtensionHost({ home, log, ...external.choices, extensions: [...daemonExtensions, ...external.entries], external: external.ids, catalog: extensionCatalog(), fromSource, profileStore, settings: userSettings, executor, door, context })
  extHost.activate()
  external.activated(extHost)
  derivedAgents.activate()
  derivedAgents.start()

  let daemon: Daemon
  try {
    daemon = await startDaemon({ onKey: (key) => { pipeKey = key }, home, pipe, log, backgroundBoot: true, executor, profileStore, userSettings, onShutdown: () => exit('shutdown request'), transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot, extFailed: extHost.failed, extBuilds: external.builds, agentNames: extHost.names, door, context, reloadAgents: agentsReloader({ settings: userSettings, extensions: extHost, profiles: profileStore, derived: derivedAgents }) })
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      // Lost the race for the pipe, or a stranger holds it. Either way this process has nothing to own.
      const winner = await pingDaemon(pipe, home)
      if (winner) {
        log(`pipe ${pipe} taken by tetherd pid ${winner.pid} (started at the same time); leaving`)
        process.stdout.write(`tetherd já está em execução (pid ${winner.pid}) em ${pipe}\n`)
        return void await finish(0)
      }
      log(`pipe ${pipe} is taken by a process that is not a tetherd (${err.message}); leaving`)
      process.stderr.write(`tetherd: o canal ${pipe} está ocupado por um programa que não é o tetherd; feche-o ou use outro TETHER_PIPE\n`)
      return void await finish(2)
    }
    // Refusals with a reason the person must read (a key that cannot be private): in the log, and on stderr below.
    log(`cannot start: ${err.message}`)
    process.stderr.write(`tetherd: ${err.message}\n`)
    return void await finish(2)
  }
  daemonRef = daemon
  writeFileSync(pidFilePath(home), `${process.pid}\n`)
  log(`started pid ${process.pid}, home ${home}, executor ${executor.mode}`)
  log(`extensions: ${extHost.activated.length} active${extHost.failed.length ? `, ${extHost.failed.length} failed` : ''}`)
  // A hold left by an extension that is not active now (turned off, failed) has no keeper: it goes before anyone reads it.
  await door.releaseInactive(extHost.activated)
  // Only the owner of the pipe gets here: the extensions' startup side effects (files, helper processes) run now.
  extHost.emitStarted(daemon.adopted())
  external.alive()
  perfLog.start()

  const shutdown = (reason: string, code = 0): void => {
    log(`shutting down: ${reason}`)
    void daemon.close().then(() => exit(reason, code))
    setTimeout(() => exit(`${reason} (close timed out)`, code), 20_000).unref()
  }
  // SIGHUP = the console window was closed / the user logged off (Windows maps CTRL_CLOSE_EVENT to it);
  // SIGBREAK = Ctrl+Break (Windows only). All of them: kill the PTY trees, flush the log, drop the pid file.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
    process.on(sig, () => shutdown(`signal ${sig}`))
  }
  const guard = createGuard({
    log, healthy: () => daemon.listening(),
    record: (kind, e) => captureThrown(kind, 'daemon', e),
    external: external.errors(extHost, (f) => {
      door.tellPerson(EXT_FAULT_EVENT, f)
      void door.releaseInactive(extHost.activated) // what it held has no keeper now
    }),
  })
  process.on('uncaughtException', (e) => { if (guard.uncaught(e)) shutdown('uncaught exception with inconsistent state', 1) })
  process.on('unhandledRejection', (r) => guard.unhandled(r))
  process.on('exit', (code) => { log(`process exit ${code}`); logBatch.emergencySync(); perfLog.batch.emergencySync() })
}

void main().catch(async (e: Error) => {
  process.stderr.write(`tetherd: ${e.stack ?? e.message}\n`)
  captureThrown('uncaught', 'daemon', e)
  await faults?.settle()
  process.exit(1)
})
