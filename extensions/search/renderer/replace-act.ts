// `search.replace-all` as an agent runs it (window functions): a search of its own over the open projects, apart from the pad's,
// and the same replacement the pad does, with its guard (a file that changed since the search is left whole).
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { editsOf, SearchModel } from '../../../app/shared/vscode-search-model.ts'
import type { IFileMatch, ITextQuery } from '../../../app/shared/vscode-search.ts'
import { textOf, type AgentInput } from '../../command-input.ts'
import type { SearchOnceResult } from '../ipc.ts'
import { replaceAllConfirmation, type ReplaceFile, type ReplaceOutcome } from './replace-rules.ts'
import { engineErrorText, NO_FOLDER_MESSAGE } from './view-rules.ts'

/** The fields of the search, as the pad has them. */
export interface ReplaceQuery { search: string; regex: boolean; caseSensitive: boolean; wholeWord: boolean; include: string; exclude: string }

export interface ReplaceActDeps {
  /** The engine's query over the open projects; undefined when none is open. */
  query(fields: ReplaceQuery): ITextQuery | undefined
  searchOnce(query: ITextQuery): Promise<SearchOnceResult>
  apply(files: readonly ReplaceFile[]): Promise<ReplaceOutcome[]>
  caseInsensitive: boolean
}

export function replaceAllAct(ui: Pick<TetherUi, 'dialogs'>, deps: ReplaceActDeps) {
  return async (input: AgentInput): Promise<unknown> => {
    const text = (field: string): string => (typeof input[field] === 'string' ? input[field] : '')
    if (typeof input.replace !== 'string') throw new Error('"replace" is a text and is needed; empty erases what is found')
    const query = deps.query({
      search: textOf(input, 'search'), regex: input.regex === true, caseSensitive: input.caseSensitive === true, wholeWord: input.wholeWord === true,
      include: text('include'), exclude: text('exclude'),
    })
    if (!query) throw new Error(NO_FOLDER_MESSAGE)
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
      if (found.occurrences === 0) return { found, done: true, replaced: [], skipped: [] }
      if (input.confirmed !== true) {
        const answer = await ui.dialogs.ask(replaceAllConfirmation(found.occurrences, found.files, input.replace))
        if (answer.choice !== 'replace') return { found, done: false, replaced: [], skipped: [] }
      }
      const outcomes = await deps.apply(editsOf(model.searchResult, model))
      return {
        found, done: true,
        replaced: outcomes.flatMap(o => (o.status === 'replaced' ? [{ path: o.path, count: o.count }] : [])),
        skipped: outcomes.flatMap(o => (o.status === 'replaced' ? [] : [{ path: o.path, why: o.status === 'failed' ? o.message : o.status }])),
      }
    } finally { model.dispose() }
  }
}
