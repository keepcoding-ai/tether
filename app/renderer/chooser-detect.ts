// What the chooser recognizes in the text typed or pasted in its field, pure (unit-tested): a path becomes "Abrir arquivo"
// with the viewer its type gets, a URL or a domain becomes "Abrir endereço". The viewer table is the one the core's file
// opening follows (app/renderer/file-open.ts and the note's openers): text and source go to the editor (a note), an image
// to the image viewer, an .html to its preview (the page running), the rest (a .pdf included) to the system's program. The
// person's browser tabs open http(s) only (extensions/browser/tab-rules.ts typedUrl), so no file goes to a browser tab.

export type ViewerId = 'note' | 'image' | 'preview' | 'system'

export interface Viewer {
  id: ViewerId
  /** The long words ("Navegador (leitor de PDF)"): the row's hint. */
  label: string
  /** The short tag on the row ("Navegador"). */
  short: string
  icon: string
}

const TEXT_EXT = new Set([
  'txt', 'log', 'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'xml', 'csv', 'tsv',
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs',
  'rb', 'php', 'lua', 'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd', 'sql', 'css', 'scss', 'less', 'vue', 'svelte',
  'gitignore', 'editorconfig', 'lock',
])
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'])

/** The extension of a path, lowercase, without the dot ('' for none). */
export function extOf(path: string): string {
  const name = baseName(path)
  const i = name.lastIndexOf('.')
  return i <= 0 ? (name.startsWith('.') ? name.slice(1).toLowerCase() : '') : name.slice(i + 1).toLowerCase()
}

/** The viewer a file opens in, by its extension. A file with no extension is read as text (the core still checks the content). */
export function viewerOf(path: string): Viewer {
  const e = extOf(path)
  if (e === 'md' || e === 'mdx' || e === 'markdown') return { id: 'note', label: 'Nota (editor, modo rico)', short: 'Nota', icon: 'note-pencil' }
  if (e === '' || TEXT_EXT.has(e)) return { id: 'note', label: 'Editor de texto e código', short: 'Editor', icon: 'file-text' }
  if (e === 'html' || e === 'htm') return { id: 'preview', label: 'Prévia HTML (a página rodando)', short: 'Prévia', icon: 'globe-simple' }
  if (e === 'pdf') return { id: 'system', label: 'Programa do sistema (leitor de PDF)', short: 'Sistema', icon: 'file-pdf' }
  if (IMAGE_EXT.has(e)) return { id: 'image', label: 'Visualizador de imagem', short: 'Imagem', icon: 'file-image' }
  return { id: 'system', label: 'Programa do sistema', short: 'Sistema', icon: 'arrow-square-out' }
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function dirName(path: string): string {
  const parts = path.split(/[\\/]/)
  parts.pop()
  return parts.join(path.includes('\\') ? '\\' : '/')
}

export type Detected =
  | { type: 'file'; path: string; viewer: Viewer }
  | { type: 'web'; url: string }

/** Extensions that make a dotted word a file name, not a domain ("notas.md" is not a site). */
const FILE_LIKE = /\.(md|mdx|txt|pdf|html?|png|jpe?g|gif|svg|json|ya?ml|toml|ts|tsx|js|jsx|mjs|cjs|py|rs|go|css|csv|log|docx?|xlsx?|pptx?|zip|7z|rar|exe|msi)$/i

/**
 * What a typed or pasted text is: a path (a drive letter, a UNC share, or a `file://` URL), a web address (http(s),
 * www., localhost with a port or path, or a domain like `github.com/x`), or nothing. Surrounding quotes, as Windows'
 * "Copy as path" puts them, are taken off.
 */
export function detectPaste(text: string): Detected | undefined {
  let t = text.trim()
  if (/^"[^"]+"$/.test(t) || /^'[^']+'$/.test(t)) t = t.slice(1, -1).trim()
  if (!t || (/\s/.test(t) && !/^([a-z]:[\\/]|\\\\)/i.test(t))) return undefined
  if (/^file:\/\//i.test(t)) {
    try {
      const p = decodeURIComponent(new URL(t).pathname).replace(/^\/([a-z]:)/i, '$1').replace(/\//g, '\\')
      return { type: 'file', path: p, viewer: viewerOf(p) }
    } catch { return undefined }
  }
  if (/^[a-z]:[\\/]/i.test(t) || /^\\\\[^\\]/.test(t)) return { type: 'file', path: t, viewer: viewerOf(t) }
  if (/^https?:\/\/\S+$/i.test(t)) return { type: 'web', url: t }
  if (/^www\.\S+$/i.test(t)) return { type: 'web', url: t }
  if (/^localhost(:\d+(\/\S*)?|\/\S*)$/i.test(t)) return { type: 'web', url: t }
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t) && !FILE_LIKE.test(t.split('/')[0]!)) return { type: 'web', url: t }
  return undefined
}
