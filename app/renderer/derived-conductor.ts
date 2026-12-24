// "Quem conduz" in the derived agent's form (profiles.ts): Claude Code itself, or one of the person's agents, picked from the
// account the window holds (your-agents.ts). What the agent was saved with stays as it is until the person picks another one, so
// it can be edited with no network and signed out. Names come from outside: text only.
import type { AgentConductor } from '../../src/agents/derived-data.ts'
import { createSelect, type SelectButton } from './select-button.ts'
import type { YourAgents } from './your-agents.ts'

export type ConductorAccount = Pick<YourAgents, 'state' | 'opened' | 'onDidChange'>

/** Said when "Um dos seus agentes" has none chosen; it goes to this field (derived-agents.ts fieldOfAgentError). */
export const NO_CONDUCTOR = 'escolha qual dos seus agentes vai conduzir o Claude Code'

const keyOf = (c: { address: string; agentId: string }): string => `${c.address}\n${c.agentId}`

/** The agents that can be chosen: the one saved first, as it was saved, then the account's. */
export function conductorChoices(state: YourAgents['state'], saved: AgentConductor | undefined): AgentConductor[] {
  const mine = state?.state === 'in' ? (state.agents ?? []).map((a): AgentConductor => ({ address: state.address, agentId: a.id, agentName: a.name })) : []
  return saved ? [saved, ...mine.filter(c => keyOf(c) !== keyOf(saved))] : mine
}

/** Why the account's agents are not in the list; nothing when they are. */
export function conductorNote(state: YourAgents['state']): string | undefined {
  if (state?.state !== 'in') return 'Para ver os seus agentes aqui, entre na sua conta em Nova guia, no grupo Seus agentes.'
  if (state.problem?.kind === 'expired' || state.problem?.kind === 'no-account') return 'A sua entrada venceu. Entre de novo em Nova guia, no grupo Seus agentes.'
  if (state.problem) return state.problem.message
  if (!state.agents) return 'Buscando os seus agentes…'
  return state.agents.length ? undefined : 'Nenhum agente nesta conta. Peça acesso a quem cuida da sua organização.'
}

export class ConductorField {
  private readonly account: ConductorAccount
  private readonly changed: () => void
  private readonly self: HTMLInputElement
  private readonly agent: HTMLInputElement
  private readonly pick: HTMLElement
  private readonly select: SelectButton
  private readonly note: HTMLElement
  private saved: AgentConductor | undefined
  private chosen: AgentConductor | undefined

  /** `host`: the empty field of index.html; `changed`: who conducts changed. */
  constructor(host: HTMLElement, account: ConductorAccount, changed: () => void) {
    this.account = account
    this.changed = changed
    const title = make('span', '', 'Quem conduz')
    title.id = 'derived-conductor-title'
    const ways = make('span', 'derived-ways')
    ways.setAttribute('role', 'radiogroup')
    ways.setAttribute('aria-labelledby', title.id)
    this.self = radio('self')
    this.agent = radio('agent')
    ways.append(
      way(this.self, 'O próprio Claude Code', 'Com a conta da Anthropic desta máquina'),
      way(this.agent, 'Um dos seus agentes', 'Ele lembra, decide e comanda o Claude Code'))
    for (const r of [this.self, this.agent]) r.addEventListener('change', () => { this.paint(); this.changed() })
    this.select = createSelect({ rows: [], value: '', label: 'Agente', placeholder: 'Escolha o agente', onChange: v => {
      this.chosen = this.choices().find(c => keyOf(c) === v)
      this.changed()
    } })
    this.pick = make('span', 'derived-conductor-pick')
    this.note = make('span', 'hint')
    this.note.setAttribute('aria-live', 'polite')
    this.pick.append(make('span', '', 'Agente'), this.select.element, this.note)
    const error = make('span', 'field-error')
    error.dataset.for = 'conductor'
    error.hidden = true
    host.append(title, ways, this.pick, error)
    account.onDidChange(() => this.paint())
  }

  /** The form shows an agent: who conducts it, or nobody. */
  fill(conductor: AgentConductor | undefined): void {
    this.saved = this.chosen = conductor
    this.self.checked = !conductor
    this.agent.checked = !!conductor
    this.paint()
    void this.account.opened()
  }

  /** "Um dos seus agentes" is marked, with one chosen or not yet. */
  get led(): boolean { return this.agent.checked }

  /** The agent chosen, when one of them conducts; the one saved comes back exactly as it was. */
  read(): AgentConductor | undefined { return this.led ? this.chosen : undefined }

  private choices(): AgentConductor[] { return conductorChoices(this.account.state, this.saved) }

  private paint(): void {
    this.pick.hidden = !this.led
    const choices = this.choices()
    // The one chosen stays chosen when the account goes out of reach meanwhile.
    if (this.chosen && !choices.some(c => keyOf(c) === keyOf(this.chosen!))) choices.push(this.chosen)
    const twice = (name: string): boolean => choices.filter(c => c.agentName === name).length > 1
    this.select.setOptions(choices.map(c => ({ value: keyOf(c), label: c.agentName, icon: 'user', ...(twice(c.agentName) ? { hint: c.agentId } : {}) })))
    this.select.value = this.chosen ? keyOf(this.chosen) : ''
    this.select.disabled = !choices.length
    const note = conductorNote(this.account.state)
    this.note.textContent = note ?? ''
    this.note.hidden = !note
  }
}

function make(tag: string, className: string, text = ''): HTMLElement {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text) e.textContent = text
  return e
}

function radio(value: string): HTMLInputElement {
  const r = document.createElement('input')
  r.type = 'radio'
  r.name = 'conductor'
  r.value = value
  return r
}

function way(input: HTMLInputElement, name: string, hint: string): HTMLElement {
  const label = make('label', 'derived-way')
  const text = make('span', '')
  text.append(make('span', 'derived-way-n', name), make('span', 'hint', hint))
  label.append(input, text)
  return label
}
