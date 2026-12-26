// "Nova guia" as an agent runs it (window functions): a tab of the person's at an address, on a desk or in front of her. It
// answers once the tab is there, and throws why it is not. No message repeats the address: it may carry a token, and an error
// can end in a log. No DOM here: renderer.ts hands over the opening.
import type { JsonSchema } from '../../app/shared/functions.ts'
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
