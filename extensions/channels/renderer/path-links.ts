// The DOM half of "a path written in a text becomes a link": one piece for every surface that shows text with paths in it (a
// channel's speech, an effort's body, notes, decisions...). speech-paths.ts is the pure half (what a path is, what its link
// leads to); this one draws it: each absolute path is first a placeholder span with the very same text, the app's resolver
// (ui.links.resolvePath) says whether it exists, and only then the span becomes the app's link element, in place. A path that
// is not on the disk stays the text it was. `linkedText` is the one entry for a surface that has only text: when the core
// gets `ui.links.linkify`, this is the single place that changes.
import type { LinkTarget } from '../../../app/shared/links.ts'
import { cachedPathResolver, candidateOnDisk, MAX_PATHS_PER_SPEECH, pathCandidates, pathTarget, type PathHit } from './speech-paths.ts'

/** What the links need of where they run. */
export interface PathLinkHost {
  /** Whether an absolute path exists: its real path, or null. Absent where there is no disk: no path becomes a link. */
  resolvePath?(candidate: string): Promise<PathHit | null>
  /** The anchor of a ready target (the app's `ui.links.element`, or the surface's own where the app is not). */
  anchor(target: LinkTarget, text: string): HTMLAnchorElement
}

/** A path waiting for the resolver: its placeholder span and the text it shows. */
export interface PendingPath { slot: HTMLElement; text: string }

/** A range of the text that is something else (a URL found first). */
export type SkipRange = ReadonlyArray<{ start: number; end: number }>

export interface PathLinks {
  /**
   * `text` into `parent`: each absolute path in it that the app may confirm is a placeholder queued in `paths`; the rest goes
   * through `emit`. Where the host cannot resolve (the web, no disk) everything is `emit`.
   */
  pathSpeech(parent: HTMLElement, text: string, paths: PendingPath[], emit: (text: string) => void, skip?: SkipRange): void
  /** Asks about the queued paths (cached per path) and turns each existing one into its link, in place. `alive`: false once the surface is gone. */
  resolvePaths(paths: PendingPath[], alive?: () => boolean): void
  /** `text` appended to `parent` as plain nodes, each existing path in it a link. */
  linkedText(parent: HTMLElement, text: string, alive?: () => boolean): void
}

/** The links of one host: one memory of answers shared by every surface made from it. */
export function createPathLinks(host: PathLinkHost): PathLinks {
  const os = /Windows/.test(navigator.userAgent) ? 'windows' : 'posix'
  const resolve = cachedPathResolver(c => host.resolvePath ? host.resolvePath(c) : Promise.resolve(null))
  const pathSpeech: PathLinks['pathSpeech'] = (parent, text, paths, emit, skip = []) => {
    if (!host.resolvePath) { emit(text); return }
    const found = pathCandidates(text, os, skip).slice(0, Math.max(0, MAX_PATHS_PER_SPEECH - paths.length))
    let at = 0
    for (const c of found) {
      if (c.start > at) emit(text.slice(at, c.start))
      const slot = parent.ownerDocument.createElement('span')
      slot.className = 'ch-path'
      slot.textContent = c.text
      parent.append(slot)
      paths.push({ slot, text: c.text })
      at = c.end
    }
    if (at < text.length) emit(text.slice(at))
  }
  const resolvePaths: PathLinks['resolvePaths'] = (paths, alive = () => true) => {
    for (const p of paths) {
      void resolve(candidateOnDisk(p.text)).then(hit => {
        if (!hit || !alive() || !p.slot.parentNode) return
        p.slot.replaceWith(host.anchor(pathTarget(p.text, hit), p.text))
      })
    }
  }
  const linkedText: PathLinks['linkedText'] = (parent, text, alive) => {
    const paths: PendingPath[] = []
    pathSpeech(parent, text, paths, t => { parent.append(parent.ownerDocument.createTextNode(t)) })
    resolvePaths(paths, alive)
  }
  return { pathSpeech, resolvePaths, linkedText }
}
