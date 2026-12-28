// The proof that an act or the window of 15 minutes asks for over the house ("Liberar edição", docs/remote/liberar-edicao.md):
// it asks the PC which ways serve now, goes straight to the device's own lock when that is the only one, and opens the box
// when there is a code to type, two ways to choose from, or something to say. Only the PC knows whether a code is good: a
// refused one opens the box again with why, and an act keeps its actId through it (manage.ts).
import { opByCode, type Bytes, type UvProof } from '../../../src/remote/index.ts'
import type { OpName } from '../../../src/remote/scopes.ts'
import { tierOf } from '../../../extensions/regency/renderer/layout-rules.ts'
import { h } from './dom.ts'
import { deviceOfPage } from './guard-rules.ts'
import type { Prover } from './manage.ts'
import { elevate, proveAct, readWays, type PresenceFail, type PresenceOutcome, type ProofSession } from './presence.ts'
import { openSheet } from './sheet.ts'
import { actWords, goesOn, offerOf, UNLOCK_TITLE, WINDOW_LASTS, WINDOW_WORDS, type Offer } from './unlock-rules.ts'
import { unlockFocus, unlockParts } from './unlock-view.ts'

/** The person's answer to the box: the device's own lock, or a code. Undefined: closed. */
export type Chosen = { by: 'lock' } | { by: 'code'; code: string }
export interface BoxAsk { what: string; lasts?: string; offer: Offer; fail?: PresenceFail; again(): Promise<Offer | undefined> }
export type AskBox = (a: BoxAsk) => Promise<Chosen | undefined>

/** What is asked for, the ways, and "Cancelar"; "Tentar de novo" reads the ways again in the same box. */
export const askInBox: AskBox = (a) => openSheet<Chosen>(tierOf(window.innerWidth), UNLOCK_TITLE, (body, done) => {
  const device = deviceOfPage()
  const at = h('div', { class: 'uv-parts' })
  const paint = (offer: Offer | undefined, fail: PresenceFail | undefined): HTMLElement | undefined => {
    at.replaceChildren(...unlockParts({
      offer, ...(fail ? { fail } : {}), device, now: Date.now(),
      onLock: () => done({ by: 'lock' }), onCode: (code) => done({ by: 'code', code }),
      onAgain: () => { void a.again().then((next) => { if (at.isConnected) paint(next, next ? undefined : 'cut')?.focus() }) },
    }))
    return unlockFocus(at, { offer, ...(fail ? { fail } : {}), device })
  }
  const cancel = h('button', { type: 'button', class: 'btn btn--quiet', 'data-uv': 'cancel' }, 'Cancelar')
  cancel.addEventListener('click', () => done(undefined))
  const what = h('p', { class: 'uv-what', 'data-uv': 'what' }, `Para ${a.what}.${a.lasts ? ` ${a.lasts}` : ''}`)
  const first = paint(a.offer, a.fail)
  body.append(what, at, cancel)
  return first
})

const objectOf = (body: Bytes): Record<string, unknown> => {
  try { const v: unknown = JSON.parse(new TextDecoder().decode(body)); return typeof v === 'object' && v !== null ? v as Record<string, unknown> : {} } catch { return {} }
}

export function createProver(d: { credentialId(): Uint8Array | undefined; ask?: AskBox }): Prover {
  const ask = d.ask ?? askInBox
  const offerNow = async (s: ProofSession): Promise<Offer | undefined> => {
    const w = await readWays(s, d.credentialId() !== undefined)
    return w && offerOf(w)
  }

  const choose = async (s: ProofSession, what: string, lasts: string | undefined, fail: PresenceFail | undefined): Promise<Chosen | PresenceFail> => {
    const offer = await offerNow(s)
    if (!offer) return 'cut'
    // The one way there is, with nothing to tell: the system's own prompt is the question.
    if (offer.lock && !offer.code && !fail) return { by: 'lock' }
    return await ask({ what, ...(lasts ? { lasts } : {}), offer, ...(fail ? { fail } : {}), again: () => offerNow(s) }) ?? 'cancelled'
  }

  /** Until a proof is made, or a failure the box can do nothing about. */
  const run = async <T extends object>(s: ProofSession, o: { what: string; lasts?: string; again: PresenceFail | undefined }, prove: (code: string | undefined) => Promise<PresenceOutcome<T>>): Promise<PresenceOutcome<T>> => {
    for (let fail = o.again; ;) {
      const c = await choose(s, o.what, o.lasts, fail)
      if (typeof c === 'string') return { ok: false, fail: c }
      const r = await prove(c.by === 'code' ? c.code : undefined)
      if (r.ok || !goesOn(r.fail)) return r
      fail = r.fail
    }
  }

  return {
    act: (s, op, actId, body, again) => run<{ uvProof: UvProof }>(s, { what: actWords(opByCode(op)?.name as OpName, objectOf(body)) ?? 'continuar', again },
      (code) => proveAct({ live: s, credentialId: d.credentialId(), op, actId, body, ...(code !== undefined ? { code } : {}) })),
    window: (s, deviceId, act) => run(s, { what: (act && actWords(act.name, act.body)) ?? WINDOW_WORDS, lasts: WINDOW_LASTS, again: undefined },
      (code) => elevate({ live: s, credentialId: d.credentialId(), deviceId, ...(code !== undefined ? { code } : {}) })),
  }
}
