// Who commands what on the person's other machines, to be SHOWN and never obeyed. A pane travels with its id, so the pane that owns a
// desk there has a twin here that never heard of it: an owner that arrived as it is would give that twin a desk nobody gave it. So what
// travels is a file of this module (`donos/<machine>.json` in `api.synced`, each machine writing only its own), which no rule of command
// reads (rules.ts, daemon/ownership.ts, desk-owners.ts know nothing of it): only the screen does, and it gives by the person's click.
//
// Pure; both hosts load it. A file from outside may be hostile: `readOwners` bounds everything, and keeps only ids, names shown as plain
// text and what is forbidden. A "yes" is not even representable here.
import { render } from '../../app/shared/records/json.ts'
import { secretsIn } from '../../app/shared/records/secret-rules.ts'
import type { CapabilityId, Inventory, OwnerId, Ownership } from './rules.ts'

export const OWNERS_DIR = 'donos'
export const ownersPath = (machine: string): string => `${OWNERS_DIR}/${machine}.json`
/** The machine a file is of; undefined for any other file. */
export const machineOf = (path: string): string | undefined => /^donos\/([a-z0-9][a-z0-9_-]{0,79})\.json$/.exec(path)?.[1]

/** The app asks what the other machines say, and hears that it changed (the event carries nothing). */
export const AWAY_REQUEST = 'away-owners'
export const AWAY_EVENT = 'away-owners'

export const LIMITS = { file: 512 * 1024, machines: 32, things: 500, panes: 200, off: 40, name: 60, deskName: 200, told: 1000 } as const
const VERSION = 1

export interface AwayOwner { id: OwnerId; /** Empty when it has none that may be shown. */ name: string }
interface Said { owner: AwayOwner; /** ISO; empty when the file does not say a date that may be. */ since: string; /** What the person forbade it there. */ off: CapabilityId[] }
export interface AwayDesk extends Said {
  /** As it is there: compared with the desks of this machine, never shown. */
  name: string
  /** More than one desk there has this name: which is which is not guessed. */
  repeated?: true
  /** The panes of the desk where more was forbidden than on the desk. */
  panes: { id: string; off: CapabilityId[] }[]
}
export interface AwayPane extends Said { id: string }
interface Owners { label?: string; desks: AwayDesk[]; panes: AwayPane[] }

/** What the screen is told. `where`: the machine's name, only when there is more than one other machine and it has one. */
export interface AwayState { desks: (AwayDesk & { where?: string })[]; panes: (AwayPane & { where?: string })[] }
export const NOTHING_AWAY: AwayState = { desks: [], panes: [] }

type Raw = Record<string, unknown>
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const ID = /^[A-Za-z0-9_-]{1,64}$/
const CAPABILITY = /^[a-z][a-z0-9-]{0,39}$/
const listOf = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])

/** A name to be shown: one line, nothing that hides or turns the text around, and short. */
export function plainName(v: unknown): string {
  if (typeof v !== 'string') return ''
  const flat = v.slice(0, 1000).replace(/[\p{Zl}\p{Zp}\t\r\n]/gu, ' ').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim()
  const letters = [...flat]
  return letters.length > LIMITS.name ? `${letters.slice(0, LIMITS.name - 1).join('')}…` : flat
}

/** What is off in an inventory, in order. */
export const offOf = (inv: unknown): CapabilityId[] => (isRaw(inv) ? Object.keys(inv).filter((k) => inv[k] === false && CAPABILITY.test(k)).sort().slice(0, LIMITS.off) : [])

// ---- on the way out ------------------------------------------------------------------------------

/** What this machine has of ownership, as the door's objects and the desk map say it. */
export interface OwnersHere {
  desks: readonly { id: string; name: string; kind: 'queue' | 'system'; panes: readonly { id: string }[] }[]
  deskOwner(id: string): Ownership | undefined
  deskInventory(id: string): Inventory | undefined
  /** Every pane with an owner of its own. */
  paneOwners: readonly (readonly [string, Ownership])[]
  paneInventory(id: string): Inventory | undefined
  nameOf(id: OwnerId): string
  /** The name the person gave this machine in the sync. */
  label?: string | undefined
}

/** The file of this machine. A name with what looks like a secret stays: an agent goes nameless, and a desk, found only by its name, does not go. */
export function ownersDoc(h: OwnersHere): Raw {
  const owner = (id: OwnerId): Raw => { const name = plainName(h.nameOf(id)); return { id, nome: name === id || secretsIn(name).length > 0 ? '' : name } }
  const said = (o: Ownership, off: CapabilityId[]): Raw => ({ dono: owner(o.owner), desde: o.since, desligado: off })
  const live = (o: Ownership | undefined): o is Ownership => o !== undefined && !o.ended && ID.test(o.owner)
  const given = new Map(h.paneOwners)
  const count = new Map<string, number>()
  for (const d of h.desks) count.set(d.name, (count.get(d.name) ?? 0) + 1)
  const mesas: Raw[] = []
  for (const d of h.desks) {
    const o = h.deskOwner(d.id)
    if (d.kind !== 'queue' || !live(o) || !d.name || d.name.length > LIMITS.deskName || secretsIn(d.name).length > 0) continue
    // A pane with an owner of its own follows its own inventory, and goes by itself below.
    const guias = d.panes.filter((p) => ID.test(p.id) && !given.has(p.id)).map((p) => ({ id: p.id, desligado: offOf(h.paneInventory(p.id)) })).filter((p) => p.desligado.length > 0)
    mesas.push({ nome: d.name, ...said(o, offOf(h.deskInventory(d.id))), guias: guias.sort(byId).slice(0, LIMITS.panes), ...(count.get(d.name)! > 1 ? { repetida: true } : {}) })
  }
  const guias = h.paneOwners.filter(([id, o]) => ID.test(id) && live(o)).map(([id, o]) => ({ id, ...said(o, offOf(h.paneInventory(id))) }))
  mesas.sort((a, b) => order(`${a.nome as string}\0${(a.dono as Raw).id as string}`, `${b.nome as string}\0${(b.dono as Raw).id as string}`))
  const label = plainName(h.label)
  return { v: VERSION, ...(label ? { maquina: label } : {}), mesas: mesas.slice(0, LIMITS.things), guias: guias.sort(byId).slice(0, LIMITS.things) }
}
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const byId = (a: { id: string }, b: { id: string }): number => order(a.id, b.id)

/** Whether there is anything to say. */
export const saysNothing = (doc: Raw): boolean => listOf(doc.mesas, 1).length + listOf(doc.guias, 1).length === 0

/**
 * What a file says, to tell a change from none: the name of an agent is only how it is shown, and follows the title of its conversation,
 * so a new one alone is no reason to write (it goes along with the next thing that changes).
 */
export function meaningOf(doc: Raw): string {
  const bare = (v: unknown): unknown => (isRaw(v) && isRaw(v.dono) ? { ...v, dono: { id: v.dono.id } } : v)
  return render({ ...doc, mesas: Array.isArray(doc.mesas) ? doc.mesas.map(bare) : [], guias: Array.isArray(doc.guias) ? doc.guias.map(bare) : [] })
}

// ---- on the way in -------------------------------------------------------------------------------

/** What a file says, with everything out of shape left out; undefined when it is no file of ours (or of a newer tether). */
export function readOwners(text: string, now: number): Owners | undefined {
  if (text.length > LIMITS.file) return undefined
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return undefined }
  if (!isRaw(raw) || raw.v !== VERSION) return undefined
  const off = (v: unknown): CapabilityId[] => [...new Set(listOf(v, LIMITS.off).filter((c): c is string => typeof c === 'string' && CAPABILITY.test(c)))]
  const said = (v: Raw): Said | undefined => {
    if (!isRaw(v.dono) || typeof v.dono.id !== 'string' || !ID.test(v.dono.id)) return undefined
    // A date of tomorrow on would always be "the most recent": a day is what two clocks may differ by.
    const at = typeof v.desde === 'string' && v.desde.length <= 40 ? Date.parse(v.desde) : Number.NaN
    return { owner: { id: v.dono.id, name: plainName(v.dono.nome) }, since: at <= now + 86_400_000 ? new Date(at).toISOString() : '', off: off(v.desligado) }
  }
  const desks: AwayDesk[] = []
  for (const v of listOf(raw.mesas, LIMITS.things)) {
    const s = isRaw(v) ? said(v) : undefined
    if (!s || !isRaw(v) || typeof v.nome !== 'string' || !v.nome || v.nome.length > LIMITS.deskName) continue
    const panes = listOf(v.guias, LIMITS.panes).filter(isRaw).flatMap((p) => (typeof p.id === 'string' && ID.test(p.id) ? [{ id: p.id, off: off(p.desligado) }] : []))
    const twin = desks.find((d) => d.name === v.nome)
    if (twin) { twin.repeated = true; continue }
    desks.push({ name: v.nome, ...s, panes, ...(v.repetida === true ? { repeated: true as const } : {}) })
  }
  const panes = new Map<string, AwayPane>()
  for (const v of listOf(raw.guias, LIMITS.things)) {
    const s = isRaw(v) ? said(v) : undefined
    if (s && isRaw(v) && typeof v.id === 'string' && ID.test(v.id) && !panes.has(v.id)) panes.set(v.id, { id: v.id, ...s })
  }
  const label = plainName(raw.maquina)
  return { ...(label ? { label } : {}), desks, panes: [...panes.values()] }
}

/** The other machines together: of one desk or pane, what was said last. The order of `files` does not matter. */
export function mergeOwners(files: readonly { machine: string; owners: Owners }[]): AwayState {
  const many = files.length > 1
  const last = <T extends Said>(of: (o: Owners) => readonly T[], key: (t: T) => string): (T & { where?: string })[] => {
    const out = new Map<string, T & { where?: string }>()
    for (const { owners } of [...files].sort((a, b) => order(a.machine, b.machine))) {
      for (const t of of(owners)) {
        const was = out.get(key(t))
        if (!was || t.since > was.since) out.set(key(t), { ...t, ...(many && owners.label ? { where: owners.label } : {}) })
      }
    }
    return [...out.values()].sort((a, b) => order(b.since, a.since)).slice(0, LIMITS.told)
  }
  return { desks: last((o) => o.desks, (d) => d.name), panes: last((o) => o.panes, (p) => p.id) }
}
