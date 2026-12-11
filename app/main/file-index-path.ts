// Quick Open: a pasted path. The list skips what .gitignore ignores and what is outside the root, so text with a
// slash is also tried as a path (one fs call for the pasted text, never a listing): absolute as it is, relative
// from the root (the pane's folder), `..` allowed. Only an existing FILE counts; a folder or a missing path is
// nothing (the fuzzy search goes on as always). Text without a slash is only the name search.
import { stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { isInside } from './file-index.ts'
import type { QuickOpenItem } from '../shared/quick-open.ts'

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
