// The text of a record that travels: the same value always gives the same bytes, so that only what changed is a change.

type Raw = Record<string, unknown>
const isObject = (v: unknown): v is Raw => v !== null && typeof v === 'object' && !Array.isArray(v)

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted)
  return isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sorted(x)])) : v
}
/** The text of a file: the same value gives the same text. */
export const render = (value: Raw): string => `${JSON.stringify(sorted(value), null, 2)}\n`
export const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
