// The person's acts on the PC's desks, asked from a screen away from it. The PC does them with its own rules
// (extensions/regency/renderer/remote-acts.ts) and tells its desks again; nothing changes here before that. The vocabulary is
// the one that already crosses (src/remote/app-acts.ts), asked as the Regency's `act`: the device turns it into the line of
// that act, with its proof when the line asks one. A refusal is said in a card, with what she had asked for.
import type { AppAct, AppActAnswer } from '../../src/remote/app-acts.ts'
import type { Reply } from '../../src/daemon/protocol.ts'
import type { RequestBody } from '../shared/api.ts'

/** After this long with no answer, the screen says it is still waiting. */
const WAITING_MS = 1_500

/** The Regency does every act of this file at the PC; off there, nothing answers: the portal says the first, tetherd the second. */
const OFF_CODES: ReadonlySet<string> = new Set(['extension-off', 'unknown-request'])
const REGENCY_OFF = 'A Regência, que faz isto de longe, está desligada no computador. Ligue-a lá, em Configurações > Extensões.'

export interface PcActsDeps {
  ask(body: RequestBody): Promise<Reply>
  /** A word to the person; the function takes it back. `front`: the answer to her act, in view at once. */
  tell(text: string, front?: true): () => void
}

export type PcAnswer = ({ ok: true } & AppActAnswer) | { ok: false; code: string; message: string }

export class PcActs {
  private readonly deps: PcActsDeps
  /** The acts on their way, by what they are: a second tap on the same thing is the same act. */
  private readonly flying = new Map<string, Promise<PcAnswer>>()

  constructor(deps: PcActsDeps) { this.deps = deps }

  /** Asks the PC for one act. `lost`: what did not happen, before the reason ("A mesa não mudou para …"). */
  act(act: AppAct, lost?: string): Promise<PcAnswer> {
    const key = JSON.stringify(act)
    const same = this.flying.get(key)
    if (same) return same
    const going = this.send(act, lost).finally(() => { this.flying.delete(key) })
    this.flying.set(key, going)
    return going
  }

  private async send(act: AppAct, lost: string | undefined): Promise<PcAnswer> {
    let quiet: (() => void) | undefined
    const timer = setTimeout(() => { quiet = this.deps.tell('Esperando o computador…') }, WAITING_MS)
    let reply: Reply
    try { reply = await this.deps.ask({ t: 'ext-request', ext: 'regency', name: 'act', args: { ...act } }) } finally { clearTimeout(timer); quiet?.() }
    if (reply.t === 'error') {
      const message = OFF_CODES.has(reply.code) ? REGENCY_OFF : reply.message
      this.deps.tell(lost ? `${lost} ${message}` : message, true)
      return { ok: false, code: reply.code, message }
    }
    return { ok: true, ...(reply.result as AppActAnswer) }
  }
}
