// How the load of a tab's page went, as an agent reads it: loading, loaded or failed, with the browser's own text and code. It
// follows the main frame's events (tabs.ts wires them). Pure: no Electron here.
import type { BlockReason } from './net-rules.ts'
import { cleanTitle, type TabCrash, type TabProblem } from './tab-rules.ts'

export interface PageError {
  /** The browser's own text (`ERR_NAME_NOT_RESOLVED`), or the tether's when it knows the reason better. */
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

/** Why the tabs' network filter refused the page itself. */
const BLOCKED_TEXT: Record<BlockReason, string> = {
  'scheme': 'blocked: this kind of address does not open in a tab',
  'local-from-public': 'blocked: an address of this computer or of the local network, asked for by a page of the internet',
  'local-redirect': 'blocked: the address led to another one, of this computer or of the local network',
  'local-without-ticket': 'blocked: an address of this computer or of the local network opens only with the person\'s permission, and this load had none',
}

/**
 * The answers of a gateway that did not reach the server. The tabs' own proxy gives a 502 with no body for a plain http address
 * where nothing listens, and the browser shows it as an empty page, not as a failure.
 */
const UNREACHED = new Set([502, 504])

/** The main frame's load. A tab is born loading: its first address is on its way. */
export class LoadWatch {
  state: PageState['state'] = 'loading'
  /** Where the load goes, or went and failed; undefined when the page in the tab is the answer. */
  url: string | undefined
  error: PageError | undefined
  /** The tab is showing a page: not the blank one, nor what stands for a load that failed. */
  private shown = false
  /** The blank page came because the load asked for it. */
  private blank = false
  /** Why the filter refused the load that is on its way. */
  private refusal: string | undefined

  started(url: string): void {
    // The browser's own error page is the end of the load that failed.
    if (url.startsWith('chrome-error:')) return
    this.blank = false
    this.state = 'loading'; this.url = url; this.error = undefined; this.refusal = undefined
  }

  /** The filter refused the page itself; the browser's failure comes after. */
  blocked(reason: BlockReason): void { this.refusal = BLOCKED_TEXT[reason] }

  /** The page of the load is in the tab. `status`: of its HTTP answer. */
  committed(url: string, status = 200): void {
    this.blank = url === 'about:blank'; this.shown = !this.blank; this.url = undefined
    if (UNREACHED.has(status)) this.fail({ text: `HTTP ${status}: the server of the address was not reached` }, url)
  }

  failed(code: number, text: string, url: string): void {
    if (code === ABORTED) return // the next load, or `stopped`, says how it ended
    this.fail({ text: this.refusal ?? (text || 'the page failed'), code }, url)
  }

  private fail(error: PageError, url: string): void {
    this.shown = false
    this.state = 'failed'; this.url = url || this.url; this.error = error
  }

  /** Nothing loads any more. A load that ended with no page (a download, an empty answer) leaves the one there was. */
  stopped(): void {
    if (this.state !== 'loading') return
    if (this.shown || this.blank) { this.state = 'loaded'; this.url = undefined } else { this.state = 'failed'; this.error = { text: this.refusal ?? 'ERR_ABORTED', code: ABORTED } }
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
