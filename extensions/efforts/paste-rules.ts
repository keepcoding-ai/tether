// The pure rules of an attachment that arrives as content, with no file on disk behind it (a print pasted, an image dragged out of a
// browser, an agent's picture held in memory). Read by the screen and by the daemon; nothing here runs at load. The ceiling and the
// generated name are the channels' own (extensions/channels/attachments.ts): one rule for a print wherever it lands.
import { ATTACH_MAX_BYTES, extOf, screenshotName } from '../channels/attachments.ts'

export { ATTACH_MAX_BYTES }

const IMAGE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp' }

/** Whether a dropped or pasted File is an image the effort takes as content. */
export function isImageType(mime: string): boolean {
  return Object.hasOwn(IMAGE_EXT, mime.toLowerCase())
}

/** Names a browser or the clipboard gives an image that has no name of its own. */
function isGenericName(name: string): boolean {
  return name.trim() === '' || /^image(\.[a-z]+)?$/i.test(name.trim())
}

/** The name of a pasted or dragged image: its own when it has one, else the channels' print name (`Captura de tela 2026-11-24 09.41.07.png`) with the type's extension. */
export function contentName(file: { name: string; type: string }, now: Date): string {
  if (!isGenericName(file.name)) return file.name
  const generated = screenshotName(now)
  const ext = IMAGE_EXT[file.type.toLowerCase()] ?? '.png'
  return ext === '.png' ? generated : generated.slice(0, generated.length - extOf(generated).length) + ext
}

/** The size the bytes of a base64 text will have, without decoding it. */
export function base64Size(text: string): number {
  const clean = text.replace(/\s+/g, '')
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0
  return Math.floor((clean.length * 3) / 4) - pad
}

/** Whether the text is plain base64 (standard alphabet, padded or not). */
export function isBase64(text: string): boolean {
  return /^[A-Za-z0-9+/]*={0,2}$/.test(text.replace(/\s+/g, ''))
}

/** Why content cannot go in, by its size or its shape alone: nothing in it, too large, not base64. */
export function contentRefusal(base64: string): 'empty' | 'too-large' | 'bad-content' | undefined {
  if (!isBase64(base64)) return 'bad-content'
  const size = base64Size(base64)
  if (size <= 0) return 'empty'
  if (size > ATTACH_MAX_BYTES) return 'too-large'
  return undefined
}
