// Pure helpers of the HTML preview pane (app/renderer/html-preview-panel.ts), shared with the unit tests. The isolation
// policy itself lives in app/main/html-preview-policy.ts (main-only: it decides what the page may reach).

/** A path as a comparison key: slashes alike and case folded (Windows file names; also fine on a case-insensitive Mac). */
export function pathKey(path: string): string {
  return path.replace(/\//g, '\\').toLowerCase()
}

export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b)
}

/** The in-memory session of a pane: letters, digits and dashes only (main validates the same shape). */
export function previewPartition(paneId: string, generation: number): string {
  return `htmlprev-${paneId.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)}-${generation}`
}

/** The pane strip's note about what the policy refused: "2 recursos bloqueados". */
export function blockedLabel(count: number): string {
  return count === 1 ? '1 recurso bloqueado' : `${count} recursos bloqueados`
}

/**
 * The whole note: the refusals main made, then, apart, what only the page's own console said ("3 recursos bloqueados · 2
 * avisos da página"). Empty when there is neither.
 */
export function stripLabel(blocked: number, pageReported: number): string {
  const parts: string[] = []
  if (blocked > 0) parts.push(blockedLabel(blocked))
  if (pageReported > 0) parts.push(pageReported === 1 ? '1 aviso da página' : `${pageReported} avisos da página`)
  return parts.join(' · ')
}
