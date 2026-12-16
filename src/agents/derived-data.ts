// The data of a derived agent (src/agents/derived.ts, issue #85): its shape in <home>/agents.json, the checks and the edits on
// the list. Pure and free of node: the renderer imports it too.
import { AGENT_NAME_RE } from './registry.ts'

/** The agents another can be derived from. */
export const DERIVABLE_BASES = ['claude'] as const
export type DerivableBase = (typeof DERIVABLE_BASES)[number]

export interface DerivedAgent {
  /** The agent's name (SlotMeta.agent, profiles' `agent`): derived from the first name, never changed by a rename. */
  id: string
  base: DerivableBase
  /** As a person reads it: 'Meu agente'. */
  name: string
  /** An icon name of the app's grid, or a `data:image/svg+xml` / `data:image/png` URL the person sent. */
  icon: string
  /** `#rrggbb`, the icon's colour in the app. */
  color?: string
  /** What runs in place of the base's executable: an absolute path (`.exe`, `.cmd`) or a name on PATH. */
  command: string
  /** Where the agent keeps its sessions (the tether looks here); absent = the base's (~/.claude). */
  configDir?: string
}

/** What a client sends to create (no id) or edit (id) a derived agent. */
export type DerivedAgentInput = Omit<DerivedAgent, 'id'> & { id?: string }

export interface DerivedAgentsFile {
  v: 1
  agents: DerivedAgent[]
}

export const DERIVED_AGENTS_FILE = 'agents.json'
/** An icon the person sends is kept inline in the file: this caps it. */
export const MAX_ICON_DATA = 256 * 1024
const ICON_DATA_RE = /^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+/]+=*$/
const ICON_NAME_RE = /^[a-z][a-z0-9-]{0,47}$/
const COLOR_RE = /^#[0-9a-fA-F]{6}$/

export class DerivedAgentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DerivedAgentError'
  }
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}

export function isDerivableBase(x: unknown): x is DerivableBase {
  return (DERIVABLE_BASES as readonly unknown[]).includes(x)
}

/** Shape check of one entry of the file (validateDerivedAgent judges the content). */
export function isDerivedAgent(x: unknown): x is DerivedAgent {
  if (!isObject(x)) return false
  if (typeof x.id !== 'string' || !AGENT_NAME_RE.test(x.id) || x.id === 'shell') return false
  if (!isDerivableBase(x.base) || typeof x.name !== 'string' || typeof x.icon !== 'string' || typeof x.command !== 'string') return false
  if (x.color !== undefined && typeof x.color !== 'string') return false
  if (x.configDir !== undefined && typeof x.configDir !== 'string') return false
  return true
}

/** The file's text (undefined: no file) as the list of agents; a malformed file or entry is skipped, never thrown. */
export function parseDerivedAgents(text: string | undefined): { agents: DerivedAgent[]; problem?: string } {
  if (text === undefined || !text.trim()) return { agents: [] }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch (e) { return { agents: [], problem: `${DERIVED_AGENTS_FILE}: JSON inválido (${(e as Error).message})` } }
  if (!isObject(parsed) || parsed.v !== 1 || !Array.isArray(parsed.agents)) return { agents: [], problem: `${DERIVED_AGENTS_FILE}: formato desconhecido (esperado {"v":1,"agents":[...]})` }
  const agents: DerivedAgent[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const entry of parsed.agents) {
    if (!isDerivedAgent(entry) || seen.has(entry.id)) { skipped++; continue }
    seen.add(entry.id)
    agents.push(entry)
  }
  return skipped ? { agents, problem: `${DERIVED_AGENTS_FILE}: ${skipped} agente(s) malformado(s) ignorado(s)` } : { agents }
}

export function derivedAgentsText(agents: DerivedAgent[]): string {
  const file: DerivedAgentsFile = { v: 1, agents }
  return JSON.stringify(file, null, 2) + '\n'
}

/** Every problem of an input, in Portuguese (empty = valid). */
export function validateDerivedAgent(d: DerivedAgentInput): string[] {
  const errors: string[] = []
  if (typeof d.name !== 'string' || !d.name.trim()) errors.push('o agente precisa de um nome')
  if (!isDerivableBase(d.base)) errors.push(`só dá para derivar de ${DERIVABLE_BASES.join(', ')}`)
  if (typeof d.command !== 'string' || !d.command.trim()) errors.push('o comando é obrigatório: o executável que roda no lugar do agente base')
  if (typeof d.icon !== 'string' || !(ICON_NAME_RE.test(d.icon) || ICON_DATA_RE.test(d.icon))) errors.push('ícone inválido: escolha um da grade ou envie um SVG ou PNG')
  else if (d.icon.length > MAX_ICON_DATA) errors.push(`o ícone enviado é grande demais (até ${MAX_ICON_DATA / 1024} KB)`)
  if (d.color !== undefined && (typeof d.color !== 'string' || !COLOR_RE.test(d.color))) errors.push('cor inválida (use #rrggbb)')
  if (d.configDir !== undefined && typeof d.configDir !== 'string') errors.push('a pasta de config precisa ser um texto')
  if (d.id !== undefined && (typeof d.id !== 'string' || !AGENT_NAME_RE.test(d.id) || d.id === 'shell')) errors.push(`id inválido: ${JSON.stringify(d.id)}`)
  return errors
}

/** "Meu agente – cliente A" → "meu-agente-cliente-a": an agent name (AGENT_NAME_RE), never one in `taken`. */
export function derivedIdOf(name: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  used.add('shell')
  let base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (!/^[a-z]/.test(base)) base = `agente${base ? `-${base}` : ''}`
  base = base.slice(0, 28).replace(/-+$/, '')
  if (!used.has(base)) return base
  for (let n = 2; ; n++) {
    const id = `${base}-${n}`
    if (!used.has(id)) return id
  }
}

function normalize(d: DerivedAgentInput, id: string): DerivedAgent {
  const out: DerivedAgent = { id, base: d.base, name: d.name.trim(), icon: d.icon, command: d.command.trim() }
  if (d.color) out.color = d.color.toLowerCase()
  if (d.configDir?.trim()) out.configDir = d.configDir.trim()
  return out
}

/**
 * Inserts or replaces a derived agent (by id; a missing id is derived from the name, never one of `reserved`: the agents
 * registered by the extensions). Names are unique among the derived agents (case-insensitive). Throws DerivedAgentError.
 */
export function upsertDerivedAgent(agents: DerivedAgent[], input: DerivedAgentInput, reserved: Iterable<string> = []): { agents: DerivedAgent[]; agent: DerivedAgent } {
  const errors = validateDerivedAgent(input)
  if (errors.length) throw new DerivedAgentError(errors.join('\n'))
  const own = new Set(agents.map((a) => a.id))
  if (input.id !== undefined && !own.has(input.id)) throw new DerivedAgentError(`agente derivado não encontrado: ${input.id}`)
  const id = input.id ?? derivedIdOf(input.name, [...own, ...reserved])
  const name = input.name.trim().toLowerCase()
  const clash = agents.find((a) => a.id !== id && a.name.trim().toLowerCase() === name)
  if (clash) throw new DerivedAgentError(`já existe um agente chamado "${clash.name}"`)
  const agent = normalize(input, id)
  const next = agents.map((a) => (a.id === id ? agent : a))
  if (!own.has(id)) next.push(agent)
  return { agents: next, agent }
}

export function removeDerivedAgent(agents: DerivedAgent[], id: string): DerivedAgent[] {
  if (!agents.some((a) => a.id === id)) throw new DerivedAgentError(`agente derivado não encontrado: ${id}`)
  return agents.filter((a) => a.id !== id)
}
