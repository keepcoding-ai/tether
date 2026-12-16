// Quick Open: a pasted path. The list skips what .gitignore ignores and what is outside the root, so text with a
// slash is also tried as a path (one fs call for the pasted text, never a listing): absolute as it is, relative
// from the root (the pane's folder), `..` allowed. Only an existing FILE counts; a folder or a missing path is
// nothing (the fuzzy search goes on as always). Text without a slash is only the name search.
import { stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isInside } from './file-index.ts'
import { repoInfo, type RepoInfo } from './project-roots.ts'
import type { ProjectRef, QuickOpenItem } from '../shared/quick-open.ts'

/**
 * The text as a path candidate: surrounding quotes removed (Explorer's "Copy as path" pastes them), and null when it
 * has no `\` or `/`. The `:line` suffix is already off (parseLineSuffix, renderer); opening at the line is the
 * renderer's (QuickOpen.open passes the position), so it would enter there if the row ever needs its own.
 */
export function pastedPathText(text: string): string | null {
  let t = text.trim()
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t[t.length - 1] === t[0]) t = t.slice(1, -1).trim()
  else t = t.replace(/^["']+|["']+$/g, '').trim()
  return t !== '' && /[\\/]/.test(t) ? t : null
}

/** The existing file the text names (from `root` when relative), as a row; undefined for anything else. */
export async function resolvePastedFile(root: string, text: string): Promise<QuickOpenItem | undefined> {
  const t = pastedPathText(text)
  if (t === null) return undefined
  const abs = isAbsolute(t) ? resolve(t) : resolve(root, t)
  try {
    if (!(await stat(abs)).isFile()) return undefined
  } catch { return undefined }
  const rel = isInside(root, abs) ? relative(root, dirname(abs)) : dirname(abs)
  return { path: abs, label: basename(abs), description: rel.replace(/\\/g, '/'), labelMatch: [], descriptionMatch: [], unlisted: true }
}

/** How long a project that has not answered is waited for; the active root is always awaited. */
export const PROJECT_WAIT_MS = 200

const samePathKey = (p: string): string => (process.platform === 'linux' ? p : p.toLowerCase())

async function isFile(p: string): Promise<boolean> {
  try { return (await stat(p)).isFile() } catch { return false }
}

function rowOf(abs: string, base: string, project: ProjectRef | undefined, unlisted: boolean): QuickOpenItem {
  const rel = isInside(base, abs) ? relative(base, dirname(abs)) : dirname(abs)
  return {
    path: abs, label: basename(abs), description: rel.replace(/\\/g, '/'), labelMatch: [], descriptionMatch: [],
    ...(project ? { project } : {}), ...(unlisted ? { unlisted: true as const } : {}),
  }
}

/**
 * Every existing file the pasted text names: the active root's first (always awaited, `unlisted` as in
 * resolvePastedFile), then the known projects' in the given order (one stat each, in parallel; a project that has not
 * answered within `waitMs` is left out, and a missing folder gives nothing). An absolute path is resolved once and
 * tagged with the innermost project holding it when it is outside the root. Duplicates by absolute path go. A relative
 * path found in an ordinary folder drops its copies in the linked worktrees of that same repository (same common git
 * dir); worktrees of a repository whose ordinary folder does not have it all stay.
 */
export async function resolvePastedFiles(root: string, projects: readonly ProjectRef[], text: string, waitMs = PROJECT_WAIT_MS): Promise<QuickOpenItem[]> {
  const t = pastedPathText(text)
  if (t === null) return []
  if (isAbsolute(t)) {
    const abs = resolve(t)
    if (!(await isFile(abs))) return []
    if (isInside(root, abs)) return [rowOf(abs, root, undefined, true)]
    const inner = projects.filter(p => isInside(p.path, abs)).sort((a, b) => b.path.length - a.path.length)[0]
    return [inner ? rowOf(abs, inner.path, inner, false) : rowOf(abs, root, undefined, true)]
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>(done => { timer = setTimeout(done, waitMs, undefined); timer.unref() })
  type Found = { project: ProjectRef; abs: string; repo: RepoInfo | undefined }
  const tryProject = async (project: ProjectRef): Promise<Found | undefined> => {
    const abs = resolve(project.path, t)
    if (!(await isFile(abs))) return undefined
    return { project, abs, repo: await repoInfo(project.path) }
  }
  const rootAbs = resolve(root, t)
  const pending = projects.map(p => Promise.race([tryProject(p), late]))
  const rootFound = await isFile(rootAbs)
  const found = (await Promise.all(pending)).filter((f): f is Found => f !== undefined)
  clearTimeout(timer)
  const seen = new Set<string>()
  const out: QuickOpenItem[] = []
  if (rootFound) { seen.add(samePathKey(rootAbs)); out.push(rowOf(rootAbs, root, undefined, true)) }
  const fresh = found.filter(f => !seen.has(samePathKey(f.abs)) && (seen.add(samePathKey(f.abs)), true))
  // The repositories whose ordinary folder has the file.
  const ordinary = new Set([...(rootFound ? [await repoInfo(root)] : []), ...fresh.map(f => f.repo)]
    .flatMap(r => (r && !r.linked && r.common !== undefined ? [samePathKey(r.common)] : [])))
  const isCopy = (r: RepoInfo | undefined): boolean => r?.linked === true && r.common !== undefined && ordinary.has(samePathKey(r.common))
  for (const f of fresh) if (!isCopy(f.repo)) out.push(rowOf(f.abs, f.project.path, f.project, false))
  return out
}
