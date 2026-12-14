// The `+` (the chooser's type "Issues", prefix `!`): rows, order and the way an issue is created or opened from it. The rows are
// asked of the daemon for the text typed (`list {text}`), so the source is `remote`: the chooser asks once the typing pauses and
// drops an answer for an old text. Nothing here touches the DOM or the app: `ChooserHost` is what it needs.
import type { ChoiceResolution, ChooserPlace, ChooserSource } from '../../../app/renderer/ext-api.ts'
import type { ChooserSourceItem } from '../../../app/renderer/chooser-types.ts'
import type { ArgsOf, Summary } from '../schema.ts'
import type { ActResult, IssueListPage, ListArgs } from './client.ts'
import { issueNo, issueTitled } from '../words.ts'
import { fold } from './pad-rules.ts'
import { issueParams, issuePaneId, paneTitle } from './pane-rules.ts'
import { pauseView, STAGE_NAME, waitingPause } from './view-rules.ts'
import { sharedDetail, type SharedInfo } from './wf-rules.ts'
import { ISSUE_COMPONENT, ISSUE_TAB } from '../manifest.ts'

/** The most issues the `+` lists. */
export const ROWS_MAX = 50

const SECTION = { label: 'Issues', icon: 'flag' } as const
export const NEW_ID = 'new'
export const FAILED_ID = 'unavailable'
export const HIBERNATED_ID = 'hibernated'
export const RETURN_ID = 'can-return'

export interface ChooserHost {
  list(args: ListArgs): Promise<IssueListPage>
  create(args: ArgsOf<'create'>): Promise<ActResult>
  /** The issue of that number, whatever its state (closed and hibernated too); undefined when there is none. */
  byNumber?(number: number): Promise<Summary | undefined>
  /** The slot of the agent that pane is (a shell or a note: undefined). */
  agentOf(paneId: string): string | undefined
  /** The ids of the tabs of the pane's group, in order. */
  groupOf(paneId: string): readonly string[]
  /** The app's picker asking for a title: the text, or undefined when the person cancelled. */
  ask(): Promise<string | undefined>
  /** The issue has a tab open: it is brought forward. */
  reveal(issue: string): boolean
  /** The app's picker over issues (the hibernated ones, the ones that may return): the id picked, or undefined when the person leaves. */
  pickIssue(title: string, rows: readonly { id: string; label: string; detail: string }[]): Promise<string | undefined>
  /** The clock of the pause's age. */
  now(): number
  /** The shared workflows, read only now (after the title): absent where the screen does not offer them. */
  workflows?(): Promise<readonly SharedInfo[]>
  /** The app's picker over `workflowRows`: the value of the row picked (NO_WORKFLOW or a name), undefined on Esc. */
  pickWorkflow?(rows: readonly WorkflowRow[]): Promise<string | undefined>
}

export const NO_WORKFLOW = ''
export interface WorkflowRow { value: string; label: string; detail?: string }

/** The second pick of a creation: "Nenhum" first, then each shared workflow by name with its rule count; no workflows, no rows (no pick). */
export function workflowRows(shared: readonly SharedInfo[]): WorkflowRow[] {
  if (shared.length === 0) return []
  return [{ value: NO_WORKFLOW, label: 'Nenhum' }, ...shared.map((w) => ({ value: w.name, label: w.name, detail: sharedDetail(w) }))]
}

/** The words the person types, as one trimmed line (the daemon folds the rest). */
export const typedOf = (query: string | undefined): string => (query ?? '').trim().replace(/\s+/g, ' ')

/** The issue number the text is, alone ("16", "#16"); undefined for any other text. */
export function numberOf(typed: string): number | undefined {
  const m = /^#?([1-9]\d{0,8})$/.exec(typed)
  return m ? Number(m[1]) : undefined
}

const words = (text: string): string[] => text.split(' ').filter((w) => w !== '')

/** "Criar issue: <typed>" (primary) with text, "Nova issue…" without. The typed text rides in the id: the chooser opens a row by id. */
export function createRow(typed: string): ChooserSourceItem {
  const base = { icon: 'plus', section: SECTION, keywords: ['issue', 'criar', 'nova', 'novo', ...words(typed)] }
  if (typed === '') return { ...base, id: NEW_ID, name: 'Nova issue…', hint: 'você dá o nome; o dono é o agente ao lado, se houver', button: { verb: 'create', name: 'issue…' } }
  return { ...base, id: `${NEW_ID}:${typed}`, name: `Criar issue: ${typed}`, hint: 'com este título; o dono é o agente ao lado, se houver', primary: true, button: { verb: 'create', name: `issue: ${typed}` } }
}

/** One open issue: its number and title, who owns it and in which state (the screen's English names), and how many things wait for the person. */
export function issueRow(s: Summary, typed: string, now: number = Date.now()): ChooserSourceItem {
  const pause = s.pause ? pauseView(s.pause, now) : undefined
  const hint = `${s.ownerName ?? 'sem dono'} · ${STAGE_NAME[s.stage]}`
  // The daemon decided that this issue answers the text (it also reads tags, owner and body): the words stay as keywords so the chooser's own filter keeps it.
  return {
    id: s.id, name: issueTitled(s), icon: 'flag', section: SECTION,
    // A paused issue says so in its hint: what the person waits for is the pause an agent made and she has not seen.
    hint: pause ? `${hint} · ${waitingPause(s) ?? pause.text}${pause.canReturn ? ' · pode voltar' : ''}` : hint,
    keywords: [issueNo(s.number), String(s.number), ...s.tags, ...(s.ownerName ? [s.ownerName] : []), ...words(typed)],
    exact: [issueNo(s.number), String(s.number)],
    ...(s.withYou > 0 ? { badge: String(s.withYou) } : {}),
    button: { verb: 'open', name: issueTitled(s) },
  }
}

/** The row that opens the hibernated issues the list leaves out (N of them). */
export const hibernatedRow = (n: number, typed: string): ChooserSourceItem => ({
  id: HIBERNATED_ID, name: `hibernadas (${n})`, icon: 'moon', section: SECTION, keywords: ['hibernadas', 'hibernada', ...words(typed)],
  hint: 'fora da lista; escolha uma para abrir', button: { verb: 'open', name: 'as hibernadas' },
})

/** The row that opens the paused issues that may come back now. */
export const returnRow = (n: number, typed: string): ChooserSourceItem => ({
  id: RETURN_ID, name: `pode voltar (${n})`, icon: 'arrow-counter-clockwise', section: SECTION, keywords: ['pode', 'voltar', 'pausadas', ...words(typed)],
  hint: 'pausadas que já podem ser retomadas', button: { verb: 'open', name: 'as que podem voltar' },
})

/** The issues to list: the ones waiting for the person first, then the others, each group newest first, at most ROWS_MAX. */
export function orderIssues(waiting: readonly Summary[], rest: readonly Summary[]): Summary[] {
  const seen = new Set<string>()
  const out: Summary[] = []
  for (const s of [...waiting.filter((x) => x.withYou > 0), ...rest]) {
    if (seen.has(s.id)) continue
    seen.add(s.id)
    out.push(s)
    if (out.length === ROWS_MAX) break
  }
  return out
}

/** The agent that owns an issue made beside `reference`: the agent of that pane, else of the tab just before it in its group, else just after. */
export function neighbourAgent(reference: string | undefined, group: readonly string[], agentOf: (paneId: string) => string | undefined): string | undefined {
  if (!reference) return undefined
  const own = agentOf(reference)
  if (own) return own
  const at = group.indexOf(reference)
  if (at < 0) return undefined
  for (const id of [group[at - 1], group[at + 1]]) {
    const agent = id === undefined ? undefined : agentOf(id)
    if (agent) return agent
  }
  return undefined
}

/** What a refusal or a failure says: the cause the client wrote, and that nothing was made and the text is still there. */
export const refusalWords = (e: unknown): string => {
  const cause = (e instanceof Error ? e.message : String(e)).trimEnd()
  return `${cause}${/[.!?…]$/.test(cause) ? '' : '.'} Nada foi criado; o que você digitou continua no campo.`
}

/** The tab to open for an issue (the same the link opens); `title` as `issueTitled` writes it. */
export function paneOptionsOf(issue: string, title: string | undefined): { id: string; component: string; tabComponent: string; title: string; params: Record<string, unknown> } {
  return { id: issuePaneId(issue), component: ISSUE_COMPONENT, tabComponent: ISSUE_TAB, title: paneTitle(title), params: issueParams(issue) }
}

/**
 * The creation after the title, the gesture of the `+` (the pad has the dialog, new-issue.ts): the workflow is asked now, only when the screen offers it
 * (Esc or "Nenhum" still creates the issue); the issue made, or the refusal in words (nothing was made).
 */
export async function createIssue(host: Pick<ChooserHost, 'create' | 'workflows' | 'pickWorkflow'>, title: string, owner: string | undefined): Promise<{ id: string; number: number; title: string } | { error: string }> {
  try {
    const wfRows = host.workflows && host.pickWorkflow ? workflowRows(await host.workflows()) : []
    const workflow = wfRows.length === 0 ? NO_WORKFLOW : (await host.pickWorkflow!(wfRows)) ?? NO_WORKFLOW
    const r = await host.create({ title, ...(owner ? { owner } : {}), ...(workflow === NO_WORKFLOW ? {} : { workflow }) })
    return { id: r.summary.id, number: r.summary.number, title: r.summary.title }
  } catch (e) {
    return { error: refusalWords(e) }
  }
}

/** `titleOf`: the number and title of an issue the screen already knows. */
export function issueChooser(host: ChooserHost, titleOf: (issue: string) => string | undefined): ChooserSource {
  let failure = ''
  const rows = async (query: string | undefined): Promise<readonly ChooserSourceItem[]> => {
    const typed = typedOf(query)
    const text = typed === '' ? {} : { text: typed }
    const number = numberOf(typed)
    try {
      // A number is also asked for by itself: the list leaves out the closed and the hibernated, and may be cut before it. That
      // reading failing (its file is broken) takes nothing from the list, which has its own failure.
      const [named, waiting, rest] = await Promise.all([
        number === undefined ? undefined : host.byNumber?.(number).catch(() => undefined),
        host.list({ ...text, with_you: true, limit: ROWS_MAX }),
        host.list({ ...text, limit: 2 * ROWS_MAX }),
      ])
      failure = ''
      const now = host.now()
      const ordered = orderIssues(waiting.issues, rest.issues).filter((s) => s.id !== named?.id)
      // The name starts with the number, so the chooser ranks a title that starts with the text as high as the create row: the order given here keeps it first.
      const starts = (s: Summary): boolean => typed !== '' && fold(s.title).startsWith(fold(typed))
      const back = ordered.filter((s) => s.pause?.canReturn === true).length
      return [
        ...(named ? [issueRow(named, typed, now)] : []),
        ...ordered.filter(starts).map((s) => issueRow(s, typed, now)), createRow(typed), ...ordered.filter((s) => !starts(s)).map((s) => issueRow(s, typed, now)),
        ...(back > 0 ? [returnRow(back, typed)] : []), ...((rest.hibernated ?? 0) > 0 ? [hibernatedRow(rest.hibernated!, typed)] : []),
      ]
    } catch (e) {
      // The daemon is away or refused: the person still sees why, and can still create (which will say the same, in words).
      failure = e instanceof Error ? e.message : String(e)
      return [createRow(typed), {
        id: FAILED_ID, name: 'Não consegui listar as issues', icon: 'warning', section: SECTION, keywords: words(typed),
        hint: failure.length > 90 ? `${failure.slice(0, 89)}…` : failure, button: { verb: 'open', name: 'o motivo' },
      }]
    }
  }

  const make = async (title: string, place: ChooserPlace): Promise<ChoiceResolution> => {
    const owner = neighbourAgent(place.reference, place.reference ? host.groupOf(place.reference) : [], (id) => host.agentOf(id))
    const r = await createIssue(host, title, owner)
    return ('error' in r ? { error: r.error } : { options: paneOptionsOf(r.id, issueTitled(r)) }) as ChoiceResolution
  }

  return {
    remote: true,
    items: (query) => rows(query),
    open: async (id, place) => {
      if (id === FAILED_ID) return { error: `${failure || 'Não consegui ler as issues.'} Confira o tetherd e abra o + de novo.` }
      if (id === HIBERNATED_ID || id === RETURN_ID) {
        const hibernated = id === HIBERNATED_ID
        try {
          const page = await host.list(hibernated ? { pause: 'hibernated', limit: ROWS_MAX } : { canReturn: true, limit: ROWS_MAX })
          const now = host.now()
          const picked = await host.pickIssue(hibernated ? 'Issues hibernadas' : 'Issues que podem voltar', page.issues.map((s) => ({ id: s.id, label: issueTitled(s), detail: s.pause ? pauseView(s.pause, now).text : '' })))
          if (picked === undefined) return undefined
          if (host.reveal(picked)) return { done: true }
          const found = page.issues.find((s) => s.id === picked)
          return { options: paneOptionsOf(picked, found ? issueTitled(found) : titleOf(picked)) } as ChoiceResolution
        } catch (e) { return { error: `${e instanceof Error ? e.message : String(e)} Confira o tetherd e abra o + de novo.` } }
      }
      if (id === NEW_ID) {
        const named = await host.ask()
        // Cancelled: nothing is created and the chooser stays as it was.
        return named === undefined ? undefined : make(named, place)
      }
      if (id.startsWith(`${NEW_ID}:`)) return make(id.slice(NEW_ID.length + 1), place)
      if (host.reveal(id)) return { done: true }
      return { options: paneOptionsOf(id, titleOf(id)) } as ChoiceResolution
    },
  }
}
