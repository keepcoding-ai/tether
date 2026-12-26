// What a search for secrets needs of what is about to travel: every text of a value with its place, the text of a file when it is one,
// and the id of a finding. The rules are app/shared/records/secret-rules.ts.
import { createHash } from 'node:crypto'

/** Every text of a value, with where it is, changed by `by`. */
export function mapTexts(value: unknown, by: (text: string, field: string) => string, field = ''): unknown {
  if (typeof value === 'string') return by(value, field)
  if (Array.isArray(value)) return value.map((v, i) => mapTexts(v, by, `${field}[${i}]`))
  return value === null || typeof value !== 'object' ? value : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapTexts(v, by, field === '' ? k : `${field}.${k}`)]))
}

/** The same while the text of the place is the same; `order`: which one of its kind in that text. */
export const findingId = (place: string, kind: string, order: number, text: string): string => createHash('sha256').update([place, kind, order, text].join('\0')).digest('hex').slice(0, 16)

/** The text of a file, when it is one, and how it is written back. */
export function textIn(bytes: Uint8Array): { text: string; back: (t: string) => Buffer } | undefined {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe
  if (!wide && bytes.subarray(0, 8000).includes(0)) return undefined
  try { return { text: new TextDecoder(wide ? 'utf-16le' : 'utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), back: (t) => Buffer.from(t, wide ? 'utf16le' : 'utf8') } } catch { return undefined }
}
