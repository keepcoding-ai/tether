// Quick Open (Ctrl+P), the renderer side: the palette's box without `>`. Two parts: the files of the active project (the
// project that contains the focused pane's folder, else that folder itself, else the explorer's current project) come
// first, with the recently opened ones on top as VS Code shows "recently opened" above "file results"; then, later and
// under "em outros projetos", the best files of every other project, each tagged with its project. Main lists and
// ranks them with VS Code's scorer (app/main/file-index.ts). A pasted path is found in whichever project has it.
// `file:42` / `file:42:7` opens at the line and column. A file opens from its own project's folder.
// Enter opens in the focused pane's tab group (a tab already showing the file is focused, not duplicated), Ctrl+Enter
// beside it; what a file opens as is the core's (app/renderer/file-open.ts) and the openers' (the note's).
// The history of opened files lives in the renderer's localStorage (a UI convenience, like the palette's recents; under
// TETHER_HOME/electron), one list for every root: each root shows the entries under it. The composition (sections,
// texts, the root of a path) is pure and lives in everywhere.ts.
import { icon, ICON_NAMES, type IconName } from '../../app/renderer/icons.ts'
import type { LabelledPane } from '../../app/renderer/ext-api.ts'
import type { OpenFileOptions } from '../../app/renderer/file-open.ts'
import { rangeRuns } from '../../app/renderer/word-filter.ts'
import { emptyTextOf, otherProjects, type OthersState, placeholderText, rootOfPath, sectionsOf, wantsOthers } from './everywhere.ts'
import { failedResult, fileIcon, type LineColumn, parseLineSuffix, pushHistory, type ProjectRef, type QuickOpenItem, type QuickOpenResult, readHistory } from '../../app/shared/quick-open.ts'

const HISTORY_KEY = 'tether.quickOpen.history'
const ICON_SET = new Set<string>(ICON_NAMES)

/** Where the box searches: a project (its name is shown), a plain folder, or nothing (main falls back to the notes folder). */
export interface QuickOpenScope {
  root: string | undefined
  kind: 'project' | 'folder' | 'none'
  /** The project's or the folder's name; empty for 'none'. */
  name: string
}

export interface QuickOpenHost {
  /** The scope now: the project holding the focused pane's folder, else that folder, else the explorer's current project. */
  scope(): QuickOpenScope
  /** The main side of the extension (extensions/quick-open/ipc.ts); `root` is the folder to list (undefined: the notes folder). */
  search(root: string | undefined, query: string, recent: string[], projects: ProjectRef[]): Promise<QuickOpenResult | null>
  /** The other projects' files for the query (ranked together, each with its `project`); null when a newer call replaced it. */
  searchOthers(root: string | undefined, query: string, projects: ProjectRef[]): Promise<QuickOpenResult | null>
  /** The known projects (the explorer's folders): a pasted path is also looked for in each. */
  projects(): ProjectRef[]
  /** The box opened: `projects` are the known ones, whose lists main refreshes in the background. */
  refresh(root: string | undefined, projects: ProjectRef[]): void
  end(): void
  /** The panes wearing a label whose name holds the text. */
  panes(text: string): LabelledPane[]
  /** Opens a file the way the core does (inspect, an opener, the system's program). */
  openFile(path: string, opts: OpenFileOptions): Promise<void>
}

export interface QuickOpenSearch {
  result: QuickOpenResult
  position: LineColumn | undefined
  query: string
  /** The pane's folder the search started from (what main takes as the active root). */
  cwd: string | undefined
  /** The other projects, the answer of their part and its failure: captured per search, never shared between two. */
  others: OthersState
  /** The panes whose label the text names: the "guias" group, above the files. */
  panes: LabelledPane[]
}

function caseSensitivePaths(): boolean {
  return !/Windows|Macintosh/.test(navigator.userAgent)
}

export class QuickOpen {
  private readonly host: QuickOpenHost
  private last: QuickOpenSearch | undefined

  constructor(host: QuickOpenHost) {
    this.host = host
  }

  history(): string[] {
    try { return readHistory(localStorage.getItem(HISTORY_KEY)) } catch { return [] }
  }

  /** A file was opened (by Quick Open or any other way): it goes on top of the history. */
  remember(path: string): void {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(pushHistory(this.history(), path, caseSensitivePaths()))) } catch { /* storage unavailable: no history */ }
  }

  private othersNow(root: string | undefined): ProjectRef[] {
    return otherProjects(root, this.host.projects(), caseSensitivePaths())
  }

  /** The box opened in this mode: main starts a search session (lists the root now, and the other projects in the background). */
  begin(): void {
    // Best effort: whatever fails here fails the search too, which says why in the box.
    try {
      const root = this.host.scope().root
      this.host.refresh(root, this.host.projects())
    } catch (err) { console.error('quick open:', err) }
  }

  /** The box closed: main drops the session's list and cache. */
  end(): void {
    try { this.host.end() } catch (err) { console.error('quick open:', err) }
  }

  /** Searches; null when a newer search replaced this one (the box shows that one). A failure comes back as a result with `error`. */
  async search(text: string): Promise<QuickOpenSearch | null> {
    const { query, position } = parseLineSuffix(text)
    const cwd = this.host.scope().root
    const projects = this.host.projects()
    let result: QuickOpenResult | null
    try {
      result = await this.host.search(cwd, query, this.history(), projects)
    } catch (err) {
      console.error('quick open:', err)
      result = failedResult(cwd ?? '', err instanceof Error ? err.message : String(err))
    }
    if (!result) return null
    this.last = { result, position, query, cwd, panes: this.host.panes(query), others: { projects: otherProjects(cwd, projects, caseSensitivePaths()) } }
    return this.last
  }

  /** Whether the search can still ask for the other projects (the first part's answer has no error and there are some). */
  canMore(s: QuickOpenSearch): boolean {
    return s.others.answer === undefined && s.others.failure === undefined && wantsOthers(s.query, s.others.projects, s.result)
  }

  /**
   * The later part of `s`: the first part plus the other projects' files, as a new search value. Null when a newer
   * search replaced this one. A failure leaves the first part as it is: the same search comes back with `failure`
   * only when the first part has no rows (its empty text then says why); with rows it is null.
   */
  async more(s: QuickOpenSearch): Promise<QuickOpenSearch | null> {
    let answer: QuickOpenResult | null
    try {
      answer = await this.host.searchOthers(s.cwd, s.query, s.others.projects)
    } catch (err) {
      console.error('quick open:', err)
      const rows = sectionsOf(s.result, s.query, undefined, caseSensitivePaths()).length > 0
      return rows ? null : { ...s, others: { ...s.others, failure: err instanceof Error ? err.message : String(err) } }
    }
    if (!answer) return null
    const composed: QuickOpenSearch = { ...s, others: { ...s.others, answer } }
    if (this.last === s) this.last = composed
    return composed
  }

  /** The field's placeholder: it names the scope, so the person knows where the search looks. */
  placeholder(): string {
    const scope = this.host.scope()
    return placeholderText(scope, this.othersNow(scope.root).length > 0)
  }

  /** The rows for a search, under their separators; returns how many items there are. */
  render(list: HTMLUListElement, s: QuickOpenSearch, idBase: string): number {
    let i = 0
    if (s.panes.length > 0) {
      list.append(separator('guias'))
      for (const pane of s.panes) list.append(paneRow(pane, `${idBase}-${i++}`))
    }
    for (const section of sectionsOf(s.result, s.query, s.others.answer, caseSensitivePaths())) {
      list.append(separator(section.label))
      for (const item of section.items) list.append(this.row(item, section.kind, `${idBase}-${i++}`))
    }
    return i
  }

  private row(item: QuickOpenItem, kind: 'recent' | 'file', id: string): HTMLLIElement {
    const li = document.createElement('li')
    li.id = id
    li.setAttribute('role', 'option')
    li.className = 'pal-item qo-item'
    li.dataset.file = item.path
    li.dataset.kind = kind
    li.title = item.path
    const ic = document.createElement('span'); ic.className = 'pal-icon'
    const name = fileIcon(item.label)
    ic.append(icon((ICON_SET.has(name) ? name : 'file') as IconName))
    const text = document.createElement('span'); text.className = 'pal-text'
    const title = document.createElement('span'); title.className = 'pal-title'
    appendRuns(title, item.label, item.labelMatch)
    text.append(title)
    if (item.description) {
      const d = document.createElement('span'); d.className = 'pal-group qo-folder'
      appendRuns(d, item.description, item.descriptionMatch)
      text.append(d)
    }
    li.append(ic, text)
    if (item.project) {
      const tag = document.createElement('span'); tag.className = 'pal-group qo-project'; tag.textContent = item.project.name
      li.append(tag)
    } else if (item.unlisted) {
      const tag = document.createElement('span'); tag.className = 'pal-group qo-unlisted'; tag.textContent = 'fora da varredura'
      li.append(tag)
    }
    return li
  }

  /** The text under the list when nothing matched (or nothing was opened yet). */
  emptyText(s: QuickOpenSearch | undefined): string {
    if (!s) return 'Procurando arquivos…'
    return emptyTextOf({ scope: this.host.scope(), first: s.result, query: s.query, others: s.others, caseSensitive: caseSensitivePaths() })
  }

  /** Focuses the pane of a "guias" row. */
  openPane(id: string): void {
    this.last?.panes.find(p => p.id === id)?.open()
  }

  /** Opens the file of a row. */
  async open(path: string, side: boolean): Promise<void> {
    const position = this.last?.position
    // A row from another project reaches the file from that project's folder (the note remembers it as its Ctrl+P root).
    const root = this.last ? rootOfPath(path, this.last.result, this.last.others.answer, caseSensitivePaths()) : ''
    await this.host.openFile(path, { side, root, ...(position ? { position } : {}) })
  }
}

function separator(label: string): HTMLLIElement {
  const sep = document.createElement('li'); sep.className = 'pal-sep'; sep.setAttribute('role', 'presentation'); sep.textContent = label
  return sep
}

function paneRow(pane: LabelledPane, id: string): HTMLLIElement {
  const li = document.createElement('li')
  li.id = id
  li.setAttribute('role', 'option')
  li.className = 'pal-item qo-pane'
  li.dataset.pane = pane.id
  const ic = document.createElement('span'); ic.className = 'pal-icon'; ic.append(icon('terminal-window'))
  const text = document.createElement('span'); text.className = 'pal-text'
  const title = document.createElement('span'); title.className = 'pal-title'; title.textContent = pane.title
  text.append(title, pane.chip())
  li.append(ic, text)
  if (pane.place) {
    const place = document.createElement('span'); place.className = 'pal-group'; place.textContent = pane.place
    li.append(place)
  }
  return li
}

function appendRuns(host: HTMLElement, text: string, ranges: readonly { start: number; end: number }[]): void {
  for (const run of rangeRuns(text, ranges)) {
    if (run.hit) { const b = document.createElement('b'); b.textContent = run.text; host.append(b) }
    else host.append(document.createTextNode(run.text))
  }
}
