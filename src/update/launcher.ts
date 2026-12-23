// What the launcher does at each open of a versioned install (layout.ts): make the switch left in `pending`, open `current`
// and, while its health is not proven (health.ts), wait for the proof; without it, go back to `previous` and mark the version
// bad here. It decides because a broken version cannot be trusted to judge itself. No Electron; the process, the clock and
// the root come from outside (launcher-main.ts).
//
// Nothing is judged without <root>/update.lock: held by another launcher watching the same version, or by a download, this
// open starts `current` and counts nothing. So whoever writes `pending` releases the lock before starting the launcher.
import { performance } from 'node:perf_hooks'
import { isProven } from './health.ts'
import { healthPath, isDir, LayoutError, moveAside, readCurrent, switchCurrent, versionDir, writeCurrent, type Current } from './layout.ts'
import { acquireUpdateLock, StageError } from './stage.ts'

export const HEALTH_TIMEOUT_MS = 60_000
/** Opens with no proof after which the version is given up without trying again. */
export const MAX_ATTEMPTS = 2
const POLL_MS = 250
/** How long the failed app may take to die before the previous one is opened over it. */
const KILL_WAIT_MS = 10_000

export interface AppProcess {
  /** Settles when the process ends (with its exit code; 0 is a clean quit), or could not start. */
  exited: Promise<unknown>
  kill(): void
  /** Lets the launcher leave while the app runs. */
  release(): void
}

export interface LauncherDeps {
  root: string
  /** Starts the app installed in `folder`. */
  spawn(folder: string): AppProcess
  /** Going back from `failed` to `to`: the tetherd the failed version started leaves, keeping the panes (handoff.ts). */
  handoff?: (failed: string, to: string) => Promise<void>
  /** Milliseconds of a monotonic clock. */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  log?: (message: string) => void
}

export interface LaunchOutcome {
  /** The version left open. */
  version: string
  /** `opened`: not watched; `confirmed`: proven now; `closed`: quit before the proof, nothing counted; `reverted`: `version` is the previous one; `unproven`: it failed with nowhere to go back to. */
  result: 'opened' | 'confirmed' | 'closed' | 'reverted' | 'unproven'
}

type Failure = NonNullable<Current['failure']>['reason']

const realSleep = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms) })

async function mustRead(root: string): Promise<Current> {
  const state = await readCurrent(root)
  if (!state) throw new LayoutError('missing', `não há current.json em ${root}`)
  return state
}

function open({ root, spawn }: LauncherDeps, version: string, result: LaunchOutcome['result']): LaunchOutcome {
  spawn(versionDir(root, version)).release()
  return { version, result }
}

async function applyPending({ root, log }: LauncherDeps, state: Current): Promise<Current> {
  const { pending } = state
  if (pending === undefined) return state
  if (!state.bad.includes(pending) && await isDir(versionDir(root, pending))) return switchCurrent(root, pending)
  log?.(`a troca pedida para a ${pending} foi descartada: a versão falhou aqui ou não está em versions`)
  const next = { ...state }
  delete next.pending
  await writeCurrent(root, next)
  return next
}

async function confirm(root: string): Promise<void> {
  const state = await mustRead(root)
  const next: Current = { ...state, attempts: 0, confirmed: state.current }
  if (next.failure?.version === next.current) delete next.failure
  await writeCurrent(root, next)
}

/** Records that `current` did not prove itself. With a previous version to go back to, goes back to it and returns it. */
async function fail({ root, log }: LauncherDeps, reason: Failure): Promise<string | undefined> {
  const state = await mustRead(root)
  const { current, previous } = state
  const failure = { version: current, reason, at: new Date().toISOString() }
  if (previous === undefined || previous === current || state.bad.includes(previous) || !(await isDir(versionDir(root, previous)))) {
    log?.(`a versão ${current} não confirmou que subiu (${reason}) e não há versão anterior para onde voltar`)
    await writeCurrent(root, { ...state, failure })
    return undefined
  }
  const next: Current = { ...state, current: previous, confirmed: previous, attempts: 0, bad: [...new Set([...state.bad, current])], failure }
  delete next.previous
  if (next.pending === current) delete next.pending
  await writeCurrent(root, next)
  log?.(`a versão ${current} não confirmou que subiu (${reason}); de volta para a ${previous}`)
  return previous
}

/** Before the previous version is opened over a failed one; a tetherd that does not hand over is left running and logged. */
async function handBack({ handoff, log }: LauncherDeps, failed: string, to: string): Promise<void> {
  try { await handoff?.(failed, to) } catch (e) { log?.(`o tetherd da ${failed} não passou o bastão para a ${to}: ${(e as Error).message}`) }
}

/** The proof, the app's end (`closed`: with code 0) or the deadline, whichever comes first. A proof left by an app that already ended counts. */
async function watch({ root, now = () => performance.now(), sleep = realSleep }: LauncherDeps, app: AppProcess, version: string): Promise<'proven' | 'closed' | 'exit' | 'timeout'> {
  let ended = false
  let code: unknown
  app.exited.then(c => { ended = true; code = c }, () => { ended = true })
  const deadline = now() + HEALTH_TIMEOUT_MS
  for (;;) {
    const gone = ended
    if (await isProven(root, version)) return 'proven'
    if (gone) return code === 0 ? 'closed' : 'exit'
    if (now() >= deadline) return 'timeout'
    await sleep(POLL_MS)
  }
}

/** Kills the failed app and waits for it to die: while it lives, it holds the single-instance lock. */
async function stop({ sleep = realSleep }: LauncherDeps, app: AppProcess): Promise<void> {
  let ended = false
  const end = (): void => { ended = true }
  app.exited.then(end, end)
  app.kill()
  for (let waited = 0; !ended && waited < KILL_WAIT_MS; waited += POLL_MS) await sleep(POLL_MS)
}

async function judge(deps: LauncherDeps): Promise<LaunchOutcome> {
  const { root, spawn, log } = deps
  const state = await applyPending(deps, await mustRead(root))
  const version = state.current
  const attempts = state.attempts ?? 0
  if (state.confirmed === version) return open(deps, version, 'opened')
  // The app proved itself after a launcher that did not live to see it.
  if (attempts > 0 && await isProven(root, version)) {
    await confirm(root)
    return open(deps, version, 'opened')
  }
  if (attempts >= MAX_ATTEMPTS) {
    const back = await fail(deps, 'unconfirmed')
    if (back === undefined) return open(deps, version, 'unproven')
    await handBack(deps, version, back)
    return open(deps, back, 'reverted')
  }
  // Aside first, then counted: a proof found with attempts above zero is always of an open that was counted.
  await moveAside(root, healthPath(root, version))
  await writeCurrent(root, { ...state, attempts: attempts + 1 })
  let app: AppProcess | undefined
  try { app = spawn(versionDir(root, version)) } catch (e) { log?.(`a versão ${version} não abriu: ${(e as Error).message}`) }
  const end = app ? await watch(deps, app, version) : 'exit'
  if (end === 'proven') {
    await confirm(root)
    app?.release()
    return { version, result: 'confirmed' }
  }
  if (end === 'closed') {
    // The person quit: this open says nothing about the version, so the count goes back to what it was.
    await writeCurrent(root, { ...await mustRead(root), attempts })
    return { version, result: 'closed' }
  }
  const back = await fail(deps, end)
  if (back === undefined) {
    app?.release()
    return { version, result: 'unproven' }
  }
  // The app first: alive, it would start its tetherd again right after the handoff.
  if (end === 'timeout' && app) await stop(deps, app)
  await handBack(deps, version, back)
  return open(deps, back, 'reverted')
}

/** One open of the installed app. Returns once the version left open is settled. */
export async function launch(deps: LauncherDeps): Promise<LaunchOutcome> {
  let unlock: () => Promise<void>
  try { unlock = await acquireUpdateLock(deps.root) } catch (e) {
    if (!(e instanceof StageError && e.code === 'locked')) throw e
    return open(deps, (await mustRead(deps.root)).current, 'opened')
  }
  try { return await judge(deps) } finally { await unlock() }
}
