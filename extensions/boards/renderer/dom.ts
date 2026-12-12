// Small DOM helpers of the boards: an element in one line, and the keyed reconcile that keeps untouched nodes as they are (the
// pointer, the focus and the scroll survive an event that changed one card). The same shape as extensions/efforts/renderer/dom.ts.

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className !== '') e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * Makes the children of `parent` the items in order: a child whose key and signature are unchanged stays (same node); a changed
 * one is rebuilt in place (keeping the focus); a new one is built; the ones no longer wanted go. `parent` holds only these children.
 * Returns the nodes that were built now.
 */
export function reconcile<T>(
  parent: HTMLElement, items: readonly T[], keyOf: (t: T) => string, sigOf: (t: T) => string, build: (t: T) => HTMLElement,
): HTMLElement[] {
  const old = new Map<string, HTMLElement>()
  for (const c of Array.from(parent.children) as HTMLElement[]) if (c.dataset.key !== undefined) old.set(c.dataset.key, c)
  const built: HTMLElement[] = []
  items.forEach((item, i) => {
    const key = keyOf(item)
    const sig = sigOf(item)
    let node = old.get(key)
    old.delete(key)
    if (!node || node.dataset.sig !== sig) {
      const fresh = build(item)
      fresh.dataset.key = key
      fresh.dataset.sig = sig
      const hadFocus = node !== undefined && node.contains(document.activeElement)
      if (node) node.replaceWith(fresh)
      node = fresh
      built.push(fresh)
      if (hadFocus) fresh.focus({ preventScroll: true })
    }
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null)
  })
  for (const n of old.values()) n.remove()
  return built
}

/** `hidden` only when it changes: writing the same value still counts as a mutation (and invalidates style). */
export function setHidden(node: HTMLElement, hidden: boolean): void { if (node.hidden !== hidden) node.hidden = hidden }
