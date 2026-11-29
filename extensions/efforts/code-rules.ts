// The pure rules of an effort's code: what the effort keeps of it (little and stable) and how that is spelled in EFFORT.md and in
// the verbs. The repository is kept as a PlaceRef (a place's name plus a path inside it, as the sync's places do), never as an
// absolute path, so the same effort means the same repository on another machine. What git says (commits ahead, merged, pushed,
// the worktree) is read at the time and never kept. No I/O here: the renderer may import this file.
import type { PlaceRef } from '../../src/core/sync/places-core.ts'
import type { Scalar } from './rules.ts'

/** One repository of an effort. `delivery` absent = the repository's default delivery branch; `pr` is only an address. */
export interface CodeRef { repo: PlaceRef; branch: string; delivery?: string; pr?: string }

/** How many repositories an effort keeps. */
export const CODE_MAX = 20

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** A `rel` that stays inside its place: relative, no `..`; separators become '/'. Undefined when it would escape. */
export function safeRel(rel: unknown): string | undefined {
  if (typeof rel !== 'string') return undefined
  if (/^[\\/]/.test(rel) || /^[a-zA-Z]:/.test(rel)) return undefined
  const segs = rel.split(/[\\/]/).filter((s) => s !== '' && s !== '.')
  return segs.includes('..') ? undefined : segs.join('/')
}

/** A branch name git accepts and that cannot be taken for an option: no spaces, no `~^:?*[\`, no `..`, no `@{`, not starting with `-`. */
export function isBranchName(v: unknown): v is string {
  // eslint-disable-next-line no-control-regex
  return typeof v === 'string' && v !== '' && v.length <= 200 && !/[\s~^:?*[\\\x00-\x1f\x7f]/.test(v) && !v.includes('..') && !v.includes('@{')
    && !v.startsWith('-') && !v.startsWith('/') && !v.endsWith('/') && !v.endsWith('.') && !v.endsWith('.lock') && !v.includes('//')
}

/** A reference as it may sit in the data: undefined when it is not one (the reader is lenient and drops it). */
export function normalizeCodeRef(x: unknown): CodeRef | undefined {
  if (x === null || typeof x !== 'object') return undefined
  const o = x as { repo?: unknown; branch?: unknown; delivery?: unknown; pr?: unknown }
  const repo = o.repo as { place?: unknown; rel?: unknown } | null | undefined
  if (repo === null || typeof repo !== 'object' || typeof repo.place !== 'string' || repo.place === '') return undefined
  const rel = safeRel(repo.rel ?? '')
  if (rel === undefined || !isBranchName(o.branch)) return undefined
  const out: CodeRef = { repo: { place: repo.place, rel }, branch: o.branch }
  if (typeof o.delivery === 'string' && isBranchName(o.delivery)) out.delivery = o.delivery
  if (typeof o.pr === 'string' && oneLine(o.pr) !== '') out.pr = oneLine(o.pr)
  return out
}

/** The front matter's list of a code field: one JSON text per repository. */
export function encodeCode(refs: readonly CodeRef[]): string[] {
  return refs.map((c) => JSON.stringify({ repo: { place: c.repo.place, rel: c.repo.rel }, branch: c.branch, ...(c.delivery ? { delivery: c.delivery } : {}), ...(c.pr ? { pr: c.pr } : {}) }))
}

/** The list back from the front matter; a line nobody can read as a repository is left out. */
export function decodeCode(v: Scalar | undefined): CodeRef[] {
  const items = v === undefined ? [] : Array.isArray(v) ? v : [v]
  const out: CodeRef[] = []
  for (const text of items) {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { continue }
    const c = normalizeCodeRef(parsed)
    if (c) out.push(c)
  }
  return out
}

export const repoKey = (r: PlaceRef): string => `${r.place}:${r.rel}`
export const sameRepo = (a: PlaceRef, b: PlaceRef): boolean => repoKey(a) === repoKey(b)

/** A place spelled for people and verbs: `tether`, or `tether:packages/x` when it is inside the place. */
export const placeText = (r: PlaceRef): string => (r.rel === '' ? r.place : `${r.place}:${r.rel}`)

/** The syntax of a place text (`place` or `place:rel`); whether the place exists on a machine is not asked here. */
export function parsePlaceText(s: string): PlaceRef | undefined {
  const text = s.trim()
  const i = text.indexOf(':')
  const place = i < 0 ? text : text.slice(0, i)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(place)) return undefined
  const rel = safeRel(i < 0 ? '' : text.slice(i + 1))
  return rel === undefined ? undefined : { place, rel }
}

/** A line for Activity and the verbs' text: `tether · agent/x → develop · <pr>`. */
export function codeLabel(c: CodeRef): string {
  return `${placeText(c.repo)} · ${c.branch} → ${c.delivery ?? 'padrão'}${c.pr ? ` · ${c.pr}` : ''}`
}
