// The person's agents as the window holds them: one for every chooser (your-agents-rules.ts says what they show). It follows the
// account main keeps, asks for the list when a chooser opens and turns on what the conversations run on. The last list known
// stays while a new one is awaited. No DOM here.
import { isHandsFactoryProfile } from '../../src/agents/hands-profile.ts'
import { isRetiredProfile } from '../../src/core/motor-shown.ts'
import type { ExtensionTurnedOn, HandsAccountState, HandsProblem, Profile, TetherApi } from '../shared/api.ts'
import { accountPick, accountView, agentLaunch, CLAUDE_INSTALL_URL, type AccountView, type AgentLaunch } from './your-agents-rules.ts'

export type AccountApi = Pick<TetherApi, 'getHandsAccount' | 'listHandsAgents' | 'signInHands' | 'cancelHandsSignIn' | 'signOutHands' | 'onHandsAccount' | 'openExternal' | 'handsBySignIn' | 'claudeForHands'>

const NO_ANSWER = 'O tether não respondeu. Tente de novo.'
const LOOKING = 'Buscando os seus agentes…'

export class YourAgents {
  state: HandsAccountState | undefined
  /** The last organization seen, to fill the field when the person changes accounts (signing out forgets it). */
  lastAddress = ''
  private note: string | undefined
  private leaving = false
  /** "Entrar" turned the hands on: the profile it comes with is not offered. */
  private bySignIn = false
  /** What the choosers were last told of. */
  private drawn = JSON.stringify([undefined, undefined, false])
  private readonly api: AccountApi
  /** Turns on what the conversations run on (`bySignIn`: asked by "Entrar"); answers why not, for the person, or nothing once it is on. */
  private readonly turnOn: (bySignIn: boolean) => Promise<string | undefined>
  private readonly listeners = new Set<() => void>()

  constructor(api: AccountApi, turnOn: (bySignIn: boolean) => Promise<string | undefined>) {
    this.api = api
    this.turnOn = turnOn
    api.onHandsAccount(state => this.take(state))
  }

  view(): AccountView {
    return accountView(this.state, { ...(this.note ? { note: this.note } : {}), leaving: this.leaving })
  }

  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Before the first list of profiles is drawn: whether "Entrar" turned the hands on, on another day. */
  async load(): Promise<void> {
    try { this.bySignIn = await this.api.handsBySignIn() } catch (err) { console.error('your agents', err) }
  }

  /**
   * The profiles a chooser offers. For as long as the person does not edit it, the retired one is left out, and the hands' own is
   * when "Entrar" turned the hands on.
   */
  offered(profiles: Profile[]): Profile[] {
    return profiles.filter(p => !isRetiredProfile(p) && !(this.bySignIn && isHandsFactoryProfile(p)))
  }

  /**
   * "Entrar" asks main to turn the hands on, through `ask`. With the hands `off` in this window its profile counts as left out from
   * the start: whatever list arrives before the answer never shows it.
   */
  async turningOn(off: boolean, ask: () => Promise<ExtensionTurnedOn>): Promise<ExtensionTurnedOn> {
    const had = this.bySignIn
    let marked = false
    if (off) this.bySignIn = true
    try {
      const r = await ask()
      marked = r.ok && r.bySignIn === true
      return r
    } finally { this.bySignIn = had || marked }
  }

  /** A chooser opened: where the account stands, and a fresh list of agents behind what is on screen. */
  async opened(): Promise<void> {
    this.say(undefined)
    try {
      if (!this.state) {
        const state = await this.api.getHandsAccount()
        // What main told meanwhile is newer.
        if (!this.state) this.take(state)
      }
      if (this.state?.state === 'in') await this.api.listHandsAgents()
    } catch (err) { console.error('your agents', err) }
  }

  async retry(): Promise<void> {
    this.say(LOOKING)
    try { await this.api.listHandsAgents() } catch { this.say(NO_ANSWER); return }
    if (this.note === LOOKING) this.say(undefined)
  }

  /** Before the sign-in shows: whether what it is for is on. When not, the group says why. */
  async ready(): Promise<boolean> {
    this.say(await this.on(true))
    return this.note === undefined
  }

  /** Starts signing in; the reason it did not start. The code and the end come with the state. */
  async signIn(address: string): Promise<Pick<HandsProblem, 'message'> | undefined> {
    try {
      const r = await this.api.signInHands(address)
      return r.ok || r.problem.kind === 'busy' ? undefined : r.problem
    } catch { return { message: NO_ANSWER } }
  }

  cancel(): void { void this.api.cancelHandsSignIn().catch(() => {}) }

  /** The sign-in's page, in the person's own browser. */
  openBrowser(): void {
    if (this.state?.state === 'entering' && this.state.url) this.api.openExternal(this.state.url)
  }

  /** Whether the person is out of the account now. */
  async signOut(): Promise<boolean> {
    if (this.leaving) return false
    this.leaving = true
    this.changed()
    let note: string | undefined
    let out = false
    try {
      out = (await this.api.signOutHands()).ok // what went wrong comes with the state
    } catch { note = NO_ANSWER }
    this.leaving = false
    this.note = note
    this.changed()
    return out
  }

  /** Whether the hands would find Claude Code on this machine. With no answer it is not said to be missing: the hands says so itself. */
  async claudeHere(): Promise<boolean> {
    try { return await this.api.claudeForHands() } catch { return true }
  }

  openClaudeInstall(): void { this.api.openExternal(CLAUDE_INSTALL_URL) }

  /** The pane of the agent picked, with what it runs on turned on. Claude Code opens only `allowed`: the person was asked now. */
  async launch(ref: string | undefined, allowed = false): Promise<AgentLaunch | { error: string }> {
    if (accountPick(ref ?? '')?.do === 'code' && !allowed) return { error: 'Falta a sua permissão para usar o Claude Code nesta sessão.' }
    const error = await this.on(false)
    if (error) return { error }
    return agentLaunch(this.state, ref) ?? { error: 'Esse agente não está mais na sua conta.' }
  }

  private async on(bySignIn: boolean): Promise<string | undefined> {
    try { return await this.turnOn(bySignIn) } catch { return NO_ANSWER }
  }

  private take(state: HandsAccountState): void {
    this.state = state
    if (state.address) this.lastAddress = state.address
    this.changed()
  }

  private say(note: string | undefined): void {
    this.note = note
    this.changed()
  }

  /** Tells the choosers only when there is something else to draw. */
  private changed(): void {
    const now = JSON.stringify([this.state, this.note, this.leaving])
    if (now === this.drawn) return
    this.drawn = now
    for (const l of [...this.listeners]) l()
  }
}
