// What a menu and an action bar are made of: actions with a stable id, and groups. Pure data: what an action does is
// not here. `resolve` is generic over the caller's own action type, so the caller extends `Action` with whatever it
// needs (a `run`, a command id) and gets the very same objects back in the resolved tree.

/** The prefix of a group id: the group 'Novo' is 'group:Novo'. */
export const GROUP_PREFIX = 'group:'

/** The id of the group of this name. */
export function groupId(name: string): string {
  return GROUP_PREFIX + name
}

export function isGroupId(id: string): boolean {
  return id.startsWith(GROUP_PREFIX)
}

export interface Action {
  /** Stable id ('tab.rename'): what the marks, the shortcuts and the state refer to. Never the label. */
  id: string
  label: string
  icon?: string
  /** The id of the group the action belongs to ('group:Novo'). */
  group?: string
  danger?: boolean
  disabled?: boolean
  checked?: boolean
  /** A row of the close block: it always reposes there, last of the menu; it is never hidden nor starred. */
  close?: boolean
  /** The 'Fechar' row: the last row of the close block, whatever the input order. Implies `close`. */
  closeLast?: boolean
  /**
   * A row of a list of live objects ('tab.wake:<paneId>'): its id lives as long as its object, so a mark on it would
   * outlive what it names. Its own id takes no mark: never hidden, starred nor pinned (its group's marks still hold).
   */
  dynamic?: boolean
}

export interface Group {
  /** 'group:<Name>', see `groupId`. */
  id: string
  label: string
  icon?: string
}
