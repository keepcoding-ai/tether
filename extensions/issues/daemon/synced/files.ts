// The attachments of an issue as its parts say them, one part each (`partes/f-<id>.json`), and the block of one (`blocos/f-<id>.json`; the ones taken out before it, `keptBlock`).
// Pure. The bytes are in `anexos/`, named by the id: the name the person gave is in the part, and two machines may give the same.
import { numberedName, safeAttachmentName } from '../../../../app/shared/records/names.ts'
import { blockPath, partPath, render, type MountedIssue, type PartProblem } from '../../parts-rules.ts'
import { IssueError, touched, type Stamp } from '../../rules.ts'

export interface FilePart {
  id: string
  /** Its name in `anexos/`. */
  disk: string
  /** As it is shown: when two have the same name, the newer one is numbered. */
  name: string
  size: number
  at: string
  by?: string
  byName?: string
  mark?: string
  /** The only machine that has the bytes: they are too big to travel, or, `hidden`, she said they are a secret. */
  only?: string
  hidden?: true
  removed: boolean
  /** The text of its block, when it has one. */
  block?: string
}

const FILE_PART = /^partes\/f-([^/]+)\.json$/
export const filePart = (id: string): string => partPath(`f-${id}`)
export const fileBlock = (id: string): string => blockPath(`f-${id}`)

/** How names are told apart: as the disks that do not tell the case do. */
const keyOf = (name: string): string => name.normalize('NFC').toLowerCase()
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** The attachments, the removed ones too, and the parts that do not say one. */
export function filesOf({ raw }: Pick<MountedIssue, 'raw'>): { files: FilePart[]; problems: PartProblem[] } {
  const files: FilePart[] = []
  const problems: PartProblem[] = []
  for (const [path, part] of raw) {
    const id = FILE_PART.exec(path)?.[1]
    if (id === undefined) continue
    const name = text(part.name)
    const disk = text(part.file)
    if (name === undefined || disk === undefined || disk.includes('/')) {
      problems.push({ path, kind: 'unreadable', why: `${path} não diz o nome e o arquivo de um anexo` })
      continue
    }
    const block = raw.get(fileBlock(id))
    const [by, byName, mark, only] = [text(part.by), text(part.byName), text(part.mark), text(part.only)]
    files.push({
      id, disk, name: safeAttachmentName(name) === name ? name : id, size: typeof part.size === 'number' ? part.size : 0, at: text(part.at) ?? text(part.updated) ?? new Date(0).toISOString(),
      ...(by ? { by } : {}), ...(byName ? { byName } : {}), ...(mark ? { mark } : {}), ...(only ? { only } : {}), ...(only && part.hidden === true ? { hidden: true as const } : {}), removed: part.removed !== undefined,
      ...(block && block.removed === undefined && typeof block.text === 'string' ? { block: block.text } : {}),
    })
  }
  files.sort((a, b) => compare(a.at, b.at) || compare(a.id, b.id))
  const taken = new Set<string>()
  const again: FilePart[] = []
  for (const f of files) {
    if (f.removed) continue
    if (taken.has(keyOf(f.name))) again.push(f)
    else taken.add(keyOf(f.name))
  }
  for (const f of again) { f.name = freeName(f.name, taken); taken.add(keyOf(f.name)) }
  return { files, problems }
}

function freeName(wanted: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const name = numberedName(wanted, n)
    if (!taken.has(keyOf(name))) return name
  }
}

const live = (files: readonly FilePart[]): FilePart[] => files.filter((f) => !f.removed)

/** The name a new attachment gets: the one it asks for, numbered when it is taken. */
export const nameFor = (files: readonly FilePart[], wanted: string): string => freeName(wanted, new Set(live(files).map((f) => keyOf(f.name))))

/** The attachment of that name; written another way (the case, the accents), it is found when only one answers. */
export function fileNamed(files: readonly FilePart[], name: string): FilePart | undefined {
  const here = live(files)
  const like = here.filter((f) => keyOf(f.name) === keyOf(name))
  return here.find((f) => f.name === name) ?? (like.length === 1 ? like[0] : undefined)
}

/** The name of the bytes in `anexos/`: the id, and enough of the name for a person who looks at the folder, in letters every disk takes. */
export function diskName(id: string, name: string): string {
  const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const dot = name.lastIndexOf('.')
  const base = plain(dot > 0 ? name.slice(0, dot) : name).slice(0, 60).replace(/-+$/, '')
  const ext = dot > 0 ? plain(name.slice(dot + 1)).slice(0, 12).replace(/-+$/, '') : ''
  // `.tmp` is a write in flight: the synced folder refuses it.
  return `${id}${base ? `-${base}` : ''}${ext ? `${ext === 'tmp' ? '-' : '.'}${ext}` : ''}`
}

/** The text of a part with a change over what it says: what this tether does not know in it stays. A part it could not take whole is refused. */
export function changed(m: Pick<MountedIssue, 'raw' | 'problems'>, path: string, patch: Record<string, unknown>, stamp: Stamp): string {
  const problem = m.problems.find((p) => p.path === path)
  if (problem) throw new IssueError('broken-file', `${problem.why}. Nada foi gravado por cima`)
  return render({ v: 1, ...m.raw.get(path), ...patch, ...touched(stamp) })
}

export const removedBy = (stamp: Stamp): Record<string, unknown> => ({ removed: { at: stamp.at, by: stamp.by, byName: stamp.byName } })
