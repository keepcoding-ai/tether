// The issue between its parts and the rules. The parts (parts-rules.ts) name an attachment by its id and a desk by its name, as
// that is what holds on any machine; the rules and whoever reads speak of the attachment's name and of the desk of this machine.
// This is where one becomes the other, both ways, with what only this machine knows (local.ts). Pure.
import { machineMark } from '../../../../app/shared/records/ids.ts'
import { render } from '../../../../app/shared/records/json.ts'
import { diff, idOfPath, mount, PLACE, RECORD, type Here, type MountedIssue, type PartProblem } from '../../parts-rules.ts'
import { summaryOf, USER } from '../../rules.ts'
import { derivePlan } from '../../plan-walk.ts'
import { watchOf } from '../../hold-watch.ts'
import type { Issue, ItemsDoc, Summary, Watch } from '../../schema.ts'
import { awayOf } from '../../away-rules.ts'
import { deskOfRoom, roomIn, roomOut } from '../../room-ref.ts'
import { filesOf, type FilePart } from './files.ts'
import type { Dated, IssueLocal } from './local.ts'

/** The names a channel and a desk go by, for the machine that has neither. A channel with no name here does not exist here. */
export interface PlaceNames { channel?(id: string): string | undefined; desk?(id: string): string | undefined }

/** The name a channel travels with. A desk's channel goes by the desk: its own name is made of it, and says nothing elsewhere. */
function roomName(id: string, names: PlaceNames): string | undefined {
  const desk = deskOfRoom(id)
  return (desk === undefined ? undefined : names.desk?.(desk)) || names.channel?.(id)
}

/** The channel and the desk of a new issue as they travel, for `split`, with the name of each. */
export function placeOut({ channel, desk }: Pick<Issue, 'channel' | 'desk'>, names: PlaceNames, machine: string): { issue: Pick<Issue, 'channel' | 'desk'>; names: Record<string, string>; deskName?: string } {
  const deskName = desk === undefined ? undefined : names.desk?.(desk) || desk
  const room = channel === undefined ? undefined : roomOut(channel, machine)
  const name = channel === undefined ? undefined : roomName(channel, names)
  return {
    issue: { ...(room === undefined ? {} : { channel: room }), ...(deskName === undefined ? {} : { desk: deskName }) },
    names: { ...(room !== undefined && name ? { [room]: name } : {}), ...(deskName === undefined ? {} : { [deskName]: deskName }) },
    ...(deskName === undefined ? {} : { deskName }),
  }
}

export interface View {
  issue: Issue
  description: string
  doc: ItemsDoc
  summary: Summary
  watch?: Watch
  files: FilePart[]
  problems: PartProblem[]
  /** The same as the parts say it. */
  parts: MountedIssue
  local: IssueLocal
}

/** The issue as an act leaves it. `blocks`: when the act changes one. */
export interface After { issue: Issue; description: string; doc: ItemsDoc; blocks?: ReadonlyMap<string, string> }

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The text of the place with the desk's name where parts-rules.ts looks for its id, or without it. */
function deskIn(text: string, on: boolean): string {
  let part: unknown
  try { part = JSON.parse(text) } catch { return text }
  if (!isObject(part)) return text
  const { desk: _, ...rest } = part
  return render(on && typeof part.deskName === 'string' && part.deskName !== '' ? { ...rest, desk: part.deskName } : rest)
}

const later = <T extends { updated: string }>(x: T, dated: Dated | undefined): T => (dated && dated.updated > x.updated ? { ...x, ...dated } : x)

type Filed = { id: string; file?: string | undefined }
/** The items with the attachment each one points to named by `name`; what has no other name stays. */
const refiled = <T extends Filed>(items: readonly T[], name: (item: T) => string | undefined): T[] =>
  items.map((i) => { const file = i.file === undefined ? undefined : name(i); return file === undefined || file === i.file ? i : { ...i, file } })

/** The issue its files make here; undefined when it has no `registro.json`: it is still arriving. `self`: this machine. */
export function openView(id: string, texts: ReadonlyMap<string, string>, local: IssueLocal, self: string): View | undefined {
  const place = texts.get(PLACE)
  const mounted = mount(id, place === undefined ? texts : new Map([...texts, [PLACE, deskIn(place, true)]]), local, self)
  if (!mounted) return undefined
  const parts: MountedIssue = { ...mounted, issue: later(mounted.issue, local.issueStamp), doc: later(mounted.doc, local.docStamp) }
  const { files, problems } = filesOf(parts)
  const names = new Map(files.map((f) => [f.id, f.name]))
  const { desk, channel: room, ...bare } = parts.issue
  const deskHere = desk !== undefined && local.desk?.name === desk
  const other = (machine: string | undefined): true | undefined => (machine !== undefined && machine !== self ? true : undefined)
  const on = (who: string | undefined, machine: string | undefined): string | undefined => (who !== undefined && who !== USER && other(machine) ? machine : undefined)
  // Whoever opened it was on the machine the issue was born on: `registro.json` says which.
  const [owner, to, openedBy] = [on(bare.owner, parts.panes.owner), on(bare.to, parts.panes.to), on(bare.openedBy, parts.machine)]
  const awayOn: Summary['awayOn'] = owner || to || openedBy ? { ...(owner ? { owner } : {}), ...(to ? { to } : {}), ...(openedBy ? { openedBy } : {}) } : undefined
  const away = awayOf({
    owner: other(parts.panes.owner), to: other(parts.panes.to), desk: deskHere ? undefined : desk,
    // Whether the channel is here changes with no change in the issue: memory.ts takes this out as the summary leaves, when it is.
    channel: room === undefined ? undefined : parts.names[room] ?? room,
    used: parts.elsewhere.filter((u) => u.state === 'in-use' && u.machine !== self).length,
  })
  const issue: Issue = { ...bare, ...(room === undefined ? {} : { channel: roomIn(room, self) }), ...(desk === undefined ? {} : deskHere ? { desk: local.desk!.id } : { deskName: desk }), ...(away ? { away } : {}) }
  const nameOf = (i: Filed): string | undefined => names.get(i.file!)
  const doc: ItemsDoc = { ...parts.doc, deliverables: refiled(parts.doc.deliverables, nameOf), used: refiled(parts.doc.used, nameOf) }
  const plan = derivePlan(doc.plan)
  // Its calls are written on the record and wake the owner: only the machine that has the owner's pane follows it, so no call is made
  // twice. With no agent as owner, it is the one where the issue was born.
  const clockAt = issue.owner === undefined || issue.owner === USER ? parts.machine : parts.panes.owner ?? parts.machine
  const watch = other(clockAt) ? undefined : watchOf(issue, doc, plan)
  return { issue, description: parts.description, doc, summary: { ...summaryOf(issue, doc, plan), ...(awayOn ? { awayOn } : {}) }, ...(watch ? { watch } : {}), files, problems: [...parts.problems, ...problems], parts, local }
}

/** The parts an act has to write, in the order to write them, and what stays here. */
export function changesOf(view: View, after: After, here: Here, names: PlaceNames): { write: Map<string, string>; local: IssueLocal } {
  const { parts, local } = view
  const kept = after.issue.desk === view.issue.desk && after.issue.deskName === view.issue.deskName
  const deskName = kept ? parts.issue.desk : after.issue.desk === undefined ? undefined : names.desk?.(after.issue.desk) || after.issue.desk
  const { desk: _, deskName: _name, away, twin: _twin, channel, ...bare } = after.issue
  // An agent that was away and is not any more was named again here, even by the same id.
  const paneOf = (key: 'owner' | 'to'): string | undefined => (after.issue[key] === view.issue[key] && away?.[key] === view.issue.away?.[key] ? parts.panes[key] : here.machine)
  // The same channel stays as the part says it.
  const tied = channel !== undefined && channel !== view.issue.channel
  const room = tied ? roomOut(channel, here.machine) : channel === undefined ? undefined : parts.issue.channel
  const channelName = tied ? roomName(channel, names) : undefined
  /** What an item pointed to stays as the part says it; a new one is the attachment of that name. */
  const backOf = (was: readonly Filed[], shown: readonly Filed[]) => {
    const [raw, seen] = [new Map(was.map((i) => [i.id, i.file])), new Map(shown.map((i) => [i.id, i.file]))]
    return (i: Filed): string | undefined => (raw.get(i.id) !== undefined && seen.get(i.id) === i.file ? raw.get(i.id) : view.files.find((f) => !f.removed && f.name === i.file)?.id)
  }
  const { write, local: left } = diff(parts, {
    issue: { ...bare, ...(room === undefined ? {} : { channel: room }), ...(deskName === undefined ? {} : { desk: deskName }) }, description: after.description,
    doc: { ...after.doc, deliverables: refiled(after.doc.deliverables, backOf(parts.doc.deliverables, view.doc.deliverables)), used: refiled(after.doc.used, backOf(parts.doc.used, view.doc.used)) },
    ...(after.blocks ? { blocks: after.blocks } : {}),
    panes: { owner: paneOf('owner'), to: paneOf('to') },
    names: { ...(channelName ? { [room!]: channelName } : {}), ...(deskName === undefined || kept ? {} : { [deskName]: deskName }) },
  }, here)
  const place = write.get(PLACE)
  if (place !== undefined) write.set(PLACE, deskIn(place, false))
  const { desk: had, stopped: _stopped, ...rest } = local
  const desk = kept ? had : after.issue.desk === undefined ? undefined : { id: after.issue.desk, name: deskName! }
  return { write, local: { ...rest, ...left, mark: here.mark, ...(desk ? { desk } : {}) } }
}

/** The parts of a new issue, with the desk by its name. */
export const placed = (parts: Map<string, string>): Map<string, string> => {
  const place = parts.get(PLACE)
  return place === undefined ? parts : parts.set(PLACE, deskIn(place, false))
}

/** The marks other machines have in the issue: the ones its ids end with, and the one each machine that wrote in it would take. */
export function marksIn(texts: ReadonlyMap<string, string>, machines: Iterable<string>, self: string): Set<string> {
  const out = new Set<string>()
  for (const [path, text] of texts) {
    const own = /^[a-z]+[1-9]\d*-([0-9a-z]{3})$/.exec(idOfPath(path) ?? '')?.[1]
    if (own) out.add(own)
    for (const [, mark] of text.matchAll(/"[a-z]+[1-9]\d*-([0-9a-z]{3})"/g)) out.add(mark!)
  }
  for (const machine of machines) if (machine !== self) out.add(machineMark(machine))
  return out
}

/** What a part is called to a person: an item by its id, the rest by what it holds. */
export function partName(path: string, files: readonly FilePart[]): string {
  const id = idOfPath(path)
  if (path === RECORD) return 'o título'
  if (id?.startsWith('f-')) {
    const name = files.find((f) => `f-${f.id}` === id)?.name ?? 'novo'
    return path.startsWith('blocos/') ? `o bloco do anexo ${name}` : `o anexo ${name}`
  }
  if (path.startsWith('blocos/')) return `o bloco de ${id}`
  const words: Record<string, string> = { estado: 'o estado da issue', gente: 'quem conduz e para quem é', lugar: 'o canal e a mesa', etiquetas: 'as etiquetas', visao: 'a visão', descricao: 'a descrição', regras: 'as regras do workflow', numero: 'o número' }
  return (id !== undefined && Object.hasOwn(words, id) ? words[id] : id) ?? path
}
