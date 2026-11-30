// The body's pure rules: when a change from outside during an edit must be told, and the words of the empty body.

/** Shown where the body would be, while the text is empty. */
export const BODY_EMPTY = 'Sem texto ainda. Clique em Editar para escrever.'

/** The draft says something other than `base`. The editor may give the line breaks back as others. */
export function bodyTyped(draft: string, base: string): boolean {
  const lines = (s: string): string => s.replace(/\r\n?/g, '\n')
  return lines(draft) !== lines(base)
}

/**
 * A change from outside while the person edits: the effort's body now differs from the one her draft started from. A draft
 * equal to the new body is not a conflict (she wrote what arrived), and neither is a body that did not change.
 */
export function bodyConflict(base: string, now: string, draft: string): boolean {
  return now !== base && now !== draft
}
