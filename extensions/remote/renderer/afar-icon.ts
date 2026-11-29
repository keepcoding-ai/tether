// What the devices icon says about panes seen or typed into from afar (RR6 B-1, O-10). Pure: the renderer feeds it the panes
// that carry `slotFacts().afar` and draws the answer. The marks on the tab and the Regency's line need their pane in sight;
// this one is always in the top bar. The words are the mark's own ("vista de longe", "digitando de longe", afar-rules.ts).
import { AFAR_TYPING_MS, afarBadge, afarTypingLeft } from '../../../app/renderer/afar-rules.ts'

/** A pane with its place, as the renderer reads it from the desk tree and `slotFacts`. */
export interface AfarPane {
  paneId: string
  /** The tab's name. */
  title: string
  /** The desk's name. */
  desk: string
  /** `slotFacts().afar`: `{}` = watched, `{typedAt}` = keys came from afar at that instant. */
  afar: { typedAt?: number } | undefined
}

export interface AfarIcon {
  /** `none`: nobody afar (the icon is as the status says). */
  kind: 'none' | 'watched' | 'typing'
  /** The sentence for the tooltip and the accessible name; empty for `none`. */
  tip: string
  /** The only pane a click may go to: set when exactly one pane is the subject (the typing one, else the watched one). */
  target?: string
  /** Milliseconds until the "typing" state ends (the reader repaints then), when it is showing. */
  typingLeft?: number
}

const LISTED = 3

const where = (p: AfarPane): string => `${p.title} (mesa ${p.desk})`

function listed(ps: readonly AfarPane[]): string {
  const names = ps.slice(0, LISTED).map(where).join(', ')
  return ps.length > LISTED ? `${names} e mais ${ps.length - LISTED}` : names
}

const guias = (n: number): string => `${n} ${n === 1 ? 'guia' : 'guias'}`

export function afarIcon(panes: readonly AfarPane[], now: number): AfarIcon {
  const typing: AfarPane[] = []
  const watched: AfarPane[] = []
  let typingLeft: number | undefined
  for (const p of panes) {
    const badge = afarBadge(p.afar, now)
    if (!badge) continue
    if (badge.kind === 'typing') {
      typing.push(p)
      const left = afarTypingLeft(p.afar, now)
      if (left !== undefined && (typingLeft === undefined || left > typingLeft)) typingLeft = left
    } else watched.push(p)
  }
  if (typing.length > 0) {
    const head = typing.length === 1 ? `Digitando de longe em ${where(typing[0]!)}` : `Digitando de longe em ${guias(typing.length)}: ${listed(typing)}`
    const rest = watched.length > 0 ? `. Vistas de longe também: ${guias(watched.length)}` : ''
    return { kind: 'typing', tip: head + rest, ...(typing.length === 1 ? { target: typing[0]!.paneId } : {}), ...(typingLeft !== undefined ? { typingLeft } : {}) }
  }
  if (watched.length > 0) {
    const tip = watched.length === 1 ? `Vista de longe: ${where(watched[0]!)}` : `Vistas de longe: ${guias(watched.length)} (${listed(watched)})`
    return { kind: 'watched', tip, ...(watched.length === 1 ? { target: watched[0]!.paneId } : {}) }
  }
  return { kind: 'none', tip: '' }
}

export { AFAR_TYPING_MS }
