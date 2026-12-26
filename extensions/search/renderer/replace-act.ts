// `search.replace-all` and `search.replace` as an agent runs them (window functions): a search of its own, apart from the pad's,
// over the open projects or over the one folder named, and the same replacement the pad does, with its guard (a file that changed since the search is left whole).
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { editsOf, SearchModel } from '../../../app/shared/vscode-search-model.ts'
import type { IFileMatch, ITextQuery } from '../../../app/shared/vscode-search.ts'
import { pathOf, textOf, type AgentInput } from '../../command-input.ts'
import type { SearchOnceResult } from '../ipc.ts'
import { replaceAllConfirmation, type ReplaceFile, type ReplaceOutcome } from './replace-rules.ts'
import { engineErrorText, NO_FOLDER_MESSAGE } from './view-rules.ts'

/** The fields of the search, as the pad has them. */
export interface ReplaceQuery { search: string; regex: boolean; caseSensitive: boolean; wholeWord: boolean; include: string; exclude: string }

export interface ReplaceActDeps {
  /** The engine's query over `folder`, else over the open projects; undefined when none is open. */
  query(fields: ReplaceQuery, folder?: string): ITextQuery | undefined
  searchOnce(query: ITextQuery): Promise<SearchOnceResult>
  apply(files: readonly ReplaceFile[]): Promise<ReplaceOutcome[]>
  caseInsensitive: boolean
}

const replacedOf = (outcomes: readonly ReplaceOutcome[]) => outcomes.flatMap(o => (o.status === 'replaced' ? [{ path: o.path, count: o.count }] : []))
const skippedOf = (outcomes: readonly ReplaceOutcome[]) => outcomes.flatMap(o => (o.status === 'replaced' ? [] : [{ path: o.path, why: o.status === 'failed' ? o.message : o.status }]))

/** How many lines the edits of these files touch. */
const linesOf = (files: readonly ReplaceFile[]): number => files.reduce((sum, f) => {
  const lines = new Set<number>()
  for (const { range } of f.edits) for (let n = range.startLineNumber; n <= range.endLineNumber; n++) lines.add(n)
  return sum + lines.size
}, 0)

/** Runs the search of an input; `act` gets what was found, what replacing it writes, and the text that takes its place. */
function searched<T>(deps: ReplaceActDeps, act: (found: { occurrences: number; files: number; limitHit: boolean }, edits: () => ReplaceFile[], replace: string) => Promise<T>) {
  return async (input: AgentInput, folder?: string): Promise<T> => {
    const text = (field: string): string => (typeof input[field] === 'string' ? input[field] : '')
    if (typeof input.replace !== 'string') throw new Error('"replace" is a text and is needed; empty erases what is found')
    const query = deps.query({
      search: textOf(input, 'search'), regex: input.regex === true, caseSensitive: input.caseSensitive === true, wholeWord: input.wholeWord === true,
      include: text('include'), exclude: text('exclude'),
    }, folder)
    if (!query) throw new Error(NO_FOLDER_MESSAGE)
    // An absolute path in `include` makes a folder of its own in the query.
    if (folder !== undefined && !query.folderQueries.every(f => within(folder, f.folder, deps.caseInsensitive))) throw new Error(`"include" leads out of "${folder}": nothing was changed`)
    let matches: IFileMatch[] = []
    let limitHit = false
    if (query.folderQueries.length > 0) {
      const r = await deps.searchOnce(query)
      if (!r.ok) throw new Error(engineErrorText(r))
      matches = r.matches
      limitHit = r.limitHit
    }
    const model = new SearchModel({ caseInsensitive: deps.caseInsensitive })
    try {
      model.query = query
      model.replaceActive = true
      model.replaceString = input.replace
      model.searchResult.add(matches, true)
      const found = { occurrences: model.searchResult.count(), files: model.searchResult.fileCount(), limitHit }
      return await act(found, () => editsOf(model.searchResult, model), input.replace)
    } finally { model.dispose() }
  }
}

function within(folder: string, path: string, caseInsensitive: boolean): boolean {
  const key = (p: string): string => { const s = p.replaceAll('\\', '/').replace(/\/+$/, '') + '/'; return caseInsensitive ? s.toLowerCase() : s }
  return !path.split(/[\\/]/).includes('..') && key(path).startsWith(key(folder))
}

export function replaceAllAct(ui: Pick<TetherUi, 'dialogs'>, deps: ReplaceActDeps) {
  return (input: AgentInput): Promise<unknown> => searched(deps, async (found, edits, replace) => {
    if (found.occurrences === 0) return { found, done: true, replaced: [], skipped: [] }
    if (input.confirmed !== true) {
      const answer = await ui.dialogs.ask(replaceAllConfirmation(found.occurrences, found.files, replace))
      if (answer.choice !== 'replace') return { found, done: false, replaced: [], skipped: [] }
    }
    const outcomes = await deps.apply(edits())
    return { found, done: true, replaced: replacedOf(outcomes), skipped: skippedOf(outcomes) }
  })(input)
}

/** `search.replace`: in the one folder named, with no question; the input confirms it. */
export function replaceInFolderAct(deps: ReplaceActDeps) {
  return async (input: AgentInput): Promise<unknown> => {
    const folder = pathOf(input, 'folder')
    if (input.confirm !== true) throw new Error('nothing was changed: "confirm" has to be true')
    return searched(deps, async (found, edits) => {
      if (found.occurrences === 0) return { files: 0, lines: 0, limitHit: found.limitHit, replaced: [], skipped: [] }
      const files = edits()
      const outcomes = await deps.apply(files)
      const replaced = replacedOf(outcomes)
      const done = new Set(replaced.map(r => r.path))
      return { files: replaced.length, lines: linesOf(files.filter(f => done.has(f.path))), limitHit: found.limitHit, replaced, skipped: skippedOf(outcomes) }
    })(input, folder)
  }
}
