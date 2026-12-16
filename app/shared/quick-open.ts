// Quick Open (Ctrl+P, the quick-open extension), the part both sides know: what a search returns (app/main/file-index.ts
// builds it, the palette shows it) and the rules that need no DOM (unit-tested): the `:line:col`
// suffix, the history of opened files, the icon of a file type.
import type { IMatch } from './vscode-fuzzy-scorer.ts'
import type { LineColumn } from './file-open.ts'

export type { IMatch, LineColumn }

/** A known project (a folder of the explorer's workspace): where a pasted path may also be looked for. */
export interface ProjectRef { path: string; name: string }

export type ListSource = 'rg' | 'git' | 'walk'

export interface QuickOpenItem {
  /** Absolute path. */
  path: string
  /** File name. */
  label: string
  /** Folder relative to the root ('' at the root itself). */
  description: string
  labelMatch: IMatch[]
  descriptionMatch: IMatch[]
  /** Pasted path that exists but is not in the normal list (ignored or outside the root): the row says "fora da varredura". */
  unlisted?: true
  /** The project the file belongs to when it is not the active root (a pasted path found elsewhere); `description` is relative to it. */
  project?: ProjectRef
}

export interface QuickOpenResult {
  root: string
  /** Recently opened files under the root: all of them in history order without a query, the matching ones ranked with one. */
  recent: QuickOpenItem[]
  files: QuickOpenItem[]
  /** The existing files a pasted path (text with a slash) names: the active root's first, then the projects' in order; shown first. Absent for plain names, folders, missing paths. */
  direct?: QuickOpenItem[]
  /** Files in the list (what was searched). */
  total: number
  source: ListSource | undefined
  /** The safety cap cut the list. */
  truncated: boolean
  /** The list is still being read (first time for the root) or rebuilt: search again shortly for the full answer. */
  pending: boolean
  /** Milliseconds the last complete listing took, and this search. */
  listMs: number | undefined
  searchMs: number
  /** Why there is no list (the listing, the index worker or the IPC failed): the box shows it instead of results. */
  error?: string
}

/** An answer that carries only a failure (no list for `root`). */
export function failedResult(root: string, error: string): QuickOpenResult {
  return { root, recent: [], files: [], total: 0, source: undefined, truncated: false, pending: false, listMs: undefined, searchMs: 0, error }
}

/** The person's words for a failure to list: the main process older than this window is named, with the way out. */
export function listFailureText(error: string): string {
  // An IPC channel without a handler: the window was reloaded with a newer build than the running main process.
  if (/No handler registered for 'ext:quick-open:/.test(error)) return 'o processo principal do app é de uma versão anterior a esta janela. Use “Reiniciar o app” (os agentes continuam rodando).'
  return error.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

// ---------- `file:42` / `file:42:7` ----------

/**
 * The query without a trailing `:line` / `:line:col` (also `#line`, VS Code's other spelling), and the position.
 * `app.ts:42` → { query: 'app.ts', line: 42 }; `x.ts:3:7` → column 7; `x.ts:` → the query only (position still being typed).
 */
export function parseLineSuffix(text: string): { query: string; position?: LineColumn } {
  const m = /^(.*?)(?:[:#](\d*)(?::(\d*))?)\s*$/.exec(text)
  if (!m || m[1] === undefined || m[1].trim() === '') return { query: text }
  const query = m[1]
  const line = m[2] ? Number(m[2]) : NaN
  if (!Number.isFinite(line) || line < 1) return { query }
  const column = m[3] ? Number(m[3]) : NaN
  return { query, position: Number.isFinite(column) && column >= 1 ? { line, column } : { line } }
}

// ---------- history of opened files ----------

/** How many opened files the history keeps (VS Code's editor history keeps 200). */
export const HISTORY_MAX = 200

/** The history with `path` on top (case-insensitive duplicates removed on Windows/macOS), capped. */
export function pushHistory(history: readonly string[], path: string, caseSensitive = false, max = HISTORY_MAX): string[] {
  const key = (p: string): string => (caseSensitive ? p : p.toLowerCase())
  const k = key(path)
  return [path, ...history.filter(p => key(p) !== k)].slice(0, max)
}

/** Parses the stored history; anything malformed is an empty history. */
export function readHistory(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, HISTORY_MAX) : []
  } catch { return [] }
}

// ---------- icon by type ----------

const EXT_ICON: Record<string, string> = {
  ts: 'file-ts', mts: 'file-ts', cts: 'file-ts', tsx: 'file-tsx',
  js: 'file-js', mjs: 'file-js', cjs: 'file-js', jsx: 'file-jsx',
  json: 'brackets-curly', jsonc: 'brackets-curly',
  md: 'file-md', markdown: 'file-md',
  css: 'file-css', scss: 'file-css', less: 'file-css',
  html: 'file-html', htm: 'file-html',
  py: 'file-py', rs: 'file-rs', sql: 'file-sql', vue: 'file-vue', svg: 'file-svg', csv: 'file-csv',
  c: 'file-c', h: 'file-c', cpp: 'file-cpp', cs: 'file-c-sharp',
  png: 'file-image', jpg: 'file-image', jpeg: 'file-image', gif: 'file-image', webp: 'file-image', ico: 'file-image', bmp: 'file-image',
  pdf: 'file-pdf', zip: 'file-zip', '7z': 'file-zip', gz: 'file-zip', tgz: 'file-zip', tar: 'file-zip', rar: 'file-zip',
  ps1: 'terminal', psm1: 'terminal', sh: 'terminal', bash: 'terminal', zsh: 'terminal', bat: 'terminal', cmd: 'terminal',
  yaml: 'gear-six', yml: 'gear-six', toml: 'gear-six', ini: 'gear-six', env: 'gear-six', lock: 'file-lock',
  txt: 'file-text', log: 'file-text',
}

/** The Phosphor icon for a file name (by extension; a generic file otherwise). */
export function fileIcon(name: string): string {
  const lower = name.toLowerCase()
  const i = lower.lastIndexOf('.')
  const ext = i < 0 ? '' : lower.slice(i + 1)
  return EXT_ICON[ext] ?? (lower.startsWith('.') ? 'gear-six' : 'file')
}
