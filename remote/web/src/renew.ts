// The way in of this device renewed (`admit.renew`, spec 5.5): its ticket lasts 30 days, and the house gives another once the one
// in use has lived half of them. The new ticket is of a new key, made here and never exportable. The two are kept together, and
// only once the house's answer is here and is of that key; until the new one is used the one before still opens, so an answer
// that is lost costs nothing. The house says `limit` for "not yet": it is asked again another day, and never before.
import { ADMIT_TTL_S, b64url, equal, fromB64url, generateRoleKey, OP_CODES, parseAdmitTicket, RES_STATUS } from '../../../src/remote/index.ts'
import type { Rank } from './pace.ts'
import type { HouseRecord } from './store.ts'

/** Whatever became of the last ask, the next one is a day later: half a life leaves room for many. */
const ASK_GAP_MS = 24 * 3600_000

export interface RenewSession { request(op: number, body: Record<string, unknown>, o: { mutates: true; rank: Rank }): Promise<{ status: number; body: Record<string, unknown> }> }
export type Renewed = Pick<HouseRecord, 'kA' | 'admitTicket'>

/** Whether the ticket has lived half its life, and the house was not asked lately. */
export function renewDue(rec: Pick<HouseRecord, 'admitTicket' | 'renewAskedAtMs'>, nowMs: number): boolean {
  const asked = rec.renewAskedAtMs
  if (asked !== undefined && asked <= nowMs && nowMs - asked < ASK_GAP_MS) return false
  return nowMs / 1000 >= parseAdmitTicket(rec.admitTicket).exp - ADMIT_TTL_S / 2
}

/** Asks for the next ticket; undefined: none came, or it is not of this house and this key, and the one held stays. */
export async function renewTicket(rec: Pick<HouseRecord, 'houseId' | 'aud'>, s: RenewSession): Promise<Renewed | undefined> {
  const { privateKey, pub } = await generateRoleKey('admission')
  const r = await s.request(OP_CODES['admit.renew'], { pubA: b64url(pub) }, { mutates: true, rank: 'rest' })
  if (r.status !== RES_STATUS.ok || typeof r.body.ticket !== 'string') return undefined
  try {
    const admitTicket = fromB64url(r.body.ticket), t = parseAdmitTicket(admitTicket)
    return equal(t.houseId, rec.houseId) && equal(t.pubA, pub) && t.aud === rec.aud ? { kA: { privateKey, pub }, admitTicket } : undefined
  } catch { return undefined }
}
