// The order of the plan's steps as text: each step keeps a key, and siblings read in the order of their keys, compared character
// by character (never by locale). Between two keys there is always room for another, so moving or inserting a step writes only it.
// A key made for a place ends with the mark of the machine that made it: two machines that insert at the same place never make the
// same one. Pure.

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz' // secret-guard:allow (the base36 alphabet)
const KEY_RE = /^[0-9a-z]+$/
/** The first characters of a key count as a number: keys at an open end, and the keys of a whole list, stay this short. */
const WIDTH = 6
const TOP = 36 ** WIDTH
/** How far apart keys are born: the room for others in between. */
const STEP = 36 ** 3

export const isOrderKey = (v: unknown): v is string => typeof v === 'string' && KEY_RE.test(v)

const fixed = (n: number): string => n.toString(36).padStart(WIDTH, '0')
const head = (key: string): number => parseInt(key.slice(0, WIDTH).padEnd(WIDTH, '0'), 36)

/**
 * Text after `lo` and before `hi`, which `hi` does not start with: whatever is put at its end, it stays between the two. Undefined
 * when there is none (the keys are equal, out of order, or part only by zeros).
 */
function middle(lo: string, hi: string | undefined): string | undefined {
  let out = ''
  // While true, what is written so far is still the start of that bound.
  let onLo = true
  let onHi = hi !== undefined
  for (let i = 0; ; i++) {
    const from: number = onLo && i < lo.length ? DIGITS.indexOf(lo[i]!) : -1
    if (onHi && i >= hi!.length) return undefined
    const to = onHi ? DIGITS.indexOf(hi![i]!) : 36
    if (from > to) return undefined
    if (to - from > 1) return out + DIGITS[Math.floor((from + to) / 2)]!
    const next = Math.max(from, 0)
    onLo &&= from >= 0
    onHi &&= next === to
    out += DIGITS[next]!
  }
}

/** A key between two neighbours (undefined: there is none on that side), ending with `mark`. Undefined when the two leave no room. */
export function keyBetween(lo: string | undefined, hi: string | undefined, mark: string): string | undefined {
  if (!KEY_RE.test(mark)) throw new RangeError(`order key: the machine mark "${mark}" is not base36`)
  // At an open end the number walks a step, so a plan that only grows keeps short keys.
  if (hi === undefined) {
    const n = lo === undefined ? TOP / 2 : head(lo) + STEP
    if (n < TOP) return fixed(n) + mark
  } else if (lo === undefined && head(hi) > STEP) return fixed(head(hi) - STEP) + mark
  const key = middle(lo ?? '', hi)
  return key === undefined ? undefined : key + mark
}

/** `n` keys in order between two neighbours, or undefined when they leave no room. */
export function keysBetween(lo: string | undefined, hi: string | undefined, n: number, mark: string): string[] | undefined {
  if (n <= 0) return []
  // At an open end each key just follows the one before; between two, halving keeps the keys of a long run short.
  if (lo === undefined || hi === undefined) {
    const out: string[] = []
    let next: string | undefined = hi === undefined ? lo : hi
    for (let i = 0; i < n; i++) {
      next = hi === undefined ? keyBetween(next, undefined, mark) : keyBetween(undefined, next, mark)
      if (next === undefined) return undefined
      out.push(next)
    }
    return hi === undefined ? out : out.reverse()
  }
  const key = keyBetween(lo, hi, mark)
  if (key === undefined) return undefined
  const half = Math.floor(n / 2)
  const left = keysBetween(lo, key, half, mark)
  const right = keysBetween(key, hi, n - half - 1, mark)
  return left && right && [...left, key, ...right]
}

/** The keys of a list that has none yet, in its order: all of one width, with room between them and at both ends. */
export function spacedKeys(n: number): string[] {
  const step = Math.min(STEP, Math.floor(TOP / 2 / (n + 1)))
  return Array.from({ length: n }, (_, i) => fixed(TOP / 2 + i * step))
}
