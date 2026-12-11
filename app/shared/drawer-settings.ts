// The drawers' preferences (the ⚡ of the capsule, four fixed drawers): each one's name, the default drawer (the star of the
// drawers' menu, what Ctrl+` opens) and how the capsule shows them (one ⚡ and the menu, or one ⚡ per drawer in use). Keys,
// defaults and readers, shared by the core's settings node (core-settings.ts) and the renderer (drawer-prefs.ts), so the
// settings page, the menu and the capsule cannot drift. Each drawer's own key lives in keybindings.json, not here. Pure.

/** How many drawers there are: fixed, never created nor removed. */
export const DRAWER_COUNT = 4
/** The drawers' numbers, in the capsule's order. */
export const DRAWER_NUMBERS: readonly number[] = Array.from({ length: DRAWER_COUNT }, (_, i) => i + 1)

/** settings.json keys (core settings, section "Gavetas"). */
export const DRAWER_DEFAULT_KEY = 'drawers.default'
export const DRAWER_MODE_KEY = 'drawers.mode'
export const drawerNameKey = (n: number): string => `drawers.name${n}`

/** The capsule shows one ⚡ (the drawer in use) and the menu's arrow, or one ⚡ per drawer that holds something. */
export const DRAWER_MODES = ['menu', 'inline'] as const
export type DrawerMode = (typeof DRAWER_MODES)[number]
export const DRAWER_MODE_LABELS: readonly string[] = ['Menu', 'Em linha']
export const DRAWER_MODE_DEFAULT: DrawerMode = 'menu'

/** A name longer than this is cut (the menu's row and the ⚡'s tooltip stay readable). */
export const DRAWER_NAME_MAX = 24

/** The name a drawer has until the person renames it: "Gaveta 1"… */
export const defaultDrawerName = (n: number): string => `Gaveta ${n}`

export interface DrawerPrefs {
  /** The names, by number (index 0 = drawer 1). */
  names: string[]
  /** The default drawer's number (1…4). */
  default: number
  mode: DrawerMode
}

export function defaultDrawerPrefs(): DrawerPrefs {
  return { names: DRAWER_NUMBERS.map(defaultDrawerName), default: 1, mode: DRAWER_MODE_DEFAULT }
}

/** A name as the person typed it, made a name: trimmed, cut at the maximum; empty is the drawer's default name. */
export function normalizeDrawerName(value: unknown, n: number): string {
  const s = typeof value === 'string' ? value.trim().slice(0, DRAWER_NAME_MAX).trim() : ''
  return s || defaultDrawerName(n)
}

export function normalizeDrawerDefault(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= DRAWER_COUNT ? value : 1
}

export function normalizeDrawerMode(value: unknown): DrawerMode {
  return (DRAWER_MODES as readonly unknown[]).includes(value) ? value as DrawerMode : DRAWER_MODE_DEFAULT
}

/** The preferences from the settings' values by key (anything missing or invalid is its default). */
export function readDrawerPrefs(valueOf: (key: string) => unknown): DrawerPrefs {
  return {
    names: DRAWER_NUMBERS.map(n => normalizeDrawerName(valueOf(drawerNameKey(n)), n)),
    default: normalizeDrawerDefault(valueOf(DRAWER_DEFAULT_KEY)),
    mode: normalizeDrawerMode(valueOf(DRAWER_MODE_KEY)),
  }
}

/** Is `key` one of the drawers' settings (or the whole `drawers` object, an edit on disk)? */
export function isDrawerSettingKey(key: string): boolean {
  return key === 'drawers' || key.startsWith('drawers.')
}
