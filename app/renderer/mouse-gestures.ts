// Mouse gestures, pure: what a gesture is, how it is written, and the table that tells which command a click asks for.
//
// A gesture is a button plus modifiers, written as the keys are: "Click", "Alt+Click", "Ctrl+Click", "Shift+Click",
// "MiddleClick", "Alt+MiddleClick". `Ctrl` is the app modifier, as in the key table: `Meta`, `Cmd` and `Mod` read as the
// same modifier (an event's ctrlKey OR metaKey), so a Mac's Cmd+click and a PC's Ctrl+click are one gesture. The right
// button is not a gesture (it is the context menu's).
//
// Extensions contribute gesture COMMANDS (id, title, group, surface, default gesture); the person's keybindings.json
// carries the changes as entries `{ "mouse": "Alt+Click", "command": "efforts.card.peek" }`. The consumers never test
// `ev.altKey`: they ask `resolve(surface, event)` and act on the command id that comes back.
import type { GestureContribution } from '../../extensions/types.ts'

export interface MouseGesture { button: 'left' | 'middle'; ctrl: boolean; alt: boolean; shift: boolean }

const BUTTON_WORD: Record<MouseGesture['button'], string> = { left: 'Click', middle: 'MiddleClick' }

/** "Alt+Click" → a gesture; undefined when the text is not one. Case and order of the modifiers do not matter. */
export function parseGesture(text: string): MouseGesture | undefined {
  const parts = text.split('+').map(p => p.trim().toLowerCase())
  if (parts.length === 0 || parts.some(p => p === '')) return undefined
  const word = parts.pop()!
  const button = word === 'click' ? 'left' : word === 'middleclick' ? 'middle' : undefined
  if (!button) return undefined
  const g: MouseGesture = { button, ctrl: false, alt: false, shift: false }
  for (const m of parts) {
    if (m === 'ctrl' || m === 'control' || m === 'meta' || m === 'cmd' || m === 'mod') { if (g.ctrl) return undefined; g.ctrl = true }
    else if (m === 'alt') { if (g.alt) return undefined; g.alt = true }
    else if (m === 'shift') { if (g.shift) return undefined; g.shift = true }
    else return undefined
  }
  return g
}

/** The canonical text: modifiers in the order Ctrl, Alt, Shift, then the button ("Ctrl+Shift+Click"). */
export function formatGesture(g: MouseGesture): string {
  return [...(g.ctrl ? ['Ctrl'] : []), ...(g.alt ? ['Alt'] : []), ...(g.shift ? ['Shift'] : []), BUTTON_WORD[g.button]].join('+')
}

/** The text the screen shows, in Portuguese ("Alt + clique", "Clique do meio"). */
export function gestureLabel(g: MouseGesture): string {
  const mods = [...(g.ctrl ? ['Ctrl'] : []), ...(g.alt ? ['Alt'] : []), ...(g.shift ? ['Shift'] : [])]
  const word = g.button === 'left' ? (mods.length ? 'clique' : 'Clique') : (mods.length ? 'clique do meio' : 'Clique do meio')
  return [...mods, word].join(' + ')
}

export const sameGesture = (a: MouseGesture, b: MouseGesture): boolean => a.button === b.button && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift

/** What an event is: the buttons 0 and 1 only (undefined for the right button and the others). */
export interface GestureEvent { button: number; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }
export function gestureOfEvent(ev: GestureEvent): MouseGesture | undefined {
  const button = ev.button === 0 ? 'left' : ev.button === 1 ? 'middle' : undefined
  if (!button) return undefined
  return { button, ctrl: ev.ctrlKey || ev.metaKey, alt: ev.altKey, shift: ev.shiftKey }
}

/** One entry of the person's file, as far as gestures go. */
export interface GestureEntry { command: string; mouse: string }

export interface GestureConflict { surface: string; gesture: string; commands: string[] }

/** The gesture commands in force: the extensions' contributions with the person's changes over their defaults. */
export class GestureTable {
  private readonly declared = new Map<string, GestureContribution>()
  private user = new Map<string, MouseGesture>()

  /** Adds the contributions of one extension; returns the function that takes them back. */
  declare(list: readonly GestureContribution[]): () => void {
    const ids = list.map(g => g.command)
    for (const g of list) this.declared.set(g.command, g)
    return () => { for (const id of ids) this.declared.delete(id) }
  }

  /** Replaces the person's changes (the file was read). Entries naming a command nobody declares are kept: they apply once it is. */
  setUser(entries: readonly GestureEntry[]): void {
    const next = new Map<string, MouseGesture>()
    for (const e of entries) { const g = parseGesture(e.mouse); if (g) next.set(e.command, g) }
    this.user = next
  }

  /** The person's changes, as file entries (what the screen writes back). */
  userEntries(): GestureEntry[] { return [...this.user].map(([command, g]) => ({ command, mouse: formatGesture(g) })) }

  /** Sets the gesture of a command; the default's own gesture clears the change. */
  set(command: string, gesture: MouseGesture | undefined): void {
    const def = this.declared.get(command)
    if (!gesture || (def && sameGesture(parseGesture(def.gesture)!, gesture))) this.user.delete(command)
    else this.user.set(command, gesture)
  }

  isUser(command: string): boolean { return this.user.has(command) }
  all(): GestureContribution[] { return [...this.declared.values()] }
  gestureOf(command: string): MouseGesture | undefined {
    return this.user.get(command) ?? (this.declared.has(command) ? parseGesture(this.declared.get(command)!.gesture) : undefined)
  }
  defaultOf(command: string): MouseGesture | undefined {
    const d = this.declared.get(command)
    return d ? parseGesture(d.gesture) : undefined
  }

  /** The command a click on `surface` asks for (the first declared one when two share the gesture); undefined for none. */
  resolve(surface: string, ev: GestureEvent): string | undefined {
    const g = gestureOfEvent(ev)
    if (!g) return undefined
    for (const c of this.declared.values()) {
      if (c.surface !== surface) continue
      const mine = this.gestureOf(c.command)
      if (mine && sameGesture(mine, g)) return c.command
    }
    return undefined
  }

  /** Two commands with the same gesture on the same surface: a warning for the screen, never a block. */
  conflicts(): GestureConflict[] {
    const seen = new Map<string, GestureConflict>()
    for (const c of this.declared.values()) {
      const g = this.gestureOf(c.command)
      if (!g) continue
      const key = `${c.surface}\u0001${formatGesture(g)}`
      const hit = seen.get(key) ?? { surface: c.surface, gesture: formatGesture(g), commands: [] }
      hit.commands.push(c.command)
      seen.set(key, hit)
    }
    return [...seen.values()].filter(c => c.commands.length > 1)
  }
}

/** The gestures of a manifest's list that cannot be read (a bug of the extension, told once). */
export function badGestures(list: readonly GestureContribution[]): string[] {
  return list.filter(g => !parseGesture(g.gesture)).map(g => `${g.command}: gesto "${g.gesture}" ilegível`)
}

/**
 * The gestures in force for a list of declared commands with the file's entries laid over (the last entry of a command
 * wins). `unknown` lists the entries' commands nobody declares: the table keeps them, they apply when the extension is on.
 */
export function mergeGestures(declared: readonly GestureContribution[], entries: readonly { command: string; mouse?: string }[]): { gestures: Map<string, string>; unknown: string[] } {
  const gestures = new Map<string, string>()
  for (const d of declared) { const g = parseGesture(d.gesture); if (g) gestures.set(d.command, formatGesture(g)) }
  const unknown: string[] = []
  for (const e of entries) {
    if (e.mouse === undefined) continue
    const g = parseGesture(e.mouse)
    if (!g) continue
    if (!declared.some(d => d.command === e.command)) { if (!unknown.includes(e.command)) unknown.push(e.command); continue }
    gestures.set(e.command, formatGesture(g))
  }
  return { gestures, unknown }
}
