// Derived agents in the app (src/agents/derived.ts, issue #85): each one is an agent like the extensions' (an AgentUi, so the
// lists, the chooser, the tabs and the profile manager know it), drawn with its own icon in its colour. The list comes from main
// (<home>/agents.json); `applyDerivedAgents` keeps the AgentUi registry and the run-time icons in step with it. The same file
// keeps the person's edits of the original agents: their name and icon are laid over the extension's AgentUi (setAgentLook).
import type { DerivedAgent, OriginalAgentEdit } from '../../src/agents/derived-data.ts'
import { agentUi, ownAgentUi, registerAgentUi, setAgentBase, setAgentLook, shownAgentNames } from './agent-ui.ts'
import { pictureIcon, registerCustomIcon, tintedIcon, type IconName } from './icons.ts'

/** The icons a derived agent picks from (icons.ts names); "Enviar…" adds a picture of its own. */
export const DERIVED_ICON_GRID: readonly IconName[] = ['sparkle', 'diamond', 'scales', 'bird', 'gear-six', 'feather', 'moon-stars', 'hexagon', 'flower-lotus']
/** The colours a derived agent picks from. */
export const DERIVED_COLORS: readonly string[] = ['#5fa8ff', '#12a08a', '#e0b04a', '#d9667a', '#a07cf0', '#8d95a3']

let list: DerivedAgent[] = []
let live = new Map<string, { key: string; dispose(): void }>()
let rev = 0
let originals: OriginalAgentEdit[] = []
let originalLive = new Map<string, { key: string; dispose(): void }>()

/** The person's edit of an original agent (an extension's), when there is one. */
export function originalEdit(name: string): OriginalAgentEdit | undefined {
  return originals.find(o => o.id === name)
}

/** The derived agents as main last gave them. */
export function derivedAgents(): readonly DerivedAgent[] { return list }

export function derivedAgent(name: string): DerivedAgent | undefined {
  return list.find(a => a.id === name)
}

/** The derived agents of a base agent, in the file's order. */
export function derivedOf(base: string): DerivedAgent[] {
  return list.filter(a => a.base === base)
}

/** The agents shown (agent-ui.ts motorShown), without 'shell': the native ones (registration order), then the derived ones, alphabetical by name. Each derived agent is a section of its own. */
export function agentsInOrder(): string[] {
  const names = shownAgentNames()
  const byId = new Map(list.map(a => [a.id, a]))
  const native = names.filter(n => !byId.has(n))
  const derived = names.filter(n => byId.has(n)).sort((x, y) => byId.get(x)!.name.localeCompare(byId.get(y)!.name, 'pt-BR'))
  return [...native, ...derived]
}

export type AgentField = 'name' | 'conductor' | 'command' | 'configDir' | 'args' | 'env' | 'icon' | 'color' | 'general'

/** Which field of the derived agent's form a validator line (src/agents/derived.ts, Portuguese) is about. */
export function fieldOfAgentError(line: string): AgentField {
  if (/conduz|organização do agente|id de um agente/i.test(line)) return 'conductor'
  if (/precisa de um nome|agente chamado/i.test(line)) return 'name'
  if (/linha de comando/i.test(line)) return 'args'
  if (/variáve/i.test(line)) return 'env'
  if (/comando/i.test(line)) return 'command'
  if (/pasta/i.test(line)) return 'configDir'
  if (/ícone/i.test(line)) return 'icon'
  if (/^cor /i.test(line)) return 'color'
  return 'general'
}

/** The last part of a command path, as the list shows it (`agent.exe`). */
export function commandName(command: string): string {
  return command.split(/[\\/]/).filter(Boolean).pop() ?? command
}

/** The element of a derived agent's icon: a picture it was given, or a grid icon in its colour. */
export function derivedIcon(a: Pick<DerivedAgent, 'icon' | 'color'>): SVGSVGElement {
  return a.icon.startsWith('data:') ? pictureIcon(a.icon) : tintedIcon(a.icon as IconName, a.color)
}

/** The name and icon of each edited original agent laid over its AgentUi; an edit gone gives the agent back its own. */
function applyOriginalEdits(edits: readonly OriginalAgentEdit[]): void {
  originals = [...edits]
  const next = new Map<string, { key: string; dispose(): void }>()
  const wanted = new Map(edits.map(e => [e.id, e]))
  for (const [id, cur] of originalLive) {
    const e = wanted.get(id)
    if (e && JSON.stringify(e) === cur.key) { next.set(id, cur); continue }
    cur.dispose()
  }
  for (const e of edits) {
    if (next.has(e.id) || !ownAgentUi(e.id)) continue
    const iconName = e.icon ? `original-${e.id}-${++rev}` : undefined
    const iconReg = iconName ? registerCustomIcon(iconName, () => derivedIcon({ icon: e.icon!, ...(e.color ? { color: e.color } : {}) })) : undefined
    setAgentLook(e.id, { ...(e.name ? { label: e.name } : {}), ...(iconName ? { icon: iconName } : {}) })
    next.set(e.id, { key: JSON.stringify(e), dispose: () => { setAgentLook(e.id, undefined); iconReg?.dispose() } })
  }
  originalLive = next
}

/** Registers (and re-registers on a change, drops when gone) the AgentUi and the icon of each derived agent; `edits`: the originals'. */
export function applyDerivedAgents(agents: readonly DerivedAgent[], edits: readonly OriginalAgentEdit[] = []): void {
  applyOriginalEdits(edits)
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
    setAgentBase(a.id, a.base)
    next.set(a.id, { key: JSON.stringify(a), dispose: () => { setAgentBase(a.id, undefined); uiReg.dispose(); iconReg.dispose() } })
  }
  live = next
}
