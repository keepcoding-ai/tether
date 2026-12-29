// "Espiar" a browser tab (RR6, fio-spec 21), the rules of the screen: which pane offers a photo, the sentence of each refusal,
// when the photo is asked again by itself, the shape of each of the four sizes, and how the chunks make the image back. Pure:
// no DOM; shot-view.ts draws by them and test/unit/remote.web-shot.test.ts proves them.
import type { Tier } from '../../../extensions/regency/renderer/layout-rules.ts'
import { fromB64url } from '../../../src/remote/bytes.ts'
import { isBrowserPane, isJpeg, SHOT_CHUNK_BYTES, SHOT_MAX_BYTES, SHOT_REFRESH_MS } from '../../../src/remote/peek-browser.ts'
import type { PeekCaps } from './peek-rules.ts'

export const SHOT_TEXT = {
  back: 'Voltar',
  what: 'Foto da página · só ver',
  refresh: 'Atualizar',
  refreshTip: 'Tirar outra foto agora',
  loading: 'Buscando a foto da página…',
  zoomIn: 'Ampliar',
  zoomOut: 'Ver tudo',
  alt: (name: string): string => `Foto da página da guia ${name}, como está na máquina`,
  at: (clock: string): string => `Foto das ${clock}`,
} as const

/** A browser tab of the tree offers its photo to a device of the scope `peek:browser`; its desk asleep, it is not live. */
export const offersShot = (p: { id: string; asleep: boolean }, caps: PeekCaps): boolean => caps.browser && isBrowserPane(p.id) && !p.asleep

/**
 * What the person reads when no photo came. Undefined: say nothing and keep the photo on screen (the house's own pace, a
 * photo already on its way: the next tick tries again).
 */
export function shotWords(code: string): string | undefined {
  switch (code) {
    case 'busy': case 'slow-down': return undefined
    case 'no-app': return 'O tether não está aberto na máquina.'
    case 'extension-off': return 'A Regência, que tira esta foto, está desligada no computador. Ligue-a lá, em Configurações > Extensões.'
    case 'not-shown': return 'A guia não está à vista na máquina.'
    case 'unknown-pane': case 'unknown-desk': return 'Esta guia mudou de mesa ou fechou na máquina.'
    case 'no-scope': return 'Este aparelho não tem permissão para ver a sua guia do navegador.'
    case 'too-large': return 'A página é grande demais para uma foto agora.'
    case 'locked': return 'O aparelho trancou. Destranque para espiar de novo.'
    case 'cut': case 'timeout': return 'Sem conexão com a máquina agora.'
    case 'no-answer': return 'A máquina não respondeu a tempo.'
    default: return 'Não consegui a foto agora.'
  }
}

/**
 * Whether the screen asks a new photo by itself now: open, the page of the device visible, the session unlocked, none on
 * its way, and SHOT_REFRESH_MS since the last one was asked. A refusal with a sentence stops it until "Atualizar".
 */
export function refreshDue(s: { open: boolean; visible: boolean; locked: boolean; flying: boolean; stopped: boolean; lastAt: number; now: number }): boolean {
  return s.open && s.visible && !s.locked && !s.flying && !s.stopped && s.now - s.lastAt >= SHOT_REFRESH_MS
}

/**
 * The four sizes. The phone: the whole screen, the photo fitted to the width, "Ampliar" (and the pinch) to see it larger and a
 * finger to move it. The tablet and the desk: the Regency's centre, the photo whole in it. The TV: the centre, only seeing
 * (no "Atualizar" to aim at; the photo refreshes by itself, Back closes).
 */
export type ShotForm = 'full' | 'center'
export function shotForm(tier: Tier, hasCenter: boolean): ShotForm { return tier === 'mobile' || !hasCenter ? 'full' : 'center' }
export const canRefreshByHand = (tier: Tier): boolean => tier !== 'wide'
export const canZoom = (tier: Tier): boolean => tier === 'mobile'
/** The phone's header has no room for words next to the tab's name: "Ampliar" and "Atualizar" are icons there (named by label and tooltip). */
export const headButtonsIconOnly = (tier: Tier): boolean => tier === 'mobile'
/** The phone's zoom: the width fitted (1), or twice as large; a pinch moves between 1 and 4. */
export const ZOOM_IN = 2
export const ZOOM_MAX = 4
export const pinchTo = (z0: number, d0: number, d1: number): number => (d0 > 0 ? Math.min(ZOOM_MAX, Math.max(1, (z0 * d1) / d0)) : z0)

/** The offsets of the chunks after the first, of a photo of `size` bytes. */
export function partOffsets(size: number): number[] {
  const out: number[] = []
  for (let at = SHOT_CHUNK_BYTES; at < size; at += SHOT_CHUNK_BYTES) out.push(at)
  return out
}

/** The image whole from its chunks (base64url), checked: the size the house said, a JPEG, within the ceiling. */
export function assembleShot(size: number, chunks: readonly string[]): Uint8Array | undefined {
  if (!Number.isSafeInteger(size) || size <= 0 || size > SHOT_MAX_BYTES) return undefined
  const out = new Uint8Array(size)
  let at = 0
  try {
    for (const c of chunks) {
      const b = fromB64url(c)
      if (at + b.length > size) return undefined
      out.set(b, at)
      at += b.length
    }
  } catch { return undefined }
  return at === size && isJpeg(out) ? out : undefined
}
