// `ui.links.linkify`: a text to read into nodes, with every link in it drawn by the app's one link element (link-element.ts), so
// a link found in any text is born with every gesture and the common menu. What is found and what wins is the pure rule
// (app/shared/linkify.ts); this is the thin DOM over it. A path is first its own text in a span; once the disk says it exists
// (the core's cached resolver) the span is swapped for its link in place, nothing else redrawn. Text nodes only, never HTML.
import type { ChannelRef, LinkTarget } from '../shared/links.ts'
import { linkify, type LinkifyKind, type LinkifyMember } from '../shared/linkify.ts'
import { candidateOnDisk, type PathHit, pathTarget } from '../shared/text-paths.ts'
import type { LinkElementOptions } from './link-element.ts'

export interface LinkifyOptions {
  /** Text rendered to be read: a plain click on a link opens too, as Ctrl+click does. */
  plainOpens?: boolean
  /** Where the links are: the pane and the folder (link-element.ts `origin`). */
  origin?: LinkElementOptions['origin']
  /** The channels a `#name` / `name#N` may name; the channels the app knows (open and closed) when absent. */
  channels?: readonly ChannelRef[]
  /** The members an `@name` may name (their agents); none when absent. */
  members?: readonly LinkifyMember[]
  /** Ranges of the text to leave as they are. */
  skip?: ReadonlyArray<{ start: number; end: number }>
  /** At most this many paths are asked about. */
  maxPaths?: number
  /** The kinds to find; all when absent. */
  find?: readonly LinkifyKind[]
  /** Extra classes for each link element. */
  className?: string
}

export interface LinkifyDeps {
  element(target: LinkTarget, opts: LinkElementOptions): HTMLAnchorElement
  /** Whether an absolute path exists (cached). */
  resolve(candidate: string): Promise<PathHit | null>
  /** The channels the app knows now. */
  channels(): readonly ChannelRef[]
  /** How paths are read. */
  os: 'windows' | 'posix'
}

/** The linkify of the app, over its link element, resolver and channels. */
export function createLinkify(deps: LinkifyDeps): (text: string, opts?: LinkifyOptions) => DocumentFragment {
  return (text, opts = {}) => {
    const frag = document.createDocumentFragment()
    const pieces = linkify(text, {
      os: deps.os,
      channels: opts.channels ?? deps.channels(),
      ...(opts.members ? { members: opts.members } : {}),
      ...(opts.skip ? { skip: opts.skip } : {}),
      ...(opts.maxPaths !== undefined ? { maxPaths: opts.maxPaths } : {}),
      ...(opts.find ? { find: opts.find } : {}),
    })
    const elementOpts = (shows: string): LinkElementOptions => ({
      text: shows,
      ...(opts.plainOpens ? { plainOpens: true } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.className ? { className: opts.className } : {}),
    })
    for (const p of pieces) {
      if (p.kind === 'text') { frag.append(p.text); continue }
      if (p.kind === 'link') { frag.append(deps.element(p.target, elementOpts(p.text))); continue }
      const slot = document.createElement('span')
      slot.className = 'tether-link-path'
      slot.textContent = p.text
      frag.append(slot)
      void deps.resolve(candidateOnDisk(p.text)).then(hit => {
        if (hit && slot.parentNode) slot.replaceWith(deps.element(pathTarget(p.text, hit), elementOpts(p.text)))
      })
    }
    return frag
  }
}
