// What an answer of the note's conflict dialog (`noteConflictSituation`, situations.ts) means. Apart from it, without
// the dialogs' icons, so the unit tests can load it.

/** Undefined: the dialog was closed without a choice (Esc), which must not write nor reload anything. */
export function noteConflictChoice(choice: string): 'keep' | 'reload' | 'both' | undefined {
  return choice === 'keep' || choice === 'reload' || choice === 'both' ? choice : undefined
}
