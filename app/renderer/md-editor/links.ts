// Links of the markdown note editor, beyond what the markdown tree knows. The engine does not know the app: the host hands in
// a finder of loose links (a tether:// address, a #channel, a path that exists...) and a gesture handler (md-editor `links`
// option); the engine keeps the finds in sync with the text, draws them as links in every mode, and tells the host which link
// a mouse event is over. Pure parts (what counts as claimed by markdown, which find lies under a position) are unit-tested.
//
//   find       text -> loose links, asynchronous; run after the document settles, a stale answer is dropped
//   field      the last answer, mapped through edits until the next one lands
//   marks      `md-link` over each find that markdown does not already treat as a link (a [text](dest), an autolink, a
//              bare URL, a wikilink): the same look as those, so a link is one thing whichever way it was written
//   hover tip  the host's one-line tip of the gestures
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, hoverTooltip, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { linkSpanAt, wikilinks, type MdLinkTarget } from './syntax.ts'

/** A loose link the host found: its span of the text and whatever the host wants back when it is followed. */
export interface MdFoundLink { from: number; to: number; ref: unknown }

/** What the editor asks of the app about links (the `links` option of the editor). */
export interface MdLinks {
  /** Loose links of `text` (offsets into it). `cancelled()` turns true once the text has moved on: stop early. */
  find?(text: string, cancelled: () => boolean): Promise<MdFoundLink[]>
  /** A mouse event over a link (a press, the middle button's click, the context menu). true: the host took it (the editor keeps its hands off). */
  gesture(link: MdLinkTarget, ev: MouseEvent): boolean
  /** The tip shown when the pointer rests on a link; none when absent. */
  tip?(link: MdLinkTarget): string | undefined
  /** Whether this event holds the key that makes links followable (the pointer then turns into a hand over a link). */
  isLinkKey?(ev: { ctrlKey: boolean; metaKey: boolean }): boolean
}

/** Quiet time after the last edit before the text is scanned again, ms. */
export const FIND_DEBOUNCE = 300

const setFound = StateEffect.define<MdFoundLink[]>()

/** The finds of the last scan, mapped through the edits since. */
export const foundField = StateField.define<MdFoundLink[]>({
  create: () => [],
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFound)) return e.value
    if (!tr.docChanged || value.length === 0) return value
    const out: MdFoundLink[] = []
    for (const l of value) {
      const from = tr.changes.mapPos(l.from, 1), to = tr.changes.mapPos(l.to, -1)
      if (to > from) out.push({ from, to, ref: l.ref })
    }
    return out
  },
})

/** Finds in the clamped, ordered form the field holds: whole spans inside the text, by start. Pure. */
export function normalizeFound(found: readonly MdFoundLink[], length: number): MdFoundLink[] {
  return found.filter(l => l.from >= 0 && l.to <= length && l.to > l.from).sort((a, b) => a.from - b.from || a.to - b.to)
}

const MD_LINK_NODES = new Set(['Link', 'Image', 'Autolink', 'URL'])

/** Spans of [from, to) that markdown already reads as a link: link, image, autolink and bare URL nodes, and wikilinks. */
export function claimedByMarkdown(state: EditorState, from: number, to: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter(n) {
      if (MD_LINK_NODES.has(n.name)) { out.push({ from: n.from, to: n.to }); return false }
      return undefined
    },
  })
  const doc = state.doc
  for (let n = doc.lineAt(from).number, end = doc.lineAt(Math.min(to, doc.length)).number; n <= end; n++) {
    const line = doc.line(n)
    for (const w of wikilinks(line.text)) out.push({ from: line.from + w.from, to: line.from + w.to })
  }
  return out
}

/** The finds that markdown does not already claim (a find overlapping a markdown link is that link, not a second one). Pure. */
export function unclaimed(found: readonly MdFoundLink[], claimed: readonly { from: number; to: number }[]): MdFoundLink[] {
  return found.filter(l => !claimed.some(c => l.from < c.to && c.from < l.to))
}

/**
 * Whether a find covers `pos` as the pointer sees it: `side` is the character the pointer is on, the one after the position (1)
 * or before it (-1), as CodeMirror reports in posAndSideAtCoords and in hover tooltips; 0 is a cursor (either end counts).
 */
export function covers(l: { from: number; to: number }, pos: number, side: -1 | 0 | 1): boolean {
  if (pos > l.from && pos < l.to) return true
  if (pos === l.from) return side >= 0
  if (pos === l.to) return side <= 0
  return false
}

/** The loose link under `pos` that markdown does not already claim. */
export function foundAt(state: EditorState, pos: number, side: -1 | 0 | 1 = 0): (MdLinkTarget & { from: number; to: number }) | null {
  for (const l of state.field(foundField, false) ?? []) {
    if (!covers(l, pos, side)) continue
    if (unclaimed([l], claimedByMarkdown(state, l.from, l.to)).length === 0) continue
    return { kind: 'found', value: state.sliceDoc(l.from, l.to), ref: l.ref, from: l.from, to: l.to }
  }
  return null
}

/** Any link under `pos`: the markdown's own first (a wikilink, `[t](dest)`, an autolink, a bare URL), then the host's finds. With the span it covers. */
export function linkHitAt(state: EditorState, pos: number, side: -1 | 0 | 1 = 0): { link: MdLinkTarget; from: number; to: number } | null {
  const md = linkSpanAt(state, pos)
  if (md) return { link: md.target, from: md.from, to: md.to }
  const found = foundAt(state, pos, side)
  if (!found) return null
  const { from, to, ...link } = found
  return { link, from, to }
}

/** The link under a mouse event, as the pointer sees it (null off the text). */
export function linkUnderPointer(view: EditorView, ev: { clientX: number; clientY: number }): MdLinkTarget | null {
  const at = view.posAndSideAtCoords({ x: ev.clientX, y: ev.clientY })
  return at ? (linkHitAt(view.state, at.pos, at.assoc)?.link ?? null) : null
}

// ---------------------------------------------------------------- the extension

const linkMark = Decoration.mark({ class: 'md-link' })

function buildMarks(view: EditorView): DecorationSet {
  const state = view.state
  const { from, to } = view.viewport
  const visible = normalizeFound(state.field(foundField, false) ?? [], state.doc.length).filter(l => l.from < to && l.to > from)
  if (visible.length === 0) return Decoration.none
  const open = unclaimed(visible, claimedByMarkdown(state, visible[0]!.from, visible[visible.length - 1]!.to))
  return Decoration.set(open.map(l => linkMark.range(l.from, l.to)), true)
}

/** The extensions of the host's links: the scanner, the marks and the tip. Part of every mode, raw included. */
export function linksExtension(links: MdLinks): Extension {
  const find = links.find
  const scanner = !find ? [] : ViewPlugin.fromClass(class {
    timer: ReturnType<typeof setTimeout> | undefined
    run = 0
    readonly view: EditorView
    constructor(view: EditorView) {
      this.view = view
      this.schedule(0)
    }
    update(u: ViewUpdate): void {
      if (u.docChanged) this.schedule(FIND_DEBOUNCE)
    }
    schedule(delay: number): void {
      clearTimeout(this.timer)
      const token = ++this.run
      const doc = this.view.state.doc
      const stale = (): boolean => token !== this.run
      this.timer = setTimeout(() => {
        void find(doc.toString(), stale).catch(() => [] as MdFoundLink[]).then(found => {
          // Another edit (or the end of the view) came while the finder worked: its answer is for a text that is gone.
          if (stale() || this.view.state.doc !== doc) return
          this.view.dispatch({ effects: setFound.of(normalizeFound(found, doc.length)) })
        })
      }, delay)
    }
    destroy(): void {
      this.run++
      clearTimeout(this.timer)
    }
  })

  const marks = ViewPlugin.fromClass(class {
    deco: DecorationSet
    constructor(view: EditorView) {
      this.deco = buildMarks(view)
    }
    update(u: ViewUpdate): void {
      if (u.docChanged || u.viewportChanged || u.startState.field(foundField, false) !== u.state.field(foundField, false) || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.deco = buildMarks(u.view)
      }
    }
  }, { decorations: p => p.deco })

  const tip = !links.tip ? [] : hoverTooltip((view, pos, side) => {
    const hit = linkHitAt(view.state, pos, side)
    const text = hit ? links.tip!(hit.link) : undefined
    if (!hit || !text) return null
    return {
      pos: hit.from,
      end: hit.to,
      above: true,
      create: () => {
        const dom = view.dom.ownerDocument.createElement('div')
        dom.className = 'md-link-tip'
        dom.textContent = text
        return { dom }
      },
    }
  }, { hoverTime: 450 })

  return [foundField, scanner, marks, tip]
}
