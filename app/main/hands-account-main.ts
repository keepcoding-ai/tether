// The account at an organization, main process side: runs the tether's own hands (`agents`, `login`, `logout`) and keeps where
// the account stands (src/agents/hands-account.ts holds the types and reads the texts). The hands keeps the credential in
// <home>/hands/data and nothing here opens that folder; tether writes only the address, in <home>/hands/account.json.
//
// Every process started here has a deadline and is ended through its own handle, never by name nor by tree: the hands opens
// the browser, which must outlive it. `stop()` ends whatever is running when the app leaves.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import { ENV_HANDS_REPORT, ENV_HANDS_SLOT, HANDS_SHARED_FOLDERS_ENV, resolveHandsLaunch, setHandsDefaults, type HandsCommand } from '../../src/agents/hands.ts'
import {
  accountArgs, accountFileText, failureOf, handsOrigin, handsProblem, loginEnd, logoutEnd, parseAccountFile, parseHandsAgents, readLogin, safeDetail,
  type HandsAccountCommand, type HandsAccountState, type HandsAgent, type HandsAgentsResult, type HandsProblem, type HandsSignInResult, type HandsSignOutResult, type LoginCode,
} from '../../src/agents/hands-account.ts'
import { claudeForHands } from './claude-for-hands.ts'
import { readBySignIn } from './hands-by-sign-in.ts'
import { editedCommand, editedLaunch } from '../../src/agents/original-edits.ts'

export interface HandsAccountTimes {
  /** `hands agents`: its own request gives up at 8 s. */
  listMs: number
  /** `hands login` until the code is out: it tries a few addresses of the organization first. */
  codeMs: number
  /** Beyond the validity of the code: the hands ends by itself at the validity. */
  graceMs: number
  /** `hands logout`: a few requests of 8 s for each key. */
  logoutMs: number
}
const TIMES: HandsAccountTimes = { listMs: 20_000, codeMs: 60_000, graceMs: 60_000, logoutMs: 60_000 }

/** Output kept of one run; past it the run is ended (no answer of these commands comes near). */
const MAX_OUTPUT = 4 * 1024 * 1024
/** How long the pipes may take to close after the process ended: a browser it opened may still hold them. */
const DRAIN_MS = 300
/** SIGTERM first where it exists; past this, SIGKILL. */
const KILL_MS = 2_000

export interface HandsAccountDeps {
  home: string
  /** Every change of the state. */
  onChange?: (state: HandsAccountState) => void
  log?: (msg: string) => void
  /** Test hooks. */
  times?: Partial<HandsAccountTimes>
  resolve?: () => Promise<HandsCommand>
}

type Ended = { how: 'exit'; code: number | null; stdout: string; stderr: string } | { how: 'timeout' | 'stopped' | 'missing' | 'overflow'; stdout: string; stderr: string }

interface Run {
  done: Promise<Ended>
  /** Ends the process this run started; the run answers `how`. */
  stop(how?: 'stopped' | 'timeout'): void
  deadline(ms: number): void
}

interface Login { address: string; code?: LoginCode; cancelled: boolean; run?: Run }

export class HandsAccount {
  private readonly deps: HandsAccountDeps
  private readonly times: HandsAccountTimes
  private readonly runs = new Set<Run>()
  private stopped = false
  private loaded: Promise<void> | undefined
  /** The remembered address, and whether the account there is in use (false: only to fill the field). */
  private address: string | undefined
  private inside = false
  private agents: HandsAgent[] | undefined
  private problem: HandsProblem | undefined
  private login: Login | undefined
  private listing: Promise<HandsAgentsResult> | undefined
  private leaving: Promise<HandsSignOutResult> | undefined
  /** Goes up when the account changes: an answer about the one before is dropped. */
  private generation = 0

  constructor(deps: HandsAccountDeps) {
    this.deps = deps
    this.times = { ...TIMES, ...deps.times }
  }

  async state(): Promise<HandsAccountState> {
    await this.load()
    return this.view()
  }

  /** The agents of the account; calls made while one is running share it. */
  async listAgents(): Promise<HandsAgentsResult> {
    await this.load()
    if (!this.address || !this.inside) return { ok: false, problem: handsProblem('no-account') }
    if (this.listing) return this.listing
    const own = this.list(this.address, this.generation).finally(() => { if (this.listing === own) this.listing = undefined })
    this.listing = own
    return own
  }

  /** Starts a sign-in; the code and the end come through `onChange`. */
  async signIn(input: unknown): Promise<HandsSignInResult> {
    await this.load()
    const address = handsOrigin(input)
    if (!address) return { ok: false, problem: handsProblem('invalid-address') }
    // Changing accounts asks for both in a row: the sign-out going on ends first, or it would take the new key too.
    await this.leaving
    if (this.login) return { ok: false, problem: handsProblem('busy') }
    const login: Login = { address, cancelled: false }
    this.login = login
    this.problem = undefined
    this.changed()
    let unreadable = false
    const run = await this.start('login', address, this.times.codeMs, () => login.cancelled, (stderr) => {
      if (login.code || unreadable || !login.run) return
      const read = readLogin(stderr)
      if (read.step === 'unreadable') { unreadable = true; login.run.stop() }
      if (read.step !== 'code' || login.cancelled) return
      login.code = read.login
      login.run.deadline(read.login.validForMs + this.times.graceMs)
      this.changed()
    }, (r) => { login.run = r })
    if (!run) {
      if (this.login === login) this.login = undefined
      if (login.cancelled) return { ok: true }
      this.problem = handsProblem('hands-missing')
      this.changed()
      return { ok: false, problem: this.problem }
    }
    void run.done.then((end) => this.loginEnded(login, end, unreadable))
    return { ok: true }
  }

  /** Ends the sign-in going on, if any: only the process it started. Where the account stood before is where it stays. */
  cancelSignIn(): void {
    const login = this.login
    if (!login) return
    login.cancelled = true
    this.login = undefined
    login.run?.stop()
    this.changed()
  }

  /** Ends the access at the organization and forgets the address. */
  signOut(): Promise<HandsSignOutResult> {
    return this.leaving ??= this.leave().finally(() => { this.leaving = undefined })
  }

  private async leave(): Promise<HandsSignOutResult> {
    await this.load()
    this.cancelSignIn()
    const address = this.address
    if (!address) return { ok: true }
    // Until the hands ends the account is still in; what a list says meanwhile is about an account that is going.
    this.generation++
    const run = await this.start('logout', address, this.times.logoutMs, () => false)
    const end = await run?.done
    const result = !end || end.how === 'missing' ? handsProblem('hands-missing') : end.how === 'exit' ? logoutEnd(end.code, end.stderr) : handsProblem('unreachable')
    if (typeof result === 'object') {
      this.note('logout', end, result)
      this.problem = result
      this.changed()
      return { ok: false, problem: result }
    }
    this.generation++
    this.inside = false
    this.address = undefined
    this.agents = undefined
    this.problem = result === 'kept' ? handsProblem('not-revoked') : undefined
    if (this.problem) this.note('logout', end, this.problem)
    await this.forget()
    this.changed()
    return this.problem ? { ok: true, problem: this.problem } : { ok: true }
  }

  /** The app is leaving: nothing started here stays running. */
  stop(): void {
    this.stopped = true
    if (this.login) this.login.cancelled = true
    for (const run of this.runs) run.stop()
  }

  // ---- inside ----

  private view(): HandsAccountState {
    if (this.login) {
      const { address, code } = this.login
      return { state: 'entering', address, ...(code ? { code: code.code, url: code.url, browserOpened: code.browserOpened } : {}) }
    }
    const problem = this.problem ? { problem: this.problem } : {}
    if (this.address && this.inside) return { state: 'in', address: this.address, ...(this.agents ? { agents: this.agents } : {}), ...problem }
    return { state: 'out', ...(this.address ? { address: this.address } : {}), ...problem }
  }

  private changed(): void {
    if (!this.stopped) this.deps.onChange?.(this.view())
  }

  private async list(address: string, generation: number): Promise<HandsAgentsResult> {
    const run = await this.start('agents', address, this.times.listMs, () => false)
    const end = await run?.done
    let agents: HandsAgent[] | undefined
    let problem: HandsProblem | undefined
    if (!end || end.how === 'missing') problem = handsProblem('hands-missing')
    else if (end.how === 'timeout' || end.how === 'stopped') problem = handsProblem('unreachable')
    else if (end.how === 'exit' && end.code !== 0) problem = failureOf(end.stderr)
    else if (!(agents = parseHandsAgents(end.stdout))) problem = handsProblem('not-understood')
    if (problem) this.note('agents', end, problem)
    if (generation === this.generation) {
      this.problem = problem
      if (agents) this.agents = agents
      else if (problem?.kind === 'expired' || problem?.kind === 'no-account') this.agents = undefined
      // The hands has no key there: the address stays, only to fill the field.
      if (problem?.kind === 'no-account') { this.inside = false; this.problem = undefined }
      this.changed()
    }
    return agents ? { ok: true, address, agents } : { ok: false, problem: problem! }
  }

  private async loginEnded(login: Login, end: Ended, unreadable: boolean): Promise<void> {
    const problem = unreadable ? handsProblem('not-understood')
      : end.how === 'exit' ? loginEnd(end.code, end.stderr)
      : end.how === 'missing' ? handsProblem('hands-missing')
      : end.how === 'timeout' ? handsProblem(login.code ? 'code-expired' : 'unreachable')
      : handsProblem('not-understood')
    // Cancelled: the person has moved on, and the state already says so.
    if (this.login !== login) return
    if (problem) {
      this.note('login', end, problem)
      this.login = undefined
      this.problem = problem
      this.changed()
      return
    }
    this.generation++
    this.listing = undefined
    this.address = login.address
    this.inside = true
    this.agents = undefined
    this.problem = undefined
    await this.remember(login.address)
    if (this.login === login) this.login = undefined
    this.changed()
    if (!this.stopped && this.inside) void this.listAgents()
  }

  /** Only what is safe to write: the reason tether read, the exit, and a masked line when tether did not understand it. */
  private note(command: HandsAccountCommand, end: Ended | undefined, problem: HandsProblem): void {
    const how = !end ? 'não iniciou' : end.how === 'exit' ? `saída ${end.code}` : end.how
    const detail = end && problem.kind === 'not-understood' ? safeDetail(end.stderr) : ''
    this.deps.log?.(`conta do hands: ${command}: ${problem.kind} (${how})${detail ? `: ${detail}` : ''}`)
  }

  private get dir(): string { return join(this.deps.home, 'hands') }
  private get file(): string { return join(this.dir, 'account.json') }

  private load(): Promise<void> {
    return this.loaded ??= readFile(this.file, 'utf8').then((t) => { this.address = parseAccountFile(t); this.inside = this.address !== undefined }, () => { /* none yet */ })
  }

  /** Atomic: a temp name first, then in place of the old one. A failure costs only the memory of the address. */
  private async remember(address: string): Promise<void> {
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      await mkdir(this.dir, { recursive: true })
      await writeFile(tmp, accountFileText(address))
      await rename(tmp, this.file)
    } catch (e) { this.deps.log?.(`conta do hands: não gravei o endereço (${(e as NodeJS.ErrnoException).code ?? 'erro'})`) }
  }

  private async forget(): Promise<void> {
    try { await unlink(this.file) } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') this.deps.log?.(`conta do hands: não apaguei o endereço (${code ?? 'erro'})`)
    }
  }

  private command(): Promise<HandsCommand> {
    if (this.deps.resolve) return this.deps.resolve()
    // The command the person set for the hands runs here too: the same one that opens the conversations.
    const edited = editedCommand('hands')
    return edited ? Promise.resolve({ command: edited, args: [] }) : resolveHandsLaunch(this.deps.home)
  }

  private env(): NodeJS.ProcessEnv {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_')) env[k] = v
    // An inherited report or folder list belongs to a conversation, and would lend this run keys from elsewhere.
    for (const k of [ENV_HANDS_REPORT, ENV_HANDS_SLOT, HANDS_SHARED_FOLDERS_ENV]) delete env[k]
    setHandsDefaults(env, this.deps.home)
    // What the person set for the hands goes on top, as in a conversation: both must look for the key in the same place.
    return Object.assign(env, editedLaunch('hands').env)
  }

  /** Starts the hands; undefined when there is none to run, or when `cancelled` or the app left before it started. */
  private async start(command: HandsAccountCommand, address: string, ms: number, cancelled: () => boolean, onStderr?: (all: string) => void, onRun?: (run: Run) => void): Promise<Run | undefined> {
    let hands: HandsCommand
    try {
      hands = await this.command()
      await mkdir(this.dir, { recursive: true })
    } catch { return undefined }
    if (this.stopped || cancelled()) return undefined
    let child: ChildProcess
    try {
      child = spawn(hands.command, [...hands.args, ...accountArgs(command, address)], { cwd: this.dir, env: this.env(), windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch { return undefined }
    const run = follow(child, ms, onStderr)
    this.runs.add(run)
    void run.done.then(() => this.runs.delete(run))
    onRun?.(run)
    return run
  }
}

/** Follows one process to its end: output, deadline, and the kill of that process alone. Never rejects. */
function follow(child: ChildProcess, ms: number, onStderr?: (all: string) => void): Run {
  let stdout = ''
  let stderr = ''
  let why: 'timeout' | 'stopped' | 'overflow' | undefined
  let timer: NodeJS.Timeout | undefined
  let finished = false
  const end = (how: 'timeout' | 'stopped' | 'overflow'): void => {
    if (why || finished) return
    why = how
    child.kill()
    const hard = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, KILL_MS)
    hard.unref()
    child.once('exit', () => clearTimeout(hard))
  }
  const done = new Promise<Ended>((resolve) => {
    const finish = (e: Ended): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      child.stdout?.destroy()
      child.stderr?.destroy()
      resolve(e)
    }
    const ended = (code: number | null): void => finish(why ? { how: why, stdout, stderr } : { how: 'exit', code, stdout, stderr })
    child.stdout!.setEncoding('utf8').on('data', (t: string) => { stdout += t; if (stdout.length > MAX_OUTPUT) end('overflow') })
    child.stderr!.setEncoding('utf8').on('data', (t: string) => {
      stderr += t
      if (stderr.length > MAX_OUTPUT) end('overflow')
      else onStderr?.(stderr)
    })
    child.once('error', () => { if (child.pid === undefined) finish({ how: 'missing', stdout, stderr }) })
    child.once('exit', (code) => { setTimeout(() => ended(code), DRAIN_MS) })
    child.once('close', ended)
  })
  const deadline = (limit: number): void => {
    clearTimeout(timer)
    if (!finished) timer = setTimeout(() => end('timeout'), limit)
  }
  deadline(ms)
  return { done, deadline, stop: (how = 'stopped') => end(how) }
}

/** The channels of the window (app/shared/api.ts, "account of the hands") over one HandsAccount; the caller stops it on the way out. */
export function registerHandsAccount(ipcMain: Pick<IpcMain, 'handle'>, home: string, send: (channel: string, state: HandsAccountState) => void, log: (msg: string) => void): HandsAccount {
  const account = new HandsAccount({ home, log, onChange: (state) => send('tether:hands-account', state) })
  ipcMain.handle('hands-account:get', (): Promise<HandsAccountState> => account.state())
  ipcMain.handle('hands-account:agents', (): Promise<HandsAgentsResult> => account.listAgents())
  ipcMain.handle('hands-account:sign-in', (_e, address: unknown): Promise<HandsSignInResult> => account.signIn(address))
  ipcMain.handle('hands-account:cancel', (): void => account.cancelSignIn())
  ipcMain.handle('hands-account:sign-out', (): Promise<HandsSignOutResult> => account.signOut())
  ipcMain.handle('hands-account:by-sign-in', (): Promise<boolean> => readBySignIn(home))
  ipcMain.handle('hands-account:claude', (): Promise<boolean> => claudeForHands())
  return account
}
