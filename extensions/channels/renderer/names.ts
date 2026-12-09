// The one alphabetical order of names in the channels: accents and case do not tell names apart, and 2 comes before 10.
// Pure (no DOM, no Electron) so the rules and their unit tests share it.

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })

/** Alphabetical order of two names. */
export const compareNames = (a: string, b: string): number => collator.compare(a, b)

/** Alphabetical order of two rows by name; equal names keep a stable place by id. */
export function compareNamed(a: { name: string; id: string }, b: { name: string; id: string }): number {
  return collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}
