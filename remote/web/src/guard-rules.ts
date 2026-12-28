// The words about protecting this device (presence, spec 7.4), pure so a test runs them: how each kind of device calls its
// way of confirming "it is me", what the person is told when the ceremony fails, and the one discreet line that says what
// the browser answered (so a photo of the screen is enough to diagnose). Nothing here touches the requirement: only text.
import type { EntryDevice } from './entry-rules.ts'
import type { PresenceFail } from './presence.ts'
import { PROOF_FAIL } from './unlock-rules.ts'

export interface BioWords {
  /** The way of confirming, inside a sentence: "com Face ID ou o código do aparelho". */
  with: string
  /** The button that starts the registration. */
  protect: string
  /** What to check on the device when the browser says there is nothing to confirm with. */
  check: string
}

export function bioWords(device: EntryDevice): BioWords {
  switch (device) {
    case 'ios': return {
      with: 'com Face ID ou o código do aparelho',
      protect: 'Proteger com Face ID ou código',
      check: 'Confira se o iPhone tem um código de bloqueio (Ajustes, Face ID e código) e se as Senhas do iCloud estão ligadas (Ajustes, seu nome, iCloud, Senhas). Abra o tether no Safari, não em outro navegador, e fora de um perfil de gestão. Depois toque em Tente de novo.',
    }
    case 'android': return {
      with: 'com a digital, o rosto ou o bloqueio de tela',
      protect: 'Proteger com a digital ou o bloqueio de tela',
      check: 'Confira se o aparelho tem bloqueio de tela (PIN, padrão, digital ou rosto) cadastrado. Depois toque em Tente de novo.',
    }
    default: return {
      with: 'com PIN, digital ou rosto',
      protect: 'Proteger com PIN, digital ou rosto',
      check: 'Confira se este computador tem Windows Hello ou um bloqueio equivalente configurado. Depois toque em Tente de novo.',
    }
  }
}

/** Where the words are asked from the page itself (a test passes the device). */
export function deviceOfPage(): EntryDevice {
  if (typeof navigator === 'undefined') return 'desktop'
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'
  return /Android/.test(ua) ? 'android' : 'desktop'
}

/** What the person reads under the offer when the registration did not happen. */
export function registerFailText(fail: PresenceFail, device: EntryDevice): string {
  const w = bioWords(device)
  switch (fail) {
    case 'cancelled': return 'O cadastro foi cancelado ou demorou. Toque em Tente de novo.'
    case 'no-biometrics': return `O navegador disse que este aparelho não tem como confirmar que é você. ${w.check}`
    case 'no-webauthn': return 'Este navegador não sabe registrar PIN, digital nem rosto, então este aparelho só vê. Abra o tether no Safari (iPhone) ou no Chrome (Android) e pareie de novo, ou libere com o código do autenticador: marque-o para este aparelho no computador, em Aparelhos.'
    case 'browser-refused': return 'O navegador não deixou cadastrar. Toque em Tente de novo; se continuar, este aparelho fica só vendo.'
    case 'house-refused': return 'A máquina não aceitou o cadastro deste aparelho. Toque em Tente de novo.'
    case 'too-late': return 'O prazo para proteger acabou. Para proteger este aparelho, pareie de novo.'
    case 'cut': return 'A conexão caiu antes de terminar. Toque em Tente de novo.'
    case 'no-credential': return 'Este aparelho não registrou PIN, digital nem rosto.'
    // Of a proof, not of a registration: they say here what they say on "Liberar edição". Each is listed, so a new one stops the typecheck.
    case 'code-wrong': case 'code-used': case 'code-off': case 'code-blocked': case 'code-spent':
    case 'blocked': case 'stale': case 'no-way': return PROOF_FAIL[fail]
  }
}

/** Why a device that was not protected only reads, and what to do (the offer ended, or never came). */
export function readOnlyWhy(device: EntryDevice): string {
  return `Só leitura: este aparelho não foi protegido ao parear, então só acompanha as conversas. Para escrever, pareie de novo e proteja ${bioWords(device).with}. Ou, no computador, abra Aparelhos e marque “Código do autenticador” para ele.`
}

/** What the browser said, short and with nothing secret: the name of its error and what "available?" answered. */
export interface BrowserSaid { error?: string; available?: boolean }

export function diagLine(s: BrowserSaid | undefined): string | undefined {
  if (!s || (s.error === undefined && s.available === undefined)) return undefined
  const parts: string[] = []
  if (s.error) parts.push(`erro do navegador: ${s.error.replace(/[^A-Za-z]/g, '').slice(0, 40) || 'desconhecido'}`)
  if (s.available !== undefined) parts.push(s.available ? 'o navegador disse que há PIN, digital ou rosto' : 'o navegador disse que não há PIN, digital nem rosto')
  return parts.join('; ')
}
