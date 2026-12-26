/** The edits (insert, remove, replace) from `a` to `b`. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)))
    row = next
  }
  return row[b.length]!
}

/** The names closest to one that does not exist: those that hold it (or end like it) first, then by the edits between them. */
export function nearest(asked: string, names: readonly string[], max = 3): string[] {
  const want = asked.slice(0, 200).toLowerCase()
  const last = want.split('.').at(-1)!
  const rank = (name: string): number => {
    const n = name.toLowerCase()
    if (want && n.includes(want)) return 0
    return last && n.split('.').at(-1) === last ? 1 : 2 + distance(want, n)
  }
  return names.map(name => ({ name, r: rank(name) })).sort((a, b) => a.r - b.r || a.name.localeCompare(b.name)).slice(0, max).map(x => x.name)
}

/** "Did you mean …?" for an error, or nothing. */
export const didYouMean = (asked: string, names: readonly string[]): string => {
  const near = nearest(asked, names)
  return near.length ? ` The nearest: ${near.join(', ')}.` : ''
}
