// The text a delivery types into a terminal (contract 4.5): a header line with the same fields the channel's meta carries,
// then the body. One line when the body has one line (`[tether · channels · #kai · de Atrium (member) · m_01] corpo`);
// otherwise the header is the first line and the body follows (typing.ts pastes it in brackets).
// The header is the core's alone, so nothing in the message may imitate or break it:
// - a header field is one line, with its square brackets turned into parentheses (a name cannot close the header early);
// - a body line that starts with `[tether ·` gets that bracket turned into `(`, on every line, so a pasted body cannot fake a
//   header line of its own;
// - the body loses every control character but the line break and the tab: an ESC would let it end the bracketed paste
//   (`ESC[201~`) and submit half a message, or move the cursor over the user's screen; CR and CRLF become LF.
// Pure: no state, no I/O.
import { oneLine, POLL_OPTIONS_MAX, PROPS_MAX, REACTIONS_MAX, toNames } from './channel-meta.ts'
import type { DeliveryMessage } from './types.ts'

export const HEADER_TAG = '[tether ·'
const HEADER_FIELD_MAX = 80
// C0 controls except TAB (0x09) and LF (0x0a), DEL and the C1 range.
const BODY_CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g

function field(value: string, max = HEADER_FIELD_MAX): string {
  return oneLine(value, max).replace(/\[/g, '(').replace(/\]/g, ')')
}

/**
 * `[tether · <origin> · #<room> · de <from> (<role>) · <id>]`; the room part is left out when there is none; a delivery with
 * reactions riding ends with ` · reações às suas falas: <reactions>`; a poll's request with ` · enquete · fecha <closes> ·
 * opções: <options>`, its result with ` · enquete <ref> · resultado: <tally>`; a gap in what it heard with ` · fora <gap>`; a line of a
 * reserved conversation with ` · reservada`; a line the person shared with ` · compartilhada por <name>`;
 * what the addressee keeps in the room with ` · props <json>`.
 */
export function terminalHeader(msg: DeliveryMessage, origin: string, id: string): string {
  const room = msg.room ? field(msg.room) : ''
  const to = field(toNames(msg, ', ') ?? '')
  const parts = [
    field(origin),
    ...(room ? [`#${room}`] : []),
    `de ${field(msg.from.name) || field(msg.from.id)} (${field(msg.from.role)})${to ? ` → ${to}` : ''}`,
    (msg.ref && field(msg.ref)) || field(id),
  ]
  if (msg.fromAfar === true) parts.splice(parts.length - 1, 0, 'de longe')
  const gap = msg.gap ? field(msg.gap) : ''
  if (gap) parts.push(`fora ${gap}`)
  if (msg.reserved === true) parts.push('reservada')
  const sharedBy = msg.sharedBy ? field(msg.sharedBy) : ''
  if (sharedBy) parts.push(`compartilhada por ${sharedBy}`)
  const reactions = msg.reactions ? field(msg.reactions, REACTIONS_MAX) : ''
  if (reactions) parts.push(`reações às suas falas: ${reactions}`)
  const p = msg.poll
  if (p) {
    const closes = p.closes ? field(p.closes) : ''
    const options = p.options ? field(p.options, POLL_OPTIONS_MAX) : ''
    const tally = p.tally ? field(p.tally, POLL_OPTIONS_MAX) : ''
    if (msg.kind === 'request') parts.push(['enquete', closes && `fecha ${closes}`, options && `opções: ${options}`].filter(Boolean).join(' · '))
    else parts.push(`enquete ${field(p.poll)}${tally ? ` · resultado: ${tally}` : ''}`)
  }
  const props = msg.props ? field(msg.props, PROPS_MAX) : ''
  if (props) parts.push(`props ${props}`)
  return `${HEADER_TAG} ${parts.join(' · ')}]`
}

/** The body as it may be typed: LF line breaks, no control characters, no line that imitates the header. */
export function disarmBody(body: string): string {
  return body
    .replace(/\r\n?/g, '\n')
    .replace(BODY_CONTROL_RE, '')
    .split('\n')
    .map((line) => {
      const lead = /^\s*/.exec(line)![0].length
      return line.startsWith(HEADER_TAG, lead) ? `${line.slice(0, lead)}(${line.slice(lead + 1)}` : line
    })
    .join('\n')
}

/** Header and body: one line (`header body`) when the body has one line, else `header\nbody`. Lines are joined with LF. */
export function terminalText(msg: DeliveryMessage, origin: string, id: string): string {
  const header = terminalHeader(msg, origin, id)
  const body = disarmBody(msg.body).replace(/^\n+|\n+$/g, '')
  if (!body) return header
  return body.includes('\n') ? `${header}\n${body}` : `${header} ${body}`
}
