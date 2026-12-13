// Pure helpers of where a workflow's rules came from. Kept apart from workflow-rules.ts (which reaches schema.ts and so zod) so the
// renderer can read them without pulling zod in (test/unit/arch.issues-renderer-no-zod.test.ts).

/** How the issue's rules differ from the model's at the time: rules it has that the model had not, and rules of the model it no longer has. */
export function diffFromBase(base: readonly string[], now: readonly string[]): { more: number; less: number } {
  const left = new Map<string, number>()
  for (const r of base) left.set(r, (left.get(r) ?? 0) + 1)
  let more = 0
  for (const r of now) {
    const n = left.get(r) ?? 0
    if (n > 0) left.set(r, n - 1)
    else more++
  }
  let less = 0
  for (const n of left.values()) less += n
  return { more, less }
}

/** `wf.from` / `wf.fromName` are a list; a file written before "Juntar" holds one string, read as a one-item list. */
export const asList = (v: string | readonly string[] | undefined): string[] => v === undefined ? [] : typeof v === 'string' ? [v] : [...v]
