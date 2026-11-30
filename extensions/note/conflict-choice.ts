// What an answer of the note's conflict dialog (`noteConflictSituation`, situations.ts) means. Apart from it, without
// the dialogs' icons, so the unit tests can load it.

export function noteConflictChoice(choice: string): 'keep' | 'reload' {
  return choice === 'reload' ? 'reload' : 'keep'
}
