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
