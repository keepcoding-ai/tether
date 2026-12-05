// The text of a pad header's context element: the view's context first, then the desk's or panel's name ("3 rodando · Soul").
// Pure (no DOM, no icons) so a unit can exercise it.

/** "context · scope name"; either alone; undefined when neither has text (the element is then absent). */
export function padContextText(context: string | undefined, scopeName: string | undefined): string | undefined {
  const parts = [context, scopeName].map(t => t?.trim()).filter((t): t is string => !!t)
  return parts.length ? parts.join(' · ') : undefined
}
