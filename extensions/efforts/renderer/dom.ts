// Small DOM helpers of the Workbench: an element in one line, and the keyed reconcile that keeps untouched nodes as they are
// (the pointer, the focus and a running selection survive an event that changed one card).

import type { PathLinks } from '../../channels/renderer/path-links.ts'

let textLinks: PathLinks | undefined

/** The links of the app's paths for every text the Workbench shows (set once by renderer.ts; absent in tests: plain text). */
export function setTextLinks(links: PathLinks | undefined): void { textLinks = links }

/** An element with `text`, each existing absolute path in it a link of the app (one piece with the chat's: channels/renderer/path-links.ts). */
export function linkedEl<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const e = el(tag, className)
  linkText(e, text)
  return e
}

/** `text` appended to `parent`, each existing absolute path in it a link of the app. */
export function linkText(parent: HTMLElement, text: string): void {
  if (!textLinks) { parent.append(document.createTextNode(text)); return }
  textLinks.linkedText(parent, text)
}

/**
 * Every text node of `root` (a drawn markdown in a frame) with an absolute path in it, outside a link already: each existing
 * path becomes a link of the app, in place. Run after each repaint of the frame.
 */
export function linkWithin(root: Element): void {
  if (!textLinks) return
  const nodes: Text[] = []
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  for (const n of nodes) {
    if (!/[\/]/.test(n.data) || n.parentElement?.closest('a')) continue
    const holder = root.ownerDocument.createElement('span')
    textLinks.linkedText(holder, n.data)
    if (holder.querySelector('.ch-path')) n.replaceWith(...Array.from(holder.childNodes))
  }
}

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
