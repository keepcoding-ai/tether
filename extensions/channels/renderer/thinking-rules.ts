// "Fulano está pensando…": which members of a channel are mid-turn, and how their chips fit the one line of the strip over the box.
// Pure: the pane gives the members, what the tether already knows (a pane busy, from the tether's own state: the agent sends
// nothing) and the widths it measured.

/** What the strip needs of a member. */
export interface ThinkingMember { id: string; name: string; muted: boolean }

/**
 * The members that are thinking now, in the members' order: busy, not muted (a muted member is not in the conversation) and
 * not one that already spoke in this turn (`spoke`: its line came, so the wait is over until its next turn).
 */
export function thinkingMembers<M extends ThinkingMember>(
  members: readonly M[],
  busy: (id: string) => boolean,
  spoke: ReadonlySet<string> = new Set(),
): M[] {
  return members.filter(m => !m.muted && !spoke.has(m.id) && busy(m.id))
}

/** After the name, in an agent's chip (the animated "…" is an element of its own). */
export const THINKING_WORDS = ' está pensando'

/** A chip's natural width with the words and with the name alone. */
export interface ChipWidths { full: number; bare: number }
/** What else stands on the strip: the gap between two things, the "+N", and the general stop (0: none). */
export interface StripParts { gap: number; more: number; all: number }

/**
 * How the chips fit one line `room` wide: first every chip loses its words, then the last ones go into "+N". One chip always
 * stays (it ends in an ellipsis when not even its name fits), and the general stop always has its room.
 */
export function fitChips(chips: readonly ChipWidths[], room: number, parts: StripParts): { words: boolean; shown: number } {
  const left = room - (parts.all > 0 ? parts.gap + parts.all : 0)
  const line = (w: readonly number[]): number => w.reduce((a, b) => a + b, 0) + parts.gap * Math.max(0, w.length - 1)
  if (line(chips.map(c => c.full)) <= left) return { words: true, shown: chips.length }
  const bare = chips.map(c => c.bare)
  if (line(bare) <= left) return { words: false, shown: chips.length }
  let shown = chips.length - 1
  while (shown > 1 && line(bare.slice(0, shown)) + parts.gap + parts.more > left) shown--
  return { words: false, shown: Math.min(chips.length, Math.max(1, shown)) }
}

/** The members of `spoke` that are no longer busy: their next turn starts a new wait (the ones still busy keep their silence). */
export function stillSpoke(spoke: ReadonlySet<string>, busy: (id: string) => boolean): Set<string> {
  const next = new Set<string>()
  for (const id of spoke) if (busy(id)) next.add(id)
  return next
}

// ---- the stops --------------------------------------------------------------------------------

/** The tips of the stops (each button is only a square) and what a failure says. Esc with the box empty does as the general one. */
export const INTERRUPT_TEXT = {
  one: (name: string): string => `Interromper ${name}`,
  /** In a conversation of two there is no doubt of whom. */
  pair: 'Interromper',
  all: 'Interromper todos',
  failed: 'Não foi possível interromper.',
} as const

/** The stops stand only while someone is at work on the strip, and only in a view that may interrupt (the app's). */
export function interruptOffered(working: number, can: boolean): boolean {
  return can && working > 0
}

/** What the daemon's `interrupt` answers (requests.ts InterruptAnswer), as the view reads it. */
export interface InterruptResult {
  interrupted: ReadonlyArray<{ id: string; name: string }>
  skipped: ReadonlyArray<{ id: string; name: string; reason: string }>
  /** The line written in the channel; absent in a conversation of two (no record of the tether's). */
  seq?: number
}

/** "alfa", "alfa e beta", "alfa, beta e gama". */
export function andNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

const SKIP_WORDS: Readonly<Record<string, (name: string) => string>> = {
  'with-user': n => `${n} não foi interrompido: você está digitando no terminal dele.`,
  'not-busy': n => `${n} já tinha parado.`,
}

/**
 * The passing notice after an interrupt, or undefined when the line in the channel already says it all. A conversation of two has
 * no line of the tether's, so there the notice says who stopped; who was left as they were is always said, with why.
 */
export function interruptNote(r: InterruptResult): string | undefined {
  const out: string[] = []
  if (r.interrupted.length > 0 && r.seq === undefined) out.push(`Você interrompeu ${andNames(r.interrupted.map(x => x.name))}.`)
  for (const s of r.skipped) out.push(SKIP_WORDS[s.reason]?.(s.name) ?? `${s.name} não foi interrompido (${s.reason}).`)
  if (out.length === 0 && r.interrupted.length === 0) out.push('Ninguém estava trabalhando.')
  return out.length > 0 ? out.join(' ') : undefined
}
