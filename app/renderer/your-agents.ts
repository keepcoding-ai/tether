// The person's agents as the window holds them: one for every chooser (your-agents-rules.ts says what they show). It follows the
// account main keeps, asks for the list when a chooser opens and turns on what the conversations run on. The last list known
// stays while a new one is awaited. No DOM here.
import type { HandsAccountState, HandsProblem, TetherApi } from '../shared/api.ts'
import { accountView, agentLaunch, type AccountView, type AgentLaunch } from './your-agents-rules.ts'

export type AccountApi = Pick<TetherApi, 'getHandsAccount' | 'listHandsAgents' | 'signInHands' | 'cancelHandsSignIn' | 'signOutHands' | 'onHandsAccount' | 'openExternal'>

const NO_ANSWER = 'O tether não respondeu. Tente de novo.'
const LOOKING = 'Buscando os seus agentes…'

export class YourAgents {
  state: HandsAccountState | undefined
  /** The last organization seen, to fill the field when the person changes accounts (signing out forgets it). */
  lastAddress = ''
  private note: string | undefined
  private leaving = false
  /** What the choosers were last told of. */
  private drawn = JSON.stringify([undefined, undefined, false])
  private readonly api: AccountApi
  /** Turns on what the conversations run on; answers why not, for the person, or nothing once it is on. */
  private readonly turnOn: () => Promise<string | undefined>
  private readonly listeners = new Set<() => void>()

  constructor(api: AccountApi, turnOn: () => Promise<string | undefined>) {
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
    this.say(await this.on())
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

  /** The pane of the agent picked, with what it runs on turned on. */
  async launch(ref: string | undefined): Promise<AgentLaunch | { error: string }> {
    const error = await this.on()
    if (error) return { error }
    return agentLaunch(this.state, ref) ?? { error: 'Esse agente não está mais na sua conta.' }
  }

  private async on(): Promise<string | undefined> {
    try { return await this.turnOn() } catch { return NO_ANSWER }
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
