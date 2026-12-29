// "Liberar edição" (docs/remote/liberar-edicao.md): which ways this device may offer now, and every word of it: the errors,
// each saying what to do, and the act a proof is asked for. Pure; unlock-view.ts draws it, unlock.ts drives it.
import type { WaysView } from '../../../src/remote/index.ts'
import type { OpName } from '../../../src/remote/scopes.ts'
import { untilWords } from '../../../extensions/remote/renderer/until-words.ts'
import type { PresenceFail } from './presence.ts'

export const UNLOCK_TITLE = 'Liberar edição'
export const LOCK_WAY = 'PIN, digital ou rosto deste aparelho'
export const CODE_WAY = 'Código do autenticador'
export const USE_LOCK = `Usar ${LOCK_WAY}`
/** Only on a phone or a tablet, where the authenticator usually lives in the same device. */
export const APP_LOCK_TIP = 'Dica: ligue a trava do próprio app autenticador. Assim, quem pegar este aparelho aberto não vê o código.'
export const SIX_DIGITS = 'O código tem 6 números. Confira no app autenticador e digite de novo.'

/** What the screen offers: only what is ready and looked at now. Times in Unix ms, as the PC said them. */
export interface Offer {
  lock: boolean
  code: boolean
  /** No proof of this device is looked at before it. */
  blockedUntil?: number
  /** The code alone is stopped (the wrong ones of every device add up); the device's own lock goes on. */
  codeBlockedUntil?: number
  /** Nothing is ready, and nothing is only waiting for a time: what is left is to be done on the PC. */
  none?: 'code-gone' | 'nothing'
}

/** The PC sends `retryAt` only while it holds, so this device's clock, which may be off, decides nothing. */
export function offerOf(w: WaysView): Offer {
  const lock = w.lock.state === 'ready'
  const code = w.code.state === 'ready'
  const lockAt = lock ? w.lock.retryAt : undefined
  const codeAt = code ? w.code.retryAt : undefined
  const o = { lock: lock && lockAt === undefined, code: code && codeAt === undefined }
  if (!lock && !code) return { ...o, none: w.code.state === 'absent' ? 'code-gone' : 'nothing' }
  if (!o.lock && !o.code) return { ...o, blockedUntil: Math.min(...[lockAt, codeAt].filter((t) => t !== undefined)) * 1000 }
  return { ...o, ...(codeAt !== undefined ? { codeBlockedUntil: codeAt * 1000 } : {}) }
}

/** Whether this device writes once unlocked; before the PC says its ways, a registered lock is the sign. */
export const canProve = (w: WaysView | undefined, hasCredential: boolean): boolean =>
  w ? w.lock.state === 'ready' || w.code.state === 'ready' : hasCredential

export const NONE_TEXT: Record<NonNullable<Offer['none']>, string> = {
  'code-gone': 'Falta a chave do código do autenticador no computador. Lá, em Aparelhos, faça uma chave nova ou mude como este aparelho libera a edição. Depois, tente de novo aqui.',
  nothing: 'Este aparelho não tem como liberar a edição agora. No computador, em Aparelhos, marque “Código do autenticador” para ele. Depois, tente de novo aqui.',
}

/** The one line about a block, or nothing. `now` only picks between "hoje", "amanhã" and the date. */
export function blockText(o: Offer, now: number): string | undefined {
  if (o.blockedUntil !== undefined) return `Tentativas erradas demais. Nenhuma é aceita ${untilWords(o.blockedUntil, now)}. Tente de novo depois disso.`
  if (o.codeBlockedUntil !== undefined) return `O código do autenticador está parado ${untilWords(o.codeBlockedUntil, now)}, por erros demais. Use ${LOCK_WAY}.`
  return undefined
}

/** What went wrong with the last proof, and what to do. The blocks say their hour through `blockText`. */
export const PROOF_FAIL: Record<PresenceFail, string> = {
  cancelled: 'Cancelado. Tente de novo quando quiser.',
  'no-biometrics': 'O navegador não achou PIN, digital nem rosto neste aparelho. Tente de novo.',
  'no-webauthn': 'Este navegador não sabe usar o PIN, a digital ou o rosto. Abra o tether no navegador em que você o pareou.',
  'browser-refused': 'O navegador não deixou confirmar. Tente de novo.',
  'house-refused': 'O computador não aceitou a confirmação. Tente de novo.',
  'too-late': 'A confirmação demorou demais. Tente de novo.',
  cut: 'A conexão caiu antes de terminar. Tente de novo.',
  'no-credential': 'Este aparelho não registrou PIN, digital nem rosto. No computador, em Aparelhos, marque “Código do autenticador” para ele, ou pareie de novo.',
  'code-wrong': 'Esse código não serviu. Digite o que o app mostra agora, na entrada Tether; se está para trocar, espere o próximo.',
  'code-used': 'Esse código já foi usado, e cada um vale uma vez. Espere o próximo aparecer no app (até 30 segundos) e digite.',
  'code-off': 'O código do autenticador foi desligado no computador para este aparelho, ou a chave dele saiu.',
  'code-blocked': 'O código do autenticador está parado por erros demais. Tente mais tarde.',
  'code-spent': 'O computador não conseguiu concluir, e esse código já foi gasto. Espere o próximo aparecer no app e digite.',
  blocked: 'Tentativas erradas demais neste aparelho. Espere alguns minutos e tente de novo.',
  stale: 'A conexão caiu no meio. Confirme de novo, com o código que o app mostra agora.',
  'no-way': NONE_TEXT.nothing,
}

/** The failures after which the person may still go on in the same box: the ways are read again and it says why. */
const GOES_ON: ReadonlySet<PresenceFail> = new Set(['code-wrong', 'code-used', 'code-off', 'code-blocked', 'code-spent', 'blocked', 'stale'])
export const goesOn = (f: PresenceFail): boolean => GOES_ON.has(f)

const named = (v: unknown, of: string, bare: string): string => (typeof v === 'string' && v.trim() !== '' ? `${of} “${v.trim()}”` : bare)

/** The act of a proof, after "Para": every `per-act` line of the table (a test holds it to that), then those of the window. */
const ACTS: Partial<Record<OpName, (b: Record<string, unknown>) => string>> = {
  'channels.close': () => 'encerrar o canal',
  'agents.forget': () => 'esquecer o agente',
  'procs.forget': (b) => named(b.name, 'esquecer o processo', 'esquecer o processo'),
  'procs.forget-force': (b) => named(b.name, 'esquecer à força o processo', 'esquecer o processo à força'),
  'procs.new': (b) => named(b.name, 'criar o processo', 'criar o processo'),
  'desks.close': (b) => named(b.seen, 'fechar a mesa', 'fechar a mesa'),
  'panes.close': (b) => named(b.seen, 'fechar uma guia da mesa', 'fechar a guia'),
  'closed.forget': () => 'esquecer a sessão encerrada',
  'create.agent-unrestricted': (b) => named(b.name, 'criar sem restrições o agente', 'criar um agente sem restrições'),
  'device.revoke': () => 'desconectar um aparelho',
  'owners.give': (b) => named(b.seen, 'dar a um agente a mesa ou uma guia de', 'dar poder a um agente'),
  'owners.return': (b) => named(b.seen, 'devolver o que foi dado em', 'devolver o que foi dado a um agente'),
  'house.pause-remove': () => 'tirar um agente da parada',
}

export const actWords = (op: OpName, body: Record<string, unknown>): string | undefined => ACTS[op]?.(body)
/** The window with no act behind it: typing in a peeked terminal. */
export const WINDOW_WORDS = 'digitar no terminal de longe'
export const WINDOW_LASTS = 'Vale por 15 minutos.'

/** The digits typed or pasted (`123 456`, `Código: 123456`), at most what fits; `full` with exactly six. */
export function codeDigits(raw: string): { digits: string; full: boolean; over: boolean } {
  const digits = raw.replace(/\D/g, '')
  return { digits: digits.slice(0, 6), full: digits.length === 6, over: digits.length > 6 }
}
