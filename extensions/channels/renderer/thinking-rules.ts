// "Fulano está pensando…": which members of a channel are mid-turn, and the one line that says so. Pure: the pane gives the
// members and what the tether already knows (a pane busy, from the tether's own state: the agent sends nothing).

/** What the line needs of a member. */
export interface ThinkingMember { id: string; name: string; muted: boolean }

/**
 * The members that are thinking now, in the members' order: busy, not muted (a muted member is not in the conversation) and
 * not one that already spoke in this turn (`spoke`: its line came, so the wait is over until its next turn).
 */
export function thinkingNames(
  members: readonly ThinkingMember[],
  busy: (id: string) => boolean,
  spoke: ReadonlySet<string> = new Set(),
): string[] {
  const out: string[] = []
  for (const m of members) if (!m.muted && !spoke.has(m.id) && busy(m.id)) out.push(m.name)
  return out
}

/** "Knot está pensando…", "Knot e Clara estão pensando…", "3 agentes estão pensando…" (three or more: the count); empty: no line. */
export function thinkingLabel(names: readonly string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return `${names[0]} está pensando…`
  if (names.length === 2) return `${names[0]} e ${names[1]} estão pensando…`
  return `${names.length} agentes estão pensando…`
}

/** The members of `spoke` that are no longer busy: their next turn starts a new wait (the ones still busy keep their silence). */
export function stillSpoke(spoke: ReadonlySet<string>, busy: (id: string) => boolean): Set<string> {
  const next = new Set<string>()
  for (const id of spoke) if (busy(id)) next.add(id)
  return next
}

// ---- "■ Interromper" -----------------------------------------------------------------------------

/** The button's words and its tip (Esc with the box empty does the same). */
export const INTERRUPT_TEXT = {
  button: 'Interromper',
  tip: 'Interromper quem está trabalhando (Esc com a caixa vazia)',
  member: 'Interromper',
  failed: 'Não foi possível interromper.',
} as const

/** The button stands on the line only while someone is named there, and only in a view that may interrupt (the app's). */
export function interruptOffered(names: readonly string[], can: boolean): boolean {
  return can && names.length > 0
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
