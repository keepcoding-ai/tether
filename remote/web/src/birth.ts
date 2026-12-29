// The birth of the portal, as each session's `session.info` says it: an act carries, on every send, the one it first left under
// (src/remote/content.ts Req `born`), so another life of the portal never does it again. Undefined: a house of before, which
// does not take the mark and closes the session that sends it. Asked once for each session, whoever wants it.
import { opByName, RES_STATUS } from '../../../src/remote/index.ts'
import type { Reply } from './manage-rules.ts'

const INFO = opByName('session.info')!.code
const births = new WeakMap<object, Promise<string | undefined>>()

/** Somebody asked `session.info` of this session: its answer says the birth too. */
export function noteBirth(s: object, info: Promise<Reply>): void {
  births.set(s, info.then((r) => (r.status === RES_STATUS.ok && typeof r.body.born === 'string' && /^[0-9a-f]{16}$/.test(r.body.born) ? r.body.born : undefined), () => undefined))
}

export function birthOf(s: { request(op: number, body: Record<string, unknown>): Promise<Reply> }): Promise<string | undefined> {
  if (!births.has(s)) noteBirth(s, s.request(INFO, {}))
  return births.get(s)!
}
