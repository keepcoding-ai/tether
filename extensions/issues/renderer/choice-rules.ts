// The choice between two versions of a part, as the screen says it: the words of each side, of its button and of what became of the one
// that was not chosen. No DOM, no clock (`now` comes in). What a conflict holds is conflict-rules.ts, on the daemon's side.
import type { Choice, Conflict, ConflictSide } from '../conflict-rules.ts'
import { CHOICE } from '../words.ts'
import { whenText } from './view-rules.ts'

export type SideKey = 'standing' | 'written'
/** The choice each side's button makes. */
export const CHOICE_OF: Readonly<Record<SideKey, Exclude<Choice, 'join'>>> = { standing: 'keep', written: 'take' }

/** What waits, one by one: the versions of a card's part that come after it count too, as in the summary. */
export const waitingCount = (list: readonly Pick<Conflict, 'more'>[]): number => list.reduce((n, c) => n + 1 + c.more, 0)

/** "kai · hoje, 14:10 · outra máquina". The side written here says the machine in its title. */
export function sideLine(key: SideKey, s: ConflictSide, now: number): string {
  return [s.who, ...(s.when === undefined ? [] : [whenText(s.when, now)]), ...(key === 'standing' ? [CHOICE.machine[s.machine]] : [])].join(' · ')
}

/** A side's button says what happens: a part removed there stays removed; one removed in what stands comes back with the side written here. */
export function pickText(key: SideKey, c: Pick<Conflict, SideKey>): string {
  const { removed } = c[key]
  if (removed !== undefined) return removed === 'Removido' ? CHOICE.leave.Removido : CHOICE.leave.Removida
  return key === 'written' && c.standing.removed !== undefined ? CHOICE.bringBack : CHOICE.pick
}
/** What a screen reader hears of it: its words, which side, and of what. */
export const buttonName = (key: SideKey, c: Pick<Conflict, 'label' | SideKey>): string => `${pickText(key, c)}, ${CHOICE.which[key]}: ${c.label}`

export const moreLine = (n: number): string => (n === 1 ? 'Há mais 1 versão desta parte; ela vem em seguida.' : `Há mais ${n} versões desta parte; elas vêm em seguida.`)

/** Where what was not chosen is now. A version that could not be read is in no activity: it stays in the trash of the machine it was written on. */
export function doneLine(choice: Choice, c: Pick<Conflict, 'problem'>): string {
  if (choice === 'join') return CHOICE.doneJoin
  return c.problem?.side === 'written' ? CHOICE.doneUnread : CHOICE.done
}

/** The two texts as the editor opens with them: the one that stands first, a blank line between. */
export const joinText = (j: NonNullable<Conflict['join']>): string => [j.standing, j.written].map((t) => t.trim()).filter((t) => t !== '').join('\n\n')

/** How much of the common start a folded passage keeps before the place where the two part: about a line. */
const LEAD = 60

/**
 * Two folded texts that say the same for as long as the fold shows would look like one. Then each is folded to the passage where they
 * first part: from the beginning of that line, or some LEAD characters before at a word. Undefined: their first lines already differ.
 */
export function partingOf(a: string, b: string): Record<SideKey, string> | undefined {
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (i < 140 && a.slice(0, i).split('\n').length <= 3) return undefined
  let from = a.lastIndexOf('\n', i - 1) + 1
  if (i - from > LEAD) {
    const word = a.slice(i - LEAD, i).search(/\s\S/)
    from = i - LEAD + word + 1
  }
  // A blank line would take one of the three the fold has.
  const passage = (t: string): string => `… ${t.slice(from).trimStart().replace(/\n\s*\n/g, '\n')}`
  return { standing: passage(a), written: passage(b) }
}
