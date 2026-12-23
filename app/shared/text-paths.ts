// File and folder paths written in a text to read (a channel's speech, any surface that linkifies, linkify.ts): pure, no DOM,
// no disk (unit-tested in test/unit/ext.channels-speech-paths.test.ts and app.linkify.test.ts). The detection is the terminal's
// own (VS Code's parser, vscode-terminal-link-parsing.ts); what this adds is the rule of text that has no folder: only an
// ABSOLUTE path is a candidate (nothing to read a relative one against), and a candidate becomes a link only after the app's
// resolver says it exists (ui.links.resolvePath), so a text never promises a file that is not there.
import type { LinkTarget } from './links.ts'
import { splitLoosePageFragment } from './preview.ts'
import { detectLinks, getLinkSuffix, removeLinkQueryString, removeLinkSuffix, type LinkOs } from './vscode-terminal-link-parsing.ts'

/** A path written in a text: [start, end) string indices of what the eye reads as the path, its line/column suffix included. */
export interface PathCandidate { start: number; end: number; text: string }

/** What the resolver answers for an existing candidate (the app's ResolvedPath, the part a text uses). */
export interface PathHit { path: string; isDirectory: boolean }

/** At most this many candidates of one text go to the resolver. */
export const MAX_PATHS_PER_SPEECH = 20

/** Candidates longer than this are never asked about (the main refuses them anyway). */
const MAX_CANDIDATE_LENGTH = 1024

const ABSOLUTE = [
  /^(?:file:\/\/\/)?[a-zA-Z]:[\\/]/, // C:\x, C:/x, file:///C:/x
  /^file:\/\/\/[^/]/, // file:///home/x
  /^~[\\/]/, // ~/x
  /^\/(?![\\/])/, // /x (never //host, a network share)
]

/** Whether a candidate names an absolute place: a drive, `/`, `~/` or file:///. Relative (`./x`, `x/y`) and UNC are not. */
export function isAbsoluteCandidate(text: string): boolean {
  const path = removeLinkQueryString(removeLinkSuffix(text))
  return path.length > 1 && ABSOLUTE.some(re => re.test(path))
}

/**
 * The absolute paths written in `text`, in order. `skip`: ranges that are something else (a URL found first): a candidate that
 * touches one is left out, so a URL always wins over a path read inside it.
 */
export function pathCandidates(text: string, os: LinkOs, skip: ReadonlyArray<{ start: number; end: number }> = []): PathCandidate[] {
  if (text.length === 0 || !/[\\/]/.test(text)) return []
  const out: PathCandidate[] = []
  for (const parsed of detectLinks(text, os)) {
    const start = parsed.prefix?.index ?? parsed.path.index
    const end = parsed.path.index + parsed.path.text.length + (parsed.suffix?.suffix.text.length ?? 0)
    const found = text.slice(start, end)
    if (found.length > MAX_CANDIDATE_LENGTH || /^(?:https?|tether):/i.test(found) || !isAbsoluteCandidate(found)) continue
    if (skip.some(s => start < s.end && s.start < end)) continue
    out.push({ start, end, text: found })
  }
  return out.sort((a, b) => a.start - b.start)
}

/**
 * The `#L12` / `#L12C5` suffix (the form code hosts write): the terminal's suffix grammar only knows `#12`, so for `#L12` the
 * `#` stays a plain path character and the suffix would never be read nor stripped before asking the disk.
 */
const HASH_LINE = /#L(\d+)(?:C(\d+))?$/

/** The candidate as the disk knows it: its `#L12` suffix (or a web page's fragment), which is not part of the name, taken off. */
export function candidateOnDisk(text: string): string {
  return splitLoosePageFragment(text).path.replace(HASH_LINE, '')
}

/** The link a resolved candidate leads to: the file or folder, at the line and column its suffix names. */
export function pathTarget(text: string, hit: PathHit): LinkTarget {
  const { fragment } = splitLoosePageFragment(text)
  if (fragment !== undefined && !hit.isDirectory) return { kind: 'file', path: hit.path, isDirectory: false, fragment }
  const hash = HASH_LINE.exec(text)
  const suffix = hash ? null : getLinkSuffix(text)
  const position = hash
    ? { line: Number(hash[1]), ...(hash[2] !== undefined ? { column: Number(hash[2]) } : {}) }
    : suffix?.row !== undefined ? { line: suffix.row, ...(suffix.col !== undefined ? { column: suffix.col } : {}) } : undefined
  return { kind: 'file', path: hit.path, isDirectory: hit.isDirectory, ...(position ? { position } : {}) }
}

const FOUND_TTL_MS = 10_000
const MISSING_TTL_MS = 2_000
const CACHE_MAX = 500

/**
 * A resolver with a memory per candidate text, like the main's (app/main/terminal-links-main.ts): a path asked again while
 * its answer is fresh costs no request, and a request in flight is shared by whoever asks the same text. An answer that fails
 * counts as "does not exist" for a short while.
 */
export function cachedPathResolver(
  ask: (candidate: string) => Promise<PathHit | null>,
  now: () => number = Date.now,
): (candidate: string) => Promise<PathHit | null> {
  const cache = new Map<string, { until: number; value: Promise<PathHit | null> }>()
  return candidate => {
    const had = cache.get(candidate)
    if (had && had.until > now()) return had.value
    if (cache.size >= CACHE_MAX) cache.clear()
    const entry = { until: Number.POSITIVE_INFINITY, value: ask(candidate).catch(() => null) }
    cache.set(candidate, entry)
    void entry.value.then(v => { entry.until = now() + (v ? FOUND_TTL_MS : MISSING_TTL_MS) })
    return entry.value
  }
}
