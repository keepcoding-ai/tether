// The label editor's pure rules: the palette (the tether's 12 tones as `#rrggbb`, plus white and near-black), the colour field's
// reading, the icon search over the emblem catalog, the count of efforts per label and the words of the removal question.
// No DOM and no I/O, so the unit test reads them as they are.
import { HUE_NAMES, hueColors, oklchToLinear, type HueName } from '../../../app/shared/palette.ts'
import { buildIconIndex, HUE_LABELS, searchIcons, type IconIndexEntry } from '../../../app/renderer/emblem-rules.ts'
import { isColor, type Summary } from '../rules.ts'

export interface Tone { id: string; name: string; hex: string }

const gamma = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
const byte = (v: number): string => Math.round(Math.min(1, Math.max(0, gamma(v))) * 255).toString(16).padStart(2, '0')

/** The fill of a tether hue as `#rrggbb` (the dark scheme's, which is the one the app ships first; stored once, it does not follow the theme). */
export function hueHex(name: HueName): string {
  const [r, g, b] = oklchToLinear(hueColors(name, 'dark').fill)
  return `#${byte(r)}${byte(g)}${byte(b)}`
}

export const WHITE = '#ffffff'
export const INK = '#16181d'

/** The 12 tones of the tether, then white and near-black. */
export const TONES: readonly Tone[] = [
  ...HUE_NAMES.map(h => ({ id: h, name: HUE_LABELS[h], hex: hueHex(h) })),
  { id: 'white', name: 'branco', hex: WHITE },
  { id: 'ink', name: 'quase preto', hex: INK },
]

/** What the free field holds, as `#rrggbb` lower case; undefined while it is not a colour (`rrggbb` without the hash is read too). */
export function readHex(text: string): string | undefined {
  const t = text.trim().toLowerCase()
  const h = t.startsWith('#') ? t : `#${t}`
  return isColor(h) ? h : undefined
}

/** The name of a colour for the words ("azul", "branco"), or its hex when it is none of the palette's. */
export const toneName = (hex: string): string => TONES.find(t => t.hex === hex.toLowerCase())?.name ?? hex

export const DEFAULT_BG = hueHex('sky')
export const DEFAULT_FG = INK

// ---- icons -------------------------------------------------------------------------------------

/** How many icons the grid draws (the search narrows; an empty search shows the first ones). */
export const ICON_CAP = 96

let index: IconIndexEntry[] | undefined
/** The icon names to draw: the search's hits (best first) capped at `ICON_CAP`, or the first ones of the catalog for an empty search. */
export function iconChoices(catalog: readonly { n: string; pt: string; en: string }[], query: string): string[] {
  index ??= buildIconIndex(catalog)
  const hits = searchIcons(index, query)
  return (hits ?? catalog.map(i => i.n)).slice(0, ICON_CAP)
}

// ---- uses --------------------------------------------------------------------------------------

/** How many efforts wear each label. */
export function usesByLabel(efforts: readonly Pick<Summary, 'labels'>[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const e of efforts) for (const l of e.labels) out.set(l, (out.get(l) ?? 0) + 1)
  return out
}

/** "3 efforts" / "1 effort" / "nenhum effort". */
export const effortsCount = (n: number): string => (n === 0 ? 'nenhuma frente' : n === 1 ? '1 frente' : `${n} frentes`)

/** The question the removal asks: it says in how many efforts the label is and that it leaves the bar. */
export function removeQuestion(text: string, uses: number, pinned: boolean): string {
  return `Remover “${text}”? Sai de ${effortsCount(uses)}${pinned ? ' e da barra' : ''}.`
}

/** Label rows that fit the popover's search (case and accents ignored). */
export function matchLabels<T extends { text: string }>(labels: readonly T[], q: string): T[] {
  const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const w = fold(q).trim()
  return w === '' ? [...labels] : labels.filter(l => fold(l.text).includes(w))
}

/** The popover shows its search box only when there are more labels than this. */
export const SEARCH_FROM = 8
