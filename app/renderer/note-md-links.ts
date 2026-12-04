// Ctrl+click on a link in the markdown note editor (app/renderer/md-editor): the same opener as every surface
// (app/renderer/link-open.ts), with the resolution the Monaco editor uses for files (monaco-links.ts): a path is read
// against the folder of the note and followed only when it exists; tether:// and http(s) go by app/shared/links.ts.
// A wikilink `[[name]]` names `<folder of the note>/name.md` and does nothing when that file is not there.
import { openLink } from './link-open.ts'
import type { MdLinkTarget } from './md-editor/editor.ts'
import { linkTargetOfUrl } from '../shared/links.ts'
import { noteDirOf } from '../shared/notes.ts'
import { getLinkSuffix } from '../shared/vscode-terminal-link-parsing.ts'

/** The file a wikilink names, relative to the note's folder: `name` → `name.md` (a name that already ends in .md is kept). */
export function wikilinkFile(name: string): string | undefined {
  const bare = name.split('|')[0]!.split('#')[0]!.trim()
  if (bare === '') return undefined
  return /\.md$/i.test(bare) ? bare : `${bare}.md`
}

/** A markdown destination as a path candidate: no `#fragment`, percent escapes decoded; undefined for an anchor alone. */
export function pathCandidate(value: string): string | undefined {
  const raw = value.trim().replace(/^<|>$/g, '').replace(/#.*$/, '')
  if (raw === '') return undefined
  try { return decodeURI(raw) } catch { return raw }
}

export async function openMarkdownLink(target: MdLinkTarget, notePath: string): Promise<void> {
  const baseDir = noteDirOf(notePath)
  if (target.kind === 'url') {
    const link = linkTargetOfUrl(target.value)
    if (link.kind !== 'ignore') openLink(link, { baseDir })
    return
  }
  const candidate = target.kind === 'wikilink' ? wikilinkFile(target.value) : pathCandidate(target.value)
  if (candidate === undefined) return
  const hit = await window.tether.resolveTerminalLink(baseDir, [candidate]).catch(() => null)
  if (!hit || (target.kind === 'wikilink' && hit.isDirectory)) return
  const suffix = target.kind === 'path' ? getLinkSuffix(candidate) : null
  const position = suffix?.row !== undefined ? { line: suffix.row, ...(suffix.col !== undefined ? { column: suffix.col } : {}) } : undefined
  openLink({ kind: 'file', path: hit.path, isDirectory: hit.isDirectory, ...(position ? { position } : {}) }, { baseDir })
}
