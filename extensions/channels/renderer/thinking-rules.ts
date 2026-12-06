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
