// The background process recipes the extensions contribute (`contributes.procRecipes`, extensions/types.ts), as pure rules: the
// manifest's checks, the process' name, the placeholders `${port}` and `${home}` filled into the recipe tetherd takes, the free port
// picked from the ports view (`ui.procs.ports()`), and the registry of the recipes declared now (TetherUi.procs.recipes). No DOM.
import type { ProcRecipeContribution } from '../../extensions/types.ts'
import { parseSpan } from '../shared/resource-lease.ts'
import { toDisposable, type IDisposable } from '../shared/vscode-lifecycle.ts'

/** The process name tetherd accepts (PROC_NAME_RE of src/daemon/procs.ts, a node module the renderer does not load). */
const PROC_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** A recipe's own id: the tail of the process' name. */
const RECIPE_ID = /^[a-z0-9][a-z0-9_-]*$/
const PLACEHOLDER = /\$\{([^}]*)\}/g
const KNOWN = new Set(['port', 'home'])

/** A recipe with the extension that declared it. */
export interface ContributedProcRecipe { extension: string; recipe: ProcRecipeContribution }

/** The recipe as tetherd takes it (`ProcRecipe` of src/daemon/procs.ts, structurally). */
export interface FilledProcRecipe { command: string; args: string[]; cwd: string; env: Record<string, string>; ports: number[]; description?: string }

/** The process' name in tetherd: `<extension>-<id>`. */
export const recipeProcName = (extension: string, id: string): string => `${extension}-${id}`

const texts = (r: ProcRecipeContribution): string[] => [r.command, ...r.args, ...Object.values(r.env ?? {}), r.cwd ?? '']
const usesPort = (r: ProcRecipeContribution): boolean => texts(r).some(t => t.includes('${port}'))
const isAbsolute = (p: string): boolean => /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/')

/** What is wrong with an extension's recipes (empty: all good), in Portuguese, one line per problem. */
export function procRecipeProblems(extension: string, recipes: readonly ProcRecipeContribution[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const r of recipes) {
    const at = `${extension}: receita ${r.id || '(sem id)'}`
    if (!RECIPE_ID.test(r.id) || !PROC_NAME.test(recipeProcName(extension, r.id))) out.push(`${at}: id inválido (minúsculas, dígitos, - e _; o nome do processo fica com até 64)`)
    if (seen.has(r.id)) out.push(`${at}: id repetido`)
    seen.add(r.id)
    if (!r.label?.trim()) out.push(`${at}: sem label`)
    if (!r.command?.trim()) out.push(`${at}: sem command`)
    if (!Array.isArray(r.args) || r.args.some(a => typeof a !== 'string')) out.push(`${at}: args precisa ser uma lista de textos`)
    for (const [name, value] of Object.entries(r.env ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) out.push(`${at}: variável com nome inválido: ${name}`)
      if (typeof value !== 'string') out.push(`${at}: a variável ${name} precisa de um texto`)
    }
    for (const t of texts(r)) {
      for (const m of t.matchAll(PLACEHOLDER)) if (!KNOWN.has(m[1]!)) out.push(`${at}: marcador desconhecido \${${m[1]}} (só \${port} e \${home})`)
    }
    if (r.cwd !== undefined && !r.cwd.startsWith('${home}') && !isAbsolute(r.cwd)) out.push(`${at}: cwd precisa ser absoluto ou começar com \${home}`)
    if (usesPort(r) && !(Number.isInteger(r.port) && r.port! > 0 && r.port! < 65536)) out.push(`${at}: usa \${port} e precisa de port (1 a 65535)`)
    if (r.port !== undefined && !usesPort(r)) out.push(`${at}: declara port sem usar \${port}`)
    if (!r.lease || parseSpan(r.lease.duration) === undefined) out.push(`${at}: lease.duration inválida (ex.: 24h)`)
    if (!r.lease?.reason?.trim()) out.push(`${at}: lease sem motivo`)
  }
  return out
}

/** `text` with `${port}` and `${home}` replaced (one pass: a value that holds `${…}` is not read again). */
export function fillPlaceholders(text: string, values: { home: string; port?: number }): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    if (name === 'home') return values.home
    if (name === 'port' && values.port !== undefined) return String(values.port)
    return whole
  })
}

/** The recipe tetherd takes, with the placeholders filled; `ports` declares the port when `${port}` was used. */
export function fillProcRecipe(r: ProcRecipeContribution, values: { home: string; port?: number }): FilledProcRecipe {
  const f = (t: string): string => fillPlaceholders(t, values)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(r.env ?? {})) env[k] = f(v)
  return {
    command: f(r.command),
    args: r.args.map(f),
    cwd: f(r.cwd ?? '${home}'),
    env,
    ports: usesPort(r) && values.port !== undefined ? [values.port] : [],
    ...(r.description ? { description: r.description } : {}),
  }
}

/** Does the recipe need a free port. */
export const recipeNeedsPort = usesPort

/** A row of the ports view, as much as the pick needs (`PortRow` of src/daemon/ports.ts). */
export interface PortTaken { port: number; listening: boolean; declaredBy?: readonly { name: string }[] }

/**
 * The port for `${port}`: `preferred` or the next one (up to 100 tries) that nothing listens on and no other process declares; the
 * recipe's own process (`self`) declaring it does not count, since starting again re-registers it. Undefined: none free.
 */
export function pickRecipePort(rows: readonly PortTaken[], preferred: number, self: string): number | undefined {
  const taken = new Set<number>()
  for (const r of rows) if (r.listening || (r.declaredBy ?? []).some(d => d.name !== self)) taken.add(r.port)
  for (let p = preferred; p < Math.min(65536, preferred + 100); p++) if (!taken.has(p)) return p
  return undefined
}

/** The recipes declared now, in declaration order; a declaration lasts as long as its disposable. */
export class ProcRecipeRegistry {
  private readonly entries: ContributedProcRecipe[] = []
  private readonly listeners = new Set<() => void>()

  /** Declares an extension's recipes; throws with the problems when any is invalid (the extension then fails to activate). */
  declare(extension: string, recipes: readonly ProcRecipeContribution[]): IDisposable {
    const problems = procRecipeProblems(extension, recipes)
    if (problems.length) throw new Error(`receitas de processo inválidas: ${problems.join('; ')}`)
    const mine = recipes.map(recipe => ({ extension, recipe }))
    this.entries.push(...mine)
    this.fire()
    return toDisposable(() => {
      let changed = false
      for (const e of mine) { const i = this.entries.indexOf(e); if (i !== -1) { this.entries.splice(i, 1); changed = true } }
      if (changed) this.fire()
    })
  }

  all(): readonly ContributedProcRecipe[] { return this.entries }

  onDidChange(listener: () => void): IDisposable {
    this.listeners.add(listener)
    return toDisposable(() => { this.listeners.delete(listener) })
  }

  private fire(): void { for (const l of [...this.listeners]) { try { l() } catch (err) { console.error('procs.recipes', err) } } }
}
