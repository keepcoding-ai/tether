// Derived agents in the app (src/agents/derived.ts, issue #85): each one is an agent like the extensions' (an AgentUi, so the
// lists, the chooser, the tabs and the profile manager know it), drawn with its own icon in its colour. The list comes from main
// (<home>/agents.json); `applyDerivedAgents` keeps the AgentUi registry and the run-time icons in step with it.
import type { DerivedAgent } from '../../src/agents/derived-data.ts'
import { agentUi, agentUiNames, registerAgentUi } from './agent-ui.ts'
import { pictureIcon, registerCustomIcon, tintedIcon, type IconName } from './icons.ts'

/** The icons a derived agent picks from (icons.ts names); "Enviar…" adds a picture of its own. */
export const DERIVED_ICON_GRID: readonly IconName[] = ['sparkle', 'diamond', 'scales', 'bird', 'gear-six', 'feather', 'moon-stars', 'hexagon', 'flower-lotus']
/** The colours a derived agent picks from. */
export const DERIVED_COLORS: readonly string[] = ['#5fa8ff', '#12a08a', '#e0b04a', '#d9667a', '#a07cf0', '#8d95a3']

let list: DerivedAgent[] = []
let live = new Map<string, { key: string; dispose(): void }>()
let rev = 0

/** The derived agents as main last gave them. */
export function derivedAgents(): readonly DerivedAgent[] { return list }

export function derivedAgent(name: string): DerivedAgent | undefined {
  return list.find(a => a.id === name)
}

/** The derived agents of a base agent, in the file's order. */
export function derivedOf(base: string): DerivedAgent[] {
  return list.filter(a => a.base === base)
}

/** The agents with an AgentUi, each base followed by its derived agents (registration order otherwise), without 'shell'. */
export function agentsInOrder(): string[] {
  const names = agentUiNames()
  const derived = new Set(list.map(a => a.id))
  const out: string[] = []
  for (const n of names) {
    if (derived.has(n)) continue
    out.push(n)
    for (const d of derivedOf(n)) if (names.includes(d.id)) out.push(d.id)
  }
  for (const n of names) if (!out.includes(n)) out.push(n) // a derived agent whose base has no AgentUi
  return out
}

export type AgentField = 'name' | 'command' | 'configDir' | 'icon' | 'color' | 'general'

/** Which field of the derived agent's form a validator line (src/agents/derived.ts, Portuguese) is about. */
export function fieldOfAgentError(line: string): AgentField {
  if (/precisa de um nome|agente chamado/i.test(line)) return 'name'
  if (/comando/i.test(line)) return 'command'
  if (/pasta/i.test(line)) return 'configDir'
  if (/ícone/i.test(line)) return 'icon'
  if (/^cor /i.test(line)) return 'color'
  return 'general'
}

/** The last part of a command path, as the list shows it (`portia.exe`). */
export function commandName(command: string): string {
  return command.split(/[\\/]/).filter(Boolean).pop() ?? command
}

/** The element of a derived agent's icon: a picture it was given, or a grid icon in its colour. */
export function derivedIcon(a: Pick<DerivedAgent, 'icon' | 'color'>): SVGSVGElement {
  return a.icon.startsWith('data:') ? pictureIcon(a.icon) : tintedIcon(a.icon as IconName, a.color)
}

/** Registers (and re-registers on a change, drops when gone) the AgentUi and the icon of each derived agent. */
export function applyDerivedAgents(agents: readonly DerivedAgent[]): void {
  list = [...agents]
  const next = new Map<string, { key: string; dispose(): void }>()
  const wanted = new Map(agents.map(a => [a.id, a]))
  for (const [id, cur] of live) {
    const a = wanted.get(id)
    if (a && JSON.stringify(a) === cur.key) { next.set(id, cur); continue }
    cur.dispose()
  }
  for (const a of agents) {
    if (next.has(a.id)) continue
    // An extension's agent of the same name keeps its place: main and tetherd skip this derived one too.
    if (agentUi(a.id)) continue
    const name = `derived-${a.id}-${++rev}`
    const iconReg = registerCustomIcon(name, () => derivedIcon(a))
    const base = agentUi(a.base)
    const uiReg = registerAgentUi({
      name: a.id,
      label: a.name,
      icon: name,
      keywords: [a.id, a.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), ...(base?.keywords ?? [])],
      argsPlaceholder: base?.argsPlaceholder ?? '--dangerously-skip-permissions',
    })
    next.set(a.id, { key: JSON.stringify(a), dispose: () => { uiReg.dispose(); iconReg.dispose() } })
  }
  live = next
}
