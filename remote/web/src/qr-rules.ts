// The QR scan and the copy of the six digits, pure so a test runs them (qr-view.ts draws, qr-scan.ts holds the camera).
//   scan  "Ler o QR" shows where the entry offers only the code: the app installed on an iPhone or iPad, whose camera app
//         hands a QR link to the browser and never to the app. What the camera reads goes through the same door as a
//         pairing link that is opened: the `#pair=` fragment, parsed by the wire; anything else is refused, unechoed.
//   copy  the six digits (SAS) can be copied only on a computer: the person types them in the tether on that same machine.
import { parseQrFragment } from '../../../src/remote/index.ts'
import { entryDevice, type EntryEnv, type EntryPlan } from './entry-rules.ts'

/** "Ler o QR" is offered where the entry has the code and not the camera of the phone. */
export function scanOffered(plan: Pick<EntryPlan, 'path' | 'camera'>): boolean {
  return plan.path === 'code' && !plan.camera
}

/** The copy button of the six digits: on a computer's browser only. */
export function copyOffered(e: Pick<EntryEnv, 'ua' | 'touchPoints'>): boolean {
  return entryDevice(e) === 'desktop'
}

/** The longest text a QR is read as: a pairing link is a few hundred characters. */
const MAX_TEXT = 2048

/** From what the camera read to the `#pair=` fragment `startPair` takes; `undefined` when it is not a pairing link (never echoed). */
export function pairFragmentOf(text: string): string | undefined {
  if (text.length === 0 || text.length > MAX_TEXT) return undefined
  let u: URL
  try { u = new URL(text) } catch { return undefined }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
  if (u.username !== '' || u.password !== '') return undefined
  try { parseQrFragment(u.hash) } catch { return undefined }
  return u.hash
}

export type ScanFail = 'denied' | 'none' | 'unsupported' | 'failed'

export const SCAN_TEXT = {
  button: 'Ler o QR do computador',
  title: 'Aponte para o QR',
  hint: 'Mostre o QR que aparece no tether do computador.',
  cancel: 'Cancelar',
  starting: 'Abrindo a câmera…',
  notPairing: 'Este QR não é do Tether. Aponte para o QR do pareamento, ou digite o código.',
  fail: {
    denied: 'O app não pode usar a câmera. Libere nos ajustes do aparelho, ou digite o código abaixo.',
    none: 'Não achei uma câmera neste aparelho. Digite o código abaixo.',
    unsupported: 'Este navegador não deixa ler o QR aqui. Digite o código abaixo.',
    failed: 'Não consegui abrir a câmera. Digite o código abaixo.',
  } satisfies Record<ScanFail, string>,
}

export const COPY_TEXT = { copy: 'Copiar os números', copied: 'Copiado', failed: 'Não consegui copiar. Digite você mesmo.' }

/** Which line a failed `getUserMedia` says: the error's name only, never its message. */
export function scanFailOf(errorName: string): ScanFail {
  if (errorName === 'NotAllowedError' || errorName === 'SecurityError') return 'denied'
  if (errorName === 'NotFoundError' || errorName === 'OverconstrainedError') return 'none'
  return 'failed'
}
