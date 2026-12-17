// How the app names and draws each agent (F9 §4.8 AgentUi): the agent extensions register theirs (extensions/claude,
// extensions/soul) through TetherUi.agents; 'shell' is the core's. Pure (no DOM), so the rule modules (chooser, loading,
// situations) read it too. An agent with no AgentUi (its extension is off, or never installed) offers nothing new: its
// profiles leave the lists the person picks from (core/motor-shown.ts), and a pane of it already open says "Agente
// indisponível" instead of disappearing.
import type { IDisposable } from '../shared/vscode-lifecycle.ts'
import { toDisposable } from '../shared/vscode-lifecycle.ts'
import { isMotorShown, type MotorsOn } from '../../src/core/motor-shown.ts'

export interface AgentUi {
  /** The daemon's agent name (SlotMeta.agent): 'claude'. */
  name: string
  /** As a person reads it: 'Claude', 'soul'. */
  label: string
  /** An icon name of icons.ts (a string here: this module stays free of the SVG imports). */
  icon: string
  /** Aliases the chooser's search matches for this agent's profiles (folded, never shown). */
  keywords: readonly string[]
  /** The profile form's args placeholder. */
  argsPlaceholder: string
}

const uis = new Map<string, AgentUi>()
/** The name and icon the person gave an original agent (derived-agents.ts), laid over its AgentUi wherever the app reads it. */
const looks = new Map<string, Partial<Pick<AgentUi, 'label' | 'icon' | 'keywords'>>>()

function withLook(ui: AgentUi): AgentUi {
  const look = looks.get(ui.name)
  return look ? { ...ui, ...look } : ui
}

/** Lays a name and an icon over an agent's AgentUi (undefined: back to its own). */
export function setAgentLook(name: string, look: { label?: string; icon?: string } | undefined): void {
  const own: Partial<Pick<AgentUi, 'label' | 'icon' | 'keywords'>> = {}
  if (look?.label) {
    own.label = look.label
    own.keywords = [...(uis.get(name)?.keywords ?? []), look.label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()]
  }
  if (look?.icon) own.icon = look.icon
  if (Object.keys(own).length) looks.set(name, own)
  else looks.delete(name)
}

/** The AgentUi as its extension registered it, without the person's name and icon. */
export function ownAgentUi(name: string): AgentUi | undefined {
  return uis.get(name)
}

export function registerAgentUi(ui: AgentUi): IDisposable {
  if (ui.name === 'shell' || uis.has(ui.name)) throw new Error(`o agente ${ui.name} já tem descrição na interface`)
  uis.set(ui.name, ui)
  return toDisposable(() => { if (uis.get(ui.name) === ui) uis.delete(ui.name) })
}

export function agentUi(name: string): AgentUi | undefined {
  const ui = uis.get(name)
  return ui && withLook(ui)
}

/**
 * The engine of an agent kind as lists draw it: the icon name (icons.ts) and the name a person reads ("Soul", "Claude").
 * 'shell' is the terminal; a kind with no AgentUi keeps its own name and the terminal's icon.
 */
export function engineOf(kind: string): { icon: string; label: string } {
  if (kind === 'shell') return { icon: 'terminal-window', label: 'Shell' }
  const ui = agentUi(kind)
  return ui ? { icon: ui.icon, label: ui.label } : { icon: 'terminal-window', label: kind }
}

/** The agents the app can offer (registration order), without 'shell'. */
export function agentUiNames(): string[] {
  return [...uis.keys()]
}

/** The base of each derived agent registered here (derived-agents.ts): a derived agent is shown only while its base is. */
const bases = new Map<string, string>()

export function setAgentBase(name: string, base: string | undefined): void {
  if (base === undefined) bases.delete(name)
  else bases.set(name, base)
}

/** The app's agents as core/motor-shown.ts reads them: on while they have an AgentUi (only active extensions register one). */
export const appMotors: MotorsOn = { isOn: name => uis.has(name), baseOf: name => bases.get(name) }

/** The motor is shown to the person here ('shell' always). */
export const motorShown = (kind: string): boolean => isMotorShown(kind, appMotors)

/** `agentUiNames` without the agents the person does not see (a derived agent whose base is off). */
export function shownAgentNames(): string[] {
  return agentUiNames().filter(motorShown)
}

/** A slot or profile of an agent the app has no description for: it is shown, but cannot run here. */
export function isAgentUnavailable(kind: string): boolean {
  return kind !== 'shell' && !uis.has(kind)
}

/**
 * A per-kind table read from the registry: 'shell' answers `shell`, a registered agent `of(ui)`, any other name
 * `fallback(name)`. Indexed like the fixed `Record<SlotKind, T>` tables it replaces.
 */
export function agentTable<T>(shell: T, of: (ui: AgentUi) => T, fallback: (name: string) => T): Record<string, T> {
  return new Proxy({} as Record<string, T>, {
    get: (_t, key) => {
      if (typeof key !== 'string') return undefined
      if (key === 'shell') return shell
      const ui = agentUi(key)
      return ui ? of(ui) : fallback(key)
    },
  })
}
