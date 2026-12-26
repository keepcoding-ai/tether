// What the key table becomes when a command gets a shortcut: the recording dialog and an agent's input both come here.
import { KeyTable, sameKeys, type Chord, type Keybinding, type Where } from '../../app/renderer/shortcuts.ts'

export const sameWhere = (a: readonly Where[], b: readonly Where[]): boolean => a.length === b.length && a.every(w => b.includes(w))

export interface Assignment {
  command: string
  keys: readonly Chord[]
  where: readonly Where[]
  /** The shortcut of the command that gives its place to the new one; without it the new one is one more. */
  original?: { keys: readonly Chord[]; where: readonly Where[] } | null
}

/** The table with `list` as the shortcuts of `command`, and `others` as those of the commands in it. */
export function withBindings(table: KeyTable, defaults: readonly Keybinding[], command: string, list: readonly Keybinding[], others?: ReadonlyMap<string, readonly Keybinding[]>): Keybinding[] {
  const next = [...table.bindings.filter(b => b.command !== command && !others?.has(b.command)), ...list.map(b => ({ ...b, command }))]
  if (others) for (const [id, bs] of others) next.push(...bs.map(b => ({ ...b, command: id })))
  // Order: the defaults' order for what matches a default, then the rest (the user's), so hints keep the usual key first.
  const rank = (b: Keybinding): number => { const i = defaults.findIndex(d => d.command === b.command && sameKeys(d.keys, b.keys)); return i === -1 ? defaults.length : i }
  return next.sort((a, b) => rank(a) - rank(b))
}

/** The table once `a` is assigned: another command that has these keys in one of these places loses them. */
export function assigned(table: KeyTable, defaults: readonly Keybinding[], a: Assignment): Keybinding[] {
  const others = new Map<string, Keybinding[]>()
  for (const u of table.usersOf(a.keys, a.where, a.command)) {
    if (!others.has(u.command)) others.set(u.command, table.bindingsOf(u.command).filter(b => !(sameKeys(b.keys, a.keys) && b.where.some(w => a.where.includes(w)))))
  }
  const list = table.bindingsOf(a.command).map(b => ({ ...b, where: [...b.where] }))
  const binding: Keybinding = { keys: a.keys.map(c => ({ ...c })), command: a.command, where: [...a.where], source: 'user' }
  const at = a.original ? list.findIndex(b => sameKeys(b.keys, a.original!.keys) && sameWhere(b.where, a.original!.where)) : -1
  if (at !== -1) list[at] = binding
  else list.push(binding)
  return withBindings(table, defaults, a.command, list, others)
}
