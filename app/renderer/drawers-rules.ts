// The four drawers as rules (no DOM): which drawer each gesture acts on, which ⚡ the capsule shows, when a drawer counts as
// empty, and the drawer's own key as the drawers' menu records it. The drawers themselves are desks of the DeskSet
// (layout.ts DRAWER_DESK_IDS); their names, the default one and the capsule's mode are settings (shared/drawer-settings.ts).
//
// Two drawers have a role: the ACTIVE one is the last drawer used (the one the single ⚡ of the menu mode opens and the
// one the window's "the drawer" means: new panes, "Mover…", the quick shell), and the DEFAULT one is the starred one, what
// Ctrl+` opens. Opening a drawer while another is on screen swaps them (one desk on screen at a time).
import { isEmptyPanelId } from '../shared/empty.ts'
import { DRAWER_COUNT, type DrawerMode } from '../shared/drawer-settings.ts'
import { DRAWER_DESK_IDS } from './layout.ts'
import { bareKeyIssue, formatKeys, PREFIX_COMMAND, sameKeys, WHERE_ALL, type Chord, type Keybinding } from './shortcuts.ts'

/** The command that opens or closes drawer `n` (1…4): "Gaveta n: abrir/fechar", default key Ctrl+K n. */
export const drawerToggleCommand = (n: number): string => `drawer.toggle.${n}`
/** The command Ctrl+` runs: the default drawer. */
export const DEFAULT_DRAWER_COMMAND = 'drawer.toggle'

/** The desk id of drawer `n` (1…4). */
export function drawerIdOf(n: number): string {
  return DRAWER_DESK_IDS[Math.min(Math.max(1, Math.trunc(n)), DRAWER_COUNT) - 1]!
}

/** The number (1…4) of a drawer's desk id; undefined for any other desk. */
export function drawerNumberOf(id: string): number | undefined {
  const i = DRAWER_DESK_IDS.indexOf(id)
  return i === -1 ? undefined : i + 1
}

/** The drawer a toggle command acts on: drawer.toggle.n its own, drawer.toggle the default one. */
export function drawerOfCommand(command: string, defaultNumber: number): string | undefined {
  if (command === DEFAULT_DRAWER_COMMAND) return drawerIdOf(defaultNumber)
  const m = /^drawer\.toggle\.(\d+)$/.exec(command)
  const n = m ? Number(m[1]) : NaN
  return n >= 1 && n <= DRAWER_COUNT ? drawerIdOf(n) : undefined
}

/**
 * Empty: nothing but the "Vazio" pane in it (the tether's empty state, shared/empty.ts), or no pane at all. An empty drawer
 * gets no ⚡ of its own in the capsule's inline mode; it is still in the menu.
 */
export function isEmptyDrawer(paneIds: readonly string[]): boolean {
  return paneIds.every(isEmptyPanelId)
}

/**
 * The last drawer used: the ⚡ of the menu mode opens it. Starts at the default drawer; a drawer coming to the front
 * becomes it (`front`), whichever gesture brought it (its ⚡, a key, the menu, the tray).
 */
export class ActiveDrawer {
  private id: string
  constructor(start: string = DRAWER_DESK_IDS[0]!) { this.id = start }
  get current(): string { return this.id }
  /** A desk came to the front: a drawer becomes the active one; any other desk changes nothing. */
  front(deskId: string): boolean {
    if (drawerNumberOf(deskId) === undefined || deskId === this.id) return false
    this.id = deskId
    return true
  }
}

/** One ⚡ of the capsule. */
export interface DrawerBolt {
  id: string
  /** The drawer is the desk on screen (the ⚡ is pressed). */
  open: boolean
}

export interface BoltInput {
  mode: DrawerMode
  /** The drawers in order, with whether each one is empty. */
  drawers: readonly { id: string; empty: boolean }[]
  defaultId: string
  activeId: string
  /** The desk on screen. */
  onScreen: string
}

/**
 * The ⚡ the capsule shows before its arrow. Menu: one, the active drawer's. Inline: one per drawer with something in it
 * (an empty one only in the menu, even while on screen); with none, the default drawer's, so the capsule never loses
 * the way in.
 */
export function stripBolts(input: BoltInput): DrawerBolt[] {
  const bolt = (id: string): DrawerBolt => ({ id, open: input.onScreen === id })
  if (input.mode === 'menu') return [bolt(input.activeId)]
  const shown = input.drawers.filter(d => !d.empty).map(d => bolt(d.id))
  return shown.length ? shown : [bolt(input.defaultId)]
}

// ---------- the drawer's own key (the menu's "editar atalho") ----------
// The default chord (Ctrl+K n) stays; the person's own key is one more binding of the command, as the shortcuts screen would
// write it. Recording one replaces the drawer's earlier own key; Backspace removes it.

/** What the menu says of a key pressed while recording. */
export type KeyVerdict =
  | { kind: 'ok'; keys: Chord[] }
  /** A key without Ctrl or Alt would type in the terminal. */
  | { kind: 'needs-modifier'; message: string }
  /** Ctrl+K alone: the prefix of the two-key chords. */
  | { kind: 'prefix' }
  /** Already the key of other commands: using it takes it from them. */
  | { kind: 'taken'; keys: Chord[]; commands: string[] }

/** Judges a recorded chord for drawer command `command` against the table in force. */
export function judgeDrawerKey(chord: Chord, table: readonly Keybinding[], command: string): KeyVerdict {
  const bare = bareKeyIssue(chord)
  if (bare) return { kind: 'needs-modifier', message: bare }
  const keys = [chord]
  if (table.some(b => b.command === PREFIX_COMMAND && sameKeys(b.keys, keys))) return { kind: 'prefix' }
  const users = table.filter(b => b.command !== command && b.command !== PREFIX_COMMAND && sameKeys(b.keys, keys))
  return users.length ? { kind: 'taken', keys, commands: [...new Set(users.map(b => b.command))] } : { kind: 'ok', keys }
}

/** The person's own keys of a command: its bindings that are not one of `defaults`. */
export function ownKeysOf(table: readonly Keybinding[], defaults: readonly Keybinding[], command: string): Keybinding[] {
  const def = defaults.filter(d => d.command === command)
  return table.filter(b => b.command === command && !def.some(d => sameKeys(d.keys, b.keys)))
}

/**
 * The table with `command`'s own key set to `keys` (null: removed): its earlier own keys go, its defaults stay, and every
 * other command loses that key (the menu warned and the person confirmed).
 */
export function withDrawerKey(table: readonly Keybinding[], defaults: readonly Keybinding[], command: string, keys: Chord[] | null): Keybinding[] {
  const own = ownKeysOf(table, defaults, command)
  const kept = table.filter(b => !own.includes(b) && !(keys && b.command !== command && b.command !== PREFIX_COMMAND && sameKeys(b.keys, keys)))
  return keys ? [...kept, { keys, command, where: [...WHERE_ALL], source: 'user' }] : kept
}

/** A stable text of a command's own keys (for a repaint check). */
export function ownKeysText(table: readonly Keybinding[], defaults: readonly Keybinding[], command: string): string {
  return ownKeysOf(table, defaults, command).map(b => formatKeys(b.keys)).join(',')
}

// ---------- writing the own key ----------
// keybindings.json is written by the shortcuts screen's extension (keybindings-screen); the core reaches its `write` channel.
// With that extension off the menu's "Editar atalho" is disabled and says why; a failed write is told to the person (cause,
// what, next step) and the table goes back to what it was.

/** The extension that writes keybindings.json, and its name as the Extensões screen shows it. */
export const KEYS_EXTENSION_ID = 'keybindings-screen'
export const KEYS_EXTENSION_NAME = 'Atalhos de teclado'

/** The menu's "Editar atalho" button: disabled, with the reason, while the extension is off. */
export function drawerKeyEdit(extensionOn: boolean): { disabled: boolean; hint?: string } {
  return extensionOn ? { disabled: false } : { disabled: true, hint: `Editar atalho: a extensão ${KEYS_EXTENSION_NAME} está desligada. Ligue-a em Extensões para gravar o atalho.` }
}

/** Why writing the own key failed: the extension is off, or its write answered an error (or threw). */
export type KeyWriteFailure = { kind: 'off' } | { kind: 'error'; message: string }

/** The notice of a failed write, for the person: the cause, the drawer, the next step. */
export function drawerKeyFailureText(drawerName: string, failure: KeyWriteFailure): string {
  return failure.kind === 'off'
    ? `Não deu para gravar o atalho da ${drawerName}: a extensão ${KEYS_EXTENSION_NAME} está desligada. Ligue-a em Extensões e tente de novo.`
    : `Não deu para gravar o atalho da ${drawerName}: o keybindings.json não foi escrito (${failure.message}). Confira o arquivo em ${KEYS_EXTENSION_NAME} e tente de novo.`
}

/**
 * Writes the file's text through the extension; resolves with the notice to show when it failed (undefined: written).
 * `write` absent = the extension is off.
 */
export async function writeDrawerKeys(drawerName: string, text: string, write: ((text: string) => Promise<{ ok: true } | { ok: false; message: string }>) | undefined): Promise<string | undefined> {
  if (!write) return drawerKeyFailureText(drawerName, { kind: 'off' })
  try {
    const r = await write(text)
    return r.ok ? undefined : drawerKeyFailureText(drawerName, { kind: 'error', message: r.message })
  } catch (err) {
    return drawerKeyFailureText(drawerName, { kind: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}

/** The keys a drawer's row shows, in order, each once: the hint is the first binding, which can be the own key too. */
export function drawerKeyLabels(labels: readonly string[]): string[] {
  return [...new Set(labels.filter(Boolean))]
}

/** The chip of a popup's header: the first own key, else the default one (Ctrl+K N); empty (no chip) with none. */
export function popupKeyLabel(own: readonly string[], fallback: string): string {
  return own.find(Boolean) ?? fallback
}

/** The fixed icons of a drawer's row, in their fixed columns (the star, the pencil, the keyboard): the same on every row. */
export const DRAWER_ROW_ICONS = ['star', 'rename', 'edit'] as const
export type DrawerTrailPart = 'open' | 'key' | (typeof DRAWER_ROW_ICONS)[number]

/** The row's trail left to right: what varies first (the "aberta" mark, the keys), then the fixed icons, so icons align across rows. */
export function drawerTrailParts(open: boolean, keyCount: number): DrawerTrailPart[] {
  return [...(open ? ['open' as const] : []), ...Array.from({ length: keyCount }, () => 'key' as const), ...DRAWER_ROW_ICONS]
}
