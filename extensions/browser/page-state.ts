// How the load of a tab's page went, as an agent reads it: loading, loaded or failed, with the browser's own text and code. It
// follows the main frame's events (tabs.ts wires them). Pure: no Electron here.
import { cleanTitle, type TabCrash, type TabProblem } from './tab-rules.ts'

export interface PageError {
  /** The browser's own text (`ERR_NAME_NOT_RESOLVED`). */
  text: string
  /** The browser's own code (-105); absent when it gave none. */
  code?: number
}

export interface PageState {
  title: string
  url: string
  state: 'loading' | 'loaded' | 'failed'
  error?: PageError
}

/** Chromium's code of a load that was replaced or given up. */
const ABORTED = -3

/** The main frame's load. A tab is born loading: its first address is on its way. */
export class LoadWatch {
  state: PageState['state'] = 'loading'
  /** Where the load goes, or went and failed; undefined when the page in the tab is the answer. */
  url: string | undefined
  error: PageError | undefined
  /** The tab has shown a page at least once. */
  private shown = false

  started(url: string): void {
    // The browser's own error page is the end of the load that failed.
    if (url.startsWith('chrome-error:')) return
    this.state = 'loading'; this.url = url; this.error = undefined
  }

  committed(): void { this.shown = true; this.url = undefined }

  failed(code: number, text: string, url: string): void {
    if (code === ABORTED) return // the next load, or `stopped`, says how it ended
    this.state = 'failed'; this.url = url || this.url; this.error = { text: text || 'the page failed', code }
  }

  /** Nothing loads any more. A load that ended with no page (a download, an empty answer) leaves the one there was. */
  stopped(): void {
    if (this.state !== 'loading') return
    if (this.shown) { this.state = 'loaded'; this.url = undefined } else { this.state = 'failed'; this.error = { text: 'ERR_ABORTED', code: ABORTED } }
  }
}

/** The address with no user name and no password in it; '' for one that cannot be read. */
export function publicUrl(url: string): string {
  try {
    const u = new URL(url)
    if (u.username === '' && u.password === '') return url
    u.username = ''; u.password = ''
    return u.href
  } catch { return '' }
}

/** A page with no title is titled by its address, which may carry a user name and a password. */
const publicTitle = (title: string): string => cleanTitle(title.replace(/\/\/[^\s/?#@]*(?::[^\s/?#]*)?@/g, '//'))

export interface PageFacts {
  title: string
  url: string
  kind?: 'file' | undefined
  crashed?: TabCrash | undefined
  problem?: TabProblem | undefined
}

export function pageStateOf(tab: PageFacts, load: Pick<LoadWatch, 'state' | 'url' | 'error'>): PageState {
  const file = tab.kind === 'file'
  // A file page is served from an internal address: only the tab's own is told.
  const base = { title: publicTitle(tab.title), url: publicUrl(file ? tab.url : load.url ?? tab.url) }
  if (tab.crashed) return { ...base, state: 'failed', error: { text: tab.crashed === 'unresponsive' ? 'the page stopped answering' : 'the process of the page ended' } }
  if (load.state === 'failed') return { ...base, state: 'failed', ...(load.error ? { error: { ...load.error } } : {}) }
  if (file && tab.problem && load.state !== 'loading') return { ...base, state: 'failed', error: { text: tab.problem.kind === 'missing' ? 'the file is not there' : 'the file does not open here' } }
  return { ...base, state: load.state }
}
