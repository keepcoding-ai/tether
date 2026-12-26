// What an agent runs of the browser (window functions), with no DOM here: renderer.ts hands over the tabs.
// "Nova guia" as an agent runs it (window functions): a tab of the person's at an address, on a desk or in front of her. It
// answers once the tab is there, and throws why it is not. No message repeats the address: it may carry a token, and an error
// can end in a log.
import type { JsonSchema } from '../../app/shared/functions.ts'
import type { RunContext } from '../../app/renderer/commands.ts'
import type { BeingReach } from './being-files.ts'
import type { FileTabOutcome } from './ipc.ts'
import type { PageState } from './page-state.ts'
import { inputOf, optionalText, textOf, type AgentInput } from '../command-input.ts'
import { TABS_PER_OWNER, TYPED_URL_MAX, typedUrl } from './tab-rules.ts'

export const NEW_TAB_INPUT: JsonSchema = inputOf(['url'], {
  url: { type: 'string', minLength: 1, description: 'The http or https address; with no scheme it gets https.' },
  desk: { type: 'string', minLength: 1, description: 'The id of the desk it opens on, behind. Without it, the tab opens in the Browser desk and comes to the front of the person\'s screen.' },
})

/** 'off': the browser did not answer. 'full': the person's tabs are at the ceiling. */
export type OpenedTab = { tab: string; pane: string } | { why: 'off' | 'full' | 'no-desk' | 'failed' }

export interface NewTabDeps {
  /** Whether a tab can go to this desk. */
  hasDesk(id: string): boolean
  /** Opens the tab, on the desk behind or in front of the person; a failure leaves nothing open. */
  open(url: string, desk: string | undefined): Promise<OpenedTab>
}

const noDesk = (desk: string | undefined): string => `there is no desk "${desk}" that takes a tab: nothing was opened`

export function newTabAct(deps: NewTabDeps) {
  return async (input: AgentInput): Promise<{ tab: string; pane: string; url: string }> => {
    const raw = textOf(input, 'url')
    const desk = optionalText(input, 'desk')
    const url = typedUrl(raw)
    if (!url) {
      throw new Error(/^\s*file:/i.test(raw)
        ? 'a file: address is not supported here: only http and https addresses open'
        : `the address does not open: only http and https do, with a host, no spaces and at most ${TYPED_URL_MAX} characters`)
    }
    if (desk !== undefined && !deps.hasDesk(desk)) throw new Error(noDesk(desk))
    const r = await deps.open(url, desk)
    if (!('why' in r)) return { tab: r.tab, pane: r.pane, url }
    switch (r.why) {
      case 'off': throw new Error('the browser of the tether is off or did not start: no tab was opened')
      case 'full': throw new Error(`the person already has ${TABS_PER_OWNER} tabs open, the most there can be: one must be closed first`)
      case 'no-desk': throw new Error(desk === undefined ? 'the tab could not be drawn: it was closed' : noDesk(desk))
      case 'failed': throw new Error('the browser could not open the tab; the reason is in the app\'s log')
    }
  }
}

// ---- the state of a page ----

export const PAGE_STATE_INPUT: JsonSchema = inputOf(['pane'], {
  pane: { type: 'string', minLength: 1, description: 'The pane id of the browser tab.' },
})

/** `state`: null when the tab exists and its page is not loaded; undefined when no tab is in the pane. */
export function pageStateAct(state: (pane: string) => Promise<PageState | null | undefined>) {
  return async (input: AgentInput): Promise<PageState> => {
    const pane = textOf(input, 'pane')
    const s = await state(pane)
    if (s === undefined) throw new Error(`there is no browser tab in a pane "${pane}"`)
    if (s === null) throw new Error('the page of this tab is not loaded: the browser is off, or the tab came back from the last run of the tether and loads when the person first shows it')
    return s
  }
}

// ---- a local file as a page ----

export const OPEN_FILE_INPUT: JsonSchema = inputOf(['path', 'desk'], {
  path: { type: 'string', minLength: 1, maxLength: 4096, description: 'The complete path of the file on this computer.' },
  desk: { type: 'string', minLength: 1, description: 'The id of the desk the tab opens on, behind.' },
})

/** Asked of the extension's side in tetherd with the call under way, which is what proves who acts. */
export const FILE_REACH_REQUEST = 'file-reach'
/** The being that acts, and how far it goes. */
export interface FileReach { id: string; name: string; reach: BeingReach }

export interface OpenFileDeps {
  hasDesk(id: string): boolean
  /** Who acts, by the call; null when it is not a being. */
  reachOf(call: string | undefined): Promise<FileReach | null>
  /** Opens the tab on the desk, behind, as the being's; 'off': the browser did not answer. A failure leaves nothing open. */
  open(who: FileReach, path: string, desk: string): Promise<{ tab: string; pane: string } | { why: Exclude<FileTabOutcome, 'ok'> | 'off' | 'no-desk' }>
}

export function openFileAct(deps: OpenFileDeps) {
  return async (input: AgentInput, ctx?: RunContext): Promise<{ tab: string; pane: string }> => {
    const path = textOf(input, 'path')
    const desk = textOf(input, 'desk')
    if (!deps.hasDesk(desk)) throw new Error(noDesk(desk))
    const who = await deps.reachOf(ctx?.call)
    if (!who) throw new Error('this is for an agent that lives outside the tether: in a pane, open the file with WebNewTab and its file: address')
    const r = await deps.open(who, path, desk)
    if (!('why' in r)) return r
    switch (r.why) {
      // One answer for a file that is not there and for one out of reach: which of the two is not told.
      case 'no-file': throw new Error('total' in who.reach
        ? 'there is no file at that path, or this Windows account cannot open it: nothing was opened'
        : 'there is no file at that path for you: you open only files inside the folders of your own panes, by their complete path')
      case 'not-shown': throw new Error('the browser does not show this kind of file: it opens pages, images, PDF, sound, video and text, by the ending of the name')
      case 'full': throw new Error(`you already have ${TABS_PER_OWNER} tabs open, the most there can be: one must be closed first`)
      case 'off': throw new Error('the browser of the tether is off or did not start: no tab was opened')
      case 'no-desk': throw new Error(noDesk(desk))
      case 'failed': throw new Error('the browser could not open the tab; the reason is in the app\'s log')
    }
  }
}
