// "Sair deste aparelho": the person ends this device's pairing from the device itself. The house is asked first, over the
// session when there is one (`device.revoke-self`, spec 6.1: only lowers power, so no proof is asked), so it stops counting
// this device; then, whatever the house answered or if it is out of reach, the record of the house and its keys leave this
// device (the same erasure as CLOSE(0x04), spec 4.7). The screen goes back to pairing, where a new pairing starts clean.
import { CLOSE, opByName, RES_STATUS } from '../../../src/remote/index.ts'

export const REVOKE_SELF = opByName('device.revoke-self')!.code
/** How long the house has to answer before the device forgets it anyway. */
export const SIGN_OUT_WAIT_MS = 4_000

export const SIGN_OUT_TEXT = {
  menu: 'Este aparelho',
  action: 'Sair deste aparelho',
  confirm: 'Sair',
  cancel: 'Cancelar',
  lead: (house: string): string =>
    `Este aparelho deixa de ver e de falar com ${house || 'a sua máquina'}. A chave dele é apagada daqui; para voltar, pareie de novo.`,
} as const

/** What sign-out needs of the session: the request, whether it ended, and closing it. */
export interface SignOutSession {
  /** Truthy once the session is over (the live session says how it ended; a test says `true`). */
  readonly ended: unknown
  request(op: number, body?: Record<string, unknown>, o?: { mutates?: boolean }): Promise<{ status: number }>
  close(code: number): unknown
}

export interface SignOutDeps {
  /** The session of this tab, when it is up; absent or ended, only this device forgets. */
  session?: SignOutSession | undefined
  /** The record's key (hex of houseId). */
  houseId: string
  /** Erases the record of the house and its keys from this device (store.ts deleteHouse). */
  forget(houseId: string): Promise<void>
  waitMs?: number
}

export interface SignOutResult {
  /** `revoked`: the house took the revocation; `local-only`: it was out of reach or did not answer in time. */
  remote: 'revoked' | 'local-only'
  /** The screen that follows: pairing, telling the person the device left. */
  next: { s: 'pair'; notice: 'signed-out' }
}

export async function signOut(d: SignOutDeps): Promise<SignOutResult> {
  let remote: SignOutResult['remote'] = 'local-only'
  const s = d.session
  try {
    if (s && !s.ended) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), d.waitMs ?? SIGN_OUT_WAIT_MS) })
      const asked = s.request(REVOKE_SELF, {}, { mutates: true }).then(r => r.status === RES_STATUS.ok, () => false)
      const ok = await Promise.race([asked, late])
      clearTimeout(timer)
      if (ok) remote = 'revoked'
      if (!s.ended) { try { await s.close(CLOSE.normal) } catch { /* the session is let go either way */ } }
    }
  } finally {
    // The keys leave this device even when the house never answered.
    await d.forget(d.houseId)
  }
  return { remote, next: { s: 'pair', notice: 'signed-out' } }
}
