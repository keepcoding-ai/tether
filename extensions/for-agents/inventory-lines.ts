// The lines of an inventory (rules.ts `Inventory`) as they are stored, for both hosts: which there are, and the pure writes a click of
// the pad and `agents inventory` stand for. On a desk only what is OFF is kept; on a pane only what was set there (`true` = on here,
// `false` = off here, absent = as the desk).
//
// Who set a line that is not the person's is kept beside the lines, in the same value, so the two are never apart: a line with no
// author is hers, and a write of hers leaves none on the line it touches.
import { DESK_CAPABILITIES, type CapabilityId, type Inventory, type OwnerId } from './rules.ts'

/**
 * The lines the conductors put in the inventory, as the app knows them. The daemon's conductors declare theirs
 * (`conductorRegistry.capabilitiesOf`) and the app has no way to read that list, so these are the ids the verbs check today
 * (`capOn` in daemon/verbs): `send`, `interrupt`, `answer`, `command`, and the terminal's `type` and `keys`. An id found in
 * the data that is not here is still drawn, with its id as the label, so nothing the daemon obeys stays hidden.
 */
export const CONDUCTOR_CAPABILITIES: readonly { id: CapabilityId; label: string }[] = [
  { id: 'send', label: 'Enviar pedido e corrigir em curso' },
  { id: 'interrupt', label: 'Interromper' },
  { id: 'answer', label: 'Responder pedido de permissão' },
  { id: 'command', label: 'Rodar comandos do CLI (/compact…)' },
  { id: 'type', label: 'Digitar texto na guia' },
  { id: 'keys', label: 'Teclar' },
]

const DESK_ONLY: ReadonlySet<CapabilityId> = new Set(DESK_CAPABILITIES.map(c => c.id))

/** Who set a line: the agent, and the being with whose power a pane did it. */
export interface LineAuthor { author: OwnerId; being?: OwnerId }

/** The key of the stored value that holds the authors, by line. It holds no boolean, so it is never read as a line. */
const AUTHORS = 'by'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Only booleans count: a stored value of another shape is not an inventory line. */
export function asInventory(v: unknown): Inventory | undefined {
  if (!isRecord(v)) return undefined
  const out: Inventory = {}
  for (const [k, x] of Object.entries(v)) if (typeof x === 'boolean') out[k] = x
  return Object.keys(out).length > 0 ? out : undefined
}

const authorsOf = (stored: unknown): Record<string, unknown> => (isRecord(stored) && isRecord(stored[AUTHORS]) ? stored[AUTHORS] : {})

/** Who set the line of a stored inventory; undefined: the person, or there is no such line. */
export function lineAuthor(stored: unknown, cap: CapabilityId): OwnerId | undefined {
  const authors = authorsOf(stored)
  const by = Object.hasOwn(authors, cap) ? authors[cap] : undefined
  return isRecord(by) && typeof by.author === 'string' ? by.author : undefined
}

/** The ids with a line on a pane: the conductors' known ones, then any other id the data of this desk or pane carries. */
export function paneCapabilities(invs: readonly (Inventory | undefined)[]): { id: CapabilityId; label: string }[] {
  const known = CONDUCTOR_CAPABILITIES.map(c => ({ ...c }))
  const extra = new Set<CapabilityId>()
  for (const inv of invs) for (const id of Object.keys(asInventory(inv) ?? {})) if (!DESK_ONLY.has(id) && !known.some(k => k.id === id)) extra.add(id)
  return [...known, ...[...extra].sort().map(id => ({ id, label: id }))]
}

function withLine(stored: Inventory | undefined, cap: CapabilityId, value: boolean | undefined, by: LineAuthor | undefined): Inventory | undefined {
  const lines: Inventory = { ...asInventory(stored) }
  delete lines[cap]
  if (value !== undefined) lines[cap] = value
  if (Object.keys(lines).length === 0) return undefined
  const kept = Object.entries(authorsOf(stored)).filter(([id]) => id !== cap && Object.hasOwn(lines, id))
  if (by && value !== undefined) kept.push([cap, by])
  return kept.length > 0 ? { ...lines, [AUTHORS]: Object.fromEntries(kept) } as unknown as Inventory : lines
}

/** A desk's line on or off: on is the born state, so it is deleted; the stored desk inventory is only what is off. `by`: absent, the person. */
export function withDeskItem(stored: Inventory | undefined, cap: CapabilityId, on: boolean, by?: LineAuthor): Inventory | undefined {
  return withLine(stored, cap, on ? undefined : false, by)
}

/** A pane's line in one of its three states: 'desk' deletes it (herdar); 'on' and 'off' keep the word of who set it. `by`: absent, the person. */
export function withPaneItem(stored: Inventory | undefined, cap: CapabilityId, state: 'desk' | 'on' | 'off', by?: LineAuthor): Inventory | undefined {
  return withLine(stored, cap, state === 'desk' ? undefined : state === 'on', by)
}
