// The attachments' pure rules: what an attachment is called by kind, how big it reads, the path of one under the effort's folder,
// the refusals in plain words, and the name a rename may take. No DOM here.
import { isSecretName, kindOf, sizeLabel, type FileKind } from '../../channels/attachments.ts'

/** An attachment as the daemon's `read` gives it. */
export interface AttachmentItem { name: string; size: number; modified: string }

export { sizeLabel }

const TYPE_LABEL: Record<string, string> = {
  md: 'markdown', markdown: 'markdown', json: 'JSON', pdf: 'PDF', txt: 'texto', csv: 'CSV', html: 'HTML', xml: 'XML', yaml: 'YAML', yml: 'YAML',
  ts: 'TypeScript', js: 'JavaScript', py: 'Python', zip: 'ZIP', docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint', log: 'log',
}

/** The kind column: "markdown", "JSON", "imagem", else the extension in capitals, else "arquivo". */
export function typeLabel(name: string): string {
  if (kindOf(name) === 'image') return 'imagem'
  const ext = /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase()
  if (!ext) return 'arquivo'
  return TYPE_LABEL[ext] ?? ext.toUpperCase()
}

export type RowIcon = 'file-image' | 'file-pdf' | 'file-code' | 'file-text' | 'file'

/** The icon a row shows when it has no thumbnail. */
export function iconOf(name: string): RowIcon {
  const k: FileKind = kindOf(name)
  if (k === 'image') return 'file-image'
  if (k === 'pdf') return 'file-pdf'
  if (/\.(md|markdown|txt|log)$/i.test(name)) return 'file-text'
  return k === 'code' ? 'file-code' : 'file'
}

/** The attachment's path under the folder of the effort, given the path of its EFFORT.md (the separator is the file's own). */
export function attachmentPathOf(effortFile: string, name: string): string {
  const sep = effortFile.includes('\\') ? '\\' : '/'
  const at = effortFile.lastIndexOf(sep)
  return `${effortFile.slice(0, at)}${sep}attachments${sep}${name}`
}

/** The words of a request's refusal when attaching or renaming (the daemon's codes; anything else keeps its own message). */
export function attachRefusal(e: { code?: string; message?: string }): string {
  switch (e.code) {
    case 'secret-file': return 'Arquivo com nome de segredo (.env, chaves, certificados) não é anexado.'
    case 'no-source': return 'Não achei esse arquivo (ou é uma pasta).'
    case 'bad-name': return 'Esse nome não serve: sem barras, sem ponto no começo e não vazio.'
    case 'name-taken': return 'Já existe um anexo com esse nome.'
    case 'no-attachment': return 'Esse anexo não está mais na pasta.'
    default: return e.message || 'Não foi possível fazer isso.'
  }
}

/** What a rename saves: undefined = nothing to do (unchanged or empty). */
export function renameTo(draft: string, current: string): string | undefined {
  const t = draft.trim()
  return t === '' || t === current ? undefined : t
}

/** The paths of dropped or pasted files that can be attached (a name that is a secret is refused by the daemon; folders are filtered by main). */
export function usablePaths(paths: readonly string[]): string[] {
  return [...new Set(paths.filter(p => p !== ''))]
}

/** Whether a name is a secret's (told before asking the daemon). */
export const secretName = (name: string): boolean => isSecretName(name)

/** The note under the list: how many were taken and why some were not, in one line. */
export function attachSummary(done: number, refused: readonly string[]): string | undefined {
  if (refused.length === 0) return undefined
  return `${done > 0 ? `${done} anexado${done > 1 ? 's' : ''}. ` : ''}${refused.join(' ')}`
}
