// Where a notice of the house leads (../sw.ts builds the address, ./entry.ts reads it): `?c=<channel>`, or `?a=<tag>` for the
// agent that waits, by the opaque tag its notice carries (src/remote/webpush.ts noticeTag). Pure: the worker and the page share it.

/** The message a click on a notice sends to the page already open: `search` is the query it would have been opened with. */
export const OPEN_PLACE = 'tether:open-place'

export type NoticePlace = { channel: string } | { agentTag: string }

export function noticePlace(search: string): NoticePlace | undefined {
  const q = new URLSearchParams(search)
  const channel = q.get('c'), agent = q.get('a')
  if (channel !== null && /^[A-Za-z0-9_.:-]{1,80}$/.test(channel)) return { channel }
  if (agent !== null && /^[0-9a-f]{16}$/.test(agent)) return { agentTag: `a:${agent}` }
  return undefined
}

/** The same, from the message of the worker; undefined for anything else. */
export function placeOfMessage(data: unknown): NoticePlace | undefined {
  const d = data as { type?: unknown; search?: unknown } | null
  return typeof d === 'object' && d !== null && d.type === OPEN_PLACE && typeof d.search === 'string' ? noticePlace(d.search) : undefined
}
