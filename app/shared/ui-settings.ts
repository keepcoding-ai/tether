// App chrome preferences kept in settings.json under `ui` (main owns the file; the renderer applies them).
// Anything malformed reads as the defaults. The editors' word wrap moved to the note extension (`extensions.note.wordWrap`).
import { MenuStateDoc, type MenuStateDocInput } from './actions/schema.ts'

export interface UiSettings {
  /** The 2 px line in the active desk's colour along the top of the desk. */
  deskLine: boolean
  /** The focused pane gets a folder-shaped outline in the desk colour (active tab + content), the drawer's colour in the drawer. */
  tabBorder: boolean
  /** Frames without focus are dimmed toward the desk background. */
  dimUnfocused: boolean
  /** How strong the veil of the dim is; only matters while `dimUnfocused` is on. */
  dimLevel: DimLevel
  /** How the fixed desks (the Gaveta and the system desks' pills) show in the capsule: icon only, or icon and name. */
  fixedDeskLabel: FixedDeskLabel
  /** The × on the panes' tabs; off, a tab closes only through its context menu / commands. */
  tabClose: boolean
  /** Scoped side-bar pads ('panel', 'desk') open only for the panel / desk they were opened on (app/renderer/sidebar-rules.ts). */
  padsFollowFocus: boolean
  /** The whole window's zoom, in percent (TEXT_SCALE_MIN..TEXT_SCALE_MAX, steps of TEXT_SCALE_STEP); main applies it with setZoomFactor. */
  zoom: number
  /** The size of the text of the channels' speeches, in percent of the chat's base size (the chat's CSS reads it as a variable). */
  chatTextScale: number
  /** The person's marks on the menus (hide, star, pin), kept minimal as written: only what differs from the defaults. */
  menus: MenuStateDocInput
}

/** The text scales (window zoom, chat text): percent, 80 to 200, in steps of 10; 100 is the natural size. */
export const TEXT_SCALE_MIN = 80
export const TEXT_SCALE_MAX = 200
export const TEXT_SCALE_STEP = 10
export const TEXT_SCALE_DEFAULT = 100
/** The chat's base size in px: what a percentage is a percentage of (and what the old `extensions.channels.fontSize` was in px). */
export const CHAT_BASE_PX = 13

/** A value as a valid scale: rounded to the step and held inside the range; anything that is not a finite number reads as `fallback`. */
export function clampTextScale(v: unknown, fallback: number = TEXT_SCALE_DEFAULT): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  const stepped = Math.round(v / TEXT_SCALE_STEP) * TEXT_SCALE_STEP
  return Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, stepped))
}

/** One step up (+1) or down (-1) from a scale, clamped. */
export function stepTextScale(current: number, direction: 1 | -1): number {
  return clampTextScale(clampTextScale(current) + direction * TEXT_SCALE_STEP)
}

/** The old px setting (`extensions.channels.fontSize`) as a scale of the base size; undefined when it is not a number. */
export function scaleFromLegacyPx(px: unknown): number | undefined {
  return typeof px === 'number' && Number.isFinite(px) ? clampTextScale(px / CHAT_BASE_PX * 100) : undefined
}

export const FIXED_DESK_LABELS = ['icon', 'iconName'] as const
export type FixedDeskLabel = typeof FIXED_DESK_LABELS[number]

export const DIM_LEVELS = ['weak', 'medium', 'strong'] as const
export type DimLevel = typeof DIM_LEVELS[number]

export const DEFAULT_UI: UiSettings = { deskLine: true, tabBorder: false, dimUnfocused: false, dimLevel: 'medium', fixedDeskLabel: 'iconName', tabClose: true, padsFollowFocus: false, zoom: TEXT_SCALE_DEFAULT, chatTextScale: TEXT_SCALE_DEFAULT, menus: { version: 1, menus: {} } }

let menusWarned = false

/** The menu-state document as stored: a valid one stays as written (minimal); absent, malformed or unknown versions read as empty, with one warning per process. */
export function normalizeMenus(raw: unknown): MenuStateDocInput {
  if (raw === undefined) return { version: 1, menus: {} }
  if (MenuStateDoc.safeParse(raw).success) return raw as MenuStateDocInput
  if (!menusWarned) { menusWarned = true; console.warn('tether: ui.menus is invalid; reading the menus as unmarked') }
  return { version: 1, menus: {} }
}

/**
 * `legacyChatPx` is the value of the retired `extensions.channels.fontSize`: it speaks only while `ui.chatTextScale` was never
 * written, so a person who had set a size keeps it, read once here (no file is rewritten).
 */
export function normalizeUi(raw: unknown, legacyChatPx?: unknown): UiSettings {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return {
    deskLine: typeof o.deskLine === 'boolean' ? o.deskLine : DEFAULT_UI.deskLine,
    tabBorder: typeof o.tabBorder === 'boolean' ? o.tabBorder : DEFAULT_UI.tabBorder,
    dimUnfocused: typeof o.dimUnfocused === 'boolean' ? o.dimUnfocused : DEFAULT_UI.dimUnfocused,
    // A settings file from before the levels has no dimLevel: a dim that was on reads as the medium level.
    dimLevel: DIM_LEVELS.find(l => l === o.dimLevel) ?? DEFAULT_UI.dimLevel,
    fixedDeskLabel: FIXED_DESK_LABELS.find(l => l === o.fixedDeskLabel) ?? DEFAULT_UI.fixedDeskLabel,
    tabClose: typeof o.tabClose === 'boolean' ? o.tabClose : DEFAULT_UI.tabClose,
    padsFollowFocus: typeof o.padsFollowFocus === 'boolean' ? o.padsFollowFocus : DEFAULT_UI.padsFollowFocus,
    zoom: clampTextScale(o.zoom),
    chatTextScale: clampTextScale(o.chatTextScale, o.chatTextScale === undefined ? scaleFromLegacyPx(legacyChatPx) : undefined),
    menus: normalizeMenus(o.menus),
  }
}
