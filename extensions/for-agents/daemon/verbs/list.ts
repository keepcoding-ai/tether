// `agents list`: what the owner has: its desks with their panes, and the panes given to it outside them. Reading has no
// inventory line and needs no hand: a pane it only sees is listed too (`relation: 'see'`). This is how an owner finds its way
// again after compacting.
import { clockOf } from '../../../../src/daemon/pause.ts'
import type { SlotState } from '../../../../src/daemon/protocol.ts'
import { computerOn } from '../../../computer/rules.ts'
import { conductorRegistry } from '../../conductor-api.ts'
import { OBJECT_KEYS, type LastAct } from '../../rules.ts'
import { labelReader } from './labels.ts'
import { ownerName } from '../owner.ts'
import { drawerPanes, ok, me, offOf, optFlag, optNumber, optString, outside, paneName, paneTypeOf, refuse, targetOf, type VerbDef, type VerbDeps } from './common.ts'

type Relation = 'command' | 'see' | 'self'

/** What the app's desk map says of the pane (in a desk or in the drawer): hibernated (`asleep`) or suspended to save resources. */
export function sleepMarkOf(deps: VerbDeps, paneId: string): { asleep: boolean; suspended: boolean; noSuspend: boolean } {
  const map = deps.api.desks.map()
  const hit = map?.desks.flatMap((d) => d.panes).find((p) => p.id === paneId) ?? map?.drawer.find((p) => p.id === paneId)
  return { asleep: hit?.asleep === true, suspended: hit?.suspended === true, noSuspend: hit?.noSuspend === true }
}

function paneEntry(deps: VerbDeps, labelsOf: (paneId: string) => readonly { name: string }[], owner: string, paneId: string): Record<string, unknown> | undefined {
  const eff = deps.store.effectiveFor(owner, paneId)
  let relation: Relation
  if (eff.commander === owner) relation = eff.via === 'self' ? 'self' : 'command'
  else if (eff.viewer === owner) relation = 'see'
  else return undefined
  const slot = deps.api.slots.get(paneId)
  const asks = slot?.attentionFor?.slotId === owner ? slot.attentionFor.value : undefined
  const last = deps.api.objects.get<LastAct>('pane', paneId, OBJECT_KEYS.last)
  const entry: Record<string, unknown> = {
    id: paneId,
    name: paneName(deps, paneId),
    type: paneTypeOf(deps, paneId) ?? 'unknown',
    kind: slot?.kind ?? null,
    cwd: slot?.cwd ?? null,
    status: slot?.status ?? null,
    turn: slot?.turn ?? 'idle',
    relation,
    // One with the person's power acts there all the same, but still reads that she holds it.
    hand: eff.hand === 'owner' ? deps.store.effectiveOf(paneId).handWhy ?? 'owner' : eff.handWhy ?? 'taken',
    conductor: conductorRegistry.chain(targetOf(deps, paneId))[0]?.id ?? null,
    off: offOf(deps, owner, paneId),
    path: deps.api.delivery.pathOf(paneId),
    pending: deps.api.delivery.pending(paneId).length + deps.pending.count(paneId),
  }
  const queued = deps.pending.held(paneId)
  if (queued.length > 0) entry.queued = queued
  // 'waiting' is a permission card; telling a question from it takes the screen (`read-screen` says which).
  if (asks) entry.asks = asks === 'waiting' ? 'permission' : 'done'
  // The sleep is the app's: it publishes it in the desk map (`asleep` on the pane).
  const mark = sleepMarkOf(deps, paneId)
  if (mark.asleep) entry.asleep = true
  else if (mark.suspended) entry.suspended = true
  if (mark.noSuspend) entry.noSuspend = true
  if (slot && computerOn(slot.ext, slot.profileId ? deps.api.profiles.get(slot.profileId)?.extensions : undefined)) entry.computer = true
  if (slot?.work?.length) entry.work = slot.work
  if (last) entry.last = last
  const labels = labelsOf(paneId).map((l) => l.name)
  if (labels.length > 0) entry.labels = labels
  return entry
}

/** How many panes and desks a page of the whole tether has, and the most it may be asked for. */
const PAGE = 100
const PAGE_MAX = 200

type Work = NonNullable<SlotState['work']>[number]

const ENDED: Record<NonNullable<Work['end']>['how'], string> = { completed: 'bem', failed: 'com falha', killed: 'parado', unknown: 'sem saber como' }

/** The tail of a pane's line: what still runs in the background or, with nothing running, what ended last. */
function workNote(work: readonly Work[] = []): string {
  const running = work.filter((w) => !w.end)
  if (running.length > 0) return `; ao fundo: ${running.slice(0, 2).map((w) => `${w.title} desde ${clockOf(w.since)}`).join(', ')}${running.length > 2 ? ` e mais ${running.length - 2}` : ''}`
  // The list is ordered by start, which is not the order of ending.
  const last = work.filter((w) => w.end).sort((a, b) => Date.parse(a.end!.at) - Date.parse(b.end!.at)).at(-1)
  if (!last?.end) return ''
  const { how, code, at } = last.end
  return `; ao fundo acabou: ${last.title}, ${ENDED[how]}${how === 'failed' && code !== undefined ? ` (código ${code})` : ''} às ${clockOf(at)}`
}

const paneLine = (e: Record<string, unknown>): string => `  - ${e.name} (${e.kind ?? e.type}, ${e.asleep ? 'hibernada' : e.suspended ? 'suspensa' : e.turn === 'busy' ? 'em turno' : 'parada'})${e.labels ? ` [${(e.labels as string[]).join(', ')}]` : ''}${workNote(e.work as Work[] | undefined)}`

interface Owner { id: string; name: string }

/**
 * The list of a being that reaches every desk: every desk and every pane, each with its owner (`null`: the person's), a page at
 * a time. A row is a desk or a pane, so a page has a ceiling whatever the tether holds; only the page's panes are looked into.
 */
async function listAll(deps: VerbDeps, who: string, q: { desk: string | undefined; label: string | undefined; from: number; limit: number }): Promise<{ text: string; data: Record<string, unknown> }> {
  const reader = await labelReader(deps)
  const map = deps.api.desks.map()
  // The name of another being is not among the being's own things.
  const named = (id: string | undefined): Owner | null => id === undefined ? null : { id, name: outside(deps, () => ownerName(deps.api, id)) }
  const wears = (paneId: string): boolean => !q.label || reader.of(paneId).some((l) => l.name.toLowerCase() === q.label)
  type Desk = NonNullable<typeof map>['desks'][number]
  const rows: { desk?: Desk; pane?: string }[] = []
  const placed = new Set<string>()
  for (const d of map?.desks ?? []) {
    const ids = d.panes.filter((p) => p.type !== 'empty').map((p) => p.id)
    for (const id of ids) placed.add(id)
    if (q.desk && q.desk !== d.id && q.desk !== d.name) continue
    const kept = ids.filter(wears)
    if (kept.length > 0 || !q.label) rows.push({ desk: d }, ...kept.map((pane) => ({ desk: d, pane })))
  }
  if (!q.desk) {
    const loose = new Set([...drawerPanes(map).filter((p) => p.type !== 'empty').map((p) => p.id), ...deps.api.slots.list().map((s) => s.slotId)])
    rows.push(...[...loose].filter((id) => !placed.has(id) && wears(id)).map((pane) => ({ pane })))
  }
  const page = rows.slice(q.from, q.from + q.limit)
  const desks: (Record<string, unknown> & { id: string; panes: Record<string, unknown>[] })[] = []
  const panes: Record<string, unknown>[] = []
  const lines: string[] = []
  for (const { desk, pane } of page) {
    if (desk && desks.at(-1)?.id !== desk.id) {
      const o = deps.store.deskOwnership(desk.id)
      const owner = named(o && !o.ended ? o.owner : undefined)
      const hand = deps.store.deskFacts(desk.id).hand
      desks.push({ id: desk.id, name: desk.name, owner, hand: hand ? hand.why : 'owner', ...(desk.asleep ? { asleep: true } : {}), panes: [] })
      lines.push(`Mesa "${desk.name}" (${desk.id}), ${owner ? `de ${owner.name}` : 'da pessoa'}${desk.asleep ? ' (hibernada)' : ''}:`)
    }
    if (pane === undefined) continue
    const entry = paneEntry(deps, reader.of, who, pane)
    if (!entry) continue
    entry.owner = named(deps.store.effectiveOf(pane).commander)
    if (!desk && panes.length === 0) lines.push('Guias fora de mesas:')
    ;(desk ? desks.at(-1)!.panes : panes).push(entry)
    lines.push(paneLine(entry))
  }
  const count = { desks: rows.filter((r) => r.desk && r.pane === undefined).length, panes: rows.filter((r) => r.pane !== undefined).length }
  const next = q.from + page.length < rows.length ? q.from + page.length : undefined
  const text = [`O tether todo: ${count.desks} mesa(s), ${count.panes} guia(s).`, ...lines, ...(next !== undefined ? [`Há mais: chame de novo com from: ${next}.`] : [])].join('\n')
  return { text, data: { desks, panes, total: count, ...(next !== undefined ? { next } : {}) } }
}

export const listVerb: VerbDef = {
  name: 'list',
  needsProof: false,
  description: 'List what you own in the tether: your desks (each with its panes) and the panes given to you outside them. `relation` says what you may do with a pane: command, self (your own pane), or see (read only). `labels` are the labels it wears. `work` lists the commands the pane left running in the background (title, since when, the path of its output, and how each ended): the pane may be idle and still have work. `off` lists the abilities turned off for it. Use it to find your way again after compacting. When the person let you reach every desk, it lists them all, each desk and pane with its `owner` (null: the person), in pages: `next`, when there is one, is the `from` of the next page.',
  help: 'Lista o que é seu: as mesas com as guias e as guias dadas a você.',
  input: { type: 'object', properties: { desk: { type: 'string', description: 'Only this desk (id or name).' }, all: { type: 'boolean', description: 'Also the panes you only see inside your desks (default: yes); false keeps only the ones you command.' }, label: { type: 'string', description: 'Only the panes wearing this label (name, case-insensitive).' }, from: { type: 'integer', description: 'Only when you reach every desk: where the page starts (the `next` of the page before).' }, limit: { type: 'integer', description: `Only when you reach every desk: how many desks and panes a page has (default ${PAGE}, at most ${PAGE_MAX}).` } } },
  async run(deps, caller, args) {
    const owner = caller.slotId
    const wantDesk = optString(args, 'desk')
    const onlyCommand = args.all === false
    optFlag(args, 'all')
    const wantLabel = optString(args, 'label')?.trim().toLowerCase()
    if (deps.store.commandsAll(owner)) {
      const from = optNumber(args, 'from') ?? 0
      const limit = optNumber(args, 'limit') ?? PAGE
      if (!Number.isInteger(from) || from < 0 || !Number.isInteger(limit) || limit < 1) refuse('bad-request', 'from e limit: números inteiros (limit a partir de 1)')
      const { text, data } = await listAll(deps, owner, { desk: wantDesk, label: wantLabel, from, limit: Math.min(limit, PAGE_MAX) })
      return ok(text, { me: outside(deps, () => me(deps, caller)), ...data })
    }
    const reader = await labelReader(deps)
    const map = deps.api.desks.map()
    const keep = (e: Record<string, unknown> | undefined): e is Record<string, unknown> => !!e && (!onlyCommand || e.relation !== 'see')
      && (!wantLabel || ((e.labels ?? []) as string[]).some((n) => n.toLowerCase() === wantLabel))
    const inDesks = new Set<string>()
    const desks = deps.store.ownedDesks()
      .filter(([, o]) => o.owner === owner && !o.ended)
      .flatMap(([deskId]) => {
        const d = map?.desks.find((x) => x.id === deskId)
        if (!d || (wantDesk && wantDesk !== d.id && wantDesk !== d.name)) return []
        const hand = deps.store.deskFacts(deskId).hand
        // The empty board of a desk is no pane of the owner's: it is neither listed nor counted.
        const panes = d.panes.filter((p) => p.type !== 'empty').map((p) => { inDesks.add(p.id); return paneEntry(deps, reader.of, owner, p.id) }).filter(keep)
        return [{ id: d.id, name: d.name, hand: hand ? hand.why : 'owner', ...(d.asleep ? { asleep: true } : {}), panes }]
      })
    const panes = wantDesk ? [] : deps.store.ownedPanes()
      .filter(([id, o]) => o.owner === owner && !o.ended && !inDesks.has(id))
      .filter(([id]) => paneTypeOf(deps, id) !== 'empty')
      .map(([id]) => paneEntry(deps, reader.of, owner, id)).filter(keep)
    // The owner's own pane, "de si", is in `ownedPanes` already (its owner is itself).
    const total = desks.reduce((n, d) => n + d.panes.length, 0) + panes.length
    const lines = [
      ...desks.flatMap((d) => [`Mesa "${d.name}"${'asleep' in d ? ' (hibernada)' : ''}:`, ...(d.panes.length === 0 ? ['  sem guias'] : d.panes.map(paneLine))]),
      ...(panes.length > 0 ? ['Guias fora de mesas:', ...panes.map(paneLine)] : []),
    ]
    const text = total === 0 && desks.length === 0 ? 'Você não é dono de nenhuma mesa nem de nenhuma guia.' : [`${desks.length} mesa(s), ${total} guia(s).`, ...lines].join('\n')
    return ok(text, { me: me(deps, caller), desks, panes })
  },
}
