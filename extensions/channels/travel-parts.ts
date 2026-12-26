// What travels of a channel besides its lines, and back. Pure; daemon only.
//
//   registros/<channel>/partes/nome.json      {name, title?}
//                              dono.json      {owner: "user" | {id, name}, ended?: {at, name, why}}
//                              fechado.json   {closed: false | {at, by}}
//                              quieto.json    {quiet: false | {by, since}}
//                              estrela.json   {starred}
//                      /gente/<machine>.json  {members: {<slot>: {by, muted?, name, since}}, removed?}: only that machine writes it
//                      /registro.json         {created, createdBy, id, kind?, maquina, mesa?: {id, name}}: last, never again
//
// Every one has `v`. A pane in `partes` says its machine (`<slot>@<machine>`), for any of them may have written the part. `mesa`: the
// desk whose channel it is, as its machine calls it. It stays on each machine: what was read, who does not hear now, what a member is
// owed, the reserve, the windows, the polls in course and the rounds.
import { render } from '../../app/shared/records/json.ts'
import { slugOf, type Channel, type Member, type Who } from './rules.ts'
import { paneIn, paneOut } from './travel-names.ts'

type Raw = Record<string, unknown>
export const CHANNEL_PARTS = ['dono', 'estrela', 'fechado', 'nome', 'quieto'] as const
export type ChannelPart = (typeof CHANNEL_PARTS)[number]
export interface ChannelPlace { machine: string; marks: Readonly<Record<string, string>> }

const VERSION = 1
/** The fields each part has here; what a newer version put beside them is written back as it was. */
const FIELDS: Record<ChannelPart, readonly string[]> = { dono: ['owner', 'ended'], estrela: ['starred'], fechado: ['closed'], nome: ['name', 'title'], quieto: ['quiet'] }

export const partFile = (p: ChannelPart): string => `partes/${p}.json`
export const peopleFile = (machine: string): string => `gente/${machine}.json`

/** The parts of a channel, as texts. `was`: the ones there now. */
export function partsOut(ch: Channel, place: ChannelPlace, was: Partial<Record<ChannelPart, Raw>> = {}): Record<ChannelPart, string> {
  const who = (id: Who): string => { const out = paneOut(id, place.marks); return id === 'user' || id === 'tether' || out.includes('@') ? out : `${out}@${place.machine}` }
  const said: Record<ChannelPart, Raw> = {
    dono: { owner: ch.owner.kind === 'user' ? 'user' : { id: who(ch.owner.id), name: ch.owner.name }, ended: ch.ownerEnded },
    estrela: { starred: ch.starred === true },
    fechado: { closed: ch.closed ? { ...ch.closed, by: who(ch.closed.by) } : false },
    nome: { name: ch.name, title: ch.title },
    quieto: { quiet: ch.quiet ? { ...ch.quiet, by: who(ch.quiet.by) } : false },
  }
  return Object.fromEntries(CHANNEL_PARTS.map((p) => [p, render({ v: VERSION, ...Object.fromEntries(Object.entries(was[p] ?? {}).filter(([k]) => !FIELDS[p].includes(k))), ...said[p] })])) as Record<ChannelPart, string>
}

type FromParts = Pick<Channel, 'owner'> & Partial<Pick<Channel, 'name' | 'title' | 'ownerEnded' | 'closed' | 'quiet' | 'starred'>>
/** What the parts say, for the channel here. A field that is absent is absent from the channel too. A part not there says nothing: the person's, open. */
export function partsIn(parts: Partial<Record<ChannelPart, Raw>>, place: ChannelPlace): FromParts {
  const stamp = <T extends { by: Who }>(v: unknown): T | undefined => {
    const s = v as T | false | undefined
    return s ? { ...s, by: paneIn(s.by, '', place.machine, place.marks) } : undefined
  }
  const owner = parts.dono?.owner as 'user' | { id: string; name: string } | undefined
  const ended = parts.dono?.ended as Channel['ownerEnded']
  const closed = stamp<NonNullable<Channel['closed']>>(parts.fechado?.closed)
  const quiet = stamp<NonNullable<Channel['quiet']>>(parts.quieto?.quiet)
  const { name, title } = (parts.nome ?? {}) as { name?: string; title?: string }
  return {
    owner: typeof owner === 'object' ? { kind: 'agent', id: paneIn(owner.id, '', place.machine, place.marks), name: owner.name } : { kind: 'user' },
    ...(name !== undefined ? { name } : {}), ...(title !== undefined ? { title } : {}), ...(ended ? { ownerEnded: ended } : {}),
    ...(closed ? { closed } : {}), ...(quiet ? { quiet } : {}), ...(parts.estrela?.starred === true ? { starred: true as const } : {}),
  }
}
/** The room here: another open one may have the name, and then this one is called otherwise on this machine only. */
export const roomHere = (name: string, taken: { has(name: string): boolean }): string => (taken.has(name) ? slugOf(name, taken) : name)

export interface People { members: Record<string, Pick<Member, 'since' | 'by' | 'name' | 'muted'>>; removed?: string[] }
/** Who is in the channel on this machine. Panes are said bare: the file is of one machine. */
export const peopleOut = (ch: Channel): string => render({
  members: Object.fromEntries(Object.entries(ch.members).map(([id, { since, by, name, muted }]) => [id, { since, by, name, muted }])), removed: ch.removed?.length ? ch.removed : undefined, v: VERSION,
})
/** Who is in it on another machine: to be shown, never to be a member here. */
export function peopleIn(file: Raw, machine: string, place: ChannelPlace): People {
  const pane = (id: string): string => paneIn(id, machine, place.machine, place.marks)
  const by = (id: string): string => (id === 'self' || id === 'desk' ? id : pane(id))
  const { members = {}, removed } = file as Partial<People>
  return {
    members: Object.fromEntries(Object.entries(members).map(([id, m]) => [pane(id), { ...m, by: by(m.by), ...(m.muted ? { muted: { ...m.muted, by: pane(m.muted.by) } } : {}) }])),
    ...(removed ? { removed: removed.map(pane) } : {}),
  }
}

/** `registro.json`: the channel is whole. `id`: the one it travels with (`travelId`). */
export interface ChannelRecord { id: string; created: string; createdBy: string; maquina: string; kind?: 'broadcast'; mesa?: { id: string; name: string } }
export const recordOut = (ch: Channel, id: string, machine: string, deskName?: string): string =>
  render({ id, created: ch.createdAt, createdBy: ch.createdBy, maquina: machine, kind: ch.kind, mesa: ch.desk === undefined ? undefined : { id: ch.desk, name: deskName ?? ch.title ?? ch.name }, v: VERSION })
/** The channel as it is born here: nobody of this machine is in it. That of a desk of another machine is a common one. */
export function channelIn(record: ChannelRecord, parts: Partial<Record<ChannelPart, Raw>>, place: ChannelPlace, taken: { has(name: string): boolean }): Channel {
  const { name = 'canal', ...rest } = partsIn(parts, place)
  return {
    id: record.id, name: rest.closed ? name : roomHere(name, taken), title: name, ...rest, createdAt: record.created, createdBy: paneIn(record.createdBy, record.maquina, place.machine, place.marks),
    members: {}, seenByUser: 0, ...(record.kind ? { kind: record.kind } : {}),
  }
}
