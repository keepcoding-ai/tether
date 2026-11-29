// What a paired device's "O que este aparelho pode" section shows and what a switch asks for: pure rules, so the unit tests
// hold them and devices-view.ts only draws. The daemon (device.scopes) is the one that decides; this only builds the list.
import { chosenScopes, type DeviceRow } from '../rules.ts'

export const SCOPES_TITLE = 'O que este aparelho pode'

export interface ScopeLine {
  id: string
  /** The scope in the person's words: the switch's accessible name. */
  words: string
  on: boolean
  /** Its need is off: it stays off and cannot be switched on from here. */
  disabled: boolean
  /** Why it is disabled: "depende de: <words of the need>". */
  hint?: string
}

export interface ScopeSection {
  title: string
  /** "9 de 11 ligadas", beside the title while the section is closed or open. */
  summary: string
  lines: ScopeLine[]
}

/** The section of one device, or nothing when the daemon did not say its scopes or the person may not change them. */
export function scopeSection(row: Pick<DeviceRow, 'scopes' | 'can'>): ScopeSection | undefined {
  if (!row.can.scopes || row.scopes.length === 0) return undefined
  const lines = row.scopes.map((s): ScopeLine => {
    const need = s.needs ? row.scopes.find((m) => m.id === s.needs) : undefined
    const blocked = need !== undefined && !need.on
    return { id: s.id, words: s.words, on: s.on && !blocked, disabled: blocked, ...(blocked ? { hint: `depende de: ${need.words}` } : {}) }
  })
  const on = lines.filter((l) => l.on).length
  return { title: SCOPES_TITLE, summary: `${on} de ${lines.length} ligadas`, lines }
}

/** The list `device.scopes` receives after the person flips one switch, or nothing when that switch cannot be flipped. */
export function scopesAfterFlip(row: Pick<DeviceRow, 'scopes' | 'can'>, id: string): string[] | undefined {
  const section = scopeSection(row)
  const line = section?.lines.find((l) => l.id === id)
  if (!section || !line || line.disabled) return undefined
  const on = section.lines.filter((l) => l.on && l.id !== id).map((l) => l.id)
  if (!line.on) on.push(id)
  const chosen = chosenScopes(on)
  return 'scopes' in chosen ? chosen.scopes : undefined
}
