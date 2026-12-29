// "Liberar edição", drawn once for its two places: the screen of a locked session (screens.ts) and the box over the house
// that a proof opens (unlock.ts). Only the ways that serve now are here (unlock-rules.ts): the device's own lock, a button;
// the authenticator's code, a field whose sixth digit sends it, typed or pasted.
import { h } from './dom.ts'
import type { EntryDevice } from './entry-rules.ts'
import type { PresenceFail } from './presence.ts'
import { APP_LOCK_TIP, blockText, CODE_WAY, codeDigits, NONE_TEXT, PROOF_FAIL, SIX_DIGITS, USE_LOCK, type Offer } from './unlock-rules.ts'

export interface UnlockParts {
  /** What may be used now; undefined: the PC did not say it yet. */
  offer: Offer | undefined
  /** Why the last proof did not serve. */
  fail?: PresenceFail
  /** The way on its way to the PC (the device's own prompt is open, or the code is being checked). */
  busy?: 'lock' | 'code'
  device: EntryDevice
  now: number
  onLock(): void
  onCode(code: string): void
  /** The ways are asked again: a block that ended, a key made on the PC. */
  onAgain(): void
}

let seq = 0

const notice = (id: string, text: string): HTMLElement => h('p', { class: 'notice notice--warn', role: 'alert', id, 'data-uv': 'said' }, text)

function button(label: string, kind: 'primary' | 'quiet', uv: string, onClick: () => void): HTMLButtonElement {
  const b = h('button', { type: 'button', class: `btn btn--${kind}`, 'data-uv': uv }, label)
  b.addEventListener('click', onClick)
  return b
}

function codeForm(p: UnlockParts, saidId: string | undefined, quiet: boolean): HTMLElement {
  const id = `uv-code-${++seq}`
  const hintId = `${id}-hint`
  // A repaint under the person's hands keeps what was typed (the old field is still on the page here); an error empties it.
  const old = document.querySelector<HTMLInputElement>('[data-uv="code"]')
  const input = h('input', {
    id, name: 'code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', autocapitalize: 'off', spellcheck: 'false',
    enterkeyhint: 'go', placeholder: '000000', 'aria-describedby': saidId ? `${saidId} ${hintId}` : hintId, 'data-uv': 'code',
  })
  if (old && (!p.fail || p.busy === 'code')) input.value = old.value
  const hint = h('p', { class: 'fine', id: hintId, 'data-uv': 'hint', 'aria-live': 'polite' }, p.busy === 'code' ? 'Conferindo no computador…' : 'Os 6 números que o app mostra agora, na entrada Tether.')
  const go = h('button', { type: 'submit', class: `btn btn--${quiet ? 'quiet' : 'primary'}`, 'data-uv': 'go' }, p.busy === 'code' ? 'Conferindo…' : 'Liberar com o código')
  const form = h('form', { class: 'stack uv-code', 'aria-label': CODE_WAY }, h('label', { for: id, class: 'field-label' }, CODE_WAY), input, hint, go)
  if (p.busy) { input.disabled = true; go.disabled = true }
  // One code goes once: the sixth digit and a tap on the button right after it are the same sending.
  let sent = false
  const send = (): void => {
    if (sent || p.busy) return
    const d = codeDigits(input.value)
    if (!d.full) { hint.textContent = SIX_DIGITS; input.setAttribute('aria-invalid', 'true'); input.focus(); return }
    sent = true
    p.onCode(d.digits)
  }
  input.addEventListener('input', () => {
    const d = codeDigits(input.value)
    // More than six pasted is not a code: it stays as it came, to be seen, and nothing goes.
    if (d.over) { hint.textContent = SIX_DIGITS; input.setAttribute('aria-invalid', 'true'); return }
    input.removeAttribute('aria-invalid')
    if (d.full) { input.value = d.digits; send() }
  })
  form.addEventListener('submit', (ev) => { ev.preventDefault(); send() })
  return form
}

/** The parts, in order: what happened, the ways, the tip. */
export function unlockParts(p: UnlockParts): HTMLElement[] {
  const o = p.offer
  if (!o) return [p.fail ? notice(`uv-said-${++seq}`, PROOF_FAIL[p.fail]) : h('p', { class: 'status', role: 'status' }, 'O computador ainda não disse como liberar.'), button('Tentar de novo', 'primary', 'again', p.onAgain)]
  const out: HTMLElement[] = []
  const block = blockText(o, p.now)
  const saidBlock = p.fail === 'blocked' || p.fail === 'code-blocked'
  // What happened, then what there is: a block says its hour itself, so its own failure is not said twice.
  const said = [p.fail && !(saidBlock && block) ? PROOF_FAIL[p.fail] : undefined, block, o.none ? NONE_TEXT[o.none] : undefined].filter((t) => t !== undefined)
  const saidId = said.length > 0 ? `uv-said-${++seq}` : undefined
  if (saidId) out.push(notice(saidId, said.join(' ')))
  if (o.lock) {
    const b = button(p.busy === 'lock' ? 'Esperando o aparelho…' : USE_LOCK, 'primary', 'lock', p.onLock)
    b.id = 'unlock'
    if (p.busy) b.disabled = true
    if (p.busy === 'lock') b.setAttribute('aria-busy', 'true')
    out.push(b)
    // The device may say nothing (its prompt was closed by the system, or never came up): she asks again without waiting for it.
    if (p.busy === 'lock') out.push(button('Tentar de novo', 'quiet', 'retry', p.onLock))
  }
  if (o.lock && o.code) out.push(h('p', { class: 'uv-or', 'aria-hidden': 'true' }, 'ou'))
  if (o.code) {
    out.push(codeForm(p, saidId, o.lock))
    if (p.device !== 'desktop') out.push(h('p', { class: 'fine', 'data-uv': 'tip' }, APP_LOCK_TIP))
  }
  if (!o.lock && !o.code) out.push(button('Tentar de novo', 'primary', 'again', p.onAgain))
  return out
}

/** Where the keyboard goes: the field when the code is the only way (or just failed), else the first button. */
export function unlockFocus(root: ParentNode, p: Pick<UnlockParts, 'offer' | 'fail' | 'busy' | 'device'>): HTMLElement | undefined {
  const code = root.querySelector<HTMLElement>('[data-uv="code"]')
  // With both ways on a touch screen the keyboard would cover the other one before the person chose.
  if (code && p.busy !== 'lock' && (!p.offer?.lock || p.device === 'desktop' || p.fail?.startsWith('code-'))) return code
  return root.querySelector<HTMLElement>(p.busy === 'lock' ? '[data-uv="retry"]' : '[data-uv="lock"], [data-uv="again"]') ?? undefined
}
