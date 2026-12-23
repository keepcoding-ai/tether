// The issues in the top bar's search box (TetherUi.search): the title finds the open ones, the number finds any of them. One
// list request per question, answered by the daemon from memory (`open_only`). Nothing here touches the DOM or the app.
import type { SearchItem, SearchSource, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { Summary } from '../schema.ts'
import { issueTitled, TOP_SEARCH } from '../words.ts'
import { numberOf, ROWS_MAX, typedOf } from './chooser.ts'
import type { IssueListPage, ListArgs } from './client.ts'
import { fold } from './pad-rules.ts'
import { issuePaneId } from './pane-rules.ts'
import { pauseView, STAGE_NAME, waitingPause } from './view-rules.ts'

export interface SearchHost {
  list(args: ListArgs): Promise<IssueListPage>
  /** The issue of that number, whatever its state; undefined when there is none. */
  byNumber(number: number): Promise<Summary | undefined>
  links: Pick<TetherUi['links'], 'follow'>
  /** The clock of the pause's age. */
  now(): number
}

/** The state as the `+` says it: the pause when paused, else the stage. */
function stateOf(s: Summary, now: number): string {
  if (!s.pause) return STAGE_NAME[s.stage]
  const pause = pauseView(s.pause, now)
  return `${waitingPause(s) ?? pause.text}${pause.canReturn ? ' · pode voltar' : ''}`
}

const rowOf = (s: Summary, now: number): SearchItem =>
  ({ id: s.id, name: issueTitled(s), icon: 'flag', detail: stateOf(s, now), paneId: issuePaneId(s.id) })

/** Titles that start with the text, then titles with every word, then what else the daemon matched; the daemon's newest-first stays inside each. */
function ranked(issues: readonly Summary[], typed: string): Summary[] {
  const text = fold(typed)
  const words = text.split(' ')
  const rank = (s: Summary): number => {
    const title = fold(s.title)
    return title.startsWith(text) ? 0 : words.every((w) => title.includes(w)) ? 1 : 2
  }
  return [...issues].sort((a, b) => rank(a) - rank(b))
}

export function issueSearch(host: SearchHost): SearchSource {
  return {
    ...TOP_SEARCH,
    remote: true,
    async items(query) {
      const typed = typedOf(query)
      const number = numberOf(typed)
      // The number is read by itself (the list leaves out closed and hibernated); that reading failing takes nothing from the list.
      const [named, page] = await Promise.all([
        number === undefined ? undefined : host.byNumber(number).catch(() => undefined),
        host.list({ text: typed, open_only: true, limit: 2 * ROWS_MAX }),
      ])
      const now = host.now()
      const others = ranked(page.issues, typed).filter((s) => s.id !== named?.id)
      return [...(named ? [named] : []), ...others].map((s) => rowOf(s, now))
    },
    open: (id) => { host.links.follow({ kind: 'issue', id }) },
  }
}
