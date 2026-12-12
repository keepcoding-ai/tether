// Ids and one-line text: the small pure helpers of a record store.

/** A folder name the store accepts as a record id (no separators, no dots: it is joined into a path). */
export const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
export const isSafeId = (v: unknown): v is string => typeof v === 'string' && SAFE_ID_RE.test(v)

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz' // secret-guard:allow (the base36 alphabet)
/** `len` base36 characters from `random()` chunks (any base36 text; asked again until long enough). */
export function base36(random: () => string, len: number): string {
  let out = ''
  for (let i = 0; out.length < len && i < 64; i++) out += random().toLowerCase().replace(/[^0-9a-z]/g, '')
  if (out.length < len) throw new Error('random source gave no base36 text')
  return out.slice(0, len)
}
/** A fresh base36 chunk from Math.random: ids are names, never secrets. */
export const defaultRandom = (): string => Array.from({ length: 8 }, () => BASE36[Math.floor(Math.random() * 36)]).join('')

/** A one-line field: any run of whitespace (newlines included) becomes one space. */
export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()
