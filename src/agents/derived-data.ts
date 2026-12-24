// The data of a derived agent (src/agents/derived.ts, issue #85): its shape in <home>/agents.json, the checks and the edits on
// the list. Pure and free of node: the renderer imports it too. The same file keeps the edits of the agents that come with the
// tether (`originals`): the same fields, each one optional, laid over the extension's agent (src/agents/original-edits.ts).
import { ledByProblems, checkedLedBy, type LedBy } from './led-by.ts'
import { AGENT_NAME_RE } from './registry.ts'

/** The agents another can be derived from. */
export const DERIVABLE_BASES = ['claude'] as const
export type DerivableBase = (typeof DERIVABLE_BASES)[number]

/** The Soul agent that conducts a derived agent's Claude Code (src/agents/led-claude.ts); `agentName` is how a person reads it. */
export interface AgentConductor extends LedBy {
  agentName: string
}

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
  /** What runs in place of the base's executable: an absolute path (`.exe`, `.cmd`) or a name on PATH. Empty with a `conductor`: the hands runs. */
  command: string
  /** Who conducts it: the hands opens Claude Code with this agent present, and sets the command and the config folder. Absent = Claude Code itself. */
  conductor?: AgentConductor
  /** Where the agent keeps its sessions (the tether looks here); absent = the base's (~/.claude). */
  configDir?: string
  /** Args right after the command, before everything the tether and the launch profile add (a wrapper's own args). */
  args?: string[]
  /** Env of every launch of the agent; a launch profile's variable of the same name wins. */
  env?: Record<string, string>
}

/** What a client sends to create (no id) or edit (id) a derived agent; `command` may be missing only with a `conductor`. */
export type DerivedAgentInput = Omit<DerivedAgent, 'id' | 'command'> & { id?: string; command?: string }

/**
 * An agent that comes with the tether (an extension's: claude, codex…) as the person edited it: a derived agent's fields, each
 * one optional; an absent field is the agent's own. `command` runs in place of the executable the tether would find on PATH.
 */
export interface OriginalAgentEdit {
  /** The agent's name, as the extension registers it. */
  id: string
  name?: string
  icon?: string
  color?: string
  command?: string
  /** Only for the agents another can be derived from (DERIVABLE_BASES): their config folder. */
  configDir?: string
  /** As DerivedAgent.args: right after the command, before what the tether and the profile add. */
  args?: string[]
  /** As DerivedAgent.env: under the launch profile's. */
  env?: Record<string, string>
}

export interface DerivedAgentsFile {
  v: 1
  agents: DerivedAgent[]
  /** Absent when no original agent was edited. */
  originals?: OriginalAgentEdit[]
}

/** The agents whose executable the tether finds by another way (claude-soul runs the hands engine): their command cannot be edited. */
export const FIXED_COMMAND_AGENTS: readonly string[] = ['claude-soul']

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

function isStringList(x: unknown): x is string[] {
  return Array.isArray(x) && x.every((v) => typeof v === 'string')
}

function isStringMap(x: unknown): x is Record<string, string> {
  return isObject(x) && Object.values(x).every((v) => typeof v === 'string')
}

/** The launch fields' shape (absent is fine): `args` a list of texts, `env` a map of text to text. */
function launchShapeOk(x: Record<string, unknown>): boolean {
  return (x.args === undefined || isStringList(x.args)) && (x.env === undefined || isStringMap(x.env))
}

export function isDerivableBase(x: unknown): x is DerivableBase {
  return (DERIVABLE_BASES as readonly unknown[]).includes(x)
}

function isConductor(x: unknown): x is AgentConductor {
  return isObject(x) && [x.address, x.agentId, x.agentName].every((v) => typeof v === 'string' && v.trim() !== '')
}

/** Shape check of one entry of the file (validateDerivedAgent judges the content); a conducted one may come with no command. */
export function isDerivedAgent(x: unknown): x is DerivedAgent {
  if (!isObject(x)) return false
  if (typeof x.id !== 'string' || !AGENT_NAME_RE.test(x.id) || x.id === 'shell') return false
  if (!isDerivableBase(x.base) || typeof x.name !== 'string' || typeof x.icon !== 'string') return false
  if (x.conductor !== undefined && !isConductor(x.conductor)) return false
  if (typeof x.command !== 'string' && !(x.command === undefined && x.conductor !== undefined)) return false
  if (x.color !== undefined && typeof x.color !== 'string') return false
  if (x.configDir !== undefined && typeof x.configDir !== 'string') return false
  return launchShapeOk(x)
}

/** Shape check of one original agent's edit (validateOriginalEdit judges the content). */
export function isOriginalEdit(x: unknown): x is OriginalAgentEdit {
  if (!isObject(x)) return false
  if (typeof x.id !== 'string' || !AGENT_NAME_RE.test(x.id) || x.id === 'shell') return false
  return (['name', 'icon', 'color', 'command', 'configDir'] as const).every((k) => x[k] === undefined || typeof x[k] === 'string') && launchShapeOk(x)
}

/** The file read: `originals` only when some original agent was edited. */
export interface DerivedAgentsRead {
  agents: DerivedAgent[]
  originals?: OriginalAgentEdit[]
  problem?: string
}

/** The file's text (undefined: no file) as the list of agents; a malformed file or entry is skipped, never thrown. */
export function parseDerivedAgents(text: string | undefined): DerivedAgentsRead {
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
    agents.push(entry.command === undefined ? { ...entry, command: '' } : entry)
  }
  const originals: OriginalAgentEdit[] = []
  const edited = new Set<string>()
  for (const entry of Array.isArray(parsed.originals) ? parsed.originals : []) {
    if (!isOriginalEdit(entry) || edited.has(entry.id)) { skipped++; continue }
    edited.add(entry.id)
    originals.push(entry)
  }
  const out: DerivedAgentsRead = originals.length ? { agents, originals } : { agents }
  if (skipped) out.problem = `${DERIVED_AGENTS_FILE}: ${skipped} agente(s) malformado(s) ignorado(s)`
  return out
}

export function derivedAgentsText(agents: DerivedAgent[], originals: readonly OriginalAgentEdit[] = []): string {
  const file: DerivedAgentsFile = { v: 1, agents, ...(originals.length ? { originals: [...originals] } : {}) }
  return JSON.stringify(file, null, 2) + '\n'
}

/** Every problem of an input, in Portuguese (empty = valid). */
export function validateDerivedAgent(d: DerivedAgentInput): string[] {
  const errors: string[] = []
  if (typeof d.name !== 'string' || !d.name.trim()) errors.push('o agente precisa de um nome')
  if (!isDerivableBase(d.base)) errors.push(`só dá para derivar de ${DERIVABLE_BASES.join(', ')}`)
  if (d.conductor !== undefined) errors.push(...conductorProblems(d.conductor))
  else if (typeof d.command !== 'string' || !d.command.trim()) errors.push('o comando é obrigatório: o executável que roda no lugar do agente base')
  if (d.icon === undefined) errors.push(ICON_INVALID)
  errors.push(...lookProblems(d))
  if (d.id !== undefined && (typeof d.id !== 'string' || !AGENT_NAME_RE.test(d.id) || d.id === 'shell')) errors.push(`id inválido: ${JSON.stringify(d.id)}`)
  return errors
}

function conductorProblems(c: unknown): string[] {
  if (!isObject(c)) return ['quem conduz o agente precisa de um endereço, um id e um nome']
  return [...ledByProblems(c), ...(typeof c.agentName === 'string' && c.agentName.trim() ? [] : ['falta o nome de quem conduz o agente'])]
}

const ICON_INVALID = 'ícone inválido: escolha um da grade ou envie um SVG ou PNG'

/** The checks a derived agent and an original's edit share: icon (when given), colour, config folder, args and env. */
function lookProblems(d: { icon?: unknown; color?: unknown; configDir?: unknown; args?: unknown; env?: unknown }): string[] {
  const errors: string[] = []
  if (typeof d.icon === 'string' && !(ICON_NAME_RE.test(d.icon) || ICON_DATA_RE.test(d.icon))) errors.push(ICON_INVALID)
  else if (typeof d.icon === 'string' && d.icon.length > MAX_ICON_DATA) errors.push(`o ícone enviado é grande demais (até ${MAX_ICON_DATA / 1024} KB)`)
  else if (d.icon !== undefined && typeof d.icon !== 'string') errors.push(ICON_INVALID)
  if (d.color !== undefined && (typeof d.color !== 'string' || !COLOR_RE.test(d.color))) errors.push('cor inválida (use #rrggbb)')
  if (d.configDir !== undefined && typeof d.configDir !== 'string') errors.push('a pasta de config precisa ser um texto')
  if (d.args !== undefined && !isStringList(d.args)) errors.push('a linha de comando precisa ser uma lista de textos')
  if (d.env !== undefined && !isStringMap(d.env)) errors.push('as variáveis de ambiente precisam ser um mapa de texto para texto')
  else if (d.env !== undefined) {
    for (const key of Object.keys(d.env)) {
      if (!key.trim()) continue // dropped when saved
      if (/[=\s]/.test(key.trim())) errors.push(`nome de variável inválido: ${JSON.stringify(key)}`)
      else if (/^TETHER_/i.test(key.trim())) errors.push(`a variável ${key} não pode ficar no agente: as variáveis TETHER_* identificam o slot para o tether`)
    }
  }
  return errors
}

/** `args` and `env` absent when empty (an env entry without a name is dropped): an agent without them keeps the file as it was. */
function launchFieldsOf(d: { args?: string[]; env?: Record<string, string> }): { args?: string[]; env?: Record<string, string> } {
  const out: { args?: string[]; env?: Record<string, string> } = {}
  if (d.args?.length) out.args = [...d.args]
  const env = Object.entries(d.env ?? {}).filter(([k]) => k.trim())
  if (env.length) out.env = Object.fromEntries(env.map(([k, v]) => [k.trim(), v]))
  return out
}

/** Every problem of an original agent's edit, in Portuguese (empty = valid). Blank fields are fine: they mean the agent's own. */
export function validateOriginalEdit(e: OriginalAgentEdit): string[] {
  const errors: string[] = []
  if (typeof e.id !== 'string' || !AGENT_NAME_RE.test(e.id) || e.id === 'shell') errors.push(`id inválido: ${JSON.stringify(e.id)}`)
  if (e.name !== undefined && typeof e.name !== 'string') errors.push('o nome precisa ser um texto')
  if (e.command !== undefined && typeof e.command !== 'string') errors.push('o comando precisa ser um texto')
  else if (e.command?.trim() && FIXED_COMMAND_AGENTS.includes(e.id)) errors.push(`o comando de ${e.id} não se troca aqui: o Tether o acha pelo hands`)
  errors.push(...lookProblems(e))
  if (typeof e.configDir === 'string' && e.configDir.trim() && !isDerivableBase(e.id)) errors.push(`a pasta de config só se troca em ${DERIVABLE_BASES.join(', ')}`)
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
  // Conducted: an empty command, so a tether from before the conductor keeps the entry in the file (it asks for the text there).
  const out: DerivedAgent = { id, base: d.base, name: d.name.trim(), icon: d.icon, command: d.conductor ? '' : (d.command ?? '').trim() }
  if (d.color) out.color = d.color.toLowerCase()
  if (d.conductor) out.conductor = { ...checkedLedBy(d.conductor), agentName: d.conductor.agentName.trim() }
  else if (d.configDir?.trim()) out.configDir = d.configDir.trim()
  return { ...out, ...launchFieldsOf(d) }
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

/** The edit without its blank fields; undefined when nothing is left (the agent as it comes). */
export function normalizeOriginalEdit(e: OriginalAgentEdit): OriginalAgentEdit | undefined {
  const out: OriginalAgentEdit = { id: e.id }
  if (e.name?.trim()) out.name = e.name.trim()
  if (e.icon) out.icon = e.icon
  if (e.color && out.icon) out.color = e.color.toLowerCase()
  if (e.command?.trim()) out.command = e.command.trim()
  if (e.configDir?.trim()) out.configDir = e.configDir.trim()
  Object.assign(out, launchFieldsOf(e))
  return Object.keys(out).length > 1 ? out : undefined
}

/**
 * Lays an edit over an original agent, in place of the one it had: an edit with every field blank removes it (back to the
 * agent as it comes). Its name, when given, is unique among the derived agents and the other edits. Throws DerivedAgentError.
 */
export function upsertOriginalEdit(originals: OriginalAgentEdit[], input: OriginalAgentEdit, derived: readonly DerivedAgent[] = []): { originals: OriginalAgentEdit[]; edit?: OriginalAgentEdit } {
  const errors = validateOriginalEdit(input)
  if (errors.length) throw new DerivedAgentError(errors.join('\n'))
  const edit = normalizeOriginalEdit(input)
  const name = edit?.name?.toLowerCase()
  const clash = name ? [...derived, ...originals.filter((o) => o.id !== input.id)].find((a) => a.name?.trim().toLowerCase() === name) : undefined
  if (clash) throw new DerivedAgentError(`já existe um agente chamado "${clash.name}"`)
  const rest = originals.filter((o) => o.id !== input.id)
  if (!edit) return { originals: rest }
  const at = originals.findIndex((o) => o.id === input.id)
  const next = at < 0 ? [...rest, edit] : originals.map((o) => (o.id === input.id ? edit : o))
  return { originals: next, edit }
}
