// The rules of a link the terminal of "Espiar" shows (RR6, B-3). A program prints a link (OSC 8) whose visible text and
// destination are its own to choose, so a touch never opens it: it asks first, in a sheet that names the real host. Here
// the decision, pure: the destination and the text it shows in, what the sheet says and whether it may open at all.
// The disguise rule is the channel's (speech-markdown.ts linkDisguise): the text spells an address of another host.
import { addressOf, linkDisguise } from '../../../extensions/channels/renderer/link-disguise.ts'

/** The name before "@" only when it reads as an address (the disguise); otherwise it may be a token and stays out of the sheet. */
function nameAsAddress(name: string): string {
  let plain: string
  try { plain = decodeURIComponent(name) } catch { return '' }
  return addressOf(plain) ? plain : ''
}

export interface LinkVerdict {
  /** The destination may be opened (after the second touch): an address of the web, as it was before. */
  openable: boolean
  /** The destination as the browser reads it (what opens); empty when it does not open. */
  address: string
  /** The real host (punycode when the name is not ASCII); empty when it does not open. */
  host: string
  /** The visible text spells an address of another host than where the link leads. */
  disguised?: { shown: string; real: string }
  /** The link carried a name (and maybe a password) before the host; `address` already leaves it out. The name is kept only
   *  when it reads as an address (empty otherwise): a password or token there must never reach the sheet. */
  userinfo?: string
}

const REFUSED: LinkVerdict = { openable: false, address: '', host: '' }

/** `uri`: where the link leads; `visible`: the text the terminal draws over it (may be empty when it could not be read). */
export function linkVerdict(uri: string, visible: string): LinkVerdict {
  let url: URL
  try { url = new URL(uri.trim()) } catch { return REFUSED }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return REFUSED
  if (url.host === '') return REFUSED
  // A name before "@" (`https://login.microsoftonline.com@evil.example`) is dressing for the real host: the address shown and
  // opened drops it, and the sheet warns.
  const userinfo = url.username !== '' || url.password !== ''
  const said = nameAsAddress(url.username)
  if (userinfo) { url.username = ''; url.password = '' }
  const disguised = linkDisguise(visible, url.href)
  return {
    openable: true, address: url.href, host: url.host,
    ...(userinfo ? { userinfo: said } : {}),
    ...(disguised ? { disguised } : {}),
  }
}

/** What the terminal draws between two buffer positions of one line (1-based, the end inclusive: xterm's range). */
export function rangeText(range: { start: { x: number; y: number }; end: { x: number; y: number } }, line: (y: number) => string | undefined): string {
  let out = ''
  for (let y = range.start.y; y <= range.end.y; y++) {
    const text = line(y)
    if (text === undefined) continue
    out += text.slice(y === range.start.y ? range.start.x - 1 : 0, y === range.end.y ? range.end.x : undefined)
  }
  return out.trim()
}

/** A touch that stays put opens the question; one that moved is the person scrolling the screen. */
export const TAP_SLOP_PX = 10

export function isTap(down: { x: number; y: number }, up: { x: number; y: number }, slop = TAP_SLOP_PX): boolean {
  return Math.hypot(up.x - down.x, up.y - down.y) <= slop
}
