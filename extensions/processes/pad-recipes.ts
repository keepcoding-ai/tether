// The pad "Processos"' "Receitas": the background process recipes the active extensions contribute (`contributes.procRecipes`,
// read through TetherUi.procs.recipes), as one more group of the mold's list (app/renderer/resource-pad.ts), so a recipe is a
// row like any other (title, the dim command line, its icons on hover and its "⋯") with one action of its own, ▶ "Ligar".
// "Ligar" fills `${port}` (a free port from the ports view) and `${home}` (the tether's home, from this extension's daemon
// half) and starts the process through TetherUi.procs.create with the recipe's lease. Nothing runs before that click. No DOM:
// the unit tests run these as they are.
import { fillProcRecipe, pickRecipePort, recipeNeedsPort, recipeProcName, type ContributedProcRecipe, type FilledProcRecipe, type PortTaken } from '../../app/renderer/proc-recipes.ts'
import type { ResourceRecord, RowAction as BarAction } from '../../app/renderer/resource-pad-rules.ts'

/** The group key of the recipes (an agent's name never starts with "!"). */
export const RECIPES = '!recipes'
export const RECIPES_LABEL = 'Receitas'
/** A recipe row's id: never a process' name (those have no ':'). */
export const RECIPE_PREFIX = 'recipe:'
export const START_RECIPE: BarAction = { id: 'recipe-start', slot: 'own', icon: 'play', tip: 'Ligar' }
export const RECIPE_ACTIONS: readonly BarAction[] = [START_RECIPE]

export const isRecipeId = (id: string): boolean => id.startsWith(RECIPE_PREFIX)
export const recipeRowId = (c: ContributedProcRecipe): string => `${RECIPE_PREFIX}${recipeProcName(c.extension, c.recipe.id)}`
/** The process a recipe row starts. */
export const recipeProcOf = (rowId: string): string => rowId.slice(RECIPE_PREFIX.length)

/** What a recipe row shows of the person's own act: "Ligando…", or tetherd's refusal. */
export interface RecipeRowState { busy?: boolean; error?: string }

/** The command line as the recipe writes it, placeholders and all (never a value: env goes by name only). */
export function recipeLine(c: ContributedProcRecipe): string {
  const r = c.recipe
  const env = Object.keys(r.env ?? {})
  return [[r.command, ...r.args].join(' '), env.length ? `+ ${env.join(', ')}` : ''].filter(Boolean).join(' · ')
}

/** A recipe as the mold shows it: a row of the "Receitas" group, always listed (an `active` record). */
export function recipeRecord(c: ContributedProcRecipe, state: RecipeRowState | undefined): ResourceRecord {
  const sub = state?.error ?? (state?.busy ? 'Ligando…' : recipeLine(c))
  return {
    id: recipeRowId(c), owner: RECIPES, state: 'active', title: c.recipe.label, sub, at: 0,
    sig: `${state?.busy ? 'b' : ''}\u0001${state?.error ?? ''}\u0001${c.recipe.lease.duration}`,
  }
}

/** The group's summary: "2 receitas". */
export const recipesSummary = (n: number): string => `${n} ${n === 1 ? 'receita' : 'receitas'}`

/** What "Ligar" needs from the core and the daemon half. */
export interface RecipeStartDeps {
  home(): Promise<string>
  ports(): Promise<{ rows?: readonly PortTaken[]; error?: string }>
  create(name: string, recipe: FilledProcRecipe, lease: { duration: string; reason: string }): Promise<{ error?: string }>
}

export type RecipeStart = { ok: true; name: string; port?: number } | { ok: false; error: string }

/** "Ligar": the placeholders filled, then one `proc-start` with the recipe's lease. The refusal comes back as text to show. */
export async function startRecipe(c: ContributedProcRecipe, deps: RecipeStartDeps): Promise<RecipeStart> {
  const name = recipeProcName(c.extension, c.recipe.id)
  let home: string
  try { home = await deps.home() } catch (err) { return { ok: false, error: `Não deu para saber a casa do tether: ${(err as Error).message}` } }
  let port: number | undefined
  if (recipeNeedsPort(c.recipe)) {
    const p = await deps.ports()
    if (p.error || !p.rows) return { ok: false, error: p.error ?? 'Não deu para ler as portas.' }
    port = pickRecipePort(p.rows, c.recipe.port!, name)
    if (port === undefined) return { ok: false, error: `Nenhuma porta livre perto de ${c.recipe.port}.` }
  }
  const filled = fillProcRecipe(c.recipe, { home, ...(port !== undefined ? { port } : {}) })
  const r = await deps.create(name, filled, c.recipe.lease)
  if (r.error) return { ok: false, error: r.error }
  return { ok: true, name, ...(port !== undefined ? { port } : {}) }
}
