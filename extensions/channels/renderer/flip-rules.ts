// The person's two gestures on the whole channel, as pure rules (unit-tested): "Calar" (the channel only lets her speak: request
// `quiet`) and "Ensurdecer" (a reserved conversation that nobody hears but her: request `reserve` with `heard: []`). The ⋯ menu rows
// and the header strip are both read from the channel's summary, so the pane draws again only on the channel's event.
import type { ChannelSummary } from '../daemon/requests.ts'

export const FLIP_TEXT = {
  quiet: 'Calar o canal',
  unquiet: 'Deixar o canal falar',
  deafen: 'Ensurdecer o canal',
  undeafen: 'Voltar a ouvir',
  quietStrip: 'Canal calado: só você fala.',
  quietUndo: 'Deixar falar',
  deafStrip: 'Canal surdo: ninguém ouve.',
  deafUndo: 'Voltar a ouvir',
  quietFailed: 'Não foi possível calar ou soltar o canal',
  deafenFailed: 'Não foi possível ensurdecer o canal ou voltar a ouvir',
} as const

/** The channel is deafened as a whole: a reserved conversation lasts and nobody but the person hears it. */
export function isDeaf(c: Pick<ChannelSummary, 'reserved'>): boolean {
  return c.reserved !== undefined && c.reserved.heard.length === 0
}

/** One row of the ⋯ menu: `on` is the channel's current state. */
export interface FlipRow { id: 'quiet' | 'deafen'; label: string; on: boolean }

/**
 * The rows the channel's menu offers. A closed channel offers none. "Calar" toggles on `quiet`. "Ensurdecer" is offered when no
 * reserved conversation lasts and someone is in the channel to be deafened; while the deaf reserve lasts it is "Voltar a ouvir".
 * A reserve with agents who hear is not this gesture: it is ended by the header's "Encerrar", so no row is offered then.
 */
export function flipRows(c: Pick<ChannelSummary, 'closed' | 'quiet' | 'reserved' | 'members'>): FlipRow[] {
  if (c.closed !== undefined) return []
  const rows: FlipRow[] = [c.quiet ? { id: 'quiet', label: FLIP_TEXT.unquiet, on: true } : { id: 'quiet', label: FLIP_TEXT.quiet, on: false }]
  if (c.reserved === undefined) { if (c.members > 0) rows.push({ id: 'deafen', label: FLIP_TEXT.deafen, on: false }) }
  else if (isDeaf(c)) rows.push({ id: 'deafen', label: FLIP_TEXT.undeafen, on: true })
  return rows
}

/** A line of the strip under the header: the state, and the one click that undoes it. */
export interface FlipStripItem { id: 'quiet' | 'deafen'; text: string; undo: string }

/** The strip's lines (both can show); none on a closed channel. */
export function flipStrip(c: Pick<ChannelSummary, 'closed' | 'quiet' | 'reserved'>): FlipStripItem[] {
  if (c.closed !== undefined) return []
  const items: FlipStripItem[] = []
  if (c.quiet) items.push({ id: 'quiet', text: FLIP_TEXT.quietStrip, undo: FLIP_TEXT.quietUndo })
  if (isDeaf(c)) items.push({ id: 'deafen', text: FLIP_TEXT.deafStrip, undo: FLIP_TEXT.deafUndo })
  return items
}

/** What the strip draws, as one key: the same key, the same drawing. `''` is no strip. */
export const flipKey = (items: readonly FlipStripItem[]): string => items.map(i => i.id).join(',')

/** The request each gesture sends, from the state it finds: `quiet {on}`, and `reserve {heard: []}` or `unreserve`. */
export function flipRequest(id: 'quiet' | 'deafen', on: boolean): { name: 'quiet'; args: { on: boolean } } | { name: 'reserve'; args: { heard: string[] } } | { name: 'unreserve'; args: Record<string, never> } {
  if (id === 'quiet') return { name: 'quiet', args: { on: !on } }
  return on ? { name: 'unreserve', args: {} } : { name: 'reserve', args: { heard: [] } }
}
