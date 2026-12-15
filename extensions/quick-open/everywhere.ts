// Ctrl+P across projects, the pure part (no DOM): how the active root's answer and the other projects' answer become
// the sections of the list, which project a row opens from, and the texts the person reads. ui.ts draws what this decides.
import { listFailureText, type ProjectRef, type QuickOpenItem, type QuickOpenResult } from '../../app/shared/quick-open.ts'

/** Where the box searches (kept here so this module stays free of ui.ts). */
export interface ScopeLike {
  root: string | undefined
  kind: 'project' | 'folder' | 'none'
  name: string
}

/** One separator and its rows. `kind` is the row's `data-kind`. */
export interface Section {
  label: string
  kind: 'recent' | 'file'
  items: QuickOpenItem[]
}

/** The state of the other projects' part of one search. */
export interface OthersState {
  /** The projects other than the active root, as they were when the search started. */
  projects: ProjectRef[]
  /** The answer of searchOthers; absent until it arrives. */
  answer?: QuickOpenResult
  /** Why searchOthers failed. */
  failure?: string
}

/** Separator of the other projects' files. */
export const OTHERS_LABEL = 'em outros projetos'

/** Same file path: slashes and trailing separators do not matter; case only where the file system ignores it. */
export function samePath(a: string, b: string, caseSensitive: boolean): boolean {
  const norm = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\\/g, '/')
  return caseSensitive ? norm(a) === norm(b) : norm(a).toLowerCase() === norm(b).toLowerCase()
}

/** The known projects that are not the active root. */
export function otherProjects(root: string | undefined, projects: readonly ProjectRef[], caseSensitive: boolean): ProjectRef[] {
  return projects.filter(p => root === undefined || !samePath(p.path, root, caseSensitive))
}

/** Whether the search asks for the other projects' files: a query, other projects, and a first answer that listed. */
export function wantsOthers(query: string, others: readonly ProjectRef[], first: QuickOpenResult): boolean {
  return query.trim() !== '' && others.length > 0 && first.error === undefined
}

/**
 * The sections in order: a pasted path, recent files, the root's matches, then the other projects' files. A file already
 * shown as a pasted path is not repeated among the others.
 */
export function sectionsOf(first: QuickOpenResult, query: string, others: QuickOpenResult | undefined, caseSensitive: boolean): Section[] {
  const out: Section[] = []
  const direct = first.direct ?? []
  if (direct.length > 0) out.push({ label: 'caminho', kind: 'file', items: direct })
  if (first.recent.length > 0) out.push({ label: 'abertos recentemente', kind: 'recent', items: first.recent })
  if (query.trim() !== '' && first.files.length > 0) out.push({ label: first.recent.length ? 'resultados de arquivo' : 'arquivos', kind: 'file', items: first.files })
  const rest = (others?.files ?? []).filter(f => !direct.some(d => samePath(d.path, f.path, caseSensitive)))
  if (rest.length > 0) out.push({ label: OTHERS_LABEL, kind: 'file', items: rest })
  return out
}

/** The project a file opens from: its row's own project (a pasted path or another project's file), else the active root. */
export function rootOfPath(path: string, first: QuickOpenResult, others: QuickOpenResult | undefined, caseSensitive: boolean): string {
  const rows = [...(first.direct ?? []), ...(others?.files ?? [])]
  const project = rows.find(r => r.project && samePath(r.path, path, caseSensitive))?.project
  return project?.path ?? first.root
}

/** The field's placeholder: names the scope and says the other projects are searched too. */
export function placeholderText(scope: ScopeLike, hasOthers: boolean): string {
  const tail = 'pelo nome (arquivo:linha vai à linha); > procura comandos'
  if (!hasOthers) {
    const where = scope.kind === 'project' ? ` no projeto ${scope.name}` : scope.kind === 'folder' ? ` em ${scope.name}` : ''
    return `Procurar arquivo${where} ${tail}`
  }
  if (scope.kind === 'none') return `Procurar arquivo em todos os projetos ${tail}`
  const where = scope.kind === 'project' ? `no projeto ${scope.name}` : `em ${scope.name}`
  return `Procurar arquivo ${where} e nos outros ${tail}`
}

/** "em <folder>", or "no projeto <name>" when the root searched is the active project's. */
function inWhere(scope: ScopeLike, root: string, caseSensitive: boolean): string {
  return scope.kind === 'project' && scope.root !== undefined && samePath(scope.root, root, caseSensitive) ? `no projeto ${scope.name}` : `em ${root}`
}

/** What the box says under an empty list. `others` is absent for a search with no other project (or one that never asks). */
export function emptyTextOf(o: { scope: ScopeLike; first: QuickOpenResult; query: string; others: OthersState; caseSensitive: boolean }): string {
  const { first, query, others } = o
  const where = first.root
  if (first.error !== undefined) return `Não consegui listar os arquivos${where ? ` de ${where}` : ''}: ${listFailureText(first.error)}`
  const hasOthers = others.projects.length > 0
  const q = query.trim()
  if (q === '') return `Digite para procurar arquivos ${inWhere(o.scope, where, o.caseSensitive)}${hasOthers ? ' e nos outros projetos' : ''}. Digite > para procurar um comando.`
  if (first.pending && first.total === 0) return `Listando os arquivos de ${where}…`
  if (!hasOthers) return `Nenhum arquivo para “${q}” ${inWhere(o.scope, where, o.caseSensitive)}.`
  if (others.failure !== undefined) return `Não consegui listar os arquivos dos outros projetos: ${listFailureText(others.failure)}`
  if (!others.answer || others.answer.pending) return `Procurando “${q}” nos outros projetos…`
  return `Nenhum arquivo para “${q}” em nenhum projeto.${others.answer.truncated ? ' Parte dos arquivos ficou de fora da busca.' : ''}`
}
