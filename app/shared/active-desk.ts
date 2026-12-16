// The desk the person is on, as an extension sees it (`desks.active`). The renderer knows it; main hands it to the
// extensions, so the bridge is: pure calculation (renderer) -> send only on change -> `desk:active` -> hub in main -> listeners.
// Colours are ALWAYS the 'dark' scheme's, whatever theme is in use. Everything here is pure (fakes in the tests).
import { HUES, hueHex, oklchHex, specialDeskColors, type HueName } from './palette.ts'
import { toDisposable, type IDisposable } from './vscode-lifecycle.ts'

export interface ActiveDesk {
  id: string
  name: string
  /** The hue name of a work desk; null for a special desk (drawers, Browser). */
  color: string | null
  special: boolean
  /** `#rrggbb`, the real fill in the dark scheme (a special desk: its light grey). */
  hex: string
}

/** What `desks` offers an extension (main's TetherMain and the user extensions). */
export interface ExtDesks {
  /** The desk the person is on now; undefined until the window has told main. */
  active(): ActiveDesk | undefined
  /** The active desk changed (switched, renamed or recoloured). Not called for the value already current. */
  onDidChangeActive(listener: (desk: ActiveDesk | undefined) => void): IDisposable
}

/** The former name, while app/shared/user-ext.ts has its own loader. */
export type UserExtDesks = ExtDesks

/** Desks where the window's active desk does not reach (a child process): nothing is active and nothing ever changes. */
export const inertExtDesks: ExtDesks = { active: () => undefined, onDidChangeActive: () => toDisposable(() => {}) }
export const inertUserExtDesks: ExtDesks = inertExtDesks

const isHue = (c: unknown): c is HueName => typeof c === 'string' && Object.hasOwn(HUES, c)
const SPECIAL_HEX = (): string => oklchHex(specialDeskColors('dark').fill)

/** ActiveDesk of a desk (a DeskView or a system desk's info). `special`: a drawer or popup desk, painted with the neutral grey. */
export function activeDeskOf(desk: { id: string; name: string; color?: string }, special: boolean): ActiveDesk {
  if (!special && isHue(desk.color)) return { id: desk.id, name: desk.name, color: desk.color, special: false, hex: hueHex(desk.color, 'dark') }
  return { id: desk.id, name: desk.name, color: null, special, hex: SPECIAL_HEX() }
}

/** Main's check of what the renderer sent: a well-formed ActiveDesk or undefined (the channel carries only data, never trusted). */
export function parseActiveDesk(raw: unknown): ActiveDesk | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const { id, name, color, special, hex } = o
  if (typeof id !== 'string' || !id || id.length > 200 || typeof name !== 'string' || name.length > 500) return undefined
  if (color !== null && typeof color !== 'string') return undefined
  if (typeof special !== 'boolean' || typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return undefined
  return { id, name, color: color as string | null, special, hex }
}

const same = (a: ActiveDesk | undefined, b: ActiveDesk | undefined): boolean =>
  a === b || (!!a && !!b && a.id === b.id && a.name === b.name && a.color === b.color && a.special === b.special && a.hex === b.hex)

/** Renderer side: `push` sends only when the value differs from the last sent. A fresh page starts with nothing sent, so it sends once. */
export function activeDeskSender(send: (desk: ActiveDesk) => void): (desk: ActiveDesk | undefined) => void {
  let last: ActiveDesk | undefined
  return desk => {
    if (!desk || same(last, desk)) return
    last = desk
    send(desk)
  }
}

/** Main side: the current value and its listeners; each listener runs alone in a try/catch, never awaited. */
export class ActiveDeskHub implements ExtDesks {
  private current: ActiveDesk | undefined
  private readonly listeners = new Set<(desk: ActiveDesk | undefined) => void>()
  private readonly log: (msg: string) => void
  constructor(log: (msg: string) => void = () => {}) { this.log = log }

  active(): ActiveDesk | undefined { return this.current }

  onDidChangeActive(listener: (desk: ActiveDesk | undefined) => void): IDisposable {
    this.listeners.add(listener)
    return toDisposable(() => { this.listeners.delete(listener) })
  }

  /** Records a value from the renderer; notifies only when it changed. */
  set(desk: ActiveDesk | undefined): void {
    if (same(this.current, desk)) return
    this.current = desk
    for (const fn of [...this.listeners]) {
      try {
        const r: unknown = fn(desk)
        // A promise is never awaited; its rejection is swallowed (and logged) so it cannot surface as unhandled.
        if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(undefined, e => this.log(`desks.onDidChangeActive: ${e instanceof Error ? e.message : String(e)}`))
      } catch (e) { this.log(`desks.onDidChangeActive: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }
}
