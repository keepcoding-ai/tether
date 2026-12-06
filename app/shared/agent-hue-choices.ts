// The hues the person may choose for an agent ("Cor…" on the tab menu): the desk palette (palette.ts) without the colours
// of state. Red and orange say "needs you", yellow warns, green says "in progress": an agent never wears them.
// Pure: the hue is the HSL hue of the palette colour, the unit every agent mark is painted in (hsl(var(--aid-hue) ...)).
import { HUE_NAMES, HUES, type HueName, oklchToLinear } from './palette.ts'

/** The palette hues an agent never wears (colours of state). */
export const STATE_HUES: readonly HueName[] = ['red', 'orange', 'yellow', 'green']

/** Hues left out of the menu for sitting too close to a state colour (lime hugs yellow and green). */
const NEAR_STATE_HUES: readonly HueName[] = ['lime']

/** Portuguese names of the choosable hues, as the menu shows them. */
const LABELS: Readonly<Partial<Record<HueName, string>>> = {
  teal: 'Verde-azulado', cyan: 'Ciano', sky: 'Céu', blue: 'Azul', purple: 'Roxo', magenta: 'Magenta', pink: 'Rosa',
}

export interface AgentHueChoice { name: HueName; label: string; hue: number }

/** The HSL hue (integer 0..359) of a palette colour. */
export function paletteHslHue(name: HueName): number {
  const [l, c, h] = HUES[name]
  const enc = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  const [r, g, b] = oklchToLinear({ l, c, h }).map(enc) as [number, number, number]
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  if (d === 0) return 0
  const raw = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return ((Math.round(raw * 60) % 360) + 360) % 360
}

/** The choosable hues, in the palette's order around the wheel. */
export const AGENT_HUE_CHOICES: readonly AgentHueChoice[] = HUE_NAMES
  .filter(n => !STATE_HUES.includes(n) && !NEAR_STATE_HUES.includes(n))
  .map(n => ({ name: n, label: LABELS[n] ?? n, hue: paletteHslHue(n) }))
