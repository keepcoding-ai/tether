// Attachment file names: what is safe to put in a folder and how a repeated name is numbered.

/** The folder, inside the attachments, where a removed file waits. */
export const REMOVED_DIR = '.removed'
/** A file name safe to put inside the attachments folder: no separators, no control characters, not hidden, not empty. */
export function safeAttachmentName(name: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const base = name.replace(/\\/g, '/').split('/').pop()!.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim().replace(/[. ]+$/, '')
  if (base === '' || base.startsWith('.')) return undefined
  return base.slice(0, 200)
}
/** `x.png` -> `x (2).png` for n >= 2; n = 1 is the name itself. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`
}
/** "Notas.pdf" -> "Notas (outra versão).pdf". */
export function otherVersionName(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? `${name.slice(0, dot)} (outra versão)${name.slice(dot)}` : `${name} (outra versão)`
}
/** The name of the bytes in `anexos/`: the id, and enough of the name for a person who looks at the folder, in letters every disk takes. */
export function diskName(id: string, name: string): string {
  const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const dot = name.lastIndexOf('.')
  const base = plain(dot > 0 ? name.slice(0, dot) : name).slice(0, 60).replace(/-+$/, '')
  const ext = dot > 0 ? plain(name.slice(dot + 1)).slice(0, 12).replace(/-+$/, '') : ''
  // `.tmp` is a write in flight: the synced folder refuses it.
  return `${id}${base ? `-${base}` : ''}${ext ? `${ext === 'tmp' ? '-' : '.'}${ext}` : ''}`
}
